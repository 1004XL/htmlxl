# Limitations & Security Boundaries

## Browser & `file://` Realities
- **Shared `file://` origin in Chromium:** Chrome and Edge treat all local `file://` pages as sharing a single `file://` origin for `localStorage` and `IndexedDB`. HtmlXL mitigates cross-app collisions via `htmlxl:{appId}:{documentId}:...` key namespacing and lineage metadata, but browser-level origin isolation does not exist between two local files.
- **Direct file save (`showSaveFilePicker`):** Supported in Chromium desktop browsers (Chrome/Edge) with user gesture activation. Opening an HTML file from disk does **not** grant write permission automatically; the user must select the file once per session. Where unsupported, HtmlXL falls back to browser download (`'download-requested'`).
- **Download confirmation:** Browsers do not report whether a user completed, cancelled, renamed, or deleted a downloaded file. HtmlXL therefore marks downloads as `'download-requested'` and never clears recovery Drafts solely because a download was triggered.
- **Hard process termination:** Under sudden OS/browser crashes, `IndexedDB` transactions that completed (`oncomplete`) are significantly more durable than lazily-flushed `localStorage` writes.
- **Multi-tab locking:** Exclusive write locking relies on `navigator.locks` (Web Locks API). Where unsupported or across different browsers/devices, HtmlXL cannot guarantee exclusive cross-tab locks and relies on lineage conflict detection and file fingerprint checks before overwriting.

## Security & Privacy Notes
- **Plaintext storage in MVP:** Drafts (`localStorage`/`IndexedDB`), snapshots (`IndexedDB`), and embedded SQLite databases inside `.html` files are stored unencrypted in this MVP version (optional encryption is a post-MVP candidate). Do not store secrets or API tokens in standalone HTML files.
- **Meta CSP scope:** `<meta http-equiv="Content-Security-Policy">` blocks inline script/style injection and unauthorized `fetch`/`XHR` origins, but is not an OS-level sandbox and cannot prevent all user-initiated top-level navigations.
- **No main-thread SQLite fallback:** If Dedicated Workers or WebAssembly are unavailable, stateful apps fail explicitly rather than degrading to Main Thread execution.
- **No automatic conflict merge:** Diverged edit lineages, same-revision mismatched snapshots, and future schema versions pause writes and require explicit user choice rather than merging silently.

## Post-MVP Features Not Included in This Version
- Document module (`--with sqlite document`)
- Router (`--with router`)
- Cloudflare D1 remote storage (`--with d1`)
- Optional encryption (`--with encryption`)
