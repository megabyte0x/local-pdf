# Local PDF landing page

Standalone static website, separate from the bundled mobile app. No npm packages, CDN, analytics,
remote fonts, or build dependencies. Serve this folder from any static host, or open `index.html`
directly.

To create a **single HTML file** with styles, JavaScript, and screenshots embedded:

```sh
python3 landing/build.py
```

Open `landing/local-pdf.html` anywhere. The landing page itself works offline; links to the guides
require the companion HTML files, and links to GitHub need a connection. To serve the full site locally:

```sh
python3 -m http.server 4173 --directory landing --bind 0.0.0.0
```

## Discovery and publishing

The site is served at `https://localpdf.megabyte.sh/` by the Cloudflare Worker `local-pdf-site`
(static assets only, configured in `wrangler.jsonc`). Workers Builds deploys this folder with
`npx wrangler deploy` when `landing/` changes on `main`; `.assetsignore` keeps this README, the
bundler and the tests off the site. The custom domain is attached to the Worker in Cloudflare.
The same files are also reachable through GitHub Pages at
`https://megabyte0x.github.io/local-pdf/landing/`.

The canonical, social and JSON-LD URLs, `sitemap.xml`, `llms.txt` and `robots.txt` all name
`https://localpdf.megabyte.sh/`. The Worker serves pages without the `.html` extension
(`/merge-pdfs.html` redirects to `/merge-pdfs`), so those absolute URLs omit it, while links
between pages keep `.html` so the folder still works from disk and on other static hosts.
If the host changes, update all of them together. `llms.txt` is an optional content index, not a
crawler permission or an indexing guarantee.

Validate discovery files and draft store copy from the repository root:

```sh
python3 -m unittest discover -s landing
```

## Content updates

- **Stores:** The App Store listing is public and linked without a country code, so Apple opens each
  visitor's own store. Its URL is in `STORE_URLS.ios` in `app.js`, in `index.html` (badge, FAQ and
  JSON-LD) and in `llms.txt`; change them together. Google Play is not public yet: its badge says
  “Coming soon” and opens an explanation, linking to the project source. When it is, set
  `STORE_URLS.android` and update the same places. No store IDs are guessed, and no APK download is
  promised: no GitHub releases existed when this page was created.
- **Android screenshots:** `assets/android-{home,reader,merge}.png` are unmodified, real Android
  emulator captures supplied by the project owner, Local PDF 1.0.3. Their original names were
  `localpdf-home.png`, `candidate-ordinary-reopen.png`, and `candidate-advanced-reopen.png`.
  They show the app home and two reader outputs; no scanner/converter UI is fabricated.
- **iOS screenshots:** `assets/ios-{home,merge,pdf-to-images,reader}.png` are unmodified, real
  iOS 27 Simulator captures supplied by the project owner from Local PDF running the merged
  pdf-common build. The iOS tab shows all four: Home, Merge PDFs, PDF to images and the native
  Reader.
  Desktop uses four columns; narrow screens let visitors swipe through the gallery. Never relabel
  Android screenshots as iOS.
- **Benchmarks:** `BENCHMARKS` in `app.js` transcribes eight selected pairs from
  [pdf-common's Intel x86-64 results](https://github.com/megabyte0x/pdf-common/blob/0.1.0/docs/benchmarks/RESULTS-x86.md)
  at tag 0.1.0. Displayed ratios match that table. The charts show only tasks where pdf-common is
  faster, and the methodology text names where it is slower. The source and full methodology are
  linked in the page. These are library microbenchmarks on a cloud machine, **not app performance on phones**. Each horizontal bar pair
  shares a zero baseline and unit. Refresh the data, the methodology text and the source link
  together, and link a tag rather than a commit.
- Re-run `build.py` after any change. Generated `local-pdf.html` is ignored to avoid duplicating the
  source/assets in git.

The page supports narrow screens, horizontal screenshot swiping, keyboard tab selection (arrow
keys/Home/End), native modal focus handling and Escape, reduced motion, and accessible textual
chart descriptions.
