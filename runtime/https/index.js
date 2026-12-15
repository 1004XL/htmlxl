export function detectHttpsInfo(env = globalThis) {
	const loc = env?.location;
	const protocol = typeof loc?.protocol === 'string' ? loc.protocol : '';
	const origin = typeof loc?.origin === 'string' ? loc.origin : '';
	const hostname =
		typeof loc?.hostname === 'string' ? loc.hostname.toLowerCase() : '';

	const isHttps = protocol === 'https:';
	const isLocalhost =
		hostname === 'localhost' ||
		hostname === '127.0.0.1' ||
		hostname === '[::1]' ||
		hostname === '::1';
	const isFile = protocol === 'file:';
	const isSecureContext = Boolean(env?.isSecureContext);

	return Object.freeze({
		protocol,
		origin,
		isHttps,
		isLocalhost,
		isFile,
		isSecureContext,
	});
}

export function createHttpsModule(options = {}) {
	const env = options.env ?? globalThis;
	return {
		id: 'https',
		requires: [],
		requiresAny: [],
		conflicts: ['sqlite'],
		apiKey: 'https',
		init() {
			const api = Object.freeze({
				getInfo() {
					return detectHttpsInfo(env);
				},
			});
			return { api };
		},
	};
}
