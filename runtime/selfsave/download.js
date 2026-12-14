import { ERROR_CODES, HtmlXLError } from '../core/errors.js';

export function triggerHtmlDownload(htmlString, filename, env = globalThis) {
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
	link.download = filename;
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
		filename,
		byteLength: blob.size,
	};
}
