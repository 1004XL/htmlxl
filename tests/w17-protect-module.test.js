import test from 'node:test';
import assert from 'node:assert/strict';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { build } from 'vite';
import {
	createCoreRuntime,
	ERROR_CODES,
	HtmlXLError,
	LIFECYCLE_STATUS,
} from '../runtime/core/index.js';
import { createD1Module } from '../runtime/d1/index.js';
import { createHttpsModule } from '../runtime/https/index.js';
import {
	createKeySession,
	createProtectModule,
	decryptEnvelope,
	decryptEnvelopeWithPassphrase,
	DEFAULT_PBKDF2_ITERATIONS,
	encryptEnvelope,
	isHxlEncBytes,
	parseEnvelopeHeader,
} from '../runtime/protect/index.js';
import {
	createPersistenceModule,
	extractExternalHtmlDataBlock,
} from '../runtime/selfsave/index.js';
import {
	base64ToBytes,
	createSqliteEngine,
	createSqliteModule,
	WORKER_MSG_TYPES,
} from '../runtime/sqlite/index.js';
import {
	htmlxl,
	validateArtifactHtml,
	validateDistDirectory,
} from '../vite/index.js';
import { runCli } from '../cli/index.js';

const ROOT = process.cwd();
const TEST_ITERATIONS = 100_000; // Minimum OWASP PBKDF2 floor for fast unit tests (production default 600,000 verified separately!)

function makeInProcessWorkerFactory(SQL) {
	return () => {
		const engine = createSqliteEngine(SQL);
		const listeners = { message: new Set(), error: new Set() };
		let alive = true;
		return {
			addEventListener(type, fn) {
				listeners[type]?.add(fn);
			},
			removeEventListener(type, fn) {
				listeners[type]?.delete(fn);
			},
			postMessage(msg) {
				if (!alive) return;
				queueMicrotask(async () => {
					if (!alive) return;
					try {
						let result;
						switch (msg.type) {
							case WORKER_MSG_TYPES.INIT: {
								const initOpts = { ...msg.payload };
								if (initOpts.buffer instanceof ArrayBuffer) {
									initOpts.bytes = new Uint8Array(
										initOpts.buffer,
									);
									delete initOpts.buffer;
								}
								result = await engine.init(initOpts);
								break;
							}
							case WORKER_MSG_TYPES.ALL:
								result = engine.all(
									msg.payload.sql,
									msg.payload.params,
								);
								break;
							case WORKER_MSG_TYPES.GET:
								result = engine.get(
									msg.payload.sql,
									msg.payload.params,
								);
								break;
							case WORKER_MSG_TYPES.SCALAR:
								result = engine.scalar(
									msg.payload.sql,
									msg.payload.params,
								);
								break;
							case WORKER_MSG_TYPES.RUN:
								result = engine.run(
									msg.payload.sql,
									msg.payload.params,
									msg.payload.metaUpdates,
								);
								break;
							case WORKER_MSG_TYPES.TRANSACTION:
								result = engine.transaction(
									msg.payload.operations,
									msg.payload.metaUpdates,
								);
								break;
							case WORKER_MSG_TYPES.EXPORT: {
								const bytes = engine.exportBytes();
								result = {
									buffer: bytes.buffer.slice(
										bytes.byteOffset,
										bytes.byteOffset + bytes.byteLength,
									),
								};
								break;
							}
							case WORKER_MSG_TYPES.VALIDATE:
								result = engine.validate(msg.payload);
								break;
							case WORKER_MSG_TYPES.META_READ:
								result = engine.readMeta();
								break;
							case WORKER_MSG_TYPES.META_WRITE:
								result = engine.writeMeta(msg.payload);
								break;
							case WORKER_MSG_TYPES.USER_VERSION_GET:
								result = engine.getUserVersion();
								break;
							case WORKER_MSG_TYPES.MIGRATE:
								result = engine.migrate(msg.payload);
								break;
							case WORKER_MSG_TYPES.DISPOSE:
								engine.dispose();
								result = { disposed: true };
								break;
							default:
								throw new Error(`Unknown msg ${msg.type}`);
						}
						for (const fn of listeners.message) {
							fn({ data: { id: msg.id, ok: true, result } });
						}
					} catch (err) {
						for (const fn of listeners.message) {
							fn({
								data: {
									id: msg.id,
									ok: false,
									error: {
										code: err.code || 'DB_QUERY_FAILED',
										message: err.message,
										module: err.module || 'sqlite',
									},
								},
							});
						}
					}
				});
			},
			terminate() {
				alive = false;
				engine.dispose();
			},
		};
	};
}

function makeMemoryBackend() {
	const lsMap = new Map();
	const idbDraftMap = new Map();
	const idbCheckpointMap = new Map();
	return {
		lsMap,
		idbDraftMap,
		idbCheckpointMap,
		async readDraftLS(key) {
			return lsMap.has(key) ? structuredClone(lsMap.get(key)) : null;
		},
		async writeDraftLS(key, val) {
			lsMap.set(key, structuredClone(val));
		},
		async removeDraftLS(key) {
			lsMap.delete(key);
		},
		async readDraftIDB(key) {
			return idbDraftMap.has(key)
				? structuredClone(idbDraftMap.get(key))
				: null;
		},
		async writeDraftIDB(key, val) {
			idbDraftMap.set(key, structuredClone(val));
		},
		async removeDraftIDB(key) {
			idbDraftMap.delete(key);
		},
		async readCheckpointsIDB(key) {
			return idbCheckpointMap.has(key)
				? structuredClone(idbCheckpointMap.get(key))
				: null;
		},
		async writeCheckpointsIDB(key, val) {
			idbCheckpointMap.set(key, structuredClone(val));
		},
		async removeCheckpointsIDB(key) {
			idbCheckpointMap.delete(key);
		},
	};
}

function makeMockHtmlEnv(htmlText) {
	const downloads = [];
	const extracted = extractExternalHtmlDataBlock(htmlText);
	const manifestScript = {
		textContent: JSON.stringify(extracted.manifest),
	};
	const dbScript = {
		textContent: extracted.base64,
		getAttribute(name) {
			if (name === 'data-state') return extracted.state;
			if (name === 'data-format') return extracted.format;
			if (name === 'data-encoding') return extracted.encoding;
			if (name === 'data-backup') return extracted.isBackup ? 'true' : null;
			if (name === 'data-encrypted')
				return extracted.isEncrypted ? 'true' : null;
			return null;
		},
	};
	const env = {
		EventTarget,
		CustomEvent,
		crypto: globalThis.crypto,
		Blob,
		URL: {
			createObjectURL(blob) {
				downloads.push(blob);
				return `blob:mock-${downloads.length}`;
			},
			revokeObjectURL() {},
		},
		document: {
			querySelectorAll(sel) {
				if (sel === 'script#htmlxl-manifest') return [manifestScript];
				if (sel === 'script#htmlxl-database') return [dbScript];
				return [];
			},
			createElement(tag) {
				if (tag === 'a') {
					return {
						style: {},
						click() {},
						remove() {},
					};
				}
				return {};
			},
			body: { append() {}, appendChild() {}, removeChild() {} },
			addEventListener() {},
			removeEventListener() {},
		},
		__HTMLXL_INITIAL_SOURCE__: htmlText,
	};
	return { env, downloads };
}

function makeBaseStatefulHtml({
	appId = 'vault-app',
	dbState = 'new',
	dbBase64 = '',
	encrypted = false,
} = {}) {
	const encAttr = encrypted ? ' data-encrypted="true"' : '';
	return [
		'<!doctype html>',
		'<html lang="en">',
		'<head><meta charset="utf-8"><title>Vault</title></head>',
		'<body>',
		'<main id="app"></main>',
		`<script id="htmlxl-manifest" type="application/json">{"formatVersion":1,"appId":"${appId}","appName":"Vault","appVersion":"0.2.0","profile":"stateful","modules":["sqlite","protect"]}</script>`,
		`<script id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="${dbState}"${encAttr}>${dbBase64}</script>`,
		'<script id="htmlxl-licenses" type="text/plain">MIT</script>',
		'</body>',
		'</html>',
		'',
	].join('\n');
}

function makeBufferStream() {
	let text = '';
	return {
		write(chunk) {
			text += String(chunk);
			return true;
		},
		toString() {
			return text;
		},
	};
}

async function execCli(argv, cwd) {
	const stdout = makeBufferStream();
	const stderr = makeBufferStream();
	const code = await runCli(argv, {
		cwd,
		stdout,
		stderr,
		interactive: false,
	});
	return { code, stdout: stdout.toString(), stderr: stderr.toString() };
}

test('W17 crypto core enforces 600k default, HXLENC v1 AAD integrity, weak/wrong passphrase errors, and Web Crypto presence', async () => {
	assert.equal(DEFAULT_PBKDF2_ITERATIONS, 600_000);

	// Missing crypto.subtle fails closed with PROTECT_CRYPTO_UNAVAILABLE
	await assert.rejects(
		() => createKeySession('strong-pass-123', { env: { crypto: {} } }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_CRYPTO_UNAVAILABLE,
	);

	// Weak passphrase (<8 chars) rejected
	await assert.rejects(
		() => createKeySession('short7!', { iterations: TEST_ITERATIONS }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_PASSPHRASE_WEAK,
	);

	// Real 600k PBKDF2 round-trip check
	const session = await createKeySession('StrongPassphrase#2026');
	assert.equal(session.keyBundle.iterations, 600_000);
	const plain = new TextEncoder().encode('Confidential payload 🔒');
	const envelope = await encryptEnvelope(plain, session, {
		appId: 'app-a',
		scopeId: 'doc-1',
		purpose: 'db',
	});
	assert.equal(isHxlEncBytes(envelope), true);
	assert.equal(
		new TextDecoder().decode(envelope).includes('Confidential'),
		false,
	);

	const dec = await decryptEnvelopeWithPassphrase(
		envelope,
		'StrongPassphrase#2026',
		{ appId: 'app-a', scopeId: 'doc-1', purpose: 'db' },
	);
	assert.equal(new TextDecoder().decode(dec.bytes), 'Confidential payload 🔒');

	// Wrong passphrase fails PROTECT_INVALID_PASSPHRASE
	await assert.rejects(
		() =>
			decryptEnvelopeWithPassphrase(envelope, 'WrongPassphrase#2026', {
				appId: 'app-a',
				scopeId: 'doc-1',
				purpose: 'db',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
	);

	// Tampered AAD (wrong appId or swapped purpose) fails AES-GCM authentication
	await assert.rejects(
		() =>
			decryptEnvelope(envelope, session, {
				appId: 'different-app',
				scopeId: 'doc-1',
				purpose: 'db',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);
	await assert.rejects(
		() =>
			decryptEnvelope(envelope, session, {
				appId: 'app-a',
				scopeId: 'doc-1',
				purpose: 'snapshot',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);

	// Tampered ciphertext byte fails authentication
	const tampered = envelope.slice();
	tampered[tampered.length - 1] ^= 0xff;
	await assert.rejects(
		() =>
			decryptEnvelope(tampered, session, {
				appId: 'app-a',
				scopeId: 'doc-1',
				purpose: 'db',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.DATA_CORRUPTED,
	);
});

test('W17 d1 + protect enforces Zero-Knowledge E2EE, lock gate, multi-device KeyBundle unlock, and DEK rotation', async () => {
	const d1Store = new Map();
	let mountedCount = 0;

	const makeD1ProtectApp = () =>
		createCoreRuntime({
			config: {
				app: { id: 'cloud-e2ee', name: 'Cloud E2EE' },
				profile: 'stateless',
				modules: ['https', 'protect', 'd1'],
				network: {
					enabled: true,
					allowedOrigins: ['https://vault.example.workers.dev'],
				},
				protect: { mode: 'required', autoLockMinutes: 0 },
			},
			modules: [
				createHttpsModule(),
				createD1Module({
					async transport(req) {
						if (req.action === 'vault.putBundle') {
							d1Store.set('bundle', req.payload);
							return { ok: true };
						}
						if (req.action === 'vault.getBundle') {
							return d1Store.get('bundle') ?? null;
						}
						if (req.action === 'notes.put') {
							d1Store.set(req.payload.id, req.payload.ciphertext);
							return { ok: true };
						}
						if (req.action === 'notes.get') {
							return { ciphertext: d1Store.get(req.payload.id) };
						}
						throw new Error(`Unknown ${req.action}`);
					},
				}),
				createProtectModule({ iterations: TEST_ITERATIONS }),
			],
			env: {
				EventTarget,
				CustomEvent,
				crypto: globalThis.crypto,
				document: { createElement: () => ({}) },
			},
		});

	// Device 1: starts locked, mount is deferred until setup/unlock
	const dev1 = makeD1ProtectApp();
	await dev1.start({
		mount() {
			mountedCount += 1;
		},
	});
	assert.equal(dev1.status, LIFECYCLE_STATUS.RUNNING);
	assert.equal(dev1.protect.getStatus().state, 'locked');
	assert.equal(mountedCount, 0);

	// Protected D1 call blocked while locked; public bootstrap call ({ protected: false }) allowed
	await assert.rejects(
		() => dev1.d1.invoke('notes.get', { id: 'n1' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_LOCKED,
	);
	assert.equal(
		await dev1.d1.invoke('vault.getBundle', undefined, {
			protected: false,
		}),
		null,
	);

	// Setup passphrase -> unlocks & runs deferred mount
	const setupRes = await dev1.protect.setup('DeviceOnePass!99');
	assert.equal(mountedCount, 1);
	assert.equal(dev1.protect.getStatus().state, 'unlocked');
	await dev1.d1.invoke('vault.putBundle', setupRes.keyBundle, {
		mode: 'write',
	});

	// Encrypt sensitive record before storing on D1 server
	const cipher = await dev1.protect.encryptData(
		{ title: 'Secret Ledger', balance: 987654 },
		{ scopeId: 'n1' },
	);
	assert.equal(cipher.includes('Secret Ledger'), false);
	assert.equal(cipher.includes('987654'), false);
	await dev1.d1.invoke(
		'notes.put',
		{ id: 'n1', ciphertext: cipher },
		{ mode: 'write' },
	);

	// Device 2: fetches non-secret KeyBundle, unlocks with same passphrase, decrypts Device 1 record!
	const dev2 = makeD1ProtectApp();
	await dev2.start();
	const fetchedBundle = await dev2.d1.invoke('vault.getBundle', undefined, {
		protected: false,
	});
	assert.equal(
		JSON.stringify(fetchedBundle).includes('DeviceOnePass!99'),
		false,
	);
	await dev2.protect.unlockWithKeyBundle(fetchedBundle, 'DeviceOnePass!99');
	const remoteRow = await dev2.d1.invoke('notes.get', { id: 'n1' });
	const decrypted = await dev2.protect.decryptData(remoteRow.ciphertext, {
		scopeId: 'n1',
	});
	assert.deepEqual(decrypted, { title: 'Secret Ledger', balance: 987654 });

	// DEK Rotation via changePassphrase: newly encrypted record cannot be decrypted by old keyBundle/DEK
	const rotated = await dev2.protect.changePassphrase(
		'DeviceOnePass!99',
		'RotatedPass!2026',
	);
	assert.equal(rotated.rotatedDek, true);
	assert.notEqual(rotated.keyEpoch, setupRes.keyEpoch);
	const cipherAfterRotate = await dev2.protect.encryptData(
		{ title: 'Post-Rotation Secret' },
		{ scopeId: 'n2' },
	);
	await assert.rejects(
		() => dev1.protect.decryptData(cipherAfterRotate, { scopeId: 'n2' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
	);

	// lock() clears key & blocks protected D1 calls
	await dev2.protect.lock();
	assert.equal(dev2.protect.getStatus().state, 'locked');
	await assert.rejects(
		() => dev2.d1.invoke('notes.get', { id: 'n1' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_LOCKED,
	);

	await dev1.dispose();
	await dev2.dispose();
});

test('W17 sqlite + protect enforces 3-layer encryption, lock/unlock, DEK rotation, keyEpoch crash recovery, optional mode, and encrypted import', async () => {
	const SQL = await initSqlJs();
	const schemaSql =
		'CREATE TABLE secrets (id TEXT PRIMARY KEY, body TEXT NOT NULL);';
	const backend = makeMemoryBackend();
	const initialHtml = makeBaseStatefulHtml({
		appId: 'vault-app',
		dbState: 'new',
	});
	let mountCalls = 0;

	const createVaultRuntime = (htmlText, mode = 'required', sharedBackend = backend) => {
		const mock = makeMockHtmlEnv(htmlText);
		const app = createCoreRuntime({
			config: {
				app: { id: 'vault-app', name: 'Vault', version: '0.2.0' },
				profile: 'stateful',
				modules: ['sqlite', 'protect'],
				protect: { mode, autoLockMinutes: 0 },
			},
			modules: [
				createSqliteModule({
					createWorker: makeInProcessWorkerFactory(SQL),
					schemaSql,
					schemaVersion: 1,
					autoInit: false,
				}),
				createPersistenceModule({
					schemaSql,
					schemaVersion: 1,
					outputFilename: 'Vault.html',
					autosave: false,
					backend: sharedBackend,
					env: mock.env,
					initialHtmlSource: htmlText,
					deferOpenForProtect: true,
				}),
				createProtectModule({
					iterations: TEST_ITERATIONS,
					env: mock.env,
				}),
			],
			env: mock.env,
		});
		return { app, downloads: mock.downloads };
	};

	// 1. Required mode starts in 'needs-setup', blocks DB reads/writes, defers mount
	const r1 = createVaultRuntime(initialHtml, 'required');
	await r1.app.start({
		mount() {
			mountCalls += 1;
		},
	});
	assert.equal(r1.app.protect.getStatus().state, 'needs-setup');
	assert.equal(mountCalls, 0);
	await assert.rejects(
		() => r1.app.db.all('SELECT * FROM secrets'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_LOCKED,
	);

	// 2. Setup passphrase -> unlocks, runs mount, writes secret row across Draft -> Snapshot -> HTML
	const setupInfo = await r1.app.protect.setup('InitialVaultPass1');
	assert.equal(mountCalls, 1);
	await r1.app.storage.stage({
		sql: 'INSERT INTO secrets(id, body) VALUES (?, ?)',
		params: ['s1', 'TOP_SECRET_NOTE_999'],
	});

	// Verify Layer 1 (LocalStorage Draft) has ZERO plaintext!
	const rawDraftStr = JSON.stringify([...backend.lsMap.values()]);
	assert.equal(rawDraftStr.includes('TOP_SECRET_NOTE_999'), false);
	assert.equal(rawDraftStr.includes('INSERT INTO'), false);
	assert.ok(rawDraftStr.includes('HXLENC-DRAFT-1'));

	// Verify Layer 2 (IndexedDB Snapshot) has ZERO plaintext!
	await r1.app.storage.checkpoint();
	const rawSnaps = [...backend.idbCheckpointMap.values()];
	assert.ok(rawSnaps.length > 0);
	const snapRec = rawSnaps[0].snapshots[0];
	assert.equal(snapRec.encrypted, true);
	assert.equal(isHxlEncBytes(snapRec.envelopeBytes), true);
	const snapText = Buffer.from(snapRec.envelopeBytes).toString('utf8');
	assert.equal(snapText.includes('TOP_SECRET_NOTE_999'), false);
	assert.equal(snapText.includes('SQLite format 3'), false);

	// Verify Layer 3 (Self-Saved HTML & Encrypted Backup HTML) have ZERO plaintext!
	await r1.app.storage.download();
	const savedHtml1 = await r1.downloads[0].text();
	const block1 = extractExternalHtmlDataBlock(savedHtml1);
	assert.equal(block1.isEncrypted, true);
	assert.equal(savedHtml1.includes('TOP_SECRET_NOTE_999'), false);
	assert.equal(isHxlEncBytes(base64ToBytes(block1.base64)), true);

	await r1.app.storage.backup();
	const backupHtml = await r1.downloads[1].text();
	const backupBlock = extractExternalHtmlDataBlock(backupHtml);
	assert.equal(backupBlock.isBackup, true);
	assert.equal(backupBlock.isEncrypted, true);
	assert.equal(backupHtml.includes('TOP_SECRET_NOTE_999'), false);

	// 3. Manual lock() flushes changes, terminates Worker, blocks DB, and unlock() restores cleanly
	await r1.app.storage.stage({
		sql: 'INSERT INTO secrets(id, body) VALUES (?, ?)',
		params: ['s2', 'FLUSHED_BEFORE_LOCK'],
	});
	await r1.app.protect.lock();
	assert.equal(r1.app.protect.getStatus().state, 'locked');
	await assert.rejects(
		() => r1.app.db.all('SELECT * FROM secrets'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_LOCKED,
	);
	await assert.rejects(
		() => r1.app.protect.unlock('WrongPass123'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
	);
	await r1.app.protect.unlock('InitialVaultPass1');
	const rowsAfterUnlock = await r1.app.db.all(
		'SELECT id, body FROM secrets ORDER BY id',
	);
	assert.deepEqual(rowsAfterUnlock, [
		{ id: 's1', body: 'TOP_SECRET_NOTE_999' },
		{ id: 's2', body: 'FLUSHED_BEFORE_LOCK' },
	]);

	// 4. DEK Rotation + keyEpoch Crash Recovery (changePassphrase WITHOUT saving HTML!)
	const rotRes = await r1.app.protect.changePassphrase(
		'InitialVaultPass1',
		'BuyerPersonalPass2',
	);
	assert.equal(rotRes.rotatedDek, true);
	assert.notEqual(rotRes.keyEpoch, setupInfo.keyEpoch);
	await r1.app.storage.download();
	const savedHtml2 = await r1.downloads[2].text();
	const block2 = extractExternalHtmlDataBlock(savedHtml2);
	const hdr2 = parseEnvelopeHeader(base64ToBytes(block2.base64)).header;
	assert.equal(hdr2.keyEpoch, rotRes.keyEpoch);

	// Verify old passphrase CANNOT open savedHtml2 (P0 Gate #3: DEK rotated!)
	await assert.rejects(
		() =>
			decryptEnvelopeWithPassphrase(
				base64ToBytes(block2.base64),
				'InitialVaultPass1',
				{ appId: 'vault-app', purpose: 'db' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
	);
	await r1.app.dispose();

	// 5. Simulate reopening OLD savedHtml1 (keyEpoch1) when IDB already holds NEW keyEpoch2 snapshot!
	// 5a: Unlock with NEW passphrase recovers keyEpoch2 snapshot cleanly
	const r2 = createVaultRuntime(savedHtml1, 'required', backend);
	await r2.app.start();
	const recRes = await r2.app.protect.unlock('BuyerPersonalPass2');
	assert.equal(recRes.recoveredFromKeyEpochSnapshot, true);
	assert.equal(r2.app.storage.getStatus().file, 'dirty');
	const recoveredRows = await r2.app.db.all(
		'SELECT id FROM secrets ORDER BY id',
	);
	assert.deepEqual(recoveredRows, [{ id: 's1' }, { id: 's2' }]);
	await r2.app.dispose();

	// 5b: Unlock with OLD passphrase flags protect-key-epoch-mismatch conflict instead of silently wiping!
	const r3 = createVaultRuntime(savedHtml1, 'required', backend);
	await r3.app.start();
	const conflictUnlock = await r3.app.protect.unlock('InitialVaultPass1');
	assert.equal(conflictUnlock.hasKeyEpochConflict, true);
	assert.equal(
		r3.app.storage.getRecoveryInfo().reason,
		'protect-key-epoch-mismatch',
	);
	await r3.app.dispose();

	// 6. Optional mode: starts unencrypted -> enable() warns & encrypts -> encrypted import with separate passphrase -> disable() restores plaintext
	const optBackend = makeMemoryBackend();
	const rOpt = createVaultRuntime(initialHtml, 'optional', optBackend);
	await rOpt.app.start();
	assert.equal(rOpt.app.protect.getStatus().enabled, false);
	assert.equal(rOpt.app.protect.getStatus().state, 'unlocked');
	await rOpt.app.db.run('INSERT INTO secrets(id, body) VALUES (?, ?)', [
		'p1',
		'PlainRow',
	]);

	const enableRes = await rOpt.app.protect.enable('OptionalVaultPass3');
	assert.equal(enableRes.enabled, true);
	assert.match(enableRes.warning, /plaintext HTML/i);

	// Import encrypted backup (encrypted with InitialVaultPass1, different from OptionalVaultPass3!)
	await assert.rejects(
		() => rOpt.app.storage.import(backupHtml),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_PASSPHRASE_REQUIRED,
	);
	await assert.rejects(
		() => rOpt.app.storage.import(backupHtml, { passphrase: 'WrongPass99' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.PROTECT_INVALID_PASSPHRASE,
	);
	const impRes = await rOpt.app.storage.import(backupHtml, {
		passphrase: 'InitialVaultPass1',
	});
	assert.equal(impRes.status, 'imported');
	assert.equal(impRes.wasBackup, true);
	const impRows = await rOpt.app.db.all('SELECT id, body FROM secrets');
	assert.deepEqual(impRows, [{ id: 's1', body: 'TOP_SECRET_NOTE_999' }]);

	const disRes = await rOpt.app.protect.disable('OptionalVaultPass3');
	assert.equal(disRes.enabled, false);
	await rOpt.app.storage.download();
	const plainSavedHtml = await rOpt.downloads[0].text();
	assert.equal(
		extractExternalHtmlDataBlock(plainSavedHtml).isEncrypted,
		false,
	);
	await rOpt.app.dispose();
});

test('W17 Vite build-time seed.sql encryption requires passphrase, blocks leaks, and CLI scaffolds --with sqlite protect & --with https protect D1', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-w17-seed-'));
	try {
		mkdirSync(resolve(workDir, 'src/database'), { recursive: true });
		writeFileSync(
			resolve(workDir, 'src/database/schema.sql'),
			'CREATE TABLE templates (id TEXT PRIMARY KEY, body TEXT NOT NULL);\n',
		);
		writeFileSync(
			resolve(workDir, 'src/database/seed.sql'),
			"INSERT INTO templates(id, body) VALUES ('t1', 'SECRET_SEED_PRODUCT_DATA_XYZ');\n",
		);
		writeFileSync(
			resolve(workDir, 'src/main.js'),
			"import 'virtual:htmlxl/app';\nawait HtmlXL.start();\n",
		);
		writeFileSync(
			resolve(workDir, 'index.html'),
			'<!doctype html><html><head><title>Seeded Vault</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);

		const seedConfig = {
			app: { id: 'seeded-vault', name: 'SeededVault', version: '0.2.0' },
			profile: 'stateful',
			modules: ['sqlite', 'protect'],
			database: { schema: './src/database/schema.sql' },
			protect: {
				mode: 'required',
				autoLockMinutes: 0,
				seed: './src/database/seed.sql',
			},
		};

		// 1. Building with protect.seed WITHOUT passphrase MUST FAIL (PR05)
		const prevEnvPass = process.env.HTMLXL_PROTECT_PASSPHRASE;
		delete process.env.HTMLXL_PROTECT_PASSPHRASE;
		try {
			await assert.rejects(
				() =>
					build({
						root: workDir,
						configFile: false,
						logLevel: 'silent',
						plugins: [htmlxl(seedConfig)],
					}),
				(err) =>
					err?.code ===
						ERROR_CODES.PROTECT_BUILD_PASSPHRASE_REQUIRED ||
					/HTMLXL_PROTECT_PASSPHRASE/.test(String(err?.message)),
			);
		} finally {
			if (prevEnvPass !== undefined) {
				process.env.HTMLXL_PROTECT_PASSPHRASE = prevEnvPass;
			}
		}

		// 2. Building with passphrase embeds HXLENC v1 ciphertext with zero plaintext leak
		const buildPass = 'SellerBuildPass#2026';
		await build({
			root: workDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl(seedConfig, {
					protectPassphrase: buildPass,
					protectIterations: TEST_ITERATIONS,
				}),
			],
		});

		const distReport = validateDistDirectory(resolve(workDir, 'dist'), {
			outputFilename: 'SeededVault.html',
			profile: 'stateful',
			appId: 'seeded-vault',
			hasProtect: true,
			forbiddenPassphrase: buildPass,
			forbiddenSeedText: 'SECRET_SEED_PRODUCT_DATA_XYZ',
		});
		assert.equal(
			distReport.ok,
			true,
			`Seeded vault validation failed: ${distReport.errors.join('; ')}`,
		);

		const builtHtml = readFileSync(distReport.htmlPath, 'utf8');
		assert.equal(builtHtml.includes(buildPass), false);
		assert.equal(builtHtml.includes('SECRET_SEED_PRODUCT_DATA_XYZ'), false);
		const block = extractExternalHtmlDataBlock(builtHtml);
		assert.equal(block.state, 'embedded');
		assert.equal(block.isEncrypted, true);
		assert.equal(isHxlEncBytes(base64ToBytes(block.base64)), true);

		// Decrypt seeded DB and verify seeded row is present!
		const dec = await decryptEnvelopeWithPassphrase(
			base64ToBytes(block.base64),
			buildPass,
			{ appId: 'seeded-vault', purpose: 'db' },
		);
		assert.equal(
			Buffer.from(dec.bytes.subarray(0, 15)).toString('utf8'),
			'SQLite format 3',
		);

		// Negative validator check: plaintext SQLite inside data-encrypted="true" fails
		const fakePlainB64 = Buffer.from('SQLite format 3\0mock').toString(
			'base64',
		);
		const tamperedHtml = builtHtml.replace(block.base64, fakePlainB64);
		const badReport = validateArtifactHtml(tamperedHtml);
		assert.equal(badReport.ok, false);
		assert.ok(
			badReport.errors.some((e) => /plaintext SQLite/i.test(e)),
			badReport.errors.join('; '),
		);

		// 3. CLI create --with sqlite protect & --with https protect D1 both scaffold, build, and validate
		for (const [name, args, expectedOut] of [
			[
				'cli-local-vault',
				['create', 'cli-local-vault', '--with', 'sqlite', 'protect'],
				'CliLocalVault.html',
			],
			[
				'cli-cloud-vault',
				[
					'create',
					'cli-cloud-vault',
					'--with',
					'https',
					'protect',
					'D1',
				],
				'index.html',
			],
		]) {
			const cRes = await execCli(args, workDir);
			assert.equal(cRes.code, 0, cRes.stderr);
			const appDir = join(workDir, name);
			const nmDir = join(appDir, 'node_modules');
			mkdirSync(nmDir, { recursive: true });
			for (const entry of readdirSync(join(ROOT, 'node_modules'), {
				withFileTypes: true,
			})) {
				if (
					!entry.isDirectory() ||
					entry.name.startsWith('.') ||
					entry.name === 'htmlxl'
				) {
					continue;
				}
				symlinkSync(
					join(ROOT, 'node_modules', entry.name),
					join(nmDir, entry.name),
					process.platform === 'win32' ? 'junction' : 'dir',
				);
			}
			symlinkSync(
				ROOT,
				join(nmDir, 'htmlxl'),
				process.platform === 'win32' ? 'junction' : 'dir',
			);

			await build({
				root: appDir,
				configFile: join(appDir, 'vite.config.js'),
				logLevel: 'silent',
			});
			const vRes = await execCli(['validate', 'dist'], appDir);
			assert.equal(vRes.code, 0, vRes.stderr);
			assert.ok(existsSync(join(appDir, 'dist', expectedOut)));
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});
