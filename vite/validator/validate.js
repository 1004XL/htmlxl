import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateModuleSelection } from '../../runtime/core/index.js';
import {
	base64ToBytes,
	isHxlEncBytes,
} from '../../runtime/protect/crypto.js';
import { sha256Csp } from '../composer/compose.js';

const STATELESS_FORBIDDEN_PATTERNS = [
	{ label: 'sql.js / SQLite version marker', regex: /\bsqlite_version\b/ },
	{ label: 'sql.js WASM marker', regex: /\bsql-wasm\b/ },
	{ label: 'WebAssembly reference', regex: /\bWebAssembly\b/ },
	{ label: 'Embedded DB block', regex: /id=["']htmlxl-database["']/i },
];

function scanTopLevelScripts(html) {
	const scripts = [];
	const tokenRegex = /<!--|<script\b([^>]*)>/gi;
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
			.indexOf('</script>', contentStart);
		if (closeIndex === -1) break;
		const attrs = match[1];
		const body = html.slice(contentStart, closeIndex);
		const getAttr = (name) => {
			const m = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(
				attrs,
			);
			return m ? m[1].trim() : '';
		};
		scripts.push({
			start: match.index,
			end: closeIndex + '</script>'.length,
			attrs,
			id: getAttr('id'),
			type: getAttr('type').toLowerCase(),
			src: getAttr('src'),
			format: getAttr('data-format'),
			encoding: getAttr('data-encoding'),
			state: getAttr('data-state'),
			encrypted: getAttr('data-encrypted') === 'true',
			body,
		});
		pos = closeIndex + '</script>'.length;
	}
	return scripts;
}

export function validateArtifactHtml(html, expected = {}) {
	const errors = [];
	const warnings = [];

	if (typeof html !== 'string' || html.trim().length === 0) {
		errors.push('Standalone HTML artifact is empty.');
		return { ok: false, errors, warnings };
	}

	const topScripts = scanTopLevelScripts(html);
	const htmlWithoutScriptBodies = topScripts.reduceRight(
		(acc, s) =>
			`${acc.slice(0, s.start)}<script${s.attrs}></script>${acc.slice(s.end)}`,
		html,
	);

	if (topScripts.some((s) => Boolean(s.src))) {
		errors.push(
			'Artifact contains forbidden external <script src="..."> tag.',
		);
	}
	if (
		/<link\b[^>]*\brel\s*=\s*["']?stylesheet/i.test(htmlWithoutScriptBodies)
	) {
		errors.push('Artifact contains forbidden external stylesheet <link>.');
	}
	if (
		/<link\b[^>]*\brel\s*=\s*["']?modulepreload/i.test(
			htmlWithoutScriptBodies,
		)
	) {
		errors.push(
			'Artifact contains forbidden <link rel="modulepreload"> tag.',
		);
	}
	if (/sourceMappingURL/i.test(html)) {
		errors.push('Artifact contains source map reference.');
	}
	if (html.includes('/@vite/client') || html.includes('import.meta.hot')) {
		errors.push('Artifact contains Vite dev/HMR code.');
	}

	const manifestScripts = topScripts.filter(
		(s) => s.id === 'htmlxl-manifest' && s.type === 'application/json',
	);
	let parsedManifest = null;
	if (manifestScripts.length !== 1) {
		errors.push(
			`Expected exactly 1 #htmlxl-manifest JSON script block, found ${manifestScripts.length}.`,
		);
	} else {
		try {
			parsedManifest = JSON.parse(manifestScripts[0].body);
			if (!parsedManifest.appId || !parsedManifest.profile) {
				errors.push(
					'Manifest JSON is missing required appId or profile.',
				);
			}
			if (
				expected.profile &&
				parsedManifest.profile !== expected.profile
			) {
				errors.push(
					`Manifest profile "${parsedManifest.profile}" does not match expected "${expected.profile}".`,
				);
			}
			if (expected.appId && parsedManifest.appId !== expected.appId) {
				errors.push(
					`Manifest appId "${parsedManifest.appId}" does not match expected "${expected.appId}".`,
				);
			}
			if (
				parsedManifest.modules !== undefined &&
				!Array.isArray(parsedManifest.modules)
			) {
				errors.push('Manifest "modules" field must be an array.');
			} else if (Array.isArray(parsedManifest.modules)) {
				try {
					validateModuleSelection(parsedManifest.modules, {
						profile: parsedManifest.profile,
					});
				} catch (modErr) {
					errors.push(
						`Manifest module policy violation (${modErr.code ?? 'INVALID'}): ${modErr.message}`,
					);
				}
			}
		} catch (err) {
			errors.push(`Invalid #htmlxl-manifest JSON: ${err.message}`);
		}
	}

	const profile = expected.profile ?? parsedManifest?.profile;
	const hasHttps =
		expected.hasHttps ??
		(Array.isArray(parsedManifest?.modules) &&
			parsedManifest.modules.includes('https'));
	const hasD1 =
		expected.hasD1 ??
		(Array.isArray(parsedManifest?.modules) &&
			parsedManifest.modules.includes('d1'));
	const hasProtect =
		expected.hasProtect ??
		(Array.isArray(parsedManifest?.modules) &&
			parsedManifest.modules.includes('protect'));

	const cspTagRegex =
		/<meta\b[^>]*\bhttp-equiv=["']Content-Security-Policy["'][^>]*\bcontent="([^"]+)"[^>]*>/i;
	const cspMatch = cspTagRegex.exec(htmlWithoutScriptBodies);
	if (!cspMatch) {
		errors.push('Missing <meta http-equiv="Content-Security-Policy"> tag.');
	} else {
		const cspPolicy = cspMatch[1];
		const cspPos = cspMatch.index;
		const firstStylePos = htmlWithoutScriptBodies.search(/<style\b/i);
		const firstScriptPos = htmlWithoutScriptBodies.search(/<script\b/i);

		if (firstStylePos !== -1 && cspPos > firstStylePos) {
			errors.push('CSP <meta> tag must appear before <style>.');
		}
		if (firstScriptPos !== -1 && cspPos > firstScriptPos) {
			errors.push('CSP <meta> tag must appear before <script>.');
		}

		const networkEnabled =
			expected.networkEnabled ??
			parsedManifest?.network?.enabled ??
			false;
		if (!networkEnabled && !/connect-src\s+'none'/.test(cspPolicy)) {
			errors.push(
				"Offline-by-default artifact must set connect-src 'none' in CSP.",
			);
		}
		if (/(^|[\s;])'unsafe-eval'/.test(cspPolicy)) {
			errors.push("CSP must not use 'unsafe-eval'.");
		}
		if (hasHttps && /\bhttp:\/\//i.test(cspPolicy)) {
			errors.push(
				'HTTPS artifact CSP must not allow insecure http:// origins (HT03).',
			);
		}
		if (hasHttps && !/\bupgrade-insecure-requests\b/i.test(cspPolicy)) {
			errors.push(
				'HTTPS artifact CSP must include upgrade-insecure-requests (HT03).',
			);
		}
		if (profile === 'stateful' || profile === 'document') {
			if (!cspPolicy.includes('worker-src blob:')) {
				errors.push(
					'Stateful artifact CSP must allow worker-src blob: for inline Dedicated Worker.',
				);
			}
			if (!cspPolicy.includes("'wasm-unsafe-eval'")) {
				errors.push(
					"Stateful artifact CSP must allow 'wasm-unsafe-eval' for sql.js WASM.",
				);
			}
		}

		const executableScripts = topScripts.filter(
			(s) =>
				s.type === '' ||
				s.type === 'module' ||
				s.type === 'text/javascript' ||
				s.type === 'application/javascript',
		);
		for (let i = 0; i < executableScripts.length; i += 1) {
			const expectedHash = sha256Csp(executableScripts[i].body);
			if (!cspPolicy.includes(expectedHash)) {
				errors.push(
					`Executable inline script #${i + 1} hash ${expectedHash} is missing from CSP.`,
				);
			}
		}
		if (executableScripts.length === 0) {
			errors.push('Artifact contains no executable inline script.');
		}
		if (
			(profile === 'stateful' || profile === 'document') &&
			executableScripts.length < 2
		) {
			errors.push(
				'Stateful artifact must contain both app module script and initial source capture script.',
			);
		}

		const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
		let styleMatch;
		let styleIndex = 0;
		while (
			(styleMatch = styleRegex.exec(htmlWithoutScriptBodies)) !== null
		) {
			styleIndex += 1;
			const expectedStyleHash = sha256Csp(styleMatch[1]);
			if (!cspPolicy.includes(expectedStyleHash)) {
				errors.push(
					`Inline style #${styleIndex} hash ${expectedStyleHash} is missing from CSP.`,
				);
			}
			if (
				hasHttps &&
				(/(?:url\(\s*["']?\s*(?:http:\/\/|\/\/))/i.test(styleMatch[1]) ||
					/@import\s+(?:url\(\s*)?["']?\s*(?:https?:\/\/|\/\/)/i.test(
						styleMatch[1],
					))
			) {
				errors.push(
					'HTTPS artifact inline CSS contains forbidden insecure http:// or external protocol-relative reference (Mixed Content).',
				);
			}
		}
	}

	if (hasHttps) {
		const referrerMatch =
			/<meta\b[^>]*\bname=["']referrer["'][^>]*\bcontent=["']([^"']+)["'][^>]*>/i.exec(
				htmlWithoutScriptBodies,
			);
		if (!referrerMatch) {
			errors.push(
				'HTTPS artifact must include a <meta name="referrer" content="..."> tag (HT03).',
			);
		} else if (
			parsedManifest?.https?.referrer &&
			referrerMatch[1].trim() !== parsedManifest.https.referrer
		) {
			errors.push(
				`HTTPS artifact referrer "${referrerMatch[1].trim()}" does not match manifest "${parsedManifest.https.referrer}".`,
			);
		}
		if (
			/<link\b[^>]*\brel\s*=\s*["']?manifest/i.test(
				htmlWithoutScriptBodies,
			)
		) {
			errors.push(
				'HTTPS single-file artifact must not reference an external <link rel="manifest"> (HT01).',
			);
		}
		if (
			/<(?:script|link|img|audio|video|source|iframe|embed|object|form|meta)\b[^>]*\b(?:src|href|data|action|content|srcset)\s*=\s*(?:["']\s*)?(?:http:\/\/|\/\/)/i.test(
				htmlWithoutScriptBodies,
			)
		) {
			errors.push(
				'HTTPS artifact contains forbidden insecure http:// or protocol-relative Mixed Content reference (HT03).',
			);
		}
	}

	if (profile === 'stateless') {
		for (const check of STATELESS_FORBIDDEN_PATTERNS) {
			if (check.regex.test(html)) {
				errors.push(
					`Stateless artifact must not include ${check.label}.`,
				);
			}
		}
	} else if (profile === 'stateful' || profile === 'document') {
		const dbScripts = topScripts.filter(
			(s) =>
				s.id === 'htmlxl-database' &&
				s.format === 'sqlite3' &&
				s.encoding === 'base64',
		);
		if (dbScripts.length !== 1) {
			errors.push(
				`Stateful artifact must contain exactly 1 #htmlxl-database block, found ${dbScripts.length}.`,
			);
		} else if (dbScripts[0].encrypted) {
			const b64 = dbScripts[0].body.trim();
			if (!b64) {
				errors.push(
					'Encrypted #htmlxl-database block is empty (PR05).',
				);
			} else {
				try {
					const decoded = base64ToBytes(b64);
					const headerStr = Buffer.from(
						decoded.subarray(0, 16),
					).toString('utf8');
					if (headerStr.startsWith('SQLite format 3')) {
						errors.push(
							'Encrypted #htmlxl-database block contains plaintext SQLite header instead of HXLENC envelope (PR05).',
						);
					} else if (!isHxlEncBytes(decoded)) {
						errors.push(
							'Encrypted #htmlxl-database block does not start with a valid HXLENC v1 header (PR05).',
						);
					}
				} catch (decErr) {
					errors.push(
						`Encrypted #htmlxl-database Base64 decode failed: ${decErr.message}`,
					);
				}
			}
		} else if (hasProtect && parsedManifest?.protect?.seeded) {
			errors.push(
				'Seeded protect artifact must mark #htmlxl-database with data-encrypted="true" (PR05).',
			);
		}
		const licenseScripts = topScripts.filter(
			(s) => s.id === 'htmlxl-licenses' && s.type === 'text/plain',
		);
		if (licenseScripts.length !== 1) {
			errors.push(
				`Stateful artifact must preserve third-party license notices in #htmlxl-licenses (found ${licenseScripts.length}).`,
			);
		}
	}

	if (hasD1) {
		if (/api\.cloudflare\.com\/client\/v4\/accounts/i.test(html)) {
			errors.push(
				'D1 client artifact must not call Cloudflare D1 Management REST API directly; route requests through an app-owned Cloudflare Worker API (DB11/D103).',
			);
		}
	}

	if (
		typeof expected.forbiddenPassphrase === 'string' &&
		expected.forbiddenPassphrase.length >= 4 &&
		html.includes(expected.forbiddenPassphrase)
	) {
		errors.push(
			'Build artifact leaked the build-time protect passphrase in plaintext (PR05).',
		);
	}
	if (typeof expected.forbiddenSeedText === 'string') {
		const candidates = new Set();
		for (const rawLine of expected.forbiddenSeedText.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (line.length >= 8 && !line.startsWith('--')) {
				candidates.add(line);
			}
			const literalRegex = /'([^']{8,})'/g;
			let litMatch;
			while ((litMatch = literalRegex.exec(rawLine)) !== null) {
				candidates.add(litMatch[1]);
			}
		}
		for (const token of candidates) {
			if (html.includes(token)) {
				errors.push(
					'Build artifact leaked plaintext seed.sql content (PR05).',
				);
				break;
			}
		}
	}

	if (
		/<(?:img|audio|video|source|iframe|embed|object)\b[^>]*\b(?:src|data|srcset)\s*=\s*(?:["']\s*)?(?:https?:\/\/|\/\/)/i.test(
			htmlWithoutScriptBodies,
		)
	) {
		errors.push(
			'Artifact contains forbidden external HTTP/HTTPS or protocol-relative asset URL.',
		);
	}

	return {
		ok: errors.length === 0,
		errors,
		warnings,
		manifest: parsedManifest,
		bytes: Buffer.byteLength(html, 'utf8'),
	};
}

export function validateDistDirectory(distDir, expected = {}) {
	const errors = [];
	const warnings = [];
	const entries = readdirSync(distDir, { withFileTypes: true });
	const files = entries.filter((e) => e.isFile()).map((e) => e.name);
	const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

	if (dirs.length > 0) {
		errors.push(
			`Dist directory must not contain subdirectories, found: ${dirs.join(', ')}.`,
		);
	}
	if (files.length !== 1) {
		errors.push(
			`Dist directory must contain exactly 1 HTML file, found ${files.length}: ${files.join(', ')}.`,
		);
		return { ok: false, errors, warnings, files };
	}

	const fileName = files[0];
	if (!fileName.toLowerCase().endsWith('.html')) {
		errors.push(`Expected single .html output file, found "${fileName}".`);
		return { ok: false, errors, warnings, files };
	}
	if (expected.outputFilename && fileName !== expected.outputFilename) {
		errors.push(
			`Expected output file "${expected.outputFilename}", found "${fileName}".`,
		);
	}

	const htmlPath = resolve(distDir, fileName);
	const html = readFileSync(htmlPath, 'utf8');
	const htmlReport = validateArtifactHtml(html, expected);

	return {
		ok: errors.length === 0 && htmlReport.ok,
		errors: [...errors, ...htmlReport.errors],
		warnings: [...warnings, ...htmlReport.warnings],
		fileName,
		htmlPath,
		bytes: htmlReport.bytes,
		manifest: htmlReport.manifest,
	};
}
