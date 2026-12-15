# Architecture

HtmlXL separates build tooling, core lifecycle, optional SQLite persistence, and optional Headless System UI into strict layers.

## 1. Build-Time Static Composition (`htmlxl/vite`)

`vite.config.js` registers the `htmlxl(config)` Vite plugin:

1. Validates `htmlxl.config.js` and resolves static module requirements (`stateless` vs `stateful`).
2. Generates the virtual module `virtual:htmlxl/app` importing **only** selected runtime modules and registering `globalThis.HtmlXL`.
3. Bundles all JS, CSS, static assets (data URLs), and (for `stateful`) the inline Dedicated Worker (`?worker&inline`) containing `sql.js` inline WASM.
4. Composes one standalone HTML file containing:
   - Strict `<meta http-equiv="Content-Security-Policy">` with SHA-256 hashes of all executable inline scripts and inline styles.
   - `<script id="htmlxl-manifest" type="application/json">` (runtime manifest).
   - For `stateful` only: `<script id="htmlxl-database" type="application/octet-stream" data-format="sqlite3" data-encoding="base64" data-state="new">`, `<script id="htmlxl-licenses" type="text/plain">`, and a trailing classic capture script that records the immutable initial HTML template before module code mutates the live DOM.
5. Runs `validateArtifactHtml` before emitting the final `.html` file.

## 2. Core Runtime (`runtime/core/`)

Core has zero imports of optional modules (`sqlite`, `draft`, `checkpoint`, `selfsave`, `filesystem`, `recovery`, `backup`, `migration`, `https`, `d1`, `protect`, `system-ui`), `sql.js`, `vite`, or `node:*`. Stateless builds ship Core + your application code only. Core resolves module dependencies (`requires` and `requiresAny`), enforces symmetric conflict checks (such as `https` ↔ `sqlite`), and provides a generic deferred-mount hook used when `protect` starts locked.

## 3. SQLite Dedicated Worker (`runtime/sqlite/`)

On `stateful` apps, `sql.js` runs strictly inside a Dedicated Web Worker (no Main Thread fallback):
- Single active database per application session.
- Strict FIFO sequential command queue.
- Read APIs (`all`, `get`, `scalar`) enforce single-statement inspection and `PRAGMA query_only = ON`.
- Write APIs (`run`, `transaction`) block DDL/PRAGMA/transaction-control and protect `main.__htmlxl_meta` via session `TEMP TRIGGER` guards.
- `PRAGMA foreign_keys = ON` is enabled on init and re-asserted after `export()`.

## 4. Persistence & Self-Save Boundaries

- **Draft:** Ordered operation journal persisted to `localStorage` (one-way fallback to `IndexedDB` on quota/availability failure).
- **Checkpoint:** Applies deferred staged operations inside a single SQLite transaction, exports a consistent binary snapshot, computes SHA-256, and stores up to 2 valid snapshots in `IndexedDB`.
- **Self-Save:** Replaces only the `#htmlxl-database` slot inside the immutable initial HTML template (never serializing live DOM) and writes via File System Access API (`save`/`saveAs`) or triggers a browser download (`download`).
- **Recovery & Concurrency:** Detects lineage divergence, same-revision snapshot conflicts, backup HTML isolation, SHA-256 corruption fallback, Web Locks multi-tab read-only degradation, 1x Worker crash recovery, and sequential SQL schema migrations.

## 5. Optional Hosted & Encryption Modules (`https`, `d1`, `protect`)

- **`https` (`runtime/https/`):** Configures single-file static hosting (`dist/index.html`), `<meta name="referrer">` and escaped SEO/OG tags, runtime protocol inspection (`HtmlXL.https.getInfo()`), and Mixed Content blocking. Mutually exclusive with `sqlite`.
- **`d1` (`runtime/d1/`):** Action-based RPC adapter (`HtmlXL.d1.invoke` / `batch`) communicating with a user-owned Cloudflare Worker backed by D1, enforcing explicit `network.allowedOrigins`, timeout/uncertain-write semantics (`D1_UNCERTAIN_WRITE`), and blocking Cloudflare REST API token leaks.
- **`protect` (`runtime/protect/`):** Zero-dependency Web Crypto encryption (`PBKDF2-SHA-256` 600,000 iterations + KEK/DEK wrapping + `AES-256-GCM`, `HXLENC\x01`). With `sqlite`, encrypts all 3 storage layers (embedded HTML DB, IndexedDB checkpoints, browser Drafts) and supports build-time `seed.sql` encryption and DEK rotation. With `d1`, guards requests while locked and provides `encryptData`/`decryptData` for Zero-Knowledge E2EE.
