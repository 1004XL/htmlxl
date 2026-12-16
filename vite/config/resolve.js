import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	ERROR_CODES,
	HtmlXLError,
	OFFICIAL_MODULE_SPECS,
	validateConfig,
} from '../../runtime/core/index.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../..');
const require = createRequire(import.meta.url);

function readFrameworkVersion() {
	try {
		const pkg = JSON.parse(
			readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'),
		);
		return typeof pkg.version === 'string' && pkg.version.trim()
			? pkg.version.trim()
			: '0.0.0';
	} catch {
		return '0.0.0';
	}
}

function readSqlJsLicenseNotice() {
	let licensePath = null;
	try {
		licensePath = require.resolve('sql.js/LICENSE');
	} catch {
		const fallback = resolve(REPO_ROOT, 'node_modules/sql.js/LICENSE');
		if (existsSync(fallback)) {
			licensePath = fallback;
		}
	}
	const sqlJsLicense =
		licensePath && existsSync(licensePath)
			? readFileSync(licensePath, 'utf8').trim()
			: 'sql.js (MIT License) / SQLite (Public Domain)';
	return [
		'Third-Party Notices',
		'',
		'HtmlXL Framework (MIT License, Copyright (c) 2026 1004XL)',
		'',
		'sql.js 1.17.0 (MIT License) / SQLite 3.54.1 (Public Domain)',
		sqlJsLicense,
	].join('\n');
}

function readConsumerAppVersion(projectRoot) {
	try {
		const pkgPath = resolve(projectRoot, 'package.json');
		if (!existsSync(pkgPath)) return null;
		const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
		return typeof pkg.version === 'string' && pkg.version.trim()
			? pkg.version.trim()
			: null;
	} catch {
		return null;
	}
}

function resolvePathInsideRoot(projectRoot, rawRelPath, fieldName) {
	const rootAbs = resolve(projectRoot);
	const candidate = resolve(rootAbs, String(rawRelPath ?? ''));
	const rel = relative(rootAbs, candidate);
	if (rel.startsWith('..') || isAbsolute(rel)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Configuration field "${fieldName}" must resolve inside the project root, got "${rawRelPath}".`,
			{ module: 'vite' },
		);
	}
	return candidate;
}

function defaultOutputFilename(appName) {
	const cleaned = appName.replace(/[^a-zA-Z0-9_-]+/g, '').trim();
	return `${cleaned || 'Application'}.html`;
}

function loadMigrations(migrationsDirAbs) {
	if (!migrationsDirAbs || !existsSync(migrationsDirAbs)) {
		return [];
	}
	const files = readdirSync(migrationsDirAbs)
		.filter((f) => f.endsWith('.sql'))
		.sort();
	const parsed = [];
	for (const file of files) {
		const match = /^(\d+)-to-(\d+)\.sql$/i.exec(file);
		if (!match) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Invalid SQL migration filename "${file}". Expected "<from>-to-<to>.sql" (e.g. "0001-to-0002.sql").`,
				{ module: 'vite' },
			);
		}
		const fromVersion = Number(match[1]);
		const toVersion = Number(match[2]);
		if (toVersion !== fromVersion + 1) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Migration "${file}" must increment schema version sequentially by 1.`,
				{ module: 'vite' },
			);
		}
		parsed.push({
			file,
			fromVersion,
			toVersion,
			sql: readFileSync(resolve(migrationsDirAbs, file), 'utf8'),
		});
	}
	parsed.sort((a, b) => a.fromVersion - b.fromVersion);
	return parsed;
}

export function resolveBuildConfig(rawConfig, options = {}) {
	const frameworkVersion =
		options.frameworkVersion ??
		rawConfig?.frameworkVersion ??
		readFrameworkVersion();
	const projectRoot = options.projectRoot ?? process.cwd();

	const consumerVersion =
		rawConfig?.app?.version ?? readConsumerAppVersion(projectRoot);
	const inputConfig =
		rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
			? {
					...rawConfig,
					app:
						rawConfig.app &&
						typeof rawConfig.app === 'object' &&
						!Array.isArray(rawConfig.app) &&
						consumerVersion &&
						rawConfig.app.version === undefined
							? { ...rawConfig.app, version: consumerVersion }
							: rawConfig.app,
					frameworkVersion,
				}
			: rawConfig;

	const { info, config } = validateConfig(inputConfig);

	if (config.profile !== 'stateless' && config.profile !== 'stateful') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Profile "${config.profile}" is not yet implemented in this MVP stage (post-MVP candidate per IM05).`,
			{ module: 'vite' },
		);
	}

	const unsupportedModules = config.modules.filter((m) => {
		const spec = OFFICIAL_MODULE_SPECS[m];
		if (!spec || !spec.implemented) return true;
		if (m === 'sqlite' && config.profile !== 'stateful') return true;
		return false;
	});
	if (unsupportedModules.length > 0) {
		throw new HtmlXLError(
			ERROR_CODES.MODULE_NOT_FOUND,
			`Unsupported or unimplemented module(s) requested: ${unsupportedModules.join(', ')}.`,
			{ module: 'vite' },
		);
	}

	let schemaSql = '';
	let migrations = [];
	let schemaVersion = 1;
	let licenseNotice = options.licenseNotice ?? null;
	let buildId = null;

	if (config.profile === 'stateful') {
		const schemaRel =
			config.database?.schema ?? './src/database/schema.sql';
		const schemaAbs = resolvePathInsideRoot(
			projectRoot,
			schemaRel,
			'database.schema',
		);
		if (!existsSync(schemaAbs)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Stateful profile requires SQL schema file at "${schemaRel}" (resolved: "${schemaAbs}").`,
				{ module: 'vite' },
			);
		}
		schemaSql = readFileSync(schemaAbs, 'utf8');

		const migrationsRel =
			config.database?.migrations ?? './src/database/migrations';
		migrations = loadMigrations(
			resolvePathInsideRoot(
				projectRoot,
				migrationsRel,
				'database.migrations',
			),
		);
		if (migrations.length > 0) {
			schemaVersion = migrations[migrations.length - 1].toVersion;
		}
		if (
			Number.isInteger(config.database?.schemaVersion) &&
			config.database.schemaVersion >= 1
		) {
			schemaVersion = config.database.schemaVersion;
		}

		if (!licenseNotice) {
			licenseNotice = readSqlJsLicenseNotice();
		}

		buildId = createHash('sha256')
			.update(
				`${info.appId}|${info.appVersion}|${schemaVersion}|${schemaSql}`,
				'utf8',
			)
			.digest('hex')
			.slice(0, 16);
	}

	const hasHttps = config.modules.includes('https');
	const hasD1 = config.modules.includes('d1');
	const hasProtect = config.modules.includes('protect');
	const outputFilename =
		config.output?.filename ??
		(hasHttps ? 'index.html' : defaultOutputFilename(info.appName));

	let seedSql = null;
	if (hasProtect && config.protect?.seed) {
		const seedAbs = resolvePathInsideRoot(
			projectRoot,
			config.protect.seed,
			'protect.seed',
		);
		if (!existsSync(seedAbs)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Configured protect.seed SQL file not found at "${config.protect.seed}" (resolved: "${seedAbs}").`,
				{ module: 'vite' },
			);
		}
		seedSql = readFileSync(seedAbs, 'utf8');
	}

	const manifest = Object.freeze({
		formatVersion: info.formatVersion,
		appId: info.appId,
		appName: info.appName,
		appVersion: info.appVersion,
		frameworkVersion: info.frameworkVersion,
		profile: info.profile,
		...(buildId ? { buildId } : {}),
		...(config.profile === 'stateful' ? { schemaVersion } : {}),
		...(hasHttps
			? {
					https: {
						referrer:
							config.https?.referrer ??
							'strict-origin-when-cross-origin',
					},
				}
			: {}),
		...(hasD1
			? {
					d1: {
						timeoutMs: config.d1?.timeoutMs ?? 15000,
					},
				}
			: {}),
		...(hasProtect
			? {
					protect: {
						mode: config.protect?.mode ?? 'optional',
						autoLockMinutes: config.protect?.autoLockMinutes ?? 0,
						seeded: Boolean(seedSql),
					},
				}
			: {}),
		modules: [...config.modules],
		network: {
			enabled: config.network.enabled,
			allowedOrigins: [...config.network.allowedOrigins],
		},
	});

	return {
		info,
		config,
		manifest,
		outputFilename,
		schemaSql,
		seedSql,
		schemaVersion,
		migrations,
		licenseNotice,
		coreEntryPath: resolve(REPO_ROOT, 'runtime/core/index.js'),
		httpsEntryPath: resolve(REPO_ROOT, 'runtime/https/index.js'),
		d1EntryPath: resolve(REPO_ROOT, 'runtime/d1/index.js'),
		protectEntryPath: resolve(REPO_ROOT, 'runtime/protect/index.js'),
		sqliteEntryPath: resolve(REPO_ROOT, 'runtime/sqlite/index.js'),
		sqliteWorkerPath: resolve(
			REPO_ROOT,
			'runtime/sqlite/database.worker.js',
		),
		selfSaveEntryPath: resolve(REPO_ROOT, 'runtime/selfsave/index.js'),
	};
}
