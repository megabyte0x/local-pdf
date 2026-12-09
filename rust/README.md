# Local PDF Rust/WASM candidates

## Shipping boundary

The size analyzer remains a testable Rust/WASM candidate, not a production path. `web/pdf-operations.js::analyzeSize` delegates to the existing JavaScript implementation. The Android and iOS native stacks are unchanged, and the production web and mobile builds do not compile, stage, load, or package this candidate. PDF bytes and existing UI output therefore continue through the current offline JavaScript path.

The candidate does not rewrite PDFs. It reports raw stream-byte totals in the existing precedence: Images, Metadata, Fonts, Page content, then Other streams. Structural `/ObjStm` and `/XRef` streams are excluded to match the JavaScript analyzer's object enumeration. The adapter preserves its direct-array behavior for page `/Contents` references. All encrypted PDFs, incremental updates, and PDFs for which `lopdf` reports cross-reference recovery are explicitly rejected rather than reported with partial or decrypted-byte totals; the production JavaScript analyzer remains unchanged.

## Right-angle rotation candidate

`local_pdf_page_operations` contains only page-level rotations in multiples of 90 degrees. Non-right-angle deltas are rejected by both the Rust API and its JavaScript adapter. The implementation updates page rotation metadata and preserves existing page objects and annotations. Encrypted PDFs, incremental updates, repaired cross-reference data, and linearized PDFs with multiple cross-reference sections are unsupported. Callers must provide decrypted, non-recovered input bytes.

This candidate is not enabled by default or included in shipping assets. The app's normal path remains BentoPDF's existing pdf-lib rotation. `npm test --prefix web` runs the candidate WASM checks and `npm run render:pdf-operations --prefix web` performs the host right-angle rendering comparison. These are host checks, not Android WebView evidence.

## Toolchain and candidate checks

`rust-toolchain.toml` pins Rust 1.99.1 and `wasm32-unknown-unknown`; `rust/Cargo.lock` and the package manifest pin the Rust dependencies. The opt-in WASM parity test also requires the matching `wasm-bindgen-cli` 0.2.130:

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo test --manifest-path rust/Cargo.toml --locked
npm test --prefix web
```

The web test script explicitly selects `local_pdf_size_analyzer` and `local_pdf_page_operations` by package name, transforms those workspace artifacts with the pinned wasm-bindgen CLI, generates the analyzer's encrypted fixture, and runs analyzer parity and right-angle rotation output tests. The build and generated glue live under ignored candidate-only directories. The `build-web.sh` production path does not discover or glob Rust artifacts, so candidate outputs cannot enter app packages by default.

Run `npm run bench --prefix web` for the size-analyzer benchmark. Right-angle rotation output fidelity is checked against pdf-lib by the host rendering test; device performance and package cost must be measured on Android before adoption.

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
