import { createHash } from 'node:crypto';
import { ERROR_CODES, HtmlXLError } from '../../runtime/core/index.js';

export const CAPTURE_SCRIPT =
	'(function(){var dt=document.doctype?"<!doctype "+document.doctype.name+">\\n":"<!doctype html>\\n";Object.defineProperty(window,"__HTMLXL_INITIAL_SOURCE__",{value:dt+document.documentElement.outerHTML+"\\n",writable:false,enumerable:false,configurable:false});})();';

export function sha256Csp(content) {
	const hash = createHash('sha256').update(content, 'utf8').digest('base64');
	return `'sha256-${hash}'`;
}

export function escapeJsonForScript(obj) {
	return JSON.stringify(obj)
		.replaceAll('<', '\\u003c')
		.replaceAll('>', '\\u003e')
		.replaceAll('&', '\\u0026')
		.replaceAll('\u2028', '\\u2028')
		.replaceAll('\u2029', '\\u2029');
}

export function escapeInlineScriptBody(jsCode) {
	// Break both </script and HTML5 script-data-escaped <!-- sequences safely for JS strings, regexes, and comments
	return jsCode
		.replace(/<\/(script)/gi, '<\\/$1')
		.replace(/<!--/g, '\\x3c!--');
}

export function escapePlainTextScriptBody(text) {
	return String(text)
		.replace(/<\/(script)/gi, '<\\/$1')
		.replace(/<!--/g, '< !--');
}

export function escapeInlineStyleBody(cssCode) {
	return cssCode.replace(/<\/(style)/gi, '<\\/$1');
}

function escapeHtmlText(text) {
	return String(text)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function extractTitleFromHtml(sourceHtml, fallbackTitle) {
	const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sourceHtml);
	if (match && match[1].trim().length > 0) {
		return match[1].trim();
	}
	return escapeHtmlText(fallbackTitle);
}

function extractLangFromHtml(sourceHtml) {
	const match = /<html[^>]*\blang=["']([^"']+)["']/i.exec(sourceHtml);
	return match ? match[1].trim() : 'en';
}

function extractBodyInnerHtml(sourceHtml) {
	const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(sourceHtml);
	if (!bodyMatch) {
		return '<main id="app"></main>';
	}
	return bodyMatch[1]
		.replace(
			/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>[\s\S]*?<\/script>/gi,
			'',
		)
		.replace(
			/<link\b[^>]*\brel=["'](?:modulepreload|stylesheet)["'][^>]*>/gi,
			'',
		)
		.trim();
}

export function buildCspPolicy({
	config,
	scriptHashes,
	styleHashes,
	isStateful = false,
	hasHttps = false,
	usesDataImages = false,
	usesDataFonts = false,
	usesDataMedia = false,
}) {
	const connectSrc =
		config.network.enabled && config.network.allowedOrigins.length > 0
			? config.network.allowedOrigins.join(' ')
			: "'none'";

	const directives = [
		"default-src 'none'",
		`connect-src ${connectSrc}`,
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-src 'none'",
		isStateful ? 'worker-src blob:' : "worker-src 'none'",
	];

	if (hasHttps) {
		directives.push('upgrade-insecure-requests');
	}

	if (usesDataImages) {
		directives.push('img-src data:');
	}
	if (usesDataFonts) {
		directives.push('font-src data:');
	}
	if (usesDataMedia) {
		directives.push('media-src data:');
	}

	directives.push(
		styleHashes.length > 0
			? `style-src ${styleHashes.join(' ')}`
			: "style-src 'none'",
	);

	const scriptParts = [...scriptHashes];
	if (isStateful) {
		scriptParts.push("'wasm-unsafe-eval'");
	}
	directives.push(
		scriptParts.length > 0
			? `script-src ${scriptParts.join(' ')}`
			: "script-src 'none'",
	);

	return directives.join('; ');
}

export function composeStandaloneHtml({
	sourceHtml,
	jsCode,
	cssCode = '',
	manifest,
	config,
	licenseNotice = null,
	seedDbBase64 = '',
	seedDbEncrypted = false,
}) {
	if (typeof jsCode !== 'string' || jsCode.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Cannot compose standalone HTML without bundled JavaScript code.',
			{ module: 'vite' },
		);
	}

	const isStateful = config.profile !== 'stateless';
	const lang = extractLangFromHtml(sourceHtml || '');
	const title = extractTitleFromHtml(sourceHtml || '', manifest.appName);
	const bodyContent = extractBodyInnerHtml(sourceHtml || '');

	if (/<script\b/i.test(bodyContent)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Template <body> must not contain raw inline <script> tags; place application code in ESM modules under src/.',
			{ module: 'vite' },
		);
	}

	const cleanedCss = cssCode.replace(/\/\*\$vite\$:\d+\*\//g, '').trim();
	const safeCss = cleanedCss ? escapeInlineStyleBody(cleanedCss) : '';
	const safeJs = escapeInlineScriptBody(jsCode.trim());
	const safeCapture = isStateful
		? escapeInlineScriptBody(CAPTURE_SCRIPT)
		: null;

	const combined = `${bodyContent}\n${safeCss}\n${safeJs}`;
	const usesDataImages = /data:image\//i.test(combined);
	const usesDataFonts = /data:(?:font\/|application\/font)/i.test(combined);
	const usesDataMedia = /data:(?:audio|video)\//i.test(combined);

	const scriptHashes = [sha256Csp(safeJs)];
	if (safeCapture) {
		scriptHashes.push(sha256Csp(safeCapture));
	}

	const hasHttps =
		Array.isArray(config.modules) && config.modules.includes('https');

	const cspPolicy = buildCspPolicy({
		config,
		scriptHashes,
		styleHashes: safeCss ? [sha256Csp(safeCss)] : [],
		isStateful,
		hasHttps,
		usesDataImages,
		usesDataFonts,
		usesDataMedia,
	});

	const headLines = [
		'  <meta charset="utf-8">',
		'  <meta name="viewport" content="width=device-width, initial-scale=1">',
		`  <meta http-equiv="Content-Security-Policy" content="${escapeHtmlText(cspPolicy)}">`,
	];

	if (hasHttps) {
		const referrer =
			config.https?.referrer ?? 'strict-origin-when-cross-origin';
		headLines.push(
			`  <meta name="referrer" content="${escapeHtmlText(referrer)}">`,
		);
		const meta = config.https?.meta;
		if (meta) {
			if (meta.description) {
				headLines.push(
					`  <meta name="description" content="${escapeHtmlText(meta.description)}">`,
				);
			}
			if (meta.robots) {
				headLines.push(
					`  <meta name="robots" content="${escapeHtmlText(meta.robots)}">`,
				);
			}
			if (meta.themeColor) {
				headLines.push(
					`  <meta name="theme-color" content="${escapeHtmlText(meta.themeColor)}">`,
				);
			}
			if (meta.canonical) {
				headLines.push(
					`  <link rel="canonical" href="${escapeHtmlText(meta.canonical)}">`,
				);
			}
			if (meta.og) {
				const ogPairs = [
					['og:title', meta.og.title],
					['og:description', meta.og.description],
					['og:type', meta.og.type],
					['og:url', meta.og.url],
					['og:image', meta.og.image],
					['og:site_name', meta.og.siteName],
				];
				for (const [prop, val] of ogPairs) {
					if (val) {
						headLines.push(
							`  <meta property="${prop}" content="${escapeHtmlText(val)}">`,
						);
					}
				}
			}
		}
	}

	headLines.push(`  <title>${title}</title>`);
	if (safeCss) {
		headLines.push(`  <style>${safeCss}</style>`);
	}

	const bodyLines = [];
	if (bodyContent) {
		bodyLines.push(bodyContent);
	}
	bodyLines.push(
		`<script id="htmlxl-manifest" type="application/json">${escapeJsonForScript(manifest)}</script>`,
	);
	if (isStateful) {
		const dbState = seedDbBase64 ? 'embedded' : 'new';
		const encAttr = seedDbEncrypted ? ' data-encrypted="true"' : '';
		bodyLines.push(
			`<script id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="${dbState}"${encAttr}>${seedDbBase64}</script>`,
		);
	}
	if (licenseNotice) {
		bodyLines.push(
			`<script id="htmlxl-licenses" type="text/plain">${escapePlainTextScriptBody(licenseNotice)}</script>`,
		);
	}
	bodyLines.push(`<script type="module">${safeJs}</script>`);
	if (safeCapture) {
		bodyLines.push(`<script>${safeCapture}</script>`);
	}

	return [
		'<!doctype html>',
		`<html lang="${escapeHtmlText(lang)}">`,
		'<head>',
		...headLines,
		'</head>',
		'<body>',
		...bodyLines,
		'</body>',
		'</html>',
		'',
	].join('\n');
}
