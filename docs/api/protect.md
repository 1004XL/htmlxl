# Client-Side Encryption API (`htmlxl/protect`)

Optional zero-dependency Web Crypto encryption module for HtmlXL. Supports both **local SQLite standalone HTML apps** (`--with sqlite protect`) and **hosted Zero-Knowledge E2EE D1 apps** (`--with https protect d1`).

## CLI & Dependency Rules

`protect` requires at least one storage backend (`sqlite` or `d1`):

```bash
# Local standalone HTML with encrypted SQLite + Drafts + IDB checkpoints
npx htmlxl create my-vault --with sqlite protect

# Hosted static HTTPS app with Zero-Knowledge E2EE over Cloudflare D1
npx htmlxl create my-cloud-vault --with https protect d1
```

Requesting `--with protect` without `sqlite` or `d1` fails with `MODULE_DEPENDENCY_MISSING`.

## Configuration (`htmlxl.config.js`)

```js
export default {
	app: { id: 'my-vault', name: 'My Vault', version: '0.1.0' },
	profile: 'stateful',
	modules: ['sqlite', 'protect'],
	output: { filename: 'MyVault.html' },
	database: {
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
		seed: './src/database/seed.sql', // Optional: executed & encrypted at build time
	},
	protect: {
		mode: 'required', // 'optional' (default) | 'required'
		autoLockMinutes: 0, // Default 0 (disabled). Positive number enables idle auto-lock
		kdf: 'pbkdf2', // 'pbkdf2' (PBKDF2-SHA-256, 600,000 iterations)
	},
};
```

> **Never place passphrases in `htmlxl.config.js`:** Keys like `passphrase`, `password`, `key`, or `secret` are rejected with `CONFIG_INVALID`.

### Build-Time Initial Seed Encryption (`database.seed`)
When `protect` is active with `database.seed` (`seed.sql`):
1. Provide the initial build passphrase via the `HTMLXL_PROTECT_PASSPHRASE` environment variable (at least 8 characters), or via Vite plugin option `protectPassphrase`.
2. At `npm run build`, HtmlXL executes `schema.sql` + `seed.sql` inside `sql.js`, encrypts the resulting SQLite binary into an `HXLENC\x01` envelope, and embeds it in `<script id="htmlxl-database" data-encrypted="true">`.
3. Neither `seed.sql` contents nor the build passphrase appear anywhere in `dist/<App>.html` (verified automatically by the build validator).
4. Missing `HTMLXL_PROTECT_PASSPHRASE` when `database.seed` is configured fails the build with `PROTECT_BUILD_PASSPHRASE_REQUIRED`.

## Cryptographic Design

- **Zero external crypto libraries:** Uses standard browser `crypto.subtle` and `crypto.getRandomValues`. Fails closed (`PROTECT_CRYPTO_UNAVAILABLE`) if Web Crypto is unavailable.
- **2-tier KEK / DEK key hierarchy:**
  - User passphrase derives a 256-bit **KEK** via `PBKDF2-SHA-256` (`600,000` iterations, random 16-byte salt).
  - A random 256-bit **DEK** encrypts data via `AES-256-GCM` (fresh 12-byte IV per encryption + AAD binding `{ appId, scopeId, purpose, keyEpoch }`).
  - Passphrase rotation (`changePassphrase`) generates a brand-new random DEK and `keyEpoch`, ensuring previous passphrases or old DEKs cannot decrypt future saves.
- **Envelope binary format (`HXLENC\x01`):** `7-byte magic ("HXLENC\x01") + 4-byte uint32 BE JSON header length + UTF-8 JSON header (kdf, iterations, salt, keyEpoch, wrappedDek, wrapIv, dataIv, appId, scopeId, purpose) + AES-256-GCM ciphertext`.
- **3-layer zero-plaintext storage (`sqlite + protect`):**
  1. Embedded `#htmlxl-database` in the `.html` file (`data-encrypted="true"`, `HXLENC\x01`)
  2. `IndexedDB` checkpoint snapshots (`HXLENC-SNAP-1`)
  3. Browser Draft journal in `localStorage` / `IndexedDB` (`HXLENC-DRAFT-1` encrypted with the session DEK)

## Runtime API (`HtmlXL.protect`)

- `HtmlXL.protect.getStatus()`: Returns `{ enabled, mode, state, autoLockMinutes, keyEpoch, minPassphraseLength, backedBy }` where `state` is `'unlocked' | 'locked' | 'needs-setup'`.
- `await HtmlXL.protect.setup(passphrase)`: Initializes a new vault (`needs-setup` or D1 first setup), returns `{ status, keyEpoch, keyBundle }`.
- `await HtmlXL.protect.unlock(passphrase)`: Unlocks a local `sqlite + protect` vault (also checks newer-epoch encrypted `IndexedDB` snapshots for crash recovery after a passphrase change).
- `await HtmlXL.protect.unlockWithKeyBundle(keyBundle, passphrase)`: Unlocks a `d1 + protect` session from a server-stored wrapped key bundle.
- `await HtmlXL.protect.lock()`: Flushes pending encrypted drafts/checkpoint, terminates the SQLite Worker, wipes in-memory keys, and emits `protect:locked`.
- `await HtmlXL.protect.changePassphrase(oldPassphrase, newPassphrase)`: Verifies current passphrase, rotates to a new random DEK + `keyEpoch`, re-encrypts browser storage, and returns `{ status, keyEpoch, keyBundle, rotatedDek: true }`.
- `await HtmlXL.protect.enable(passphrase)` *(`mode: 'optional'` only)*: Enables encryption at runtime, rewrites browser drafts/checkpoints encrypted, and returns a `warning` noting that any previously saved plaintext `.html` file on disk remains plaintext until overwritten or deleted.
- `await HtmlXL.protect.disable(currentPassphrase)` *(`mode: 'optional'` only)*: Verifies passphrase and returns storage to plaintext mode.
- `HtmlXL.protect.exportKeyBundle()`: Returns the current wrapped `keyBundle` (safe to store in D1; contains no plaintext DEK or passphrase).
- `await HtmlXL.protect.encryptData(value, { scopeId?, purpose? })`: Encrypts a JSON-serializable value or `Uint8Array` into a Base64 `HXLENC` string (ideal for `d1 + protect`).
- `await HtmlXL.protect.decryptData(base64Envelope, { scopeId?, purpose?, rawBytes? })`: Decrypts a Base64 `HXLENC` string using the active DEK.
- `HtmlXL.protect.configure({ autoLockMinutes })`: Updates idle auto-lock minutes (`0` disables idle auto-lock).

## Deferred App Mount & Headless System UI

When an app starts in `'locked'` or `'needs-setup'` state, `HtmlXL.start({ mount })` defers invoking `mount()` until the vault is unlocked or set up. Mount `mountProtectGate()` **before** calling `HtmlXL.start({ mount })` so the unlock/setup form is immediately available without deadlock.

See [Headless System UI API](system-ui.md) and [Protected Vault Recipe](../recipes/protected-vault.md).
