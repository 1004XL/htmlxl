import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { base64ToBytes, bytesToBase64 } from '../sqlite/codec.js';

function encodeValue(val, path) {
	if (val === null || typeof val === 'string') {
		return val;
	}
	if (typeof val === 'number') {
		if (!Number.isFinite(val)) {
			throw new HtmlXLError(
				ERROR_CODES.DRAFT_WRITE_FAILED,
				`Non-finite number cannot be serialized in Draft at "${path}".`,
				{ module: 'draft' },
			);
		}
		return val;
	}
	if (typeof val === 'bigint') {
		return { __hxlType: 'bigint', value: val.toString(10) };
	}
	if (val instanceof Uint8Array) {
		return { __hxlType: 'blob', base64: bytesToBase64(val) };
	}
	throw new HtmlXLError(
		ERROR_CODES.DRAFT_WRITE_FAILED,
		`Unsupported SQL parameter type "${typeof val}" at "${path}".`,
		{ module: 'draft' },
	);
}

function decodeValue(val) {
	if (val === null || typeof val !== 'object') {
		return val;
	}
	if (val.__hxlType === 'bigint' && typeof val.value === 'string') {
		return BigInt(val.value);
	}
	if (val.__hxlType === 'blob' && typeof val.base64 === 'string') {
		return base64ToBytes(val.base64);
	}
	throw new HtmlXLError(
		ERROR_CODES.DATA_CORRUPTED,
		'Encountered unknown encoded parameter tag in Draft journal.',
		{ module: 'draft' },
	);
}

export function encodeDraftParams(params) {
	if (params === undefined || params === null) {
		return null;
	}
	if (Array.isArray(params)) {
		return {
			kind: 'array',
			values: params.map((v, idx) => encodeValue(v, `params[${idx}]`)),
		};
	}
	if (
		typeof params === 'object' &&
		Object.getPrototypeOf(params) === Object.prototype
	) {
		const entries = {};
		for (const [k, v] of Object.entries(params)) {
			entries[k] = encodeValue(v, `params.${k}`);
		}
		return { kind: 'object', entries };
	}
	throw new HtmlXLError(
		ERROR_CODES.DRAFT_WRITE_FAILED,
		'Draft SQL parameters must be an array, plain object, null, or undefined.',
		{ module: 'draft' },
	);
}

export function decodeDraftParams(encoded) {
	if (encoded === null || encoded === undefined) {
		return undefined;
	}
	if (encoded.kind === 'array' && Array.isArray(encoded.values)) {
		return encoded.values.map(decodeValue);
	}
	if (encoded.kind === 'object' && encoded.entries) {
		const out = {};
		for (const [k, v] of Object.entries(encoded.entries)) {
			Object.defineProperty(out, k, {
				value: decodeValue(v),
				writable: true,
				enumerable: true,
				configurable: true,
			});
		}
		return out;
	}
	throw new HtmlXLError(
		ERROR_CODES.DATA_CORRUPTED,
		'Corrupted encoded parameter envelope in Draft journal.',
		{ module: 'draft' },
	);
}
