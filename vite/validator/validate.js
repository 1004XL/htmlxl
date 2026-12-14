import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256Csp } from '../composer/compose.js';

const STATELESS_FORBIDDEN_PATTERNS = [
	{ label: 'sql.js / SQLite version marker', regex: /\bsqlite_version\b/ },
	{ label: 'sql.js WASM marker', regex: /\bsql-wasm\b/ },
	{ label: 'WebAssembly reference', regex: /\bWebAssembly\b/ },
	{ label: 'Embedded DB block', regex: /id=["']htmlxl-database["']/i },
];

function scanTopLevelScripts(html) {
	const scripts = [];
	const openRegex = /<script\b([^>]*)>/gi;
	let pos = 0;
	while (pos < html.length) {
		openRegex.lastIndex = pos;
		const openMatch = openRegex.exec(html);
		if (!openMatch) break;
		const contentStart = openMatch.index + openMatch[0].length;
		const closeIndex = html
			.toLowerCase()
			.indexOf('</script>', contentStart);
		if (closeIndex === -1) break;
		const attrs = openMatch[1];
		const body = html.slice(contentStart, closeIndex);
		const getAttr = (name) => {
			const m = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(
				attrs,
			);
			return m ? m[1].trim() : '';
		};
		scripts.push({
			start: openMatch.index,
			end: closeIndex + '</script>'.length,
			attrs,
			id: getAttr('id'),
			type: getAttr('type').toLowerCase(),
			src: getAttr('src'),
			format: getAttr('data-format'),
			encoding: getAttr('data-encoding'),
			state: getAttr('data-state'),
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
		} catch (err) {
			errors.push(`Invalid #htmlxl-manifest JSON: ${err.message}`);
		}
	}

	const profile = expected.profile ?? parsedManifest?.profile;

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

	if (
		/<(?:img|audio|video|source|iframe|embed|object)\b[^>]*\b(?:src|data)\s*=\s*["']https?:\/\//i.test(
			htmlWithoutScriptBodies,
		)
	) {
		errors.push(
			'Artifact contains forbidden external HTTP/HTTPS asset URL.',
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
