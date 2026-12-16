import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { ERROR_CODES, HtmlXLError } from '../runtime/core/index.js';
import {
	bytesToBase64,
	createKeySession,
	DEFAULT_PBKDF2_ITERATIONS,
	encryptEnvelope,
	validatePassphrase,
} from '../runtime/protect/crypto.js';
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

function execValidatedSeedSql(db, sql, label) {
	if (typeof sql !== 'string' || sql.trim().length === 0) return;
	const it = db.iterateStatements(sql);
	for (const stmt of it) {
		const norm = stmt.getNormalizedSQL();
		if (norm.toLowerCase().includes('__htmlxl_')) {
			it.return?.();
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`${label} must not reference reserved "__htmlxl_*" tables or objects.`,
				{ module: 'protect' },
			);
		}
		if (
			/^(?:PRAGMA|BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM)(?![A-Z0-9_])/.test(
				norm,
			)
		) {
			it.return?.();
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`${label} must not contain PRAGMA, transaction control, ATTACH, or VACUUM statements.`,
				{ module: 'protect' },
			);
		}
		while (stmt.step()) {
			// execute validated statement so subsequent statements see created tables
		}
	}
}

async function buildEncryptedSeedDatabase(res, options = {}) {
	const passphrase =
		options.protectPassphrase ?? process.env.HTMLXL_PROTECT_PASSPHRASE;
	if (typeof passphrase !== 'string' || passphrase.length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.PROTECT_BUILD_PASSPHRASE_REQUIRED,
			'Building an app with protect.seed requires a build-time passphrase via HTMLXL_PROTECT_PASSPHRASE environment variable (or options.protectPassphrase). Plaintext seed builds are forbidden (PR05).',
			{ module: 'protect' },
		);
	}
	validatePassphrase(passphrase, { requireMinLength: true });

	const SQL = await initSqlJs();
	const db = new SQL.Database();
	try {
		db.run('PRAGMA foreign_keys = ON;');
		if (res.schemaSql && res.schemaSql.trim()) {
			execValidatedSeedSql(db, res.schemaSql, 'schema.sql');
		}
		if (res.seedSql && res.seedSql.trim()) {
			execValidatedSeedSql(db, res.seedSql, 'seed.sql');
		}

		const documentId = `doc-${randomUUID()}`;
		const lineageId = `lin-${randomUUID()}`;
		const createdAt = new Date().toISOString();
		db.run(
			'CREATE TABLE IF NOT EXISTS __htmlxl_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
		);
		const metaEntries = [
			['app_id', res.info.appId],
			['document_id', documentId],
			['lineage_id', lineageId],
			['data_revision', '0'],
			['applied_through', '0'],
			['created_at', createdAt],
		];
		for (const [k, v] of metaEntries) {
			db.run(
				'INSERT OR REPLACE INTO __htmlxl_meta(key, value) VALUES (?, ?);',
				[k, String(v)],
			);
		}
		db.run(`PRAGMA user_version = ${res.schemaVersion};`);

		const integrity = db.exec('PRAGMA integrity_check;');
		const integrityVal = integrity[0]?.values?.[0]?.[0];
		if (integrityVal !== 'ok') {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				`Seeded SQLite database failed integrity_check: ${String(integrityVal)}`,
				{ module: 'protect' },
			);
		}
		const fkCheck = db.exec('PRAGMA foreign_key_check;');
		if (fkCheck.length > 0 && fkCheck[0].values.length > 0) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				'Seeded SQLite database failed foreign_key_check.',
				{ module: 'protect' },
			);
		}

		const plainDbBytes = db.export();
		const iterations =
			options.protectIterations ?? DEFAULT_PBKDF2_ITERATIONS;
		const session = await createKeySession(passphrase, { iterations });
		const encryptedBytes = await encryptEnvelope(plainDbBytes, session, {
			appId: res.info.appId,
			scopeId: documentId,
			purpose: 'db',
		});

		return {
			seedDbBase64: bytesToBase64(encryptedBytes),
			seedDbEncrypted: true,
			passphrase,
			documentId,
			keyEpoch: session.keyEpoch,
		};
	} finally {
		db.close();
	}
}

function generateVirtualAppSource(resolved) {
	const coreImportPath = toPosixImportPath(resolved.coreEntryPath);
	const isStateful = resolved.config.profile === 'stateful';
	const hasHttps = resolved.config.modules.includes('https');
	const hasD1 = resolved.config.modules.includes('d1');
	const hasProtect = resolved.config.modules.includes('protect');

	const imports = [];
	const setupLines = [];
	const moduleVars = [];

	if (isStateful) {
		imports.push(
			`import { assertRequiredCapabilities, detectCapabilities, registerGlobalHtmlXL } from ${JSON.stringify(coreImportPath)};`,
		);
		const sqliteImportPath = toPosixImportPath(resolved.sqliteEntryPath);
		const workerImportPath = `${toPosixImportPath(resolved.sqliteWorkerPath)}?worker&inline`;
		const selfSaveImportPath = toPosixImportPath(
			resolved.selfSaveEntryPath,
		);
		imports.push(
			`import { createSqliteModule } from ${JSON.stringify(sqliteImportPath)};`,
			`import SqliteWorker from ${JSON.stringify(workerImportPath)};`,
			`import { createPersistenceModule } from ${JSON.stringify(selfSaveImportPath)};`,
		);
		setupLines.push(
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
			`	deferOpenForProtect: ${JSON.stringify(hasProtect)},`,
			'});',
		);
		moduleVars.push('sqliteModule', 'persistenceModule');
	} else {
		imports.push(
			`import { registerGlobalHtmlXL } from ${JSON.stringify(coreImportPath)};`,
		);
	}

	if (hasHttps) {
		const httpsImportPath = toPosixImportPath(resolved.httpsEntryPath);
		imports.push(
			`import { createHttpsModule } from ${JSON.stringify(httpsImportPath)};`,
		);
		setupLines.push('const httpsModule = createHttpsModule();');
		moduleVars.push('httpsModule');
	}

	if (hasD1) {
		const d1ImportPath = toPosixImportPath(resolved.d1EntryPath);
		imports.push(
			`import { createD1Module } from ${JSON.stringify(d1ImportPath)};`,
		);
		setupLines.push('const d1Module = createD1Module();');
		moduleVars.push('d1Module');
	}

	if (hasProtect) {
		const protectImportPath = toPosixImportPath(resolved.protectEntryPath);
		imports.push(
			`import { createProtectModule } from ${JSON.stringify(protectImportPath)};`,
		);
		setupLines.push('const protectModule = createProtectModule();');
		moduleVars.push('protectModule');
	}

	const regLines = [
		...imports,
		`const config = ${JSON.stringify(resolved.config)};`,
		...setupLines,
		'registerGlobalHtmlXL({',
		'	config,',
		`	modules: [${moduleVars.join(', ')}],`,
		...(isStateful
			? [
					'	detectEnv: detectCapabilities,',
					'	assertEnv: assertRequiredCapabilities,',
				]
			: []),
		'});',
		'',
	];

	return regLines.join('\n');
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
					for (let i = 0; i < 2; i += 1) {
						try {
							const nextDecoded = decodeURIComponent(decoded);
							if (nextDecoded === decoded) break;
							decoded = nextDecoded;
						} catch {
							break;
						}
					}
					const normalized = decoded
						.replaceAll('\\', '/')
						.toLowerCase();
					const segments = normalized.split('/').filter(Boolean);
					if (segments.includes('directions')) {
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

		async generateBundle(_outputOptions, bundle) {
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

			let seedDbBase64 = '';
			let seedDbEncrypted = false;
			let buildPassphrase = null;
			if (res.config.modules.includes('protect') && res.seedSql) {
				const seeded = await buildEncryptedSeedDatabase(res, options);
				seedDbBase64 = seeded.seedDbBase64;
				seedDbEncrypted = seeded.seedDbEncrypted;
				buildPassphrase = seeded.passphrase;
			}

			const standaloneHtml = composeStandaloneHtml({
				sourceHtml,
				jsCode,
				cssCode,
				manifest: res.manifest,
				config: res.config,
				licenseNotice: res.licenseNotice ?? null,
				seedDbBase64,
				seedDbEncrypted,
			});

			const validation = validateArtifactHtml(standaloneHtml, {
				profile: res.info.profile,
				appId: res.info.appId,
				networkEnabled: res.config.network.enabled,
				forbiddenPassphrase: buildPassphrase,
				forbiddenSeedText: res.seedSql,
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
