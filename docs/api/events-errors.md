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
| `d1:ready` | `HtmlXL.d1.configure()` configures a transport | `{ configured, networkEnabled, timeoutMs }` |
| `d1:error` | Remote D1 request failed or timed out | `{ error, code, message }` |
| `protect:locked` | Vault starts locked/needs-setup or `lock()` completes | `{ state, mode? }` |
| `protect:unlocked` | `setup()`, `unlock()`, or `unlockWithKeyBundle()` completes | `{ state: 'unlocked', keyEpoch, setup?, recoveredFromKeyEpochSnapshot?, hasKeyEpochConflict? }` |
| `protect:changed` | Protection enabled, disabled, or passphrase/DEK rotated | `{ enabled, keyEpoch?, rotatedDek?, warning? }` |

## Structured Errors (`HtmlXLError` & `ERROR_CODES`)
Runtime errors are instances of `HtmlXLError` (`err.code`, `err.message`, `err.module`, optional `err.cause`).

| Code | Meaning |
|---|---|
| `CONFIG_INVALID` | Invalid or unknown `htmlxl.config.js` field, invalid profile, or invalid migration/schema config |
| `MODULE_NOT_FOUND` | Requested module is unknown or not implemented in this version |
| `MODULE_CONFLICT` | Incompatible module combination (such as `https` + `sqlite`), duplicate module ID, or reserved API key collision |
| `MODULE_DEPENDENCY_MISSING` | Required dependency (or `requiresAny` backend such as `sqlite` or `d1` for `protect`) is missing |
| `MODULE_INIT_FAILED` | Module initialization, lifecycle transition, or application `mount()` failed |
| `ENV_UNSUPPORTED` | Required browser capability (e.g. Dedicated Worker or WebAssembly on `stateful`) unavailable |
| `DB_INIT_FAILED` | Schema initialization or migration step failed |
| `DB_QUERY_FAILED` | SQL syntax error, constraint/FK failure, or blocked read-only/DDL/meta statement |
| `WORKER_TERMINATED` | Dedicated SQLite Worker crashed, timed out, returned malformed message, or was disposed |
| `DRAFT_WRITE_FAILED` | Browser Draft storage failed |
| `CHECKPOINT_FAILED` | IndexedDB snapshot commit failed |
| `FILE_WRITE_FAILED` | Direct file write/close failed, permission denied, or invalid/foreign target file |
| `DATA_CORRUPTED` | Missing/corrupt embedded DB, `app_id` mismatch, integrity failure, or unsupported future schema |
| `RECOVERY_REQUIRED` | Writes paused pending user recovery decision, external file modification conflict, or explicit replace confirmation |
| `D1_NETWORK_DISABLED` | `d1` requested while `network.enabled` is `false` |
| `D1_INSECURE_ORIGIN` | `network.allowedOrigins` is missing or contains a non-`https://` origin |
| `D1_TRANSPORT_MISSING` | No transport function configured via `HtmlXL.d1.configure({ transport })` |
| `D1_TIMEOUT` | Read D1 request (`mode: 'read'`) timed out |
| `D1_UNCERTAIN_WRITE` | Mutating D1 write (`mode: 'write'` or `batch()`) timed out or lost connection after dispatch (remote commit state unknown; auto-retry disabled) |
| `D1_AUTH_REQUIRED` | Worker returned HTTP 401/403 or `AUTH_REQUIRED` |
| `D1_REMOTE_ERROR` | Worker returned an error payload or non-2xx HTTP status |
| `PROTECT_CRYPTO_UNAVAILABLE` | Browser Web Crypto (`crypto.subtle`) unavailable (fail-closed) |
| `PROTECT_LOCKED` | Operation (`db`, `d1`, `encryptData`, etc.) attempted while `HtmlXL.protect` is locked |
| `PROTECT_INVALID_PASSPHRASE` | Decryption / AES-GCM authentication failed for the entered passphrase |
| `PROTECT_PASSPHRASE_REQUIRED` | Importing an encrypted `.html` file without providing `{ passphrase }` |
| `PROTECT_PASSPHRASE_WEAK` | Passphrase shorter than minimum 8 characters |
| `PROTECT_BUILD_PASSPHRASE_REQUIRED` | `protect.seed` configured with `protect` without `HTMLXL_PROTECT_PASSPHRASE` / `protectPassphrase` |
