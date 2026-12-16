import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

function assertSafeBase64(dbBase64) {
	if (
		typeof dbBase64 !== 'string' ||
		dbBase64.length === 0 ||
		!/^[A-Za-z0-9+/]+=*$/.test(dbBase64)
	) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			'Refusing to compose Self-Save HTML with invalid Base64 SQLite payload.',
			{ module: 'selfsave' },
		);
	}
}

export function composeSelfSavedHtml(
	initialSource,
	{ dbBase64, backup = false, encrypted = false, env = globalThis } = {},
) {
	if (typeof initialSource !== 'string' || !initialSource.includes('<html')) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			'Initial immutable HTML template is missing or invalid.',
			{ module: 'selfsave' },
		);
	}
	assertSafeBase64(dbBase64);

	const DOMParserCtor = env.DOMParser ?? globalThis.DOMParser;
	if (typeof DOMParserCtor === 'function') {
		const parser = new DOMParserCtor();
		const doc = parser.parseFromString(initialSource, 'text/html');
		const manifests = doc.querySelectorAll('script#htmlxl-manifest');
		const dbSlots = doc.querySelectorAll('script#htmlxl-database');

		if (manifests.length !== 1) {
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				`Expected exactly 1 #htmlxl-manifest slot in immutable template, found ${manifests.length}.`,
				{ module: 'selfsave' },
			);
		}
		if (dbSlots.length !== 1) {
			throw new HtmlXLError(
				ERROR_CODES.FILE_WRITE_FAILED,
				`Expected exactly 1 #htmlxl-database slot in immutable template, found ${dbSlots.length}.`,
				{ module: 'selfsave' },
			);
		}

		const dbSlot = dbSlots[0];
		dbSlot.setAttribute('data-format', 'sqlite3');
		dbSlot.setAttribute('data-encoding', 'base64');
		dbSlot.setAttribute('data-state', 'embedded');
		if (backup) {
			dbSlot.setAttribute('data-backup', 'true');
		} else {
			dbSlot.removeAttribute('data-backup');
		}
		if (encrypted) {
			dbSlot.setAttribute('data-encrypted', 'true');
		} else {
			dbSlot.removeAttribute('data-encrypted');
		}
		dbSlot.textContent = dbBase64;

		const doctype = doc.doctype
			? `<!doctype ${doc.doctype.name}>\n`
			: '<!doctype html>\n';
		return `${doctype}${doc.documentElement.outerHTML}\n`;
	}

	// Top-level HTML raw-text script scanner (never steps inside <script> bodies)
	const scripts = scanTopLevelScripts(initialSource);
	const dbMatches = scripts.filter((s) => s.id === 'htmlxl-database');
	if (dbMatches.length !== 1) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			`Expected exactly 1 #htmlxl-database slot in immutable template, found ${dbMatches.length}.`,
			{ module: 'selfsave' },
		);
	}
	const backupAttr = backup ? ' data-backup="true"' : '';
	const encryptedAttr = encrypted ? ' data-encrypted="true"' : '';
	const openTag = '<' + 'script';
	const closeTag = '</' + 'script>';
	const replacement = `${openTag} id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="embedded"${backupAttr}${encryptedAttr}>${dbBase64}${closeTag}`;
	const match = dbMatches[0];
	return (
		initialSource.slice(0, match.start) +
		replacement +
		initialSource.slice(match.end)
	);
}

function scanTopLevelScripts(html) {
	const scripts = [];
	const tokenRegex = /<!--|<script\b([^>]*)>/gi;
	const closeLiteral = '</' + 'script>';
	let pos = 0;
	while (pos < html.length) {
		tokenRegex.lastIndex = pos;
		const match = tokenRegex.exec(html);
		if (!match) break;
		if (match[0] === '<!--') {
			const commentEnd = html.indexOf('-->', match.index + 4);
			if (commentEnd === -1) break;
			pos = commentEnd + 3;
			continue;
		}
		const contentStart = match.index + match[0].length;
		const closeIndex = html
			.toLowerCase()
			.indexOf(closeLiteral, contentStart);
		if (closeIndex === -1) break;
		const attrs = match[1];
		const getAttr = (name) => {
			const m = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(
				attrs,
			);
			return m ? m[1].trim() : '';
		};
		scripts.push({
			start: match.index,
			end: closeIndex + closeLiteral.length,
			id: getAttr('id'),
			state: getAttr('data-state'),
			format: getAttr('data-format'),
			encoding: getAttr('data-encoding'),
			isBackup: getAttr('data-backup') === 'true',
			isEncrypted: getAttr('data-encrypted') === 'true',
			body: html.slice(contentStart, closeIndex),
		});
		pos = closeIndex + closeLiteral.length;
	}
	return scripts;
}

export function extractExternalHtmlDataBlock(htmlText, env = globalThis) {
	if (typeof htmlText !== 'string' || htmlText.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'External HTML file is empty.',
			{ module: 'selfsave' },
		);
	}

	// Non-executing parse ONLY: never inject external HTML into live DOM (RC08/RC09/FS08)
	const DOMParserCtor = env.DOMParser ?? globalThis.DOMParser;
	if (typeof DOMParserCtor === 'function') {
		const doc = new DOMParserCtor().parseFromString(htmlText, 'text/html');
		const manifests = doc.querySelectorAll('script#htmlxl-manifest');
		const dbSlots = doc.querySelectorAll('script#htmlxl-database');
		if (manifests.length !== 1 || dbSlots.length !== 1) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				'External HTML does not contain a valid HtmlXL manifest and database block.',
				{ module: 'selfsave' },
			);
		}
		let manifest;
		try {
			manifest = JSON.parse(manifests[0].textContent || '{}');
		} catch (err) {
			throw new HtmlXLError(
				ERROR_CODES.DATA_CORRUPTED,
				`External HTML contains malformed #htmlxl-manifest JSON: ${err.message}`,
				{ module: 'selfsave', cause: err },
			);
		}
		const dbSlot = dbSlots[0];
		return {
			manifest,
			state: (dbSlot.getAttribute('data-state') || '').trim(),
			format: (dbSlot.getAttribute('data-format') || '').trim(),
			encoding: (dbSlot.getAttribute('data-encoding') || '').trim(),
			isBackup: dbSlot.getAttribute('data-backup') === 'true',
			isEncrypted: dbSlot.getAttribute('data-encrypted') === 'true',
			base64: (dbSlot.textContent || '').trim(),
		};
	}

	const scripts = scanTopLevelScripts(htmlText);
	const manifestMatches = scripts.filter((s) => s.id === 'htmlxl-manifest');
	const dbMatches = scripts.filter((s) => s.id === 'htmlxl-database');
	if (manifestMatches.length !== 1 || dbMatches.length !== 1) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			'External HTML does not contain a valid HtmlXL manifest and database block.',
			{ module: 'selfsave' },
		);
	}
	let manifest;
	try {
		manifest = JSON.parse(manifestMatches[0].body);
	} catch (err) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`External HTML contains malformed #htmlxl-manifest JSON: ${err.message}`,
			{ module: 'selfsave', cause: err },
		);
	}
	const dbBlock = dbMatches[0];
	return {
		manifest,
		state: dbBlock.state,
		format: dbBlock.format,
		encoding: dbBlock.encoding,
		isBackup: dbBlock.isBackup,
		isEncrypted: dbBlock.isEncrypted,
		base64: dbBlock.body.trim(),
	};
}
