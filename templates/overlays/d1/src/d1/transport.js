/**
 * Client-side transport connecting HtmlXL.d1 to your Cloudflare Worker API.
 * Never embed Cloudflare API tokens or send arbitrary raw SQL from the browser (DB11 / D102 / D103).
 *
 * Update endpoint below and add its bare https:// origin to
 * `network.allowedOrigins` in htmlxl.config.js when deploying.
 */
function assertSafeEndpoint(endpoint) {
	if (typeof endpoint !== 'string' || endpoint.trim().length === 0) {
		throw new Error(
			'Set your Cloudflare Worker HTTPS endpoint in src/d1/transport.js.',
		);
	}
	let parsed;
	try {
		parsed = new URL(endpoint);
	} catch {
		throw new Error(`Invalid D1 Worker endpoint URL: "${endpoint}".`);
	}
	const isLocalDev =
		parsed.protocol === 'http:' &&
		(parsed.hostname === 'localhost' ||
			parsed.hostname === '127.0.0.1' ||
			parsed.hostname === '[::1]');
	if (parsed.protocol !== 'https:' && !isLocalDev) {
		throw new Error(
			`D1 Worker endpoint must use https:// (got "${parsed.protocol}").`,
		);
	}
	if (/api\.cloudflare\.com\/client\/v4\/accounts/i.test(parsed.href)) {
		throw new Error(
			'Never call the Cloudflare D1 Management REST API directly from the browser.',
		);
	}
	const allowedOrigins = globalThis.HtmlXL?.d1?.getStatus?.()?.allowedOrigins;
	if (
		parsed.protocol === 'https:' &&
		Array.isArray(allowedOrigins) &&
		allowedOrigins.length > 0 &&
		!allowedOrigins.includes(parsed.origin)
	) {
		throw new Error(
			`D1 Worker endpoint origin "${parsed.origin}" is not listed in network.allowedOrigins.`,
		);
	}
	return parsed.href;
}

export function createD1Transport({
	endpoint,
	getAuthHeader,
	credentials = 'omit',
} = {}) {
	return async function d1Transport(request) {
		const safeEndpoint = assertSafeEndpoint(endpoint);
		const headers = { 'Content-Type': 'application/json' };
		if (typeof getAuthHeader === 'function') {
			const auth = await getAuthHeader();
			if (auth) headers.Authorization = auth;
		}
		const response = await fetch(safeEndpoint, {
			method: 'POST',
			credentials,
			headers,
			body: JSON.stringify({
				kind: request.kind,
				action: request.action,
				payload: request.payload,
				operations: request.operations,
			}),
			signal: request.signal ?? undefined,
		});
		if (response.status === 401 || response.status === 403) {
			const err = new Error(
				`Worker authentication required (${response.status}).`,
			);
			err.status = response.status;
			throw err;
		}
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new Error(
				`Worker request failed (${response.status})${text ? `: ${text}` : ''}`,
			);
		}
		return response.json();
	};
}
