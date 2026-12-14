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
	if (typeof mod.init !== 'function') {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Module "${mod.id}" must define an "init(context)" function.`,
			{ module: mod.id },
		);
	}
	const requires = mod.requires ?? [];
	if (!Array.isArray(requires)) {
		throw new HtmlXLError(
			ERROR_CODES.CONFIG_INVALID,
			`Module "${mod.id}" field "requires" must be an array of module IDs.`,
			{ module: mod.id },
		);
	}
	const dedupedRequires = [];
	const seenReq = new Set();
	for (const reqId of requires) {
		if (typeof reqId !== 'string' || reqId.trim().length === 0) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${mod.id}" contains an invalid dependency ID in "requires".`,
				{ module: mod.id },
			);
		}
		const cleanReq = reqId.trim();
		if (!seenReq.has(cleanReq)) {
			seenReq.add(cleanReq);
			dedupedRequires.push(cleanReq);
		}
	}

	let apiKey = null;
	if (mod.apiKey !== undefined && mod.apiKey !== null) {
		if (typeof mod.apiKey !== 'string' || mod.apiKey.trim().length === 0) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${mod.id}" field "apiKey" must be a non-empty string when provided.`,
				{ module: mod.id },
			);
		}
		apiKey = mod.apiKey.trim();
		if (RESERVED_KEY_SET.has(apiKey)) {
			throw new HtmlXLError(
				ERROR_CODES.CONFIG_INVALID,
				`Module "${mod.id}" cannot use reserved Core API key "${apiKey}".`,
				{ module: mod.id },
			);
		}
	}

	return {
		id: mod.id.trim(),
		requires: dedupedRequires,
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

	// Enforce R04 before generic dependency errors: stateless profile must never include sqlite or sqlite-dependent modules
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

	// Verify all declared dependencies exist (R05)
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
		stack.pop();
		state.set(id, 2);
		ordered.push(def);
	}

	for (const id of byId.keys()) {
		visit(id);
	}

	return Object.freeze(ordered);
}
