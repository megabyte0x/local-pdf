# Local PDF landing page

Standalone static website, separate from the bundled mobile app. No npm packages, CDN, analytics,
remote fonts, or build dependencies. Serve this folder from any static host, or open `index.html`
directly.

To create a **single HTML file** with styles, JavaScript, the typeface, and images embedded:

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
- **App screens:** `assets/screen-*.webp` are real iPhone simulator captures of version 1.1, scaled to
  780 px wide and otherwise unmodified. The note under the five jobs says that 1.1 is on its way to
  the App Store; remove that sentence once it is out. The old Android 1.0.3 and first iOS captures
  are gone from the page because the app no longer looks like that.
- **Sample pages:** `assets/page-*.jpg` are pages of the sample PDFs made for the store pictures. Nobody's
  real documents are shown. They must stay baseline or progressive RGB JPEGs of 640 × 906 px: the
  demo puts the same bytes into the PDF that it builds.
- **Share picture:** `assets/social-card.png`, 1200 × 630 px, repeats the opening of the page.
- **Typeface:** Schibsted Grotesk, SIL Open Font License 1.1 (`assets/schibsted-grotesk-OFL.txt`),
  subset to Latin and served from this folder.
- **Pro tools:** the FAQ says that seven tools need a one-time purchase after 7 days. The list is
  `payments/premium-tools.json`; change the answer and its copy in the JSON-LD together.
- **Benchmarks:** `BENCHMARKS` in `app.js` transcribes eight selected pairs from
  [pdf-common's Intel x86-64 results](https://github.com/megabyte0x/pdf-common/blob/0.1.0/docs/benchmarks/RESULTS-x86.md)
  at tag 0.1.0. Displayed ratios match that table. The charts show only tasks where pdf-common is
  faster, and the methodology text names where it is slower. The source and full methodology are
  linked in the page. These are library microbenchmarks on a cloud machine, **not app performance on phones**. Each horizontal bar pair
  shares a zero baseline and unit. Refresh the data, the methodology text and the source link
  together, and link a tag rather than a commit.
- Re-run `build.py` after any change. Generated `local-pdf.html` is ignored to avoid duplicating the
  source/assets in git.

## Design and motion

One typeface, one green (the app's own accent), and the sample pages as the only decoration. Sizes,
spaces and easings are tokens at the top of `styles.css`; the guide and privacy pages share them.

Motion has a job each time, and all of it is plain CSS and JavaScript in this folder:

- **Hero:** the pages fan out from behind the phone, follow a sideways drag, and fold back into the
  phone on scroll. Each page is a small spring, so a drag can interrupt it.
- **Demo:** pages make room while one is dragged, then gather into one pile when they are saved. The
  saved file is a real PDF, built in the tab by `pdfFromJpegs`.
- **Five jobs:** one phone stays put while the next screen wipes in. Narrow screens and visitors
  without JavaScript get each screen under its own text.
- **Charts:** every bar grows at the same speed, so the shorter time stops first.
- **Close:** the pages settle into a tidy pile, in browsers with scroll-driven animations.

Reduced motion shows the end state of each. The page supports narrow screens, light and dark, keyboard
use (arrow keys in the demo and the chart tabs), native modal focus handling and Escape, and textual
chart descriptions.
