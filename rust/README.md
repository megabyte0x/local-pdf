# Local PDF Rust/WASM candidates

## Shipping boundary

The size analyzer remains a testable Rust/WASM candidate, not a production path. `web/pdf-operations.js::analyzeSize` delegates to the existing JavaScript implementation. The Android and iOS native stacks are unchanged, and the production web and mobile builds do not compile, stage, load, or package this candidate. PDF bytes and existing UI output therefore continue through the current offline JavaScript path.

The candidate does not rewrite PDFs. It reports raw stream-byte totals in the existing precedence: Images, Metadata, Fonts, Page content, then Other streams. Structural `/ObjStm` and `/XRef` streams are excluded to match the JavaScript analyzer's object enumeration. The adapter preserves its direct-array behavior for page `/Contents` references. All encrypted PDFs, incremental updates, and PDFs for which `lopdf` reports cross-reference recovery are explicitly rejected rather than reported with partial or decrypted-byte totals. It also rejects documents when active normal/compressed xref entries do not match the loaded object IDs, excluding free entries. This detects objects omitted or misidentified despite an active xref entry; it cannot prove completeness when the xref metadata itself omits an object or guarantee semantic parity with other parsers. The production JavaScript analyzer remains unchanged.

## Split and rotation candidate

`local_pdf_page_operations` adds ordered page extraction and page-level rotation to the opt-in Rust workspace. Splitting keeps the source PDF's page objects, contents, inherited page attributes, and outline tree; selecting pages in a different order flattens the page tree while copying inherited attributes onto the pages. It prunes unused XObject names only in page-local direct resource dictionaries when page content decodes within the 256 MiB limit. Inherited or indirect resource dictionaries, malformed/oversized content, and referenced Forms without their own resources retain their XObject entries to avoid mutating dictionaries shared outside the selected page; other resource categories are preserved. The writer losslessly Flate-compresses eligible unfiltered streams, matching QPDF's output behavior. Rotation deltas are integer degrees: multiples of 90 update the page rotation, while other angles wrap the original page content in a transformed Form XObject and resize the page boxes. Arbitrary-angle rotation rejects pages with annotations rather than dropping them; decompressed content is limited to 256 MiB per page. Both operations reject encrypted PDFs (including empty-password encryption), incremental updates, and repaired cross-reference data; callers must provide decrypted, non-recovered input bytes. Inputs use zero-based page indices.

This module is not called by the shipping UI and its WASM/glue is not staged by `build-web.sh`. The app continues using BentoPDF's QPDF-based split and pdf-lib rotation paths while the candidate is checked for output fidelity, speed, and package/output size. Run `npm test --prefix web` for actual WASM output checks, `npm run bench:pdf-operations --prefix web` for Node host comparisons, and `npm run render:pdf-operations --prefix web` for shell-rendered comparisons of QPDF split plus pdf-lib right/arbitrary rotation against the Rust candidate. The benchmark and render comparison need the BentoPDF build dependencies under `build/bentopdf-2.8.12`; rendering also uses its PDF.js and `@napi-rs/canvas` packages plus ImageMagick `compare`/`identify`. These are host checks, not on-device evidence.

## Toolchain and candidate checks

`rust-toolchain.toml` pins Rust 1.99.1 and `wasm32-unknown-unknown`; `rust/Cargo.lock` and the package manifest pin the Rust dependencies. The opt-in WASM parity test also requires the matching `wasm-bindgen-cli` 0.2.130:

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo test --manifest-path rust/Cargo.toml --locked
npm test --prefix web
```

The web test script explicitly selects `local_pdf_size_analyzer` and `local_pdf_page_operations` by package name, transforms those workspace artifacts with the pinned wasm-bindgen CLI, generates the analyzer's encrypted fixture, and runs the analyzer parity and page-operation output tests. The build and generated glue live under ignored candidate-only directories. The `build-web.sh` production path does not discover or glob Rust artifacts, so stale outputs from removed workspace members cannot enter app packages.

Run `npm run bench --prefix web` for the size-analyzer benchmark and `npm run bench:pdf-operations --prefix web` for split/rotation comparisons. The page-operation benchmark compares output dimensions and rotations, reports output sizes and candidate artifact sizes, and measures a cold call plus seven warm runs against pinned QPDF WASM and the current pdf-lib rotation algorithm. These are host Node results only, not Android WebView or iOS WebKit performance.

## Measurements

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
