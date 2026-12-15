/**
 * Client-side transport connecting HtmlXL.d1 to your Cloudflare Worker API.
 * Never embed Cloudflare API tokens or send arbitrary raw SQL from the browser (DB11 / D102 / D103).
 *
 * Update WORKER_ENDPOINT below and add its bare https:// origin to
 * `network.allowedOrigins` in htmlxl.config.js when deploying.
 */
export function createD1Transport({ endpoint, getAuthHeader } = {}) {
	return async function d1Transport(request) {
		if (!endpoint) {
			throw new Error(
				'Set your Cloudflare Worker HTTPS endpoint in src/d1/transport.js.',
			);
		}
		const headers = { 'Content-Type': 'application/json' };
		if (typeof getAuthHeader === 'function') {
			const auth = await getAuthHeader();
			if (auth) headers.Authorization = auth;
		}
		const response = await fetch(endpoint, {
			method: 'POST',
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
			const err = new Error(`Worker authentication required (${response.status}).`);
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
