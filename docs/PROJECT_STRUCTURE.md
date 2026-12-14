# Project Structure

## Generated Application Layout

```text
my-app/
├── AGENTS.md                   # Entry point pointing AI agents to directions/ and installed HtmlXL docs
├── README.md                   # Project build and file:// verification guide
├── package.json                # Exact pinned htmlxl, vite, and eslint devDependencies
├── vite.config.js              # Registers htmlxl(config) Vite plugin
├── eslint.config.js            # ESLint config with browser globals and readonly HtmlXL
├── htmlxl.config.js            # App identity, explicit profile, output, optional DB/persistence, network policy
├── .gitignore                  # Ignores node_modules/ and dist/
├── index.html                  # Single HTML entry with <main id="app"> and /src/main.js
├── directions/                 # Your product requirements & notes (never served by dev server or bundled)
├── src/
│   ├── main.js                 # Imports virtual:htmlxl/app and calls await HtmlXL.start()
│   ├── styles/
│   │   └── main.css            # Application CSS (inlined at build time)
│   └── database/               # Created only when scaffolded with --with sqlite
│       ├── schema.sql          # Initial SQLite schema for new files
│       └── migrations/         # Sequential SQL upgrades (e.g. 0001-to-0002.sql)
└── dist/                       # Created by npm run build (contains exactly one .html file)
```

## Notes
- `public/` is intentionally disabled (`publicDir: false`, `copyPublicDir: false`) so no loose external assets leak into `dist/`.
- `directions/` is strictly for your own product specs and notes; the dev server blocks `/directions/` with HTTP `403` and builds never include it.
