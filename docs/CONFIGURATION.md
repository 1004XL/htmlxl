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
- `modules` *(string[], optional)*: Official module IDs (`['sqlite']` allowed on `'stateful'`; forbidden on `'stateless'`).
- `output.filename` *(string, optional)*: Safe `.html` basename emitted into `dist/` (no path separators or `..`).
- `database` *(stateful only)*:
  - `schema`: Relative path to SQL schema file (default `./src/database/schema.sql`).
  - `migrations`: Relative path to sequential migration directory (default `./src/database/migrations`, files named `0001-to-0002.sql`, etc.).
  - `schemaVersion`: Explicit positive integer target version (otherwise inferred from the highest migration `toVersion`, or `1`).
- `persistence` *(stateful only)*:
  - `autosave` *(boolean, default `true`)*: Enables periodic IndexedDB checkpoints.
  - `checkpointIntervalMs` *(number, default `60000`)*: Auto-checkpoint interval in milliseconds.
  - `autoSaveFile` *(boolean, default `false`)*: Optional direct file write on checkpoint when an active File System Access handle already holds granted `readwrite` permission.
- `network`:
  - `enabled` *(boolean, default `false`)*: When `false`, `connect-src 'none'` is enforced in CSP and `allowedOrigins` must be empty.
  - `allowedOrigins` *(string[])*: Explicit bare `https://` origins without wildcards (only allowed when `network.enabled === true`).

Unknown top-level or nested keys fail validation with `CONFIG_INVALID`.
