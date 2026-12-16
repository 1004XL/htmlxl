import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

export function sanitizeDownloadFilename(filename) {
	const withoutControls = Array.from(String(filename ?? ''))
		.filter((ch) => {
			const code = ch.charCodeAt(0);
			return code >= 0x20 && code !== 0x7f;
		})
		.join('');
	const raw = withoutControls
		.replace(/[/\\<>:"|?*]+/g, '')
		.replace(/\.\.+/g, '.')
		.trim()
		.replace(/^\.+/, '');
	if (!raw) return 'Application.html';
	return /\.html?$/i.test(raw) ? raw : `${raw}.html`;
}

export function triggerHtmlDownload(htmlString, filename, env = globalThis) {
	const safeFilename = sanitizeDownloadFilename(filename);
	const BlobCtor = env.Blob ?? globalThis.Blob;
	const URLObj = env.URL ?? globalThis.URL;
	const doc = env.document;

	if (
		typeof BlobCtor !== 'function' ||
		!URLObj?.createObjectURL ||
		!doc?.createElement
	) {
		throw new HtmlXLError(
			ERROR_CODES.FILE_WRITE_FAILED,
			'HTML download APIs (Blob/URL/DOM) are unavailable in this environment.',
			{ module: 'selfsave' },
		);
	}

	const blob = new BlobCtor([htmlString], {
		type: 'text/html;charset=utf-8',
	});
	const objectUrl = URLObj.createObjectURL(blob);
	const link = doc.createElement('a');
	link.href = objectUrl;
	link.download = safeFilename;
	link.style.display = 'none';
	(doc.body || doc.documentElement).append(link);
	link.click();
	link.remove();

	setTimeout(() => {
		try {
			URLObj.revokeObjectURL(objectUrl);
		} catch {
			// ignore
		}
	}, 10_000);

	return {
		status: 'download-requested',
		method: 'download',
		filename: safeFilename,
		byteLength: blob.size,
	};
}
