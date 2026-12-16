[English](README.md) | [한국어 (Korean)](README_KR.md)

# HtmlXL

> **Build software. Ship one HTML.**
> **Your software. Your data. One file.**

An opinionated, modular, agent-first framework for building self-contained standalone HTML applications with optional portable SQLite persistence, static HTTPS hosting, Cloudflare D1 remote storage, and zero-dependency client-side Web Crypto encryption — by **1004XL**.

> **Release (`v0.2.0`):** Adds optional `https` static hosting, `d1` Cloudflare Worker adapter, and `protect` Web Crypto encryption modules (`--with sqlite protect`, `--with https`, `--with https d1`, `--with https protect d1`) alongside `mountProtectGate` / `mountProtectSettings` Headless System UI. Primary verification covers Windows Desktop Chrome and Edge (`file://` offline + local HTTP); see [Supported Platforms & Limitations](docs/LIMITATIONS.md) for current platform tiers and security boundaries.

---

## Table of Contents

- [Core Principles](#core-principles)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [CLI Reference](#cli-reference)
- [Project Structure & Scripts](#project-structure--scripts)
- [Configuration (`htmlxl.config.js`)](#configuration-htmlxlconfigjs)
- [Building Apps with `HtmlXL`](#building-apps-with-htmlxl)
  - [Core Lifecycle (`stateless` & `stateful`)](#core-lifecycle-stateless--stateful)
  - [SQLite Database (`HtmlXL.db`)](#sqlite-database-htmlxldb)
  - [Persistence, Self-Save, Backup & Recovery (`HtmlXL.storage`)](#persistence-self-save-backup--recovery-htmlxlstorage)
  - [Schema Migrations (`src/database/migrations/`)](#schema-migrations-srcdatabasemigrations)
  - [Static HTTPS Hosting (`HtmlXL.https`)](#static-https-hosting-htmlxlhttps)
  - [Cloudflare D1 Adapter (`HtmlXL.d1`)](#cloudflare-d1-adapter-htmlxld1)
  - [Client-Side Encryption (`HtmlXL.protect`)](#client-side-encryption-htmlxlprotect)
- [Headless System UI (`htmlxl/system-ui`)](#headless-system-ui-htmlxlsystem-ui)
- [Save Status Honesty](#save-status-honesty)
- [Security Model](#security-model)
- [Offline `file://` Verification](#offline-file-verification)
- [Package Subpath Exports](#package-subpath-exports)
- [Reference Showcase Examples](#reference-showcase-examples)
- [Supported Platforms & Limitations](#supported-platforms--limitations)
- [Documentation](#documentation)
- [License & Third-Party Notices](#license--third-party-notices)

---

## Core Principles

- **Single HTML output:** Vite bundles your entire application (ESM JavaScript, CSS, images/SVGs, and optional SQLite Dedicated Worker + inline WASM) into one standalone `.html` file (`dist/<App>.html`, or `dist/index.html` with `--with https`) with zero external asset files or CDN requests.
- **Explicit modular profiles & combinations:** `stateless` builds include Core only—zero SQLite, Worker, WASM, or persistence runtime code. Opt in explicitly with `--with sqlite`, `--with https`, `--with d1`, and `--with protect` (enforcing mutual exclusions like `https` ↔ `sqlite` and backend requirements like `protect` → `sqlite | d1`).
- **Offline by default:** `network.enabled` defaults to `false` with strict `<meta http-equiv="Content-Security-Policy">` SHA-256 hashes computed for all inline executable scripts and styles.
- **User-owned portable & optionally encrypted data:** Stateful apps save SQLite binary data back into the standalone HTML file (**Self-Save**) using an immutable initial HTML template. Add `--with protect` for zero-dependency Web Crypto encryption (`PBKDF2-SHA-256` 600,000 iterations + `AES-256-GCM`) across local SQLite layers or Cloudflare D1 Zero-Knowledge E2EE.
- **Pure web standards & Agent-First:** ESM JavaScript, HTML5, native DOM APIs, Pure CSS, Vite, and ESLint. No frontend framework, CSS framework, ORM, or mandatory backend. Includes `AGENTS.md`, `docs/AGENTS.md`, and `llms.txt` contracts for AI coding agents.

---

## Prerequisites

- **Node.js `>= 24.0.0`** (ESM)
- **npm**
- **Google Chrome** or **Microsoft Edge** on Desktop for `file://` standalone verification (Primary tier)

---

## Quick Start

```bash
# 1a. Create a Stateless application (no SQLite / Worker / WASM)
npx htmlxl create my-calculator

# 1b. Or create a Stateful application with embedded SQLite Worker
npx htmlxl create my-notes --with sqlite

# 1c. Or create an encrypted offline SQLite app (Web Crypto PBKDF2 + AES-256-GCM)
npx htmlxl create my-vault --with sqlite protect

# 1d. Or create a single-file static HTTPS web app (outputs dist/index.html)
npx htmlxl create my-site --with https

# 1e. Or create a static HTTPS app with Cloudflare D1 (and optional Zero-Knowledge E2EE)
npx htmlxl create my-cloud-app --with https d1
npx htmlxl create my-cloud-vault --with https protect d1

cd my-notes
npm install
npm run dev       # Start localhost Vite dev server (127.0.0.1)
npm run build     # Build single standalone HTML into dist/
npm run validate  # Verify single-file invariants & CSP hashes
```

After `npm run build`, copy `dist/<App>.html` to a clean folder and open it directly via `file://` with network disabled. HTTP `npm run preview` is for quick inspection only and does **not** replace `file://` testing.

---

## CLI Reference

```text
npx htmlxl create [name] [--with <module> ...] [--template <name>]
npx htmlxl validate [dist-dir-or-html-file]
npx htmlxl --help
npx htmlxl --version
```

### Options & Rules
- `[name]`: Project folder name (must appear **before** any `--` flags). If omitted in an interactive terminal, the CLI prompts for a name; in non-interactive environments it exits non-zero. Existing non-empty directories are never overwritten.
- `--with <module ...>`: Space-separated official modules (stopping at the next `--` flag, automatically deduplicated; `D1` is normalized to `d1`).
  - Implemented in `v0.2.0`:
    - `sqlite`: Selects `profile: 'stateful'` and scaffolds `src/database/schema.sql` + `src/database/migrations/` (Dedicated Worker SQLite + Self-Save).
    - `https`: Configures single-file static hosting (`dist/index.html`), referrer/SEO metadata, `HtmlXL.https`, and Mixed Content blocking. **Mutually exclusive with `sqlite`** (`MODULE_CONFLICT`).
    - `d1`: Cloudflare Worker RPC adapter (`HtmlXL.d1`) over allowlisted HTTPS origins (zero API token embedding).
    - `protect`: Client-side Web Crypto encryption (`HtmlXL.protect`, `PBKDF2-SHA-256` 600k + KEK/DEK + `AES-256-GCM`). **Requires `sqlite` or `d1`** (`MODULE_DEPENDENCY_MISSING`).
  - Unimplemented post-MVP modules (`document`, `router`) fail explicitly with a non-zero exit code if requested (requesting `document` without `sqlite` also prints explicit dependency guidance).
- `--template <name>`: Starter boilerplate selector (default: `base`).
- `validate [target]`: Validates a `dist` directory (default `dist`) or a specific `.html` artifact for single-file invariants, `#htmlxl-manifest`, `#htmlxl-database`, `#htmlxl-licenses`, CSP script/style hashes, Mixed Content (`https`), encrypted envelope integrity (`protect`), and forbidden external requests/assets.

### Module Compatibility Matrix

| CLI Command | Profile | Allowed? | Notes |
|---|---|---|---|
| `npx htmlxl create app` | `stateless` | Yes | Core only (0 B SQLite / Worker / WASM / protect / d1) |
| `npx htmlxl create app --with sqlite` | `stateful` | Yes | Local offline SQLite Worker + Self-Save (`dist/<App>.html`) |
| `npx htmlxl create app --with sqlite protect` | `stateful` | Yes | 3-layer encrypted local SQLite + optional build-time `seed.sql` |
| `npx htmlxl create app --with https` | `stateless` | Yes | Static hosting (`dist/index.html`), referrer/SEO meta, Mixed Content guard |
| `npx htmlxl create app --with https d1` | `stateless` | Yes | Static hosting + Cloudflare Worker D1 RPC adapter |
| `npx htmlxl create app --with https protect d1` | `stateless` | Yes | Static hosting + Cloudflare D1 + Zero-Knowledge E2EE |
| `npx htmlxl create app --with https sqlite` | — | **Blocked** | `MODULE_CONFLICT`: static hosts cannot overwrite hosted HTML via Self-Save |
| `npx htmlxl create app --with protect` | — | **Blocked** | `MODULE_DEPENDENCY_MISSING`: `protect` requires `sqlite` or `d1` |

---

## Project Structure & Scripts

```text
my-app/
├── AGENTS.md                   # Entry point directing AI agents to directions/ & node_modules/htmlxl/docs/AGENTS.md
├── README.md                   # Build and file:// verification guide
├── package.json                # Exact pinned htmlxl, vite, and eslint devDependencies
├── vite.config.js              # Registers htmlxl(config) from 'htmlxl/vite'
├── eslint.config.js            # ESLint rules with readonly HtmlXL browser global
├── htmlxl.config.js            # App identity, profile, output, optional DB/persistence, network policy
├── .gitignore                  # Ignores node_modules/ and dist/
├── index.html                  # Single entry HTML with <main id="app"> and /src/main.js
├── directions/                 # Your product requirements (dev server blocks /directions/ with HTTP 403; never bundled)
├── src/
│   ├── main.js                 # Imports 'virtual:htmlxl/app' and calls await HtmlXL.start()
│   ├── styles/main.css         # Application CSS (inlined at build time)
│   ├── d1/                     # Created with --with d1
│   │   └── transport.js        # Starter Worker RPC transport helper
│   └── database/               # Created with --with sqlite (or schema reference with --with d1)
│       ├── schema.sql          # Latest SQLite / D1 schema
│       ├── seed.sql            # Optional initial seed (encrypted at build time with --with sqlite protect)
│       └── migrations/         # Sequential SQL upgrades (e.g. 0001-to-0002.sql)
└── dist/                       # Contains exactly one standalone <App>.html (or index.html with --with https)
```

Generated `npm` scripts:
- `npm run dev` — Starts Vite dev server on `127.0.0.1` (`directions/` blocked with `403`).
- `npm run build` — Bundles and validates `dist/<App>.html` (fails build on artifact policy violations).
- `npm run preview` — Previews `dist/` over local HTTP (does not substitute for `file://`).
- `npm run lint` — Runs `eslint .`.
- `npm run validate` — Runs `htmlxl validate dist`.

---

## Configuration (`htmlxl.config.js`)

```js
export default {
	app: {
		id: 'my-notes', // Stable app ID used for storage namespacing & overwrite protection
		name: 'My Notes',
		version: '0.1.0', // Optional; defaults to package.json version
	},
	profile: 'stateful', // Required: 'stateless' | 'stateful'
	modules: ['sqlite', 'protect'], // Official modules: 'sqlite' | 'https' | 'd1' | 'protect'
	output: {
		filename: 'MyNotes.html', // Safe .html basename inside dist/ (defaults to 'index.html' with 'https')
	},
	database: {
		// Stateful ('sqlite') only (forbidden on stateless)
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
		// schemaVersion: 1, // Optional explicit integer (otherwise inferred from migrations or 1)
	},
	persistence: {
		// Stateful ('sqlite') only (forbidden on stateless)
		autosave: true, // Periodic IndexedDB checkpoint snapshots
		checkpointIntervalMs: 60000, // Auto-checkpoint interval in ms (default 60s)
		autoSaveFile: false, // Optional: auto-write direct handle on checkpoint (default OFF)
	},
	// https: { // When 'https' module is enabled (mutually exclusive with 'sqlite')
	// 	referrer: 'strict-origin-when-cross-origin', // Default (or 'no-referrer')
	// 	meta: { description: 'Single-file HTTPS app', canonical: 'https://example.com/' },
	// },
	// d1: { // When 'd1' module is enabled (requires network.enabled: true + allowedOrigins)
	// 	timeoutMs: 15000,
	// },
	// protect: { // When 'protect' module is enabled (requires 'sqlite' or 'd1')
	// 	mode: 'optional', // 'optional' (default) | 'required'
	// 	autoLockMinutes: 0, // Default 0 (disabled); positive number enables idle auto-lock
	// 	seed: './src/database/seed.sql', // Optional (sqlite + protect): executed & encrypted at build time
	// },
	network: {
		enabled: false, // Default offline: enforces connect-src 'none' in CSP
		// allowedOrigins: ['https://api.example.workers.dev'], // Bare HTTPS origins only when enabled: true
	},
};
```

> Unknown configuration fields, incompatible module combinations (`https` + `sqlite`), missing backends (`protect` without `sqlite`/`d1`), and secret-like keys (`passphrase`, `apiToken`, `secret`, `accountId`, etc.) fail build/startup validation with `CONFIG_INVALID` / `MODULE_CONFLICT` / `MODULE_DEPENDENCY_MISSING`. Pass build-time seed passphrases strictly via the `HTMLXL_PROTECT_PASSPHRASE` environment variable.

---

## Building Apps with `HtmlXL`

### Core Lifecycle (`stateless` & `stateful`)

Import `'virtual:htmlxl/app'` once in `src/main.js` to register the frozen global `HtmlXL` runtime object:

```js
import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount(app) {
		const root = document.getElementById('app');
		root.textContent = `${app.info.appName} v${app.info.appVersion} (${app.info.profile})`;
	},
});
```

Key Core API members:
- `HtmlXL.info` — `{ appId, appName, appVersion, frameworkVersion, formatVersion, profile }`
- `HtmlXL.config` — Normalized, frozen configuration
- `HtmlXL.status` — `'CREATED' | 'INITIALIZING' | 'RUNNING' | 'DISPOSING' | 'DISPOSED' | 'FAILED'`
- `HtmlXL.capabilities` — Detected browser capabilities for the configured profile
- `HtmlXL.hasModule(id)` — Checks `'sqlite'`, `'storage'`, `'https'`, `'d1'`, or `'protect'`
- `HtmlXL.events` — Standard `EventTarget` emitting `app:*`, `storage:*`, `d1:*`, and `protect:*` events
- `await HtmlXL.start({ mount })` / `await HtmlXL.dispose()` — Safe lifecycle with automatic reverse rollback if initialization or `mount()` fails

### SQLite Database (`HtmlXL.db`)

Available when `profile === 'stateful'` (`--with sqlite`). Queries execute sequentially (FIFO) inside a Dedicated Web Worker:

```js
// Read queries (PRAGMA query_only = ON)
const notes = await HtmlXL.db.all(
	'SELECT id, title FROM notes WHERE archived = ? ORDER BY updated_at DESC',
	[0],
);
const single = await HtmlXL.db.get('SELECT * FROM notes WHERE id = ?', ['n-1']);
const total = await HtmlXL.db.scalar('SELECT COUNT(*) FROM notes');

// Immediate write
const res = await HtmlXL.db.run(
	'INSERT INTO notes(id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
	['n-1', 'Hello', 'Offline SQLite', now, now],
);

// Atomic batch transaction (rolls back all statements if any step fails)
await HtmlXL.db.transaction([
	{ sql: 'INSERT INTO tags(name) VALUES (?)', params: ['local'] },
	{ sql: 'UPDATE notes SET updated_at = ? WHERE id = ?', params: [now, 'n-1'] },
]);
```

Enforced SQLite contracts:
- **Single-statement & parameterized binding:** Positional arrays (`?`) or named parameter objects (`{ ':id': 1 }`). Supports `null`, finite `number`, `bigint` (lossless 64-bit integers), `string`, and `Uint8Array` (`BLOB`). Rejects `undefined`, `NaN`, `Infinity`, and multi-statement strings.
- **No user DDL / PRAGMA / TX control at runtime:** `CREATE`, `ALTER`, `DROP`, `PRAGMA`, `ATTACH`, `VACUUM`, `BEGIN`, `COMMIT`, `ROLLBACK` are blocked in runtime queries (manage schema via `schema.sql` and `migrations/`).
- **System metadata guard & timeout protection:** Direct reads and writes to `__htmlxl_*` tables are blocked (with session `TEMP TRIGGER` guards on `main.__htmlxl_meta`), and timed-out queries terminate the hung Dedicated Worker (`WORKER_TERMINATED`).
- **Foreign keys:** `PRAGMA foreign_keys = ON` is active on init and re-asserted after binary exports.

### Persistence, Self-Save, Backup & Recovery (`HtmlXL.storage`)

Available when `profile === 'stateful'`:

```js
// 1. Stage deferred edits to browser Draft storage (LS -> IDB fallback) before SQLite commit
await HtmlXL.storage.stage({
	key: 'note:n-1:edit',
	replaceable: true, // Safely coalesces pending edits sharing the same key
	sql: 'UPDATE notes SET content = ? WHERE id = ?',
	params: ['Updated draft text', 'n-1'],
});

// 2. Commit pending Drafts to SQLite & snapshot to IndexedDB (up to 2 valid SHA-256 snapshots kept)
await HtmlXL.storage.checkpoint();

// 3. Save standalone HTML (invoke directly inside a click handler — zero preceding await!)
saveBtn.addEventListener('click', () => {
	HtmlXL.storage.save().then((result) => {
		// result.status: 'saved' | 'download-requested' | 'cancelled'
		console.log(result);
	});
});

// 4. Other storage operations
await HtmlXL.storage.saveAs(); // Choose new target .html handle
await HtmlXL.storage.download(); // Explicit HTML download copy ('download-requested')
await HtmlXL.storage.backup(); // Standalone HTML marked data-backup="true"
await HtmlXL.storage.import(file); // Non-executing data extraction (defaults to mode: 'independent')
HtmlXL.storage.getStatus(); // { draft, database, checkpoint, file, storageMode, documentId, lineageId, revisions }
HtmlXL.storage.configure({ autosave: true, checkpointIntervalMs: 300000, autoSaveFile: false });
```

> **Transient User Activation Rule:** Always invoke `HtmlXL.storage.save()` or `saveAs()` synchronously inside a button `'click'` listener without an earlier `await` so browsers allow `showSaveFilePicker`. Pressing Cancel returns `{ status: 'cancelled', method: 'direct' }` (not an error) and never forces an unwanted download.

### Schema Migrations (`src/database/migrations/`)

Keep `src/database/schema.sql` matching your latest schema for brand-new documents, and place sequential upgrade scripts inside `src/database/migrations/`:

- Example filenames: `0001-to-0002.sql`, `0002-to-0003.sql`.
- On opening an older embedded HTML document (`PRAGMA user_version < schemaVersion`), HtmlXL preserves a pre-migration snapshot in `IndexedDB` and applies each step atomically inside `BEGIN IMMEDIATE ... COMMIT` with integrity and foreign-key verification.
- Opening a document from a newer future schema (`user_version > schemaVersion`) or with a missing migration step pauses writes (`schema-migration-blocked`) without auto-downgrading or losing data.

### Static HTTPS Hosting (`HtmlXL.https`)

Available with `--with https`. Tailors single-file output for static HTTPS hosts (Cloudflare Pages, Netlify, Vercel, GitHub Pages) while preserving strict CSP and offline-by-default network rules:

```js
const env = HtmlXL.https.getInfo();
// { protocol: 'https:', origin: 'https://...', isHttps: true, isLocalhost: false, isFile: false, isSecureContext: true }
```

- **Default `dist/index.html`:** Emits a single self-contained `dist/index.html` with `<meta name="referrer">`, `upgrade-insecure-requests` in CSP, and HTML-escaped SEO / Open Graph `<meta>` tags from `https.meta`.
- **Mixed Content & Manifest Guard:** Build and `htmlxl validate` reject insecure `http://` and protocol-relative `//` URLs as well as external `<link rel="manifest">` files.
- **No forced host lock-in:** Adding HTTP security header files (`_headers` or `vercel.json` for HSTS / `frame-ancestors` / `X-Content-Type-Options`) is optional and left to the app owner (examples in [`docs/api/https.md`](docs/api/https.md)).
- **Mutually exclusive with `sqlite`:** Static hosts cannot overwrite a hosted `.html` file via Self-Save; combine with `d1` (`--with https d1` or `--with https protect d1`) for hosted persistence.

### Cloudflare D1 Adapter (`HtmlXL.d1`)

Available with `--with d1` (or `--with https d1`, `--with https protect d1`). Connects the browser to a **user-owned Cloudflare Worker** backed by D1 without ever sending raw SQL or embedding Cloudflare API tokens:

```js
import { createD1Transport } from './d1/transport.js';

// Configure transport (prefer HttpOnly; Secure; SameSite=Strict cookies over browser storage tokens)
HtmlXL.d1.configure({
	transport: createD1Transport({
		endpoint: 'https://api.example.workers.dev/d1',
		credentials: 'include',
	}),
});

// Invoke named Worker domain actions (spaces, semicolons, and raw SQL keywords are rejected)
const { data } = await HtmlXL.d1.invoke('notes.list', { limit: 20 }, { mode: 'read' });

// Atomic Worker batch (mapped to env.DB.batch(...) on your Worker)
await HtmlXL.d1.batch([
	{ action: 'notes.upsert', payload: { id: 'n-1', title: 'Hello' } },
	{ action: 'audit.log', payload: { action: 'upsert', id: 'n-1' } },
]);

HtmlXL.d1.getStatus(); // { configured, networkEnabled, allowedOrigins, busy, pendingCount, timeoutMs, lastError }
```

- **Network & Secret Guards:** Requires `network.enabled: true` and bare `https://` Worker origin(s) in `network.allowedOrigins`. Rejects `api.cloudflare.com/client/v4/accounts/...` URLs and secret-like config keys at build/validate/transport time.
- **Honest Write Timeouts:** Read (`mode: 'read'`) timeouts throw `D1_TIMEOUT`; mutating write (`mode: 'write'`) or `batch()` timeouts/drops throw **`D1_UNCERTAIN_WRITE`** (zero silent auto-retry) because the Worker may have already committed to D1.
- **Client-only scaffold:** Worker server code is optional and lives outside `src/` (e.g. `worker/index.js`) so Vite never bundles server code into `dist/index.html`. See [`docs/api/d1.md`](docs/api/d1.md) and [`docs/recipes/static-https-d1-worker.md`](docs/recipes/static-https-d1-worker.md).

### Client-Side Encryption (`HtmlXL.protect`)

Available with `--with sqlite protect` or `--with https protect d1`. Built strictly on browser **Web Crypto (`crypto.subtle`)** with zero third-party crypto dependencies:

- **Cryptography:** `PBKDF2-SHA-256` (`600,000` default iterations; `100,000–5,000,000` enforced unlock bounds, 16-byte+ salt) derives a 256-bit KEK that wraps a random 256-bit DEK; payloads are encrypted with `AES-256-GCM` (fresh 12-byte IV + AAD binding `{ appId, scopeId, purpose, rawHeaderJson }`) in the `HXLENC\x01` binary envelope. Fails closed (`PROTECT_CRYPTO_UNAVAILABLE`) if Web Crypto is unavailable.
- **Local `sqlite + protect` (3-layer zero plaintext):** Encrypts the embedded `#htmlxl-database` block (`data-encrypted="true"`), `IndexedDB` checkpoint snapshots (`HXLENC-SNAP-1`), and browser Drafts (`HXLENC-DRAFT-1`, rejecting plaintext draft downgrades). Defers `HtmlXL.start({ mount })` until unlocked, supports idle auto-lock (default `autoLockMinutes: 0`), rotates to a brand-new DEK + `keyEpoch` on `changePassphrase()`, detects `keyEpoch` crash conflicts, supports encrypted `HtmlXL.storage.import(file, { passphrase })`, and warns honestly about pre-existing plaintext disk files when enabling in `mode: 'optional'`.
- **Build-Time Encrypted Seed (`protect.seed`):** Configure `protect.seed: './src/database/seed.sql'` and pass the initial passphrase via environment variable so `seed.sql` is validated, executed, and encrypted at build time with zero plaintext or passphrase leakage in `dist/<App>.html`:
  ```bash
  # PowerShell: $env:HTMLXL_PROTECT_PASSPHRASE="initial-buyer-passphrase"; npm run build
  HTMLXL_PROTECT_PASSPHRASE="initial-buyer-passphrase" npm run build
  ```
- **Hosted `d1 + protect` (Zero-Knowledge E2EE):** Blocks D1 calls with `PROTECT_LOCKED` until unlocked (except `{ protected: false }` for authenticated key-bundle bootstrap):
  ```js
  // Fetch the authenticated user's wrapped keyBundle while locked, then unlock client-side
  const { data } = await HtmlXL.d1.invoke('vault.getKeyBundle', {}, { mode: 'read', protected: false });
  await HtmlXL.protect.unlockWithKeyBundle(data.keyBundle, userPassphrase);

  // Encrypt before sending to D1; decrypt only inside the browser
  const ciphertext = await HtmlXL.protect.encryptData({ title: 'Private' }, { scopeId: 'notes' });
  await HtmlXL.d1.invoke('notes.upsert', { id: 'n-1', ciphertext }, { mode: 'write' });
  const plain = await HtmlXL.protect.decryptData(ciphertext, { scopeId: 'notes' });

  // Rotate passphrase & DEK, or lock immediately (wipes keys & terminates SQLite Worker)
  await HtmlXL.protect.changePassphrase(oldPass, newPass);
  await HtmlXL.protect.lock();
  ```

See [`docs/api/protect.md`](docs/api/protect.md) and [`docs/recipes/protected-vault.md`](docs/recipes/protected-vault.md).

---

## Headless System UI (`htmlxl/system-ui`)

Optional, **unstyled-by-default** accessible native-DOM UI components powered strictly by public `HtmlXL` APIs and events. Import only what you need, or opt into scoped styling with `import 'htmlxl/system-ui/basic.css'`.

```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css'; // Optional scoped styling (:where selectors, no global resets)
import {
	mountBackupControls,
	mountProtectGate,
	mountProtectSettings,
	mountRecoveryControls,
	mountSaveControls,
	mountSaveStatus,
	mountStorageSettings,
	mountSystemError,
} from 'htmlxl/system-ui';

// Mount protect gate, recovery & error UI BEFORE HtmlXL.start() so startup locks/conflicts never deadlock
mountProtectGate(document.getElementById('protect-gate-host')); // When using --with protect
mountRecoveryControls(document.getElementById('recovery-host'));
mountSystemError(document.getElementById('error-host'));

await HtmlXL.start({
	mount() {
		mountSaveControls(document.getElementById('save-controls'));
		mountSaveStatus(document.getElementById('save-status'));
		mountStorageSettings(document.getElementById('storage-settings'));
		mountBackupControls(document.getElementById('backup-controls'));
		mountProtectSettings(document.getElementById('protect-settings')); // When using --with protect
	},
});
```

- All components return `{ element, update(), dispose() }` (mounting twice on the same host without `dispose()` throws).
- **`mountProtectGate(root, { getKeyBundle?, onUnlock?, onSetup?, messages? })`** handles locked / `needs-setup` states before `HtmlXL.start()` (enforcing 8+ character passphrases, confirmation match, mandatory irreversible-loss checkbox, and immediate password input clearing).
- **`mountProtectSettings(root, { messages? })`** provides Lock Now, Enable/Disable (in `optional` mode), Change Passphrase (DEK rotation), and Auto-Lock timeout controls.
- **`mountSystemError(root, { messages? })`** listens to `app:error`, `storage:error`, and `d1:error`, redacting raw SQL from error summaries.
- Localize labels cleanly via `options.messages` dictionary overrides (see `DEFAULT_MESSAGES`) without external i18n dependencies.
- Customize styling directly against `data-hxl-component`, `data-hxl-part`, and `data-hxl-state` attributes, or override `basic.css` CSS variables (`--hxl-ui-bg`, `--hxl-ui-text`, `--hxl-ui-border`, `--hxl-ui-accent`, `--hxl-ui-danger`, `--hxl-ui-radius`, `--hxl-ui-gap`).

---

## Save Status Honesty

HtmlXL strictly separates in-browser durability from physical file writes on disk:

| Stage | API | What Actually Happened | Drafts Cleared? |
|---|---|---|---|
| **Draft Saved** | `storage.stage()` | Saved to `localStorage` (or `IndexedDB` fallback); not yet in SQLite | No |
| **Checkpoint Complete** | `db.run()` / `storage.checkpoint()` | Committed to Worker SQLite + SHA-256 snapshot in `IndexedDB` | Applied entries cleaned after IDB commit |
| **File Saved (`'saved'`)** | `storage.save()` / `saveAs()` | Direct File System Access write & `writable.close()` confirmed | Yes |
| **Download Requested** | `storage.download()` (or fallback) | Browser download triggered; disk destination/completion unconfirmed | **No** (recovery Drafts kept) |

---

## Security Model

### Enforced by HtmlXL
- **SQL & XSS Guardrails:** Single-statement SQL enforcement, `__htmlxl_*` read/write blocking, Worker termination on runaway query timeouts, and scaffolded consumer ESLint security rules blocking `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`, `eval`/`new Function`, `javascript:` URLs, and SQL template-literal interpolation.
- **Strict Single-HTML CSP & Integrity:** Offline default (`connect-src 'none'`), exact SHA-256 hashes for inline scripts/styles (`upgrade-insecure-requests` on `--with https`), HTML5 `</script>` & `<!--` escaping, immutable initial HTML template capture, private internal module bridges (no global `Symbol.for` backdoors), and non-executing `storage.import()` verifying app schema `TRIGGER`/`VIEW` integrity and size limits.
- **Authenticated Encryption (`--with protect`):** Zero-dependency Web Crypto (`PBKDF2-SHA-256` 600k default / `100k–5M` unlock bounds + `AES-256-GCM` + AAD), 3-layer encryption (`#htmlxl-database`, `IndexedDB` snapshots, and Drafts) with plaintext draft downgrade rejection and full DEK rotation on passphrase changes.

### Deployment & App-Author Responsibilities

| Environment | Key Threat Boundary | Recommended Practice |
|---|---|---|
| **Local (`file://`)** | Chrome/Edge share `localStorage` and `IndexedDB` across all `file://` files; plaintext HTML files are readable on disk. | Enable `--with sqlite protect` for sensitive data, render DB values via `textContent` (or a vetted sanitizer for rich text), and clear decrypted DOM nodes on the `protect:locked` event. |
| **Static Hosting (`https://`)** | `<meta>` CSP cannot set `frame-ancestors` or HSTS; shared-origin subpaths (e.g. `user.github.io/app1` & `/app2`) share browser storage; remote D1 Worker is a multi-user boundary. | Deploy on a **dedicated subdomain**, configure optional host HTTP headers (`frame-ancestors 'none'`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`), and enforce session auth (prefer `HttpOnly; Secure; SameSite=Strict` cookies), `Origin`/`Content-Type` CSRF checks, `.bind()` SQL parameters, tenant `user_id` isolation, and rate limiting in your Cloudflare Worker. |

See [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md), [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md), [`docs/api/https.md`](docs/api/https.md), [`docs/api/protect.md`](docs/api/protect.md), and [`docs/recipes/static-https-d1-worker.md`](docs/recipes/static-https-d1-worker.md) for complete checklists.

---

## Offline `file://` Verification

1. Run `npm run build` and `npm run validate`.
2. Copy `dist/<App>.html` into an isolated folder outside your project workspace.
3. Stop any running dev or preview server.
4. Open the copied `.html` file directly via `file://` in Chrome or Edge with DevTools **Network → Offline** checked.
5. Verify zero console exceptions, zero CSP violations, and zero external requests.
6. For `stateful` apps, edit records, save the `.html` file, copy only that saved `.html` file to a clean browser profile (with empty `localStorage`/`IndexedDB`), open it offline, and confirm all data loads identically.

---

## Package Subpath Exports

| Import Path | Role |
|---|---|
| `htmlxl/vite` | `htmlxl(config)` Vite plugin, HTML composer, and static artifact validator |
| `htmlxl/system-ui` | Optional Headless System UI mount functions & `DEFAULT_MESSAGES` |
| `htmlxl/system-ui/basic.css` | Optional `:where(...)`-scoped minimal stylesheet |
| `htmlxl` | Core runtime module (`runtime/core`) |
| `htmlxl/sqlite` | Dedicated Worker SQLite runtime module (`runtime/sqlite`) |
| `htmlxl/persistence` | Persistence, Self-Save, Recovery, Backup & Migration module (`runtime/selfsave`) |
| `htmlxl/filesystem` | File System Access writer & target validation (`runtime/filesystem`) |
| `htmlxl/https` | Static HTTPS hosting runtime module (`runtime/https`) |
| `htmlxl/d1` | Cloudflare Worker D1 RPC adapter module (`runtime/d1`) |
| `htmlxl/protect` | Zero-dependency Web Crypto encryption module (`runtime/protect`) |

*(Note: Application entrypoints normally import `'virtual:htmlxl/app'` provided by `htmlxl/vite` rather than assembling runtime modules manually.)*

---

## Reference Showcase Examples

- [`examples/calculator/`](examples/calculator/) — **Stateless** offline calculator (`Calculator.html`, ~`22.84 kB`, zero SQLite/Worker/WASM, inlined Pure CSS + SVG asset, strict SHA-256 CSP blocking `fetch()`).
- [`examples/notes/`](examples/notes/) — **Stateful** offline notes app (`Notes.html`, ~`1.07 MB`, Dedicated Worker `sql.js` inline WASM, Draft/Checkpoint persistence, Self-Save, Chrome ↔ Edge clean-profile portability, and 10 consecutive Self-Save cycles with `0 B` growth delta).

---

## Supported Platforms & Limitations

| Tier | Environment | Status in `v0.2.0` |
|---|---|---|
| Primary | Windows 11 Desktop — Google Chrome (`159`), Microsoft Edge (`159`) via offline `file://` & local HTTP | Verified in automated headless CDP tests (`stateless`, `sqlite`, `https`, `sqlite + protect`, `https + protect + d1`); interactive OS `showSaveFilePicker` dialog click requires manual confirmation |
| Secondary | macOS / Linux Desktop (Chrome, Edge, Firefox, Safari), Android (Chrome, Samsung Internet) | Not verified in `v0.2.0` |
| Best Effort | iOS / iPadOS Safari and other modern browsers | Not verified; download fallback only where FSA is unavailable |
| Unsupported | In-app WebViews, IE / legacy browsers without ESM, Dedicated Worker, or WebAssembly | Not supported |

Important boundaries (see [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md)):
- Chrome/Edge treat all `file://` URLs as a single shared origin for `localStorage` and `IndexedDB`; HtmlXL isolates data via `htmlxl:{appId}:{documentId}:...` keys and lineage metadata.
- Without `--with protect`, local Drafts, IndexedDB snapshots, and embedded HTML SQLite binaries are **plaintext**. Enable `--with sqlite protect` (or `--with https protect d1`) for client-side Web Crypto encryption; forgotten passphrases cannot be recovered.
- Under sudden hard process kills, completed `IndexedDB` transactions are significantly more durable than lazily-flushed `localStorage`.

---

## Documentation

- [`llms.txt`](llms.txt) — Documentation index for humans & AI tools
- [`docs/AGENTS.md`](docs/AGENTS.md) — Consumer AI agent contract
- [`docs/QUICK_START.md`](docs/QUICK_START.md) — Creating, building, and verifying apps
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Runtime, Worker, and Self-Save architecture
- [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) — Standards, safety rules, and conventions
- [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md) — Application directory layout
- [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) — Complete `htmlxl.config.js` reference
- [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) — Platform limits, `file://` realities, and security scope
- API Docs: [`core`](docs/api/core.md) · [`sqlite`](docs/api/sqlite.md) · [`storage`](docs/api/storage.md) · [`https`](docs/api/https.md) · [`d1`](docs/api/d1.md) · [`protect`](docs/api/protect.md) · [`system-ui`](docs/api/system-ui.md) · [`events-errors`](docs/api/events-errors.md)
- Recipes: [`offline-calculator`](docs/recipes/offline-calculator.md) · [`stateful-notes`](docs/recipes/stateful-notes.md) · [`protected-vault`](docs/recipes/protected-vault.md) · [`static-https-d1-worker`](docs/recipes/static-https-d1-worker.md)
- Release History: [`CHANGELOG.md`](CHANGELOG.md)

---

## License & Third-Party Notices

HtmlXL is licensed under the **[MIT License](LICENSE)** (`Copyright (c) 2026 1004XL`). Applications you build with HtmlXL remain your own; standalone stateful HTML artifacts preserve required HtmlXL and third-party notices (`sql.js` MIT License / SQLite Public Domain) inside a non-executing `<script id="htmlxl-licenses" type="text/plain">` block across Self-Save cycles.
