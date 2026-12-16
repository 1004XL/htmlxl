# Recipe: Protected Offline SQLite Vault (`--with sqlite protect`)

This recipe builds a local standalone `.html` application whose embedded SQLite database, `IndexedDB` checkpoints, and browser Drafts are all encrypted client-side with Web Crypto (`PBKDF2-SHA-256` 600,000 iterations + `AES-256-GCM`).

## 1. Scaffold the Project

```bash
npx htmlxl create local-vault --with sqlite protect
cd local-vault
npm install
```

## 2. Schema & Optional Build-Time Seed (`src/database/`)

Define your tables in `src/database/schema.sql`:

```sql
CREATE TABLE IF NOT EXISTS secrets (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	body TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);
```

Optionally add initial data in `src/database/seed.sql` (for example, commercial template starter rows):

```sql
INSERT INTO secrets (id, title, body, updated_at)
VALUES ('welcome', 'Welcome', 'Change the initial passphrase right after opening.', 1700000000000);
```

Enable `seed` and `protect` in `htmlxl.config.js`:

```js
export default {
	app: {
		id: 'local-vault',
		name: 'Local Vault',
		version: '0.1.0',
	},
	profile: 'stateful',
	modules: ['sqlite', 'protect'],
	output: {
		filename: 'LocalVault.html',
	},
	database: {
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
	},
	protect: {
		mode: 'required',
		autoLockMinutes: 0, // Optional: set > 0 or let users configure idle auto-lock in settings
		seed: './src/database/seed.sql',
	},
	network: {
		enabled: false,
	},
};
```

## 3. Wire Headless System UI (`src/main.js`)

Mount `mountProtectGate`, `mountRecoveryControls`, and `mountSystemError` **before** `HtmlXL.start()` so locked startup and recovery never deadlock:

```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css';
import {
	mountProtectGate,
	mountProtectSettings,
	mountRecoveryControls,
	mountSaveControls,
	mountSaveStatus,
	mountSystemError,
} from 'htmlxl/system-ui';

mountProtectGate(document.querySelector('#gate-host'));
mountRecoveryControls(document.querySelector('#recovery-host'));
mountSystemError(document.querySelector('#error-host'));

// Clear decrypted DOM content immediately whenever the vault locks
HtmlXL.events.addEventListener('protect:locked', () => {
	document.querySelector('#vault-list')?.replaceChildren();
});

await HtmlXL.start({
	async mount(app) {
		mountSaveControls(document.querySelector('#save-controls'));
		mountSaveStatus(document.querySelector('#save-status'));
		mountProtectSettings(document.querySelector('#protect-settings'));

		const rows = await app.db.all(
			'SELECT id, title, body FROM secrets ORDER BY updated_at DESC',
		);
		const list = document.querySelector('#vault-list');
		list.replaceChildren();
		for (const row of rows) {
			const li = document.createElement('li');
			li.textContent = `${row.title}: ${row.body}`;
			list.append(li);
		}
	},
});
```

## 4. Build with `HTMLXL_PROTECT_PASSPHRASE`

When `protect.seed` is configured with `protect`, supply the initial passphrase via environment variable (never hardcode it in `htmlxl.config.js`):

```bash
# PowerShell:
$env:HTMLXL_PROTECT_PASSPHRASE="initial-buyer-passphrase"
npm run build
npm run validate
Remove-Item Env:HTMLXL_PROTECT_PASSPHRASE
```

```bash
# bash / zsh:
HTMLXL_PROTECT_PASSPHRASE="initial-buyer-passphrase" npm run build
npm run validate
```

## 5. Offline `file://` Verification

1. Copy `dist/LocalVault.html` to a clean folder and open it offline via `file://` in Chrome or Edge.
2. Confirm the `protect-gate` screen appears before the vault contents mount.
3. Unlock with `initial-buyer-passphrase`, rotate to a personal passphrase in `protect-settings` (which rotates the DEK), and save the HTML file.
4. Inspect the saved HTML file and browser `localStorage` / `IndexedDB` to verify zero plaintext SQLite headers or secret strings appear anywhere.
