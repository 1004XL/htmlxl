import { computeSha256Hex } from '../checkpoint/index.js';
import { ERROR_CODES, HtmlXLError } from '../core/errors.js';
import { generateId } from '../draft/index.js';

export function planMigrationPath({
	currentVersion,
	targetVersion,
	migrations = [],
}) {
	if (!Number.isInteger(currentVersion) || currentVersion < 0) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Invalid database schema version: ${String(currentVersion)}.`,
			{ module: 'migration' },
		);
	}
	if (currentVersion === targetVersion) {
		return { needed: false, steps: [] };
	}
	if (currentVersion > targetVersion) {
		throw new HtmlXLError(
			ERROR_CODES.DATA_CORRUPTED,
			`Database schema version (${currentVersion}) is newer than supported app schema version (${targetVersion}). Automatic downgrade is forbidden.`,
			{ module: 'migration' },
		);
	}

	const byFrom = new Map();
	for (const m of migrations) {
		byFrom.set(m.fromVersion, m);
	}

	const steps = [];
	let v = currentVersion;
	while (v < targetVersion) {
		const step = byFrom.get(v);
		if (!step || step.toVersion !== v + 1) {
			throw new HtmlXLError(
				ERROR_CODES.DB_INIT_FAILED,
				`Missing sequential SQL migration step from version ${v} to ${v + 1}.`,
				{ module: 'migration' },
			);
		}
		steps.push(step);
		v = step.toVersion;
	}

	return { needed: true, steps };
}

export async function runSchemaMigrations({
	client,
	migrations = [],
	targetVersion,
	store = null,
	appId,
	documentId,
	events = null,
	env = globalThis,
}) {
	const currentVersion = await client.getUserVersion();
	const plan = planMigrationPath({
		currentVersion,
		targetVersion,
		migrations,
	});
	if (!plan.needed) {
		return {
			migrated: false,
			fromVersion: currentVersion,
			toVersion: currentVersion,
			stepsApplied: 0,
		};
	}

	// RC08: Preserve pre-migration binary snapshot before modifying schema
	const preBytes = await client.exportBytes();
	const preMeta = await client.readMeta();
	if (store) {
		const sha256 = await computeSha256Hex(preBytes, env);
		await store
			.saveSnapshot({
				snapshotId: generateId('pre-mig'),
				parentSnapshotId: preMeta.snapshot_id || null,
				lineageId: preMeta.lineage_id || generateId('lin'),
				appId,
				documentId,
				schemaVersion: currentVersion,
				dataRevision: Number(preMeta.data_revision || 0),
				appliedThrough: Number(preMeta.applied_through || 0),
				sha256,
				byteLength: preBytes.byteLength,
				createdAt: new Date().toISOString(),
				bytes: preBytes,
			})
			.catch(() => {
				// Best effort when IDB unavailable; original HTML file on disk remains untouched
			});
	}

	let rev = Number(preMeta.data_revision || 0);
	for (const step of plan.steps) {
		rev += 1;
		await client.applyMigration({
			fromVersion: step.fromVersion,
			toVersion: step.toVersion,
			sql: step.sql,
			metaUpdates: {
				data_revision: String(rev),
			},
		});
	}

	const result = {
		migrated: true,
		fromVersion: currentVersion,
		toVersion: targetVersion,
		stepsApplied: plan.steps.length,
		dataRevision: rev,
	};

	if (events) {
		const CustomEventCtor = env.CustomEvent ?? globalThis.CustomEvent;
		events.dispatchEvent(
			new CustomEventCtor('storage:migrated', { detail: result }),
		);
	}

	return result;
}
