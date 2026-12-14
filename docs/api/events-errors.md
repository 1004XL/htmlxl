# Events & Error Codes

## Events (`HtmlXL.events`)
All events are standard `CustomEvent` instances dispatched on `HtmlXL.events`. Events are notifications only; perform actions via explicit API calls.

| Event | Dispatched When | `event.detail` |
|---|---|---|
| `app:ready` | `HtmlXL.start()` finishes module init and `mount()` | `{ status: 'RUNNING', info }` |
| `app:error` | Lifecycle init/mount failure | `{ error, phase }` |
| `app:dispose` | `HtmlXL.dispose()` completes | `{ status: 'DISPOSED' }` |
| `storage:statuschange` | Persistence state axes change | `HtmlXL.storage.getStatus()` snapshot |
| `storage:checkpoint` | IndexedDB checkpoint snapshot completes | `{ revision, snapshotId, appliedThrough }` |
| `storage:save` | Direct file write confirms or download requested | `{ status, method, filename, revision }` |
| `storage:recovered` | Startup recovery or user recovery choice completes | `{ source?, choice?, replayedCount?, revision? }` |
| `storage:recoveryrequired` | Startup or Worker crash requires user decision | `HtmlXL.storage.getRecoveryInfo()` |
| `storage:conflict` | Diverged lineage, same-rev mismatch, or multi-tab lock | `HtmlXL.storage.getRecoveryInfo()` / lock notice |
| `storage:migrationrequired` | Schema upgrade blocked (future schema / missing step / SQL error) | `HtmlXL.storage.getRecoveryInfo()` |
| `storage:migrated` | Sequential SQL migrations succeeded | `{ migrated: true, fromVersion, toVersion, stepsApplied, dataRevision }` |
| `storage:error` | Draft/checkpoint/save error occurred | `{ error, stage? }` |

## Structured Errors (`HtmlXLError` & `ERROR_CODES`)
Runtime errors are instances of `HtmlXLError` (`err.code`, `err.message`, `err.module`, optional `err.cause`).

| Code | Meaning |
|---|---|
| `CONFIG_INVALID` | Invalid or unknown `htmlxl.config.js` field, invalid profile, or invalid migration/schema config |
| `MODULE_NOT_FOUND` | Requested module is unknown or not implemented in this version |
| `MODULE_DEPENDENCY_MISSING` | Module requires another module not registered |
| `MODULE_DEPENDENCY_CYCLE` | Circular module dependency detected |
| `MODULE_CONFLICT` | Duplicate module ID or reserved API key collision |
| `CAPABILITY_MISSING` | Required browser capability (e.g. Dedicated Worker or WebAssembly on `stateful`) unavailable |
| `LIFECYCLE_INVALID` | Illegal lifecycle transition (e.g. `start()` after `dispose()`) |
| `DB_INIT_FAILED` | Schema initialization or migration step failed |
| `DB_QUERY_FAILED` | SQL syntax error, constraint/FK failure, or blocked read-only/DDL/meta statement |
| `WORKER_TERMINATED` | Dedicated SQLite Worker crashed, timed out, returned malformed message, or was disposed |
| `DRAFT_WRITE_FAILED` | Browser Draft storage failed |
| `CHECKPOINT_FAILED` | IndexedDB snapshot commit failed |
| `FILE_WRITE_FAILED` | Direct file write/close failed, permission denied, or invalid/foreign target file |
| `DATA_CORRUPTED` | Missing/corrupt embedded DB, `app_id` mismatch, integrity failure, or unsupported future schema |
| `RECOVERY_REQUIRED` | Writes paused pending user recovery decision, external file modification conflict, or explicit replace confirmation |
