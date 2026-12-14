#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCreateCommand } from './commands/create.js';
import { runValidateCommand } from './commands/validate.js';
import { CliUsageError, formatHelpText, parseCliArgs } from './parser.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(THIS_DIR, '..');

function getVersion() {
	const pkg = JSON.parse(
		readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8'),
	);
	return pkg.version || '0.0.0';
}

export async function runCli(
	argv,
	{
		cwd = process.cwd(),
		stdin = process.stdin,
		stdout = process.stdout,
		stderr = process.stderr,
		interactive = Boolean(stdin?.isTTY),
	} = {},
) {
	const version = getVersion();
	try {
		const parsed = parseCliArgs(argv);

		if (parsed.command === 'help') {
			stdout.write(formatHelpText(version));
			return 0;
		}
		if (parsed.command === 'version') {
			stdout.write(`htmlxl ${version}\n`);
			return 0;
		}
		if (parsed.command === 'create') {
			await runCreateCommand(parsed, { cwd, stdin, stdout, interactive });
			return 0;
		}
		if (parsed.command === 'validate') {
			const res = await runValidateCommand(parsed, {
				cwd,
				stdout,
				stderr,
			});
			return res.exitCode;
		}

		stderr.write(`Unsupported command: ${String(parsed.command)}\n`);
		return 1;
	} catch (err) {
		if (err instanceof CliUsageError) {
			stderr.write(`Error: ${err.message}\n`);
			return err.exitCode;
		}
		stderr.write(`Error: ${err?.message || String(err)}\n`);
		return 1;
	}
}

let isDirectEntry = false;
if (process.argv[1]) {
	try {
		isDirectEntry =
			realpathSync(process.argv[1]) ===
			realpathSync(fileURLToPath(import.meta.url));
	} catch {
		isDirectEntry =
			resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	}
}

if (isDirectEntry) {
	const code = await runCli(process.argv.slice(2));
	process.exitCode = code;
}
