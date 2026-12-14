const IMPLEMENTED_MODULES = new Set(['sqlite']);
const POST_MVP_MODULES = new Set(['document', 'router', 'd1', 'encryption']);
const AVAILABLE_TEMPLATES = new Set(['base']);

export class CliUsageError extends Error {
	constructor(message, { exitCode = 1 } = {}) {
		super(message);
		this.name = 'CliUsageError';
		this.exitCode = exitCode;
	}
}

export function normalizeModuleToken(raw) {
	const cleaned = String(raw ?? '').trim();
	if (!cleaned) return '';
	return cleaned.toLowerCase();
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

	// R04 / A08: Explicit dependency guidance when 'document' is requested without 'sqlite'
	if (seen.has('document') && !seen.has('sqlite')) {
		const target = name || '<name>';
		throw new CliUsageError(
			`The 'document' module requires 'sqlite'. SQLite must be explicitly included. Please use: npx htmlxl create ${target} --with sqlite document`,
		);
	}

	for (const mod of normalized) {
		if (POST_MVP_MODULES.has(mod)) {
			throw new CliUsageError(
				`The '${mod}' module is planned for a post-MVP release and is not yet implemented in HtmlXL ${frameworkVersion}. Implemented modules: ${[...IMPLEMENTED_MODULES].join(', ')}.`,
			);
		}
		if (!IMPLEMENTED_MODULES.has(mod)) {
			throw new CliUsageError(
				`Unknown HtmlXL module "${mod}". Implemented modules: ${[...IMPLEMENTED_MODULES].join(', ')}.`,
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
		'  --with <module ...>   Include official HtmlXL modules (MVP: sqlite)',
		'  --template <name>     Starter boilerplate (default: base)',
		'',
		'Examples:',
		'  npx htmlxl create my-calc',
		'  npx htmlxl create my-notes --with sqlite',
		'  npx htmlxl validate dist',
		'',
	].join('\n');
}
