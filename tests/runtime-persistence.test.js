import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import {
	assertRequiredCapabilities,
	createCoreRuntime,
	detectCapabilities,
	ERROR_CODES,
	HtmlXLError,
} from '../runtime/core/index.js';
import {
	createSqliteEngine,
	createSqliteModule,
	getSqliteInternal,
	WORKER_MSG_TYPES,
} from '../runtime/sqlite/index.js';
import { serializeWorkerError } from '../runtime/sqlite/protocol.js';
import {
	createPersistenceStore,
	decodeDraftParams,
	DRAFT_ENTRY_STATUS,
	encodeDraftParams,
} from '../runtime/draft/index.js';
import {
	createPersistenceCoordinator,
	replayVerifiedDrafts,
} from '../runtime/checkpoint/index.js';

const SQL = await initSqlJs();

function createInMemoryStorageBackend(faults = {}) {
	const ls = new Map();
	const idbDrafts = new Map();
	const idbCheckpoints = new Map();

	return {
		ls,
		idbDrafts,
		idbCheckpoints,
		faults,
		async readDraftLS(key) {
			if (faults.readDraftLS) throw faults.readDraftLS;
			return ls.has(key) ? JSON.parse(ls.get(key)) : null;
		},
		async writeDraftLS(key, journal) {
			if (faults.writeDraftLS) throw faults.writeDraftLS;
			ls.set(key, JSON.stringify(journal));
		},
		async removeDraftLS(key) {
			if (faults.removeDraftLS) throw faults.removeDraftLS;
			ls.delete(key);
		},
		async readDraftIDB(key) {
			if (faults.readDraftIDB) throw faults.readDraftIDB;
			return idbDrafts.has(key)
				? structuredClone(idbDrafts.get(key))
				: null;
		},
		async writeDraftIDB(key, journal) {
			if (faults.writeDraftIDB) throw faults.writeDraftIDB;
			idbDrafts.set(key, structuredClone(journal));
		},
		async removeDraftIDB(key) {
			if (faults.removeDraftIDB) throw faults.removeDraftIDB;
			idbDrafts.delete(key);
		},
		async readCheckpointsIDB(key) {
			if (faults.readCheckpointsIDB) throw faults.readCheckpointsIDB;
			return idbCheckpoints.has(key)
				? structuredClone(idbCheckpoints.get(key))
				: null;
		},
		async writeCheckpointsIDB(key, record) {
			if (faults.writeCheckpointsIDB) throw faults.writeCheckpointsIDB;
			idbCheckpoints.set(key, structuredClone(record));
		},
	};
}

function createMockSqliteWorker({ failType = null, hangType = null } = {}) {
	const listeners = { message: [], error: [], messageerror: [] };
	let engine = createSqliteEngine(SQL);
	let queue = Promise.resolve();
	let terminated = false;

	const dispatch = (type, ev) => {
		for (const fn of [...listeners[type]]) fn(ev);
	};

	return {
		addEventListener(type, fn) {
			listeners[type]?.push(fn);
		},
		postMessage({ id, type, payload = {} }) {
			if (terminated || hangType === type) return;
			queue = queue
				.then(async () => {
					if (terminated) return;
					if (failType === type) {
						throw new HtmlXLError(
							ERROR_CODES.DB_QUERY_FAILED,
							`Injected failure on ${type}`,
							{ module: 'sqlite' },
						);
					}
					let result;
					switch (type) {
						case WORKER_MSG_TYPES.INIT:
							result = engine.init({
								...payload,
								bytes: payload.buffer
									? new Uint8Array(payload.buffer)
									: null,
							});
							break;
						case WORKER_MSG_TYPES.ALL:
							result = engine.all(payload.sql, payload.params);
							break;
						case WORKER_MSG_TYPES.GET:
							result = engine.get(payload.sql, payload.params);
							break;
						case WORKER_MSG_TYPES.SCALAR:
							result = engine.scalar(payload.sql, payload.params);
							break;
						case WORKER_MSG_TYPES.RUN:
							result = engine.run(
								payload.sql,
								payload.params,
								payload.metaUpdates || null,
							);
							break;
						case WORKER_MSG_TYPES.TRANSACTION:
							result = engine.transaction(
								payload.operations,
								payload.metaUpdates || null,
							);
							break;
						case WORKER_MSG_TYPES.EXPORT: {
							const bytes = engine.exportBytes();
							result = { buffer: bytes.buffer };
							break;
						}
						case WORKER_MSG_TYPES.META_READ:
							result = engine.readMeta();
							break;
						case WORKER_MSG_TYPES.META_WRITE:
							result = engine.writeMeta(payload.entries);
							break;
						case WORKER_MSG_TYPES.DISPOSE:
							engine?.dispose();
							engine = null;
							result = { disposed: true };
							break;
						default:
							throw new Error(`Unknown type ${type}`);
					}
					dispatch('message', { data: { id, ok: true, result } });
				})
				.catch((err) => {
					if (!terminated) {
						dispatch('message', {
							data: {
								id,
								ok: false,
								error: serializeWorkerError(err),
							},
						});
					}
				});
		},
		terminate() {
			terminated = true;
			engine?.dispose();
			engine = null;
		},
	};
}

function makeEnv() {
	return {
		EventTarget,
		CustomEvent,
		document: {
			createElement: () => ({}),
			addEventListener() {},
			removeEventListener() {},
		},
		location: { protocol: 'file:' },
		isSecureContext: true,
		Worker: function FakeWorker() {},
		WebAssembly: { instantiate: async () => ({}) },
		Blob,
		localStorage: {},
		indexedDB: {},
		crypto: globalThis.crypto,
	};
}

async function setupStatefulHarness({
	schemaSql = 'CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL, note TEXT);',
	initialMode = 'new',
	initialBytes = null,
	backend = createInMemoryStorageBackend(),
	workerOptions = {},
	requestTimeoutMs = 5000,
	allowManualOnly = false,
	documentId = 'doc-001',
} = {}) {
	const sqliteMod = createSqliteModule({
		createWorker: () => createMockSqliteWorker(workerOptions),
		schemaSql,
		initialMode,
		initialBytes,
		requestTimeoutMs,
	});
	const app = createCoreRuntime({
		config: {
			app: { id: 'ledger-app', name: 'Ledger', version: '0.1.0' },
			profile: 'stateful',
		},
		modules: [sqliteMod],
		env: makeEnv(),
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	await app.start();
	const initResult = getSqliteInternal(app.db).getInitResult();
	const store = createPersistenceStore({
		appId: 'ledger-app',
		documentId,
		backend,
	});
	const coordinator = createPersistenceCoordinator({
		appId: 'ledger-app',
		documentId,
		dbApi: app.db,
		store,
		events: app.events,
		initialMeta: initResult.meta,
		initialFileRevision: Number(initResult.meta.data_revision || 0),
		autosave: false,
		allowManualOnly,
		env: makeEnv(),
	});
	return { app, store, backend, coordinator };
}

test('draft codec round-trips primitives, BigInt, Uint8Array BLOB, and rejects unsupported types', () => {
	const blob = new Uint8Array([0, 42, 255]);
	const encodedArr = encodeDraftParams([
		null,
		'한글',
		3.14,
		9007199254740993n,
		blob,
	]);
	const jsonRoundTrip = JSON.parse(JSON.stringify(encodedArr));
	const decodedArr = decodeDraftParams(jsonRoundTrip);
	assert.equal(decodedArr[0], null);
	assert.equal(decodedArr[1], '한글');
	assert.equal(decodedArr[2], 3.14);
	assert.equal(decodedArr[3], 9007199254740993n);
	assert.deepEqual(Array.from(decodedArr[4]), [0, 42, 255]);

	const encodedObj = encodeDraftParams({ ':id': 1n, ':b': blob });
	const decodedObj = decodeDraftParams(
		JSON.parse(JSON.stringify(encodedObj)),
	);
	assert.equal(decodedObj[':id'], 1n);
	assert.deepEqual(Array.from(decodedObj[':b']), [0, 42, 255]);

	for (const bad of [
		[undefined],
		[NaN],
		[Infinity],
		[() => {}],
		[{ a: 1 }],
	]) {
		assert.throws(
			() => encodeDraftParams(bad),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DRAFT_WRITE_FAILED,
		);
	}
});

test('stage() defers SQL until checkpoint, preserves FIFO before immediate run(), and coalesces only replaceable keys', async () => {
	const { app, coordinator } = await setupStatefulHarness();
	try {
		await app.db.run(
			'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
			[1, 100000, 'init'],
		);

		// Replaceable deferred edits coalesce on identical key
		const s1 = await coordinator.stage({
			key: 'acc:1:note',
			replaceable: true,
			sql: 'UPDATE accounts SET note = ? WHERE id = ?',
			params: ['draft-1', 1],
		});
		const s2 = await coordinator.stage({
			key: 'acc:1:note',
			replaceable: true,
			sql: 'UPDATE accounts SET note = ? WHERE id = ?',
			params: ['draft-2', 1],
		});
		assert.equal(s1.coalesced, false);
		assert.equal(s2.coalesced, true);

		// Deferred edit is NOT yet visible in SQLite before checkpoint or immediate write
		assert.equal(
			await app.db.scalar('SELECT note FROM accounts WHERE id = 1'),
			'init',
		);

		// Non-replaceable cumulative ops MUST NEVER coalesce even with same key
		const c1 = await coordinator.stage({
			key: 'acc:1:balance',
			replaceable: false,
			sql: 'UPDATE accounts SET balance = balance + ? WHERE id = ?',
			params: [10000, 1],
		});
		const c2 = await coordinator.stage({
			key: 'acc:1:balance',
			replaceable: false,
			sql: 'UPDATE accounts SET balance = balance + ? WHERE id = ?',
			params: [20000, 1],
		});
		assert.equal(c1.coalesced, false);
		assert.equal(c2.coalesced, false);

		// Immediate run() flushes earlier staged ops in FIFO order first!
		await app.db.run(
			'UPDATE accounts SET balance = balance + ? WHERE id = ?',
			[5000, 1],
		);
		const row = await app.db.get(
			'SELECT balance, note FROM accounts WHERE id = 1',
		);
		assert.equal(row.note, 'draft-2');
		assert.equal(row.balance, 135000);
	} finally {
		coordinator.dispose();
		await app.dispose();
	}
});

test('crash boundaries preserve exact 100,000 + 30,000 = 130,000 value and never duplicate to 160,000', async () => {
	const backend = createInMemoryStorageBackend();
	const h1 = await setupStatefulHarness({ backend });

	// Seed base balance = 100,000 and checkpoint cleanly to IDB
	await h1.app.db.run(
		'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
		[1, 100000, 'base'],
	);
	const baseCp = await h1.coordinator.checkpoint();
	const baseBytes = baseCp.bytes;
	const baseStatus = h1.coordinator.getStatus();
	assert.equal(baseStatus.revisions.database, 1);
	assert.equal(baseStatus.revisions.checkpoint, 1);

	// Boundary A: Crash AFTER Draft persisted (stage +30,000), BEFORE SQL COMMIT
	await h1.coordinator.stage({
		sql: 'UPDATE accounts SET balance = balance + ? WHERE id = ?',
		params: [30000, 1],
	});
	const draftAfterStage = structuredClone(
		(await h1.store.loadDraft()).lsJournal,
	);
	assert.ok(draftAfterStage, 'Draft must be persisted in LS');

	// Simulate fresh restart from baseBytes + draftAfterStage
	const recA = await setupStatefulHarness({
		initialMode: 'embedded',
		initialBytes: baseBytes,
	});
	const recAClient = getSqliteInternal(recA.app.db).client;
	const recAMeta = await recAClient.readMeta();
	const replayA = await replayVerifiedDrafts({
		client: recAClient,
		journal: draftAfterStage,
		expectedLineageId: recAMeta.lineage_id,
		appliedThrough: Number(recAMeta.applied_through || 0),
		currentRevision: Number(recAMeta.data_revision || 0),
	});
	assert.equal(replayA.replayedCount, 1);
	assert.equal(
		await recA.app.db.scalar('SELECT balance FROM accounts WHERE id = 1'),
		130000,
	);
	recA.coordinator.dispose();
	await recA.app.dispose();

	// Boundary B: Immediate run (+30,000) COMMITS in memory, crash BEFORE next Snapshot
	// First flush the staged +30,000 cleanly on a fresh harness from baseBytes
	const h2 = await setupStatefulHarness({
		initialMode: 'embedded',
		initialBytes: baseBytes,
	});
	await h2.app.db.run(
		'UPDATE accounts SET balance = balance + ? WHERE id = ?',
		[30000, 1],
	);
	assert.equal(
		await h2.app.db.scalar('SELECT balance FROM accounts WHERE id = 1'),
		130000,
	);
	const draftAfterCommit = structuredClone(
		(await h2.store.loadDraft()).lsJournal,
	);
	h2.coordinator.dispose();
	await h2.app.dispose();

	// Simulate crash before Snapshot -> reload baseBytes (100,000) + draftAfterCommit
	const recB = await setupStatefulHarness({
		initialMode: 'embedded',
		initialBytes: baseBytes,
	});
	const recBClient = getSqliteInternal(recB.app.db).client;
	const recBMeta = await recBClient.readMeta();
	await replayVerifiedDrafts({
		client: recBClient,
		journal: draftAfterCommit,
		expectedLineageId: recBMeta.lineage_id,
		appliedThrough: Number(recBMeta.applied_through || 0),
		currentRevision: Number(recBMeta.data_revision || 0),
	});
	assert.equal(
		await recB.app.db.scalar('SELECT balance FROM accounts WHERE id = 1'),
		130000,
	);
	recB.coordinator.dispose();
	await recB.app.dispose();

	// Boundary C: Snapshot persisted to IDB (130,000), crash BEFORE Draft cleanup!
	backend.faults.removeDraftLS = new Error(
		'Simulated crash before LS cleanup',
	);
	const cpAfterAdd = await h1.coordinator.checkpoint();
	const snapBytes130 = cpAfterAdd.bytes;
	const uncleanedDraft = structuredClone(
		(await h1.store.loadDraft()).lsJournal,
	);
	assert.ok(uncleanedDraft, 'Uncleaned draft still remains in LS');
	delete backend.faults.removeDraftLS;

	const recC = await setupStatefulHarness({
		initialMode: 'embedded',
		initialBytes: snapBytes130,
	});
	const recCClient = getSqliteInternal(recC.app.db).client;
	const recCMeta = await recCClient.readMeta();
	const replayC = await replayVerifiedDrafts({
		client: recCClient,
		journal: uncleanedDraft,
		expectedLineageId: recCMeta.lineage_id,
		appliedThrough: Number(recCMeta.applied_through || 0),
		currentRevision: Number(recCMeta.data_revision || 0),
	});
	assert.equal(
		replayC.replayedCount,
		0,
		'Already-applied op must NOT replay',
	);
	assert.equal(
		await recC.app.db.scalar('SELECT balance FROM accounts WHERE id = 1'),
		130000,
		'Must NEVER duplicate to 160,000',
	);
	recC.coordinator.dispose();
	await recC.app.dispose();

	// Verify RC07 max-2 snapshot history retention in IDB
	const snapshots = await h1.store.loadSnapshots();
	assert.equal(snapshots.length, 2);
	assert.equal(snapshots[0].dataRevision > snapshots[1].dataRevision, true);

	h1.coordinator.dispose();
	await h1.app.dispose();
});

test('cancelled SQL is never replayed, cancel-write failure restricts edits, and uncertain ops block auto-replay', async () => {
	// 1. Rolled-back SQL marked cancelled and skipped on replay
	const backend1 = createInMemoryStorageBackend();
	const h1 = await setupStatefulHarness({ backend: backend1 });
	await h1.app.db.run(
		'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
		[1, 100, 'ok'],
	);
	const baseCp = await h1.coordinator.checkpoint();
	await assert.rejects(
		() =>
			h1.app.db.run(
				'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
				[1, 999, 'duplicate-pk-fail'],
			),
		HtmlXLError,
	);
	const journal1 = h1.coordinator.getJournalSnapshot();
	const lastEntry = journal1.entries[journal1.entries.length - 1];
	assert.equal(lastEntry.status, DRAFT_ENTRY_STATUS.CANCELLED);

	// Replay on base snapshot skips cancelled entry cleanly
	const rec1 = await setupStatefulHarness({
		initialMode: 'embedded',
		initialBytes: baseCp.bytes,
	});
	const rec1Client = getSqliteInternal(rec1.app.db).client;
	const rec1Meta = await rec1Client.readMeta();
	const rep1 = await replayVerifiedDrafts({
		client: rec1Client,
		journal: journal1,
		expectedLineageId: rec1Meta.lineage_id,
		appliedThrough: Number(rec1Meta.applied_through || 0),
		currentRevision: Number(rec1Meta.data_revision || 0),
	});
	assert.equal(rep1.replayedCount, 0);
	assert.equal(rep1.skippedCancelledCount, 1);
	rec1.coordinator.dispose();
	await rec1.app.dispose();
	h1.coordinator.dispose();
	await h1.app.dispose();

	// 2. Worker timeout -> uncertain status -> writes restricted AND auto-replay refused
	const backend2 = createInMemoryStorageBackend();
	const h2 = await setupStatefulHarness({
		backend: backend2,
		workerOptions: { hangType: WORKER_MSG_TYPES.RUN },
		requestTimeoutMs: 50,
	});
	await assert.rejects(
		() =>
			h2.app.db.run(
				'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
				[1, 50, 'uncertain'],
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.WORKER_TERMINATED,
	);
	assert.equal(h2.coordinator.getStatus().storageMode, 'read-only');
	await assert.rejects(
		() =>
			h2.coordinator.stage({
				sql: 'UPDATE accounts SET balance = 0',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);
	const uncertainJournal = h2.coordinator.getJournalSnapshot();
	assert.equal(
		uncertainJournal.entries[0].status,
		DRAFT_ENTRY_STATUS.UNCERTAIN,
	);

	// Auto-replay MUST refuse uncertain entries
	const rec2 = await setupStatefulHarness();
	const rec2Client = getSqliteInternal(rec2.app.db).client;
	await assert.rejects(
		() =>
			replayVerifiedDrafts({
				client: rec2Client,
				journal: uncertainJournal,
				expectedLineageId: uncertainJournal.lineageId,
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);
	rec2.coordinator.dispose();
	await rec2.app.dispose();
	h2.coordinator.dispose();
	await h2.app.dispose();
});

test('LS quota failure falls back to IDB draft, IDB abort preserves prior snapshot & draft, and dual failure enforces consent', async () => {
	// 1. LS QuotaExceededError -> automatic one-way fallback to IDB draft
	const backend = createInMemoryStorageBackend();
	const h1 = await setupStatefulHarness({ backend });
	backend.faults.writeDraftLS = new Error('QuotaExceededError');

	await h1.app.db.run(
		'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
		[1, 500, 'saved-in-idb-draft'],
	);
	assert.equal(h1.coordinator.getStatus().storageMode, 'fallback');
	assert.equal(backend.idbDrafts.has(h1.store.draftKey), true);

	await h1.coordinator.checkpoint();
	const snapsBeforeFail = await h1.store.loadSnapshots();
	assert.equal(snapsBeforeFail.length, 1);

	// 2. IDB checkpoint abort preserves prior valid snapshot AND keeps draft
	await h1.coordinator.stage({
		sql: 'UPDATE accounts SET balance = 600 WHERE id = 1',
	});
	backend.faults.writeCheckpointsIDB = new Error('IDBTransactionAborted');
	await assert.rejects(
		() => h1.coordinator.checkpoint(),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CHECKPOINT_FAILED,
	);
	delete backend.faults.writeCheckpointsIDB;
	const snapsAfterFail = await h1.store.loadSnapshots();
	assert.equal(snapsAfterFail.length, 1, 'Previous valid snapshot preserved');
	assert.equal(
		backend.idbDrafts.has(h1.store.draftKey),
		true,
		'Draft preserved when snapshot failed',
	);

	// File save export still works even if IDB fails!
	const exportInfo = await h1.coordinator.prepareExportForFileSave();
	assert.ok(exportInfo.bytes.byteLength > 0);
	assert.equal(
		await h1.app.db.scalar('SELECT balance FROM accounts WHERE id = 1'),
		600,
	);

	h1.coordinator.dispose();
	await h1.app.dispose();

	// 3. Both LS & IDB fail -> blocked until explicit allowManualOnly consent
	const deadBackend = createInMemoryStorageBackend({
		writeDraftLS: new Error('LS denied'),
		writeDraftIDB: new Error('IDB denied'),
	});
	const h2 = await setupStatefulHarness({ backend: deadBackend });
	await assert.rejects(
		() =>
			h2.app.db.run(
				'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
				[1, 10, 'blocked'],
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DRAFT_WRITE_FAILED,
	);
	assert.equal(h2.coordinator.getStatus().storageMode, 'read-only');

	// User consents to manual-only mode
	h2.coordinator.configure({ allowManualOnly: true });
	assert.equal(h2.coordinator.getStatus().storageMode, 'manual-only');
	await h2.app.db.run(
		'INSERT INTO accounts(id, balance, note) VALUES (?, ?, ?)',
		[1, 10, 'manual-only-ok'],
	);
	assert.equal(
		await h2.app.db.scalar('SELECT note FROM accounts WHERE id = 1'),
		'manual-only-ok',
	);
	h2.coordinator.dispose();
	await h2.app.dispose();
});
