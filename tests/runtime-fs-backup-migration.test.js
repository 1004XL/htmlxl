import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import {
	assertRequiredCapabilities,
	createCoreRuntime,
	detectCapabilities,
	ERROR_CODES,
} from '../runtime/core/index.js';
import {
	bytesToBase64,
	createSqliteEngine,
	createSqliteModule,
	WORKER_MSG_TYPES,
} from '../runtime/sqlite/index.js';
import { serializeWorkerError } from '../runtime/sqlite/protocol.js';
import {
	composeSelfSavedHtml,
	createPersistenceModule,
	extractExternalHtmlDataBlock,
} from '../runtime/selfsave/index.js';
import { planMigrationPath } from '../runtime/migration/index.js';

const SQL = await initSqlJs();

function makeBaseHtml({
	appId = 'demo-app',
	version = '1.0.0',
	dbState = 'new',
	dbBase64 = '',
	isBackup = false,
} = {}) {
	const manifest = JSON.stringify({
		formatVersion: 1,
		frameworkVersion: '0.0.0',
		appId,
		name: 'Demo App',
		version,
		profile: 'stateful',
		buildId: 'bld-test-1',
	});
	const backupAttr = isBackup ? ' data-backup="true"' : '';
	return [
		'<!DOCTYPE html>',
		'<html lang="en"><head><meta charset="UTF-8"><title>Demo</title></head><body>',
		'<div id="app"></div>',
		`<script id="htmlxl-manifest" type="application/json">${manifest}</script>`,
		`<script id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="${dbState}"${backupAttr}>${dbBase64}</script>`,
		'</body></html>',
	].join('\n');
}

function makeFakeWorkerFactory() {
	return () => {
		const listeners = { message: [], error: [], messageerror: [] };
		let eng = createSqliteEngine(SQL);
		let q = Promise.resolve();
		let dead = false;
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
							case WORKER_MSG_TYPES.ALL:
								result = eng.all(payload.sql, payload.params);
								break;
							case WORKER_MSG_TYPES.GET:
								result = eng.get(payload.sql, payload.params);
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
							case WORKER_MSG_TYPES.USER_VERSION_GET:
								result = eng.getUserVersion();
								break;
							case WORKER_MSG_TYPES.MIGRATE:
								result = eng.applyMigration(payload);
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
	};
}

function createMemoryBackend() {
	const ls = new Map();
	const idbDrafts = new Map();
	const idbSnaps = new Map();
	return {
		ls,
		idbDrafts,
		idbSnaps,
		async readDraftLS(k) {
			return ls.has(k) ? JSON.parse(ls.get(k)) : null;
		},
		async writeDraftLS(k, v) {
			ls.set(k, JSON.stringify(v));
		},
		async removeDraftLS(k) {
			ls.delete(k);
		},
		async readDraftIDB(k) {
			return idbDrafts.get(k) ?? null;
		},
		async writeDraftIDB(k, v) {
			idbDrafts.set(k, v);
		},
		async removeDraftIDB(k) {
			idbDrafts.delete(k);
		},
		async readCheckpointsIDB(k) {
			return idbSnaps.get(k) ?? null;
		},
		async writeCheckpointsIDB(k, v) {
			idbSnaps.set(k, v);
		},
	};
}

function createMockDomEnv({
	html,
	showSaveFilePicker = undefined,
	downloads = [],
} = {}) {
	const extracted = extractExternalHtmlDataBlock(html);
	const lsMap = new Map();
	return {
		WebAssembly: globalThis.WebAssembly,
		Worker: class FakeWorker {},
		indexedDB: {},
		crypto: globalThis.crypto,
		CustomEvent: globalThis.CustomEvent,
		EventTarget: globalThis.EventTarget,
		Blob: globalThis.Blob,
		URL: {
			createObjectURL(blob) {
				downloads.push({ blob });
				return `blob:mock-${downloads.length}`;
			},
			revokeObjectURL() {},
		},
		localStorage: {
			getItem(k) {
				return lsMap.has(k) ? lsMap.get(k) : null;
			},
			setItem(k, v) {
				lsMap.set(k, String(v));
			},
			removeItem(k) {
				lsMap.delete(k);
			},
		},
		document: {
			querySelectorAll(selector) {
				if (selector === 'script#htmlxl-manifest') {
					return [
						{ textContent: JSON.stringify(extracted.manifest) },
					];
				}
				if (selector === 'script#htmlxl-database') {
					return [
						{
							textContent: extracted.base64,
							getAttribute(attr) {
								if (attr === 'data-state')
									return extracted.state;
								if (attr === 'data-encoding') return 'base64';
								if (attr === 'data-format') return 'sqlite3';
								if (attr === 'data-backup')
									return extracted.isBackup ? 'true' : null;
								return null;
							},
						},
					];
				}
				return [];
			},
			createElement(tag) {
				const el = {
					tagName: tag.toUpperCase(),
					href: '',
					download: '',
					style: {},
					click() {
						if (downloads.length > 0) {
							downloads[downloads.length - 1].download =
								el.download;
						}
					},
					remove() {},
				};
				return el;
			},
			body: {
				append() {},
				appendChild() {},
			},
		},
		...(showSaveFilePicker ? { showSaveFilePicker } : {}),
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
	};
}

function createMockFileHandle({
	name = 'Demo.html',
	initialContent = '',
	lastModified = 1000,
	permission = 'granted',
	failClose = false,
} = {}) {
	let content = initialContent;
	let mtime = lastModified;
	let perm = permission;
	let requestCount = 0;

	return {
		name,
		getContent: () => content,
		setExternalContent(newContent, newMtime = mtime + 5000) {
			content = newContent;
			mtime = newMtime;
		},
		setPermission(p) {
			perm = p;
		},
		getRequestCount: () => requestCount,
		async queryPermission() {
			return perm;
		},
		async requestPermission() {
			requestCount += 1;
			return perm;
		},
		async getFile() {
			const text = content;
			return {
				name,
				size: Buffer.byteLength(text, 'utf8'),
				lastModified: mtime,
				async text() {
					return text;
				},
			};
		},
		async createWritable() {
			let staged = '';
			return {
				async write(chunk) {
					staged = String(chunk);
				},
				async close() {
					if (failClose) {
						throw new Error('Disk full on close');
					}
					content = staged;
					mtime += 100;
				},
				async abort() {},
			};
		},
	};
}

test('W08 FSA direct save, user-gesture-first order, cancel without auto-download, and download fallback', async () => {
	const baseHtml = makeBaseHtml();
	const backend = createMemoryBackend();
	const downloads = [];
	const order = [];
	const handle = createMockFileHandle({ name: 'Demo.html' });

	let pickerMode = 'cancel';
	const env = createMockDomEnv({
		html: baseHtml,
		downloads,
		async showSaveFilePicker() {
			order.push('picker');
			if (pickerMode === 'cancel') {
				const err = new Error('User aborted');
				err.name = 'AbortError';
				throw err;
			}
			return handle;
		},
	});

	const app = createCoreRuntime({
		config: {
			app: { id: 'demo-app', name: 'Demo App', version: '1.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);',
				schemaVersion: 1,
			}),
			createPersistenceModule({
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);',
				schemaVersion: 1,
				outputFilename: 'Demo.html',
				autosave: false,
				backend,
				env,
				initialHtmlSource: baseHtml,
			}),
		],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await app.start();
	await app.storage.stage({
		sql: 'INSERT INTO notes(body) VALUES (?)',
		params: ['Hello FSA'],
	});

	// 1. User cancels picker -> { status: 'cancelled', method: 'direct' }, ZERO auto-download!
	const cancelled = await app.storage.save();
	assert.deepEqual(cancelled, { status: 'cancelled', method: 'direct' });
	assert.equal(downloads.length, 0);
	assert.equal(app.storage.getStatus().file, 'dirty');

	// 2. User confirms picker -> direct write & close() confirmation
	pickerMode = 'select';
	const saved = await app.storage.save();
	assert.equal(saved.status, 'saved');
	assert.equal(saved.method, 'direct');
	assert.equal(saved.filename, 'Demo.html');
	assert.equal(app.storage.getStatus().file, 'saved');
	assert.equal(order[0], 'picker');
	// Draft cleared after confirmed direct save
	assert.equal(backend.ls.size, 0);

	// Saved file contains embedded SQLite data
	const written = extractExternalHtmlDataBlock(handle.getContent());
	assert.equal(written.state, 'embedded');
	assert.equal(written.manifest.appId, 'demo-app');

	// 3. Explicit download() never reports 'saved' and never clears new drafts
	await app.storage.stage({
		sql: 'INSERT INTO notes(body) VALUES (?)',
		params: ['Unconfirmed download row'],
	});
	const dlRes = await app.storage.download();
	assert.equal(dlRes.status, 'download-requested');
	assert.equal(dlRes.method, 'download');
	assert.equal(app.storage.getStatus().file, 'download-requested');
	assert.equal(downloads.length, 1);

	await app.dispose();
});

test('W08 target file validation blocks external modification, wrong appId, wrong appVersion, and non-HtmlXL files', async () => {
	const baseHtml = makeBaseHtml({ appId: 'demo-app', version: '1.0.0' });
	const backend = createMemoryBackend();
	const mainHandle = createMockFileHandle({ name: 'Demo.html' });
	const otherAppHandle = createMockFileHandle({
		name: 'Other.html',
		initialContent: makeBaseHtml({ appId: 'other-app', version: '1.0.0' }),
	});
	const otherVerHandle = createMockFileHandle({
		name: 'Older.html',
		initialContent: makeBaseHtml({ appId: 'demo-app', version: '2.0.0' }),
	});
	const plainHtmlHandle = createMockFileHandle({
		name: 'Random.html',
		initialContent: '<!DOCTYPE html><html><body>Not HtmlXL</body></html>',
	});

	let nextPick = mainHandle;
	const env = createMockDomEnv({
		html: baseHtml,
		async showSaveFilePicker() {
			return nextPick;
		},
	});

	const app = createCoreRuntime({
		config: {
			app: { id: 'demo-app', name: 'Demo App', version: '1.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql: 'CREATE TABLE t (id INTEGER PRIMARY KEY);',
				schemaVersion: 1,
			}),
			createPersistenceModule({
				schemaSql: 'CREATE TABLE t (id INTEGER PRIMARY KEY);',
				schemaVersion: 1,
				outputFilename: 'Demo.html',
				autosave: false,
				backend,
				env,
				initialHtmlSource: baseHtml,
			}),
		],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await app.start();

	// Initial direct save succeeds and locks in mainHandle + fingerprint
	await app.storage.stage({
		sql: 'INSERT INTO t(id) VALUES (?)',
		params: [1],
	});
	const r1 = await app.storage.save();
	assert.equal(r1.status, 'saved');
	const savedSnapshotHtml = mainHandle.getContent();

	// External modification detected -> blocks overwrite with RECOVERY_REQUIRED!
	mainHandle.setExternalContent(savedSnapshotHtml, 999999);
	await app.storage.stage({
		sql: 'INSERT INTO t(id) VALUES (?)',
		params: [2],
	});
	await assert.rejects(
		() => app.storage.save(),
		(err) => err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);
	assert.notEqual(app.storage.getStatus().file, 'saving');

	// Save As to another app's HTML -> blocked with FILE_WRITE_FAILED, original file untouched
	const otherOrig = otherAppHandle.getContent();
	nextPick = otherAppHandle;
	await assert.rejects(
		() => app.storage.saveAs(),
		(err) => err.code === ERROR_CODES.FILE_WRITE_FAILED,
	);
	assert.equal(otherAppHandle.getContent(), otherOrig);

	// Save As to different appVersion -> blocked with RECOVERY_REQUIRED
	nextPick = otherVerHandle;
	await assert.rejects(
		() => app.storage.saveAs(),
		(err) => err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);

	// Save As to non-HtmlXL HTML -> blocked with FILE_WRITE_FAILED
	nextPick = plainHtmlHandle;
	await assert.rejects(
		() => app.storage.saveAs(),
		(err) => err.code === ERROR_CODES.FILE_WRITE_FAILED,
	);

	await app.dispose();
});

test('W08 optional autoSaveFile defaults false, writes on checkpoint when granted, and disables cleanly when permission revoked', async () => {
	const baseHtml = makeBaseHtml();
	const backend = createMemoryBackend();
	const handle = createMockFileHandle({ name: 'Auto.html' });

	const env = createMockDomEnv({
		html: baseHtml,
		async showSaveFilePicker() {
			return handle;
		},
	});

	const app = createCoreRuntime({
		config: {
			app: { id: 'demo-app', name: 'Demo App', version: '1.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);',
				schemaVersion: 1,
			}),
			createPersistenceModule({
				schemaSql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);',
				schemaVersion: 1,
				outputFilename: 'Auto.html',
				autosave: false,
				backend,
				env,
				initialHtmlSource: baseHtml,
			}),
		],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await app.start();
	assert.equal(app.storage.getConfig().autoSaveFile, false);

	// First explicit save acquires active handle
	await app.storage.stage({
		sql: 'INSERT INTO t(v) VALUES (?)',
		params: ['v1'],
	});
	await app.storage.save();
	const afterFirst = handle.getContent();

	// Enable autoSaveFile and run checkpoint -> automatically writes to granted handle
	app.storage.configure({ autoSaveFile: true });
	assert.equal(app.storage.getConfig().autoSaveFile, true);
	await app.storage.stage({
		sql: 'INSERT INTO t(v) VALUES (?)',
		params: ['v2'],
	});
	await app.storage.checkpoint();
	// Wait a microtask/tick for async checkpoint event listener
	await new Promise((r) => setTimeout(r, 40));
	assert.notEqual(handle.getContent(), afterFirst);
	assert.equal(app.storage.getStatus().file, 'saved');

	// Revoke permission -> checkpoint MUST disable autoSaveFile without prompting!
	handle.setPermission('prompt');
	await app.storage.stage({
		sql: 'INSERT INTO t(v) VALUES (?)',
		params: ['v3'],
	});
	await app.storage.checkpoint();
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(app.storage.getConfig().autoSaveFile, false);
	assert.equal(handle.getRequestCount(), 0);

	await app.dispose();
});

test('W08 backup creates data-backup="true" HTML without marking saved; import/restore defaults to independent and protects active DB on failure', async () => {
	const baseHtml = makeBaseHtml();
	const backend = createMemoryBackend();
	const downloads = [];
	const handle = createMockFileHandle({ name: 'Main.html' });

	const env = createMockDomEnv({
		html: baseHtml,
		downloads,
		async showSaveFilePicker() {
			return handle;
		},
	});

	const app = createCoreRuntime({
		config: {
			app: { id: 'demo-app', name: 'Demo App', version: '1.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, txt TEXT);',
				schemaVersion: 1,
			}),
			createPersistenceModule({
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, txt TEXT);',
				schemaVersion: 1,
				outputFilename: 'Main.html',
				autosave: false,
				backend,
				env,
				initialHtmlSource: baseHtml,
			}),
		],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await app.start();
	const origDocId = app.storage.getStatus().documentId;
	const origLineage = app.storage.getStatus().lineageId;

	await app.storage.stage({
		sql: 'INSERT INTO notes(txt) VALUES (?)',
		params: ['snapshot-1'],
	});
	const backupRes = await app.storage.backup();
	assert.equal(backupRes.backup, true);
	assert.match(backupRes.filename, /^Main-backup-r\d+\.html$/);
	// Backup MUST NOT mark main file saved
	assert.notEqual(app.storage.getStatus().file, 'saved');

	const backupHtml = await downloads[0].blob.text();
	const parsedBackup = extractExternalHtmlDataBlock(backupHtml);
	assert.equal(parsedBackup.isBackup, true);
	assert.equal(parsedBackup.state, 'embedded');

	// Now add more data to active doc and commit via checkpoint()
	await app.storage.stage({
		sql: 'INSERT INTO notes(txt) VALUES (?)',
		params: ['snapshot-2'],
	});
	await app.storage.checkpoint();
	assert.equal(await app.db.scalar('SELECT COUNT(*) FROM notes'), 2);

	// 1. Failing import (wrong appId) MUST NOT disturb active DB
	const wrongAppHtml = makeBaseHtml({
		appId: 'foreign-app',
		dbState: 'embedded',
		dbBase64: parsedBackup.base64,
	});
	await assert.rejects(
		() => app.storage.import(wrongAppHtml),
		(err) => err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	assert.equal(await app.db.scalar('SELECT COUNT(*) FROM notes'), 2);

	// 2. Replace mode requires confirmReplace: true
	await assert.rejects(
		() => app.storage.restore(backupHtml, { mode: 'replace' }),
		(err) => err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);

	// 3. Default independent import gives fresh documentId + fresh lineageId & preserves pre-import IDB snapshot
	const impRes = await app.storage.import(backupHtml);
	assert.equal(impRes.status, 'imported');
	assert.equal(impRes.mode, 'independent');
	assert.equal(impRes.wasBackup, true);
	assert.notEqual(impRes.documentId, origDocId);
	assert.notEqual(impRes.lineageId, origLineage);
	assert.equal(await app.db.scalar('SELECT COUNT(*) FROM notes'), 1);
	// Pre-import snapshot was saved under original documentId
	const preImportRec = backend.idbSnaps.get(
		`htmlxl:demo-app:${origDocId}:checkpoint`,
	);
	assert.ok(
		Array.isArray(preImportRec?.snapshots) &&
			preImportRec.snapshots.length >= 1,
	);

	await app.dispose();
});

test('W08 sequential SQL migrations upgrade v1->v2->v3, preserve pre-migration backup, roll back bad SQL, and block future/missing versions', async () => {
	// 1. planMigrationPath unit boundaries
	assert.throws(
		() =>
			planMigrationPath({
				currentVersion: 5,
				targetVersion: 3,
				migrations: [],
			}),
		(err) => err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	assert.throws(
		() =>
			planMigrationPath({
				currentVersion: 1,
				targetVersion: 3,
				migrations: [
					{
						fromVersion: 1,
						toVersion: 2,
						sql: 'ALTER TABLE notes ADD COLUMN tag TEXT;',
					},
				],
			}),
		(err) => err.code === ERROR_CODES.DB_INIT_FAILED,
	);

	// 2. Build an embedded v1 SQLite database
	const v1Eng = createSqliteEngine(SQL);
	v1Eng.init({
		mode: 'new',
		appId: 'mig-app',
		schemaSql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
		schemaVersion: 1,
		initialMeta: {
			document_id: 'doc-mig-1',
			lineage_id: 'lin-mig-1',
			data_revision: '2',
			applied_through: '2',
		},
	});
	v1Eng.run('INSERT INTO notes(title) VALUES (?)', ['Legacy Note']);
	const v1Bytes = v1Eng.exportBytes();
	v1Eng.dispose();

	const v1Html = composeSelfSavedHtml(makeBaseHtml({ appId: 'mig-app' }), {
		dbBase64: bytesToBase64(v1Bytes),
	});

	// 3. Upgrade v1 -> v2 -> v3 cleanly on startup
	const backend = createMemoryBackend();
	const env = createMockDomEnv({ html: v1Html });
	const migratedEvents = [];

	const appV3 = createCoreRuntime({
		config: {
			app: { id: 'mig-app', name: 'Mig App', version: '3.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, tag TEXT, priority INTEGER DEFAULT 0);',
				schemaVersion: 3,
			}),
			createPersistenceModule({
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, tag TEXT, priority INTEGER DEFAULT 0);',
				schemaVersion: 3,
				migrations: [
					{
						fromVersion: 1,
						toVersion: 2,
						sql: "ALTER TABLE notes ADD COLUMN tag TEXT NOT NULL DEFAULT 'general';",
					},
					{
						fromVersion: 2,
						toVersion: 3,
						sql: 'ALTER TABLE notes ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;',
					},
				],
				outputFilename: 'Mig.html',
				autosave: false,
				backend,
				env,
				initialHtmlSource: v1Html,
			}),
		],
		env,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	appV3.events.addEventListener('storage:migrated', (ev) => {
		migratedEvents.push(ev.detail);
	});

	await appV3.start();
	assert.equal(migratedEvents.length, 1);
	assert.equal(migratedEvents[0].fromVersion, 1);
	assert.equal(migratedEvents[0].toVersion, 3);
	assert.equal(migratedEvents[0].stepsApplied, 2);

	const row = await appV3.db.get('SELECT title, tag, priority FROM notes');
	assert.deepEqual(row, {
		title: 'Legacy Note',
		tag: 'general',
		priority: 0,
	});
	// Pre-migration snapshot preserved in IDB
	const snapRec = backend.idbSnaps.get('htmlxl:mig-app:doc-mig-1:checkpoint');
	assert.ok(
		Array.isArray(snapRec?.snapshots) && snapRec.snapshots.length === 1,
	);
	assert.equal(snapRec.snapshots[0].schemaVersion, 1);

	await appV3.dispose();

	// 4. Future schema (v5 DB opened in v3 app) blocks edits without auto-downgrade!
	const v5Eng = createSqliteEngine(SQL);
	v5Eng.init({
		mode: 'new',
		appId: 'mig-app',
		schemaSql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
		schemaVersion: 5,
		initialMeta: {
			document_id: 'doc-future',
			lineage_id: 'lin-future',
			data_revision: '1',
			applied_through: '1',
		},
	});
	const v5Html = composeSelfSavedHtml(makeBaseHtml({ appId: 'mig-app' }), {
		dbBase64: bytesToBase64(v5Eng.exportBytes()),
	});
	v5Eng.dispose();

	const envFuture = createMockDomEnv({ html: v5Html });
	const appOlder = createCoreRuntime({
		config: {
			app: { id: 'mig-app', name: 'Mig App', version: '3.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
				schemaVersion: 3,
			}),
			createPersistenceModule({
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
				schemaVersion: 3,
				outputFilename: 'Mig.html',
				autosave: false,
				backend: createMemoryBackend(),
				env: envFuture,
				initialHtmlSource: v5Html,
			}),
		],
		env: envFuture,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});

	await appOlder.start();
	const recInfo = appOlder.storage.getRecoveryInfo();
	assert.equal(recInfo.required, true);
	assert.equal(recInfo.reason, 'schema-migration-blocked');
	assert.equal(appOlder.storage.getStatus().storageMode, 'read-only');
	await assert.rejects(
		() =>
			appOlder.storage.stage({
				sql: 'INSERT INTO notes(title) VALUES (?)',
				params: ['blocked'],
			}),
		(err) => err.code === ERROR_CODES.RECOVERY_REQUIRED,
	);
	// 5. Failing SQL in migration step 2 rolls back atomically without corrupting DB
	const envBad = createMockDomEnv({ html: v1Html });
	const appBadMig = createCoreRuntime({
		config: {
			app: { id: 'mig-app', name: 'Mig App', version: '2.0.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeFakeWorkerFactory(),
				autoInit: false,
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
				schemaVersion: 2,
			}),
			createPersistenceModule({
				schemaSql:
					'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
				schemaVersion: 2,
				migrations: [
					{
						fromVersion: 1,
						toVersion: 2,
						sql: 'ALTER TABLE notes ADD COLUMN ok_col TEXT; INVALID SQL SYNTAX HERE;',
					},
				],
				outputFilename: 'Mig.html',
				autosave: false,
				backend: createMemoryBackend(),
				env: envBad,
				initialHtmlSource: v1Html,
			}),
		],
		env: envBad,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	await appBadMig.start();
	assert.equal(appBadMig.storage.getRecoveryInfo().required, true);
	assert.equal(
		appBadMig.storage.getRecoveryInfo().reason,
		'schema-migration-blocked',
	);
	assert.equal(
		await appBadMig.db.scalar('SELECT title FROM notes'),
		'Legacy Note',
	);
	await appBadMig.dispose();

	await appOlder.dispose();
});
