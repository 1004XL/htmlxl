import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	assertRequiredCapabilities,
	CORE_RESERVED_API_KEYS,
	createCoreRuntime,
	detectCapabilities,
	ERROR_CODES,
	HtmlXLError,
	LIFECYCLE_STATUS,
	registerGlobalHtmlXL,
	resolveModules,
	validateConfig,
} from '../runtime/core/index.js';

const ROOT = process.cwd();

function makeStatelessConfig(overrides = {}) {
	return {
		app: { id: 'calc-app', name: 'Calculator', version: '0.1.0' },
		profile: 'stateless',
		...overrides,
	};
}

function makeStatefulConfig(overrides = {}) {
	return {
		app: { id: 'notes-app', name: 'Notes', version: '0.1.0' },
		profile: 'stateful',
		...overrides,
	};
}

function makeBrowserEnv(overrides = {}) {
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
		showSaveFilePicker: async () => ({}),
		navigator: { locks: {} },
		BroadcastChannel: function FakeBC() {},
		crypto: { subtle: {} },
		...overrides,
	};
}

test('runtime/core contains zero optional module, sql.js, vite, or node:* imports', () => {
	const coreDir = resolve(ROOT, 'runtime/core');
	const files = readdirSync(coreDir).filter((f) => f.endsWith('.js'));
	assert.ok(files.length >= 5, 'Expected core runtime files');

	for (const file of files) {
		const src = readFileSync(resolve(coreDir, file), 'utf8');
		assert.ok(
			!/from\s+['"]node:/.test(src),
			`${file} must not import node:* built-ins`,
		);
		assert.ok(
			!/from\s+['"]sql\.js/.test(src),
			`${file} must not import sql.js`,
		);
		assert.ok(!/from\s+['"]vite/.test(src), `${file} must not import vite`);
		assert.ok(
			!/from\s+['"]\.\.\/(sqlite|draft|checkpoint|selfsave|filesystem|recovery|backup|migration|document|system-ui|router|d1)/.test(
				src,
			),
			`${file} must not import optional system modules`,
		);
	}
});

test('validateConfig normalizes and freezes valid configs and rejects invalid configs', () => {
	const { info, config } = validateConfig(
		makeStatelessConfig({
			output: { filename: 'Calculator.html' },
			network: {
				enabled: true,
				allowedOrigins: [
					'https://api.example.com',
					'https://api.example.com',
				],
			},
		}),
	);

	assert.equal(info.appId, 'calc-app');
	assert.equal(info.profile, 'stateless');
	assert.equal(config.network.enabled, true);
	assert.deepEqual(config.network.allowedOrigins, [
		'https://api.example.com',
	]);
	assert.equal(Object.isFrozen(info), true);
	assert.equal(Object.isFrozen(config), true);
	assert.equal(Object.isFrozen(config.network.allowedOrigins), true);

	const invalidCases = [
		null,
		{ app: { id: 'a', name: 'A' } }, // missing profile
		{ app: { id: 'a', name: 'A' }, profile: 'online' }, // invalid profile
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			unknownField: true,
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			database: { schema: './src/database/schema.sql' },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			persistence: { autosave: true },
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			modules: ['sqlite'],
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			network: {
				enabled: false,
				allowedOrigins: ['https://api.example.com'],
			},
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			network: {
				enabled: true,
				allowedOrigins: ['https://*.example.com'],
			},
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			network: {
				enabled: true,
				allowedOrigins: ['http://insecure.example.com'],
			},
		},
		{
			app: { id: 'a', name: 'A' },
			profile: 'stateless',
			output: { filename: '../escape.html' },
		},
	];

	for (const bad of invalidCases) {
		assert.throws(
			() => validateConfig(bad),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID,
			`Expected CONFIG_INVALID for ${JSON.stringify(bad)}`,
		);
	}
});

test('resolveModules sorts dependencies topologically and detects missing, circular, duplicate, and reserved-key errors', () => {
	const modA = { id: 'a', requires: [], init: async () => ({}) };
	const modB = { id: 'b', requires: ['a'], init: async () => ({}) };
	const modC = { id: 'c', requires: ['b', 'a'], init: async () => ({}) };

	// Exact duplicate reference is deduplicated; order resolves dependencies first
	const ordered = resolveModules([modC, modB, modA, modA], {
		profile: 'stateless',
	});
	assert.deepEqual(
		ordered.map((m) => m.id),
		['a', 'b', 'c'],
	);

	// Missing dependency
	assert.throws(
		() => resolveModules([modB], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_NOT_FOUND,
	);

	// Circular dependency
	const cyc1 = { id: 'x', requires: ['y'], init: async () => ({}) };
	const cyc2 = { id: 'y', requires: ['x'], init: async () => ({}) };
	assert.throws(
		() => resolveModules([cyc1, cyc2], { profile: 'stateless' }),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID &&
			/Circular/.test(err.message),
	);

	// Conflicting duplicate ID
	assert.throws(
		() =>
			resolveModules(
				[modA, { id: 'a', requires: [], init: async () => ({}) }],
				{ profile: 'stateless' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// Reserved core apiKey collision
	for (const key of CORE_RESERVED_API_KEYS) {
		assert.throws(
			() =>
				resolveModules(
					[{ id: `bad-${key}`, apiKey: key, init: async () => ({}) }],
					{ profile: 'stateless' },
				),
			(err) =>
				err instanceof HtmlXLError &&
				err.code === ERROR_CODES.CONFIG_INVALID,
		);
	}

	// Duplicate apiKey between two modules
	assert.throws(
		() =>
			resolveModules(
				[
					{ id: 'm1', apiKey: 'custom', init: async () => ({}) },
					{ id: 'm2', apiKey: 'custom', init: async () => ({}) },
				],
				{ profile: 'stateless' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// R04: stateless cannot register sqlite or sqlite-dependent module
	assert.throws(
		() =>
			resolveModules(
				[
					{
						id: 'document',
						requires: ['sqlite'],
						init: async () => ({}),
					},
				],
				{ profile: 'stateless' },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID &&
			/SQLite/.test(err.message),
	);
});

test('detectCapabilities checks only profile-required APIs and blocks stateful without Worker/WASM', async () => {
	const noWorkerEnv = makeBrowserEnv({ Worker: undefined });

	const statelessCaps = detectCapabilities('stateless', noWorkerEnv);
	assert.equal('worker' in statelessCaps, false);
	assert.equal('localStorage' in statelessCaps, false);

	const statelessApp = createCoreRuntime({
		config: makeStatelessConfig(),
		env: noWorkerEnv,
	});
	await statelessApp.start();
	assert.equal(statelessApp.status, LIFECYCLE_STATUS.RUNNING);
	await statelessApp.dispose();

	const statefulApp = createCoreRuntime({
		config: makeStatefulConfig(),
		env: noWorkerEnv,
		detectEnv: detectCapabilities,
		assertEnv: assertRequiredCapabilities,
	});
	await assert.rejects(
		() => statefulApp.start(),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.ENV_UNSUPPORTED,
	);
	assert.equal(statefulApp.status, LIFECYCLE_STATUS.FAILED);
});

test('registerGlobalHtmlXL enforces single global instance, idempotent re-registration, and conflict protection', () => {
	const fakeGlobal = {};
	const opts = { config: makeStatelessConfig(), env: makeBrowserEnv() };

	const first = registerGlobalHtmlXL(opts, fakeGlobal);
	assert.equal(fakeGlobal.HtmlXL, first);
	assert.equal('db' in first, false, 'Unselected db API must not exist');
	assert.equal(
		'storage' in first,
		false,
		'Unselected storage API must not exist',
	);
	assert.equal(
		'document' in first,
		false,
		'Unselected document API must not exist',
	);

	// Duplicate identical registration returns exact same instance
	const second = registerGlobalHtmlXL(opts, fakeGlobal);
	assert.equal(second, first);

	// Conflicting registration fails without overwriting existing global
	assert.throws(
		() =>
			registerGlobalHtmlXL(
				{
					config: makeStatelessConfig({
						app: { id: 'other-app', name: 'Other' },
					}),
					env: makeBrowserEnv(),
				},
				fakeGlobal,
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);
	assert.equal(fakeGlobal.HtmlXL, first);

	// Foreign pre-existing global is preserved and conflict throws
	const foreignGlobal = { HtmlXL: { foreign: true } };
	assert.throws(
		() => registerGlobalHtmlXL(opts, foreignGlobal),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);
	assert.deepEqual(foreignGlobal.HtmlXL, { foreign: true });
});

test('lifecycle initializes modules in dependency order, mounts, handles duplicate start(), and disposes in reverse order', async () => {
	const trace = [];
	const statuses = [];

	const modA = {
		id: 'alpha',
		apiKey: 'alpha',
		async init() {
			trace.push('init:alpha');
			await new Promise((r) => setTimeout(r, 15));
			return {
				api: Object.freeze({ value: 10 }),
				async dispose() {
					trace.push('dispose:alpha');
				},
			};
		},
	};
	const modB = {
		id: 'beta',
		requires: ['alpha'],
		apiKey: 'beta',
		async init(ctx) {
			const alphaApi = ctx.getModuleApi('alpha');
			trace.push(`init:beta(${alphaApi.value})`);
			return {
				api: Object.freeze({ doubled: alphaApi.value * 2 }),
				async dispose() {
					trace.push('dispose:beta');
				},
			};
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig({ modules: ['alpha', 'beta'] }),
		modules: [modB, modA],
		env: makeBrowserEnv(),
	});

	assert.equal(app.status, LIFECYCLE_STATUS.CREATED);
	assert.equal(app.hasModule('alpha'), true);
	assert.equal(app.hasModule('beta'), true);
	assert.equal(app.hasModule('sqlite'), false);

	app.events.addEventListener('app:statuschange', (ev) => {
		statuses.push(`${ev.detail.previousStatus}->${ev.detail.status}`);
	});

	// Duplicate concurrent start() calls share a single initialization
	const [r1, r2] = await Promise.all([
		app.start({
			mount(instance) {
				trace.push(`mount(${instance.beta.doubled})`);
				return () => {
					trace.push('cleanup:mount');
				};
			},
		}),
		app.start(),
	]);

	assert.equal(r1, app);
	assert.equal(r2, app);
	assert.equal(app.status, LIFECYCLE_STATUS.RUNNING);
	assert.equal(app.alpha.value, 10);
	assert.equal(app.beta.doubled, 20);

	// Subsequent start() while RUNNING is a no-op
	await app.start();
	assert.deepEqual(trace, ['init:alpha', 'init:beta(10)', 'mount(20)']);

	// Duplicate concurrent dispose() calls share a single reverse teardown
	await Promise.all([app.dispose(), app.dispose()]);
	assert.equal(app.status, LIFECYCLE_STATUS.DISPOSED);
	assert.equal('alpha' in app, false);
	assert.equal('beta' in app, false);
	assert.deepEqual(trace, [
		'init:alpha',
		'init:beta(10)',
		'mount(20)',
		'cleanup:mount',
		'dispose:beta',
		'dispose:alpha',
	]);
	assert.deepEqual(statuses, [
		'CREATED->INITIALIZING',
		'INITIALIZING->RUNNING',
		'RUNNING->DISPOSING',
		'DISPOSING->DISPOSED',
	]);

	// Restarting after DISPOSED is rejected (R03)
	await assert.rejects(
		() => app.start(),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_INIT_FAILED,
	);
});

test('init failure mid-chain rolls back already-initialized modules in reverse order and emits app:error', async () => {
	const trace = [];
	const errors = [];

	const mod1 = {
		id: 'one',
		apiKey: 'one',
		async init() {
			trace.push('init:one');
			return {
				api: { ready: true },
				async dispose() {
					trace.push('dispose:one');
				},
			};
		},
	};
	const mod2 = {
		id: 'two',
		requires: ['one'],
		apiKey: 'two',
		async init() {
			trace.push('init:two');
			return {
				api: { ready: true },
				async dispose() {
					trace.push('dispose:two');
				},
			};
		},
	};
	const mod3 = {
		id: 'three',
		requires: ['two'],
		async init() {
			trace.push('init:three:fail');
			throw new Error('boom');
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig(),
		modules: [mod1, mod2, mod3],
		env: makeBrowserEnv(),
	});

	app.events.addEventListener('app:error', (ev) => {
		errors.push(ev.detail);
	});

	await assert.rejects(
		() => app.start(),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_INIT_FAILED &&
			err.module === 'three',
	);

	assert.equal(app.status, LIFECYCLE_STATUS.FAILED);
	assert.equal('one' in app, false);
	assert.equal('two' in app, false);
	assert.deepEqual(trace, [
		'init:one',
		'init:two',
		'init:three:fail',
		'dispose:two',
		'dispose:one',
	]);
	assert.equal(errors.length, 1);
	assert.equal(errors[0].code, ERROR_CODES.MODULE_INIT_FAILED);
	assert.equal(errors[0].module, 'three');

	// Cannot restart after FAILED
	await assert.rejects(() => app.start(), HtmlXLError);
});

test('mount failure triggers reverse cleanup of all initialized modules', async () => {
	const trace = [];
	const mod1 = {
		id: 'one',
		apiKey: 'one',
		async init() {
			trace.push('init:one');
			return {
				api: {},
				async dispose() {
					trace.push('dispose:one');
				},
			};
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig(),
		modules: [mod1],
		env: makeBrowserEnv(),
	});

	await assert.rejects(
		() =>
			app.start({
				mount() {
					trace.push('mount:fail');
					throw new Error('dom mount failed');
				},
			}),
		(err) => err instanceof HtmlXLError && err.module === 'app',
	);

	assert.equal(app.status, LIFECYCLE_STATUS.FAILED);
	assert.equal('one' in app, false);
	assert.deepEqual(trace, ['init:one', 'mount:fail', 'dispose:one']);
});

test('dispose() called concurrently during INITIALIZING aborts cleanly into DISPOSED without reaching RUNNING', async () => {
	const trace = [];
	let releaseFirst;
	const firstGate = new Promise((r) => {
		releaseFirst = r;
	});

	const mod1 = {
		id: 'first',
		apiKey: 'first',
		async init() {
			trace.push('init:first:start');
			await firstGate;
			trace.push('init:first:done');
			return {
				api: {},
				async dispose() {
					trace.push('dispose:first');
				},
			};
		},
	};
	const mod2 = {
		id: 'second',
		requires: ['first'],
		async init() {
			trace.push('init:second:should-not-run');
			return {};
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig(),
		modules: [mod1, mod2],
		env: makeBrowserEnv(),
	});

	const startP = app.start();
	assert.equal(app.status, LIFECYCLE_STATUS.INITIALIZING);

	const disposeP = app.dispose();
	releaseFirst();

	await assert.rejects(
		() => startP,
		(err) => err instanceof HtmlXLError && /aborted/.test(err.message),
	);
	await disposeP;

	assert.equal(app.status, LIFECYCLE_STATUS.DISPOSED);
	assert.equal('first' in app, false);
	assert.deepEqual(trace, [
		'init:first:start',
		'init:first:done',
		'dispose:first',
	]);
});

test('dispose() continues cleaning remaining modules when one module dispose throws', async () => {
	const trace = [];
	const errors = [];

	const mod1 = {
		id: 'first',
		async init() {
			return {
				dispose() {
					trace.push('dispose:first');
				},
			};
		},
	};
	const mod2 = {
		id: 'second',
		requires: ['first'],
		async init() {
			return {
				dispose() {
					trace.push('dispose:second:fail');
					throw new Error('cleanup boom');
				},
			};
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig(),
		modules: [mod1, mod2],
		env: makeBrowserEnv(),
	});
	app.events.addEventListener('app:error', (ev) => errors.push(ev.detail));

	await app.start();
	await assert.rejects(() => app.dispose(), HtmlXLError);

	assert.equal(app.status, LIFECYCLE_STATUS.DISPOSED);
	assert.deepEqual(trace, ['dispose:second:fail', 'dispose:first']);
	assert.equal(errors.length, 1);
});

test('module init context restricts getModuleApi to declared requires only', async () => {
	const modA = {
		id: 'a',
		async init() {
			return { api: { secret: 1 } };
		},
	};
	const modB = {
		id: 'b',
		requires: [],
		async init(ctx) {
			ctx.getModuleApi('a');
			return {};
		},
	};

	const app = createCoreRuntime({
		config: makeStatelessConfig(),
		modules: [modA, modB],
		env: makeBrowserEnv(),
	});

	await assert.rejects(
		() => app.start(),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_NOT_FOUND &&
			err.module === 'b',
	);
});
