import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	validateArtifactHtml,
	validateDistDirectory,
} from '../../vite/validator/validate.js';
import { CliUsageError } from '../parser.js';

async function loadOptionalProjectConfig(cwd) {
	const configPath = resolve(cwd, 'htmlxl.config.js');
	if (!existsSync(configPath)) {
		return null;
	}
	try {
		const mod = await import(
			`${pathToFileURL(configPath).href}?t=${Date.now()}`
		);
		return mod.default ?? null;
	} catch {
		return null;
	}
}

function inferOptionsFromHtml(html) {
	const match =
		/<script\s+id="htmlxl-manifest"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
	if (!match) return {};
	try {
		const manifest = JSON.parse(match[1].trim());
		return {
			profile: manifest.profile,
			appId: manifest.appId,
			networkEnabled: Boolean(manifest.network?.enabled),
		};
	} catch {
		return {};
	}
}

export async function runValidateCommand(
	parsed,
	{
		cwd = process.cwd(),
		stdout = process.stdout,
		stderr = process.stderr,
	} = {},
) {
	const targetPath = resolve(cwd, parsed.target || 'dist');
	if (!existsSync(targetPath)) {
		throw new CliUsageError(
			`Validation target does not exist: ${targetPath}`,
		);
	}

	const config = await loadOptionalProjectConfig(cwd);
	let forbiddenSeedText;
	if (typeof config?.protect?.seed === 'string' && config.protect.seed.trim()) {
		const rootAbs = resolve(cwd);
		const seedAbs = resolve(rootAbs, config.protect.seed.trim());
		const rel = relative(rootAbs, seedAbs);
		if (!rel.startsWith('..') && !isAbsolute(rel) && existsSync(seedAbs)) {
			forbiddenSeedText = readFileSync(seedAbs, 'utf8');
		}
	}

	const configOpts = config
		? {
				profile: config.profile,
				appId: config.app?.id,
				networkEnabled: Boolean(config.network?.enabled),
				...(forbiddenSeedText ? { forbiddenSeedText } : {}),
			}
		: {};

	const stat = statSync(targetPath);
	let result;
	let artifactLabel = targetPath;

	if (stat.isDirectory()) {
		let effectiveOpts = { ...configOpts };
		if (!effectiveOpts.profile) {
			const entries = readdirSync(targetPath, {
				withFileTypes: true,
			}).filter(
				(e) => e.isFile() && e.name.toLowerCase().endsWith('.html'),
			);
			if (entries.length === 1) {
				const inferred = inferOptionsFromHtml(
					readFileSync(resolve(targetPath, entries[0].name), 'utf8'),
				);
				effectiveOpts = { ...inferred, ...effectiveOpts };
			}
		}
		const distCheck = validateDistDirectory(targetPath, effectiveOpts);
		result = distCheck;
		if (distCheck.htmlPath) {
			artifactLabel = distCheck.htmlPath;
		}
	} else {
		const html = readFileSync(targetPath, 'utf8');
		const inferred = inferOptionsFromHtml(html);
		result = validateArtifactHtml(html, {
			profile: configOpts.profile ?? inferred.profile ?? 'stateless',
			appId: configOpts.appId ?? inferred.appId,
			networkEnabled:
				configOpts.networkEnabled ?? inferred.networkEnabled ?? false,
			...(configOpts.forbiddenSeedText
				? { forbiddenSeedText: configOpts.forbiddenSeedText }
				: {}),
		});
	}

	if (result.warnings?.length > 0) {
		for (const warn of result.warnings) {
			stderr.write(`WARN: ${warn}\n`);
		}
	}

	if (!result.ok) {
		stderr.write(`HtmlXL validation FAILED for ${artifactLabel}:\n`);
		for (const err of result.errors) {
			stderr.write(`  - ${err}\n`);
		}
		return { ok: false, exitCode: 1, result };
	}

	const manifest = result.manifest;
	stdout.write(
		[
			`HtmlXL validation PASSED: ${artifactLabel}`,
			...(manifest
				? [
						`  App:      ${manifest.appName} (${manifest.appId} v${manifest.appVersion})`,
						`  Profile:  ${manifest.profile}`,
						`  Network:  ${manifest.network?.enabled ? 'enabled' : 'offline-only'}`,
					]
				: []),
			'',
		].join('\n'),
	);
	return { ok: true, exitCode: 0, result };
}
