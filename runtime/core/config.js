import { ERROR_CODES, HtmlXLError } from './errors.js';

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
]);

const ALLOWED_APP_KEYS = new Set(['id', 'name', 'version']);
const ALLOWED_NETWORK_KEYS = new Set(['enabled', 'allowedOrigins']);
const ALLOWED_OUTPUT_KEYS = new Set(['filename']);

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
		const id = assertNonEmptyString(modId, 'modules[]');
		if (!seenModules.has(id)) {
			seenModules.add(id);
			modules.push(id);
		}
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
		if (modules.includes('sqlite') || modules.includes('document')) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				'SQLite/Document modules cannot be enabled on the "stateless" profile. Use "stateful" or "document" profile explicitly.',
				{ module: 'core' },
			);
		}
	}

	const network = normalizeNetworkConfig(rawConfig.network);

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
