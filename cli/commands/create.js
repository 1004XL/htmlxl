import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { CliUsageError, validateCreateSelections } from '../parser.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(THIS_DIR, '../..');
const TEMPLATES_ROOT = resolve(PACKAGE_ROOT, 'templates');

function readPackageMetadata() {
	const pkg = JSON.parse(
		readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8'),
	);
	return {
		htmlxlVersion: pkg.version || '0.0.0',
		viteVersion: pkg.devDependencies?.vite || '8.4.2',
		eslintVersion: pkg.devDependencies?.eslint || '10.17.0',
		eslintJsVersion: pkg.devDependencies?.['@eslint/js'] || '10.0.1',
		globalsVersion: pkg.devDependencies?.globals || '17.15.0',
	};
}

export function slugifyAppId(rawName) {
	const slug = String(rawName || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return slug || 'htmlxl-app';
}

export function toDisplayAppName(rawName) {
	const parts = String(rawName || '')
		.trim()
		.split(/[^a-zA-Z0-9]+/)
		.filter(Boolean);
	if (parts.length === 0) return 'HtmlXL App';
	return parts
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ');
}

export function toOutputFilename(rawName) {
	const parts = String(rawName || '')
		.trim()
		.split(/[^a-zA-Z0-9]+/)
		.filter(Boolean);
	if (parts.length === 0) return 'Application.html';
	const pascal = parts
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join('');
	return `${pascal}.html`;
}

function validateProjectName(name) {
	const trimmed = String(name ?? '').trim();
	if (!trimmed) {
		throw new CliUsageError(
			'Project name is required. Provide a directory name (e.g. npx htmlxl create my-app).',
		);
	}
	if (
		trimmed === '.' ||
		trimmed === '..' ||
		trimmed.includes('/') ||
		trimmed.includes('\\') ||
		trimmed.includes('..') ||
		/[<>:"|?*]/.test(trimmed)
	) {
		throw new CliUsageError(
			`Invalid project name "${trimmed}". Use a simple directory name without path separators or reserved characters.`,
		);
	}
	return trimmed;
}

function renderTemplateText(text, tokens) {
	let output = text;
	for (const [key, value] of Object.entries(tokens)) {
		output = output.replaceAll(`{{${key}}}`, String(value));
	}
	return output;
}

function copyTemplateDirectory(srcDir, destDir, tokens, writtenFiles) {
	const entries = readdirSync(srcDir, { withFileTypes: true });
	for (const entry of entries) {
		const srcPath = join(srcDir, entry.name);
		// Allow storing dotfiles as `_gitignore` inside templates so npm pack never strips `.gitignore`
		const outName = entry.name === '_gitignore' ? '.gitignore' : entry.name;
		const destPath = join(destDir, outName);

		if (entry.isDirectory()) {
			mkdirSync(destPath, { recursive: true });
			copyTemplateDirectory(srcPath, destPath, tokens, writtenFiles);
		} else {
			mkdirSync(dirname(destPath), { recursive: true });
			const raw = readFileSync(srcPath, 'utf8');
			writeFileSync(destPath, renderTemplateText(raw, tokens), 'utf8');
			writtenFiles.push(destPath);
		}
	}
}

function buildComposedConfigSource({
	appId,
	appName,
	profile,
	modules,
	outputFilename,
}) {
	const hasSqlite = modules.includes('sqlite');
	const hasHttps = modules.includes('https');
	const hasD1 = modules.includes('d1');
	const hasProtect = modules.includes('protect');

	const lines = [
		'export default {',
		'\tapp: {',
		`\t\tid: ${JSON.stringify(appId)},`,
		`\t\tname: ${JSON.stringify(appName)},`,
		"\t\tversion: '0.1.0',",
		'\t},',
		`\tprofile: ${JSON.stringify(profile)},`,
	];

	if (modules.length > 0) {
		lines.push(
			`\tmodules: [${modules.map((m) => `'${m}'`).join(', ')}],`,
		);
	}

	lines.push(
		'\toutput: {',
		`\t\tfilename: ${JSON.stringify(outputFilename)},`,
		'\t},',
	);

	if (hasSqlite) {
		lines.push(
			'\tdatabase: {',
			"\t\tschema: './src/database/schema.sql',",
			"\t\tmigrations: './src/database/migrations',",
			'\t},',
			'\tpersistence: {',
			'\t\tautosave: true,',
			'\t\tcheckpointIntervalMs: 60000,',
			'\t},',
		);
	}

	if (hasHttps) {
		lines.push(
			'\thttps: {',
			"\t\treferrer: 'strict-origin-when-cross-origin',",
			'\t\tmeta: {',
			`\t\t\tdescription: ${JSON.stringify(appName)},`,
			'\t\t},',
			'\t},',
		);
	}

	if (hasD1) {
		lines.push('\td1: {', '\t\ttimeoutMs: 15000,', '\t},');
	}

	if (hasProtect) {
		lines.push(
			'\tprotect: {',
			"\t\tmode: 'optional',",
			'\t\tautoLockMinutes: 0,',
			'\t},',
		);
	}

	lines.push(
		'\tnetwork: {',
		'\t\tenabled: false,',
		...(hasD1
			? [
					"\t\t// Set enabled: true and add your Cloudflare Worker bare https:// origin in allowedOrigins: ['https://your-worker.example.workers.dev']",
				]
			: []),
		'\t},',
		'};',
		'',
	);

	return lines.join('\n');
}

function buildComposedMainSource({ modules }) {
	const hasSqlite = modules.includes('sqlite');
	const hasHttps = modules.includes('https');
	const hasD1 = modules.includes('d1');
	const hasProtect = modules.includes('protect');

	const lines = [
		"import 'virtual:htmlxl/app';",
		"import './styles/main.css';",
	];
	if (hasD1) {
		lines.push("import { createD1Transport } from './d1/transport.js';");
	}
	lines.push('', 'await HtmlXL.start({', '\tmount() {');
	if (hasD1) {
		lines.push(
			'\t\t// Configure your Cloudflare Worker HTTPS API endpoint when ready:',
			"\t\tHtmlXL.d1.configure({ transport: createD1Transport({ endpoint: '' }) });",
		);
	}
	lines.push(
		"\t\tconst root = document.getElementById('app');",
		'\t\tif (!root) return;',
		"\t\troot.textContent = '';",
		'',
		"\t\tconst heading = document.createElement('h1');",
		'\t\theading.textContent = HtmlXL.info.appName;',
		'',
		'\t\tconst summary = [];',
	);
	if (hasSqlite) {
		lines.push(
			'\t\tconst storageStatus = HtmlXL.storage.getStatus();',
			'\t\tsummary.push(`sqlite:${storageStatus.storageMode}`);',
		);
	}
	if (hasHttps) {
		lines.push(
			'\t\tconst httpsInfo = HtmlXL.https.getInfo();',
			"\t\tsummary.push(`https:${httpsInfo.protocol || 'unknown'}`);",
		);
	}
	if (hasD1) {
		lines.push(
			'\t\tconst d1Status = HtmlXL.d1.getStatus();',
			'\t\tsummary.push(`d1:${d1Status.configured ? "configured" : "unconfigured"}`);',
		);
	}
	if (hasProtect) {
		lines.push(
			'\t\tconst protectStatus = HtmlXL.protect.getStatus();',
			'\t\tsummary.push(`protect:${protectStatus.state}`);',
		);
	}
	lines.push(
		"\t\tconst meta = document.createElement('p');",
		"\t\tmeta.textContent = `HtmlXL ready (${summary.join(', ') || HtmlXL.info.profile}).`;",
		'',
		'\t\troot.append(heading, meta);',
		'\t},',
		'});',
		'',
	);
	return lines.join('\n');
}

export async function runCreateCommand(
	parsed,
	{
		cwd = process.cwd(),
		stdin = process.stdin,
		stdout = process.stdout,
		interactive = Boolean(stdin?.isTTY),
	} = {},
) {
	const meta = readPackageMetadata();
	let projectName = parsed.name;

	if (!projectName) {
		if (!interactive) {
			throw new CliUsageError(
				'Missing project name in non-interactive mode. Usage: npx htmlxl create <name> [--with sqlite]',
			);
		}
		const rl = createInterface({ input: stdin, output: stdout });
		try {
			projectName = (await rl.question('Project name: ')).trim();
		} finally {
			rl.close();
		}
	}

	const cleanName = validateProjectName(projectName);
	const selections = validateCreateSelections({
		name: cleanName,
		modules: parsed.modules,
		template: parsed.template,
		frameworkVersion: meta.htmlxlVersion,
	});

	const targetDir = resolve(cwd, cleanName);
	if (existsSync(targetDir)) {
		const stat = statSync(targetDir);
		if (!stat.isDirectory()) {
			throw new CliUsageError(
				`Target path "${targetDir}" already exists and is not a directory.`,
			);
		}
		const existing = readdirSync(targetDir);
		if (existing.length > 0) {
			throw new CliUsageError(
				`Target directory "${targetDir}" already exists and is not empty. Refusing to overwrite existing files.`,
			);
		}
	}

	const baseTemplateDir = resolve(TEMPLATES_ROOT, selections.template);
	if (!existsSync(baseTemplateDir)) {
		throw new CliUsageError(
			`Template directory "${selections.template}" is missing from the HtmlXL installation.`,
		);
	}

	const appId = slugifyAppId(cleanName);
	const appName = toDisplayAppName(cleanName);
	const hasSqlite = selections.modules.includes('sqlite');
	const hasHttps = selections.modules.includes('https');
	const hasD1 = selections.modules.includes('d1');
	const outputFilename = hasHttps
		? 'index.html'
		: toOutputFilename(cleanName);

	const tokens = {
		APP_ID: appId,
		APP_NAME: appName,
		OUTPUT_FILENAME: outputFilename,
		PACKAGE_NAME: appId,
		HTMLXL_VERSION: meta.htmlxlVersion,
		VITE_VERSION: meta.viteVersion,
		ESLINT_VERSION: meta.eslintVersion,
		ESLINT_JS_VERSION: meta.eslintJsVersion,
		GLOBALS_VERSION: meta.globalsVersion,
		PROFILE: selections.profile,
	};

	mkdirSync(targetDir, { recursive: true });
	const writtenFiles = [];
	copyTemplateDirectory(baseTemplateDir, targetDir, tokens, writtenFiles);

	// Always create user directions/ directory (empty, never overwriting existing files)
	mkdirSync(join(targetDir, 'directions'), { recursive: true });

	if (hasSqlite) {
		const sqliteOverlayDir = resolve(TEMPLATES_ROOT, 'overlays', 'sqlite');
		copyTemplateDirectory(
			sqliteOverlayDir,
			targetDir,
			tokens,
			writtenFiles,
		);
		mkdirSync(join(targetDir, 'src', 'database', 'migrations'), {
			recursive: true,
		});
	}

	if (hasHttps) {
		const httpsOverlayDir = resolve(TEMPLATES_ROOT, 'overlays', 'https');
		copyTemplateDirectory(httpsOverlayDir, targetDir, tokens, writtenFiles);
	}

	if (hasD1) {
		const d1OverlayDir = resolve(TEMPLATES_ROOT, 'overlays', 'd1');
		// If sqlite already created src/database/schema.sql, keep sqlite schema and only copy transport.js
		if (hasSqlite) {
			const destTransport = join(targetDir, 'src', 'd1', 'transport.js');
			mkdirSync(dirname(destTransport), { recursive: true });
			const raw = readFileSync(
				join(d1OverlayDir, 'src', 'd1', 'transport.js'),
				'utf8',
			);
			writeFileSync(
				destTransport,
				renderTemplateText(raw, tokens),
				'utf8',
			);
			writtenFiles.push(destTransport);
		} else {
			copyTemplateDirectory(
				d1OverlayDir,
				targetDir,
				tokens,
				writtenFiles,
			);
		}
	}

	// When combining multiple modules or selecting d1/protect, compose unified config & entrypoint cleanly
	if (
		selections.modules.length > 1 ||
		hasD1 ||
		selections.modules.includes('protect')
	) {
		const configPath = join(targetDir, 'htmlxl.config.js');
		writeFileSync(
			configPath,
			buildComposedConfigSource({
				appId,
				appName,
				profile: selections.profile,
				modules: selections.modules,
				outputFilename,
			}),
			'utf8',
		);
		const mainPath = join(targetDir, 'src', 'main.js');
		writeFileSync(
			mainPath,
			buildComposedMainSource({ modules: selections.modules }),
			'utf8',
		);
	}

	const relName = basename(targetDir);
	stdout.write(
		[
			`Created HtmlXL (${selections.profile}) project in ${targetDir}`,
			`  App ID:   ${appId}`,
			`  Modules:  ${selections.modules.length > 0 ? selections.modules.join(', ') : '(none - stateless)'}`,
			`  Output:   dist/${outputFilename}`,
			'',
			'Next steps:',
			`  cd ${relName}`,
			'  npm install',
			'  npm run dev',
			'  npm run build',
			'  npm run validate',
			'',
		].join('\n'),
	);

	return {
		targetDir,
		appId,
		appName,
		outputFilename,
		profile: selections.profile,
		modules: selections.modules,
		template: selections.template,
		writtenFiles,
	};
}
