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
import { resolve } from 'node:path';
import { build, createServer } from 'vite';
import { ERROR_CODES, HtmlXLError } from '../runtime/core/index.js';
import {
	htmlxl,
	resolveBuildConfig,
	validateArtifactHtml,
	validateDistDirectory,
} from '../vite/index.js';

import {
	composeSelfSavedHtml,
	extractExternalHtmlDataBlock,
} from '../runtime/selfsave/index.js';

const ROOT = process.cwd();
const CALC_DIR = resolve(ROOT, 'examples/calculator');
const CALC_DIST = resolve(CALC_DIR, 'dist');
const NOTES_DIR = resolve(ROOT, 'examples/notes');
const NOTES_DIST = resolve(NOTES_DIR, 'dist');

// 1x1 transparent PNG bytes
const TINY_PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('resolveBuildConfig validates stateless config and rejects unimplemented profiles/modules', () => {
	const resolved = resolveBuildConfig({
		app: { id: 'demo', name: 'Demo App', version: '1.0.0' },
		profile: 'stateless',
		network: {
			enabled: true,
			allowedOrigins: ['https://api.example.com'],
		},
	});
	assert.equal(resolved.outputFilename, 'DemoApp.html');
	assert.equal(resolved.manifest.appId, 'demo');
	assert.equal(resolved.manifest.profile, 'stateless');
	assert.deepEqual(resolved.manifest.network.allowedOrigins, [
		'https://api.example.com',
	]);

	// Unimplemented post-MVP document profile must fail explicitly
	assert.throws(
		() =>
			resolveBuildConfig({
				app: { id: 'docs', name: 'Docs' },
				profile: 'document',
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// Stateful profile without existing schema.sql fails explicitly
	assert.throws(
		() =>
			resolveBuildConfig(
				{
					app: { id: 'notes', name: 'Notes' },
					profile: 'stateful',
					database: { schema: './does-not-exist/schema.sql' },
				},
				{ projectRoot: ROOT },
			),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.CONFIG_INVALID,
	);

	// Unimplemented optional module must fail explicitly
	assert.throws(
		() =>
			resolveBuildConfig({
				app: { id: 'demo', name: 'Demo' },
				profile: 'stateless',
				modules: ['router'],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_NOT_FOUND,
	);
});

test('examples/calculator builds into single standalone Calculator.html with zero SQLite/WASM and valid CSP', async () => {
	await build({
		root: CALC_DIR,
		configFile: resolve(CALC_DIR, 'vite.config.js'),
		logLevel: 'silent',
	});

	const report = validateDistDirectory(CALC_DIST, {
		outputFilename: 'Calculator.html',
		profile: 'stateless',
		appId: 'htmlxl-calculator',
		networkEnabled: false,
	});

	assert.equal(
		report.ok,
		true,
		`Calculator validation errors: ${report.errors.join('; ')}`,
	);
	assert.equal(report.fileName, 'Calculator.html');
	assert.equal(report.manifest.appId, 'htmlxl-calculator');
	assert.equal(report.manifest.profile, 'stateless');

	const html = readFileSync(report.htmlPath, 'utf8');
	assert.ok(
		html.includes('data:image/svg+xml'),
		'Expected icon.svg to be inlined as data URL',
	);
	assert.ok(
		html.includes("connect-src 'none'"),
		'Expected strict offline connect-src',
	);
	assert.ok(
		html.includes("worker-src 'none'"),
		'Stateless app must keep worker-src none',
	);
	assert.ok(
		!html.includes('wasm-unsafe-eval'),
		'Stateless app must not grant wasm-unsafe-eval',
	);
});

test('asset pipeline inlines both JS binary PNG imports and CSS url() assets with zero external files', async () => {
	const tempDir = mkdtempSync(resolve(tmpdir(), 'htmlxl-w03-assets-'));
	try {
		mkdirSync(resolve(tempDir, 'src/assets'), { recursive: true });
		mkdirSync(resolve(tempDir, 'src/styles'), { recursive: true });

		writeFileSync(
			resolve(tempDir, 'src/assets/pixel.png'),
			Buffer.from(TINY_PNG_BASE64, 'base64'),
		);
		writeFileSync(
			resolve(tempDir, 'src/assets/bg.svg'),
			'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#0ea5e9"/></svg>',
		);
		writeFileSync(
			resolve(tempDir, 'src/styles/main.css'),
			'.box { background-image: url("../assets/bg.svg"); min-height: 16px; }\n',
		);
		writeFileSync(
			resolve(tempDir, 'src/main.js'),
			[
				"import 'virtual:htmlxl/app';",
				"import './styles/main.css';",
				"import pixelUrl from './assets/pixel.png';",
				'await HtmlXL.start({',
				'	mount() {',
				'		const img = document.createElement("img");',
				'		img.src = pixelUrl;',
				'		document.getElementById("app").append(img);',
				'	},',
				'});',
				'',
			].join('\n'),
		);
		writeFileSync(
			resolve(tempDir, 'index.html'),
			'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Asset Test</title></head><body><main id="app" class="box"></main><script type="module" src="/src/main.js"></script></body></html>',
		);

		await build({
			root: tempDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl({
					app: {
						id: 'asset-test',
						name: 'AssetTest',
						version: '0.1.0',
					},
					profile: 'stateless',
					output: { filename: 'AssetTest.html' },
				}),
			],
		});

		const distDir = resolve(tempDir, 'dist');
		const report = validateDistDirectory(distDir, {
			outputFilename: 'AssetTest.html',
			profile: 'stateless',
			appId: 'asset-test',
		});
		assert.equal(
			report.ok,
			true,
			`Asset build errors: ${report.errors.join('; ')}`,
		);

		const html = readFileSync(report.htmlPath, 'utf8');
		assert.ok(html.includes('data:image/png;base64,'));
		assert.ok(html.includes('data:image/svg+xml'));
		assert.ok(html.includes('img-src data:'));
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test('validateArtifactHtml and validateDistDirectory catch broken negative fixtures', () => {
	const validHtml = readFileSync(
		resolve(CALC_DIST, 'Calculator.html'),
		'utf8',
	);
	assert.equal(
		validateArtifactHtml(validHtml, { profile: 'stateless' }).ok,
		true,
	);

	// 1. External script tag
	const extScript = validHtml.replace(
		'</body>',
		'<script src="https://cdn.example.com/lib.js"></script></body>',
	);
	assert.equal(validateArtifactHtml(extScript).ok, false);

	// 2. External stylesheet
	const extCss = validHtml.replace(
		'</head>',
		'<link rel="stylesheet" href="./app.css"></head>',
	);
	assert.equal(validateArtifactHtml(extCss).ok, false);

	// 3. Source map / HMR leak
	assert.equal(
		validateArtifactHtml(`${validHtml}\n//# sourceMappingURL=app.js.map`)
			.ok,
		false,
	);
	assert.equal(
		validateArtifactHtml(
			validHtml.replace('</head>', '<!-- /@vite/client --></head>'),
		).ok,
		false,
	);

	// 4. Tampered executable script breaks CSP SHA-256 hash
	const tamperedScript = validHtml.replace(
		'<script type="module">',
		'<script type="module">/*tampered*/',
	);
	const tamperRes = validateArtifactHtml(tamperedScript);
	assert.equal(tamperRes.ok, false);
	assert.ok(
		tamperRes.errors.some((e) => e.includes('hash')),
		`Expected hash error, got: ${tamperRes.errors.join('; ')}`,
	);

	// 5. Missing CSP meta
	const noCsp = validHtml.replace(
		/<meta http-equiv="Content-Security-Policy"[^>]+>/,
		'',
	);
	assert.equal(validateArtifactHtml(noCsp).ok, false);

	// 6. SQLite/WASM leaked into stateless artifact
	const leakedWasm = validHtml.replace(
		'</body>',
		'<!-- WebAssembly sqlite_version --></body>',
	);
	const leakRes = validateArtifactHtml(leakedWasm, { profile: 'stateless' });
	assert.equal(leakRes.ok, false);
	assert.ok(
		leakRes.errors.some((e) => e.includes('Stateless artifact')),
		`Expected stateless leak error, got: ${leakRes.errors.join('; ')}`,
	);

	// 7. Extra file in dist directory
	const badDist = mkdtempSync(resolve(tmpdir(), 'htmlxl-w03-baddist-'));
	try {
		writeFileSync(resolve(badDist, 'Calculator.html'), validHtml);
		writeFileSync(resolve(badDist, 'extra.js'), 'console.log(1);');
		const distRes = validateDistDirectory(badDist, {
			outputFilename: 'Calculator.html',
		});
		assert.equal(distRes.ok, false);
		assert.ok(
			distRes.errors.some((e) => e.includes('exactly 1 HTML file')),
		);
	} finally {
		rmSync(badDist, { recursive: true, force: true });
	}
});

test('Vite dev middleware blocks /directions/ requests with 403 and resolves virtual:htmlxl/app', async () => {
	const server = await createServer({
		root: CALC_DIR,
		configFile: resolve(CALC_DIR, 'vite.config.js'),
		logLevel: 'silent',
		server: {
			middlewareMode: true,
		},
	});
	try {
		const transformed = await server.transformRequest('virtual:htmlxl/app');
		assert.ok(
			transformed && transformed.code.includes('registerGlobalHtmlXL'),
			'Expected virtual:htmlxl/app to resolve in Vite dev mode',
		);

		const headers = {};
		const status = await new Promise((resolveStatus, rejectStatus) => {
			const fakeReq = {
				url: '/directions/secret.md',
				method: 'GET',
				headers: { host: '127.0.0.1:5173' },
			};
			const fakeRes = {
				statusCode: 200,
				getHeader(k) {
					return headers[k.toLowerCase()];
				},
				setHeader(k, v) {
					headers[k.toLowerCase()] = v;
				},
				end() {
					resolveStatus(this.statusCode);
				},
			};
			server.middlewares(fakeReq, fakeRes, (err) => {
				if (err) rejectStatus(err);
				else resolveStatus(200);
			});
		});
		assert.equal(status, 403);
	} finally {
		await server.close();
	}
});

test('examples/notes builds into single standalone Notes.html with SQLite Worker, capture, licenses, and valid CSP', async () => {
	await build({
		root: NOTES_DIR,
		configFile: resolve(NOTES_DIR, 'vite.config.js'),
		logLevel: 'silent',
	});

	const report = validateDistDirectory(NOTES_DIST, {
		outputFilename: 'Notes.html',
		profile: 'stateful',
		appId: 'htmlxl-notes',
		networkEnabled: false,
	});
	assert.equal(
		report.ok,
		true,
		`Notes validation errors: ${report.errors.join('; ')}`,
	);
	assert.equal(report.fileName, 'Notes.html');
	assert.equal(report.manifest.appId, 'htmlxl-notes');
	assert.equal(report.manifest.profile, 'stateful');

	const html = readFileSync(report.htmlPath, 'utf8');
	assert.ok(html.includes('worker-src blob:'));
	assert.ok(html.includes("'wasm-unsafe-eval'"));
	assert.ok(html.includes('Copyright (c) 2017 sql.js authors'));

	// Verify Self-Save composition preserves exact CSP hashes & manifest while updating DB slot
	const savedHtml = composeSelfSavedHtml(html, { dbBase64: 'U1FMaXRl' });
	const savedValidation = validateArtifactHtml(savedHtml, {
		profile: 'stateful',
		appId: 'htmlxl-notes',
		networkEnabled: false,
	});
	assert.equal(
		savedValidation.ok,
		true,
		`Saved Notes HTML validation errors: ${savedValidation.errors.join('; ')}`,
	);
	const extracted = extractExternalHtmlDataBlock(savedHtml);
	assert.equal(extracted.state, 'embedded');
	assert.equal(extracted.base64, 'U1FMaXRl');
	assert.equal(extracted.manifest.appId, 'htmlxl-notes');
});
