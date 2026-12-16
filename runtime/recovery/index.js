import { replayVerifiedDrafts } from '../checkpoint/index.js';
import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { DRAFT_ENTRY_STATUS, generateId } from '../draft/index.js';
import { getSqliteInternal } from '../sqlite/index.js';
import { evaluateRecoveryState, findLatestValidSnapshot } from './lineage.js';
import { acquireDocumentLock } from './locks.js';

export const MAX_AUTO_WORKER_RESTARTS = 1;

export function createRecoveryController({
	appId,
	documentId,
	schemaSql = '',
	schemaVersion = 1,
	dbApi,
	store,
	coordinator,
	dbBlock,
	events,
	env = globalThis,
}) {
	const sqliteInternal = getSqliteInternal(dbApi);
	const client = sqliteInternal.client;

	let workerRestartCount = 0;
	let activeLock = null;
	let pendingRecovery = null;
	let unsubscribeWorkerCrash = null;

	function emit(type, detail) {
		if (!events) return;
		const CustomEventCtor = env.CustomEvent ?? globalThis.CustomEvent;
		events.dispatchEvent(new CustomEventCtor(type, { detail }));
	}

	async function setupLock() {
		activeLock = await acquireDocumentLock({
			appId,
			documentId,
			env,
			onPeerMessage(msg) {
				if (msg?.type === 'tab-active') {
					emit('storage:conflict', {
						reason: 'peer-tab-detected',
						documentId,
					});
				}
			},
		});

		if (activeLock.supported && !activeLock.acquired) {
			coordinator.markWriteRestricted(true);
			pendingRecovery = {
				action: 'conflict',
				reason: 'multi-tab-lock',
				safeAutoRecover: false,
				choices: ['defer'],
				details: { documentId },
			};
			emit('storage:conflict', pendingRecovery);
		}
		return activeLock;
	}

	async function evaluateStartup({ htmlMeta }) {
		const snapshots = await store.loadSnapshots();
		const { validSnapshot, invalidSnapshots } =
			await findLatestValidSnapshot(snapshots, env);
		const { lsJournal, idbJournal } = await store.loadDraft();
		const draftJournal = lsJournal || idbJournal || null;

		const evaluation = evaluateRecoveryState({
			appId,
			documentId,
			htmlState: dbBlock.state,
			htmlIsBackup: dbBlock.isBackup,
			htmlMeta,
			validSnapshot,
			draftJournal,
		});

		if (
			evaluation.action === 'conflict' ||
			evaluation.action === 'recovery-required'
		) {
			pendingRecovery = {
				...evaluation,
				validSnapshot,
				invalidSnapshots,
				draftJournal,
			};
			coordinator.markWriteRestricted(true);
			emit(
				evaluation.action === 'conflict'
					? 'storage:conflict'
					: 'storage:recoveryrequired',
				getRecoveryInfo(),
			);
		}

		return {
			evaluation,
			validSnapshot,
			invalidSnapshots,
			draftJournal,
		};
	}

	async function handleWorkerTerminated(error) {
		// RC06: Stop writes immediately; yield one microtask so in-flight coordinator catch handlers
		// finish marking timed-out/failed writes as UNCERTAIN before inspecting the journal!
		coordinator.markWriteRestricted(true);
		await Promise.resolve();

		const journalSnapshot = coordinator.getJournalSnapshot();
		const hasUncertain = journalSnapshot.entries.some(
			(e) => e.status === DRAFT_ENTRY_STATUS.UNCERTAIN,
		);

		if (workerRestartCount >= MAX_AUTO_WORKER_RESTARTS || hasUncertain) {
			pendingRecovery = {
				action: 'recovery-required',
				reason: hasUncertain
					? 'worker-crash-with-uncertain-op'
					: 'worker-restart-limit-exceeded',
				safeAutoRecover: false,
				choices: ['keep-current', 'open-saved-file', 'defer'],
				details: {
					workerRestartCount,
					error: error?.message || 'Worker terminated',
				},
			};
			emit('storage:recoveryrequired', getRecoveryInfo());
			return { recovered: false, reason: pendingRecovery.reason };
		}

		workerRestartCount += 1;
		try {
			client.restart();

			const snapshots = await store.loadSnapshots();
			const { validSnapshot } = await findLatestValidSnapshot(
				snapshots,
				env,
			);

			let reopenedMeta;
			if (validSnapshot) {
				const initRes = await client.init({
					mode: 'embedded',
					bytes: validSnapshot.bytes,
					appId,
					schemaVersion,
				});
				reopenedMeta = initRes.meta;
				sqliteInternal.setInitResult(initRes);
			} else if (dbBlock.state === 'embedded' && dbBlock.bytes) {
				const initRes = await client.init({
					mode: 'embedded',
					bytes: dbBlock.bytes,
					appId,
					schemaVersion,
				});
				reopenedMeta = initRes.meta;
				sqliteInternal.setInitResult(initRes);
			} else {
				const initRes = await client.init({
					mode: 'new',
					schemaSql,
					schemaVersion,
					appId,
					initialMeta: {
						document_id: documentId,
						lineage_id: journalSnapshot.lineageId,
						data_revision: '0',
						applied_through: '0',
					},
				});
				reopenedMeta = initRes.meta;
				sqliteInternal.setInitResult(initRes);
			}

			const replay = await replayVerifiedDrafts({
				client,
				journal: journalSnapshot,
				expectedLineageId: reopenedMeta.lineage_id,
				appliedThrough: Number(reopenedMeta.applied_through || 0),
				currentRevision: Number(reopenedMeta.data_revision || 0),
			});

			const integrity = await client.validate({ full: false });
			if (!integrity.ok) {
				throw new HtmlXLError(
					ERROR_CODES.DATA_CORRUPTED,
					'Post-restart SQLite integrity validation failed.',
					{ module: 'recovery' },
				);
			}

			coordinator.markWriteRestricted(false);
			pendingRecovery = null;
			const info = {
				source: 'worker-restart',
				workerRestartCount,
				replayedCount: replay.replayedCount,
				revision: replay.dataRevision,
			};
			emit('storage:recovered', info);
			return { recovered: true, ...info };
		} catch (restartErr) {
			pendingRecovery = {
				action: 'recovery-required',
				reason: 'worker-restart-failed',
				safeAutoRecover: false,
				choices: ['open-saved-file', 'defer'],
				details: {
					workerRestartCount,
					error: restartErr.message,
				},
			};
			emit('storage:recoveryrequired', getRecoveryInfo());
			return { recovered: false, error: restartErr };
		}
	}

	function getRecoveryInfo() {
		if (!pendingRecovery) {
			return {
				required: false,
				action: 'none',
				reason: null,
				choices: [],
				workerRestartCount,
				lock: activeLock
					? {
							supported: activeLock.supported,
							acquired: activeLock.acquired,
							exclusive: activeLock.exclusive,
						}
					: null,
			};
		}
		return {
			required: true,
			action: pendingRecovery.action,
			reason: pendingRecovery.reason,
			choices: [...pendingRecovery.choices],
			details: pendingRecovery.details,
			workerRestartCount,
			lock: activeLock
				? {
						supported: activeLock.supported,
						acquired: activeLock.acquired,
						exclusive: activeLock.exclusive,
					}
				: null,
		};
	}

	async function recover(choice) {
		if (!pendingRecovery) {
			return { status: 'no-recovery-needed' };
		}
		if (!pendingRecovery.choices.includes(choice)) {
			throw new HtmlXLError(
				ERROR_CODES.RECOVERY_REQUIRED,
				`Recovery choice "${String(choice)}" is not valid for "${pendingRecovery.reason}". Allowed: ${pendingRecovery.choices.join(', ')}.`,
				{ module: 'recovery' },
			);
		}

		if (choice === 'defer') {
			// Keep edits blocked and preserve all data without deleting anything (RC04)
			return { status: 'deferred', writeRestricted: true };
		}

		if (choice === 'keep-current') {
			// Use the latest valid browser snapshot (never auto-merge; unselected HTML stays untouched on disk)
			const snap = pendingRecovery.validSnapshot;
			if (snap) {
				if (!client.isAlive()) client.restart();
				const initRes = await client.init({
					mode: 'embedded',
					bytes: snap.bytes,
					appId,
					schemaVersion,
				});
				sqliteInternal.setInitResult(initRes);
				coordinator.resetLineage({
					nextDocumentId: documentId,
					nextLineageId: initRes.meta.lineage_id,
					nextRevision: Number(initRes.meta.data_revision || 0),
					nextAppliedThrough: Number(
						initRes.meta.applied_through || 0,
					),
					nextSnapshotId: initRes.meta.snapshot_id || null,
				});
			}
			pendingRecovery = null;
			coordinator.markWriteRestricted(false);
			coordinator.setFileState('dirty');
			emit('storage:recovered', { choice: 'keep-current' });
			return { status: 'recovered', choice: 'keep-current' };
		}

		if (choice === 'open-saved-file') {
			// RC04: Preserve existing browser snapshots as backup base (do NOT wipe IDB snapshots!)
			if (!client.isAlive()) client.restart();
			const newLineage = generateId('lin');
			if (dbBlock.state === 'embedded' && dbBlock.bytes) {
				const initRes = await client.init({
					mode: 'embedded',
					bytes: dbBlock.bytes,
					appId,
					schemaVersion,
				});
				await client.writeMeta({ lineage_id: newLineage });
				sqliteInternal.setInitResult(initRes);
				coordinator.resetLineage({
					nextDocumentId: documentId,
					nextLineageId: newLineage,
					nextRevision: Number(initRes.meta.data_revision || 0),
					nextAppliedThrough: 0,
					nextSnapshotId: initRes.meta.snapshot_id || null,
				});
			} else {
				const initRes = await client.init({
					mode: 'new',
					schemaSql,
					schemaVersion,
					appId,
					initialMeta: {
						document_id: documentId,
						lineage_id: newLineage,
						data_revision: '0',
						applied_through: '0',
					},
				});
				sqliteInternal.setInitResult(initRes);
				coordinator.resetLineage({
					nextDocumentId: documentId,
					nextLineageId: newLineage,
					nextRevision: 0,
					nextAppliedThrough: 0,
				});
			}
			pendingRecovery = null;
			coordinator.markWriteRestricted(false);
			emit('storage:recovered', { choice: 'open-saved-file' });
			return { status: 'recovered', choice: 'open-saved-file' };
		}

		if (choice === 'independent-copy') {
			// Allocate fresh documentId + lineageId so original document's browser records stay untouched!
			if (!client.isAlive()) client.restart();
			const freshDocId = generateId('doc');
			const freshLineage = generateId('lin');
			if (dbBlock.state === 'embedded' && dbBlock.bytes) {
				const initRes = await client.init({
					mode: 'embedded',
					bytes: dbBlock.bytes,
					appId,
					schemaVersion,
				});
				await client.writeMeta({
					document_id: freshDocId,
					lineage_id: freshLineage,
					data_revision: '0',
					applied_through: '0',
					snapshot_id: '',
					parent_snapshot_id: '',
				});
				sqliteInternal.setInitResult(initRes);
			}
			coordinator.resetLineage({
				nextDocumentId: freshDocId,
				nextLineageId: freshLineage,
				nextRevision: 0,
				nextAppliedThrough: 0,
				nextSnapshotId: null,
			});
			pendingRecovery = null;
			coordinator.markWriteRestricted(false);
			coordinator.setFileState('dirty');
			emit('storage:recovered', {
				choice: 'independent-copy',
				documentId: freshDocId,
			});
			return {
				status: 'recovered',
				choice: 'independent-copy',
				documentId: freshDocId,
			};
		}

		return { status: 'recovered', choice };
	}

	unsubscribeWorkerCrash = sqliteInternal.onWorkerTerminated((err) => {
		handleWorkerTerminated(err).catch(() => {});
	});

	function markMigrationBlocked(error, details = {}) {
		coordinator.markWriteRestricted(true);
		pendingRecovery = {
			action: 'recovery-required',
			reason: 'schema-migration-blocked',
			safeAutoRecover: false,
			choices: ['defer'],
			details: {
				...details,
				error: error?.message || 'Schema migration blocked.',
			},
		};
		emit('storage:migrationrequired', getRecoveryInfo());
		emit('storage:recoveryrequired', getRecoveryInfo());
	}

	function markProtectEpochConflict(details = {}) {
		coordinator.markWriteRestricted(true);
		pendingRecovery = {
			action: 'conflict',
			reason: 'protect-key-epoch-mismatch',
			safeAutoRecover: false,
			choices: ['open-saved-file', 'independent-copy', 'defer'],
			details,
		};
		emit('storage:conflict', getRecoveryInfo());
	}

	return {
		setupLock,
		evaluateStartup,
		handleWorkerTerminated,
		markMigrationBlocked,
		markProtectEpochConflict,
		getRecoveryInfo,
		recover,
		dispose() {
			unsubscribeWorkerCrash?.();
			unsubscribeWorkerCrash = null;
			activeLock?.release();
			activeLock = null;
		},
	};
}

export { acquireDocumentLock, evaluateRecoveryState, findLatestValidSnapshot };
