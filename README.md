[English](README.md) | [한국어 (Korean)](README_KR.md)

# HtmlXL

> **Build software. Ship one HTML.**
> **Your software. Your data. One file.**

An opinionated, modular, agent-first framework for building self-contained standalone HTML applications with optional portable SQLite persistence — by **1004XL**.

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
  - [Optional Modules: `https`, `d1` & `protect`](#optional-modules-https-d1--protect)
- [Headless System UI (`htmlxl/system-ui`)](#headless-system-ui-htmlxlsystem-ui)
- [Save Status Honesty](#save-status-honesty)
- [Offline `file://` Verification](#offline-file-verification)
- [Package Subpath Exports](#package-subpath-exports)
- [Reference Showcase Examples](#reference-showcase-examples)
- [Supported Platforms & Limitations](#supported-platforms--limitations)
- [Documentation](#documentation)
- [License & Third-Party Notices](#license--third-party-notices)

---

## Core Principles

- **Single HTML output:** Vite bundles your entire application (ESM JavaScript, CSS, images/SVGs, and optional SQLite Dedicated Worker + inline WASM) into one standalone `.html` file (`dist/<App>.html`) with zero external asset files or CDN requests.
- **Explicit modular profiles:** `stateless` builds include Core only—zero SQLite, Worker, WASM, or persistence runtime code. `stateful` apps explicitly opt into `--with sqlite` to run `sql.js` (`3.54.1`) inside a Dedicated Web Worker (no Main Thread SQLite fallback).
- **Offline by default:** `network.enabled` defaults to `false` with strict `<meta http-equiv="Content-Security-Policy">` SHA-256 hashes computed for all inline executable scripts and styles.
- **User-owned portable data:** Stateful apps save SQLite binary data back into the standalone HTML file (**Self-Save**) while preserving an immutable initial HTML template captured before app code mutates the live DOM.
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

# 1d. Or create a static HTTPS app with Cloudflare D1 + Zero-Knowledge E2EE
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
- `validate [target]`: Validates a `dist` directory (default `dist`) or a specific `.html` artifact for single-file invariants, `#htmlxl-manifest`, `#htmlxl-database`, `#htmlxl-licenses`, CSP script/style hashes, and forbidden external requests/assets.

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
│   └── database/               # Created only with --with sqlite
│       ├── schema.sql          # Latest SQLite schema for new HTML documents
│       └── migrations/         # Sequential SQL upgrades (e.g. 0001-to-0002.sql)
└── dist/                       # Contains exactly one standalone <App>.html after npm run build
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
	modules: ['sqlite'], // Optional on stateful: ['sqlite']; forbidden on stateless
	output: {
		filename: 'MyNotes.html', // Safe .html basename inside dist/
	},
	database: {
		// Stateful only (forbidden on stateless)
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
		// schemaVersion: 1, // Optional explicit integer (otherwise inferred from migrations or 1)
	},
	persistence: {
		// Stateful only (forbidden on stateless)
		autosave: true, // Periodic IndexedDB checkpoint snapshots
		checkpointIntervalMs: 60000, // Auto-checkpoint interval in ms (default 60s)
		autoSaveFile: false, // Optional: auto-write direct handle on checkpoint (default OFF)
	},
	network: {
		enabled: false, // Default offline: enforces connect-src 'none' in CSP
		// allowedOrigins: ['https://api.example.com'], // Bare HTTPS origins only when enabled: true
	},
};
```

> Unknown configuration fields fail build/startup validation with `CONFIG_INVALID`. `database` and `persistence` fields are forbidden when `profile` is `'stateless'`.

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
- `HtmlXL.status` — `'IDLE' | 'INITIALIZING' | 'RUNNING' | 'DISPOSING' | 'DISPOSED' | 'ERROR'`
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
- **System metadata guard:** `main.__htmlxl_meta` is protected by session `TEMP TRIGGER` guards.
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

### Optional Modules: `https`, `d1` & `protect`

- **Static HTTPS Hosting (`--with https`):** Emits `dist/index.html`, adds `<meta name="referrer">` and escaped SEO/OG metadata, exposes `HtmlXL.https.getInfo()`, and blocks Mixed Content (`http://`) at build/validate time. Mutually exclusive with `sqlite`. See [`docs/api/https.md`](docs/api/https.md).
- **Cloudflare D1 Adapter (`--with https d1` or `--with d1`):** Connects via named RPC actions (`HtmlXL.d1.invoke()`, `batch()`) to a user-owned Cloudflare Worker backed by D1, enforcing `network.allowedOrigins`, explicit `D1_UNCERTAIN_WRITE` timeout handling, and zero Cloudflare REST API token leaks. See [`docs/api/d1.md`](docs/api/d1.md).
- **Client-Side Encryption (`--with sqlite protect` or `--with https protect d1`):** Zero-dependency Web Crypto (`PBKDF2-SHA-256` 600,000 iterations + KEK/DEK wrapping + `AES-256-GCM`, `HXLENC\x01`). Encrypts all 3 local SQLite layers (embedded HTML DB, IndexedDB checkpoints, browser Drafts) plus optional build-time `database.seed` (`seed.sql` via `HTMLXL_PROTECT_PASSPHRASE`), rotates DEKs on `changePassphrase()`, and provides `encryptData()` / `decryptData()` for Zero-Knowledge E2EE over D1. See [`docs/api/protect.md`](docs/api/protect.md).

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
