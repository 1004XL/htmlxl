# Core Runtime API (`globalThis.HtmlXL`)

Importing `virtual:htmlxl/app` registers the single frozen `globalThis.HtmlXL` runtime instance for your application.

## Properties
- `HtmlXL.info` *(frozen object)*: `{ appId, appName, appVersion, frameworkVersion, formatVersion, profile }`.
- `HtmlXL.config` *(frozen object)*: Normalized configuration resolved from `htmlxl.config.js`.
- `HtmlXL.status` *(string)*: Current lifecycle state: `'IDLE' | 'INITIALIZING' | 'RUNNING' | 'DISPOSING' | 'DISPOSED' | 'ERROR'`.
- `HtmlXL.capabilities` *(frozen object)*: Detected browser capabilities relevant to the configured profile.
- `HtmlXL.events` *(EventTarget)*: Native `EventTarget` emitting lifecycle and storage events.

## Methods
- `HtmlXL.hasModule(id)` → `boolean`: Returns `true` if the module (`'sqlite'`, `'storage'`) is registered on this app.
- `await HtmlXL.start({ mount } = {})` → `Promise<HtmlXL>`:
  - Initializes all registered modules in topological dependency order, then invokes `mount(HtmlXL)` if provided.
  - Concurrent `start()` calls share the same initialization promise.
  - If any module `init()` or `mount()` fails, already-initialized modules are disposed in reverse order and `'app:error'` is dispatched.
  - Calling `start()` after `dispose()` throws `LIFECYCLE_INVALID`.
- `await HtmlXL.dispose()` → `Promise<void>`:
  - Disposes all initialized modules in reverse order (terminating Dedicated Workers, clearing timers, releasing Web Locks) and transitions `status` to `'DISPOSED'`.

## Minimal Example
```js
import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount() {
		const root = document.getElementById('app');
		root.textContent = `${HtmlXL.info.appName} (${HtmlXL.info.profile})`;
	},
});
```
