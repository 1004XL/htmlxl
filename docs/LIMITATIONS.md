# Limitations & Security Boundaries

## Browser & `file://` Realities
- **Shared `file://` origin in Chromium:** Chrome and Edge treat all local `file://` pages as sharing a single `file://` origin for `localStorage` and `IndexedDB`. HtmlXL mitigates cross-app collisions via `htmlxl:{appId}:{documentId}:...` key namespacing and lineage metadata, but browser-level origin isolation does not exist between two local files.
- **Direct file save (`showSaveFilePicker`):** Supported in Chromium desktop browsers (Chrome/Edge) with user gesture activation. Opening an HTML file from disk does **not** grant write permission automatically; the user must select the file once per session. Where unsupported, HtmlXL falls back to browser download (`'download-requested'`).
- **Download confirmation:** Browsers do not report whether a user completed, cancelled, renamed, or deleted a downloaded file. HtmlXL therefore marks downloads as `'download-requested'` and never clears recovery Drafts solely because a download was triggered.
- **Hard process termination:** Under sudden OS/browser crashes, `IndexedDB` transactions that completed (`oncomplete`) are significantly more durable than lazily-flushed `localStorage` writes.
- **Multi-tab locking:** Exclusive write locking relies on `navigator.locks` (Web Locks API). Where unsupported or across different browsers/devices, HtmlXL cannot guarantee exclusive cross-tab locks and relies on lineage conflict detection and file fingerprint checks before overwriting.

## Security & Privacy Notes
- **Plaintext vs. Encrypted (`protect`) storage:** Without `--with protect`, Drafts (`localStorage`/`IndexedDB`), snapshots (`IndexedDB`), and embedded SQLite databases inside `.html` files are stored in plaintext—and on Chromium `file://` (or shared-origin static subpaths), another page on the same origin can read or tamper with unencrypted browser storage. Enable `--with sqlite protect` for 3-layer authenticated encryption (which also refuses plaintext draft downgrades) or `--with https protect d1` for Zero-Knowledge E2EE over Cloudflare D1.
- **Irreversible passphrase loss (`protect`):** HtmlXL never stores passphrases, recovery backdoors, or plaintext DEKs. If a user forgets their passphrase, encrypted data cannot be recovered.
- **DOM cleanup on lock:** `HtmlXL.protect.lock()` terminates the SQLite Worker and discards keys, but applications must listen for `protect:locked` to clear any decrypted content already rendered into the DOM.
- **Enabling `protect` in `optional` mode:** Enabling protection at runtime immediately encrypts browser Drafts and IndexedDB checkpoints, but cannot erase previously saved plaintext `.html` copies already on disk until the user overwrites or manually deletes them.
- **Meta CSP, origin isolation & static host headers:** `<meta http-equiv="Content-Security-Policy">` blocks inline script/style injection, unauthorized `fetch`/`XHR` origins, and upgrades insecure requests on `https` builds, but cannot enforce HTTP-only headers (`Strict-Transport-Security`, `frame-ancestors`, `X-Content-Type-Options`, `Cross-Origin-Opener-Policy`). Deploy hosted apps on dedicated origins/subdomains (avoid shared-origin subpaths like `username.github.io/app1` and `/app2`) and configure host security headers (see `docs/api/https.md`).
- **Imported SQLite verification:** `HtmlXL.storage.import()` extracts data non-executably, enforces a default 100 MiB size cap, and rejects untrusted or modified `TRIGGER`/`VIEW` definitions that do not match the app's own schema/migrations.
- **No main-thread SQLite fallback:** If Dedicated Workers or WebAssembly are unavailable, stateful apps fail explicitly rather than degrading to Main Thread execution.
- **No automatic conflict merge:** Diverged edit lineages, same-revision mismatched snapshots, passphrase `keyEpoch` mismatches, and future schema versions pause writes and require explicit user choice rather than merging silently.

## Post-MVP Features Not Included in This Version
- Document module (`--with sqlite document`)
- Router (`--with router`)
