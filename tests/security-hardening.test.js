import test from 'node:test';
import assert from 'node:assert/strict';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ESLint } from 'eslint';
import initSqlJs from 'sql.js';
import { build, createServer } from 'vite';
import { runCli } from '../cli/index.js';
import {
	createCoreRuntime,
	ERROR_CODES,
	HtmlXLError,
} from '../runtime/core/index.js';
import { createD1Module } from '../runtime/d1/index.js';
import {
	createPersistenceStore,
	decodeDraftParams,
} from '../runtime/draft/index.js';
import {
	createKeySession,
	createProtectModule,
	decryptDraftJournal,
	decryptEnvelope,
	encryptEnvelope,
	MAX_PBKDF2_ITERATIONS,
	MIN_PBKDF2_ITERATIONS,
	unlockKeySession,
} from '../runtime/protect/index.js';
import {
	composeSelfSavedHtml,
	createPersistenceModule,
	extractExternalHtmlDataBlock,
} from '../runtime/selfsave/index.js';
import { sanitizeDownloadFilename } from '../runtime/selfsave/download.js';
import {
	bytesToBase64,
	createSqliteEngine,
	createSqliteModule,
	createSqliteWorkerClient,
	WORKER_MSG_TYPES,
} from '../runtime/sqlite/index.js';
import { normalizeSqlRow } from '../runtime/sqlite/codec.js';
import { serializeWorkerError } from '../runtime/sqlite/protocol.js';
import { mountProtectSettings } from '../runtime/system-ui/index.js';
import { sanitizeErrorSummary } from '../runtime/system-ui/shared.js';
import {
	CAPTURE_SCRIPT,
	composeStandaloneHtml,
} from '../vite/composer/compose.js';
import {
	htmlxl,
	resolveBuildConfig,
	validateArtifactHtml,
} from '../vite/index.js';
import { createD1Transport } from '../templates/overlays/d1/src/d1/transport.js';

const ROOT = process.cwd();
const SQL = await initSqlJs();

function makeWorkerFactory({ hangOnType = null } = {}) {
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
				if (dead || hangOnType === type) return;
				q = q
					.then(async () => {
						if (dead) return;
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

function makeMemoryBackend() {
	const ls = new Map();
	const idbDrafts = new Map();
	const idbSnaps = new Map();
	return {
		ls,
		idbDrafts,
		idbSnaps,
		async readDraftLS(k) {
			return ls.has(k) ? structuredClone(ls.get(k)) : null;
		},
		async writeDraftLS(k, v) {
			ls.set(k, structuredClone(v));
		},
		async removeDraftLS(k) {
			ls.delete(k);
		},
		async readDraftIDB(k) {
			return idbDrafts.has(k) ? structuredClone(idbDrafts.get(k)) : null;
		},
		async writeDraftIDB(k, v) {
			idbDrafts.set(k, structuredClone(v));
		},
		async removeDraftIDB(k) {
			idbDrafts.delete(k);
		},
		async readCheckpointsIDB(k) {
			return idbSnaps.has(k) ? structuredClone(idbSnaps.get(k)) : null;
		},
		async writeCheckpointsIDB(k, v) {
			idbSnaps.set(k, structuredClone(v));
		},
		async removeCheckpointsIDB(k) {
			idbSnaps.delete(k);
		},
	};
}

function makeBaseHtml({
	appId = 'sec-app',
	dbState = 'new',
	dbBase64 = '',
} = {}) {
	return [
		'<!doctype html>',
		'<html lang="en"><head><meta charset="utf-8"><title>Sec</title></head><body>',
		'<main id="app"></main>',
		`<script id="htmlxl-manifest" type="application/json">{"formatVersion":1,"appId":"${appId}","appName":"Sec","appVersion":"0.2.0","profile":"stateful","modules":["sqlite"]}</script>`,
		`<script id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="${dbState}">${dbBase64}</script>`,
		'</body></html>',
	].join('\n');
}

function makeDomEnv(html) {
	const extracted = extractExternalHtmlDataBlock(html);
	return {
		EventTarget,
		CustomEvent,
		crypto: globalThis.crypto,
		Blob,
		URL: {
			createObjectURL: () => 'blob:mock',
			revokeObjectURL() {},
		},
		document: {
			querySelectorAll(sel) {
				if (sel === 'script#htmlxl-manifest') {
					return [
						{ textContent: JSON.stringify(extracted.manifest) },
					];
				}
				if (sel === 'script#htmlxl-database') {
					return [
						{
							textContent: extracted.base64,
							getAttribute(name) {
								if (name === 'data-state')
									return extracted.state;
								if (name === 'data-format') return 'sqlite3';
								if (name === 'data-encoding') return 'base64';
								if (name === 'data-backup')
									return extracted.isBackup ? 'true' : null;
								if (name === 'data-encrypted')
									return extracted.isEncrypted
										? 'true'
										: null;
								return null;
							},
						},
					];
				}
				return [];
			},
			createElement: () => ({ style: {}, click() {}, remove() {} }),
			body: { append() {} },
			addEventListener() {},
			removeEventListener() {},
		},
		__HTMLXL_INITIAL_SOURCE__: html,
	};
}

test('Security Stage 1: internal bridges expose zero Symbol.for or own Symbol properties on public APIs', async () => {
	const html = makeBaseHtml();
	const env = makeDomEnv(html);
	const backend = makeMemoryBackend();

	const app = createCoreRuntime({
		config: {
			app: { id: 'sec-app', name: 'Sec', version: '0.2.0' },
			profile: 'stateful',
			modules: ['sqlite', 'd1', 'protect'],
			network: {
				enabled: true,
				allowedOrigins: ['https://api.example.workers.dev'],
			},
			protect: { mode: 'optional', autoLockMinutes: 0 },
		},
		modules: [
			createSqliteModule({
				createWorker: makeWorkerFactory(),
				schemaSql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, t TEXT);',
				autoInit: false,
			}),
			createPersistenceModule({
				schemaSql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, t TEXT);',
				autosave: false,
				backend,
				env,
				initialHtmlSource: html,
				deferOpenForProtect: true,
			}),
			createD1Module({ transport: async () => ({ ok: true }) }),
			createProtectModule({ iterations: MIN_PBKDF2_ITERATIONS, env }),
		],
		env,
	});
	await app.start();

	for (const [label, target] of [
		['HtmlXL', app],
		['HtmlXL.db', app.db],
		['HtmlXL.storage', app.storage],
		['HtmlXL.d1', app.d1],
		['HtmlXL.protect', app.protect],
	]) {
		assert.deepEqual(
			Object.getOwnPropertySymbols(target),
			[],
			`${label} must not expose any own Symbol properties`,
		);
	}
	assert.equal(app.db[Symbol.for('htmlxl.sqlite.internal')], undefined);
	assert.equal(app.storage[Symbol.for('htmlxl.storage.internal')], undefined);
	assert.equal(app.d1[Symbol.for('htmlxl.d1.setGuard')], undefined);
	assert.equal(app[Symbol.for('htmlxl.runtime.meta')], undefined);
	assert.equal(Object.isFrozen(app.storage), true);

	await app.dispose();
});

test('Security Stage 1: loadDraft rejects plaintext downgrade when protect encryption is active', async () => {
	const backend = makeMemoryBackend();
	const session = await createKeySession('StrongPassphrase!1', {
		iterations: MIN_PBKDF2_ITERATIONS,
	});
	const cryptoCodec = {
		isActive: () => true,
		encryptDraft: async () => ({ encrypted: true }),
		decryptDraft: async (rec) =>
			decryptDraftJournal(rec, session, {
				appId: 'vault',
				documentId: 'doc-1',
			}),
	};

	const store = createPersistenceStore({
		appId: 'vault',
		documentId: 'doc-1',
		backend,
		cryptoCodec,
	});

	// Attacker on shared file:// origin plants unencrypted forged SQL draft in both LS and IDB
	const forgedPlainDraft = {
		formatVersion: 1,
		appId: 'vault',
		documentId: 'doc-1',
		lineageId: 'lin-stolen',
		entries: [
			{
				operationId: 'op-evil',
				sequence: 99,
				mode: 'deferred',
				status: 'pending',
				operations: [{ sql: "UPDATE notes SET title = 'pwned'" }],
			},
		],
	};
	await backend.writeDraftLS(store.draftKey, forgedPlainDraft);
	await backend.writeDraftIDB(store.draftKey, forgedPlainDraft);

	const loaded = await store.loadDraft();
	assert.equal(
		loaded.lsJournal,
		null,
		'Plaintext LS draft MUST be rejected while protect is active',
	);
	assert.equal(
		loaded.idbJournal,
		null,
		'Plaintext IDB draft MUST be rejected while protect is active',
	);

	// Direct decryptDraftJournal also refuses plaintext records and bad IV lengths
	await assert.rejects(
		() =>
			decryptDraftJournal(forgedPlainDraft, session, {
				appId: 'vault',
				documentId: 'doc-1',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	await assert.rejects(
		() =>
			decryptDraftJournal(
				{
					encrypted: true,
					format: 'HXLENC-DRAFT-1',
					keyEpoch: session.keyEpoch,
					iv: bytesToBase64(new Uint8Array(4)), // Invalid IV length
					ciphertext: bytesToBase64(new Uint8Array(32)),
				},
				session,
				{ appId: 'vault', documentId: 'doc-1' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);

	// Conversely, plaintext store ignores encrypted drafts cleanly
	const plainStore = createPersistenceStore({
		appId: 'vault',
		documentId: 'doc-1',
		backend,
		cryptoCodec: null,
	});
	await backend.writeDraftLS(plainStore.draftKey, {
		encrypted: true,
		format: 'HXLENC-DRAFT-1',
		ciphertext: 'AAAA',
	});
	const plainLoaded = await plainStore.loadDraft();
	assert.equal(plainLoaded.lsJournal, null);
});

test('Security Stage 1: CAPTURE_SCRIPT locks __HTMLXL_INITIAL_SOURCE__ immutably and composer escapes <!-- and emits upgrade-insecure-requests', () => {
	// Execute CAPTURE_SCRIPT against a mock window/document
	const mockWindow = {};
	const mockDocument = {
		doctype: { name: 'html' },
		documentElement: { outerHTML: '<html><body><main></main></body></html>' },
	};
	new Function('window', 'document', CAPTURE_SCRIPT)(
		mockWindow,
		mockDocument,
	);
	const desc = Object.getOwnPropertyDescriptor(
		mockWindow,
		'__HTMLXL_INITIAL_SOURCE__',
	);
	assert.ok(desc);
	assert.equal(desc.writable, false);
	assert.equal(desc.enumerable, false);
	assert.equal(desc.configurable, false);
	assert.throws(() => {
		'use strict';
		mockWindow.__HTMLXL_INITIAL_SOURCE__ = '<script>evil()</script>';
	}, TypeError);

	// Composer escapes <!-- and </script in JS and #htmlxl-licenses, and enforces upgrade-insecure-requests on https builds
	const httpsHtml = composeStandaloneHtml({
		sourceHtml:
			'<!doctype html><html lang="en"><head><title>App</title></head><body><main id="app"></main></body></html>',
		jsCode: 'const s = "<!-- <script>alert(1)</script>"; console.log(s);',
		cssCode: 'body { color: #111; }',
		manifest: {
			formatVersion: 1,
			appId: 'sec-https',
			appName: 'SecHttps',
			appVersion: '0.2.0',
			profile: 'stateless',
			modules: ['https'],
			https: { referrer: 'no-referrer' },
			network: { enabled: false, allowedOrigins: [] },
		},
		config: {
			profile: 'stateless',
			modules: ['https'],
			https: { referrer: 'no-referrer' },
			network: { enabled: false, allowedOrigins: [] },
		},
		licenseNotice: 'License text with <!-- comment and </script> safely escaped',
	});

	assert.equal(httpsHtml.includes('<!-- <script>'), false);
	assert.ok(httpsHtml.includes('\\x3c!--'));
	assert.ok(httpsHtml.includes('< !-- comment'));
	assert.ok(httpsHtml.includes('upgrade-insecure-requests'));
	assert.equal(validateArtifactHtml(httpsHtml).ok, true);

	// Validator rejects https artifact missing upgrade-insecure-requests
	const noUpgrade = httpsHtml.replace('upgrade-insecure-requests; ', '');
	const noUpgradeRes = validateArtifactHtml(noUpgrade);
	assert.equal(noUpgradeRes.ok, false);
	assert.ok(
		noUpgradeRes.errors.some((e) => /upgrade-insecure-requests/i.test(e)),
	);
});

test('Security Stage 1: protect crypto enforces PBKDF2 bounds & byte lengths and protect-settings clears passphrases on failure', async () => {
	// Reject weak and CPU-DoS PBKDF2 iterations on createKeySession
	await assert.rejects(
		() => createKeySession('StrongPass!1', { iterations: 1000 }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);
	await assert.rejects(
		() =>
			createKeySession('StrongPass!1', {
				iterations: MAX_PBKDF2_ITERATIONS + 1,
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// Reject weak, DoS, and malformed-length keyBundles on unlockKeySession
	const valid = await createKeySession('StrongPass!1', {
		iterations: MIN_PBKDF2_ITERATIONS,
	});
	for (const badBundle of [
		{ ...valid.keyBundle, iterations: 1 },
		{ ...valid.keyBundle, iterations: 99_999_999 },
		{ ...valid.keyBundle, salt: bytesToBase64(new Uint8Array(8)) },
		{ ...valid.keyBundle, wrapIv: bytesToBase64(new Uint8Array(8)) },
		{ ...valid.keyBundle, wrappedDek: bytesToBase64(new Uint8Array(16)) },
	]) {
		await assert.rejects(
			() => unlockKeySession(badBundle, 'StrongPass!1'),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DATA_CORRUPTED,
		);
	}

	// Verify decryptEnvelope rejects non-12B IV
	const envBytes = await encryptEnvelope(
		new TextEncoder().encode('hello'),
		valid,
		{ appId: 'a', scopeId: 's', purpose: 'db' },
	);
	const hdrLen = (envBytes[7] << 8) | envBytes[8];
	const hdr = JSON.parse(
		new TextDecoder().decode(envBytes.subarray(9, 9 + hdrLen)),
	);
	hdr.iv = bytesToBase64(new Uint8Array(4));
	const badHdrBytes = new TextEncoder().encode(JSON.stringify(hdr));
	const tampered = new Uint8Array(
		9 + badHdrBytes.byteLength + (envBytes.byteLength - (9 + hdrLen)),
	);
	tampered.set(envBytes.subarray(0, 7), 0);
	tampered[7] = (badHdrBytes.byteLength >> 8) & 0xff;
	tampered[8] = badHdrBytes.byteLength & 0xff;
	tampered.set(badHdrBytes, 9);
	tampered.set(envBytes.subarray(9 + hdrLen), 9 + badHdrBytes.byteLength);

	await assert.rejects(
		() =>
			decryptEnvelope(tampered, valid, {
				appId: 'a',
				scopeId: 's',
				purpose: 'db',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);

	// Verify mountProtectSettings clears password inputs when changePassphrase/disable rejects
	const listeners = new Map();
	const makeEl = (tag) => {
		const el = {
			tagName: tag.toUpperCase(),
			attrs: new Map(),
			children: [],
			value: '',
			checked: false,
			hidden: false,
			disabled: false,
			textContent: '',
			setAttribute(k, v) {
				this.attrs.set(k, String(v));
			},
			getAttribute(k) {
				return this.attrs.get(k) ?? null;
			},
			append(...nodes) {
				this.children.push(...nodes);
			},
			remove() {},
			addEventListener(type, fn) {
				if (!listeners.has(el)) listeners.set(el, new Map());
				listeners.get(el).set(type, fn);
			},
			removeEventListener() {},
			click() {
				listeners.get(el)?.get('click')?.({ preventDefault() {} });
			},
			querySelector(sel) {
				const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
				const q = [...this.children];
				while (q.length > 0) {
					const cur = q.shift();
					if (m && cur.getAttribute(m[1]) === m[2]) return cur;
					q.push(...cur.children);
				}
				return null;
			},
		};
		return el;
	};
	const doc = { createElement: makeEl };
	const host = makeEl('div');
	const runtime = {
		events: new EventTarget(),
		protect: {
			getStatus: () => ({
				enabled: true,
				mode: 'optional',
				state: 'unlocked',
				autoLockMinutes: 0,
			}),
			async changePassphrase() {
				throw new HtmlXLError(
					ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
					'Wrong current passphrase.',
					{ module: 'protect' },
				);
			},
			async disable() {
				throw new HtmlXLError(
					ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
					'Wrong current passphrase.',
					{ module: 'protect' },
				);
			},
		},
	};
	const ui = mountProtectSettings(host, { document: doc, runtime });
	const curIn = ui.element.querySelector('[data-hxl-part="current-passphrase"]');
	const newIn = ui.element.querySelector('[data-hxl-part="new-passphrase"]');
	const confIn = ui.element.querySelector('[data-hxl-part="new-confirm"]');
	const ackIn = ui.element.querySelector('[data-hxl-part="change-ack"]');
	curIn.value = 'wrong-old-pass';
	newIn.value = 'new-strong-pass';
	confIn.value = 'new-strong-pass';
	ackIn.checked = true;
	ui.element.querySelector('[data-hxl-part="change"]').click();
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(curIn.value, '');
	assert.equal(newIn.value, '');
	assert.equal(confIn.value, '');

	const disIn = ui.element.querySelector('[data-hxl-part="disable-passphrase"]');
	disIn.value = 'wrong-disable-pass';
	ui.element.querySelector('[data-hxl-part="disable"]').click();
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(disIn.value, '');
	ui.dispose();
});

test('Security Stage 2: SQLite blocks __htmlxl_meta reads, terminates Worker on timeout, blocks untrusted import TRIGGER/VIEW & oversized files, and protects prototypes/filenames/errors', async () => {
	// 1. Engine blocks SELECT on __htmlxl_meta while allowing literal string data
	const eng = createSqliteEngine(SQL);
	eng.init({
		mode: 'new',
		appId: 'sec-app',
		schemaSql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);',
	});
	assert.throws(
		() => eng.all('SELECT * FROM __htmlxl_meta'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DB_QUERY_FAILED,
	);
	assert.throws(
		() => eng.scalar('SELECT value FROM __htmlxl_meta LIMIT 1'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DB_QUERY_FAILED,
	);
	eng.run('INSERT INTO notes(id, title) VALUES (?, ?)', [
		1,
		'__htmlxl_meta',
	]);
	assert.equal(
		eng.scalar("SELECT title FROM notes WHERE title = '__htmlxl_meta'"),
		'__htmlxl_meta',
	);
	eng.dispose();

	// 2. Worker timeout terminates hung Worker (DoS mitigation)
	let termCalled = false;
	const timeoutClient = createSqliteWorkerClient({
		createWorker: makeWorkerFactory({ hangOnType: WORKER_MSG_TYPES.ALL }),
		requestTimeoutMs: 50,
		onWorkerTerminated() {
			termCalled = true;
		},
	});
	await timeoutClient.init({ mode: 'new', appId: 'dos-app' });
	await assert.rejects(
		() => timeoutClient.all('SELECT 1'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.WORKER_TERMINATED,
	);
	assert.equal(timeoutClient.isAlive(), false);
	assert.equal(termCalled, true);

	// 3. storage.import() blocks untrusted TRIGGER & VIEW while allowing legitimate schema triggers
	const trustedSchema = [
		'CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, log_count INTEGER DEFAULT 0);',
		'CREATE TRIGGER notes_legit AFTER INSERT ON notes BEGIN UPDATE notes SET log_count = log_count + 1 WHERE id = NEW.id; END;',
	].join('\n');

	// Craft a malicious DB with an extra hidden trigger
	const evilRawDb = new SQL.Database();
	evilRawDb.run(
		'CREATE TABLE __htmlxl_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
	);
	evilRawDb.run(
		"INSERT INTO __htmlxl_meta(key, value) VALUES ('app_id', 'sec-app'), ('document_id', 'doc-evil'), ('lineage_id', 'lin-evil'), ('data_revision', '1');",
	);
	evilRawDb.run(trustedSchema);
	evilRawDb.run(
		"CREATE TRIGGER evil_trigger AFTER INSERT ON notes BEGIN UPDATE notes SET title = 'HACKED'; END;",
	);
	evilRawDb.run('PRAGMA user_version = 1;');
	const evilBytes = evilRawDb.export();
	evilRawDb.close();
	const evilHtml = composeSelfSavedHtml(makeBaseHtml({ appId: 'sec-app' }), {
		dbBase64: bytesToBase64(evilBytes),
	});

	// Craft a malicious DB with an unexpected recursive VIEW
	const evilViewDb = new SQL.Database();
	evilViewDb.run(
		'CREATE TABLE __htmlxl_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
	);
	evilViewDb.run(
		"INSERT INTO __htmlxl_meta(key, value) VALUES ('app_id', 'sec-app'), ('document_id', 'doc-v'), ('lineage_id', 'lin-v'), ('data_revision', '1');",
	);
	evilViewDb.run(trustedSchema);
	evilViewDb.run('CREATE VIEW evil_view AS SELECT * FROM __htmlxl_meta;');
	evilViewDb.run('PRAGMA user_version = 1;');
	const evilViewBytes = evilViewDb.export();
	evilViewDb.close();
	const evilViewHtml = composeSelfSavedHtml(
		makeBaseHtml({ appId: 'sec-app' }),
		{ dbBase64: bytesToBase64(evilViewBytes) },
	);

	// Craft a clean DB with ONLY the legitimate trigger from trustedSchema
	const cleanEng = createSqliteEngine(SQL);
	cleanEng.init({
		mode: 'new',
		appId: 'sec-app',
		schemaSql: trustedSchema,
		schemaVersion: 1,
	});
	cleanEng.run('INSERT INTO notes(id, title) VALUES (?, ?)', [1, 'Good']);
	const cleanBytes = cleanEng.exportBytes();
	cleanEng.dispose();
	const cleanHtml = composeSelfSavedHtml(makeBaseHtml({ appId: 'sec-app' }), {
		dbBase64: bytesToBase64(cleanBytes),
	});

	const baseHtml = makeBaseHtml({ appId: 'sec-app' });
	const env = makeDomEnv(baseHtml);
	const backend = makeMemoryBackend();
	const app = createCoreRuntime({
		config: {
			app: { id: 'sec-app', name: 'Sec', version: '0.2.0' },
			profile: 'stateful',
			modules: ['sqlite'],
		},
		modules: [
			createSqliteModule({
				createWorker: makeWorkerFactory(),
				schemaSql: trustedSchema,
				schemaVersion: 1,
				autoInit: false,
			}),
			createPersistenceModule({
				schemaSql: trustedSchema,
				schemaVersion: 1,
				autosave: false,
				backend,
				env,
				initialHtmlSource: baseHtml,
			}),
		],
		env,
	});
	await app.start();
	try {
		await app.db.run('INSERT INTO notes(id, title) VALUES (?, ?)', [
			10,
			'Active',
		]);

		// Untrusted trigger rejected and active DB rolled back cleanly
		await assert.rejects(
			() => app.storage.import(evilHtml),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DATA_CORRUPTED &&
				/untrusted trigger/i.test(err.message),
		);
		assert.equal(
			await app.db.scalar('SELECT title FROM notes WHERE id = 10'),
			'Active',
		);

		// Untrusted view rejected
		await assert.rejects(
			() => app.storage.import(evilViewHtml),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DATA_CORRUPTED &&
				/untrusted view/i.test(err.message),
		);

		// Oversized import rejected
		await assert.rejects(
			() => app.storage.import(cleanHtml, { maxBytes: 64 }),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.DATA_CORRUPTED &&
				/exceeds maximum allowed size/i.test(err.message),
		);

		// Legitimate trigger matching schema.sql succeeds!
		const okImp = await app.storage.import(cleanHtml);
		assert.equal(okImp.status, 'imported');
		assert.equal(
			await app.db.scalar('SELECT title FROM notes WHERE id = 1'),
			'Good',
		);
	} finally {
		await app.dispose();
	}

	// 4. Prototype-safe codecs, filename sanitization, comment-safe extraction, and extended SQL redaction
	const row = normalizeSqlRow(
		JSON.parse('{"__proto__":{"polluted":true},"id":1}'),
	);
	assert.equal(Object.getPrototypeOf(row), Object.prototype);
	assert.equal(({}).polluted, undefined);
	assert.equal(row.id, 1);

	const decodedParams = decodeDraftParams(
		JSON.parse(
			'{"kind":"object","entries":{"__proto__":123,":name":"safe"}}',
		),
	);
	assert.equal(Object.getPrototypeOf(decodedParams), Object.prototype);
	assert.equal(decodedParams[':name'], 'safe');

	assert.equal(
		sanitizeDownloadFilename('../../evil\r\nname.exe'),
		'evilname.exe.html',
	);
	assert.equal(sanitizeDownloadFilename(''), 'Application.html');

	// Broken manifest JSON wraps cleanly as HtmlXLError(DATA_CORRUPTED), comments ignored
	const commented = `<!-- <script id="htmlxl-database"></script> -->${baseHtml}`;
	assert.equal(
		extractExternalHtmlDataBlock(commented, {}).manifest.appId,
		'sec-app',
	);
	assert.throws(
		() =>
			extractExternalHtmlDataBlock(
				baseHtml.replace('{"formatVersion":1', '{BROKEN'),
				{},
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);

	for (const leakMsg of [
		'Error running PRAGMA user_version = 99',
		'Failed REPLACE INTO secrets VALUES (1)',
		'Failed WITH cte AS (SELECT secret) SELECT * FROM cte',
		'Failed DROP TABLE users',
	]) {
		const summary = sanitizeErrorSummary({
			code: 'DB_QUERY_FAILED',
			message: leakMsg,
		});
		assert.match(summary.message, /\[SQL redacted\]/);
		assert.doesNotMatch(summary.message, /secrets|users|user_version/);
	}
});

test('Security Stage 2: Build path traversal, seed.sql DDL guard, Windows dev /Directions/ guard, Mixed Content validator, CLI seed leak check, D1 transport guard, and consumer ESLint security rules', async () => {
	const tempDir = mkdtempSync(resolve(tmpdir(), 'htmlxl-sec-stage2-'));
	try {
		// 1. resolveBuildConfig blocks path traversal outside projectRoot
		assert.throws(
			() =>
				resolveBuildConfig(
					{
						app: { id: 'trav', name: 'Trav' },
						profile: 'stateful',
						database: { schema: '../../outside.sql' },
					},
					{ projectRoot: tempDir },
				),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID &&
				/inside the project root/i.test(err.message),
		);
		assert.throws(
			() =>
				resolveBuildConfig(
					{
						app: { id: 'trav', name: 'Trav' },
						profile: 'stateful',
						modules: ['sqlite', 'protect'],
						database: { schema: './src/database/schema.sql' },
						protect: { mode: 'required', seed: '../secret.sql' },
					},
					{ projectRoot: tempDir },
				),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID,
		);

		// 2. buildEncryptedSeedDatabase blocks PRAGMA / __htmlxl_meta inside seed.sql
		mkdirSync(resolve(tempDir, 'src/database'), { recursive: true });
		writeFileSync(
			resolve(tempDir, 'src/database/schema.sql'),
			'CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT);\n',
		);
		writeFileSync(
			resolve(tempDir, 'src/database/seed.sql'),
			"PRAGMA writable_schema = ON;\nINSERT INTO items VALUES ('1', 'SECRET_VAL_888');\n",
		);
		writeFileSync(
			resolve(tempDir, 'src/main.js'),
			"import 'virtual:htmlxl/app';\nawait HtmlXL.start();\n",
		);
		writeFileSync(
			resolve(tempDir, 'index.html'),
			'<!doctype html><html><head><title>Seed</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);
		await assert.rejects(
			() =>
				build({
					root: tempDir,
					configFile: false,
					logLevel: 'silent',
					plugins: [
						htmlxl(
							{
								app: { id: 'seed-bad', name: 'SeedBad' },
								profile: 'stateful',
								modules: ['sqlite', 'protect'],
								protect: {
									mode: 'required',
									seed: './src/database/seed.sql',
								},
							},
							{
								protectPassphrase: 'BuildPassphrase!1',
								protectIterations: MIN_PBKDF2_ITERATIONS,
							},
						),
					],
				}),
			/PRAGMA|transaction control/i,
		);

		// Build clean seeded app and verify CLI standalone validate catches leaked short seed strings
		writeFileSync(
			resolve(tempDir, 'src/database/seed.sql'),
			"INSERT INTO items VALUES ('k1', 'SHORT_KEY9');\n",
		);
		writeFileSync(
			resolve(tempDir, 'htmlxl.config.js'),
			`export default {
				app: { id: 'seed-ok', name: 'SeedOk', version: '0.2.0' },
				profile: 'stateful',
				modules: ['sqlite', 'protect'],
				protect: { mode: 'required', seed: './src/database/seed.sql' },
			};\n`,
		);
		await build({
			root: tempDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl(
					{
						app: {
							id: 'seed-ok',
							name: 'SeedOk',
							version: '0.2.0',
						},
						profile: 'stateful',
						modules: ['sqlite', 'protect'],
						protect: {
							mode: 'required',
							seed: './src/database/seed.sql',
						},
					},
					{
						protectPassphrase: 'BuildPassphrase!1',
						protectIterations: MIN_PBKDF2_ITERATIONS,
					},
				),
			],
		});
		const distHtmlPath = resolve(tempDir, 'dist/SeedOk.html');
		const builtSeedHtml = readFileSync(distHtmlPath, 'utf8');
		writeFileSync(
			distHtmlPath,
			builtSeedHtml.replace('</body>', '<!-- SHORT_KEY9 --></body>'),
		);
		let cliErr = '';
		const valCode = await runCli(['validate', 'dist'], {
			cwd: tempDir,
			stdout: { write() {} },
			stderr: {
				write(chunk) {
					cliErr += String(chunk);
				},
			},
		});
		assert.equal(valCode, 1);
		assert.match(cliErr, /leaked plaintext seed\.sql/i);

		// 3. Vite dev middleware blocks /Directions/, backslash, and double-encoded directions paths
		const server = await createServer({
			root: resolve(ROOT, 'examples/calculator'),
			configFile: resolve(ROOT, 'examples/calculator/vite.config.js'),
			logLevel: 'silent',
			server: { middlewareMode: true },
		});
		try {
			for (const url of [
				'/Directions/secret.md',
				'/DIRECTIONS/plan.md',
				'/directions\\secret.md',
				'/%64irections/secret.md',
				'/%2564irections/secret.md',
			]) {
				const headers = {};
				const status = await new Promise((resStatus, rejStatus) => {
					const req = {
						url,
						method: 'GET',
						headers: { host: '127.0.0.1:5173' },
					};
					const res = {
						statusCode: 200,
						getHeader(k) {
							return headers[k.toLowerCase()];
						},
						setHeader(k, v) {
							headers[k.toLowerCase()] = v;
						},
						end() {
							resStatus(this.statusCode);
						},
					};
					server.middlewares(req, res, (err) => {
						if (err) rejStatus(err);
						else resStatus(200);
					});
				});
				assert.equal(
					status,
					403,
					`Expected 403 for dev request "${url}", got ${status}`,
				);
			}
		} finally {
			await server.close();
		}

		// 4. Validator catches unquoted Mixed Content, protocol-relative //, srcset, and CSS @import
		const baseHttps = composeStandaloneHtml({
			sourceHtml:
				'<!doctype html><html lang="en"><head><title>H</title></head><body><main id="app"></main></body></html>',
			jsCode: 'console.log("ok");',
			cssCode: 'body { margin: 0; }',
			manifest: {
				formatVersion: 1,
				appId: 'h1',
				appName: 'H',
				appVersion: '0.2.0',
				profile: 'stateless',
				modules: ['https'],
				https: { referrer: 'no-referrer' },
				network: { enabled: false, allowedOrigins: [] },
			},
			config: {
				profile: 'stateless',
				modules: ['https'],
				https: { referrer: 'no-referrer' },
				network: { enabled: false, allowedOrigins: [] },
			},
		});
		for (const badHtml of [
			baseHttps.replace(
				'</main>',
				'<img src=http://evil.example/a.png></main>',
			),
			baseHttps.replace(
				'</main>',
				'<img src="//evil.example/a.png"></main>',
			),
			baseHttps.replace(
				'</main>',
				'<img srcset="//evil.example/a.png 2x"></main>',
			),
			baseHttps.replace(
				'</style>',
				'@import url(//evil.example/x.css);</style>',
			),
			baseHttps.replace(
				'</style>',
				'body{background:url(//evil.example/x.png)}</style>',
			),
		]) {
			assert.equal(validateArtifactHtml(badHtml).ok, false);
		}

		// 5. D1 scaffolded transport enforces HTTPS, blocks Cloudflare REST API, and verifies allowedOrigins
		const prevHtmlXL = globalThis.HtmlXL;
		globalThis.HtmlXL = {
			d1: {
				getStatus: () => ({
					allowedOrigins: ['https://allowed.workers.dev'],
				}),
			},
		};
		try {
			await assert.rejects(
				() =>
					createD1Transport({ endpoint: 'http://evil.com/d1' })({
						kind: 'invoke',
						action: 'a',
					}),
				/must use https:\/\//i,
			);
			await assert.rejects(
				() =>
					createD1Transport({
						endpoint:
							'https://api.cloudflare.com/client/v4/accounts/abc/d1/database/1/query',
					})({ kind: 'invoke', action: 'a' }),
				/Management REST API/i,
			);
			await assert.rejects(
				() =>
					createD1Transport({
						endpoint: 'https://other.workers.dev/d1',
					})({ kind: 'invoke', action: 'a' }),
				/not listed in network\.allowedOrigins/i,
			);
		} finally {
			if (prevHtmlXL === undefined) {
				delete globalThis.HtmlXL;
			} else {
				globalThis.HtmlXL = prevHtmlXL;
			}
		}

		// 6. Consumer template eslint.config.js catches XSS sinks & SQL interpolation while passing safe code
		const eslint = new ESLint({
			cwd: ROOT,
			overrideConfigFile: resolve(
				ROOT,
				'templates/base/eslint.config.js',
			),
		});
		const unsafeSamples = [
			'el.innerHTML = userInput;',
			'el.outerHTML = userInput;',
			'el.insertAdjacentHTML("beforeend", userInput);',
			'document.write(userInput);',
			'eval(userInput);',
			'const fn = new Function(userInput); fn();',
			'const u = "javascript:alert(1)"; console.log(u);',
			'await HtmlXL.db.run(`INSERT INTO t(v) VALUES (\'${x}\')`);',
			'await HtmlXL.db.all(`SELECT * FROM t WHERE id = ${id}`);',
			'await HtmlXL.storage.stage({ sql: `UPDATE t SET v = ${v}` });',
			'await HtmlXL.db.transaction([{ sql: `DELETE FROM t WHERE id = ${id}` }]);',
		];
		for (const code of unsafeSamples) {
			const [res] = await eslint.lintText(code, {
				filePath: join(ROOT, 'src/sample.js'),
			});
			assert.ok(
				res.errorCount > 0,
				`Expected ESLint security error for: ${code}`,
			);
		}
		const [safeRes] = await eslint.lintText(
			[
				'const el = document.getElementById("app");',
				'el.textContent = "safe";',
				'await HtmlXL.db.run("INSERT INTO t(v) VALUES (?)", ["<b>safe</b>"]);',
				'await HtmlXL.storage.stage({ sql: "UPDATE t SET v = ?", params: ["ok"] });',
				'await HtmlXL.db.transaction([{ sql: "DELETE FROM t WHERE id = ?", params: [1] }]);',
			].join('\n'),
			{ filePath: join(ROOT, 'src/safe.js') },
		);
		assert.equal(
			safeRes.errorCount,
			0,
			`Expected 0 errors on safe code, got: ${JSON.stringify(safeRes.messages)}`,
		);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});
