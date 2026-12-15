# Configuration (`htmlxl.config.js`)

## Stateless Example
```js
export default {
	app: {
		id: 'my-calculator',
		name: 'My Calculator',
		version: '0.1.0',
	},
	profile: 'stateless',
	output: {
		filename: 'MyCalculator.html',
	},
	network: {
		enabled: false,
	},
};
```

## Stateful (`--with sqlite`) Example
```js
export default {
	app: {
		id: 'my-notes',
		name: 'My Notes',
		version: '0.1.0',
	},
	profile: 'stateful',
	modules: ['sqlite'],
	output: {
		filename: 'MyNotes.html',
	},
	database: {
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
	},
	persistence: {
		autosave: true,
		checkpointIntervalMs: 60000,
		autoSaveFile: false,
	},
	network: {
		enabled: false,
	},
};
```

## Field Reference
- `app.id` *(string, required)*: Stable application identifier used for browser storage namespacing and overwrite protection. Keep unchanged across app updates.
- `app.name` *(string, required)*: Human-readable application name.
- `app.version` *(string, optional)*: Application version (defaults to `package.json` `version` or `'0.0.0'`).
- `profile` *(required)*: `'stateless'` or `'stateful'` (`'document'` is post-MVP and rejected in this version).
- `modules` *(string[], optional)*: Official module IDs (`'sqlite'`, `'https'`, `'d1'`, `'protect'`).
  - `https` and `sqlite` are mutually exclusive (`MODULE_CONFLICT`).
  - `protect` requires at least one of `sqlite` or `d1` (`MODULE_DEPENDENCY_MISSING`).
- `output.filename` *(string, optional)*: Safe `.html` basename emitted into `dist/` (no path separators or `..`; defaults to `'index.html'` when `'https'` is enabled).
- `database` *(stateful / `sqlite` only)*:
  - `schema`: Relative path to SQL schema file (default `./src/database/schema.sql`).
  - `migrations`: Relative path to sequential migration directory (default `./src/database/migrations`, files named `0001-to-0002.sql`, etc.).
  - `seed` *(string, optional)*: Relative path to initial SQL seed file executed at build time (when `protect` is active, requires `HTMLXL_PROTECT_PASSPHRASE` env var or Vite option `protectPassphrase`).
  - `schemaVersion`: Explicit positive integer target version (otherwise inferred from the highest migration `toVersion`, or `1`).
- `persistence` *(stateful / `sqlite` only)*:
  - `autosave` *(boolean, default `true`)*: Enables periodic IndexedDB checkpoints.
  - `checkpointIntervalMs` *(number, default `60000`)*: Auto-checkpoint interval in milliseconds.
  - `autoSaveFile` *(boolean, default `false`)*: Optional direct file write on checkpoint when an active File System Access handle already holds granted `readwrite` permission.
- `https` *(when `'https'` module is selected)*:
  - `referrer` *(string, default `'no-referrer'`)*: Referrer policy emitted via `<meta name="referrer">`.
  - `meta` *(object, optional)*: Static SEO/Open Graph tags (`description`, `canonical`, `robots`, `themeColor`, `og.{ title, description, type, url, image }`; URLs must be `https://`).
- `d1` *(when `'d1'` module is selected)*:
  - `endpoint` *(string, required)*: Worker HTTPS endpoint URL (`http://` allowed only for `localhost` / `127.0.0.1`). Must be allowlisted in `network.allowedOrigins` with `network.enabled: true`. Never embed API tokens or Cloudflare REST API URLs.
  - `timeoutMs` *(number, default `15000`)*: Request timeout in milliseconds.
  - `auth` *(`'none' | 'cookie' | 'bearer' | 'custom'`, default `'none'`)*: Transport auth strategy.
- `protect` *(when `'protect'` module is selected)*:
  - `mode` *(`'optional' | 'required'`, default `'optional'`)*: `'optional'` starts plaintext until enabled by the user; `'required'` enforces passphrase setup/unlock before mounting.
  - `autoLockMinutes` *(number, default `0`)*: Idle auto-lock timeout in minutes (`0` disables idle auto-lock).
  - `kdf` *(`'pbkdf2'`, default `'pbkdf2'`)*: Key derivation algorithm (`PBKDF2-SHA-256`, `600,000` iterations).
  - Passphrases or secret keys are strictly forbidden in `htmlxl.config.js` (`CONFIG_INVALID`).
- `network`:
  - `enabled` *(boolean, default `false`)*: When `false`, `connect-src 'none'` is enforced in CSP and `allowedOrigins` must be empty.
  - `allowedOrigins` *(string[])*: Explicit bare `https://` origins without wildcards (only allowed when `network.enabled === true`; `http://localhost` / `http://127.0.0.1` permitted for local Worker development).

Unknown top-level or nested keys fail validation with `CONFIG_INVALID`.
