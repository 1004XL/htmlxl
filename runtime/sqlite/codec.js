import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

export const SQLITE_HEADER_STRING = 'SQLite format 3\0';
export const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
export const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function bytesToBase64(bytes) {
	if (!(bytes instanceof Uint8Array)) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Expected Uint8Array for Base64 encoding.',
			{ module: 'sqlite' },
		);
	}
	let binary = '';
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

export function base64ToBytes(base64) {
	if (typeof base64 !== 'string') {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Expected Base64 string for SQLite decoding.',
			{ module: 'sqlite' },
		);
	}
	const clean = base64.replace(/\s+/g, '');
	if (clean.length === 0) {
		return new Uint8Array(0);
	}
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Embedded SQLite Base64 payload is malformed.',
			{ module: 'sqlite' },
		);
	}
	let binary;
	try {
		binary = atob(clean);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Failed to decode Base64 SQLite payload.',
			{ module: 'sqlite', cause: err },
		);
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function assertSqliteHeader(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 100) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'SQLite binary payload is missing or truncated.',
			{ module: 'sqlite' },
		);
	}
	const header = new TextDecoder().decode(bytes.subarray(0, 16));
	if (header !== SQLITE_HEADER_STRING) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Binary payload does not begin with a valid SQLite format 3 header.',
			{ module: 'sqlite' },
		);
	}
}

export function normalizeSqlValue(value) {
	if (typeof value === 'bigint') {
		if (value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT) {
			return Number(value);
		}
		return value;
	}
	return value;
}

export function normalizeSqlRow(row) {
	const out = {};
	for (const [key, val] of Object.entries(row)) {
		Object.defineProperty(out, key, {
			value: normalizeSqlValue(val),
			writable: true,
			enumerable: true,
			configurable: true,
		});
	}
	return out;
}

export function validateSqlParams(params) {
	if (params === undefined || params === null) {
		return undefined;
	}
	if (Array.isArray(params)) {
		for (let i = 0; i < params.length; i += 1) {
			assertSupportedBindValue(params[i], `params[${i}]`);
		}
		return params;
	}
	if (
		typeof params === 'object' &&
		Object.getPrototypeOf(params) === Object.prototype
	) {
		for (const [key, val] of Object.entries(params)) {
			assertSupportedBindValue(val, `params.${key}`);
		}
		return params;
	}
	throw new HtmlXLError(
		ERROR_CODES.DB_QUERY_FAILED,
		'SQL parameters must be an array, plain object, null, or undefined.',
		{ module: 'sqlite' },
	);
}

function assertSupportedBindValue(val, label) {
	if (
		val === null ||
		typeof val === 'string' ||
		typeof val === 'bigint' ||
		val instanceof Uint8Array ||
		(typeof val === 'number' && Number.isFinite(val))
	) {
		return;
	}
	throw new HtmlXLError(
		ERROR_CODES.DB_QUERY_FAILED,
		`Unsupported SQL bind parameter type at "${label}": ${typeof val}.`,
		{ module: 'sqlite' },
	);
}
