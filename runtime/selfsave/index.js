import { createBackupController } from '../backup/index.js';
import {
	createPersistenceCoordinator,
	DEFAULT_CHECKPOINT_INTERVAL_MS,
	replayVerifiedDrafts,
} from '../checkpoint/index.js';
import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import {
	createBrowserStorageBackend,
	createPersistenceStore,
	generateId,
} from '../draft/index.js';
import { createFileSystemWriter } from '../filesystem/index.js';
import { runSchemaMigrations } from '../migration/index.js';
import {
	createRecoveryController,
	findLatestValidSnapshot,
} from '../recovery/index.js';
import { bytesToBase64, getSqliteInternal } from '../sqlite/index.js';
import {
	composeSelfSavedHtml,
	extractExternalHtmlDataBlock,
} from './composer.js';
import { triggerHtmlDownload } from './download.js';
import {
	getInitialHtmlSource,
	readEmbeddedDatabaseBlock,
	readManifestBlock,
} from './source.js';

export const STORAGE_INTERNAL_SYMBOL = Symbol.for('htmlxl.storage.internal');

function resolveInitialDocumentId({ appId, buildId, env }) {
	const key = `htmlxl:${appId}:initial-doc:${buildId || 'default'}`;
	try {
		const ls = env.localStorage;
		if (ls) {
			const existing = ls.getItem(key);
			if (existing && existing.trim()) {
				return { documentId: existing.trim(), bindingKey: key };
			}
			const created = generateId('doc');
			ls.setItem(key, created);
			return { documentId: created, bindingKey: key };
		}
	} catch {
		// Fall back to session-scoped documentId if LS unavailable
	}
	return { documentId: generateId('doc'), bindingKey: null };
}

export function createPersistenceModule({
	schemaSql = '',
	schemaVersion = 1,
	migrations = [],
	outputFilename = 'Application.html',
	autosave = true,
	autoSaveFile = false,
	checkpointIntervalMs = DEFAULT_CHECKPOINT_INTERVAL_MS,
	backend = null,
	env = globalThis,
	initialHtmlSource = null,
} = {}) {
	return {
		id: 'storage',
		requires: ['sqlite'],
		apiKey: 'storage',

		async init(context) {
			const dbApi = context.getModuleApi('sqlite');
			const sqliteInternal = getSqliteInternal(dbApi);
			const client = sqliteInternal.client;
			const appId = context.info.appId;

			const manifest = readManifestBlock(env.document) || {};
			const dbBlock = readEmbeddedDatabaseBlock(env.document);
			const storageBackend = backend ?? createBrowserStorageBackend(env);

			// 1. Open embedded or new SQLite DB inside Dedicated Worker
			let initInfo;
			let documentId;
			let lineageId;

			if (dbBlock.state === 'embedded') {
				initInfo = await client.init({
					mode: 'embedded',
					bytes: dbBlock.bytes,
					appId,
					schemaVersion,
				});
				documentId = initInfo.meta.document_id || generateId('doc');
				lineageId = initInfo.meta.lineage_id || generateId('lin');
				if (!initInfo.meta.document_id || !initInfo.meta.lineage_id) {
					await client.writeMeta({
						document_id: documentId,
						lineage_id: lineageId,
					});
					initInfo.meta.document_id = documentId;
					initInfo.meta.lineage_id = lineageId;
				}
			} else {
				const initial = resolveInitialDocumentId({
					appId,
					buildId: manifest.buildId,
					env,
				});
				documentId = initial.documentId;
				lineageId = generateId('lin');
				initInfo = await client.init({
					mode: 'new',
					schemaSql,
					schemaVersion,
					appId,
					initialMeta: {
						document_id: documentId,
						lineage_id: lineageId,
						data_revision: '0',
						applied_through: '0',
					},
				});
			}

			sqliteInternal.setInitResult(initInfo);

			// 2. Initialize namespaced LS/IDB store & perform safe basic startup recovery
			const store = createPersistenceStore({
				appId,
				documentId,
				backend: storageBackend,
			});

			let effectiveMeta = { ...initInfo.meta };
			const htmlFileRevision = Number(initInfo.meta.data_revision || 0);
			let recoveredInfo = null;

			const snapshots = await store.loadSnapshots();
			const { validSnapshot } = await findLatestValidSnapshot(
				snapshots,
				env,
			);
			const { lsJournal, idbJournal } = await store.loadDraft();
			const draftJournal = lsJournal || idbJournal || null;

			const coordinator = createPersistenceCoordinator({
				appId,
				documentId,
				schemaVersion,
				dbApi,
				store,
				events: context.events,
				initialMeta: effectiveMeta,
				initialFileRevision: htmlFileRevision,
				autosave: context.config.persistence?.autosave ?? autosave,
				checkpointIntervalMs:
					context.config.persistence?.checkpointIntervalMs ??
					checkpointIntervalMs,
				env,
			});

			const recovery = createRecoveryController({
				appId,
				documentId,
				schemaSql,
				schemaVersion,
				dbApi,
				store,
				coordinator,
				dbBlock,
				events: context.events,
				env,
			});

			await recovery.setupLock();
			const startup = await recovery.evaluateStartup({
				htmlMeta: effectiveMeta,
			});

			if (startup.evaluation.safeAutoRecover) {
				if (startup.evaluation.useSnapshot && validSnapshot) {
					const snapInit = await client.init({
						mode: 'embedded',
						bytes: validSnapshot.bytes,
						appId,
						schemaVersion,
					});
					effectiveMeta = { ...snapInit.meta };
					sqliteInternal.setInitResult(snapInit);
					coordinator.resetLineage({
						nextDocumentId: documentId,
						nextLineageId: effectiveMeta.lineage_id,
						nextRevision: Number(effectiveMeta.data_revision || 0),
						nextAppliedThrough: Number(
							effectiveMeta.applied_through || 0,
						),
						nextSnapshotId: effectiveMeta.snapshot_id || null,
					});
					recoveredInfo = {
						source: 'snapshot',
						snapshotId: validSnapshot.snapshotId,
						revision: Number(effectiveMeta.data_revision || 0),
					};
				}

				if (startup.evaluation.replayDraft && draftJournal) {
					const replay = await replayVerifiedDrafts({
						client,
						journal: draftJournal,
						expectedLineageId: effectiveMeta.lineage_id,
						appliedThrough: Number(
							effectiveMeta.applied_through || 0,
						),
						currentRevision: Number(
							effectiveMeta.data_revision || 0,
						),
					});
					if (replay.replayedCount > 0) {
						coordinator.resetLineage({
							nextDocumentId: documentId,
							nextLineageId: effectiveMeta.lineage_id,
							nextRevision: replay.dataRevision,
							nextAppliedThrough: replay.appliedThrough,
							nextSnapshotId: effectiveMeta.snapshot_id || null,
						});
						recoveredInfo = {
							source: recoveredInfo ? 'snapshot+draft' : 'draft',
							replayedCount: replay.replayedCount,
							revision: replay.dataRevision,
						};
					}
				}
			}

			if (recoveredInfo) {
				const CustomEventCtor =
					env.CustomEvent ?? globalThis.CustomEvent;
				context.events.dispatchEvent(
					new CustomEventCtor('storage:recovered', {
						detail: recoveredInfo,
					}),
				);
			}

			// W08 (RC08): Run sequential SQL schema migrations when no conflict blocks startup
			if (!recovery.getRecoveryInfo().required) {
				try {
					const migRes = await runSchemaMigrations({
						client,
						migrations,
						targetVersion: schemaVersion,
						store,
						appId,
						documentId,
						events: context.events,
						env,
					});
					if (migRes.migrated) {
						coordinator.resetLineage({
							nextDocumentId: documentId,
							nextLineageId: effectiveMeta.lineage_id,
							nextRevision: migRes.dataRevision,
							nextAppliedThrough: Number(
								effectiveMeta.applied_through || 0,
							),
							nextSnapshotId: effectiveMeta.snapshot_id || null,
						});
						coordinator.setFileState('dirty');
					}
				} catch (migErr) {
					recovery.markMigrationBlocked(migErr, {
						targetVersion: schemaVersion,
					});
				}
			}

			const resolveSource = () =>
				typeof initialHtmlSource === 'string'
					? initialHtmlSource
					: getInitialHtmlSource(env);

			async function composeCurrentHtml({ backup = false } = {}) {
				const exported = await coordinator.prepareExportForFileSave();
				const dbBase64 = bytesToBase64(exported.bytes);
				const html = composeSelfSavedHtml(resolveSource(), {
					dbBase64,
					backup,
					env,
				});
				return {
					html,
					revision: exported.revision,
					appliedThrough: exported.appliedThrough,
					bytes: exported.bytes,
				};
			}

			async function download(options = {}) {
				const filename = options.filename || outputFilename;
				coordinator.setFileState('saving');
				try {
					const { html, revision } = await composeCurrentHtml({
						backup: false,
					});
					const dlRes = triggerHtmlDownload(html, filename, env);
					// FS03/FS10: Download request does NOT confirm disk write and NEVER clears Drafts
					coordinator.setFileState('download-requested');
					const result = {
						...dlRes,
						revision,
					};
					const CustomEventCtor =
						env.CustomEvent ?? globalThis.CustomEvent;
					context.events.dispatchEvent(
						new CustomEventCtor('storage:save', {
							detail: result,
						}),
					);
					return result;
				} catch (err) {
					coordinator.setFileState('failed');
					if (err instanceof HtmlXLError) throw err;
					throw new HtmlXLError(
						ERROR_CODES.FILE_WRITE_FAILED,
						`HTML download failed: ${err.message}`,
						{ module: 'selfsave', cause: err },
					);
				}
			}

			let directSaveHandler = null;

			const internalBridge = {
				coordinator,
				recovery,
				store,
				client,
				appId,
				appVersion: context.info.appVersion,
				getDocumentId: () => coordinator.getStatus().documentId,
				outputFilename,
				composeCurrentHtml,
				setDirectSaveHandler(fn) {
					directSaveHandler = fn;
				},
				getInitialSource: resolveSource,
				dbBlock,
				manifest,
				events: context.events,
				env,
			};

			const fsWriter = createFileSystemWriter({
				storageInternal: internalBridge,
				downloadFn: download,
				autoSaveFile:
					context.config.persistence?.autoSaveFile ?? autoSaveFile,
			});
			directSaveHandler = (opts) => fsWriter.save(opts);

			const backupCtrl = createBackupController({
				storageInternal: internalBridge,
				migrations,
				schemaVersion,
				onDetachHandle: () => fsWriter.detachHandle(),
			});

			async function save(options = {}) {
				if (typeof directSaveHandler === 'function') {
					return directSaveHandler(options);
				}
				return download(options);
			}

			async function saveAs(options = {}) {
				return fsWriter.saveAs(options);
			}

			const publicApi = {
				stage(change) {
					return coordinator.stage(change);
				},
				checkpoint() {
					return coordinator.checkpoint();
				},
				save,
				saveAs,
				download,
				backup(options) {
					return backupCtrl.backup(options);
				},
				import(fileOrText, options) {
					return backupCtrl.importHtml(fileOrText, options);
				},
				restore(fileOrText, options) {
					return backupCtrl.restore(fileOrText, options);
				},
				getStatus() {
					return coordinator.getStatus();
				},
				getRecoveryInfo() {
					return recovery.getRecoveryInfo();
				},
				async recover(choice) {
					const res = await recovery.recover(choice);
					if (choice === 'independent-copy') {
						fsWriter.detachHandle();
					}
					return res;
				},
				configure(opts = {}) {
					if (typeof opts.autoSaveFile === 'boolean') {
						fsWriter.setAutoSaveFile(opts.autoSaveFile);
					}
					coordinator.configure(opts);
					return publicApi.getConfig();
				},
				getConfig() {
					return {
						...coordinator.getConfig(),
						autoSaveFile: fsWriter.isAutoSaveFileEnabled(),
					};
				},
			};

			Object.defineProperty(publicApi, STORAGE_INTERNAL_SYMBOL, {
				value: {
					...internalBridge,
					fsWriter,
					backupCtrl,
				},
				writable: false,
				enumerable: false,
				configurable: false,
			});

			return {
				api: publicApi,
				async dispose() {
					fsWriter.dispose();
					recovery.dispose();
					coordinator.dispose();
				},
			};
		},
	};
}

export {
	composeSelfSavedHtml,
	extractExternalHtmlDataBlock,
	getInitialHtmlSource,
	readEmbeddedDatabaseBlock,
	readManifestBlock,
	triggerHtmlDownload,
};
