# Recipe: Static HTTPS + Cloudflare D1 Worker (`--with https protect d1`)

This recipe shows how to build a single-file static web app (`dist/index.html`) that talks to a user-owned Cloudflare Worker + D1 database with Zero-Knowledge client-side encryption (`protect`), strict Origin/CSRF checks, session authentication, tenant isolation, and ciphertext validation.

## 1. Scaffold the Client App

```bash
# Plaintext D1 backend:
npx htmlxl create my-cloud-app --with https d1

# Or Zero-Knowledge E2EE D1 backend:
npx htmlxl create my-cloud-vault --with https protect d1
cd my-cloud-vault
npm install
```

## 2. Configure `htmlxl.config.js`

```js
export default {
	app: {
		id: 'my-cloud-vault',
		name: 'My Cloud Vault',
		version: '0.1.0',
	},
	profile: 'stateless',
	modules: ['https', 'protect', 'd1'],
	output: {
		filename: 'index.html',
	},
	https: {
		referrer: 'no-referrer',
		meta: {
			description: 'Zero-Knowledge single-file vault on Cloudflare D1.',
		},
	},
	d1: {
		timeoutMs: 15000,
	},
	protect: {
		mode: 'required',
		autoLockMinutes: 15, // Auto-lock idle sessions on shared/hosted browsers
	},
	network: {
		enabled: true,
		allowedOrigins: ['https://vault-api.example.workers.dev'],
	},
};
```

## 3. Client Application (`src/main.js`)

Configure `HtmlXL.d1` immediately on `app:statuschange` / before unlock so `mountProtectGate` can fetch the authenticated user's wrapped `keyBundle`, and always clear sensitive rendered DOM on `protect:locked`:

```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css';
import {
	mountProtectGate,
	mountProtectSettings,
	mountSystemError,
} from 'htmlxl/system-ui';
import { createD1Transport } from './d1/transport.js';

const WORKER_ENDPOINT = 'https://vault-api.example.workers.dev/d1';
const notesListEl = document.querySelector('#notes-list');

// Configure D1 transport as soon as HtmlXL.d1 is attached (before gate unlock runs)
HtmlXL.events.addEventListener('app:statuschange', () => {
	if (HtmlXL.d1 && !HtmlXL.d1.getStatus().configured) {
		HtmlXL.d1.configure({
			// Prefer HttpOnly; Secure; SameSite=Strict session cookies over localStorage/sessionStorage tokens
			transport: createD1Transport({
				endpoint: WORKER_ENDPOINT,
				credentials: 'include',
			}),
		});
	}
});

// Clear decrypted DOM content immediately whenever the vault locks (manual or idle auto-lock)
HtmlXL.events.addEventListener('protect:locked', () => {
	notesListEl?.replaceChildren();
});

// Mount before HtmlXL.start() so locked/setup states appear without deadlock
mountSystemError(document.querySelector('#error-host'));
mountProtectGate(document.querySelector('#gate-host'), {
	// Fetch the authenticated user's wrapped keyBundle while locked using { protected: false }
	async getKeyBundle(rt) {
		const res = await rt.d1.invoke(
			'vault.getKeyBundle',
			{},
			{ mode: 'read', protected: false },
		);
		return res.data.keyBundle;
	},
	// On first setup, save only the non-secret wrapped keyBundle (never the passphrase or DEK!)
	async onSetup(passphrase, rt) {
		const { keyBundle } = await rt.protect.setup(passphrase);
		await rt.d1.invoke(
			'vault.saveKeyBundle',
			{ keyBundle },
			{ mode: 'write' },
		);
	},
});

await HtmlXL.start({
	async mount(app) {
		mountProtectSettings(document.querySelector('#protect-settings'));

		// Encrypt records client-side before sending to Cloudflare D1
		const ciphertext = await app.protect.encryptData(
			{ title: 'Secret Note', body: 'Only my browser can read this.' },
			{ scopeId: 'notes', purpose: 'd1-record' },
		);
		await app.d1.invoke(
			'notes.upsert',
			{ id: 'n-1', ciphertext },
			{ mode: 'write' },
		);

		// Decrypt records after fetching from D1 and render strictly with textContent
		const { data } = await app.d1.invoke(
			'notes.list',
			{},
			{ mode: 'read' },
		);
		notesListEl.replaceChildren();
		for (const row of data.rows) {
			const note = await app.protect.decryptData(row.ciphertext, {
				scopeId: 'notes',
				purpose: 'd1-record',
			});
			const li = document.createElement('li');
			li.textContent = `${note.title}: ${note.body}`;
			notesListEl.append(li);
		}
	},
});
```

## 4. Reference Cloudflare Worker (`worker/index.js`, User-Managed)

Keep Worker code **outside `src/`** (for example in `worker/index.js`) so Vite never bundles server code into `dist/index.html`. HtmlXL does not force a specific Worker framework or deployment tool.

Key security controls demonstrated below:
- **Strict CORS + Origin allowlist** (no `*` wildcard) + **strict `Content-Type: application/json`** check (CSRF defense for cookie-authenticated POST requests).
- **Mandatory session verification** on every route (including `vault.getKeyBundle`, preventing anonymous offline brute-force against wrapped KeyBundles).
- **Per-user tenant isolation** (`WHERE user_id = ?`) and **parameterized `.bind(...)` queries only** (never string-interpolate `payload` into SQL).
- **`HXLENC` Base64 prefix validation (`SFhMRU5D`)** ensuring accidental plaintext payloads are rejected at the server boundary.
- **Rate limiting**: Configure a Cloudflare WAF / Worker Rate Limiting rule on `/d1` (especially for auth & `vault.getKeyBundle` actions).

```js
// worker/index.js (deployed separately with Wrangler — never imported by src/)
const ALLOWED_ORIGIN = 'https://your-vault.pages.dev'; // Use a dedicated subdomain!
const HXLENC_BASE64_PREFIX = 'SFhMRU5D'; // Base64("HXLENC")

function corsHeaders(origin) {
	return {
		'Access-Control-Allow-Origin': origin,
		'Access-Control-Allow-Credentials': 'true',
		'Access-Control-Allow-Methods': 'POST, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type',
		Vary: 'Origin',
	};
}

function jsonResponse(body, status, origin) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
			...corsHeaders(origin),
		},
	});
}

// Replace with your real HMAC/JWT/Cloudflare Access session verification
async function verifySessionCookie(request, env) {
	const cookieHeader = request.headers.get('Cookie') || '';
	const match = /(?:^|;\s*)session=([^;]+)/.exec(cookieHeader);
	if (!match) return null;
	// Example: look up hashed session token in D1 / KV and verify expiration
	const tokenHashBuf = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(match[1]),
	);
	const tokenHash = Array.from(new Uint8Array(tokenHashBuf), (b) =>
		b.toString(16).padStart(2, '0'),
	).join('');
	const row = await env.DB.prepare(
		'SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?',
	)
		.bind(tokenHash, Date.now())
		.first();
	return row?.user_id ?? null;
}

export default {
	async fetch(request, env) {
		const origin = request.headers.get('Origin') || '';
		if (origin !== ALLOWED_ORIGIN) {
			return new Response('Forbidden origin', { status: 403 });
		}

		if (request.method === 'OPTIONS') {
			return new Response(null, {
				status: 204,
				headers: corsHeaders(origin),
			});
		}
		if (request.method !== 'POST') {
			return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, origin);
		}

		// Require JSON content type so cross-site HTML forms cannot forge simple requests
		const contentType = request.headers.get('Content-Type') || '';
		if (!contentType.toLowerCase().startsWith('application/json')) {
			return jsonResponse({ ok: false, error: 'Unsupported media type' }, 415, origin);
		}

		// Authenticate EVERY action (including vault.getKeyBundle!)
		const userId = await verifySessionCookie(request, env);
		if (!userId) {
			return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, origin);
		}

		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, origin);
		}

		if (body?.kind === 'invoke') {
			if (body.action === 'vault.getKeyBundle') {
				const row = await env.DB.prepare(
					'SELECT key_bundle FROM vault_meta WHERE user_id = ?',
				)
					.bind(userId)
					.first();
				return jsonResponse(
					{
						ok: true,
						data: {
							keyBundle: row ? JSON.parse(row.key_bundle) : null,
						},
					},
					200,
					origin,
				);
			}

			if (body.action === 'vault.saveKeyBundle') {
				const kb = body.payload?.keyBundle;
				if (!kb || kb.kdf !== 'PBKDF2-SHA256' || typeof kb.wrappedDek !== 'string') {
					return jsonResponse({ ok: false, error: 'Invalid KeyBundle' }, 400, origin);
				}
				await env.DB.prepare(
					'INSERT OR REPLACE INTO vault_meta (user_id, key_bundle, updated_at) VALUES (?, ?, ?)',
				)
					.bind(userId, JSON.stringify(kb), Date.now())
					.run();
				return jsonResponse({ ok: true, data: { saved: true } }, 200, origin);
			}

			if (body.action === 'notes.upsert') {
				const id = body.payload?.id;
				const ciphertext = body.payload?.ciphertext;
				if (
					typeof id !== 'string' ||
					id.length === 0 ||
					id.length > 128 ||
					typeof ciphertext !== 'string' ||
					!ciphertext.startsWith(HXLENC_BASE64_PREFIX) ||
					ciphertext.length > 1_000_000
				) {
					return jsonResponse(
						{ ok: false, error: 'Invalid note ID or non-HXLENC ciphertext' },
						400,
						origin,
					);
				}
				await env.DB.prepare(
					'INSERT OR REPLACE INTO encrypted_notes (user_id, id, ciphertext, updated_at) VALUES (?, ?, ?, ?)',
				)
					.bind(userId, id, ciphertext, Date.now())
					.run();
				return jsonResponse({ ok: true, data: { saved: true } }, 200, origin);
			}

			if (body.action === 'notes.list') {
				const { results } = await env.DB.prepare(
					'SELECT id, ciphertext, updated_at FROM encrypted_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 500',
				)
					.bind(userId)
					.all();
				return jsonResponse({ ok: true, data: { rows: results } }, 200, origin);
			}
		}

		return jsonResponse({ ok: false, error: 'Unknown action' }, 400, origin);
	},
};
```

## 5. Build, Validate, and Deploy Safely

```bash
npm run lint
npm run build
npm run validate
```

### Static Hosting Deployment Security Checklist
1. **Deploy on a dedicated origin/subdomain** (for example `your-vault.pages.dev` or `vault.example.com`) rather than a shared-origin subpath (`username.github.io/app1` + `/app2`), because browsers share `localStorage`, `sessionStorage`, `IndexedDB`, and cookies across paths on the same origin.
2. **Configure HTTP response security headers on your static host** (`_headers` on Cloudflare Pages/Netlify or `vercel.json` on Vercel) because `<meta http-equiv="Content-Security-Policy">` cannot enforce `frame-ancestors`, HSTS, or `X-Content-Type-Options`:
   ```text
   /*
     Strict-Transport-Security: max-age=31536000; includeSubDomains
     X-Content-Type-Options: nosniff
     Referrer-Policy: no-referrer
     Cross-Origin-Opener-Policy: same-origin
     Permissions-Policy: camera=(), microphone=(), geolocation=()
     Content-Security-Policy: frame-ancestors 'none'
   ```
3. **Never put Cloudflare API tokens, D1 management credentials, or passphrases** inside `htmlxl.config.js`, `src/`, or `dist/index.html`.
