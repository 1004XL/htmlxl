# Quick Start

## Prerequisites
- **Node.js `>= 24.0.0`** (ESM)
- **npm** (bundled with Node.js)
- A supported desktop browser for `file://` verification (Primary: Windows Chrome or Microsoft Edge)

## 1. Create a New Project

### Stateless App (No Database)
```bash
npx htmlxl create my-calculator
cd my-calculator
npm install
```

### Stateful App (Embedded SQLite in a Dedicated Worker)
```bash
npx htmlxl create my-notes --with sqlite
cd my-notes
npm install
```

### Protected Local SQLite App (Client-Side Encryption)
```bash
npx htmlxl create my-vault --with sqlite protect
cd my-vault
npm install
```

### Static HTTPS Hosting & Cloudflare D1 (Optional E2EE)
```bash
# Static HTTPS site (outputs dist/index.html)
npx htmlxl create my-site --with https

# Static HTTPS + Cloudflare D1 remote adapter
npx htmlxl create my-cloud-app --with https d1

# Static HTTPS + Zero-Knowledge E2EE over Cloudflare D1
npx htmlxl create my-cloud-vault --with https protect d1
```

> Note: `https` and `sqlite` are mutually exclusive (`MODULE_CONFLICT`) because static hosts cannot overwrite a hosted `.html` file via Self-Save.

For stateful apps, define your SQLite tables in `src/database/schema.sql`. HtmlXL automatically manages internal `__htmlxl_meta` metadata and `PRAGMA user_version`.

## 2. Develop Locally

```bash
npm run dev
```

Vite serves the app on `http://127.0.0.1:5173`. Requests to `/directions/` are blocked with HTTP `403` so private design documents are never served.

## 3. Lint, Build, and Validate

```bash
npm run lint
npm run build
npm run validate
```

`npm run build` outputs exactly one standalone HTML file inside `dist/` (for example, `dist/MyNotes.html`) and automatically runs the HtmlXL artifact validator. `npm run validate` can also be invoked standalone on `dist/` or any `.html` file.

## 4. Verify Offline via `file://`

1. Copy `dist/<App>.html` into a clean folder outside your project directory.
2. Stop any dev/preview server.
3. Open the copied `.html` file directly via `file://` in Chrome or Edge with DevTools **Network → Offline** enabled.
4. Confirm zero console errors, zero CSP violations, and zero external network requests.
5. For stateful apps, create/edit data, save the HTML file, and open the saved `.html` file in a clean browser profile to confirm complete data portability.
