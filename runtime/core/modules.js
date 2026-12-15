import { ERROR_CODES, HtmlXLError } from './errors.js';

export const CORE_RESERVED_API_KEYS = Object.freeze([
	'info',
	'config',
	'status',
	'capabilities',
	'events',
	'hasModule',
	'start',
	'dispose',
]);

const RESERVED_KEY_SET = new Set(CORE_RESERVED_API_KEYS);

export const OFFICIAL_MODULE_SPECS = Object.freeze({
	sqlite: Object.freeze({
		id: 'sqlite',
		aliases: Object.freeze([]),
		requires: Object.freeze([]),
		requiresAny: Object.freeze([]),
		conflicts: Object.freeze(['https']),
		implemented: true,
		plannedStage: 'MVP',
	}),
	https: Object.freeze({
		id: 'https',
		aliases: Object.freeze([]),
		requires: Object.freeze([]),
		requiresAny: Object.freeze([]),
		conflicts: Object.freeze(['sqlite']),
		implemented: true,
		plannedStage: 'W15',
	}),
	d1: Object.freeze({
		id: 'd1',
		aliases: Object.freeze(['D1']),
		requires: Object.freeze([]),
		requiresAny: Object.freeze([]),
		conflicts: Object.freeze([]),
		implemented: true,
		plannedStage: 'W16',
	}),
	protect: Object.freeze({
		id: 'protect',
		aliases: Object.freeze([]),
		requires: Object.freeze([]),
		requiresAny: Object.freeze(['sqlite', 'd1']),
		conflicts: Object.freeze([]),
		implemented: true,
		plannedStage: 'W17',
	}),
	document: Object.freeze({
		id: 'document',
		aliases: Object.freeze([]),
		requires: Object.freeze(['sqlite']),
		requiresAny: Object.freeze([]),
		conflicts: Object.freeze(['https']),
		implemented: false,
		plannedStage: 'post-MVP',
	}),
	router: Object.freeze({
		id: 'router',
		aliases: Object.freeze([]),
		requires: Object.freeze([]),
		requiresAny: Object.freeze([]),
		conflicts: Object.freeze([]),
		implemented: false,
		plannedStage: 'post-MVP',
	}),
});

const OFFICIAL_ALIAS_MAP = new Map();
for (const spec of Object.values(OFFICIAL_MODULE_SPECS)) {
	OFFICIAL_ALIAS_MAP.set(spec.id.toLowerCase(), spec.id);
	for (const alias of spec.aliases) {
		OFFICIAL_ALIAS_MAP.set(alias.toLowerCase(), spec.id);
	}
}

export function normalizeModuleId(raw, { lowercaseUnknown = false } = {}) {
	const cleaned = String(raw ?? '').trim();
	if (!cleaned) return '';
	const lowered = cleaned.toLowerCase();
	if (OFFICIAL_ALIAS_MAP.has(lowered)) {
		return OFFICIAL_ALIAS_MAP.get(lowered);
	}
	return lowercaseUnknown ? lowered : cleaned;
}

function normalizeIdList(rawList, modId, fieldName) {
	const list = rawList ?? [];
	if (!Array.isArray(list)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Module "${modId}" field "${fieldName}" must be an array of module IDs.`,
			{ module: modId },
		);
	}
	const deduped = [];
	const seen = new Set();
	for (const entry of list) {
		if (typeof entry !== 'string' || entry.trim().length === 0) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${modId}" contains an invalid module ID in "${fieldName}".`,
				{ module: modId },
			);
		}
		const clean = normalizeModuleId(entry);
		if (!seen.has(clean)) {
			seen.add(clean);
			deduped.push(clean);
		}
	}
	return deduped;
}

export function validateModuleSelection(rawModuleIds = [], options = {}) {
	const {
		profile = null,
		specs = OFFICIAL_MODULE_SPECS,
		lowercaseUnknown = false,
	} = options;

	if (!Array.isArray(rawModuleIds)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Selected modules must be provided as an array.',
			{ module: 'core' },
		);
	}

	const normalized = [];
	const seen = new Set();
	for (const raw of rawModuleIds) {
		const id = normalizeModuleId(raw, { lowercaseUnknown });
		if (!id) continue;
		if (!seen.has(id)) {
			seen.add(id);
			normalized.push(id);
		}
	}

	const effectiveSet = new Set(seen);
	if (profile === 'stateful' || profile === 'document') {
		effectiveSet.add('sqlite');
	}
	if (profile === 'document') {
		effectiveSet.add('document');
	}

	const effectiveList = [...effectiveSet];

	// 1. Symmetric conflict checks (MC01 / MC02 / HT02)
	for (const id of effectiveList) {
		const spec = specs[id];
		if (!spec || !Array.isArray(spec.conflicts)) continue;
		for (const conflictId of spec.conflicts) {
			if (conflictId !== id && effectiveSet.has(conflictId)) {
				throw new HtmlXLError(
					ERROR_CODES.MODULE_CONFLICT,
					`Module "${id}" conflicts with "${conflictId}" and cannot be used together.`,
					{ module: id },
				);
			}
		}
	}

	// 2. Required AND dependencies (MC01 / R04)
	for (const id of effectiveList) {
		const spec = specs[id];
		if (!spec || !Array.isArray(spec.requires)) continue;
		for (const reqId of spec.requires) {
			if (!effectiveSet.has(reqId)) {
				throw new HtmlXLError(
					ERROR_CODES.MODULE_DEPENDENCY_MISSING,
					`Module "${id}" requires "${reqId}".`,
					{ module: id },
				);
			}
		}
	}

	// 3. Required OR dependencies (MC01 / MC02 / PR01)
	for (const id of effectiveList) {
		const spec = specs[id];
		if (
			!spec ||
			!Array.isArray(spec.requiresAny) ||
			spec.requiresAny.length === 0
		) {
			continue;
		}
		const satisfied = spec.requiresAny.some((candidate) =>
			effectiveSet.has(candidate),
		);
		if (!satisfied) {
			throw new HtmlXLError(
				ERROR_CODES.MODULE_DEPENDENCY_MISSING,
				`Module "${id}" requires at least one of: ${spec.requiresAny.join(', ')}.`,
				{ module: id },
			);
		}
	}

	return normalized;
}

function validateModuleDefinition(mod) {
	if (!mod || typeof mod !== 'object') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Module definition must be an object.',
			{ module: 'core' },
		);
	}
	if (typeof mod.id !== 'string' || mod.id.trim().length === 0) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Module definition requires a non-empty string "id".',
			{ module: 'core' },
		);
	}
	const id = normalizeModuleId(mod.id);
	if (typeof mod.init !== 'function') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Module "${id}" must define an "init(context)" function.`,
			{ module: id },
		);
	}

	const requires = normalizeIdList(mod.requires, id, 'requires');
	const requiresAny = normalizeIdList(mod.requiresAny, id, 'requiresAny');
	const conflicts = normalizeIdList(mod.conflicts, id, 'conflicts');

	if (conflicts.includes(id)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Module "${id}" cannot declare a conflict with itself.`,
			{ module: id },
		);
	}

	let apiKey = null;
	if (mod.apiKey !== undefined && mod.apiKey !== null) {
		if (typeof mod.apiKey !== 'string' || mod.apiKey.trim().length === 0) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${id}" field "apiKey" must be a non-empty string when provided.`,
				{ module: id },
			);
		}
		apiKey = mod.apiKey.trim();
		if (RESERVED_KEY_SET.has(apiKey)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${id}" cannot use reserved Core API key "${apiKey}".`,
				{ module: id },
			);
		}
	}

	return {
		id,
		requires,
		requiresAny,
		conflicts,
		apiKey,
		init: mod.init,
	};
}

export function resolveModules(rawModules = [], options = {}) {
	const { profile = 'stateless' } = options;

	if (!Array.isArray(rawModules)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			'Registered modules must be provided as an array.',
			{ module: 'core' },
		);
	}

	const byId = new Map();
	const rawRefById = new Map();
	const apiKeyOwners = new Map();

	for (const rawMod of rawModules) {
		const def = validateModuleDefinition(rawMod);

		if (byId.has(def.id)) {
			// Identical module reference is deduplicated; conflicting definitions fail explicitly (R05).
			if (rawRefById.get(def.id) === rawMod) {
				continue;
			}
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Duplicate conflicting module registration for "${def.id}".`,
				{ module: def.id },
			);
		}

		if (def.apiKey !== null) {
			if (apiKeyOwners.has(def.apiKey)) {
				throw new HtmlXLError(
					ERROR_CODES.CONFIG_INVALID,
					`Public API namespace collision on "HtmlXL.${def.apiKey}" between "${apiKeyOwners.get(def.apiKey)}" and "${def.id}".`,
					{ module: def.id },
				);
			}
			apiKeyOwners.set(def.apiKey, def.id);
		}

		byId.set(def.id, def);
		rawRefById.set(def.id, rawMod);
	}

	// Enforce declared mutual exclusion conflicts symmetrically (MC01 / MC02)
	for (const def of byId.values()) {
		for (const conflictId of def.conflicts) {
			if (byId.has(conflictId)) {
				throw new HtmlXLError(
					ERROR_CODES.MODULE_CONFLICT,
					`Module "${def.id}" conflicts with "${conflictId}" and cannot be registered together.`,
					{ module: def.id },
				);
			}
		}
	}

	// Enforce R04 before generic dependency errors: stateless profile must never include sqlite or sqlite-only dependent modules
	if (profile === 'stateless') {
		for (const def of byId.values()) {
			if (def.id === 'sqlite' || def.requires.includes('sqlite')) {
				throw new HtmlXLError(
					ERROR_CODES.CONFIG_INVALID,
					`Module "${def.id}" requires SQLite and cannot be registered under the "stateless" profile.`,
					{ module: def.id },
				);
			}
		}
	}

	// Verify all declared AND dependencies exist (R05)
	for (const def of byId.values()) {
		for (const reqId of def.requires) {
			if (!byId.has(reqId)) {
				throw new HtmlXLError(
					ERROR_CODES.MODULE_NOT_FOUND,
					`Module "${def.id}" requires unregistered module "${reqId}".`,
					{ module: def.id },
				);
			}
		}
	}

	// Verify all declared OR dependencies (requiresAny) have at least one registered match (MC01 / MC02)
	for (const def of byId.values()) {
		if (def.requiresAny.length > 0) {
			const hasAny = def.requiresAny.some((reqId) => byId.has(reqId));
			if (!hasAny) {
				throw new HtmlXLError(
					ERROR_CODES.MODULE_DEPENDENCY_MISSING,
					`Module "${def.id}" requires at least one of: ${def.requiresAny.join(', ')}.`,
					{ module: def.id },
				);
			}
		}
	}

	// Deterministic topological sort with cycle detection (3-color DFS)
	const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
	const ordered = [];
	const stack = [];

	function visit(id) {
		const cur = state.get(id);
		if (cur === 2) return;
		if (cur === 1) {
			const cycleStart = stack.indexOf(id);
			const cyclePath = [...stack.slice(cycleStart), id].join(' -> ');
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Circular module dependency detected: ${cyclePath}.`,
				{ module: id },
			);
		}
		state.set(id, 1);
		stack.push(id);
		const def = byId.get(id);
		for (const reqId of def.requires) {
			visit(reqId);
		}
		for (const reqId of def.requiresAny) {
			if (byId.has(reqId)) {
				visit(reqId);
			}
		}
		stack.pop();
		state.set(id, 2);
		ordered.push(def);
	}

	for (const id of byId.keys()) {
		visit(id);
	}

	return Object.freeze(ordered);
}
