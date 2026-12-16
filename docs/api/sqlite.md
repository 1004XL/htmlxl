# SQLite Database API (`HtmlXL.db`)

**Required profile:** `stateful` (`--with sqlite`). Not present on `stateless` apps.

All queries run sequentially (FIFO) inside a Dedicated Web Worker using `sql.js` inline WASM. There is no Main Thread fallback and no public access to the raw Worker or underlying `sql.js` instance.

## Public Methods
- `await HtmlXL.db.all(sql, params?)` → `Promise<object[]>`: Returns all matching rows as plain objects. Read-only (`PRAGMA query_only = ON`).
- `await HtmlXL.db.get(sql, params?)` → `Promise<object | null>`: Returns the first matching row or `null`. Read-only.
- `await HtmlXL.db.scalar(sql, params?)` → `Promise<unknown>`: Returns the first column of the first row, or `null` if no rows match. Read-only.
- `await HtmlXL.db.run(sql, params?)` → `Promise<{ changes: number, lastInsertRowid: number | bigint }>`: Executes a single write statement (`INSERT`, `UPDATE`, `DELETE`, or write CTE) immediately inside SQLite.
- `await HtmlXL.db.transaction(operations)` → `Promise<Array<{ changes: number, lastInsertRowid: number | bigint }>>`: Executes an array of `{ sql, params? }` write operations inside one atomic `BEGIN IMMEDIATE ... COMMIT` transaction. Any failure rolls back the entire batch.

## Parameters & Type Rules
- Positional array bindings (`[1, 'text']`) or named parameter objects (`{ ':id': 1 }`).
- Supported value types: `null`, `number` (finite), `bigint`, `string`, `Uint8Array` (SQLite `BLOB`). `undefined`, `NaN`, `Infinity`, functions, and symbols are rejected.
- Lossless 64-bit integers: integers within JS safe range return `number`; integers outside `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER` return `bigint`.

## Enforced SQL Safety Guards
- **Single statement only:** Semicolon-stacked multi-statement SQL is rejected.
- **Read-only enforcement:** `all`/`get`/`scalar` reject write verbs and run under `PRAGMA query_only = ON`.
- **No user DDL/PRAGMA/tx control:** `CREATE`, `ALTER`, `DROP`, `PRAGMA`, `ATTACH`, `VACUUM`, `BEGIN`, `COMMIT`, `ROLLBACK` are rejected by runtime query APIs (use `schema.sql` and `migrations/`).
- **System metadata protection:** Direct reads and writes to `__htmlxl_*` tables are blocked by query guards, and `main.__htmlxl_meta` mutations are additionally guarded by session `TEMP TRIGGER`s.
- **Runaway query timeout:** Timed-out Worker requests terminate the hung Dedicated Worker (`WORKER_TERMINATED`) to prevent CPU DoS; recovery never auto-replays uncertain writes.
- **Foreign keys:** `PRAGMA foreign_keys = ON` is active throughout the session and re-asserted after exports.

## Persistence Boundary
`HtmlXL.db.run()` and `HtmlXL.db.transaction()` commit to the in-memory Worker SQLite database and record Draft tracking—they do **not** confirm that the standalone `.html` file on disk has been written. Use `HtmlXL.storage.save()` / `saveAs()` / `download()` to persist the HTML file.
