# Recipe: Static HTTPS + Cloudflare D1 Worker (`--with https protect d1`)

This recipe shows how to build a single-file static web app (`dist/index.html`) that talks to a user-owned Cloudflare Worker + D1 database, with optional Zero-Knowledge client-side encryption (`protect`).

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
		endpoint: 'https://vault-api.example.workers.dev/d1',
		timeoutMs: 15000,
		auth: 'bearer',
	},
	protect: {
		mode: 'required',
		autoLockMinutes: 0,
	},
	network: {
		enabled: true,
		allowedOrigins: ['https://vault-api.example.workers.dev'],
	},
};
```

## 3. Client Application (`src/main.js`)

```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css';
import {
	mountProtectGate,
	mountProtectSettings,
	mountSystemError,
} from 'htmlxl/system-ui';

// Mount before HtmlXL.start() so locked/setup states appear immediately
mountSystemError(document.querySelector('#error-host'));
mountProtectGate(document.querySelector('#gate-host'), {
	// Fetch public wrapped keyBundle while locked using { protected: false }
	async getKeyBundle(rt) {
		const res = await rt.d1.invoke(
			'vault.getKeyBundle',
			{},
			{ idempotent: true, protected: false },
		);
		return res.keyBundle;
	},
	// On first setup, save only the wrapped keyBundle (never the passphrase or DEK!)
	async onSetup(passphrase, rt) {
		const { keyBundle } = await rt.protect.setup(passphrase);
		await rt.d1.invoke('vault.saveKeyBundle', { keyBundle });
	},
});

await HtmlXL.start({
	async mount(app) {
		app.d1.configure({
			getToken: () => sessionStorage.getItem('session_token') || '',
		});

		mountProtectSettings(document.querySelector('#protect-settings'));

		// Encrypt records client-side before sending to Cloudflare D1
		const ciphertext = await app.protect.encryptData(
			{ title: 'Secret Note', body: 'Only my browser can read this.' },
			{ scopeId: 'notes', purpose: 'd1-record' },
		);
		await app.d1.invoke('notes.upsert', { id: 'n-1', ciphertext });

		// Decrypt records after fetching from D1
		const { rows } = await app.d1.invoke(
			'notes.list',
			{},
			{ idempotent: true },
		);
		for (const row of rows) {
			const note = await app.protect.decryptData(row.ciphertext, {
				scopeId: 'notes',
				purpose: 'd1-record',
			});
			console.log(row.id, note.title);
		}
	},
});
```

## 4. Optional Reference Cloudflare Worker (User-Managed)

Keep Worker code **outside `src/`** (for example in `worker/index.js`) so Vite never bundles server code into `dist/index.html`. HtmlXL does not force a specific Worker framework or deployment tool.

```js
// worker/index.js (deployed separately with Wrangler — never imported by src/)
export default {
	async fetch(request, env) {
		if (request.method === 'OPTIONS') {
			return new Response(null, {
				headers: {
					'Access-Control-Allow-Origin': 'https://your-site.pages.dev',
					'Access-Control-Allow-Methods': 'POST, OPTIONS',
					'Access-Control-Allow-Headers': 'Content-Type, Authorization',
				},
			});
		}
		if (request.method !== 'POST') {
			return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405 });
		}

		// Authenticate request (verify bearer token or signed session cookie)
		const body = await request.json();
		if (body.kind === 'invoke') {
			if (body.action === 'vault.getKeyBundle') {
				const row = await env.DB.prepare(
					'SELECT key_bundle FROM vault_meta WHERE id = 1',
				).first();
				return Response.json({
					ok: true,
					data: { keyBundle: row ? JSON.parse(row.key_bundle) : null },
				});
			}
			if (body.action === 'notes.upsert') {
				await env.DB.prepare(
					'INSERT OR REPLACE INTO encrypted_notes (id, ciphertext, updated_at) VALUES (?, ?, ?)',
				)
					.bind(body.payload.id, body.payload.ciphertext, Date.now())
					.run();
				return Response.json({ ok: true, data: { saved: true } });
			}
			if (body.action === 'notes.list') {
				const { results } = await env.DB.prepare(
					'SELECT id, ciphertext, updated_at FROM encrypted_notes ORDER BY updated_at DESC',
				).all();
				return Response.json({ ok: true, data: { rows: results } });
			}
		}
		return Response.json({ ok: false, error: 'Unknown action' }, { status: 400 });
	},
};
```

## 5. Build, Validate, and Deploy

```bash
npm run lint
npm run build
npm run validate
```

Upload `dist/index.html` to Cloudflare Pages, Netlify, Vercel, or any static HTTPS host. Optionally include a host `_headers` or `vercel.json` file for HTTP security headers (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `frame-ancestors 'none'`).
