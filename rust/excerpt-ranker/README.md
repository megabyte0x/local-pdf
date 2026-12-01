# Local PDF excerpt-ranking candidate

This independent Rust/WASM package ports the passage-frequency scoring, stable ranking, result limits, and summary ordering used by `web/pdf-operations.js::excerpts`. Its JavaScript adapter reuses the existing sentence splitting and locale-sensitive tokenization, then encodes all tokens in one NUL-delimited UTF-8 payload. Rust parses borrowed token slices from that request instead of allocating per-token buffers or owned `String`s. This preserves the current JavaScript normalization behavior, including device-locale effects; extracted words cannot contain the NUL delimiter.

The candidate is intentionally not imported by `web/local-tools.js` or any production build entry point. Existing JavaScript remains the shipping implementation while parity, speed, and package-size evidence is reviewed. The crate has its own Cargo workspace and lockfile; it does not add a member to, depend on, or edit PR #6's shared Rust workspace.

## Build and parity checks

```sh
cargo test --locked --manifest-path rust/excerpt-ranker/Cargo.toml \
  --target-dir build/excerpt-ranker-native-target
cargo build --locked --release --target wasm32-unknown-unknown \
  --manifest-path rust/excerpt-ranker/Cargo.toml \
  --target-dir build/excerpt-ranker-candidate
node --test web/test/excerpt-ranking.test.js
```

The Node parity suite compares the WASM candidate to the shipping JavaScript function across deterministic frequency variations, near ties, repeated and stop words, Unicode, twelve-character piece boundaries, and the five- and seven-result limits. It also checks malformed serialized requests and undersized output buffers through the exported WASM ABI. Rustdoc on each exported unsafe function states its pointer and allocation preconditions.

## Cold/warm benchmark and package boundary

```sh
node web/test/excerpt-ranking-bench.js
bash build-web.sh
du -sb build/app-assets/tools
find build/app-assets/tools -type f -iname '*excerpt*' -print
```

Each cold measurement runs in a fresh Node child process isolated from the other implementation: JavaScript times one call, while WASM times file read, instantiation, and one call. The parent compares both outputs before reporting. The process/JIT state is fresh per measurement; the OS file cache is not reset. Warm measurements are medians of seven samples, each averaging ten full calls. These are host Node measurements, not Android WebView measurements. `build-web.sh` packages only the explicit Vite and BentoPDF distribution outputs; it does not stage this crate, candidate adapter, or generated WASM. An empty excerpt search in the built tool assets is expected, so this candidate currently adds zero bytes to the packaged app. Production adoption requires separate on-device timing and package-size evidence.

In the local Node v24.23.0 run after this optimization, the 4-page/32-passage summary measured 4.561 ms Rust vs. 1.246 ms JavaScript cold and 0.099 vs. 0.086 ms warm. The 32-page/1,024-passage query measured 11.457 vs. 5.096 ms cold and 2.173 vs. 1.667 ms warm. Relative to the previous warm candidate run, Rust warm medians fell from 0.341 to 0.099 ms (71%) and from 6.867 to 2.173 ms (68%). Despite that improvement, WASM remains slower than JavaScript in both cases, so the candidate is **not ready to replace the shipping implementation**; Android WebView and iOS WebKit timing remain unmeasured. The WASM file is now 61,288 bytes (22,001 gzip), up 2,444 bytes (614 gzip) from the previous candidate; the adapter is 3,561 bytes (1,453 gzip). The Android app-assets directory previously measured 372,791,298 bytes before and after `bash build-web.sh`, with no excerpt/ranker artifacts present; the current packaged delta remains 0 bytes.
