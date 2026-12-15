import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdtempSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from '../cli/index.js';

const ROOT = process.cwd();
const NPM_CMD = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function makeBufferStream() {
	let text = '';
	return {
		write(chunk) {
			text += String(chunk);
			return true;
		},
		toString() {
			return text;
		},
	};
}

async function execCli(argv, cwd) {
	const stdout = makeBufferStream();
	const stderr = makeBufferStream();
	const code = await runCli(argv, {
		cwd,
		stdout,
		stderr,
		interactive: false,
	});
	return {
		code,
		stdout: stdout.toString(),
		stderr: stderr.toString(),
	};
}

test('W09 CLI --help, --version, and parser/selection error guards produce zero fake success and zero stray files', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-cli-err-'));
	try {
		const helpRes = await execCli(['--help'], workDir);
		assert.equal(helpRes.code, 0);
		assert.match(helpRes.stdout, /npx htmlxl create/);

		const verRes = await execCli(['--version'], workDir);
		assert.equal(verRes.code, 0);
		assert.match(verRes.stdout, /^htmlxl \d+\.\d+\.\d+/);

		// Missing project name in non-interactive mode
		const noName = await execCli(['create'], workDir);
		assert.notEqual(noName.code, 0);
		assert.match(noName.stderr, /Missing project name/i);

		// R04: document without sqlite -> exact explicit guidance
		const docOnly = await execCli(
			['create', 'doc-app', '--with', 'document'],
			workDir,
		);
		assert.notEqual(docOnly.code, 0);
		assert.match(
			docOnly.stderr,
			/The 'document' module requires 'sqlite'\. SQLite must be explicitly included\. Please use: npx htmlxl create doc-app --with sqlite document/,
		);
		assert.equal(existsSync(join(workDir, 'doc-app')), false);

		// Post-MVP unimplemented modules MUST fail explicitly (no fake success!)
		for (const args of [
			['create', 'p1', '--with', 'sqlite', 'document'],
			['create', 'p2', '--with', 'router'],
			['create', 'p5', '--with', 'encryption'],
			['create', 'p6', '--with', 'unknown-mod'],
		]) {
			const res = await execCli(args, workDir);
			assert.notEqual(
				res.code,
				0,
				`Expected failure for ${args.join(' ')}`,
			);
			assert.equal(existsSync(join(workDir, args[1])), false);
		}

		// Unknown options / template / misplaced positional arg / empty --with
		for (const args of [
			['create', 'a1', '--profile', 'stateful'],
			['create', 'a2', '--template', 'nonexistent'],
			['create', 'a3', '--with'],
			['create', '--with', 'sqlite', 'a4'],
			['unknown-cmd'],
		]) {
			const res = await execCli(args, workDir);
			assert.notEqual(
				res.code,
				0,
				`Expected failure for ${args.join(' ')}`,
			);
		}

		// Refuses to overwrite existing non-empty directory
		const existingDir = join(workDir, 'existing-app');
		mkdirSync(existingDir, { recursive: true });
		writeFileSync(join(existingDir, 'keep.txt'), 'precious', 'utf8');
		const overwriteRes = await execCli(['create', 'existing-app'], workDir);
		assert.notEqual(overwriteRes.code, 0);
		assert.match(overwriteRes.stderr, /not empty/i);
		assert.equal(
			readFileSync(join(existingDir, 'keep.txt'), 'utf8'),
			'precious',
		);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});

test('W09 CLI create generates clean Stateless and --with sqlite Stateful scaffolds', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-cli-create-'));
	try {
		// 1. Stateless default
		const sRes = await execCli(['create', 'my-calc'], workDir);
		assert.equal(sRes.code, 0, sRes.stderr);
		const calcDir = join(workDir, 'my-calc');
		assert.ok(existsSync(join(calcDir, 'AGENTS.md')));
		assert.ok(existsSync(join(calcDir, '.gitignore')));
		assert.ok(existsSync(join(calcDir, 'directions')));
		assert.ok(existsSync(join(calcDir, 'src/main.js')));
		assert.ok(existsSync(join(calcDir, 'src/styles/main.css')));
		assert.equal(existsSync(join(calcDir, 'src/database')), false);

		const calcCfg = (
			await import(pathToFileURL(join(calcDir, 'htmlxl.config.js')).href)
		).default;
		assert.equal(calcCfg.profile, 'stateless');
		assert.equal(calcCfg.database, undefined);
		assert.equal(calcCfg.persistence, undefined);
		assert.equal(calcCfg.network.enabled, false);

		const calcPkg = JSON.parse(
			readFileSync(join(calcDir, 'package.json'), 'utf8'),
		);
		assert.match(calcPkg.devDependencies.htmlxl, /^\d+\.\d+\.\d+$/);
		assert.match(calcPkg.devDependencies.vite, /^\d+\.\d+\.\d+$/);

		// 2. Stateful with deduplicated --with sqlite sqlite
		const dbRes = await execCli(
			['create', 'my-notes', '--with', 'sqlite', 'sqlite'],
			workDir,
		);
		assert.equal(dbRes.code, 0, dbRes.stderr);
		const notesDir = join(workDir, 'my-notes');
		assert.ok(existsSync(join(notesDir, 'src/database/schema.sql')));
		assert.ok(existsSync(join(notesDir, 'src/database/migrations')));
		// A08: schema.sql must have no pre-created product tables
		const schemaSql = readFileSync(
			join(notesDir, 'src/database/schema.sql'),
			'utf8',
		);
		assert.doesNotMatch(schemaSql, /CREATE\s+TABLE/i);

		const notesCfg = (
			await import(pathToFileURL(join(notesDir, 'htmlxl.config.js')).href)
		).default;
		assert.equal(notesCfg.profile, 'stateful');
		assert.deepEqual(notesCfg.modules, ['sqlite']);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});

test('W09 npm pack excludes internal directions/spikes/tests/AGENTS, and unpacked package scaffolds, lints, builds, and validates both profiles', async () => {
	const workDir = mkdtempSync(join(tmpdir(), 'htmlxl-pack-test-'));
	const cacheDir = join(workDir, 'npm-cache');
	const packDir = join(workDir, 'pack-out');
	mkdirSync(cacheDir, { recursive: true });
	mkdirSync(packDir, { recursive: true });

	try {
		// 1. Run real npm pack --json to inspect exact tarball manifest
		const packArgs = [
			'pack',
			'--json',
			'--pack-destination',
			packDir,
			'--cache',
			cacheDir,
		];
		const packStdout =
			process.platform === 'win32'
				? execFileSync(
						'cmd.exe',
						['/d', '/s', '/c', NPM_CMD, ...packArgs],
						{
							cwd: ROOT,
							encoding: 'utf8',
						},
					)
				: execFileSync(NPM_CMD, packArgs, {
						cwd: ROOT,
						encoding: 'utf8',
					});
		const packInfo = JSON.parse(packStdout);
		assert.equal(packInfo.length, 1);
		const entryPaths = packInfo[0].files.map((f) => f.path);

		for (const p of entryPaths) {
			assert.ok(
				!p.startsWith('directions/'),
				`Tarball must exclude directions/: ${p}`,
			);
			assert.ok(
				!p.startsWith('spikes/'),
				`Tarball must exclude spikes/: ${p}`,
			);
			assert.ok(
				!p.startsWith('tests/'),
				`Tarball must exclude tests/: ${p}`,
			);
			assert.notEqual(
				p,
				'AGENTS.md',
				'Tarball must exclude root maintainer AGENTS.md',
			);
			assert.ok(
				!p.includes('.prettier') && !p.includes('.editorconfig'),
				`Tarball must exclude formatter dotfiles: ${p}`,
			);
			assert.ok(
				!/^examples\/[^/]+\/dist\//.test(p),
				`Tarball must exclude built example dist/: ${p}`,
			);
		}
		assert.ok(entryPaths.includes('cli/index.js'));
		assert.ok(entryPaths.includes('vite/index.js'));
		assert.ok(entryPaths.includes('runtime/core/index.js'));
		assert.ok(entryPaths.includes('runtime/https/index.js'));
		assert.ok(entryPaths.includes('runtime/d1/index.js'));
		assert.ok(entryPaths.includes('runtime/protect/index.js'));
		assert.ok(entryPaths.includes('runtime/protect/crypto.js'));
		assert.ok(entryPaths.includes('runtime/system-ui/index.js'));
		assert.ok(entryPaths.includes('runtime/system-ui/protect-gate.js'));
		assert.ok(entryPaths.includes('runtime/system-ui/protect-settings.js'));
		assert.ok(entryPaths.includes('runtime/system-ui/basic.css'));
		assert.ok(entryPaths.includes('templates/base/_gitignore'));
		assert.ok(entryPaths.includes('templates/overlays/https/htmlxl.config.js'));
		assert.ok(entryPaths.includes('templates/overlays/d1/src/d1/transport.js'));
		assert.ok(entryPaths.includes('LICENSE'));
		assert.ok(entryPaths.includes('README.md'));
		assert.ok(entryPaths.includes('README_KR.md'));
		assert.ok(entryPaths.includes('CHANGELOG.md'));
		assert.ok(entryPaths.includes('llms.txt'));
		assert.ok(entryPaths.includes('docs/AGENTS.md'));
		assert.ok(entryPaths.includes('docs/api/https.md'));
		assert.ok(entryPaths.includes('docs/api/d1.md'));
		assert.ok(entryPaths.includes('docs/api/protect.md'));
		assert.ok(entryPaths.includes('docs/recipes/protected-vault.md'));
		assert.ok(
			entryPaths.includes('docs/recipes/static-https-d1-worker.md'),
		);

		// 2. Extract packed tarball into clean workDir/node_modules/htmlxl alongside workspace deps
		const tgzPath = join(packDir, packInfo[0].filename);
		const unpackedRoot = join(workDir, 'unpacked');
		mkdirSync(unpackedRoot, { recursive: true });
		execFileSync('tar', ['-xzf', tgzPath, '-C', unpackedRoot], {
			encoding: 'utf8',
		});
		const pkgDir = join(unpackedRoot, 'package');
		assert.ok(existsSync(join(pkgDir, 'cli/index.js')));

		const sharedNodeModules = join(workDir, 'node_modules');
		mkdirSync(sharedNodeModules, { recursive: true });
		const rootNm = join(ROOT, 'node_modules');
		for (const entry of readdirSync(rootNm, { withFileTypes: true })) {
			if (
				!entry.isDirectory() ||
				entry.name.startsWith('.') ||
				entry.name === 'htmlxl'
			) {
				continue;
			}
			symlinkSync(
				join(rootNm, entry.name),
				join(sharedNodeModules, entry.name),
				process.platform === 'win32' ? 'junction' : 'dir',
			);
		}
		cpSync(pkgDir, join(sharedNodeModules, 'htmlxl'), { recursive: true });

		const installedCli = join(sharedNodeModules, 'htmlxl/cli/index.js');
		for (const scenario of [
			{
				name: 'packed-calc',
				args: ['create', 'packed-calc'],
				expectedHtml: 'PackedCalc.html',
				profile: 'stateless',
			},
			{
				name: 'packed-notes',
				args: ['create', 'packed-notes', '--with', 'sqlite'],
				expectedHtml: 'PackedNotes.html',
				profile: 'stateful',
			},
		]) {
			const createOut = execFileSync(
				process.execPath,
				[installedCli, ...scenario.args],
				{
					cwd: workDir,
					encoding: 'utf8',
				},
			);
			assert.match(createOut, /Created HtmlXL/);

			const appDir = join(workDir, scenario.name);

			// Lint generated app with its own eslint.config.js
			const eslintBin = join(sharedNodeModules, 'eslint/bin/eslint.js');
			execFileSync(process.execPath, [eslintBin, '.'], {
				cwd: appDir,
				encoding: 'utf8',
			});

			// Build generated app with Vite via package export "htmlxl/vite"
			const viteBin = join(sharedNodeModules, 'vite/bin/vite.js');
			execFileSync(process.execPath, [viteBin, 'build'], {
				cwd: appDir,
				encoding: 'utf8',
			});

			const distDir = join(appDir, 'dist');
			const distFiles = readdirSync(distDir);
			assert.deepEqual(distFiles, [scenario.expectedHtml]);

			// Validate built output via installed htmlxl CLI validate command
			const valOut = execFileSync(
				process.execPath,
				[installedCli, 'validate', 'dist'],
				{
					cwd: appDir,
					encoding: 'utf8',
				},
			);
			assert.match(valOut, /HtmlXL validation PASSED/);
			assert.match(valOut, new RegExp(`Profile:\\s+${scenario.profile}`));
		}

		// 3. CLI validate fails non-zero on broken HTML file
		const brokenHtml = join(workDir, 'broken.html');
		writeFileSync(
			brokenHtml,
			'<!DOCTYPE html><html><body>broken</body></html>',
			'utf8',
		);
		const badVal = await execCli(['validate', brokenHtml], workDir);
		assert.equal(badVal.code, 1);
		assert.match(badVal.stderr, /FAILED/);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
});
