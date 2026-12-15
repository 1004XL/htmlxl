# Changelog

All notable changes to HtmlXL are documented in this file.

## [0.2.0] — 2026-12-15

### Added
- **Module Dependency & Conflict Engine (`runtime/core/modules.js`, CLI & Vite):** Added `requiresAny` OR-dependencies (`protect` requires `sqlite` or `d1`), symmetric mutual-exclusion `conflicts` (`https` ↔ `sqlite` raises `MODULE_CONFLICT`), case-insensitive `D1` normalization (`d1`), composable multi-module CLI scaffolding & Vite virtual app generation, and strict config secret-key guards.
- **Static HTTPS Hosting Module (`htmlxl/https`, `--with https`):** Default `dist/index.html` output, `<meta name="referrer">` and HTML-escaped SEO/Open Graph `<meta>` tags, `HtmlXL.https.getInfo()` runtime API, and Mixed Content (`http://`) / external manifest blocking at build and `validate` time.
- **Cloudflare D1 Adapter Module (`htmlxl/d1`, `--with d1` / `--with https d1`):** Action-based Worker RPC adapter (`HtmlXL.d1.configure()`, `invoke()`, `batch()`, `getStatus()`), `d1:ready`/`d1:error` events, explicit `D1_UNCERTAIN_WRITE` write-timeout semantics, `network.allowedOrigins` enforcement, and static/runtime blocking of Cloudflare REST API token leaks.
- **Client-Side Encryption Module (`htmlxl/protect`, `--with sqlite protect` / `--with https protect d1`):** Zero-dependency Web Crypto (`PBKDF2-SHA-256` 600,000 iterations + KEK/DEK wrapping + `AES-256-GCM`, `HXLENC\x01` envelope), 3-layer zero-plaintext encryption for local SQLite (embedded HTML DB, IndexedDB checkpoints, browser Drafts), build-time `database.seed` (`seed.sql`) encryption via `HTMLXL_PROTECT_PASSPHRASE`, DEK rotation on `changePassphrase()`, `keyEpoch` crash recovery, `optional`/`required` modes, idle auto-lock (default OFF), encrypted backup `import(file, { passphrase })`, and D1 lock guards + `encryptData()` / `decryptData()` Zero-Knowledge E2EE.
- **Protect Headless System UI (`htmlxl/system-ui`):** Added `mountProtectGate()` (deferred-mount-safe unlock/setup form with D1 `getKeyBundle`/`onUnlock`/`onSetup` hooks) and `mountProtectSettings()` (Lock Now, Enable/Disable in `optional` mode, Change Passphrase, Auto-Lock settings), scoped `:where(...)` styles in `basic.css`, and `d1:error` handling in `mountSystemError()`.
- **Public Documentation & Recipes:** Added `docs/api/{https,d1,protect}.md` and `docs/recipes/{protected-vault,static-https-d1-worker}.md` (including optional host HTTP security header guide and reference Cloudflare Worker recipe), and synced `README.md`, `README_KR.md`, `llms.txt`, and `docs/AGENTS.md`.

### Known Limitations
- Unimplemented post-MVP modules (`document`, `router`) remain excluded and fail explicitly if requested.
- Interactive headed OS `showSaveFilePicker` dialog and Secondary/Best-Effort platforms (macOS, Linux, Android, iOS, Firefox, Safari) are not yet verified in automated runs (see `docs/LIMITATIONS.md`).

## [0.1.1] — 2026-12-15

### Changed
- Polished `examples/notes` (`Notes.html`) status bar to display human-readable persistence states (`Ready · Up to date`, `Draft saved in browser`, `Checkpoint saved in browser`, `Saved to HTML file`, `Download requested`, `Save cancelled`) instead of raw key=value diagnostic text, and invoked `HtmlXL.storage.save()` synchronously in the button handler to keep browser user activation intact.
- Normalized `package.json` `bin.htmlxl` entry to `"cli/index.js"` (zero npm publish normalization warnings) and tracked `CHANGELOG.md` in the public GitHub repository.

## [0.1.0] — 2026-12-14 (Initial Public MVP Release)

### Added
- **Core Runtime (`htmlxl`):** Minimal single-global `globalThis.HtmlXL` lifecycle (`start`, `dispose`, rollback on init/mount failure, concurrent race handling), strict config validation, topological module dependency resolution, native `EventTarget` events, and structured `HtmlXLError` codes. Zero optional module code in Core.
- **Vite Builder & Validator (`htmlxl/vite`):** Static `virtual:htmlxl/app` module entrypoints, single standalone `.html` composition, asset inlining, SHA-256 CSP generation, `#htmlxl-manifest` / `#htmlxl-database` / `#htmlxl-licenses` slots, immutable initial-HTML capture script, dev `/directions/` 403 guard, and artifact validation.
- **SQLite Dedicated Worker (`htmlxl/sqlite`):** Inline WASM `sql.js@1.17.0` (SQLite `3.54.1`) inside a Dedicated Web Worker (no Main Thread fallback), FIFO execution queue, single-statement and read-only SQL guards, `__htmlxl_meta` write protection via `TEMP TRIGGER`, lossless 64-bit integer `BigInt` handling, foreign key enforcement, and atomic array transactions.
- **Persistence, Self-Save, Recovery, FSA, Backup & Migrations (`htmlxl/persistence`, `htmlxl/filesystem`):** Ordered Draft journal with LS→IDB fallback, periodic/manual IndexedDB checkpoints (up to 2 SHA-256 verified snapshots), immutable-source Self-Save HTML composer, File System Access API direct write (`save`/`saveAs`) with target validation and cancel handling, non-executing HTML `backup`/`import`/`restore`, Web Locks multi-tab read-only degradation, 1x Worker crash restart, and sequential SQL schema migrations.
- **CLI & Templates (`htmlxl` bin):** `create [name] [--with sqlite] [--template base]`, `validate [target]`, `--help`, `--version`, plus starter `base` and `sqlite` overlay templates.
- **Headless System UI (`htmlxl/system-ui`, `htmlxl/system-ui/basic.css`):** Unstyled-by-default accessible native DOM mounts (`mountSaveControls`, `mountSaveStatus`, `mountStorageSettings`, `mountRecoveryControls`, `mountConflictControls`, `mountBackupControls`, `mountSystemError`) with `data-hxl-*` CSS contract and optional `:where(...)`-scoped basic stylesheet.
- **Examples, License & Public Docs:** Reference `examples/calculator/` and `examples/notes/` apps, MIT `LICENSE` (`Copyright (c) 2026 1004XL`), `docs/`, `docs/AGENTS.md`, `README.md`, and `llms.txt`.

### Known Limitations
- Interactive headed OS `showSaveFilePicker` dialog and Secondary/Best-Effort platforms (macOS, Linux, Android, iOS, Firefox, Safari) are not yet verified in automated runs (see `docs/LIMITATIONS.md`).
- Post-MVP modules (`document`, `router`, `d1`, `encryption`) are not included in `0.1.0` and fail explicitly if requested via CLI.
