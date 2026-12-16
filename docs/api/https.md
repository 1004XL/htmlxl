# HTTPS Static Hosting API (`htmlxl/https`)

Optional module for deploying a single-file HtmlXL application to HTTPS static hosts (such as Cloudflare Pages, Netlify, Vercel, or GitHub Pages) while preserving the single-file `dist/index.html` output and strict offline-by-default security model.

## CLI & Configuration

```bash
npx htmlxl create my-site --with https
```

In `htmlxl.config.js`:

```js
export default {
	app: { id: 'my-site', name: 'My Site', version: '0.1.0' },
	profile: 'stateless',
	modules: ['https'],
	output: {
		filename: 'index.html', // Default when 'https' is enabled
	},
	https: {
		referrer: 'strict-origin-when-cross-origin', // Default (set 'no-referrer' for stricter privacy)
		meta: {
			description: 'Single-file static HTTPS web app built with HtmlXL.',
			canonical: 'https://example.com/', // Must be https://
			robots: 'index,follow',
			themeColor: '#0f172a',
			og: {
				title: 'My Site',
				description: 'Zero-dependency standalone HTML.',
				type: 'website',
				url: 'https://example.com/', // Must be https://
				image: 'https://example.com/og.png', // Must be https://
			},
		},
	},
	network: {
		enabled: false, // Remains false by default unless explicitly enabled
	},
};
```

## Module Compatibility

- **`https` + `sqlite` is forbidden (`MODULE_CONFLICT`):** Static web hosts cannot overwrite a hosted `.html` file via Self-Save. Use `--with https d1` or `--with https protect d1` for hosted persistence, or `--with sqlite` / `--with sqlite protect` for local `file://` standalone apps.
- **`https` + `d1`** and **`https` + `protect` + `d1`** are fully supported.

## Runtime API (`HtmlXL.https`)

```js
const info = HtmlXL.https.getInfo();
// {
//   protocol: 'https:',        // window.location.protocol
//   origin: 'https://...',     // window.location.origin
//   isHttps: true,             // true on https:
//   isLocalhost: false,        // true on localhost / 127.0.0.1 / [::1]
//   isFile: false,             // true on file:
//   isSecureContext: true,     // Boolean(globalThis.isSecureContext)
// }
```

## Build & Validator Guarantees

- Emits `<meta name="referrer" content="...">`, `upgrade-insecure-requests` in CSP, and HTML-escaped SEO / Open Graph `<meta>` tags from `https.meta`.
- Blocks **Mixed Content** (`http://` and protocol-relative `//` URLs in `<link>`, `<script>`, `<img>`, `srcset`, `<meta>`, inline CSS `url()`/`@import`, or `https.meta`) and external `<link rel="manifest">` references at build and `htmlxl validate` time.
- Keeps `network.enabled: false` by default (`connect-src 'none'`); external HTTPS origins must still be explicitly allowlisted in `network.allowedOrigins`.

## Optional Static Host HTTP Security Headers & Origin Isolation

- **Dedicated origin recommended:** Deploy hosted HtmlXL apps on their own origin/subdomain (e.g. `my-app.pages.dev` or `app.example.com`) rather than shared-origin subpaths (e.g. `username.github.io/app1` and `/app2`), because browsers share `localStorage`, `sessionStorage`, `IndexedDB`, and cookies across paths on the same origin.
- **HTTP response headers:** Meta CSP tags inside HTML cannot enforce HTTP-only response headers such as `Strict-Transport-Security` (HSTS), `X-Content-Type-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, or `frame-ancestors` (clickjacking defense). Adding host header files is optional and not required by HtmlXL, but strongly recommended for public HTTPS deployments:

- **Cloudflare Pages / Netlify (`_headers` in your publish directory):**
  ```text
  /*
    Strict-Transport-Security: max-age=31536000; includeSubDomains
    X-Content-Type-Options: nosniff
    Referrer-Policy: strict-origin-when-cross-origin
    Cross-Origin-Opener-Policy: same-origin
    Permissions-Policy: camera=(), microphone=(), geolocation=()
    Content-Security-Policy: frame-ancestors 'none'
  ```
- **Vercel (`vercel.json`):**
  ```json
  {
  	"headers": [
  		{
  			"source": "/(.*)",
  			"headers": [
  				{
  					"key": "Strict-Transport-Security",
  					"value": "max-age=31536000; includeSubDomains"
  				},
  				{ "key": "X-Content-Type-Options", "value": "nosniff" },
  				{
  					"key": "Referrer-Policy",
  					"value": "strict-origin-when-cross-origin"
  				},
  				{ "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
  				{
  					"key": "Content-Security-Policy",
  					"value": "frame-ancestors 'none'"
  				}
  			]
  		}
  	]
  }
  ```

See [Static HTTPS + Cloudflare D1 Worker Recipe](../recipes/static-https-d1-worker.md) for a full deployment example.
