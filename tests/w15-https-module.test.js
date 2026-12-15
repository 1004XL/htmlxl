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
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import {
	createCoreRuntime,
	ERROR_CODES,
	HtmlXLError,
	LIFECYCLE_STATUS,
} from '../runtime/core/index.js';
import { createHttpsModule, detectHttpsInfo } from '../runtime/https/index.js';
import {
	htmlxl,
	resolveBuildConfig,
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

test('W15 runtime/https detects protocol/origin/localhost/file/secureContext and integrates with Core', async () => {
	const httpsInfo = detectHttpsInfo({
		location: {
			protocol: 'https:',
			origin: 'https://app.example.com',
			hostname: 'app.example.com',
		},
		isSecureContext: true,
	});
	assert.deepEqual(httpsInfo, {
		protocol: 'https:',
		origin: 'https://app.example.com',
		isHttps: true,
		isLocalhost: false,
		isFile: false,
		isSecureContext: true,
	});
	assert.equal(Object.isFrozen(httpsInfo), true);

	const localhostInfo = detectHttpsInfo({
		location: {
			protocol: 'http:',
			origin: 'http://127.0.0.1:4173',
			hostname: '127.0.0.1',
		},
		isSecureContext: true,
	});
	assert.equal(localhostInfo.isHttps, false);
	assert.equal(localhostInfo.isLocalhost, true);
	assert.equal(localhostInfo.isFile, false);
	assert.equal(localhostInfo.isSecureContext, true);

	const fileInfo = detectHttpsInfo({
		location: {
			protocol: 'file:',
			origin: 'file://',
			hostname: '',
		},
		isSecureContext: true,
	});
	assert.equal(fileInfo.isFile, true);
	assert.equal(fileInfo.isHttps, false);
	assert.equal(fileInfo.isLocalhost, false);

	const app = createCoreRuntime({
		config: {
			app: { id: 'web-tool', name: 'Web Tool', version: '0.2.0' },
			profile: 'stateless',
			modules: ['https'],
		},
		modules: [
			createHttpsModule({
				env: {
					location: {
						protocol: 'https:',
						origin: 'https://tools.example.com',
						hostname: 'tools.example.com',
					},
					isSecureContext: true,
				},
			}),
		],
		env: {
			EventTarget,
			CustomEvent,
			document: { createElement: () => ({}) },
		},
	});

	await app.start();
	assert.equal(app.status, LIFECYCLE_STATUS.RUNNING);
	assert.equal(app.hasModule('https'), true);
	assert.equal(app.hasModule('sqlite'), false);
	assert.equal(app.https.getInfo().origin, 'https://tools.example.com');
	assert.equal(app.https.getInfo().isHttps, true);

	await app.dispose();
	assert.equal('https' in app, false);

	// Conflict with sqlite fails explicitly at runtime resolution too
	assert.throws(
		() =>
			createCoreRuntime({
				config: {
					app: { id: 'bad', name: 'Bad' },
					profile: 'stateful',
					modules: ['sqlite', 'https'],
				},
				modules: [
					{ id: 'sqlite', conflicts: ['https'], init: async () => ({}) },
					createHttpsModule(),
				],
			}),
		(err) =>
			err instanceof HtmlXLError &&
			err.code === ERROR_CODES.MODULE_CONFLICT,
	);
});

test('W15 Vite https build emits single dist/index.html with escaped metadata, referrer, strict CSP, and blocks Mixed Content', async () => {
	const resolvedDefault = resolveBuildConfig({
		app: { id: 'static-site', name: 'Static Site' },
		profile: 'stateless',
		modules: ['https'],
	});
	assert.equal(resolvedDefault.outputFilename, 'index.html');
	assert.equal(
		resolvedDefault.manifest.https.referrer,
		'strict-origin-when-cross-origin',
	);

	const tempDir = mkdtempSync(resolve(tmpdir(), 'htmlxl-w15-https-build-'));
	try {
		mkdirSync(resolve(tempDir, 'src/styles'), { recursive: true });
		writeFileSync(
			resolve(tempDir, 'src/styles/main.css'),
			'body { font-family: system-ui, sans-serif; }\n',
		);
		writeFileSync(
			resolve(tempDir, 'src/main.js'),
			[
				"import 'virtual:htmlxl/app';",
				"import './styles/main.css';",
				'await HtmlXL.start({',
				'	mount() {',
				'		const info = HtmlXL.https.getInfo();',
				'		document.getElementById("app").textContent = `${HtmlXL.info.appName}:${info.protocol}:${info.isLocalhost}:${info.isFile}`;',
				'	},',
				'});',
				'',
			].join('\n'),
		);
		writeFileSync(
			resolve(tempDir, 'index.html'),
			'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Static Web App</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);

		await build({
			root: tempDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl({
					app: {
						id: 'static-web',
						name: 'Static Web',
						version: '0.2.0',
					},
					profile: 'stateless',
					modules: ['https'],
					https: {
						referrer: 'no-referrer',
						meta: {
							description: 'Fast "quoted" <safe> web tool',
							canonical: 'https://static.example.com/',
							robots: 'index,follow',
							themeColor: '#0f172a',
							og: {
								title: 'Static Web',
								description: 'Single-file hosted app',
								type: 'website',
								url: 'https://static.example.com/',
								image: 'https://static.example.com/preview.png',
								siteName: '1004XL',
							},
						},
					},
				}),
			],
		});

		const distDir = resolve(tempDir, 'dist');
		const distFiles = readdirSync(distDir);
		assert.deepEqual(distFiles, ['index.html']);

		const report = validateDistDirectory(distDir, {
			outputFilename: 'index.html',
			profile: 'stateless',
			appId: 'static-web',
			hasHttps: true,
			networkEnabled: false,
		});
		assert.equal(
			report.ok,
			true,
			`HTTPS validation failed: ${report.errors.join('; ')}`,
		);

		const html = readFileSync(report.htmlPath, 'utf8');
		assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
		assert.ok(
			html.includes(
				'<meta name="description" content="Fast &quot;quoted&quot; &lt;safe&gt; web tool">',
			),
		);
		assert.ok(
			html.includes(
				'<link rel="canonical" href="https://static.example.com/">',
			),
		);
		assert.ok(html.includes('<meta name="robots" content="index,follow">'));
		assert.ok(
			html.includes('<meta name="theme-color" content="#0f172a">'),
		);
		assert.ok(
			html.includes('<meta property="og:title" content="Static Web">'),
		);
		assert.ok(
			html.includes('<meta property="og:site_name" content="1004XL">'),
		);
		assert.ok(html.includes("connect-src 'none'"));
		assert.ok(html.includes("worker-src 'none'"));
		assert.ok(!html.includes('wasm-unsafe-eval'));

		// Negative validator tests for HTTPS security rules (HT01 / HT03)
		const noReferrer = html.replace(
			'<meta name="referrer" content="no-referrer">',
			'',
		);
		assert.equal(validateArtifactHtml(noReferrer).ok, false);

		const wrongReferrer = html.replace(
			'<meta name="referrer" content="no-referrer">',
			'<meta name="referrer" content="unsafe-url">',
		);
		assert.equal(validateArtifactHtml(wrongReferrer).ok, false);

		const mixedCanonical = html.replace(
			'https://static.example.com/',
			'http://static.example.com/',
		);
		const mixedReport = validateArtifactHtml(mixedCanonical);
		assert.equal(mixedReport.ok, false);
		assert.ok(
			mixedReport.errors.some((e) => /Mixed Content/i.test(e)),
			mixedReport.errors.join('; '),
		);

		const mixedCss = html.replace(
			'</style>',
			'body{background:url(http://insecure.example.com/a.png)}</style>',
		);
		const mixedCssReport = validateArtifactHtml(mixedCss);
		assert.equal(mixedCssReport.ok, false);
		assert.ok(
			mixedCssReport.errors.some((e) => /Mixed Content/i.test(e)),
			mixedCssReport.errors.join('; '),
		);

		const externalManifest = html.replace(
			'</head>',
			'<link rel="manifest" href="/manifest.webmanifest"></head>',
		);
		const manifestReport = validateArtifactHtml(externalManifest);
		assert.equal(manifestReport.ok, false);
		assert.ok(
			manifestReport.errors.some((e) => /manifest/i.test(e)),
			manifestReport.errors.join('; '),
		);

		// Isolation check: plain stateless build has zero https module code or referrer tag
		const plainDir = resolve(tempDir, 'plain-stateless');
		mkdirSync(resolve(plainDir, 'src'), { recursive: true });
		writeFileSync(
			resolve(plainDir, 'src/main.js'),
			"import 'virtual:htmlxl/app';\nawait HtmlXL.start();\n",
		);
		writeFileSync(
			resolve(plainDir, 'index.html'),
			'<!doctype html><html><head><title>Plain</title></head><body><main id="app"></main><script type="module" src="/src/main.js"></script></body></html>',
		);
		await build({
			root: plainDir,
			configFile: false,
			logLevel: 'silent',
			plugins: [
				htmlxl({
					app: { id: 'plain-app', name: 'Plain' },
					profile: 'stateless',
				}),
			],
		});
		const plainHtml = readFileSync(
			resolve(plainDir, 'dist/Plain.html'),
			'utf8',
		);
		assert.equal(plainHtml.includes('detectHttpsInfo'), false);
		assert.equal(plainHtml.includes('<meta name="referrer"'), false);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test('W15 CLI create --with https scaffolds clean single-HTML static web project that builds and validates', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-w15-cli-https-'));
	try {
		const res = await execCli(
			['create', 'my-web-tool', '--with', 'https'],
			workDir,
		);
		assert.equal(res.code, 0, res.stderr);
		assert.match(res.stdout, /dist\/index\.html/);

		const appDir = join(workDir, 'my-web-tool');
		assert.ok(existsSync(join(appDir, 'AGENTS.md')));
		assert.ok(existsSync(join(appDir, 'directions')));
		assert.ok(existsSync(join(appDir, 'src/main.js')));
		assert.equal(existsSync(join(appDir, 'src/database')), false);
		assert.equal(existsSync(join(appDir, '_headers')), false);
		assert.equal(existsSync(join(appDir, 'sw.js')), false);

		const cfg = (
			await import(pathToFileURL(join(appDir, 'htmlxl.config.js')).href)
		).default;
		assert.equal(cfg.profile, 'stateless');
		assert.deepEqual(cfg.modules, ['https']);
		assert.equal(cfg.output.filename, 'index.html');
		assert.equal(cfg.network.enabled, false);

		// Link workspace node_modules + htmlxl so Vite builds the generated scaffold cleanly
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

		const valRes = await execCli(['validate', 'dist'], appDir);
		assert.equal(valRes.code, 0, valRes.stderr);
		assert.ok(existsSync(join(appDir, 'dist/index.html')));
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});
