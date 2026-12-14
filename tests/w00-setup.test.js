import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { webcrypto } from 'node:crypto';
import * as vite from 'vite';
import { ESLint, Linter } from 'eslint';
import initSqlJs from 'sql.js';

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

const FORBIDDEN_DEPS = [
	'esbuild',
	'typescript',
	'playwright',
	'@playwright/test',
	'jest',
	'vitest',
	'react',
	'vue',
	'svelte',
	'tailwindcss',
];

test('Node.js runtime meets >=24.0.0 and built-in API requirements', () => {
	const [major] = process.versions.node.split('.').map(Number);
	assert.ok(major >= 24, `Expected Node >=24, got ${process.versions.node}`);
	assert.equal(typeof parseArgs, 'function');
	assert.ok(webcrypto?.subtle, 'Expected Web Crypto subtle API');
});

test('package.json maintains approved boundaries, implemented exports/bin, and exact version pins', () => {
	assert.equal(pkg.type, 'module');
	assert.notEqual(pkg.private, true);
	assert.equal(pkg.license, 'MIT');
	assert.ok(
		existsSync(resolve(ROOT, 'LICENSE')),
		'MIT LICENSE file must exist',
	);
	assert.equal(pkg.engines?.node, '>=24.0.0');
	assert.ok(Array.isArray(pkg.files));
	assert.equal(pkg.bin?.htmlxl, './cli/index.js');
	assert.ok(
		existsSync(resolve(ROOT, pkg.bin.htmlxl)),
		'CLI bin entry must exist on disk',
	);
	assert.ok(
		pkg.exports && typeof pkg.exports === 'object',
		'Implemented exports must be declared',
	);
	for (const [subpath, target] of Object.entries(pkg.exports)) {
		assert.ok(
			existsSync(resolve(ROOT, target)),
			`Export "${subpath}" -> "${target}" must exist on disk`,
		);
	}
	// Post-MVP unimplemented subpaths must NOT be exported prematurely
	assert.equal(pkg.exports['./document'], undefined);
	assert.equal(pkg.exports['./router'], undefined);
	assert.equal(pkg.exports['./d1'], undefined);
	assert.equal(pkg.exports['./encryption'], undefined);

	for (const entry of pkg.files) {
		assert.ok(
			!entry.startsWith('directions'),
			'directions must stay out of npm artifacts',
		);
		assert.ok(
			!entry.startsWith('direction'),
			'direction must stay out of npm artifacts',
		);
		assert.ok(
			!entry.startsWith('spikes'),
			'spikes must stay out of npm artifacts',
		);
		assert.ok(
			!entry.startsWith('tests'),
			'tests must stay out of npm artifacts',
		);
		assert.notEqual(
			entry,
			'AGENTS.md',
			'maintainer AGENTS.md must stay out of npm artifacts',
		);
		assert.ok(
			!entry.includes('.prettier') && !entry.includes('.editorconfig'),
			'local formatter configs must stay out of npm artifacts',
		);
	}

	const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
	for (const [name, version] of Object.entries(allDeps)) {
		assert.match(
			version,
			/^\d+\.\d+\.\d+$/,
			`Expected exact pin for ${name}, got ${version}`,
		);
	}
	for (const forbidden of FORBIDDEN_DEPS) {
		assert.equal(
			allDeps[forbidden],
			undefined,
			`Forbidden dependency must not be present: ${forbidden}`,
		);
	}
});

test('Vite, ESLint, and sql.js packages are compatible and loadable in Node ESM', async () => {
	assert.equal(vite.version, pkg.devDependencies.vite);
	assert.equal(typeof vite.build, 'function');
	assert.equal(typeof vite.createServer, 'function');
	assert.equal(typeof ESLint, 'function');
	assert.equal(typeof Linter, 'function');

	assert.ok(
		existsSync(
			resolve(ROOT, 'node_modules/sql.js/dist/sql-wasm-inline.js'),
		),
		'sql-wasm-inline.js must exist in installed sql.js',
	);

	const SQL = await initSqlJs();
	const db = new SQL.Database();
	try {
		const result = db.exec('SELECT sqlite_version()');
		assert.equal(result.length, 1);
		assert.match(String(result[0].values[0][0]), /^\d+\.\d+\.\d+$/);
	} finally {
		db.close();
	}
});

test('Canonical maintainer instructions and CP-013 baseline documents exist', () => {
	const requiredPaths = [
		'AGENTS.md',
		'directions/IMPLEMENTATION_PLAN.md',
		'directions/implementation-progress.md',
		'directions/architecture-plan/PROJECT_CONTEXT.md',
		'directions/architecture-plan/DECISIONS.md',
		'directions/architecture-plan/PROGRESS.md',
		'directions/architecture-plan/MASTER_PLAN.md',
	];
	for (const relPath of requiredPaths) {
		assert.ok(
			existsSync(resolve(ROOT, relPath)),
			`Missing required baseline file: ${relPath}`,
		);
	}
});
