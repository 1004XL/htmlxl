# Changelog

All notable changes to HtmlXL are documented in this file.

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
