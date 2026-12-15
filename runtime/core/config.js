import { ERROR_CODES, HtmlXLError } from './errors.js';
import { normalizeModuleId, validateModuleSelection } from './modules.js';

export const VALID_PROFILES = Object.freeze([
	'stateless',
	'stateful',
	'document',
]);

const ALLOWED_CONFIG_KEYS = new Set([
	'formatVersion',
	'frameworkVersion',
	'app',
	'profile',
	'modules',
	'network',
	'output',
	'database',
	'persistence',
	'https',
	'd1',
	'protect',
]);

const ALLOWED_APP_KEYS = new Set(['id', 'name', 'version']);
const ALLOWED_NETWORK_KEYS = new Set(['enabled', 'allowedOrigins']);
const ALLOWED_OUTPUT_KEYS = new Set(['filename']);
const ALLOWED_HTTPS_KEYS = new Set(['referrer', 'meta']);
const ALLOWED_HTTPS_META_KEYS = new Set([
	'description',
	'canonical',
	'robots',
	'themeColor',
	'og',
]);
const ALLOWED_HTTPS_OG_KEYS = new Set([
	'title',
	'description',
	'type',
	'url',
	'image',
	'siteName',
]);
const VALID_REFERRER_POLICIES = new Set([
	'no-referrer',
	'no-referrer-when-downgrade',
	'origin',
	'origin-when-cross-origin',
	'same-origin',
	'strict-origin',
	'strict-origin-when-cross-origin',
	'unsafe-url',
]);
const ALLOWED_D1_KEYS = new Set(['timeoutMs']);
const FORBIDDEN_D1_SECRET_KEYS = new Set([
	'token',
	'apiToken',
	'apiKey',
	'secret',
	'password',
	'accountId',
]);
const ALLOWED_PROTECT_KEYS = new Set(['mode', 'autoLockMinutes', 'seed']);
const FORBIDDEN_PROTECT_SECRET_KEYS = new Set([
	'passphrase',
	'password',
	'secret',
	'key',
	'salt',
]);
const VALID_PROTECT_MODES = new Set(['required', 'optional']);

function isPlainObject(value) {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) === Object.prototype
	);
}

function assertAllowedKeys(obj, allowedSet, pathLabel) {
	for (const key of Object.keys(obj)) {
		if (!allowedSet.has(key)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Unknown configuration field "${pathLabel}${key}".`,
				{ module: 'core' },
			);
		}
	}
}

function assertNonEmptyString(value, fieldName) {
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Configuration field "${fieldName}" must be a non-empty string.`,
			{ module: 'core' },
		);
	}
	return value.trim();
}

function assertHttpsUrl(value, fieldName) {
	const clean = assertNonEmptyString(value, fieldName);
	let parsed;
	try {
		parsed = new URL(clean);
	} catch {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Configuration field "${fieldName}" must be a valid HTTPS URL, got "${clean}".`,
			{ module: 'core' },
		);
	}
	if (parsed.protocol !== 'https:') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Configuration field "${fieldName}" must use the https:// protocol, got "${clean}".`,
			{ module: 'core' },
		);
	}
	return parsed.href;
}

export function deepFreeze(value) {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (!Object.isFrozen(value)) {
		Object.freeze(value);
	}
	for (const key of Object.keys(value)) {
		deepFreeze(value[key]);
	}
	return value;
}

function normalizeNetworkConfig(rawNetwork) {
	if (rawNetwork === undefined) {
		return { enabled: false, allowedOrigins: [] };
	}
	if (!isPlainObject(rawNetwork)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "network" must be a plain object.',
			{ module: 'core' },
		);
	}
	assertAllowedKeys(rawNetwork, ALLOWED_NETWORK_KEYS, 'network.');
	const enabled = rawNetwork.enabled ?? false;
	if (typeof enabled !== 'boolean') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "network.enabled" must be a boolean.',
			{ module: 'core' },
		);
	}

	const rawOrigins = rawNetwork.allowedOrigins ?? [];
	if (!Array.isArray(rawOrigins)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "network.allowedOrigins" must be an array.',
			{ module: 'core' },
		);
	}
	if (!enabled && rawOrigins.length > 0) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "network.allowedOrigins" cannot be set when "network.enabled" is false.',
			{ module: 'core' },
		);
	}

	const normalizedOrigins = [];
	const seenOrigins = new Set();
	for (const entry of rawOrigins) {
		if (typeof entry !== 'string' || entry.includes('*')) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Invalid network origin "${String(entry)}". Explicit HTTPS origins without wildcards are required.`,
				{ module: 'core' },
			);
		}
		let parsed;
		try {
			parsed = new URL(entry);
		} catch {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Invalid URL in "network.allowedOrigins": "${entry}".`,
				{ module: 'core' },
			);
		}
		if (
			parsed.protocol !== 'https:' ||
			parsed.origin !== entry.replace(/\/+$/, '') ||
			parsed.pathname !== '/' ||
			parsed.search !== '' ||
			parsed.hash !== ''
		) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Network origin must be a bare HTTPS origin (e.g. "https://api.example.com"), got "${entry}".`,
				{ module: 'core' },
			);
		}
		if (!seenOrigins.has(parsed.origin)) {
			seenOrigins.add(parsed.origin);
			normalizedOrigins.push(parsed.origin);
		}
	}

	return {
		enabled,
		allowedOrigins: normalizedOrigins,
	};
}

function normalizeHttpsConfig(rawHttps, { hasHttps }) {
	if (rawHttps === undefined) {
		return undefined;
	}
	if (!hasHttps) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "https" is only allowed when the "https" module is enabled.',
			{ module: 'core' },
		);
	}
	if (!isPlainObject(rawHttps)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "https" must be a plain object.',
			{ module: 'core' },
		);
	}
	assertAllowedKeys(rawHttps, ALLOWED_HTTPS_KEYS, 'https.');

	const referrer =
		rawHttps.referrer === undefined
			? 'strict-origin-when-cross-origin'
			: assertNonEmptyString(rawHttps.referrer, 'https.referrer');
	if (!VALID_REFERRER_POLICIES.has(referrer)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Invalid "https.referrer" value "${referrer}".`,
			{ module: 'core' },
		);
	}

	const normalized = { referrer };
	if (rawHttps.meta !== undefined) {
		if (!isPlainObject(rawHttps.meta)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "https.meta" must be a plain object.',
				{ module: 'core' },
			);
		}
		assertAllowedKeys(rawHttps.meta, ALLOWED_HTTPS_META_KEYS, 'https.meta.');
		const meta = {};
		if (rawHttps.meta.description !== undefined) {
			meta.description = assertNonEmptyString(
				rawHttps.meta.description,
				'https.meta.description',
			);
		}
		if (rawHttps.meta.canonical !== undefined) {
			meta.canonical = assertHttpsUrl(
				rawHttps.meta.canonical,
				'https.meta.canonical',
			);
		}
		if (rawHttps.meta.robots !== undefined) {
			meta.robots = assertNonEmptyString(
				rawHttps.meta.robots,
				'https.meta.robots',
			);
		}
		if (rawHttps.meta.themeColor !== undefined) {
			meta.themeColor = assertNonEmptyString(
				rawHttps.meta.themeColor,
				'https.meta.themeColor',
			);
		}
		if (rawHttps.meta.og !== undefined) {
			if (!isPlainObject(rawHttps.meta.og)) {
				throw new HtmlXLError(
					ERROR_CODES.CONFIG_INVALID,
					'Configuration field "https.meta.og" must be a plain object.',
					{ module: 'core' },
				);
			}
			assertAllowedKeys(
				rawHttps.meta.og,
				ALLOWED_HTTPS_OG_KEYS,
				'https.meta.og.',
			);
			const og = {};
			for (const textKey of [
				'title',
				'description',
				'type',
				'siteName',
			]) {
				if (rawHttps.meta.og[textKey] !== undefined) {
					og[textKey] = assertNonEmptyString(
						rawHttps.meta.og[textKey],
						`https.meta.og.${textKey}`,
					);
				}
			}
			for (const urlKey of ['url', 'image']) {
				if (rawHttps.meta.og[urlKey] !== undefined) {
					og[urlKey] = assertHttpsUrl(
						rawHttps.meta.og[urlKey],
						`https.meta.og.${urlKey}`,
					);
				}
			}
			meta.og = og;
		}
		normalized.meta = meta;
	}

	return normalized;
}

function normalizeD1Config(rawD1, { hasD1 }) {
	if (rawD1 === undefined) {
		return undefined;
	}
	if (!hasD1) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "d1" is only allowed when the "d1" module is enabled.',
			{ module: 'core' },
		);
	}
	if (!isPlainObject(rawD1)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "d1" must be a plain object.',
			{ module: 'core' },
		);
	}
	for (const key of Object.keys(rawD1)) {
		if (FORBIDDEN_D1_SECRET_KEYS.has(key)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Configuration field "d1.${key}" is forbidden. Cloudflare API tokens and server secrets must never be placed in htmlxl.config.js.`,
				{ module: 'core' },
			);
		}
	}
	assertAllowedKeys(rawD1, ALLOWED_D1_KEYS, 'd1.');

	const timeoutMs = rawD1.timeoutMs ?? 15000;
	if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "d1.timeoutMs" must be an integer >= 1000.',
			{ module: 'core' },
		);
	}

	return { timeoutMs };
}

function normalizeProtectConfig(rawProtect, { hasProtect, hasSqlite }) {
	if (rawProtect === undefined) {
		return undefined;
	}
	if (!hasProtect) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "protect" is only allowed when the "protect" module is enabled.',
			{ module: 'core' },
		);
	}
	if (!isPlainObject(rawProtect)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "protect" must be a plain object.',
			{ module: 'core' },
		);
	}
	for (const key of Object.keys(rawProtect)) {
		if (FORBIDDEN_PROTECT_SECRET_KEYS.has(key)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Configuration field "protect.${key}" is forbidden. Passphrases and cryptographic secrets must never be stored in htmlxl.config.js.`,
				{ module: 'core' },
			);
		}
	}
	assertAllowedKeys(rawProtect, ALLOWED_PROTECT_KEYS, 'protect.');

	const mode = rawProtect.mode ?? 'optional';
	if (typeof mode !== 'string' || !VALID_PROTECT_MODES.has(mode)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "protect.mode" must be "required" or "optional".',
			{ module: 'core' },
		);
	}

	const autoLockMinutes = rawProtect.autoLockMinutes ?? 0;
	if (
		typeof autoLockMinutes !== 'number' ||
		!Number.isFinite(autoLockMinutes) ||
		autoLockMinutes < 0
	) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "protect.autoLockMinutes" must be a non-negative finite number (default 0).',
			{ module: 'core' },
		);
	}

	const normalized = { mode, autoLockMinutes };
	if (rawProtect.seed !== undefined) {
		if (!hasSqlite) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "protect.seed" is only supported with the "sqlite" module.',
				{ module: 'core' },
			);
		}
		const seed = assertNonEmptyString(rawProtect.seed, 'protect.seed');
		if (seed.includes('\0') || !seed.toLowerCase().endsWith('.sql')) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Configuration field "protect.seed" must point to a .sql file, got "${seed}".`,
				{ module: 'core' },
			);
		}
		normalized.seed = seed;
	}

	return normalized;
}

export function validateConfig(rawConfig) {
	if (!isPlainObject(rawConfig)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'HtmlXL configuration must be a plain object.',
			{ module: 'core' },
		);
	}
	assertAllowedKeys(rawConfig, ALLOWED_CONFIG_KEYS, '');

	if (!isPlainObject(rawConfig.app)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "app" is required and must be a plain object.',
			{ module: 'core' },
		);
	}
	assertAllowedKeys(rawConfig.app, ALLOWED_APP_KEYS, 'app.');
	const appId = assertNonEmptyString(rawConfig.app.id, 'app.id');
	const appName = assertNonEmptyString(rawConfig.app.name, 'app.name');
	const appVersion =
		rawConfig.app.version === undefined
			? '0.0.0'
			: assertNonEmptyString(rawConfig.app.version, 'app.version');

	const profile = rawConfig.profile;
	if (typeof profile !== 'string' || !VALID_PROFILES.includes(profile)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Configuration field "profile" must be explicitly set to one of: ${VALID_PROFILES.join(', ')}.`,
			{ module: 'core' },
		);
	}

	const formatVersion = rawConfig.formatVersion ?? 1;
	if (!Number.isInteger(formatVersion) || formatVersion < 1) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "formatVersion" must be a positive integer.',
			{ module: 'core' },
		);
	}

	const frameworkVersion =
		rawConfig.frameworkVersion === undefined
			? '0.0.0'
			: assertNonEmptyString(
					rawConfig.frameworkVersion,
					'frameworkVersion',
				);

	const rawModules = rawConfig.modules ?? [];
	if (!Array.isArray(rawModules)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Configuration field "modules" must be an array of module IDs.',
			{ module: 'core' },
		);
	}
	const modules = [];
	const seenModules = new Set();
	for (const modId of rawModules) {
		const rawClean = assertNonEmptyString(modId, 'modules[]');
		const id = normalizeModuleId(rawClean);
		if (!seenModules.has(id)) {
			seenModules.add(id);
			modules.push(id);
		}
	}

	// Check explicit https <-> sqlite conflict before generic stateless sqlite rejection (MC02 / HT02)
	if (seenModules.has('https') && seenModules.has('sqlite')) {
		validateModuleSelection(modules, { profile });
	}

	if (profile === 'stateless') {
		if (rawConfig.database !== undefined) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "database" is not allowed on the "stateless" profile.',
				{ module: 'core' },
			);
		}
		if (rawConfig.persistence !== undefined) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "persistence" is not allowed on the "stateless" profile.',
				{ module: 'core' },
			);
		}
		if (seenModules.has('sqlite') || seenModules.has('document')) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'SQLite/Document modules cannot be enabled on the "stateless" profile. Use "stateful" or "document" profile explicitly.',
				{ module: 'core' },
			);
		}
	}

	// Enforce MC01 / MC02 module conflict & dependency rules (including stateful + https and protect requiresAny)
	validateModuleSelection(modules, { profile });

	const network = normalizeNetworkConfig(rawConfig.network);
	const hasHttps = seenModules.has('https');
	const hasD1 = seenModules.has('d1');
	const hasProtect = seenModules.has('protect');
	const hasSqlite =
		profile === 'stateful' ||
		profile === 'document' ||
		seenModules.has('sqlite');

	const httpsConfig = normalizeHttpsConfig(rawConfig.https, { hasHttps });
	const d1Config = normalizeD1Config(rawConfig.d1, { hasD1 });
	const protectConfig = normalizeProtectConfig(rawConfig.protect, {
		hasProtect,
		hasSqlite,
	});

	let output;
	if (rawConfig.output !== undefined) {
		if (!isPlainObject(rawConfig.output)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "output" must be a plain object.',
				{ module: 'core' },
			);
		}
		assertAllowedKeys(rawConfig.output, ALLOWED_OUTPUT_KEYS, 'output.');
		const filename = assertNonEmptyString(
			rawConfig.output.filename,
			'output.filename',
		);
		if (
			filename.includes('/') ||
			filename.includes('\\') ||
			filename.includes('..') ||
			!filename.toLowerCase().endsWith('.html')
		) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Configuration field "output.filename" must be a safe .html basename, got "${filename}".`,
				{ module: 'core' },
			);
		}
		output = { filename };
	}

	const normalizedConfig = {
		formatVersion,
		frameworkVersion,
		app: {
			id: appId,
			name: appName,
			version: appVersion,
		},
		profile,
		modules,
		network,
	};

	if (output !== undefined) {
		normalizedConfig.output = output;
	}
	if (rawConfig.database !== undefined) {
		if (!isPlainObject(rawConfig.database)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "database" must be a plain object.',
				{ module: 'core' },
			);
		}
		normalizedConfig.database = { ...rawConfig.database };
	}
	if (rawConfig.persistence !== undefined) {
		if (!isPlainObject(rawConfig.persistence)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'Configuration field "persistence" must be a plain object.',
				{ module: 'core' },
			);
		}
		normalizedConfig.persistence = { ...rawConfig.persistence };
	}
	if (httpsConfig !== undefined) {
		normalizedConfig.https = httpsConfig;
	}
	if (d1Config !== undefined) {
		normalizedConfig.d1 = d1Config;
	}
	if (protectConfig !== undefined) {
		normalizedConfig.protect = protectConfig;
	}

	const info = {
		appId,
		appName,
		appVersion,
		frameworkVersion,
		formatVersion,
		profile,
	};

	return {
		info: deepFreeze(info),
		config: deepFreeze(normalizedConfig),
	};
}
