# Recipe: Offline Stateless Calculator

Reference source: [`examples/calculator/`](../../examples/calculator/)

## What It Demonstrates
- `profile: 'stateless'` with `network: { enabled: false }`.
- Zero SQLite, Worker, WASM, or persistence code in the final `Calculator.html`.
- Inlined Pure CSS and inlined SVG asset (`import iconUrl from './assets/icon.svg'`).
- Strict SHA-256 CSP blocking unauthorized `fetch()` calls.
- Native DOM event delegation and `textContent`-only rendering.

## Key Files
- `htmlxl.config.js`: Declares `profile: 'stateless'`, `output: { filename: 'Calculator.html' }`, `network: { enabled: false }`.
- `src/main.js`: Imports `'virtual:htmlxl/app'`, styles, and SVG asset; mounts the calculator inside `await HtmlXL.start({ mount() { ... } })`.

## Build & Verify
```bash
npm run build
npm run validate
```
Open `dist/Calculator.html` directly via `file://` with network offline and verify arithmetic operations, divide-by-zero handling, zero console errors, and zero external requests.
