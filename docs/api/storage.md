# Storage, Self-Save, Recovery & Backup API (`HtmlXL.storage`)

**Required profile:** `stateful` (`--with sqlite`). Not present on `stateless` apps.

## Draft & Checkpoint
- `await HtmlXL.storage.stage({ sql, params?, key?, replaceable? })`:
  - Records a deferred write operation into the browser Draft journal (`localStorage`, with one-way `IndexedDB` fallback) without immediately running SQLite.
  - Operations sharing the same `key` with `replaceable: true` coalesce safely before checkpoint freeze; non-replaceable operations always preserve exact FIFO order.
- `await HtmlXL.storage.checkpoint()`:
  - Applies pending staged operations in order inside one SQLite transaction, exports a consistent binary snapshot, computes SHA-256, stores up to 2 valid snapshots in `IndexedDB`, and cleans applied Draft entries.

## File Save & Download
- `await HtmlXL.storage.save(options?)` → `Promise<{ status, method, filename?, revision? }>`:
  - Must be called directly inside a user click handler (zero preceding `await`) when acquiring a File System Access handle via `showSaveFilePicker`.
  - Validates existing target file (`.html`, recognized HtmlXL manifest, matching `appId`, matching `appVersion`, unmodified external fingerprint) before overwriting.
  - Returns `{ status: 'saved', method: 'direct', filename, revision }` after `writable.close()` confirms completion.
  - Returns `{ status: 'cancelled', method: 'direct' }` if the user cancels the picker (not an error; never triggers automatic download).
  - Falls back to `download()` when `showSaveFilePicker` is unavailable.
- `await HtmlXL.storage.saveAs(options?)`: Always opens `showSaveFilePicker` (or falls back to `download()`) and switches the active file handle only after confirmed `close()`.
- `await HtmlXL.storage.download(options?)`: Generates the standalone HTML from the immutable initial source template and triggers a browser download. Returns `{ status: 'download-requested', method: 'download', filename, revision }`. Never claims `'saved'` and never deletes recovery Drafts.

## Backup, Import & Restore
- `await HtmlXL.storage.backup(options?)`: Triggers a standalone HTML backup download marked with `data-backup="true"` (`<Name>-backup-rN.html`). Never marks the main file `'saved'` or replaces the active file handle.
- `await HtmlXL.storage.import(fileOrHtmlText, options?)` / `HtmlXL.storage.restore(...)`:
  - Extracts `#htmlxl-database` without executing external HTML scripts or inserting into the live DOM, enforcing a default 100 MiB size cap (`options.maxBytes`).
  - Validates `appId`, SQLite header, integrity, untrusted/modified `TRIGGER` and `VIEW` objects against app `schema.sql`/migrations, and runs sequential migrations if needed; rolls back to the prior active DB on any failure.
  - Saves a pre-import snapshot of the current active DB to `IndexedDB`.
  - Defaults to `{ mode: 'independent' }` (allocates fresh `documentId` + `lineageId` and detaches the active file handle). `{ mode: 'replace', confirmReplace: true }` replaces the active document under a fresh `lineageId`.

## Status, Recovery & Configuration
- `HtmlXL.storage.getStatus()` → `{ draft, database, checkpoint, file, storageMode, documentId, lineageId, revisions: { database, checkpoint, file } }`.
- `HtmlXL.storage.getRecoveryInfo()` → `{ required, action, reason, choices, details, workerRestartCount, lock }`.
- `await HtmlXL.storage.recover(choice)`: Resolves a startup conflict or recovery prompt with one of the allowed `choices` (`'keep-current'`, `'open-saved-file'`, `'independent-copy'`, `'defer'`). `'defer'` keeps writes paused without deleting any data.
- `HtmlXL.storage.configure({ autosave?, checkpointIntervalMs?, autoSaveFile?, allowManualOnly? })` / `HtmlXL.storage.getConfig()`.
