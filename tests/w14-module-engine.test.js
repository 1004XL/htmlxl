import test from 'node:test';
import assert from 'node:assert/strict';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import {
	createCoreRuntime,
	ERROR_CODES,
	HtmlXLError,
	normalizeModuleId,
	OFFICIAL_MODULE_SPECS,
	resolveModules,
	validateConfig,
	validateModuleSelection,
} from '../runtime/core/index.js';
import {
	htmlxl,
	resolveBuildConfig,
	validateArtifactHtml,
} from '../vite/index.js';
import { runCli } from '../cli/index.js';
import { normalizeModuleToken } from '../cli/parser.js';

function makeBrowserEnv() {
	return {
		EventTarget,
		CustomEvent,
		document: { createElement: () => ({}) },
		location: { protocol: 'https:' },
		isSecureContext: true,
		Worker: function FakeWorker() {},
		WebAssembly: { instantiate: async () => ({}) },
		Blob,
		localStorage: {},
		indexedDB: {},
		navigator: { locks: {} },
		crypto: { subtle: {} },
	};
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

test('W14 resolveModules supports requiresAny (OR), symmetric conflicts, topological order, and getModuleApi access', async () => {
	const trace = [];
	const sqliteMod = {
		id: 'sqlite',
		conflicts: ['https'],
		apiKey: 'db',
		async init() {
			trace.push('init:sqlite');
			return { api: { kind: 'sqlite' } };
		},
	};
	const d1Mod = {
		id: 'd1',
		apiKey: 'd1',
		async init() {
			trace.push('init:d1');
			return { api: { kind: 'd1' } };
		},
	};
	const httpsMod = {
		id: 'https',
		conflicts: ['sqlite'],
		apiKey: 'https',
		async init() {
			trace.push('init:https');
			return { api: { kind: 'https' } };
		},
	};
	const protectMod = {
		id: 'protect',
		requiresAny: ['sqlite', 'd1'],
		apiKey: 'protect',
		async init(ctx) {
			const dbApi = ctx.getModuleApi('sqlite');
			const d1Api = ctx.getModuleApi('d1');
			trace.push(`init:protect(${dbApi?.kind ?? d1Api?.kind})`);
			return {
				api: {
					backedBy: dbApi?.kind ?? d1Api?.kind,
				},
			};
		},
	};

	// 1. Symmetric conflict check: https <-> sqlite fails with MODULE_CONFLICT
	assert.throws(
		() => resolveModules([httpsMod, sqliteMod], { profile: 'stateful' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);

	// One-sided conflict declaration still fails symmetrically
	const oneSidedA = { id: 'a', conflicts: ['b'], init: async () => ({}) };
	const oneSidedB = { id: 'b', init: async () => ({}) };
	assert.throws(
		() => resolveModules([oneSidedB, oneSidedA], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);

	// Self-conflict fails with CONFIG_INVALID
	assert.throws(
		() =>
			resolveModules(
				[{ id: 'self', conflicts: ['self'], init: async () => ({}) }],
				{ profile: 'stateless' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// 2. Missing requiresAny fails with MODULE_DEPENDENCY_MISSING
	assert.throws(
		() => resolveModules([protectMod], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
	);
	assert.throws(
		() => resolveModules([httpsMod, protectMod], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
	);

	// 3. requiresAny satisfied by d1 on stateless (with https) initializes d1 before protect and permits getModuleApi('d1')
	const orderedD1 = resolveModules([protectMod, httpsMod, d1Mod], {
		profile: 'stateless',
	});
	assert.ok(
		orderedD1.findIndex((m) => m.id === 'd1') <
			orderedD1.findIndex((m) => m.id === 'protect'),
	);

	const app = createCoreRuntime({
		config: {
			app: { id: 'e2ee-web', name: 'E2EE Web', version: '0.2.0' },
			profile: 'stateless',
			modules: ['https', 'protect', 'D1'],
		},
		modules: [protectMod, httpsMod, d1Mod],
		env: makeBrowserEnv(),
	});
	await app.start();
	assert.equal(app.protect.backedBy, 'd1');
	assert.equal(app.hasModule('d1'), true);
	assert.deepEqual(trace, ['init:d1', 'init:protect(d1)', 'init:https']);
	await app.dispose();

	// 4. Circular dependency through requiresAny is rejected
	const c1 = { id: 'c1', requiresAny: ['c2'], init: async () => ({}) };
	const c2 = { id: 'c2', requires: ['c1'], init: async () => ({}) };
	assert.throws(
		() => resolveModules([c1, c2], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID &&
			/Circular/.test(err.message),
	);
});

test('W14 normalizeModuleId and validateModuleSelection enforce MC01/MC02/HT02/D101 rules', () => {
	assert.equal(normalizeModuleId('D1'), 'd1');
	assert.equal(normalizeModuleId('d1'), 'd1');
	assert.equal(normalizeModuleId('HTTPS'), 'https');
	assert.equal(normalizeModuleId('Protect'), 'protect');
	assert.equal(normalizeModuleToken('D1'), 'd1');
	assert.equal(OFFICIAL_MODULE_SPECS.d1.implemented, true);
	assert.equal(OFFICIAL_MODULE_SPECS.https.implemented, true);
	assert.equal(OFFICIAL_MODULE_SPECS.protect.implemented, true);
	assert.equal(OFFICIAL_MODULE_SPECS.sqlite.implemented, true);

	assert.deepEqual(
		validateModuleSelection(['https', 'protect', 'D1', 'd1']),
		['https', 'protect', 'd1'],
	);
	assert.deepEqual(validateModuleSelection(['sqlite', 'protect']), [
		'sqlite',
		'protect',
	]);

	// https <-> sqlite conflict (explicit or via stateful profile)
	for (const [mods, profile] of [
		[['https', 'sqlite'], null],
		[['sqlite', 'https'], null],
		[['https'], 'stateful'],
		[['https', 'protect', 'sqlite'], 'stateful'],
	]) {
		assert.throws(
			() => validateModuleSelection(mods, { profile }),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.MODULE_CONFLICT,
			`Expected MODULE_CONFLICT for ${JSON.stringify({ mods, profile })}`,
		);
	}

	// protect requires sqlite or d1
	for (const mods of [['protect'], ['https', 'protect']]) {
		assert.throws(
			() => validateModuleSelection(mods, { profile: 'stateless' }),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
			`Expected MODULE_DEPENDENCY_MISSING for ${JSON.stringify(mods)}`,
		);
	}
});

test('W14 validateConfig validates https, d1, and protect schemas and enforces conflicts/dependencies', () => {
	// Valid https + protect + D1 config
	const webRes = validateConfig({
		app: { id: 'cloud-vault', name: 'Cloud Vault', version: '0.2.0' },
		profile: 'stateless',
		modules: ['https', 'protect', 'D1'],
		network: {
			enabled: true,
			allowedOrigins: ['https://vault-api.example.workers.dev'],
		},
		https: {
			meta: {
				description: 'Zero-knowledge web vault',
				canonical: 'https://vault.example.com/',
				robots: 'index,follow',
				themeColor: '#111827',
				og: {
					title: 'Cloud Vault',
					url: 'https://vault.example.com/',
					image: 'https://vault.example.com/og.png',
				},
			},
		},
		d1: {
			timeoutMs: 12000,
		},
		protect: {
			mode: 'required',
		},
	});
	assert.deepEqual(webRes.config.modules, ['https', 'protect', 'd1']);
	assert.equal(
		webRes.config.https.referrer,
		'strict-origin-when-cross-origin',
	);
	assert.equal(webRes.config.d1.timeoutMs, 12000);
	assert.equal(webRes.config.protect.mode, 'required');
	assert.equal(webRes.config.protect.autoLockMinutes, 0);
	assert.equal(Object.isFrozen(webRes.config.https.meta.og), true);

	// Valid sqlite + protect with seed.sql
	const localRes = validateConfig({
		app: { id: 'local-vault', name: 'Local Vault' },
		profile: 'stateful',
		modules: ['sqlite', 'protect'],
		protect: {
			mode: 'optional',
			autoLockMinutes: 15,
			seed: './src/database/seed.sql',
		},
	});
	assert.equal(localRes.config.protect.mode, 'optional');
	assert.equal(localRes.config.protect.autoLockMinutes, 15);
	assert.equal(localRes.config.protect.seed, './src/database/seed.sql');

	// Conflict errors
	assert.throws(
		() =>
			validateConfig({
				app: { id: 'a', name: 'A' },
				profile: 'stateful',
				modules: ['https'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);
	assert.throws(
		() =>
			validateConfig({
				app: { id: 'a', name: 'A' },
				profile: 'stateless',
				modules: ['https', 'sqlite'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);

	// Dependency missing errors
	assert.throws(
		() =>
			validateConfig({
				app: { id: 'a', name: 'A' },
				profile: 'stateless',
				modules: ['protect'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
	);
	assert.throws(
		() =>
			validateConfig({
				app: { id: 'a', name: 'A' },
				profile: 'stateless',
				modules: ['https', 'protect'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
	);

	// Schema & security rejections
	const badConfigs = [
		// Section provided without enabling corresponding module
		{ app: { id: 'a', name: 'A' }, profile: 'stateless', https: {} },
		{ app: { id: 'a', name: 'A' }, profile: 'stateless', d1: {} },
		{ app: { id: 'a', name: 'A' }, profile: 'stateful', protect: {} },
		// Insecure http:// URL in https.meta
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['https'],
			https: { meta: { canonical: 'http://insecure.example.com/' } },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['https'],
			https: { referrer: 'not-a-valid-policy' },
		},
		// Forbidden secret in d1 config
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['d1'],
			d1: { apiToken: 'cf-secret-token' },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['d1'],
			d1: { timeoutMs: 250 },
		},
		// Forbidden passphrase in protect config
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateful',
			modules: ['sqlite', 'protect'],
			protect: { passphrase: 'plain-password-in-config' },
		},
		// Invalid protect mode / autoLockMinutes / seed without sqlite / non-sql seed
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateful',
			modules: ['sqlite', 'protect'],
			protect: { mode: 'always' },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateful',
			modules: ['sqlite', 'protect'],
			protect: { autoLockMinutes: -5 },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['https', 'protect', 'd1'],
			protect: { seed: './src/database/seed.sql' },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateful',
			modules: ['sqlite', 'protect'],
			protect: { seed: './src/database/seed.json' },
		},
	];
	for (const bad of badConfigs) {
		assert.throws(
			() => validateConfig(bad),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID,
			`Expected CONFIG_INVALID for ${JSON.stringify(bad)}`,
		);
	}
});

test('W14 resolveBuildConfig and validateArtifactHtml enforce conflicts/dependencies and block unimplemented CP-014 modules', async () => {
	assert.throws(
		() =>
			resolveBuildConfig({
				app: { id: 'c', name: 'C' },
				profile: 'stateful',
				modules: ['https'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);
	assert.throws(
		() =>
			resolveBuildConfig({
				app: { id: 'c', name: 'C' },
				profile: 'stateless',
				modules: ['https', 'protect'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING,
	);
	for (const cfg of [
		{
			app: { id: 'c', name: 'C' },
			profile: 'stateless',
			modules: ['router'],
		},
	]) {
		assert.throws(
			() => resolveBuildConfig(cfg),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.MODULE_NOT_FOUND,
			`Expected MODULE_NOT_FOUND (unimplemented in W14) for ${JSON.stringify(cfg)}`,
		);
	}

	// validateArtifactHtml rejects conflicting or missing-dependency manifests
	const tempDir = mkdtempSync(join(tmpdir(), 'htmlxl-w14-val-'));
	try {
		mkdirSync(resolve(tempDir, 'src'), { recursive: true });
		writeFileSync(
			resolve(tempDir, 'src/main.js'),
			"import 'virtual:htmlxl/app';\nawait HtmlXL.start();\n",
		);
		writeFileSync(
			resolve(tempDir, 'index.html'),
			'<!doctype html><html><head><title>Check</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);
		await build({
			root: tempDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl({
					app: { id: 'w14-check', name: 'Check' },
					profile: 'stateless',
				}),
			],
		});
		const calcHtml = readFileSync(
			resolve(tempDir, 'dist/Check.html'),
			'utf8',
		);
		const conflictHtml = calcHtml.replace(
			'"modules":[]',
			'"modules":["https","sqlite"]',
		);
		const conflictReport = validateArtifactHtml(conflictHtml, {
			profile: 'stateless',
		});
		assert.equal(conflictReport.ok, false);
		assert.ok(
			conflictReport.errors.some((e) => e.includes('MODULE_CONFLICT')),
			`Expected MODULE_CONFLICT in ${conflictReport.errors.join('; ')}`,
		);

		const missingDepHtml = calcHtml.replace(
			'"modules":[]',
			'"modules":["https","protect"]',
		);
		const missingDepReport = validateArtifactHtml(missingDepHtml, {
			profile: 'stateless',
		});
		assert.equal(missingDepReport.ok, false);
		assert.ok(
			missingDepReport.errors.some((e) =>
				e.includes('MODULE_DEPENDENCY_MISSING'),
			),
			`Expected MODULE_DEPENDENCY_MISSING in ${missingDepReport.errors.join('; ')}`,
		);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test('W14 CLI rejects https+sqlite conflict, protect without db, and unimplemented CP-014 modules with zero stray files', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-w14-cli-'));
	try {
		// https + sqlite conflict -> MODULE_CONFLICT
		for (const args of [
			['create', 'c1', '--with', 'https', 'sqlite'],
			['create', 'c2', '--with', 'sqlite', 'https'],
			['create', 'c3', '--with', 'https', 'protect', 'sqlite'],
		]) {
			const res = await execCli(args, workDir);
			assert.notEqual(res.code, 0);
			assert.match(res.stderr, /MODULE_CONFLICT/);
			assert.equal(existsSync(join(workDir, args[1])), false);
		}

		// protect without sqlite or d1 -> MODULE_DEPENDENCY_MISSING
		for (const args of [
			['create', 'm1', '--with', 'protect'],
			['create', 'm2', '--with', 'https', 'protect'],
		]) {
			const res = await execCli(args, workDir);
			assert.notEqual(res.code, 0);
			assert.match(res.stderr, /MODULE_DEPENDENCY_MISSING/);
			assert.match(res.stderr, /--with sqlite protect/);
			assert.match(res.stderr, /--with https protect d1/);
			assert.equal(existsSync(join(workDir, args[1])), false);
		}

		// Unimplemented post-MVP modules still fail honestly
		for (const [args, expectedMod, expectedStage] of [
			[['create', 'u4', '--with', 'router'], 'router', 'post-MVP'],
			[
				['create', 'u5', '--with', 'sqlite', 'document'],
				'document',
				'post-MVP',
			],
		]) {
			const res = await execCli(args, workDir);
			assert.notEqual(res.code, 0);
			assert.match(res.stderr, new RegExp(`'${expectedMod}'`));
			assert.match(res.stderr, new RegExp(expectedStage));
			assert.equal(existsSync(join(workDir, args[1])), false);
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});
