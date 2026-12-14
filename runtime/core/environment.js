import { deepFreeze } from './config.js';
import { ERROR_CODES, HtmlXLError } from './errors.js';

function safeCheck(fn) {
	try {
		return Boolean(fn());
	} catch {
		return false;
	}
}

export function detectCoreCapabilities(env = globalThis) {
	return deepFreeze({
		dom: safeCheck(
			() =>
				env.document &&
				typeof env.document.createElement === 'function',
		),
		events: safeCheck(
			() =>
				typeof env.EventTarget === 'function' &&
				typeof env.CustomEvent === 'function',
		),
		protocol: safeCheck(() => typeof env.location?.protocol === 'string')
			? env.location.protocol
			: null,
		isSecureContext: safeCheck(() => Boolean(env.isSecureContext)),
	});
}

export function assertCoreCapabilities(capabilities) {
	if (!capabilities.events) {
		throw new HtmlXLError(
			ERROR_CODES.ENV_UNSUPPORTED,
			'Required EventTarget/CustomEvent APIs are not available in this environment.',
			{ module: 'core' },
		);
	}
}

export function detectCapabilities(profile, env = globalThis) {
	const base = detectCoreCapabilities(env);

	if (profile === 'stateless') {
		return base;
	}

	// Only inspect persistence/worker APIs when the profile requires SQLite persistence (P04).
	// Presence detection here never executes SQLite or mutates browser storage.
	return deepFreeze({
		...base,
		worker: safeCheck(() => typeof env.Worker === 'function'),
		wasm: safeCheck(
			() =>
				typeof env.WebAssembly === 'object' &&
				typeof env.WebAssembly?.instantiate === 'function',
		),
		blob: safeCheck(() => typeof env.Blob === 'function'),
		localStorage: safeCheck(() => Boolean(env.localStorage)),
		indexedDB: safeCheck(() => Boolean(env.indexedDB)),
		fileSystemAccess: safeCheck(
			() => typeof env.showSaveFilePicker === 'function',
		),
		webLocks: safeCheck(() => Boolean(env.navigator?.locks)),
		broadcastChannel: safeCheck(
			() => typeof env.BroadcastChannel === 'function',
		),
		webCrypto: safeCheck(() => Boolean(env.crypto?.subtle)),
	});
}

export function assertRequiredCapabilities(profile, capabilities) {
	assertCoreCapabilities(capabilities);

	if (profile === 'stateless') {
		return;
	}

	// P05: Dedicated Worker + WASM + Blob are hard requirements for stateful/document apps.
	// Main-thread SQLite fallback is prohibited (T03).
	const missing = [];
	if (!capabilities.worker) missing.push('Worker');
	if (!capabilities.wasm) missing.push('WebAssembly');
	if (!capabilities.blob) missing.push('Blob');

	if (missing.length > 0) {
		throw new HtmlXLError(
			ERROR_CODES.ENV_UNSUPPORTED,
			`Profile "${profile}" requires unsupported browser capabilities: ${missing.join(', ')}. Main-thread SQLite fallback is not supported.`,
			{ module: 'core' },
		);
	}
}
