import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import {
	assertRequiredCapabilities,
	createCoreRuntime,
	detectCapabilities,
	ERROR_CODES,
	HtmlXLError,
	LIFECYCLE_STATUS,
} from '../runtime/core/index.js';
import {
	base64ToBytes,
	bytesToBase64,
	createSqliteEngine,
	createSqliteModule,
	createSqliteWorkerClient,
	getSqliteInternal,
	WORKER_MSG_TYPES,
} from '../runtime/sqlite/index.js';
import { serializeWorkerError } from '../runtime/sqlite/protocol.js';

const SQL = await initSqlJs();

function createMockSqliteWorker({
	delayMs = 0,
	crashOnType = null,
	malformedOnType = null,
	hangOnType = null,
} = {}) {
	const listeners = { message: [], error: [], messageerror: [] };
	let engine = createSqliteEngine(SQL);
	let queue = Promise.resolve();
	let terminated = false;

	function dispatch(type, event) {
		for (const fn of [...listeners[type]]) {
			fn(event);
		}
	}

	async function handle(type, payload = {}) {
		if (delayMs > 0) {
			await new Promise((r) => setTimeout(r, delayMs));
		}
		if (type === WORKER_MSG_TYPES.DISPOSE) {
			engine?.dispose();
			engine = null;
			return { disposed: true };
		}
		switch (type) {
			case WORKER_MSG_TYPES.INIT:
				return engine.init({
					...payload,
					bytes: payload.buffer
						? new Uint8Array(payload.buffer)
						: null,
				});
			case WORKER_MSG_TYPES.ALL:
				return engine.all(payload.sql, payload.params);
			case WORKER_MSG_TYPES.GET:
				return engine.get(payload.sql, payload.params);
			case WORKER_MSG_TYPES.SCALAR:
				return engine.scalar(payload.sql, payload.params);
			case WORKER_MSG_TYPES.RUN:
				return engine.run(
					payload.sql,
					payload.params,
					payload.metaUpdates || null,
				);
			case WORKER_MSG_TYPES.TRANSACTION:
				return engine.transaction(
					payload.operations,
					payload.metaUpdates || null,
				);
			case WORKER_MSG_TYPES.EXPORT: {
				const bytes = engine.exportBytes();
				return { buffer: bytes.buffer };
			}
			case WORKER_MSG_TYPES.VALIDATE:
				return engine.validate(payload);
			case WORKER_MSG_TYPES.META_READ:
				return engine.readMeta();
			case WORKER_MSG_TYPES.META_WRITE:
				return engine.writeMeta(payload.entries);
			case WORKER_MSG_TYPES.USER_VERSION_GET:
				return engine.getUserVersion();
			case WORKER_MSG_TYPES.MIGRATE:
				return engine.applyMigration(payload);
			case WORKER_MSG_TYPES.DUPLICATE_SNAPSHOT: {
				const bytes = engine.duplicateWithNewMeta(
					payload.metaOverrides || {},
				);
				return { buffer: bytes.buffer };
			}
			default:
				throw new HtmlXLError(
					ERROR_CODES.DB_QUERY_FAILED,
					`Unknown type ${type}`,
					{ module: 'sqlite' },
				);
		}
	}

	return {
		addEventListener(type, fn) {
			listeners[type]?.push(fn);
		},
		postMessage(msg) {
			if (terminated) return;
			const { id, type, payload } = msg;
			if (hangOnType === type) {
				return;
			}
			queue = queue
				.then(async () => {
					if (terminated) return;
					if (crashOnType === type) {
						dispatch('error', {
							message: 'Simulated Worker crash',
							preventDefault() {},
						});
						return;
					}
					if (malformedOnType === type) {
						dispatch('message', { data: { broken: true } });
						return;
					}
					const result = await handle(type, payload);
					if (!terminated) {
						dispatch('message', { data: { id, ok: true, result } });
					}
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

function makeStatefulBrowserEnv() {
	return {
		EventTarget,
		CustomEvent,
		document: { createElement: () => ({}) },
		location: { protocol: 'file:' },
		isSecureContext: true,
		Worker: function FakeWorker() {},
		WebAssembly: { instantiate: async () => ({}) },
		Blob,
		localStorage: {},
		indexedDB: {},
	};
}

const SAMPLE_SCHEMA = `
	CREATE TABLE parents (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL
	);
	CREATE TABLE notes (
		id INTEGER PRIMARY KEY,
		parent_id INTEGER REFERENCES parents(id),
		val INTEGER,
		score REAL,
		title TEXT NOT NULL,
		blob_data BLOB
	);
`;

test('SQLite module integrates with Core, exposes only public DB API, and executes CRUD/types/precision/rollback', async () => {
	const sqliteMod = createSqliteModule({
		createWorker: () => createMockSqliteWorker(),
		schemaSql: SAMPLE_SCHEMA,
		schemaVersion: 2,
	});

	const app = createCoreRuntime({
		config: {
			app: { id: 'notes-w04', name: 'Notes', version: '0.1.0' },
			profile: 'stateful',
		},
		modules: [sqliteMod],
		env: makeStatefulBrowserEnv(),
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await app.start();
	assert.equal(app.status, LIFECYCLE_STATUS.RUNNING);
	assert.deepEqual(Object.keys(app.db).sort(), [
		'all',
		'get',
		'run',
		'scalar',
		'transaction',
	]);
	assert.equal('worker' in app.db, false, 'Must not expose raw worker');
	assert.equal('engine' in app.db, false, 'Must not expose raw engine');

	// Insert parent and verify CRUD + positional/named bind + types + 64-bit integer precision
	const blob = new Uint8Array([0, 1, 2, 127, 128, 255]);
	const bigIntVal = 9007199254740993n; // 2^53 + 1

	await app.db.run('INSERT INTO parents(id, name) VALUES (?, ?)', [
		1,
		'__htmlxl_meta', // literal data containing reserved name is allowed!
	]);
	await app.db.transaction([
		{
			sql: 'INSERT INTO notes(id, parent_id, val, score, title, blob_data) VALUES (:id, :pid, :val, :score, :title, :blob)',
			params: {
				':id': 1,
				':pid': 1,
				':val': Number.MAX_SAFE_INTEGER,
				':score': 98.5,
				':title': '한글 노트 🚀',
				':blob': blob,
			},
		},
		{
			sql: 'INSERT INTO notes(id, parent_id, val, score, title, blob_data) VALUES (?, ?, ?, ?, ?, ?)',
			params: [2, 1, bigIntVal, 1.0, 'BigInt Note', null],
		},
	]);

	const row1 = await app.db.get('SELECT * FROM notes WHERE id = :id', {
		':id': 1,
	});
	const row2 = await app.db.get('SELECT * FROM notes WHERE id = ?', [2]);
	const count = await app.db.scalar('SELECT COUNT(*) FROM notes');
	const allRows = await app.db.all('SELECT id, title FROM notes ORDER BY id');

	assert.equal(count, 2);
	assert.equal(allRows.length, 2);
	assert.equal(typeof row1.val, 'number');
	assert.equal(row1.val, Number.MAX_SAFE_INTEGER);
	assert.equal(row1.score, 98.5);
	assert.equal(row1.title, '한글 노트 🚀');
	assert.deepEqual(Array.from(row1.blob_data), Array.from(blob));
	assert.equal(row2.val, bigIntVal, '64-bit integer must not silently round');
	assert.equal(row2.blob_data, null);

	// Transaction rollback atomicity on FK violation
	await assert.rejects(
		() =>
			app.db.transaction([
				{
					sql: 'INSERT INTO parents(id, name) VALUES (?, ?)',
					params: [2, 'rollback-me'],
				},
				{
					sql: 'INSERT INTO notes(id, parent_id, title) VALUES (?, ?, ?)',
					params: [99, 77777, 'orphan'],
				},
			]),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DB_QUERY_FAILED,
	);
	assert.equal(
		await app.db.scalar('SELECT COUNT(*) FROM parents WHERE id = ?', [2]),
		0,
	);

	// Export -> Base64 -> reopen in fresh embedded mode, verify FK & data preserved
	const internal = getSqliteInternal(app.db);
	const exported = await internal.client.exportBytes();
	const b64 = bytesToBase64(exported);
	const decoded = base64ToBytes(b64);
	assert.deepEqual(Array.from(decoded), Array.from(exported));

	// FK still enforced on live DB after export
	await assert.rejects(
		() =>
			app.db.run(
				'INSERT INTO notes(id, parent_id, title) VALUES (?, ?, ?)',
				[100, 88888, 'orphan-after-export'],
			),
		HtmlXLError,
	);

	await app.dispose();
	assert.equal(app.status, LIFECYCLE_STATUS.DISPOSED);

	// Reopen embedded DB in a new instance
	const embeddedMod = createSqliteModule({
		createWorker: () => createMockSqliteWorker(),
		initialMode: 'embedded',
		initialBytes: decoded,
	});
	const app2 = createCoreRuntime({
		config: {
			app: { id: 'notes-w04', name: 'Notes', version: '0.1.0' },
			profile: 'stateful',
		},
		modules: [embeddedMod],
		env: makeStatefulBrowserEnv(),
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	await app2.start();
	assert.equal(
		await app2.db.scalar('SELECT title FROM notes WHERE id = 1'),
		'한글 노트 🚀',
	);
	assert.equal(
		await app2.db.scalar('SELECT val FROM notes WHERE id = 2'),
		bigIntVal,
	);
	assert.equal(await getSqliteInternal(app2.db).client.getUserVersion(), 2);
	await app2.dispose();
});

test('SQL safety guards block multi-statement, read-only bypasses, DDL/PRAGMA/tx-control, and __htmlxl_meta mutations', async () => {
	const eng = createSqliteEngine(SQL);
	eng.init({
		mode: 'new',
		appId: 'guard-app',
		schemaSql: SAMPLE_SCHEMA,
	});

	try {
		// Multi-statement blocked
		assert.throws(
			() =>
				eng.all(
					'SELECT 1; INSERT INTO parents(id, name) VALUES (1, "x");',
				),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DB_QUERY_FAILED,
		);

		// Read-only bypass vectors blocked
		for (const sql of [
			"INSERT INTO parents(id, name) VALUES (1, 'x')",
			"WITH c AS (SELECT 1 AS id, 'x' AS n) INSERT INTO parents(id, name) SELECT id, n FROM c",
			'PRAGMA query_only = OFF',
			'PRAGMA user_version = 99',
			"ATTACH DATABASE ':memory:' AS evil",
			'BEGIN TRANSACTION',
			'DROP TABLE parents',
		]) {
			assert.throws(
				() => eng.all(sql),
				HtmlXLError,
				`Expected read-only block for: ${sql}`,
			);
		}

		// Write API blocks tx-control, DDL, PRAGMA, pure SELECT, and __htmlxl_meta
		for (const sql of [
			'BEGIN',
			'COMMIT',
			'ROLLBACK',
			'PRAGMA foreign_keys = OFF',
			'PRAGMA user_version = 99',
			'DROP TABLE __htmlxl_meta',
			'ALTER TABLE __htmlxl_meta RENAME TO stolen',
			"UPDATE __htmlxl_meta SET value = 'hacked'",
			'DELETE FROM __htmlxl_meta',
			'SELECT 1',
			'WITH c AS (SELECT 1) SELECT * FROM c',
		]) {
			assert.throws(
				() => eng.run(sql),
				HtmlXLError,
				`Expected write block for: ${sql}`,
			);
		}

		// Meta remains completely untouched
		assert.equal(eng.readMeta().app_id, 'guard-app');
	} finally {
		eng.dispose();
	}
});

test('corrupted/missing embedded DB bytes and app_id mismatch fail explicitly without creating empty DB', () => {
	const eng = createSqliteEngine(SQL);
	assert.throws(
		() =>
			eng.init({
				mode: 'embedded',
				bytes: new Uint8Array(0),
				appId: 'a',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	assert.throws(
		() =>
			eng.init({
				mode: 'embedded',
				bytes: new Uint8Array(256).fill(0x41),
				appId: 'a',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);

	// Valid DB for app-A rejected when opened as app-B
	eng.init({ mode: 'new', appId: 'app-a', schemaSql: SAMPLE_SCHEMA });
	const appABytes = eng.exportBytes();
	eng.dispose();

	const eng2 = createSqliteEngine(SQL);
	assert.throws(
		() => eng2.init({ mode: 'embedded', bytes: appABytes, appId: 'app-b' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	eng2.dispose();
});

test('Worker client handles FIFO ordering, crash, malformed response, and timeout without dangling Promises', async () => {
	// 1. FIFO ordering under async delay
	const fifoClient = createSqliteWorkerClient({
		createWorker: () => createMockSqliteWorker({ delayMs: 5 }),
	});
	await fifoClient.init({
		mode: 'new',
		appId: 'fifo-app',
		schemaSql: 'CREATE TABLE log (seq INTEGER PRIMARY KEY);',
	});
	await Promise.all([
		fifoClient.run('INSERT INTO log(seq) VALUES (?)', [1]),
		fifoClient.run('INSERT INTO log(seq) VALUES (?)', [2]),
		fifoClient.run('INSERT INTO log(seq) VALUES (?)', [3]),
	]);
	const seqs = (
		await fifoClient.all('SELECT seq FROM log ORDER BY rowid')
	).map((r) => r.seq);
	assert.deepEqual(seqs, [1, 2, 3]);
	await fifoClient.dispose();

	// 2. Worker crash rejects all pending Promises and fires termination hook
	let terminatedErr = null;
	const crashClient = createSqliteWorkerClient({
		createWorker: () =>
			createMockSqliteWorker({ crashOnType: WORKER_MSG_TYPES.ALL }),
		onWorkerTerminated(err) {
			terminatedErr = err;
		},
	});
	await crashClient.init({ mode: 'new', appId: 'crash-app' });
	await assert.rejects(
		() => crashClient.all('SELECT 1'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.WORKER_TERMINATED,
	);
	assert.ok(terminatedErr instanceof HtmlXLError);
	assert.equal(crashClient.isAlive(), false);

	// 3. Malformed protocol response terminates cleanly
	const malformedClient = createSqliteWorkerClient({
		createWorker: () =>
			createMockSqliteWorker({
				malformedOnType: WORKER_MSG_TYPES.SCALAR,
			}),
	});
	await malformedClient.init({ mode: 'new', appId: 'malformed-app' });
	await assert.rejects(
		() => malformedClient.scalar('SELECT 1'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.WORKER_TERMINATED,
	);
	assert.equal(malformedClient.isAlive(), false);

	// 4. Request timeout rejects cleanly instead of hanging forever
	const timeoutClient = createSqliteWorkerClient({
		createWorker: () =>
			createMockSqliteWorker({ hangOnType: WORKER_MSG_TYPES.SCALAR }),
		requestTimeoutMs: 60,
	});
	await timeoutClient.init({ mode: 'new', appId: 'timeout-app' });
	await assert.rejects(
		() => timeoutClient.scalar('SELECT 1'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.WORKER_TERMINATED,
	);
	await timeoutClient.dispose();
});
