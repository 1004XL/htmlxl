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
	DRAFT_ENTRY_STATUS,
} from '../runtime/draft/index.js';
import {
	computeSha256Hex,
	createPersistenceCoordinator,
} from '../runtime/checkpoint/index.js';
import {
	acquireDocumentLock,
	createRecoveryController,
	evaluateRecoveryState,
	findLatestValidSnapshot,
} from '../runtime/recovery/index.js';

const SQL = await initSqlJs();

function makeValidSnapshotBytes(appId, docId, lineageId, rev, snapId) {
	const eng = createSqliteEngine(SQL);
	eng.init({
		mode: 'new',
		appId,
		schemaSql: 'CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);',
		initialMeta: {
			document_id: docId,
			lineage_id: lineageId,
			data_revision: String(rev),
			snapshot_id: snapId,
			applied_through: String(rev),
		},
	});
	eng.run('INSERT INTO items(id, val) VALUES (?, ?)', [
		rev,
		`rev-${rev}-${lineageId}`,
	]);
	const bytes = eng.exportBytes();
	eng.dispose();
	return bytes;
}

test('evaluateRecoveryState detects diverged lineage, same-rev branch, backup HTML, and uncertain draft without auto-merge', () => {
	const snap = {
		appId: 'app1',
		documentId: 'doc1',
		lineageId: 'lin-B',
		snapshotId: 'snap-B5',
		dataRevision: 5,
		bytes: new Uint8Array(128),
	};

	// 1. Diverged lineage -> conflict (never judge by revision alone)
	const div = evaluateRecoveryState({
		appId: 'app1',
		documentId: 'doc1',
		htmlState: 'embedded',
		htmlMeta: {
			data_revision: '4',
			lineage_id: 'lin-A',
			snapshot_id: 'snap-A4',
		},
		validSnapshot: snap,
	});
	assert.equal(div.action, 'conflict');
	assert.equal(div.reason, 'lineage-diverged');
	assert.equal(div.safeAutoRecover, false);

	// 2. Same revision, different snapshot ID -> conflict!
	const sameRev = evaluateRecoveryState({
		appId: 'app1',
		documentId: 'doc1',
		htmlState: 'embedded',
		htmlMeta: {
			data_revision: '5',
			lineage_id: 'lin-B',
			snapshot_id: 'snap-OTHER',
		},
		validSnapshot: snap,
	});
	assert.equal(sameRev.action, 'conflict');
	assert.equal(sameRev.reason, 'same-revision-different-snapshot');

	// 3. Backup HTML opened -> MUST NOT auto-apply newer snapshot!
	const backup = evaluateRecoveryState({
		appId: 'app1',
		documentId: 'doc1',
		htmlState: 'embedded',
		htmlIsBackup: true,
		htmlMeta: {
			data_revision: '2',
			lineage_id: 'lin-B',
			snapshot_id: 'snap-B2',
		},
		validSnapshot: snap,
	});
	assert.equal(backup.action, 'recovery-required');
	assert.equal(backup.reason, 'backup-opened');
	assert.equal(backup.safeAutoRecover, false);
	assert.ok(backup.choices.includes('independent-copy'));

	// 4. Uncertain draft entry -> MUST NOT auto-replay!
	const uncertain = evaluateRecoveryState({
		appId: 'app1',
		documentId: 'doc1',
		htmlState: 'embedded',
		htmlMeta: { data_revision: '5', lineage_id: 'lin-B' },
		validSnapshot: null,
		draftJournal: {
			lineageId: 'lin-B',
			entries: [
				{
					operationId: 'op-1',
					sequence: 6,
					status: DRAFT_ENTRY_STATUS.UNCERTAIN,
				},
			],
		},
	});
	assert.equal(uncertain.action, 'recovery-required');
	assert.equal(uncertain.reason, 'uncertain-draft');
	assert.equal(uncertain.safeAutoRecover, false);

	// 5. Proven continuous same-lineage ahead -> safe auto-recover
	const safe = evaluateRecoveryState({
		appId: 'app1',
		documentId: 'doc1',
		htmlState: 'embedded',
		htmlMeta: {
			data_revision: '4',
			lineage_id: 'lin-B',
			snapshot_id: 'snap-B4',
		},
		validSnapshot: snap,
	});
	assert.equal(safe.action, 'safe-auto-recover');
	assert.equal(safe.safeAutoRecover, true);
});

test('findLatestValidSnapshot falls back to previous valid snapshot when latest snapshot fails SHA-256 checksum', async () => {
	const goodBytes = makeValidSnapshotBytes(
		'app1',
		'doc1',
		'lin-1',
		1,
		'snap-1',
	);
	const goodHash = await computeSha256Hex(goodBytes);

	const tamperedBytes = new Uint8Array(goodBytes);
	tamperedBytes[tamperedBytes.length - 1] ^= 0xff; // Corrupt payload while keeping SQLite header

	const { validSnapshot, invalidSnapshots } = await findLatestValidSnapshot([
		{
			snapshotId: 'snap-2-corrupt',
			bytes: tamperedBytes,
			sha256: goodHash, // Mismatch!
		},
		{
			snapshotId: 'snap-1-valid',
			bytes: goodBytes,
			sha256: goodHash,
		},
	]);

	assert.equal(invalidSnapshots.length, 1);
	assert.equal(invalidSnapshots[0].snapshotId, 'snap-2-corrupt');
	assert.equal(validSnapshot.snapshotId, 'snap-1-valid');
});

test('acquireDocumentLock enforces exclusive Web Locks and degrades second tab to read-only', async () => {
	const heldLocks = new Set();
	const mockLocks = {
		request(name, options, callback) {
			if (heldLocks.has(name)) {
				return Promise.resolve(callback(null));
			}
			heldLocks.add(name);
			return Promise.resolve(callback({ name })).finally(() => {
				heldLocks.delete(name);
			});
		},
	};
	const env = { navigator: { locks: mockLocks } };

	const lock1 = await acquireDocumentLock({
		appId: 'app1',
		documentId: 'doc1',
		env,
	});
	assert.equal(lock1.supported, true);
	assert.equal(lock1.acquired, true);
	assert.equal(lock1.exclusive, true);

	const lock2 = await acquireDocumentLock({
		appId: 'app1',
		documentId: 'doc1',
		env,
	});
	assert.equal(lock2.supported, true);
	assert.equal(lock2.acquired, false);
	assert.equal(lock2.exclusive, false);

	lock1.release();
	await new Promise((r) => setTimeout(r, 10));

	const lock3 = await acquireDocumentLock({
		appId: 'app1',
		documentId: 'doc1',
		env,
	});
	assert.equal(lock3.acquired, true);
	lock3.release();

	// Unsupported Web Locks never claims exclusive guarantee
	const noLock = await acquireDocumentLock({
		appId: 'app1',
		documentId: 'doc1',
		env: {},
	});
	assert.equal(noLock.supported, false);
	assert.equal(noLock.exclusive, false);
	noLock.release();
});

test('Worker crash triggers 1x automatic restart & safe recovery, and stops on 2nd crash without Main Thread fallback', async () => {
	let crashTrigger = null;
	function createCrashableWorker() {
		const listeners = { message: [], error: [], messageerror: [] };
		let eng = createSqliteEngine(SQL);
		let q = Promise.resolve();
		let dead = false;

		crashTrigger = () => {
			if (dead) return;
			for (const fn of [...listeners.error]) {
				fn({ message: 'Simulated Worker crash', preventDefault() {} });
			}
		};

		return {
			addEventListener(type, fn) {
				listeners[type]?.push(fn);
			},
			postMessage({ id, type, payload = {} }) {
				if (dead) return;
				q = q
					.then(async () => {
						let result;
						switch (type) {
							case WORKER_MSG_TYPES.INIT:
								result = eng.init({
									...payload,
									bytes: payload.buffer
										? new Uint8Array(payload.buffer)
										: null,
								});
								break;
							case WORKER_MSG_TYPES.SCALAR:
								result = eng.scalar(
									payload.sql,
									payload.params,
								);
								break;
							case WORKER_MSG_TYPES.RUN:
								result = eng.run(
									payload.sql,
									payload.params,
									payload.metaUpdates || null,
								);
								break;
							case WORKER_MSG_TYPES.TRANSACTION:
								result = eng.transaction(
									payload.operations,
									payload.metaUpdates || null,
								);
								break;
							case WORKER_MSG_TYPES.EXPORT:
								result = { buffer: eng.exportBytes().buffer };
								break;
							case WORKER_MSG_TYPES.VALIDATE:
								result = eng.validate(payload);
								break;
							case WORKER_MSG_TYPES.META_READ:
								result = eng.readMeta();
								break;
							case WORKER_MSG_TYPES.META_WRITE:
								result = eng.writeMeta(payload.entries);
								break;
							case WORKER_MSG_TYPES.DISPOSE:
								eng?.dispose();
								eng = null;
								result = { disposed: true };
								break;
							default:
								throw new Error(`Unknown ${type}`);
						}
						if (!dead) {
							for (const fn of [...listeners.message]) {
								fn({ data: { id, ok: true, result } });
							}
						}
					})
					.catch((err) => {
						if (!dead) {
							for (const fn of [...listeners.message]) {
								fn({
									data: {
										id,
										ok: false,
										error: serializeWorkerError(err),
									},
								});
							}
						}
					});
			},
			terminate() {
				dead = true;
				eng?.dispose();
				eng = null;
			},
		};
	}

	const ls = new Map();
	const idbSnaps = new Map();
	const backend = {
		async readDraftLS(k) {
			return ls.has(k) ? JSON.parse(ls.get(k)) : null;
		},
		async writeDraftLS(k, v) {
			ls.set(k, JSON.stringify(v));
		},
		async removeDraftLS(k) {
			ls.delete(k);
		},
		async readDraftIDB() {
			return null;
		},
		async writeDraftIDB() {},
		async removeDraftIDB() {},
		async readCheckpointsIDB(k) {
			return idbSnaps.get(k) ?? null;
		},
		async writeCheckpointsIDB(k, v) {
			idbSnaps.set(k, structuredClone(v));
		},
	};

	const sqliteMod = createSqliteModule({
		createWorker: () => createCrashableWorker(),
		schemaSql: 'CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);',
	});
	const env = {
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
		crypto: globalThis.crypto,
	};
	const app = createCoreRuntime({
		config: {
			app: { id: 'crash-app', name: 'CrashApp', version: '0.1.0' },
			profile: 'stateful',
		},
		modules: [sqliteMod],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	await app.start();

	const store = createPersistenceStore({
		appId: 'crash-app',
		documentId: 'doc-c1',
		backend,
	});
	const coordinator = createPersistenceCoordinator({
		appId: 'crash-app',
		documentId: 'doc-c1',
		dbApi: app.db,
		store,
		events: app.events,
		initialMeta: getSqliteInternal(app.db).getInitResult().meta,
		autosave: false,
		env,
	});
	const recovery = createRecoveryController({
		appId: 'crash-app',
		documentId: 'doc-c1',
		schemaSql: 'CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);',
		dbApi: app.db,
		store,
		coordinator,
		dbBlock: { state: 'new', isBackup: false, bytes: null },
		events: app.events,
		env,
	});

	await app.db.run('INSERT INTO items(id, val) VALUES (?, ?)', [1, 'saved']);
	await coordinator.checkpoint();

	// 1st Worker crash -> automatic restart & safe recovery!
	const recoveredPromise = new Promise((res) =>
		app.events.addEventListener('storage:recovered', (e) => res(e.detail), {
			once: true,
		}),
	);
	crashTrigger();
	const rec1 = await recoveredPromise;
	assert.equal(rec1.source, 'worker-restart');
	assert.equal(rec1.workerRestartCount, 1);
	assert.equal(
		await app.db.scalar('SELECT val FROM items WHERE id = 1'),
		'saved',
	);

	// 2nd Worker crash -> exceeds 1x auto-restart limit -> stops editing & requires manual recovery!
	const requiredPromise = new Promise((res) =>
		app.events.addEventListener(
			'storage:recoveryrequired',
			(e) => res(e.detail),
			{ once: true },
		),
	);
	crashTrigger();
	const rec2 = await requiredPromise;
	assert.equal(rec2.required, true);
	assert.equal(rec2.reason, 'worker-restart-limit-exceeded');
	assert.equal(coordinator.getStatus().storageMode, 'read-only');

	// Manual user selection: 'defer' preserves data & stays read-only
	const deferred = await recovery.recover('defer');
	assert.equal(deferred.status, 'deferred');
	assert.equal(coordinator.getStatus().storageMode, 'read-only');

	// Invalid choice rejected cleanly
	await assert.rejects(
		() => recovery.recover('auto-merge'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);

	recovery.dispose();
	coordinator.dispose();
	await app.dispose();
});
