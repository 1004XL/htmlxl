# {{APP_NAME}} — AI & Developer Instructions

Read the files inside `directions/` and the installed HtmlXL guide at `node_modules/htmlxl/docs/AGENTS.md` (and `node_modules/htmlxl/llms.txt`) before making changes.

## Core Rules
- Keep this application compliant with HtmlXL hard requirements: ESM JavaScript, native DOM, Pure CSS, Vite, ESLint, offline-by-default network policy, and single-file standalone HTML output in `dist/{{OUTPUT_FILENAME}}`.
- Do not add frontend or CSS frameworks, ORMs, mandatory backends, CDN scripts, or unapproved external network requests.
- Do not modify files inside `node_modules/htmlxl/`. Use only documented public HtmlXL APIs (`HtmlXL.*`, `htmlxl/vite`, `htmlxl/system-ui`).
- Respect `htmlxl.config.js` (`profile`, `modules`, `network`). Do not silently change profiles or delete existing database schemas or user documents.
- Report any conflict between product instructions in `directions/` and HtmlXL hard requirements instead of silently violating either.

## Standard Workflow
1. Read `directions/` and `node_modules/htmlxl/docs/AGENTS.md`.
2. Check `htmlxl.config.js` and `package.json`.
3. Implement changes in `src/`.
4. Run `npm run lint`, `npm run build`, and `npm run validate`.
5. Test the built `dist/{{OUTPUT_FILENAME}}` directly via `file://` in Chrome/Edge offline (HTTP `npm run preview` does not replace `file://` testing).
6. Report actual command outputs and honestly mark any unrun browser checks as `NOT RUN`.
