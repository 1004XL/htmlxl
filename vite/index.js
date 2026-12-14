import { resolve } from 'node:path';
import { resolveBuildConfig } from './config/resolve.js';
import { composeStandaloneHtml } from './composer/compose.js';
import {
	validateArtifactHtml,
	validateDistDirectory,
} from './validator/validate.js';

export const VIRTUAL_APP_ID = 'virtual:htmlxl/app';
const RESOLVED_VIRTUAL_APP_ID = `\0${VIRTUAL_APP_ID}`;

function toPosixImportPath(absPath) {
	return absPath.replaceAll('\\', '/');
}

function generateVirtualAppSource(resolved) {
	const coreImportPath = toPosixImportPath(resolved.coreEntryPath);

	if (resolved.config.profile === 'stateless') {
		return [
			`import { registerGlobalHtmlXL } from ${JSON.stringify(coreImportPath)};`,
			`const config = ${JSON.stringify(resolved.config)};`,
			'registerGlobalHtmlXL({ config, modules: [] });',
			'',
		].join('\n');
	}

	const sqliteImportPath = toPosixImportPath(resolved.sqliteEntryPath);
	const workerImportPath = `${toPosixImportPath(resolved.sqliteWorkerPath)}?worker&inline`;
	const selfSaveImportPath = toPosixImportPath(resolved.selfSaveEntryPath);

	return [
		`import { assertRequiredCapabilities, detectCapabilities, registerGlobalHtmlXL } from ${JSON.stringify(coreImportPath)};`,
		`import { createSqliteModule } from ${JSON.stringify(sqliteImportPath)};`,
		`import SqliteWorker from ${JSON.stringify(workerImportPath)};`,
		`import { createPersistenceModule } from ${JSON.stringify(selfSaveImportPath)};`,
		`const config = ${JSON.stringify(resolved.config)};`,
		`const schemaSql = ${JSON.stringify(resolved.schemaSql)};`,
		`const schemaVersion = ${JSON.stringify(resolved.schemaVersion)};`,
		`const outputFilename = ${JSON.stringify(resolved.outputFilename)};`,
		'const sqliteModule = createSqliteModule({',
		'	createWorker: () => new SqliteWorker(),',
		'	schemaSql,',
		'	schemaVersion,',
		'	autoInit: false,',
		'});',
		'const persistenceModule = createPersistenceModule({',
		'	schemaSql,',
		'	schemaVersion,',
		'	outputFilename,',
		'});',
		'registerGlobalHtmlXL({',
		'	config,',
		'	modules: [sqliteModule, persistenceModule],',
		'	detectEnv: detectCapabilities,',
		'	assertEnv: assertRequiredCapabilities,',
		'});',
		'',
	].join('\n');
}

export function htmlxl(rawConfig, options = {}) {
	let resolved = null;
	let virtualSource = '';

	function ensureResolved(projectRoot) {
		if (!resolved) {
			resolved = resolveBuildConfig(rawConfig, {
				...options,
				projectRoot:
					options.projectRoot ??
					resolve(process.cwd(), projectRoot || '.'),
			});
			virtualSource = generateVirtualAppSource(resolved);
		}
		return resolved;
	}

	const virtualAndDevPlugin = {
		name: 'htmlxl:runtime',

		config(userConfig, env) {
			ensureResolved(userConfig?.root || process.cwd());
			const isBuild = env.command === 'build';
			const baseConfig = {
				publicDir: false,
				server: {
					host: userConfig?.server?.host ?? '127.0.0.1',
				},
			};

			if (!isBuild) {
				return baseConfig;
			}

			return {
				...baseConfig,
				build: {
					emptyOutDir: true,
					sourcemap: false,
					minify: 'oxc',
					cssCodeSplit: false,
					copyPublicDir: false,
					assetsInlineLimit: 100 * 1024 * 1024,
					rolldownOptions: {
						output: {
							format: 'es',
							codeSplitting: false,
						},
					},
				},
			};
		},

		configureServer(server) {
			server.middlewares.use(
				function htmlxlDirectionsGuard(req, res, next) {
					const rawUrl = (req.url || '').split('?')[0];
					let decoded = rawUrl;
					try {
						decoded = decodeURIComponent(rawUrl);
					} catch {
						// keep raw
					}
					if (
						decoded === '/directions' ||
						decoded.startsWith('/directions/') ||
						decoded.includes('/directions/')
					) {
						res.statusCode = 403;
						res.setHeader(
							'Content-Type',
							'text/plain; charset=utf-8',
						);
						res.end(
							'Forbidden: directions/ is not served by HtmlXL dev server.',
						);
						return;
					}
					next();
				},
			);
		},

		resolveId(id) {
			if (id === VIRTUAL_APP_ID) {
				return RESOLVED_VIRTUAL_APP_ID;
			}
			return null;
		},

		load(id) {
			if (id === RESOLVED_VIRTUAL_APP_ID) {
				ensureResolved(process.cwd());
				return virtualSource;
			}
			return null;
		},
	};

	const composePlugin = {
		name: 'htmlxl:compose',
		enforce: 'post',

		generateBundle(_outputOptions, bundle) {
			const res = ensureResolved(process.cwd());
			const htmlAssets = [];
			const jsChunks = [];
			const cssAssets = [];
			const unexpectedAssets = [];

			for (const [fileName, item] of Object.entries(bundle)) {
				if (item.type === 'chunk') {
					jsChunks.push(item);
				} else if (fileName.endsWith('.html')) {
					htmlAssets.push(item);
				} else if (fileName.endsWith('.css')) {
					cssAssets.push(item);
				} else {
					unexpectedAssets.push(fileName);
				}
			}

			if (unexpectedAssets.length > 0) {
				this.error(
					`HtmlXL build requires all assets to be inlined; unexpected external asset(s): ${unexpectedAssets.join(', ')}`,
				);
			}
			if (jsChunks.length !== 1) {
				this.error(
					`HtmlXL build expects exactly 1 JS chunk, found ${jsChunks.length}.`,
				);
			}

			const sourceHtml =
				htmlAssets.length > 0 ? String(htmlAssets[0].source) : '';
			const jsCode = jsChunks[0].code;
			const cssCode = cssAssets.map((a) => String(a.source)).join('\n');

			const standaloneHtml = composeStandaloneHtml({
				sourceHtml,
				jsCode,
				cssCode,
				manifest: res.manifest,
				config: res.config,
				licenseNotice: res.licenseNotice ?? null,
			});

			const validation = validateArtifactHtml(standaloneHtml, {
				profile: res.info.profile,
				appId: res.info.appId,
				networkEnabled: res.config.network.enabled,
			});

			if (!validation.ok) {
				this.error(
					`HtmlXL artifact validation failed:\n- ${validation.errors.join('\n- ')}`,
				);
			}

			for (const fileName of Object.keys(bundle)) {
				delete bundle[fileName];
			}

			this.emitFile({
				type: 'asset',
				fileName: res.outputFilename,
				source: standaloneHtml,
			});
		},
	};

	return [virtualAndDevPlugin, composePlugin];
}

export {
	composeStandaloneHtml,
	resolveBuildConfig,
	validateArtifactHtml,
	validateDistDirectory,
};
export default htmlxl;
