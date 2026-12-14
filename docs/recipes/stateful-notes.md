# Recipe: Stateful Offline Notes

Reference source: [`examples/notes/`](../../examples/notes/)

## What It Demonstrates
- `profile: 'stateful'` with SQLite (`sql.js`) running strictly inside a Dedicated Web Worker.
- Raw SQL schema in `src/database/schema.sql`.
- Parameterized CRUD via `HtmlXL.db.all()` / `run()`, deferred Draft edits via `HtmlXL.storage.stage()`, explicit `HtmlXL.storage.checkpoint()`, and Self-Save via `HtmlXL.storage.save()` / `download()`.
- Embedded third-party license notices (`#htmlxl-licenses`) and immutable initial-HTML capture preserved across repeated Self-Save cycles.
- Cross-browser portability: saving `Notes.html` in Chrome and opening only that `.html` file in a clean Edge profile preserves all rows with zero external files.

## Key Files
- `htmlxl.config.js`: Declares `profile: 'stateful'`, `database: { schema: './src/database/schema.sql' }`, `persistence: { autosave: true, checkpointIntervalMs: 60000 }`, `network: { enabled: false }`.
- `src/database/schema.sql`: Defines the `notes` table without touching internal `__htmlxl_meta`.
- `src/main.js`: Mounts the UI, listens to `storage:statuschange` / `storage:recovered` / `storage:save`, and clearly displays `file` status (`unchanged` / `dirty` / `download-requested` / `saved`).

## Build & Verify
```bash
npm run build
npm run validate
```
Open `dist/Notes.html` directly via `file://` offline, add/edit notes, save the standalone HTML, copy ONLY the saved `.html` file to a clean browser profile, and confirm all notes load identically.
