# Local PDF Rust/WASM processing

## Shipping module

`build-web.sh` stages `local_pdf_wasm.wasm` for both mobile platforms. The runtime in `web/pdf-wasm-runtime.js` shares one instance across every operation below. The standalone analyzer and merger are comparison builds. No wasm-bindgen step is needed for the current module.

The manifest pins every `pdfc-*` crate to one exact crates.io version. Update them together.

## What runs in pdfc, and what doesn't

Each operation tries the engine first. `tryPdfEngine` in `web/pdf-wasm-loader.js` returns `null` when the engine declines a file, and the caller then uses the library in the second column. BentoPDF's page tools reach the engine through `web/bento-pdfc.patch` and `web/local-pdf-engine.ts`.

Medians in Chromium 158 on a 4-vCPU cloud Linux machine, both sides as WebAssembly or JavaScript on the main thread. These are not phone timings. They were taken with pdfc 0.1.0; 0.2.0 ran the same jobs within the noise of a repeat run.

| Job | Before (still the fallback) | Test file | Before | pdfc | Speed-up |
| --- | --- | --- | ---: | ---: | ---: |
| Split by size | pdf-lib | 200 text pages | 322 ms | 46 ms | 7.0× |
| | | 20 scanned pages | 245 ms | 143 ms | 1.7× |
| Flip pages | pdf-lib | 200 text pages | 228 ms | 11 ms | 21× |
| | | 20 scanned pages | 66 ms | 38 ms | 1.7× |
| Label and join annexures | pdf-lib | 2 × 200 text pages | 252 ms | 36 ms | 7.1× |
| | | 2 × 20 scanned pages | 115 ms | 118 ms | 1.0× |
| Delete, extract, reorder, reverse | pdf-lib | 200 text pages | 84 ms | 17 ms | 5.1× |
| | | 20 scanned pages | 31 ms | 37 ms | 0.9× |
| Rotate | pdf-lib | 200 text pages | 93 ms | 11 ms | 8.3× |
| | | 20 scanned pages | 33 ms | 32 ms | 1.0× |
| Split into single pages | qpdf | 200 text pages (Node.js) | 2,312 ms | 24 ms | 95× |
| Merge | CoherentPDF | 1 + 14 pages with a form and comments (Node.js) | 587 ms | 6 ms | 98× |
| Read page text | PDF.js | 200 text pages | 363 ms | 24 ms | 15× |
| Text to PDF | pdf-lib, fontkit | 200 paragraphs | 4,233 ms | 9 ms | 455× |
| Image to PDF | pdf-lib | 9 PNG and WebP pictures | 6 to 469 ms | 3 to 267 ms | 1.5 to 2.6× |
| WebP encoding | libwebp (removed) | Screenshots | | | 1.25 to 1.5× |

These stay where they were:

| Job | Library | Why |
| --- | --- | --- |
| Text recognition | Tesseract | pdfc-ocr took 4.8 to 6.2 s on a page that Tesseract read in 3.0 to 3.2 s, both without errors. |
| Drawing pages | PDF.js | pdfc-render took about twice as long on two of the test pages and refused one PDF. pdfc-view 0.2.0 needs a clock and threads, which this WebAssembly build doesn't have. |
| Cleaning HTML | DOMPurify | pdfc-sanitize drops `<style>`, which changes HTML to PDF. Not timed. |
| Embedding JFIF photos | pdf-lib | It copies the photo's bytes unchanged. |
| Text in scripts that need shaping or run right to left | pdf-lib, PDF.js | The engine declines them. |
| HTML layout, speech, compression, office files | jsPDF, Whisper, Ghostscript, PyMuPDF, LibreOffice | No pdfc crate does the same job. |

Merging uses pdfc for files with bookmarks, links, forms, attachments, layers and tags, and for files that were saved more than once. The merged file takes title and author from the first file that has a title. Page labels are kept only when the user asks. CoherentPDF still merges page ranges, encrypted, signed and damaged files, and removes duplicate fonts.

Splitting keeps qpdf for PDFs with forms, attachments, layers, page labels, or bookmarks without tags, because page copies would lose them. It also keeps qpdf for pages that list fonts or images they don't draw, because qpdf drops the unused ones. Copied pages carry the title, author and tags of their source.

Images are stored with whichever PNG row filtering is smaller; across the test pictures the PDFs came out between 42% smaller and 8% larger than before. WebP uses quality + 3, which matches libwebp's detail at sizes from 8% smaller to 11% larger.

The release profile uses `opt-level = 3`. The larger engine replaces the separate WebP encoders; `pdf-wasm-consolidated.test.js` holds its size budget.

## PowerPoint export

- `buildSlides` creates a widescreen deck with one slide per page. The placement calculation retains the 13.33 × 7.5 inch fit area. Image mode embeds the original quality-95 JPEG at a 1,600-pixel render target. Editable mode uses PDF.js coordinates, a four-point minimum, Arial, top alignment, zero margins and no wrapping. Text boxes preserve the earlier width and height adjustments. This mode does not reconstruct graphics or embed source fonts.
- `pptx_build_run` reads a flat packet with no recursion. It carries a slide count and an object count for each slide. Each object contains five little-endian binary64 fields (x, y, width and height in inches, font size in points), a byte count and UTF-8 text or JPEG bytes for zero font size. Counts are little-endian u32. The function returns an owned pointer and length through the existing eight-byte descriptor and shares the ZIP allocator.
- Deck limits are 512 slides, 65,536 source items, 32,768 objects, 2 MiB of UTF-8 text, 32,767 bytes per text box, 12 MiB per JPEG and 64 MiB of packed input. Presentation results above 96 MiB are rejected before transfer. These limits do not guarantee a device can allocate every intermediate buffer.

## Local checks

With the wasm32 target installed and the pinned BentoPDF reference engines staged under `build/`, run from the app root.

```sh
npm ci --prefix web --ignore-scripts
cargo test --manifest-path rust/Cargo.toml --locked
npm test --prefix web
node --test web/test/pptx-wasm.test.js
```

Use `RUSTUP_TOOLCHAIN=stable` if the pinned compiler is unavailable. The web suite builds all three modules and generates encrypted fixtures. The PowerPoint tests use fflate to inspect the generated WASM archives. They verify slide geometry, editable text styling, page order, JPEG identity and rejection of malformed packets.

## Historical analyzer and merger experiments

The following measurements, toolchain instructions, asset names and rollout decisions describe earlier candidates. They predate the current module and do not measure the current app.

### Analyzer measurements

Measured on Node v24.23.0 in the repository environment. The PDF fixtures have fixed hashes; cold is the first analysis call in an isolated Node process and warm is the median of seven subsequent calls. Rust and JavaScript returned identical displayed output on every workload, and parity tests compare their unrounded numeric categories.

| Fixture | PDF bytes / SHA-256 | JavaScript cold / warm (ms) | Rust/WASM cold / warm (ms) |
| --- | --- | ---: | ---: |
| Compressed object streams | 6,997 / `12d49367b15a2a29afb2268901b5019199a040b0733d52a82d6ef3e8c9e82c69` | 5.112 / 0.715 | 8.988 / 0.257 |
| Plain objects and streams | 7,771 / `fbf9c8acc82828fae65061e8565cd3678220d3cbd2203bbe110e8383264632e4` | 4.130 / 0.453 | 11.942 / 0.205 |
| Synthetic one-page PDF with a 6 MiB raw RGB image | 6,407,343 / `887babfe8f19e367c837e4fabc2f1b02cd9a0b6e5b2e4befd18bc4ac1e54890c` | 16.530 / 11.706 | 28.490 / 9.292 |

On the larger image-heavy PDF, Rust/WASM was 2.414 ms faster warm, but 11.960 ms slower on the first cold call. The measured Rust cold stages were 4.545 ms for local module read and initialization, 7.720 ms for the PDF `arrayBuffer()`, 11.567 ms for the first WASM parser call, and 0.118 ms for formatting. The warm stages were 7.168 ms for `arrayBuffer()`, 1.018 ms for the WASM parser, and 0.018 ms for formatting. The remaining time includes WASM input/result allocation, copying, and ABI handling; those pieces were not separately isolated. The shared PDF byte-read cost is the largest warm stage, while first-call module setup and the first parser call account for the cold disadvantage.

The wasm-bindgen candidate output measured 994,071 bytes for its `_bg.wasm` file (341,353 bytes gzip) plus 5,106 bytes of generated JavaScript glue (1,521 bytes gzip). Neither file is part of production packages. No APK-size delta or Android WebView timing is inferred from these host artifact measurements.

The final Android package build measured 223,675,493 bytes, equal to the recorded JavaScript-shipping APK baseline. The candidate filenames were absent from the APK, Android tool assets, and iOS asset-build output. This package-level equality is not an isolated per-module size attribution; no storage saving is claimed. The iOS asset build does not verify iOS runtime behavior.

Review correction: earlier reported WASM timings were invalid. The previous tests called `WebAssembly.instantiate` without the wasm-bindgen imports required by `lopdf`'s `wasm_js` feature. Instantiation failed with `Import #0 "__wbindgen_externref_xform__": module is not an object or function`; the production analyzer caught that error and fell back to JavaScript, so those results did not measure Rust. The current test initializes the candidate through generated wasm-bindgen glue and asserts raw numeric parity.

## Asset paths and future modules

No candidate runtime fetch is active or shipped. The generated wrapper uses `new URL('local_pdf_size_analyzer_bg.wasm', import.meta.url)`; if deliberately staged as `/rust/local_pdf_size_analyzer.js`, that resolves to `/rust/local_pdf_size_analyzer_bg.wasm`. Static inspection found both existing asset servers map it to `tools/rust/local_pdf_size_analyzer_bg.wasm` and return `application/wasm`: Android strips the URL's leading slash and opens `tools/<path>`, while iOS resolves path segments beneath `Bundle.main.resourceURL/tools`. No runtime asset request was exercised.

Later Rust modules can join the workspace and be tested by changing the opt-in candidate build to select their package explicitly. They are not automatically compiled or copied into the shared production build. A future shipping decision must explicitly add only the chosen module's generated assets after parity, cold/warm timing, and on-device storage comparisons; no Java or Swift changes are needed for candidate testing. iOS/Xcode and iOS WebKit behavior were not tested on this Linux host.

## PDF merge candidate (`local_pdf_merge`)

### Shipping boundary

`rust/pdf-merge` (`local_pdf_merge`) is an opt-in Rust/WASM PDF merge candidate on the same `lopdf = 0.47.0` groundwork. It is not compiled, staged, loaded, or packaged by `build-web.sh` or the Android/iOS builds. Shipping merge paths (`coherentpdf` in BentoPDF's `merge.worker.js`, `qpdf-wasm`, and `pdf-lib` in `web/`), native Android/iOS stacks, offline behavior, and packaged assets remain unchanged.

The candidate merges ordinary PDFs in input order, materializes inherited page-tree attributes (`/MediaBox`, `/CropBox`, `/Rotate`, `/Resources`) onto each page, copies reachable page objects (including `/Contents`, `/Resources`, and `/Annots` with `/P`, `/A`, `/D`, `/Popup`, and `/AP` references remapped), and writes compact PDF 1.5+ output via `save_modern`. It explicitly rejects (WASM status `2`) encrypted PDFs (empty-password RC4/AES and password-required), incremental updates, repaired cross-reference tables/entries, incomplete xref-to-object accounting, and multi-xref linearized PDFs rather than silently altering or dropping data.

### Candidate checks and benchmark

```sh
npm ci --prefix web --ignore-scripts
cargo test --manifest-path rust/Cargo.toml --locked
npm test --prefix web
npm run bench:merge --prefix web
```

`npm test --prefix web` builds both `local_pdf_size_analyzer` and `local_pdf_merge`, runs runtime allocation/leak tests, verifies page order, dimensions, rotations, `/CropBox`, annotations, and exact Ghostscript-rendered pixel parity (`png16m` at 72 DPI) against `pdf-lib`, `qpdf-wasm`, and `coherentpdf`, and verifies explicit rejection of all unsupported PDF variants.

### Host measurements (Node v22.24.0)

Isolated Node processes per engine; cold is the first merge including module load/init, warm is the median of seven subsequent merges. Host Node evidence only, not Android WebView or iOS WebKit timing.

| Workload (input bytes) | `pdf-lib` cold / warm (ms) / out bytes | `coherentpdf` cold / warm (ms) / out bytes | `qpdf-wasm` cold / warm (ms) / out bytes | `rust-wasm` cold / warm (ms) / out bytes |
| --- | ---: | ---: | ---: | ---: |
| Annotated mixed-dimension, 3 docs / 6 pages (6,581 B) | 22.034 / 6.488 / 3,531 B | 104.228 / 9.130 / 6,720 B | 55.093 / 12.678 / 7,636 B | 14.953 / 1.717 / 3,335 B |
| Multi-page text, 2 docs / 40 pages (28,849 B) | 37.051 / 9.451 / 27,284 B | 136.103 / 15.478 / 51,406 B | 49.044 / 15.380 / 52,428 B | 18.638 / 3.829 / 27,209 B |
| Image-heavy 6 MiB RGB, 2 docs / 2 pages (6,293,234 B) | 36.436 / 18.078 / 6,292,582 B | 1,957.012 / 1,846.086 / 6,292,649 B | 250.103 / 204.402 / 6,294,667 B | 37.770 / 10.290 / 6,292,369 B |

Candidate artifact size (unshipped): `local_pdf_merge_bg.wasm` is 1,144,219 bytes raw (387,208 bytes gzip) plus 5,082 bytes of generated JS glue (1,536 bytes gzip).

### Offline Android WebView Benchmark & Parity

Measured on Android 16 (SDK 36, `sdk_gphone64_x86_64`), `com.google.android.webview` 133.0.6943.137, in a temporary offline harness (`setBlockNetworkLoads(true)`, Wi-Fi/data off, assets served locally over `https://appassets.androidplatform.net/`). Each cold sample ran in a fresh isolated iframe realm (39 realms total); `rust-wasm` recorded 98 direct `pdf_merge_run` calls with zero JS fallback. All 48 merged pages pulled from WebView across all three workloads matched `pdf-lib` and `coherentpdf` bit-for-bit on `gs.wasm` (`png16m`, 72 DPI) and page dimensions/rotations.

| Workload (rounds × warm) | `pdf-lib` cold / warm / out | `coherentpdf` cold / warm / out | `rust-wasm` cold / warm / out |
| --- | ---: | ---: | ---: |
| Annotated mixed-dim, 3 docs / 6 pages (5×7) | 47.8 ms / 7.3 ms / 3,531 B | 82.9 ms / 9.0 ms / 6,720 B | **16.5 ms / 1.1 ms / 3,335 B** |
| Multi-page text, 2 docs / 40 pages (5×7) | 60.8 ms / 12.5 ms / 27,283 B | 127.2 ms / 25.3 ms / 51,406 B | **22.4 ms / 3.5 ms / 27,209 B** |
| Image-heavy 6 MiB RGB, 2 docs / 2 pages (3×5) | 87.3 ms / 28.6 ms / 6,292,582 B | 2,862.6 ms / 2,609.5 ms / 6,292,649 B | **55.8 ms / 15.7 ms / 6,292,369 B** |

### Recommendation

Keep `local_pdf_merge` as an opt-in candidate for now rather than shipping it as a standalone binary. Both host Node and offline Android WebView results are strongly positive — 100% rendered-pixel, dimension, and annotation parity, smallest output bytes on all three workloads, and **5.0×–51.3× faster cold / 7.2×–166.2× faster warm** merges in Android WebView than BentoPDF's shipping `coherentpdf` path (and 1.6×–2.9× faster cold / 1.8×–6.6× faster warm than `pdf-lib`). Before shipping in production: (1) add fallback routing to the shipping path for unsupported PDF variants (including `/OCProperties` and named destinations) and advanced merge options (page ranges, page labels, bookmarks/AcroForms), and (2) consolidate `lopdf`-based Rust candidates into a single WASM binary so APK/web assets do not pay ~387 KB gzip per module.

## Consolidated Shared WASM Candidate (`local_pdf_wasm`) & Merge Fallback Router

`rust/pdf-wasm` (`local_pdf_wasm`) links `local_pdf_size_analyzer`, `local_pdf_merge`, and right-angle page rotation (`pdf_rotate_run`, multiples of 90°) into a single `lopdf`-backed WASM binary (`web/.rust-candidate-build/local_pdf_wasm_bg.wasm`) exposed via `web/pdf-wasm-runtime.js` (`createPdfToolsFromExports`).

### Exact WASM Binary Size Savings

| Module | Raw bytes | Gzip (level 9) |
| --- | ---: | ---: |
| `local_pdf_size_analyzer_bg.wasm` (standalone) | 995,241 B | 341,684 B |
| `local_pdf_merge_bg.wasm` (standalone) | 1,131,735 B | 388,223 B |
| Combined 2 standalone modules | 2,126,976 B | 729,907 B |
| **`local_pdf_wasm_bg.wasm` (consolidated: size + merge + rotate)** | **1,162,232 B** | **394,872 B** |
| **Net savings vs 2 standalone modules** | **-964,744 B (-45.4%)** | **-335,035 B (-45.9%)** |

### Safe Opt-in / Fallback Merge Routing (`web/pdf-merge-router.js`)

`createMergeRouter({ rustMerge, fallbackMerge, optIn })` defaults to `optIn: false`, bypasses Rust before WASM invocation when advanced options are set (`retainPageLabels`, `removeDuplicateFonts`, `preserveBookmarks`/`addBookmarks`, `preserveAcroForm`, `pageRanges`, or non-`all` `jobs`), and falls back cleanly to `fallbackMerge` whenever Rust returns status `2` (`UNSUPPORTED_PDF`) or errors — preserving shipping behavior for unsupported PDFs and invalid inputs.

### Offline Android WebView Verification

Verified on Android 16 (SDK 36, `sdk_gphone64_x86_64`), `com.google.android.webview` 133.0.6943.137 (`setBlockNetworkLoads(true)`, Wi-Fi/data off, single consolidated `local_pdf_wasm_bg.wasm` init in 39.3 ms):
- Direct WASM calls confirmed: `size_analyzer_run` (1), `pdf_rotate_run` (1), `pdf_merge_run` (5: 2 supported ordinary merges succeeding via `rust-wasm` with zero fallback, plus 3 unsupported PDFs — incremental, RC4 encrypted, AES-128 encrypted — returning status `2` and cleanly falling back to `coherentpdf`).
- Advanced options (`retainPageLabels`, specific `jobs` range) and `optIn: false` bypassed WASM (`advancedBypassedWasm: true`) and routed straight to `coherentpdf`.
- All 48 merged pages (6 annotated + 40 text) and 2 rotated pages matched `coherentpdf`/`pdf-lib` bit-for-bit on `gs.wasm` (`png16m`, 72 DPI), and all 3 fallback-merged PDFs rendered 3/3 expected pages.
