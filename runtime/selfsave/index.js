import { createBackupController } from '../backup/index.js';
import {
	computeSha256Hex,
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
	CAPTURE_GLOBAL_KEY,
	getInitialHtmlSource,
	readEmbeddedDatabaseBlock,
	readManifestBlock,
} from './source.js';

const storageInternals = new WeakMap();

export function getStorageInternal(storageApi) {
	return storageApi && typeof storageApi === 'object'
		? (storageInternals.get(storageApi) ?? null)
		: null;
}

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
	deferOpenForProtect = false,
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
			const protectMode = context.config.protect?.mode ?? 'optional';

			let protectBridge = null;
			let sessionOpen = false;
			let store = null;
			let coordinator = null;
			let recovery = null;
			let fsWriter = null;
			let backupCtrl = null;
			let directSaveHandler = null;
			let activeDocumentId = null;

			const capturedInitialSource =
				typeof initialHtmlSource === 'string'
					? initialHtmlSource
					: typeof env?.[CAPTURE_GLOBAL_KEY] === 'string' &&
						  env[CAPTURE_GLOBAL_KEY].trim().length > 0
						? env[CAPTURE_GLOBAL_KEY]
						: null;

			const resolveSource = () =>
				typeof capturedInitialSource === 'string'
					? capturedInitialSource
					: getInitialHtmlSource(env);

			function assertSessionOpen() {
				if (!sessionOpen || !coordinator) {
					throw new HtmlXLError(
						ERROR_CODES.PROTECT_LOCKED,
						'Database storage is locked. Unlock with HtmlXL.protect.unlock() or setup() first.',
						{ module: 'protect' },
					);
				}
			}

			function installLockedGuard() {
				sqliteInternal.setAccessGuard(() => {
					throw new HtmlXLError(
						ERROR_CODES.PROTECT_LOCKED,
						'Database is locked. Unlock with HtmlXL.protect.unlock() or setup() first.',
						{ module: 'protect' },
					);
				});
			}

			async function composeCurrentHtml({ backup = false } = {}) {
				assertSessionOpen();
				const exported = await coordinator.prepareExportForFileSave();
				const isEncrypted = Boolean(protectBridge?.isEncrypted?.());
				const finalBytes = isEncrypted
					? await protectBridge.encryptDbBytes(
							exported.bytes,
							coordinator.getStatus().documentId,
						)
					: exported.bytes;
				const dbBase64 = bytesToBase64(finalBytes);
				const html = composeSelfSavedHtml(resolveSource(), {
					dbBase64,
					backup,
					encrypted: isEncrypted,
					env,
				});
				return {
					html,
					revision: exported.revision,
					appliedThrough: exported.appliedThrough,
					bytes: finalBytes,
					encrypted: isEncrypted,
				};
			}

			async function download(options = {}) {
				assertSessionOpen();
				const filename = options.filename || outputFilename;
				coordinator.setFileState('saving');
				try {
					const { html, revision, encrypted } =
						await composeCurrentHtml({
							backup: false,
						});
					const dlRes = triggerHtmlDownload(html, filename, env);
					// FS03/FS10: Download request does NOT confirm disk write and NEVER clears Drafts
					coordinator.setFileState('download-requested');
					const result = {
						...dlRes,
						revision,
						...(encrypted ? { encrypted: true } : {}),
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

			const internalBridge = {
				get coordinator() {
					return coordinator;
				},
				get recovery() {
					return recovery;
				},
				get store() {
					return store;
				},
				client,
				appId,
				appVersion: context.info.appVersion,
				getDocumentId: () =>
					coordinator?.getStatus().documentId ?? activeDocumentId,
				outputFilename,
				composeCurrentHtml,
				setDirectSaveHandler(fn) {
					directSaveHandler = fn;
				},
				getInitialSource: resolveSource,
				dbBlock,
				manifest,
				storageBackend,
				events: context.events,
				env,
				getProtectDecryptExternal: () =>
					protectBridge?.decryptExternalDb ?? null,
			};

			async function openSession({
				decryptedHtmlBytes = null,
				recoveredFromIdbSnapshot = null,
				preKnownDocumentId = null,
				epochMismatchDetails = null,
				isReopenAfterLock = false,
			} = {}) {
				sqliteInternal.setAccessGuard(null);
				if (!client.isAlive()) {
					client.restart();
				}

				const effectiveDbBlock =
					decryptedHtmlBytes instanceof Uint8Array
						? { ...dbBlock, bytes: decryptedHtmlBytes }
						: dbBlock;

				let initInfo;
				let documentId;
				let lineageId;

				if (recoveredFromIdbSnapshot?.bytes instanceof Uint8Array) {
					initInfo = await client.init({
						mode: 'embedded',
						bytes: recoveredFromIdbSnapshot.bytes,
						appId,
						schemaVersion,
					});
					documentId =
						initInfo.meta.document_id ||
						preKnownDocumentId ||
						generateId('doc');
					lineageId = initInfo.meta.lineage_id || generateId('lin');
				} else if (effectiveDbBlock.state === 'embedded') {
					initInfo = await client.init({
						mode: 'embedded',
						bytes: effectiveDbBlock.bytes,
						appId,
						schemaVersion,
					});
					documentId =
						initInfo.meta.document_id ||
						preKnownDocumentId ||
						generateId('doc');
					lineageId = initInfo.meta.lineage_id || generateId('lin');
					if (
						!initInfo.meta.document_id ||
						!initInfo.meta.lineage_id
					) {
						await client.writeMeta({
							document_id: documentId,
							lineage_id: lineageId,
						});
						initInfo.meta.document_id = documentId;
						initInfo.meta.lineage_id = lineageId;
					}
				} else {
					const initial = preKnownDocumentId
						? { documentId: preKnownDocumentId }
						: resolveInitialDocumentId({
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

				activeDocumentId = documentId;
				sqliteInternal.setInitResult(initInfo);

				const cryptoCodec = protectBridge?.createStoreCryptoCodec
					? protectBridge.createStoreCryptoCodec(documentId)
					: null;

				store = createPersistenceStore({
					appId,
					documentId,
					backend: storageBackend,
					cryptoCodec,
				});

				let effectiveMeta = { ...initInfo.meta };
				const htmlFileRevision = recoveredFromIdbSnapshot
					? -1
					: Number(initInfo.meta.data_revision || 0);
				let recoveredInfo = recoveredFromIdbSnapshot
					? {
							source: 'protect-key-epoch-snapshot',
							snapshotId: recoveredFromIdbSnapshot.snapshotId,
							revision: Number(effectiveMeta.data_revision || 0),
						}
					: null;

				const snapshots = await store.loadSnapshots();
				const { validSnapshot } = await findLatestValidSnapshot(
					snapshots,
					env,
				);
				const { lsJournal, idbJournal } = await store.loadDraft();
				const draftJournal = lsJournal || idbJournal || null;

				coordinator = createPersistenceCoordinator({
					appId,
					documentId,
					schemaVersion,
					dbApi,
					store,
					events: context.events,
					initialMeta: effectiveMeta,
					initialFileRevision: Math.max(0, htmlFileRevision),
					autosave: context.config.persistence?.autosave ?? autosave,
					checkpointIntervalMs:
						context.config.persistence?.checkpointIntervalMs ??
						checkpointIntervalMs,
					env,
				});

				recovery = createRecoveryController({
					appId,
					documentId,
					schemaSql,
					schemaVersion,
					dbApi,
					store,
					coordinator,
					dbBlock: effectiveDbBlock,
					events: context.events,
					env,
				});

				await recovery.setupLock();

				if (epochMismatchDetails) {
					recovery.markProtectEpochConflict(epochMismatchDetails);
				} else if (!recoveredFromIdbSnapshot) {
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
								nextRevision: Number(
									effectiveMeta.data_revision || 0,
								),
								nextAppliedThrough: Number(
									effectiveMeta.applied_through || 0,
								),
								nextSnapshotId:
									effectiveMeta.snapshot_id || null,
							});
							recoveredInfo = {
								source: 'snapshot',
								snapshotId: validSnapshot.snapshotId,
								revision: Number(
									effectiveMeta.data_revision || 0,
								),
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
									nextSnapshotId:
										effectiveMeta.snapshot_id || null,
								});
								recoveredInfo = {
									source: recoveredInfo
										? 'snapshot+draft'
										: 'draft',
									replayedCount: replay.replayedCount,
									revision: replay.dataRevision,
								};
							}
						}
					}
				} else {
					// Recovered from newer-epoch IDB snapshot after passphrase change before Save HTML
					coordinator.setFileState('dirty');
					if (draftJournal) {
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
								nextSnapshotId:
									effectiveMeta.snapshot_id || null,
							});
							coordinator.setFileState('dirty');
						}
					}
				}

				if (recoveredInfo && !isReopenAfterLock) {
					const CustomEventCtor =
						env.CustomEvent ?? globalThis.CustomEvent;
					context.events.dispatchEvent(
						new CustomEventCtor('storage:recovered', {
							detail: recoveredInfo,
						}),
					);
				}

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
								nextSnapshotId:
									effectiveMeta.snapshot_id || null,
							});
							coordinator.setFileState('dirty');
						}
					} catch (migErr) {
						recovery.markMigrationBlocked(migErr, {
							targetVersion: schemaVersion,
						});
					}
				}

				fsWriter = createFileSystemWriter({
					storageInternal: internalBridge,
					downloadFn: download,
					autoSaveFile:
						context.config.persistence?.autoSaveFile ??
						autoSaveFile,
				});
				directSaveHandler = (opts) => fsWriter.save(opts);

				backupCtrl = createBackupController({
					storageInternal: internalBridge,
					schemaSql,
					migrations,
					schemaVersion,
					onDetachHandle: () => fsWriter.detachHandle(),
				});

				sessionOpen = true;
				return {
					documentId,
					lineageId: coordinator.getStatus().lineageId,
					revision: coordinator.getStatus().revisions.database,
					recoveredInfo,
				};
			}

			async function lockSession() {
				if (!sessionOpen) return;
				// PR03: Flush pending changes as encrypted snapshot/draft BEFORE wiping key and terminating Worker
				try {
					if (coordinator.getStatus().hasPendingChanges) {
						await coordinator.checkpoint().catch(async () => {
							// If IDB snapshot fails, ensure draft is saved while DEK is still alive
							const snap = coordinator.getJournalSnapshot();
							if (snap.entries.length > 0) {
								await store.saveDraft(snap).catch(() => {});
							}
						});
					}
				} catch {
					// best-effort flush before lock
				}

				sessionOpen = false;
				fsWriter?.dispose();
				recovery?.dispose();
				coordinator?.dispose();
				fsWriter = null;
				recovery = null;
				coordinator = null;
				backupCtrl = null;
				directSaveHandler = null;
				installLockedGuard();
				await client.dispose();
			}

			async function rewriteBrowserStorageForProtectionChange() {
				assertSessionOpen();
				// Flush all staged drafts into SQLite first (PR07: pending drafts = 0 before transition)
				const exported = await coordinator.prepareExportForFileSave();
				const status = coordinator.getStatus();
				const nextCodec = protectBridge?.createStoreCryptoCodec
					? protectBridge.createStoreCryptoCodec(status.documentId)
					: null;

				// Clear old-mode / old-epoch browser Drafts and Snapshots
				await store.clearDraft().catch(() => {});
				await store.clearSnapshots().catch(() => {});

				// Swap active store codec to the new mode / rotated DEK and write fresh verified snapshot
				store.setCryptoCodec(nextCodec);
				const sha256 = await computeSha256Hex(exported.bytes, env);
				const caps = store.getCapabilities();
				if (caps.indexedDB) {
					await store.saveSnapshot({
						snapshotId: exported.snapshotId,
						parentSnapshotId: null,
						lineageId: exported.lineageId,
						appId,
						documentId: status.documentId,
						schemaVersion,
						dataRevision: exported.revision,
						appliedThrough: exported.appliedThrough,
						sha256,
						byteLength: exported.bytes.byteLength,
						createdAt: new Date().toISOString(),
						bytes: exported.bytes,
					});
				}
				coordinator.setFileState('dirty');
				return {
					documentId: status.documentId,
					revision: exported.revision,
				};
			}

			const isLockedOnBoot =
				deferOpenForProtect &&
				(dbBlock.isEncrypted || protectMode === 'required');

			if (isLockedOnBoot) {
				installLockedGuard();
			} else {
				await openSession();
			}

			async function save(options = {}) {
				assertSessionOpen();
				if (typeof directSaveHandler === 'function') {
					return directSaveHandler(options);
				}
				return download(options);
			}

			async function saveAs(options = {}) {
				assertSessionOpen();
				return fsWriter.saveAs(options);
			}

			const publicApi = {
				stage(change) {
					assertSessionOpen();
					return coordinator.stage(change);
				},
				checkpoint() {
					assertSessionOpen();
					return coordinator.checkpoint();
				},
				save,
				saveAs,
				download,
				backup(options) {
					assertSessionOpen();
					return backupCtrl.backup(options);
				},
				import(fileOrText, options) {
					assertSessionOpen();
					return backupCtrl.importHtml(fileOrText, options);
				},
				restore(fileOrText, options) {
					assertSessionOpen();
					return backupCtrl.restore(fileOrText, options);
				},
				getStatus() {
					if (!sessionOpen || !coordinator) {
						return {
							draft: 'clean',
							database: 'locked',
							checkpoint: 'idle',
							file: 'unchanged',
							storageMode: 'locked',
							revisions: { database: 0, checkpoint: 0, file: 0 },
							hasPendingChanges: false,
							hasUnsavedFileChanges: false,
							documentId: activeDocumentId,
							lineageId: null,
						};
					}
					return coordinator.getStatus();
				},
				getRecoveryInfo() {
					if (!sessionOpen || !recovery) {
						return {
							required: false,
							action: 'none',
							reason: null,
							choices: [],
							workerRestartCount: 0,
							lock: null,
						};
					}
					return recovery.getRecoveryInfo();
				},
				async recover(choice) {
					assertSessionOpen();
					const res = await recovery.recover(choice);
					if (choice === 'independent-copy') {
						fsWriter.detachHandle();
					}
					return res;
				},
				configure(opts = {}) {
					assertSessionOpen();
					if (typeof opts.autoSaveFile === 'boolean') {
						fsWriter.setAutoSaveFile(opts.autoSaveFile);
					}
					coordinator.configure(opts);
					return publicApi.getConfig();
				},
				getConfig() {
					assertSessionOpen();
					return {
						...coordinator.getConfig(),
						autoSaveFile: fsWriter.isAutoSaveFileEnabled(),
					};
				},
			};

			Object.freeze(publicApi);

			storageInternals.set(publicApi, {
				...internalBridge,
				get fsWriter() {
					return fsWriter;
				},
				get backupCtrl() {
					return backupCtrl;
				},
				isLockedOnBoot,
				isSessionOpen: () => sessionOpen,
				resolveInitialDocumentId: () =>
					resolveInitialDocumentId({
						appId,
						buildId: manifest.buildId,
						env,
					}).documentId,
				setProtectBridge(bridge) {
					protectBridge = bridge;
					if (store && bridge?.createStoreCryptoCodec) {
						store.setCryptoCodec(
							bridge.createStoreCryptoCodec(activeDocumentId),
						);
					}
				},
				openSession,
				lockSession,
				rewriteBrowserStorageForProtectionChange,
			});

			return {
				api: publicApi,
				async dispose() {
					storageInternals.delete(publicApi);
					sessionOpen = false;
					fsWriter?.dispose();
					recovery?.dispose();
					coordinator?.dispose();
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
