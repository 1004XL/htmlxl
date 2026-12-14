# {{APP_NAME}}

Standalone single-HTML application built with **HtmlXL** (`{{PROFILE}}` profile).

## Scripts
- `npm run dev` — Start local Vite development server (`127.0.0.1`)
- `npm run build` — Bundle and validate `dist/{{OUTPUT_FILENAME}}`
- `npm run preview` — Preview built output over HTTP (does not replace `file://` verification)
- `npm run lint` — Run ESLint checks
- `npm run validate` — Validate the standalone HTML artifact in `dist/`

## Verification
After running `npm run build`, open `dist/{{OUTPUT_FILENAME}}` directly via `file://` in Chrome or Edge with network disabled to verify offline standalone behavior.
