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

Each cold measurement runs in a fresh Node child process isolated from the other implementation: JavaScript times one call, while WASM times file read, instantiation, and one call. The parent compares both outputs before reporting. The process/JIT state is fresh per measurement; the OS file cache is not reset. Warm measurements are medians of seven samples, each averaging ten full calls. These are host Node measurements; Android WebView results follow below. `build-web.sh` packages only the explicit Vite and BentoPDF distribution outputs; it does not stage this crate, candidate adapter, or generated WASM. An empty excerpt search in the built tool assets is expected, so this candidate currently adds zero bytes to the packaged app. Production adoption still requires broader device timing and packaged-size evidence against the shipping build.

Earlier host Node v24.23.0 measurements, collected before the final correctness fixes, were slower than JavaScript in both measured scenarios. The WebAssembly artifact requires an `env.math_log` import supplied by the JavaScript adapter as `Math.log`; native builds use Rust `f64::ln()` only for host-side tests, and that native result is not the cross-engine parity target. On the corrected revision, the standalone WASM file is 64,816 bytes (22,384 gzip) and the adapter source is 3,594 bytes (1,477 gzip). The Android app-assets directory previously measured 372,791,298 bytes before and after `bash build-web.sh`, with no excerpt/ranker artifacts present; the candidate still adds 0 bytes to production assets while disabled.

### Android WebView follow-up

An isolated, non-shipping APK compiled the repository `LocalWeb.java` unchanged and used its normal asset interception, CSP and network blocking, with no `INTERNET` permission. It ran on the `folio` x86_64 AVD configured as a Pixel 7 profile (Android 16/API 36, WebView 133.0.6943.137), using five local summary/query, Unicode and cutoff-tie fixtures. Each arm had three alternating fresh-WebView cold samples per fixture; warm timing used 12 alternating JS/Rust pairs per fixture.

| Fixture | Cold JS rank / Rust WASM init+rank median ms | JS warm median ms | Rust warm median ms |
|---|---:|---:|---:|
| small-summary | 4.000 / 78.000 | 0.100 | 0.200 |
| large-query | 19.200 / 148.000 | 1.400 | 1.900 |
| unicode-summary | 7.900 / 47.600 | 0.500 | 0.350 |
| unicode-query | 4.200 / 36.000 | 0.200 | 0.350 |
| summary-cutoff-tie | 1.400 / 50.800 | 0.100 | 0.250 |

Cold JS/Rust output matched byte-for-byte in all 15 paired runs. The WebView checked exact string equality on every one of the 120 warm calls; all warm hashes matched the cold paired output. The harness counted 15 timed cold and 60 timed warm direct Rust export calls, plus one untimed parity call per fixture; it required the `env.math_log` import and had no fallback path. Full Activity-create-to-result cold samples include WebView and asset loading and are retained in the external benchmark report; they are dominated by emulator startup. Cold WASM initialization plus ranking was slower in every fixture, and warm Rust was slower in four of five fixtures. There is no general Android speed gain, so the candidate remains **not ready to replace shipping JavaScript**. The 365,481-byte APK is test-only; production APK/package-size impact was not measured. iOS WebKit remains unmeasured.
