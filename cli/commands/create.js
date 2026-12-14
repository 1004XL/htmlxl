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
	const outputFilename = toOutputFilename(cleanName);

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

	if (selections.modules.includes('sqlite')) {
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
