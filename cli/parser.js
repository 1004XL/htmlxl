import {
	ERROR_CODES,
	normalizeModuleId,
	OFFICIAL_MODULE_SPECS,
	validateModuleSelection,
} from '../runtime/core/index.js';

const AVAILABLE_TEMPLATES = new Set(['base']);

function listImplementedModules() {
	return Object.values(OFFICIAL_MODULE_SPECS)
		.filter((spec) => spec.implemented)
		.map((spec) => spec.id);
}

export class CliUsageError extends Error {
	constructor(message, { exitCode = 1, code = null } = {}) {
		super(message);
		this.name = 'CliUsageError';
		this.exitCode = exitCode;
		this.code = code;
	}
}

export function normalizeModuleToken(raw) {
	return normalizeModuleId(raw, { lowercaseUnknown: true });
}

export function validateCreateSelections({
	name,
	modules = [],
	template = 'base',
	frameworkVersion = '0.0.0',
}) {
	if (!AVAILABLE_TEMPLATES.has(template)) {
		throw new CliUsageError(
			`Unknown template "${template}". Available templates: ${[...AVAILABLE_TEMPLATES].join(', ')}.`,
		);
	}

	const normalized = [];
	const seen = new Set();
	for (const raw of modules) {
		const id = normalizeModuleToken(raw);
		if (!id) continue;
		if (!seen.has(id)) {
			seen.add(id);
			normalized.push(id);
		}
	}

	const target = name || '<name>';

	// Check legacy 'encryption' alias explicitly before generic unknown check
	if (seen.has('encryption')) {
		throw new CliUsageError(
			`The 'encryption' module name was superseded by 'protect' (CP-014, planned for W17; requires 'sqlite' or 'd1'). Implemented modules: ${listImplementedModules().join(', ')}.`,
		);
	}

	// R04 / A08 / MC01 / MC02: Validate module conflicts and dependencies before implementation gate
	try {
		validateModuleSelection(normalized, { lowercaseUnknown: true });
	} catch (err) {
		if (err.code === ERROR_CODES.MODULE_CONFLICT) {
			throw new CliUsageError(
				`MODULE_CONFLICT: ${err.message} Static-hosted 'https' apps cannot overwrite local HTML files and must not be combined with 'sqlite'.`,
				{ code: ERROR_CODES.MODULE_CONFLICT },
			);
		}
		if (err.code === ERROR_CODES.MODULE_DEPENDENCY_MISSING) {
			if (err.module === 'document') {
				throw new CliUsageError(
					`The 'document' module requires 'sqlite'. SQLite must be explicitly included. Please use: npx htmlxl create ${target} --with sqlite document`,
					{ code: ERROR_CODES.MODULE_DEPENDENCY_MISSING },
				);
			}
			if (err.module === 'protect') {
				throw new CliUsageError(
					`MODULE_DEPENDENCY_MISSING: The 'protect' module requires 'sqlite' or 'd1'. Please use: npx htmlxl create ${target} --with sqlite protect (or --with https protect d1).`,
					{ code: ERROR_CODES.MODULE_DEPENDENCY_MISSING },
				);
			}
			throw new CliUsageError(
				`MODULE_DEPENDENCY_MISSING: ${err.message}`,
				{ code: ERROR_CODES.MODULE_DEPENDENCY_MISSING },
			);
		}
		throw new CliUsageError(err.message);
	}

	const implemented = listImplementedModules();
	for (const mod of normalized) {
		const spec = OFFICIAL_MODULE_SPECS[mod];
		if (!spec) {
			throw new CliUsageError(
				`Unknown HtmlXL module "${mod}". Implemented modules: ${implemented.join(', ')}.`,
			);
		}
		if (!spec.implemented) {
			throw new CliUsageError(
				`The '${mod}' module is planned (${spec.plannedStage}) and is not yet implemented in HtmlXL ${frameworkVersion}. Implemented modules: ${implemented.join(', ')}.`,
			);
		}
	}

	const profile = seen.has('sqlite') ? 'stateful' : 'stateless';
	return {
		profile,
		modules: normalized,
		template,
	};
}

export function parseCliArgs(argv) {
	const args = Array.isArray(argv) ? [...argv] : [];
	if (args.length === 0) {
		return { command: 'help' };
	}

	const first = args[0];
	if (first === '--help' || first === '-h' || first === 'help') {
		return { command: 'help' };
	}
	if (first === '--version' || first === '-v' || first === 'version') {
		return { command: 'version' };
	}

	if (first === 'create') {
		let idx = 1;
		let name = null;
		const modules = [];
		let template = 'base';
		let templateSeen = false;

		// Name must precede any option flag (A08 / BL08)
		if (idx < args.length && !args[idx].startsWith('-')) {
			name = args[idx];
			idx += 1;
		}

		while (idx < args.length) {
			const token = args[idx];

			if (token === '--help' || token === '-h') {
				return { command: 'help', topic: 'create' };
			}

			if (token === '--with') {
				idx += 1;
				let collected = 0;
				while (idx < args.length && !args[idx].startsWith('-')) {
					modules.push(args[idx]);
					collected += 1;
					idx += 1;
				}
				if (collected === 0) {
					throw new CliUsageError(
						'Option "--with" requires at least one module name (e.g. --with sqlite).',
					);
				}
				continue;
			}

			if (token === '--template') {
				if (templateSeen) {
					throw new CliUsageError(
						'Option "--template" may only be specified once.',
					);
				}
				idx += 1;
				if (idx >= args.length || args[idx].startsWith('-')) {
					throw new CliUsageError(
						'Option "--template" requires a template name (e.g. --template base).',
					);
				}
				template = args[idx];
				templateSeen = true;
				idx += 1;
				continue;
			}

			if (token.startsWith('-')) {
				throw new CliUsageError(
					`Unknown option "${token}" for "htmlxl create". Run "htmlxl --help" for usage.`,
				);
			}

			throw new CliUsageError(
				`Unexpected positional argument "${token}". The project name must precede all options (e.g. npx htmlxl create my-app --with sqlite).`,
			);
		}

		return {
			command: 'create',
			name,
			modules,
			template,
		};
	}

	if (first === 'validate') {
		let target = null;
		for (let i = 1; i < args.length; i += 1) {
			const token = args[i];
			if (token === '--help' || token === '-h') {
				return { command: 'help', topic: 'validate' };
			}
			if (token.startsWith('-')) {
				throw new CliUsageError(
					`Unknown option "${token}" for "htmlxl validate".`,
				);
			}
			if (target !== null) {
				throw new CliUsageError(
					`Unexpected extra argument "${token}" for "htmlxl validate". Pass at most one target path.`,
				);
			}
			target = token;
		}
		return {
			command: 'validate',
			target,
		};
	}

	throw new CliUsageError(
		`Unknown command "${first}". Available commands: create, validate, --help, --version.`,
	);
}

export function formatHelpText(version = '0.0.0') {
	return [
		`HtmlXL CLI v${version}`,
		'',
		'Usage:',
		'  npx htmlxl create [name] [--with <module> ...] [--template <name>]',
		'  npx htmlxl validate [dist-dir-or-html-file]',
		'  npx htmlxl --help',
		'  npx htmlxl --version',
		'',
		'Options for create:',
		'  --with <module ...>   Include official HtmlXL modules (sqlite, https, d1, protect)',
		'  --template <name>     Starter boilerplate (default: base)',
		'',
		'Examples:',
		'  npx htmlxl create my-calc',
		'  npx htmlxl create my-notes --with sqlite',
		'  npx htmlxl create my-vault --with sqlite protect',
		'  npx htmlxl create my-site --with https',
		'  npx htmlxl create my-cloud --with https protect d1',
		'  npx htmlxl validate dist',
		'',
	].join('\n');
}
