import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import {
	appendDraftEntry,
	computeAppliedThrough,
	createDraftJournal,
	decodeDraftParams,
	DRAFT_ENTRY_STATUS,
	generateId,
	markEntryStatus,
	pruneConfirmedEntries,
} from '../draft/index.js';
import { getSqliteInternal } from '../sqlite/index.js';

export const DEFAULT_CHECKPOINT_INTERVAL_MS = 60_000;

export async function computeSha256Hex(bytes, env = globalThis) {
	if (!env.crypto?.subtle) {
		return null;
	}
	try {
		const digest = await env.crypto.subtle.digest('SHA-256', bytes);
		return Array.from(new Uint8Array(digest))
			.map((b) => b.toString(16).padStart(2, '0'))
			.join('');
	} catch {
		return null;
	}
}

export async function replayVerifiedDrafts({
	client,
	journal,
	expectedLineageId,
	appliedThrough = 0,
	currentRevision = 0,
}) {
	if (
		!journal ||
		!Array.isArray(journal.entries) ||
		journal.entries.length === 0
	) {
		return {
			replayedCount: 0,
			skippedAppliedCount: 0,
			skippedCancelledCount: 0,
			dataRevision: currentRevision,
			appliedThrough,
		};
	}

	if (expectedLineageId && journal.lineageId !== expectedLineageId) {
		throw new HtmlXLError(
			ERROR_CODES.RECOVERY_REQUIRED,
			`Draft lineage "${journal.lineageId}" does not match database lineage "${expectedLineageId}". Automatic replay aborted.`,
			{ module: 'checkpoint' },
		);
	}

	const sorted = [...journal.entries].sort((a, b) => a.sequence - b.sequence);
	let replayedCount = 0;
	let skippedAppliedCount = 0;
	let skippedCancelledCount = 0;
	let rev = currentRevision;
	let frontier = appliedThrough;

	for (const entry of sorted) {
		if (entry.status === DRAFT_ENTRY_STATUS.UNCERTAIN) {
			throw new HtmlXLError(
				ERROR_CODES.RECOVERY_REQUIRED,
				`Draft entry "${entry.operationId}" (seq=${entry.sequence}) has uncertain execution outcome. Automatic replay is forbidden.`,
				{ module: 'checkpoint' },
			);
		}
		if (entry.sequence <= frontier) {
			skippedAppliedCount += 1;
			continue;
		}
		if (entry.status === DRAFT_ENTRY_STATUS.CANCELLED) {
			skippedCancelledCount += 1;
			frontier = entry.sequence;
			continue;
		}
		// Replay both 'pending' and in-memory-'applied' (which had COMMIT before Snapshot crash!)
		// when their sequence > confirmed DB applied_through frontier.
		const decodedOps = entry.operations.map((op) => ({
			sql: op.sql,
			params: decodeDraftParams(op.params),
		}));
		rev += 1;
		frontier = entry.sequence;
		await client.transaction(decodedOps, {
			data_revision: String(rev),
			lineage_id: journal.lineageId,
			applied_through: String(frontier),
		});
		replayedCount += 1;
	}

	return {
		replayedCount,
		skippedAppliedCount,
		skippedCancelledCount,
		dataRevision: rev,
		appliedThrough: frontier,
	};
}

export function createPersistenceCoordinator({
	appId,
	documentId,
	schemaVersion = 1,
	dbApi,
	store,
	events,
	initialMeta = {},
	initialFileRevision = 0,
	autosave = true,
	checkpointIntervalMs = DEFAULT_CHECKPOINT_INTERVAL_MS,
	allowManualOnly = false,
	env = globalThis,
}) {
	const sqliteInternal = getSqliteInternal(dbApi);
	const client = sqliteInternal.client;

	let lineageId = initialMeta.lineage_id || generateId('lin');
	let dbRevision = Number(initialMeta.data_revision || 0);
	let checkpointRevision = dbRevision;
	let fileRevision = initialFileRevision;
	let lastSnapshotId = initialMeta.snapshot_id || null;
	let appliedThrough = Number(initialMeta.applied_through || 0);

	const journal = createDraftJournal({
		appId,
		documentId,
		schemaVersion,
		lineageId,
		baseRevision: dbRevision,
		appliedThrough,
		nextSequence: appliedThrough + 1,
	});

	let draftState = 'clean';
	let databaseState = 'clean';
	let checkpointState = 'idle';
	let fileState = 'unchanged';
	let writeRestricted = false;
	let manualOnlyConsented = Boolean(allowManualOnly);
	let frozenThroughSeq = 0;

	const config = {
		autosave: Boolean(autosave),
		checkpointIntervalMs: Number(checkpointIntervalMs),
	};

	let opQueue = Promise.resolve();
	let activeCheckpointPromise = null;
	let timerId = null;
	let disposed = false;

	function emit(type, detail) {
		if (!events) return;
		const CustomEventCtor = env.CustomEvent ?? globalThis.CustomEvent;
		events.dispatchEvent(new CustomEventCtor(type, { detail }));
	}

	function computeStorageMode() {
		if (writeRestricted) return 'read-only';
		const raw = store.getStorageMode();
		if (raw === 'manual-only') {
			return manualOnlyConsented ? 'manual-only' : 'read-only';
		}
		return raw;
	}

	function hasPendingDeferred() {
		return journal.entries.some(
			(e) =>
				e.mode === 'deferred' &&
				e.status === DRAFT_ENTRY_STATUS.PENDING,
		);
	}

	function getStatus() {
		const storageMode = computeStorageMode();
		const pendingDeferred = hasPendingDeferred();
		return {
			draft: draftState,
			database: databaseState,
			checkpoint: checkpointState,
			file: fileState,
			storageMode,
			revisions: {
				database: dbRevision,
				checkpoint: checkpointRevision,
				file: fileRevision,
			},
			hasPendingChanges:
				pendingDeferred || dbRevision > checkpointRevision,
			hasUnsavedFileChanges: pendingDeferred || dbRevision > fileRevision,
			documentId,
			lineageId,
		};
	}

	function notifyStatusChange() {
		emit('storage:statuschange', getStatus());
	}

	function assertWritable() {
		if (disposed) {
			throw new HtmlXLError(
				ERROR_CODES.DRAFT_WRITE_FAILED,
				'Storage coordinator has been disposed.',
				{ module: 'checkpoint' },
			);
		}
		if (writeRestricted) {
			throw new HtmlXLError(
				ERROR_CODES.RECOVERY_REQUIRED,
				'Writes are restricted due to an unconfirmed persistence/worker error. Resolve recovery before editing.',
				{ module: 'checkpoint' },
			);
		}
		const mode = computeStorageMode();
		if (mode === 'read-only') {
			throw new HtmlXLError(
				ERROR_CODES.DRAFT_WRITE_FAILED,
				'Browser draft storage is unavailable and manual-only mode has not been consented. Editing is blocked.',
				{ module: 'checkpoint' },
			);
		}
	}

	function enqueue(fn) {
		const next = opQueue.then(fn, fn);
		opQueue = next.catch(() => {});
		return next;
	}

	async function persistDraftOrDegrade() {
		const mode = computeStorageMode();
		if (mode === 'manual-only') {
			draftState = 'failed';
			notifyStatusChange();
			return { skipped: true };
		}
		draftState = 'pending';
		try {
			const res = await store.saveDraft(journal);
			draftState = 'persisted';
			notifyStatusChange();
			return res;
		} catch (err) {
			draftState = 'failed';
			notifyStatusChange();
			if (manualOnlyConsented) {
				return { skipped: true, error: err };
			}
			throw err;
		}
	}

	async function applyPendingDeferredInOrder(maxSeq = Infinity) {
		const pendingOps = journal.entries.filter(
			(e) =>
				e.mode === 'deferred' &&
				e.status === DRAFT_ENTRY_STATUS.PENDING &&
				e.sequence <= maxSeq,
		);
		if (pendingOps.length === 0) {
			return 0;
		}

		databaseState = 'applying';
		notifyStatusChange();

		const flatSqlOps = [];
		for (const entry of pendingOps) {
			for (const op of entry.operations) {
				flatSqlOps.push({
					sql: op.sql,
					params: decodeDraftParams(op.params),
				});
			}
		}

		const nextRev = dbRevision + 1;
		const lastSeq = pendingOps[pendingOps.length - 1].sequence;
		const nextApplied = Math.max(appliedThrough, lastSeq);

		try {
			await client.transaction(flatSqlOps, {
				data_revision: String(nextRev),
				lineage_id: lineageId,
				applied_through: String(nextApplied),
			});
			dbRevision = nextRev;
			appliedThrough = nextApplied;
			for (const entry of pendingOps) {
				markEntryStatus(
					journal,
					entry.operationId,
					DRAFT_ENTRY_STATUS.APPLIED,
				);
			}
			databaseState = 'committed';
			fileState = 'dirty';
			await persistDraftOrDegrade().catch(() => {
				// SQL commit succeeded; keep draft state visible without re-running SQL
			});
			notifyStatusChange();
			return pendingOps.length;
		} catch (err) {
			databaseState = 'failed';
			const isUncertain = err?.code === ERROR_CODES.WORKER_TERMINATED;
			for (const entry of pendingOps) {
				markEntryStatus(
					journal,
					entry.operationId,
					isUncertain
						? DRAFT_ENTRY_STATUS.UNCERTAIN
						: DRAFT_ENTRY_STATUS.CANCELLED,
				);
			}
			if (isUncertain) {
				writeRestricted = true;
			} else {
				try {
					await persistDraftOrDegrade();
				} catch {
					// ST06: Failure to persist cancellation record must restrict writes!
					writeRestricted = true;
				}
			}
			notifyStatusChange();
			throw err;
		}
	}

	async function executeImmediate(operations, isSingleRun) {
		return enqueue(async () => {
			assertWritable();

			// ST04: Preserve global ordering by flushing earlier staged operations first
			await applyPendingDeferredInOrder();

			// 1. Write Draft BEFORE SQLite execution
			const { entry } = appendDraftEntry(journal, {
				mode: 'immediate',
				operations,
				frozenThroughSeq,
			});
			await persistDraftOrDegrade();

			// 2. Execute SQL + metadata update in one atomic SQLite transaction
			databaseState = 'applying';
			notifyStatusChange();

			const nextRev = dbRevision + 1;
			const nextApplied = Math.max(appliedThrough, entry.sequence);
			const metaUpdates = {
				data_revision: String(nextRev),
				lineage_id: lineageId,
				applied_through: String(nextApplied),
			};

			try {
				const result = isSingleRun
					? await client.run(
							operations[0].sql,
							operations[0].params,
							metaUpdates,
						)
					: await client.transaction(operations, metaUpdates);

				dbRevision = nextRev;
				appliedThrough = nextApplied;
				markEntryStatus(
					journal,
					entry.operationId,
					DRAFT_ENTRY_STATUS.APPLIED,
				);
				databaseState = 'committed';
				fileState = 'dirty';
				await persistDraftOrDegrade().catch(() => {
					// Already committed in SQLite; keep journal intact for checkpoint
				});
				notifyStatusChange();
				return result;
			} catch (err) {
				databaseState = 'failed';
				const isUncertain = err?.code === ERROR_CODES.WORKER_TERMINATED;
				markEntryStatus(
					journal,
					entry.operationId,
					isUncertain
						? DRAFT_ENTRY_STATUS.UNCERTAIN
						: DRAFT_ENTRY_STATUS.CANCELLED,
				);
				if (isUncertain) {
					writeRestricted = true;
				} else {
					try {
						await persistDraftOrDegrade();
					} catch {
						// ST06: If cancellation state cannot be saved, restrict writes
						writeRestricted = true;
					}
				}
				notifyStatusChange();
				throw err;
			}
		});
	}

	function stage(change) {
		if (
			!change ||
			typeof change !== 'object' ||
			typeof change.sql !== 'string'
		) {
			return Promise.reject(
				new HtmlXLError(
					ERROR_CODES.DRAFT_WRITE_FAILED,
					'HtmlXL.storage.stage() requires { sql, params?, key?, replaceable? }.',
					{ module: 'draft' },
				),
			);
		}
		return enqueue(async () => {
			assertWritable();
			const { entry, coalesced } = appendDraftEntry(journal, {
				mode: 'deferred',
				key: change.key ?? null,
				replaceable: Boolean(change.replaceable),
				operations: [{ sql: change.sql, params: change.params }],
				frozenThroughSeq,
			});
			await persistDraftOrDegrade();
			databaseState = 'pending';
			fileState = 'dirty';
			notifyStatusChange();
			return {
				operationId: entry.operationId,
				sequence: entry.sequence,
				coalesced,
			};
		});
	}

	async function runCheckpointPass() {
		const needWork =
			hasPendingDeferred() || dbRevision > checkpointRevision;
		if (!needWork) {
			return {
				skipped: true,
				revision: checkpointRevision,
				snapshotId: lastSnapshotId,
			};
		}

		// 1. Freeze batch frontier
		const batchEndSeq =
			journal.entries.length > 0
				? journal.entries[journal.entries.length - 1].sequence
				: appliedThrough;
		frozenThroughSeq = batchEndSeq;
		checkpointState = 'saving';
		notifyStatusChange();

		try {
			// 2. Apply unapplied deferred operations <= batchEndSeq
			await applyPendingDeferredInOrder(batchEndSeq);

			// 3. Stamp snapshot lineage metadata atomically before export
			const snapshotId = generateId('snap');
			const parentSnapshotId = lastSnapshotId || '';
			await client.writeMeta({
				data_revision: String(dbRevision),
				lineage_id: lineageId,
				snapshot_id: snapshotId,
				parent_snapshot_id: parentSnapshotId,
				applied_through: String(appliedThrough),
			});

			// 4. Export consistent binary snapshot from Worker
			const bytes = await client.exportBytes();
			const sha256 = await computeSha256Hex(bytes, env);

			const snapshotRecord = {
				snapshotId,
				parentSnapshotId: parentSnapshotId || null,
				lineageId,
				appId,
				documentId,
				schemaVersion,
				dataRevision: dbRevision,
				appliedThrough,
				sha256,
				byteLength: bytes.byteLength,
				createdAt: new Date().toISOString(),
				bytes,
			};

			// 5. Persist snapshot to IndexedDB (awaits tx.oncomplete)
			const caps = store.getCapabilities();
			if (caps.indexedDB) {
				await store.saveSnapshot(snapshotRecord);
				lastSnapshotId = snapshotId;
				checkpointRevision = dbRevision;
				checkpointState = 'persisted';

				// 6. Prune ONLY confirmed entries <= batchEndSeq AFTER IDB tx.oncomplete!
				const confirmedThrough = Math.min(
					batchEndSeq,
					computeAppliedThrough(journal.entries, appliedThrough),
				);
				pruneConfirmedEntries(journal, confirmedThrough);
				if (journal.entries.length === 0) {
					try {
						await store.clearDraft();
						draftState = 'clean';
					} catch {
						// ST10: Draft cleanup failure is non-fatal; remaining entries will dedup on recovery
					}
				} else {
					try {
						await store.saveDraft(journal);
						draftState = 'persisted';
					} catch {
						// Non-fatal; snapshot is already safely persisted
					}
				}
			} else {
				// ST07: Without IDB snapshot confirmation, NEVER delete LS Draft entries!
				checkpointState = 'failed';
				notifyStatusChange();
				throw new HtmlXLError(
					ERROR_CODES.CHECKPOINT_FAILED,
					'IndexedDB snapshot storage is unavailable. Draft records have been preserved; save HTML manually.',
					{ module: 'checkpoint' },
				);
			}

			notifyStatusChange();
			emit('storage:checkpoint', {
				revision: checkpointRevision,
				snapshotId,
				byteLength: bytes.byteLength,
			});

			return {
				skipped: false,
				revision: checkpointRevision,
				snapshotId,
				byteLength: bytes.byteLength,
				bytes,
			};
		} catch (err) {
			checkpointState = 'failed';
			notifyStatusChange();
			throw err;
		} finally {
			frozenThroughSeq = 0;
		}
	}

	function checkpoint() {
		if (activeCheckpointPromise) {
			// ST05: No concurrent checkpoints; chain after current pass finishes if more work arrived
			return activeCheckpointPromise.then(() =>
				enqueue(() => runCheckpointPass()),
			);
		}
		const p = enqueue(() => runCheckpointPass());
		activeCheckpointPromise = p.finally(() => {
			if (activeCheckpointPromise === p) {
				activeCheckpointPromise = null;
			}
		});
		return p;
	}

	function scheduleNextAutoCheckpoint() {
		if (timerId !== null) {
			clearTimeout(timerId);
			timerId = null;
		}
		if (
			disposed ||
			!config.autosave ||
			!Number.isFinite(config.checkpointIntervalMs) ||
			config.checkpointIntervalMs <= 0
		) {
			return;
		}
		timerId = setTimeout(async () => {
			timerId = null;
			try {
				if (!disposed && !writeRestricted) {
					await checkpoint();
				}
			} catch {
				// Auto-checkpoint failure already reflected in status & storage:statuschange
			} finally {
				scheduleNextAutoCheckpoint();
			}
		}, config.checkpointIntervalMs);
	}

	function configure(nextOptions = {}) {
		if (!nextOptions || typeof nextOptions !== 'object') {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'HtmlXL.storage.configure() expects an options object.',
				{ module: 'checkpoint' },
			);
		}
		if (nextOptions.autosave !== undefined) {
			if (typeof nextOptions.autosave !== 'boolean') {
				throw new HtmlXLError(
					ERROR_CODES.CONFIG_INVALID,
					'Option "autosave" must be a boolean.',
					{ module: 'checkpoint' },
				);
			}
			config.autosave = nextOptions.autosave;
		}
		if (nextOptions.checkpointIntervalMs !== undefined) {
			const ms = nextOptions.checkpointIntervalMs;
			if (ms !== 0 && (!Number.isFinite(ms) || ms < 1000)) {
				throw new HtmlXLError(
					ERROR_CODES.CONFIG_INVALID,
					'Option "checkpointIntervalMs" must be 0 (disabled) or >= 1000 ms.',
					{ module: 'checkpoint' },
				);
			}
			config.checkpointIntervalMs = ms;
		}
		if (nextOptions.allowManualOnly !== undefined) {
			manualOnlyConsented = Boolean(nextOptions.allowManualOnly);
		}
		scheduleNextAutoCheckpoint();
		notifyStatusChange();
		return getConfig();
	}

	function getConfig() {
		return Object.freeze({ ...config });
	}

	// Hook into HtmlXL.db immediate writes
	sqliteInternal.setWriteInterceptor({
		run(sql, params) {
			return executeImmediate([{ sql, params }], true);
		},
		transaction(operations) {
			if (!Array.isArray(operations) || operations.length === 0) {
				return Promise.reject(
					new HtmlXLError(
						ERROR_CODES.DB_QUERY_FAILED,
						'HtmlXL.db.transaction() requires a non-empty array.',
						{ module: 'sqlite' },
					),
				);
			}
			return executeImmediate(operations, false);
		},
	});

	const onVisibilityChange = () => {
		if (env.document?.visibilityState === 'visible' && config.autosave) {
			if (hasPendingDeferred() || dbRevision > checkpointRevision) {
				checkpoint().catch(() => {});
			}
		}
	};
	env.document?.addEventListener?.('visibilitychange', onVisibilityChange);

	scheduleNextAutoCheckpoint();

	return {
		stage,
		checkpoint,
		configure,
		getConfig,
		getStatus,
		getJournalSnapshot() {
			return structuredClone(journal);
		},
		setFileState(nextFileState, confirmedRev = null) {
			fileState = nextFileState;
			if (typeof confirmedRev === 'number') {
				fileRevision = confirmedRev;
			}
			notifyStatusChange();
		},
		markWriteRestricted(flag) {
			writeRestricted = Boolean(flag);
			notifyStatusChange();
		},
		async prepareExportForFileSave() {
			return enqueue(async () => {
				// Apply any staged edits before export without requiring IDB to succeed (FS10)
				await applyPendingDeferredInOrder();
				const snapshotId = generateId('snap');
				const parentSnapshotId = lastSnapshotId || '';
				await client.writeMeta({
					data_revision: String(dbRevision),
					lineage_id: lineageId,
					snapshot_id: snapshotId,
					parent_snapshot_id: parentSnapshotId,
					applied_through: String(appliedThrough),
				});
				const bytes = await client.exportBytes();
				return {
					bytes,
					revision: dbRevision,
					snapshotId,
					appliedThrough,
					lineageId,
				};
			});
		},
		async confirmDirectFileSaved(confirmedRev, confirmedThroughSeq) {
			fileRevision = confirmedRev;
			fileState =
				hasPendingDeferred() || dbRevision > confirmedRev
					? 'dirty'
					: 'saved';
			// FS10: Confirmed direct write may clean up drafts covered by the saved snapshot
			if (typeof confirmedThroughSeq === 'number') {
				pruneConfirmedEntries(journal, confirmedThroughSeq);
				if (journal.entries.length === 0) {
					await store.clearDraft().catch(() => {});
					draftState = 'clean';
				} else {
					await store.saveDraft(journal).catch(() => {});
				}
			}
			notifyStatusChange();
		},
		resetLineage({
			nextDocumentId,
			nextLineageId,
			nextRevision = 0,
			nextAppliedThrough = 0,
			nextSnapshotId = null,
		}) {
			if (nextDocumentId) documentId = nextDocumentId;
			lineageId = nextLineageId || generateId('lin');
			dbRevision = nextRevision;
			checkpointRevision = nextRevision;
			fileRevision = nextRevision;
			appliedThrough = nextAppliedThrough;
			lastSnapshotId = nextSnapshotId;
			journal.documentId = documentId;
			journal.lineageId = lineageId;
			journal.baseRevision = nextRevision;
			journal.appliedThrough = nextAppliedThrough;
			journal.nextSequence = nextAppliedThrough + 1;
			journal.entries = [];
			draftState = 'clean';
			databaseState = 'clean';
			checkpointState = 'idle';
			fileState = 'unchanged';
			writeRestricted = false;
			notifyStatusChange();
		},
		dispose() {
			disposed = true;
			if (timerId !== null) {
				clearTimeout(timerId);
				timerId = null;
			}
			env.document?.removeEventListener?.(
				'visibilitychange',
				onVisibilityChange,
			);
			sqliteInternal.setWriteInterceptor(null);
		},
	};
}
