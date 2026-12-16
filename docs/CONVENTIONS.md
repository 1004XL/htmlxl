# Conventions

## Hard Requirements (Enforced Technically)
- **Single standalone HTML output:** No external JS chunks, CSS files, fonts, WASM files, or source maps in `dist/`.
- **Explicit profile and modules:** Stateless apps cannot declare `database` or `persistence` config and must produce zero SQLite/WASM/Worker code in `dist/`.
- **Offline by default:** `network.enabled` defaults to `false`; enabling network requires explicit bare HTTPS origins without wildcards in `network.allowedOrigins`.
- **SQL safety:** Single SQL statement per call, parameterized bindings only (SQL template interpolation flagged by ESLint), no user DDL/PRAGMA/transaction control, no direct reads or writes to `__htmlxl_*` tables, and Worker termination on query timeout.
- **XSS & DOM safety:** Consumer `eslint.config.js` bans `eval`, `new Function`, `javascript:` URLs, `innerHTML`/`outerHTML` assignment, `insertAdjacentHTML`, and `document.write`/`writeln`. Built artifacts enforce strict SHA-256 CSP and immutable initial HTML source capture.
- **Persistence honesty:** `db.run()` commits to SQLite only; `download()` emits `'download-requested'` only; only confirmed `writable.close()` emits `'saved'`.

## Development Conventions
- Write standard ESM JavaScript, native DOM, and Pure CSS.
- Render untrusted text, filenames, and error summaries with `textContent` (never unvalidated `innerHTML`).
- Import static assets (SVG/PNG/fonts) through Vite module/CSS imports so they are inlined automatically; do not use `public/` or runtime string paths.
- Keep `src/database/schema.sql` as the latest schema for fresh installs and put incremental upgrades in `src/database/migrations/0001-to-0002.sql`, `0002-to-0003.sql`, etc.
- Use `HtmlXL.storage.stage()` for buffered edits and `HtmlXL.db.run()` / `transaction()` for immediate SQL writes.
- Do not add inline event handlers (`onclick="..."`) or runtime `<style>` injection that violate strict CSP hashes.

## Developer Preferences (Your Choice)
- Organize `src/` subfolders (`components/`, `views/`, `services/`, `utils/`, `assets/`) however suits your product.
- Design your application UI freely; optional `htmlxl/system-ui` components are unstyled by default and fully customizable via `[data-hxl-component]` / `[data-hxl-part]` / `[data-hxl-state]` selectors.
