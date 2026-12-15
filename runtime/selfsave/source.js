import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { base64ToBytes } from '../sqlite/codec.js';

export const CAPTURE_GLOBAL_KEY = '__HTMLXL_INITIAL_SOURCE__';

export function getInitialHtmlSource(env = globalThis) {
	const src = env?.[CAPTURE_GLOBAL_KEY];
	if (typeof src !== 'string' || src.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			'Immutable initial HTML source template is unavailable. Refusing to serialize live DOM.',
			{ module: 'selfsave' },
		);
	}
	return src;
}

export function readManifestBlock(doc = globalThis.document) {
	if (!doc || typeof doc.querySelectorAll !== 'function') {
		return null;
	}
	const nodes = doc.querySelectorAll('script#htmlxl-manifest');
	if (nodes.length !== 1) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Expected exactly 1 #htmlxl-manifest block, found ${nodes.length}.`,
			{ module: 'selfsave' },
		);
	}
	try {
		return JSON.parse(nodes[0].textContent || '{}');
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Malformed #htmlxl-manifest JSON: ${err.message}`,
			{ module: 'selfsave', cause: err },
		);
	}
}

export function readEmbeddedDatabaseBlock(doc = globalThis.document) {
	if (!doc || typeof doc.querySelectorAll !== 'function') {
		return {
			state: 'new',
			format: 'sqlite3',
			encoding: 'base64',
			isBackup: false,
			isEncrypted: false,
			base64: '',
			bytes: null,
		};
	}

	const nodes = doc.querySelectorAll('script#htmlxl-database');
	if (nodes.length !== 1) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Expected exactly 1 #htmlxl-database block, found ${nodes.length}.`,
			{ module: 'selfsave' },
		);
	}

	const el = nodes[0];
	const state = (el.getAttribute('data-state') || '').trim();
	const format = (el.getAttribute('data-format') || '').trim();
	const encoding = (el.getAttribute('data-encoding') || '').trim();
	const isBackup = el.getAttribute('data-backup') === 'true';
	const isEncrypted = el.getAttribute('data-encrypted') === 'true';
	const rawBase64 = (el.textContent || '').trim();

	if (format !== 'sqlite3' || encoding !== 'base64') {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Unsupported #htmlxl-database format/encoding (${format}/${encoding}).`,
			{ module: 'selfsave' },
		);
	}
	if (state !== 'new' && state !== 'embedded') {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Invalid #htmlxl-database data-state "${state}".`,
			{ module: 'selfsave' },
		);
	}
	if (state === 'embedded' && rawBase64.length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'Embedded database block is empty. Refusing to substitute an empty database.',
			{ module: 'selfsave' },
		);
	}

	const bytes = state === 'embedded' ? base64ToBytes(rawBase64) : null;
	return {
		state,
		format,
		encoding,
		isBackup,
		isEncrypted,
		base64: rawBase64,
		bytes,
	};
}
