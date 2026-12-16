# HtmlXL Consumer Agent Contract

This document defines the technical contract for AI coding agents and developers building an application with this installed version of **HtmlXL**. Always treat the installed package version (`node_modules/htmlxl/package.json`) and its bundled `docs/` as the source of truth—never assume unreleased or web-only APIs exist.

## Mandatory Rules

1. **Read product requirements first:** Read the user's files under `directions/` in the application repository (including any `directions/AGENTS.md` if present). Never overwrite or delete user files in `directions/` without explicit instruction.
2. **Use pure web standards:** Build applications with HTML5, ESM JavaScript, native DOM APIs, and Pure CSS. Do not introduce frontend UI frameworks (React/Vue/Svelte), CSS frameworks (Tailwind/Bootstrap), ORMs, or TypeScript unless explicitly instructed by the project owner outside HtmlXL defaults.
3. **Respect explicit profile & modules:** Check `htmlxl.config.js`.
   - `profile: 'stateless'` includes Core only unless optional modules (`https`, `d1`, `protect`) are explicitly configured—never assume `HtmlXL.db` or `HtmlXL.storage` exists.
   - `profile: 'stateful'` (`--with sqlite`) includes `HtmlXL.db` (Dedicated Worker SQLite) and `HtmlXL.storage` (Draft, Checkpoint, Recovery, Self-Save, FSA, Backup, Migrations).
   - Optional implemented modules in `v0.2.0`: `sqlite`, `https`, `d1`, `protect`. (`https` and `sqlite` are mutually exclusive; `protect` requires `sqlite` or `d1`.)
   - Unimplemented post-MVP modules (`document`, `router`) are **not** included in this version. Do not invent or stub them.
4. **Use documented public APIs only:** Import only from `virtual:htmlxl/app`, `htmlxl/vite`, `htmlxl/system-ui`, `htmlxl/system-ui/basic.css`, and use `globalThis.HtmlXL` (`HtmlXL.db`, `HtmlXL.storage`, `HtmlXL.https`, `HtmlXL.d1`, `HtmlXL.protect` when enabled). Never edit files inside `node_modules/htmlxl/` or reach into internal Worker/engine files.
5. **Preserve data safety & persistence honesty:**
   - Use parameterized SQL (`?` or named bindings) in `HtmlXL.db.*` and `HtmlXL.storage.stage()`. Never concatenate or template-interpolate user input into SQL strings, and never send raw SQL strings through `HtmlXL.d1.invoke()`.
   - Use `textContent` for user text, filenames, and error messages; never pass untrusted HTML to `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write` (enforced by project ESLint rules).
   - When using `HtmlXL.protect`, subscribe to `protect:locked` to clear any decrypted data rendered in the DOM, and never store passphrases or long-lived secrets in `localStorage`/`sessionStorage`.
   - Never equate SQL `COMMIT`, `download-requested`, or `D1_UNCERTAIN_WRITE` with a confirmed write/file save.
   - Invoke `HtmlXL.storage.save()` and `saveAs()` directly inside user click handlers without preceding `await` so browser transient user activation is preserved for `showSaveFilePicker`.
   - When using recovery or protect UI, wire `storage:recoveryrequired` / `storage:conflict` listeners, `mountRecoveryControls()`, and `mountProtectGate()` **before** `await HtmlXL.start()` so startup locks or conflicts never deadlock.
6. **Respect offline-by-default & zero-secret security:** Keep `network.enabled: false` unless explicitly configured with bare HTTPS origins in `network.allowedOrigins` (required for `d1`). Never put passphrases, Cloudflare API tokens, or secrets into `htmlxl.config.js` or bundled HTML. Pass build-time seed passphrases strictly via `HTMLXL_PROTECT_PASSPHRASE`.
7. **Verify honestly:** After edits, run `npm run lint`, `npm run build`, and `npm run validate`. Test the built `dist/<App>.html` directly via `file://` in a supported desktop browser (Windows Chrome or Edge) offline whenever possible. HTTP `npm run preview` does **not** replace `file://` testing. Report actual command outputs and explicitly mark any unexecuted browser check as `NOT RUN`.
8. **Report conflicts instead of bypassing rules:** If a product requirement conflicts with an HtmlXL hard requirement or requires an unimplemented module, explain the conflict to the owner and ask how to proceed.

## Documentation Map
- `node_modules/htmlxl/llms.txt` — Full index
- `node_modules/htmlxl/docs/api/core.md` — `HtmlXL` lifecycle & config
- `node_modules/htmlxl/docs/api/sqlite.md` — `HtmlXL.db` SQL API & guards
- `node_modules/htmlxl/docs/api/storage.md` — `HtmlXL.storage` Draft/Checkpoint/Save/Recovery/Backup
- `node_modules/htmlxl/docs/api/https.md` — `HtmlXL.https` static hosting & Mixed Content guards
- `node_modules/htmlxl/docs/api/d1.md` — `HtmlXL.d1` Cloudflare Worker RPC adapter
- `node_modules/htmlxl/docs/api/protect.md` — `HtmlXL.protect` Web Crypto encryption (`sqlite` & `d1`)
- `node_modules/htmlxl/docs/api/system-ui.md` — Optional `htmlxl/system-ui` mounts & CSS contract
- `node_modules/htmlxl/docs/api/events-errors.md` — Events & `ERROR_CODES`
