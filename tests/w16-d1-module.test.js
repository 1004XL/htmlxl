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
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import initSqlJs from 'sql.js';
import { build } from 'vite';
import {
	createCoreRuntime,
	ERROR_CODES,
	HtmlXLError,
	LIFECYCLE_STATUS,
} from '../runtime/core/index.js';
import { createD1Module, D1_GUARD_SYMBOL } from '../runtime/d1/index.js';
import { createHttpsModule } from '../runtime/https/index.js';
import {
	htmlxl,
	validateArtifactHtml,
	validateDistDirectory,
} from '../vite/index.js';
import { runCli } from '../cli/index.js';

const ROOT = process.cwd();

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

function makeEnv() {
	return {
		EventTarget,
		CustomEvent,
		document: { createElement: () => ({}) },
	};
}

test('W16 runtime/d1 enforces network policy, domain-action validation, error codes, protect guard, and zero auto-retry on uncertain writes', async () => {
	// 1. Offline config blocks invoke with D1_NETWORK_DISABLED
	const offlineApp = createCoreRuntime({
		config: {
			app: { id: 'd1-off', name: 'D1 Off' },
			profile: 'stateless',
			modules: ['d1'],
			network: { enabled: false },
		},
		modules: [createD1Module()],
		env: makeEnv(),
	});
	await offlineApp.start();
	await assert.rejects(
		() => offlineApp.d1.invoke('notes.list'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_NETWORK_DISABLED,
	);
	await offlineApp.dispose();

	// 2. Network enabled without allowedOrigins fails D1_INSECURE_ORIGIN
	const noOriginApp = createCoreRuntime({
		config: {
			app: { id: 'd1-no-origin', name: 'D1 No Origin' },
			profile: 'stateless',
			modules: ['d1'],
			network: { enabled: true, allowedOrigins: [] },
		},
		modules: [createD1Module()],
		env: makeEnv(),
	});
	await noOriginApp.start();
	await assert.rejects(
		() => noOriginApp.d1.invoke('notes.list'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_INSECURE_ORIGIN,
	);
	await noOriginApp.dispose();

	// 3. Online config tests: transport missing, raw SQL rejection, timeout vs uncertain write (no auto-retry), auth error, guard hook
	const events = [];
	const app = createCoreRuntime({
		config: {
			app: { id: 'd1-app', name: 'D1 App' },
			profile: 'stateless',
			modules: ['d1'],
			network: {
				enabled: true,
				allowedOrigins: ['https://api.example.workers.dev'],
			},
			d1: { timeoutMs: 1000 },
		},
		modules: [createD1Module()],
		env: makeEnv(),
	});
	app.events.addEventListener('d1:ready', (e) =>
		events.push(['ready', e.detail]),
	);
	app.events.addEventListener('d1:error', (e) =>
		events.push(['error', e.detail.code]),
	);

	await app.start();
	assert.equal(app.status, LIFECYCLE_STATUS.RUNNING);
	assert.equal(app.d1.getStatus().configured, false);

	await assert.rejects(
		() => app.d1.invoke('notes.list'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_TRANSPORT_MISSING,
	);

	// Reject raw SQL strings in action parameter (DB11 / D102)
	for (const badAction of [
		'SELECT * FROM notes',
		'INSERT INTO notes VALUES (1)',
		'notes.list; DROP TABLE notes',
		'notes list',
		'',
	]) {
		await assert.rejects(
			() => app.d1.invoke(badAction),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID,
			`Expected CONFIG_INVALID for raw SQL / invalid action "${badAction}"`,
		);
	}

	// Configure transport and verify read timeout, uncertain write (no auto-retry!), auth error, and remote error
	let writeCalls = 0;
	app.d1.configure({
		timeoutMs: 1000,
		async transport(req) {
			if (req.action === 'slow.read') {
				return new Promise(() => {});
			}
			if (req.action === 'slow.write') {
				writeCalls += 1;
				return new Promise(() => {});
			}
			if (req.action === 'drop.write') {
				writeCalls += 1;
				throw new TypeError('Failed to fetch');
			}
			if (req.action === 'auth.check') {
				const err = new Error('Unauthorized');
				err.status = 401;
				throw err;
			}
			if (req.action === 'boom.read') {
				throw new Error('D1 server 500');
			}
			return { ok: true, kind: req.kind, action: req.action };
		},
	});
	assert.equal(app.d1.getStatus().configured, true);
	assert.equal(events[0][0], 'error');
	assert.ok(events.some(([t]) => t === 'ready'));

	await assert.rejects(
		() => app.d1.invoke('slow.read', undefined, { mode: 'read' }),
		(err) =>
			err instanceof HtmlXLError && err.code === ERROR_CODES.D1_TIMEOUT,
	);

	writeCalls = 0;
	await assert.rejects(
		() => app.d1.invoke('slow.write', { id: 1 }, { mode: 'write' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_UNCERTAIN_WRITE,
	);
	assert.equal(
		writeCalls,
		1,
		'Uncertain timed-out write must NEVER auto-retry (D104)',
	);

	writeCalls = 0;
	await assert.rejects(
		() => app.d1.invoke('drop.write', { id: 2 }, { mode: 'write' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_UNCERTAIN_WRITE,
	);
	assert.equal(
		writeCalls,
		1,
		'Uncertain network-dropped write must NEVER auto-retry (D104)',
	);

	await assert.rejects(
		() => app.d1.invoke('auth.check'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_AUTH_REQUIRED,
	);
	await assert.rejects(
		() => app.d1.invoke('boom.read'),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.D1_REMOTE_ERROR,
	);

	// Guard hook (used by W17 protect) blocks protected requests cleanly
	app.d1[D1_GUARD_SYMBOL](({ options }) => {
		if (options?.protected !== false) {
			throw new HtmlXLError('PROTECT_LOCKED', 'Vault is locked', {
				module: 'protect',
			});
		}
	});
	await assert.rejects(
		() => app.d1.invoke('notes.list'),
		(err) => err instanceof HtmlXLError && err.code === 'PROTECT_LOCKED',
	);
	const allowedRes = await app.d1.invoke('vault.keybundle', undefined, {
		protected: false,
	});
	assert.equal(allowedRes.ok, true);

	await app.dispose();
});

test('W16 Mock Cloudflare Worker HTTP server integration executes domain actions, atomic batch, and auth checks over fetch', async () => {
	const SQL = await initSqlJs();
	const serverDb = new SQL.Database();
	serverDb.run(
		'CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT NOT NULL);',
	);

	const server = createServer(async (req, res) => {
		if (req.headers.authorization !== 'Bearer demo-session') {
			res.writeHead(401, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: 'Unauthorized' }));
			return;
		}
		let raw = '';
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);

		const runAction = (action, payload) => {
			if (action === 'items.create') {
				serverDb.run('INSERT INTO items(id, title) VALUES (?, ?)', [
					payload.id,
					payload.title,
				]);
				return { inserted: payload.id };
			}
			if (action === 'items.list') {
				const stmt = serverDb.prepare(
					'SELECT id, title FROM items ORDER BY id ASC',
				);
				const rows = [];
				while (stmt.step()) rows.push(stmt.getAsObject());
				stmt.free();
				return { rows };
			}
			throw new Error(`Unknown action: ${action}`);
		};

		try {
			if (body.kind === 'batch') {
				serverDb.run('BEGIN');
				try {
					const results = body.operations.map((op) =>
						runAction(op.action, op.payload),
					);
					serverDb.run('COMMIT');
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ results }));
				} catch (err) {
					serverDb.run('ROLLBACK');
					throw err;
				}
				return;
			}
			const result = runAction(body.action, body.payload);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(result));
		} catch (err) {
			res.writeHead(400, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: err.message }));
		}
	});

	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const endpoint = `http://127.0.0.1:${server.address().port}/api/d1`;

	try {
		let authToken = 'Bearer demo-session';
		const app = createCoreRuntime({
			config: {
				app: { id: 'mock-d1', name: 'Mock D1' },
				profile: 'stateless',
				modules: ['https', 'd1'],
				network: {
					enabled: true,
					allowedOrigins: ['https://mock-worker.example.workers.dev'],
				},
			},
			modules: [createHttpsModule(), createD1Module()],
			env: makeEnv(),
		});
		await app.start();
		app.d1.configure({
			async transport(request) {
				const resp = await fetch(endpoint, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: authToken,
					},
					body: JSON.stringify({
						kind: request.kind,
						action: request.action,
						payload: request.payload,
						operations: request.operations,
					}),
					signal: request.signal,
				});
				if (resp.status === 401 || resp.status === 403) {
					const e = new Error('Unauthorized');
					e.status = resp.status;
					throw e;
				}
				if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
				return resp.json();
			},
		});

		await app.d1.invoke(
			'items.create',
			{ id: '1', title: 'Alpha' },
			{ mode: 'write' },
		);
		await app.d1.batch([
			{ action: 'items.create', payload: { id: '2', title: 'Beta' } },
			{ action: 'items.create', payload: { id: '3', title: 'Gamma' } },
		]);
		const listed = await app.d1.invoke('items.list');
		assert.deepEqual(listed.rows, [
			{ id: '1', title: 'Alpha' },
			{ id: '2', title: 'Beta' },
			{ id: '3', title: 'Gamma' },
		]);

		// Auth failure maps cleanly to D1_AUTH_REQUIRED
		authToken = 'Bearer bad-token';
		await assert.rejects(
			() => app.d1.invoke('items.list'),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.D1_AUTH_REQUIRED,
		);
		await app.dispose();
	} finally {
		serverDb.close();
		server.close();
	}
});

test('W16 CLI create --with https D1 scaffolds client-only files, excludes user worker/ from dist/index.html, and blocks Cloudflare REST API leaks', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-w16-cli-d1-'));
	try {
		const res = await execCli(
			['create', 'cloud-notes', '--with', 'https', 'D1'],
			workDir,
		);
		assert.equal(res.code, 0, res.stderr);
		const appDir = join(workDir, 'cloud-notes');

		assert.ok(existsSync(join(appDir, 'src/d1/transport.js')));
		assert.ok(existsSync(join(appDir, 'src/database/schema.sql')));
		// D105: CLI does NOT force worker/ creation
		assert.equal(existsSync(join(appDir, 'worker')), false);

		const cfg = (
			await import(pathToFileURL(join(appDir, 'htmlxl.config.js')).href)
		).default;
		assert.equal(cfg.profile, 'stateless');
		assert.deepEqual(cfg.modules, ['https', 'd1']);
		assert.equal(cfg.output.filename, 'index.html');
		assert.equal(cfg.network.enabled, false);

		// Simulate optional user-authored worker/ folder outside src/ — must NEVER be bundled into dist/index.html
		mkdirSync(join(appDir, 'worker'), { recursive: true });
		writeFileSync(
			join(appDir, 'worker/index.js'),
			'export default { fetch() { return new Response("WORKER_SERVER_ONLY_SECRET_MARKER"); } };\n',
			'utf8',
		);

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

		const distReport = validateDistDirectory(join(appDir, 'dist'), {
			outputFilename: 'index.html',
			profile: 'stateless',
			hasHttps: true,
			hasD1: true,
		});
		assert.equal(
			distReport.ok,
			true,
			`D1 build validation failed: ${distReport.errors.join('; ')}`,
		);

		const builtHtml = readFileSync(distReport.htmlPath, 'utf8');
		assert.equal(
			builtHtml.includes('WORKER_SERVER_ONLY_SECRET_MARKER'),
			false,
			'Optional user worker/ folder must never be bundled into dist/index.html',
		);

		// Validator rejects leaked Cloudflare D1 Management REST API calls (DB11 / D103)
		const badD1Html = builtHtml.replace(
			'</body>',
			'<!-- https://api.cloudflare.com/client/v4/accounts/abc/d1/database --></body>',
		);
		const badReport = validateArtifactHtml(badD1Html);
		assert.equal(badReport.ok, false);
		assert.ok(
			badReport.errors.some((e) => /Management REST API/i.test(e)),
			badReport.errors.join('; '),
		);

		// Isolation check: plain stateless build has zero runtime/d1 code
		const plainDir = join(workDir, 'plain-stateless');
		mkdirSync(join(plainDir, 'src'), { recursive: true });
		writeFileSync(
			join(plainDir, 'src/main.js'),
			"import 'virtual:htmlxl/app';\nawait HtmlXL.start();\n",
		);
		writeFileSync(
			join(plainDir, 'index.html'),
			'<!doctype html><html><head><title>Plain</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);
		await build({
			root: plainDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl({
					app: { id: 'plain-d1-check', name: 'Plain' },
					profile: 'stateless',
				}),
			],
		});
		const plainHtml = readFileSync(
			join(plainDir, 'dist/Plain.html'),
			'utf8',
		);
		assert.equal(plainHtml.includes('htmlxl.d1.setGuard'), false);
		assert.equal(plainHtml.includes('Invalid D1 action'), false);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});
