# Headless System UI API (`htmlxl/system-ui`)

Optional accessible native-DOM UI components for HtmlXL system workflows. **Unstyled by default**; imports only the functions you choose and uses public `HtmlXL` APIs/events only.

## Exports (`htmlxl/system-ui`)
All mount functions take `(hostElement, options?)` and return `{ element, update(), dispose() }`. Mounting twice on the same host without calling `dispose()` throws an error.

- `mountSaveControls(root, { showSaveAs?, showDownload?, messages?, onResult?, onError? })`
  - Invokes `HtmlXL.storage.save()` / `saveAs()` / `download()` synchronously inside click handlers to preserve transient user activation.
- `mountSaveStatus(root, { messages? })`
  - Polite `role="status"` live region announcing meaningful persistence state transitions without spamming on every edit.
- `mountStorageSettings(root, { messages? })`
  - Auto-checkpoint interval (`1m`, `5m`, custom `>= 5s`, `off`) and optional `autoSaveFile` toggle (default OFF, disabled when FSA unsupported).
- `mountRecoveryControls(root, { useDialog?, includeConflicts?, messages?, onResolved?, onError? })`
- `mountConflictControls(root, { useDialog?, messages?, onResolved?, onError? })`
  - Uses native `<dialog>` + `showModal()` when supported, with automatic inline `<section>` fallback.
  - Pressing `Escape` / cancelling maps to safe `recover('defer')` (never deletes data).
  - **Important:** Mount recovery/conflict controls **before** `await HtmlXL.start()` so startup recovery prompts never deadlock.
- `mountBackupControls(root, { importMode?, confirmReplace?, messages?, onBackup?, onImport?, onError? })`
- `mountProtectGate(root, { onUnlock?, onSetup?, getKeyBundle?, messages? })`
  - Renders an unlock or initial passphrase setup form (`needs-setup` / `locked`) enforcing minimum 8 characters, confirmation match, and mandatory irreversible passphrase loss acknowledgment, clearing password inputs immediately after use.
  - Supports `getKeyBundle` / `onUnlock` / `onSetup` hooks for `d1 + protect` apps.
  - **Important:** Mount `mountProtectGate()` **before** `await HtmlXL.start()` so deferred app mounts unlock cleanly without deadlock.
- `mountProtectSettings(root, { messages? })`
  - Manages Lock Now, `enable()` (in `optional` mode, showing honest plaintext-disk warning), `changePassphrase()` (rotates DEK), `configure({ autoLockMinutes })`, and `disable()` (hidden in `required` mode).
- `mountSystemError(root, { messages? })`
  - `role="alert"` banner showing sanitized error code + summary for `app:error`, `storage:error`, and `d1:error` (redacts SQL) and deduplicating rapid identical error floods.
- `DEFAULT_MESSAGES`: Frozen English message dictionary; pass partial overrides via `options.messages` (e.g. Korean labels).

## Public CSS Contract & Optional Basic Stylesheet
All components render Light DOM with reserved attributes:
- `data-hxl-component`: `'save-controls' | 'save-status' | 'storage-settings' | 'recovery-controls' | 'conflict-controls' | 'backup-controls' | 'protect-gate' | 'protect-settings' | 'system-error'`
- `data-hxl-part`: Public styling hook per child element (`save`, `save-as`, `download`, `message`, `detail`, `dialog`, `panel`, `actions`, `alert`, etc.)
- `data-hxl-state`: CSS projection of component state (`idle`, `busy`, `error`, `open`, `hidden`, `dirty`, `saved`, `download-requested`, `read-only`, `manual-only`, etc.)

Opt into minimal scoped styling explicitly:
```js
import 'htmlxl/system-ui/basic.css';
```
`basic.css` scopes every rule via `:where([data-hxl-component="..."])`, uses zero global resets and zero `!important`, and exposes CSS custom properties `--hxl-ui-bg`, `--hxl-ui-text`, `--hxl-ui-border`, `--hxl-ui-accent`, `--hxl-ui-danger`, `--hxl-ui-radius`, and `--hxl-ui-gap`.

## Minimal Example (With Startup-Safe Recovery)
```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css';
import {
	mountRecoveryControls,
	mountSaveControls,
	mountSaveStatus,
	mountSystemError,
} from 'htmlxl/system-ui';

mountRecoveryControls(document.querySelector('#recovery-host'));
mountSystemError(document.querySelector('#error-host'));

await HtmlXL.start({
	mount() {
		mountSaveControls(document.querySelector('#save-controls'));
		mountSaveStatus(document.querySelector('#save-status'));
	},
});
```
