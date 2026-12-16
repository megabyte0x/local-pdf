#!/usr/bin/env bash
# Stage the offline web bundle (BentoPDF, local tools, OCR, speech model, fonts and Rust WASM)
# for the Android WebView or the iOS loopback server. Downloads happen only at build time;
# every remote input is pinned by tag, revision or checksum.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

readonly root="$PWD"
readonly build="$root/build"
readonly bento_version=2.8.12
readonly bento="$build/bentopdf-$bento_version"
readonly bento_archive="$build/bentopdf-$bento_version.tar.gz"
readonly bento_archive_sha256=95b0bbbc798e550d6ad0aa59182a50c3e6ae64b79a360cf5a6a8888a06507525
readonly model_revision=5332fcc35e32a33b86612b9a57a89be7906102b1
readonly language_codes=(eng hin fra deu spa por ita ind)
readonly whisper_files=(
    config.json generation_config.json tokenizer.json tokenizer_config.json
    preprocessor_config.json README.md
    onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx
)
readonly pymupdf_package=bentopdf-pymupdf-wasm-0.11.16.tgz
readonly ghostscript_package=bentopdf-gs-wasm-0.1.1.tgz
readonly cpdf_package=coherentpdf-2.5.5.tgz
readonly ort_wasm=ort-wasm-simd-threaded.jsep.wasm
# Each attempt is bounded; the largest pinned download (the BentoPDF archive) needs well
# under a minute on a normal connection, so 30 minutes only stops a stalled transfer.
readonly download_retries=3
readonly download_connect_timeout_s=30
readonly download_attempt_timeout_s=1800
readonly bento_node_heap_mb=8192
readonly bento_log_tail_lines=60
readonly local_tools_log_tail_lines=50

fail() {
    echo "$*" >&2
    exit 1
}

download() {
    local url="$1" path="$2"
    if [[ ! -s "$path" ]]; then
        curl --retry "$download_retries" --connect-timeout "$download_connect_timeout_s" \
            --max-time "$download_attempt_timeout_s" -fLsS "$url" -o "$path.part"
        [[ -s "$path.part" ]] || fail "Downloaded an empty file from $url"
        mv "$path.part" "$path"
    fi
    [[ -s "$path" ]] || fail "Missing download: $path"
}

# Run a build phase in a subshell with errexit enabled and its output in a log; on failure
# print the log tail. Calling a function from `||` would silently disable errexit inside it.
run_logged() {
    local log_path="$1" tail_lines="$2"
    shift 2
    local status=0
    set +e
    ( set -e; "$@" ) > "$log_path" 2>&1
    status=$?
    set -e
    if (( status != 0 )); then
        tail -n "$tail_lines" "$log_path"
        exit "$status"
    fi
}

check_rust_toolchain() {
    if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
        fail "error: Rust/Cargo is required to build local_pdf_wasm.wasm." \
            "Install rustup and the wasm32-unknown-unknown target (see README.md)."
    fi
    if [[ ! -d "$(rustc --print sysroot)/lib/rustlib/wasm32-unknown-unknown" ]]; then
        fail "error: Rust target wasm32-unknown-unknown is not installed." \
            "Run: rustup target add wasm32-unknown-unknown"
    fi
}

prepare_bento_source() {
    if [[ -f "bentopdf-$bento_version.tar.gz" && ! -f "$bento_archive" ]]; then
        cp "bentopdf-$bento_version.tar.gz" "$bento_archive"
    fi
    download "https://codeload.github.com/alam00000/bentopdf/tar.gz/refs/tags/v$bento_version" \
        "$bento_archive"
    local checksum
    checksum="$(openssl dgst -sha256 "$bento_archive")"
    if [[ "${checksum##* }" != "$bento_archive_sha256" ]]; then
        fail 'BentoPDF archive checksum mismatch'
    fi
    [[ -d "$bento" ]] || tar -xzf "$bento_archive" -C "$build"
    if [[ ! -x "$bento/node_modules/.bin/vite" ]]; then
        npm ci --ignore-scripts --no-audit --no-fund --prefix "$bento"
    fi
    if [[ ! -f "$root/web/node_modules/.package-lock.json" ||
          "$root/web/package-lock.json" -nt "$root/web/node_modules/.package-lock.json" ]]; then
        npm ci --ignore-scripts --no-audit --no-fund --prefix "$root/web"
    fi
    [[ -x "$bento/node_modules/.bin/vite" ]] || fail "BentoPDF dependencies are missing."
}

stage_ocr() {
    local ocr="$bento/public/ocr"
    local tesseract="$bento/node_modules/tesseract.js"
    local tesseract_core="$bento/node_modules/tesseract.js-core"
    mkdir -p "$ocr/core" "$ocr/lang"
    cp "$tesseract/dist/"{worker.min.js,worker.min.js.LICENSE.txt} "$ocr/"
    cp "$tesseract/dist/"{tesseract.min.js,tesseract.min.js.LICENSE.txt} "$ocr/"
    cp "$tesseract_core/"*lstm.wasm.js "$ocr/core/"
    cp "$tesseract/LICENSE.md" "$ocr/Tesseract-LICENSE.md"
    cp "$tesseract_core/LICENSE" "$ocr/core/"
    local lang
    for lang in "${language_codes[@]}"; do
        download "https://tessdata.projectnaptha.com/4.0.0_fast/$lang.traineddata.gz" \
            "$ocr/lang/$lang.traineddata.gz"
    done
    download "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/LICENSE" \
        "$ocr/lang/LICENSE"
}

download_model_and_fonts() {
    local whisper_url="https://huggingface.co/Xenova/whisper-tiny/resolve/$model_revision"
    local item
    for item in "${whisper_files[@]}"; do
        download "$whisper_url/$item?download=true" "$build/model/$item"
    done
    local google_fonts=https://raw.githubusercontent.com/google/fonts/main/ofl/kalam
    local noto_fonts=https://raw.githubusercontent.com/notofonts/noto-fonts/main
    download "$google_fonts/Kalam-Regular.ttf" "$build/local-fonts/Kalam-Regular.ttf"
    download "$google_fonts/OFL.txt" "$build/local-fonts/OFL.txt"
    download "$noto_fonts/hinted/ttf/NotoSans/NotoSans-Regular.ttf" \
        "$build/local-fonts/NotoSans-Regular.ttf"
    download "$noto_fonts/LICENSE" "$build/local-fonts/Noto-OFL.txt"
}

stage_pdf_engines() {
    local engines="$build/engines" public="$bento/public/engines"
    if [[ ! -f "$engines/$pymupdf_package" || ! -f "$engines/$ghostscript_package" ||
          ! -f "$engines/$cpdf_package" ]]; then
        npm pack @bentopdf/pymupdf-wasm@0.11.16 @bentopdf/gs-wasm@0.1.1 coherentpdf@2.5.5 \
            --silent --pack-destination "$engines"
    fi
    mkdir -p "$public/"{pymupdf,ghostscript,cpdf}
    tar -xzf "$engines/$pymupdf_package" --strip-components=1 -C "$public/pymupdf" \
        package/{LICENSE,dist,assets}
    tar -xzf "$engines/$ghostscript_package" --strip-components=1 -C "$public/ghostscript" \
        package/{LICENSE,assets}
    tar -xzf "$engines/$cpdf_package" --strip-components=2 -C "$public/cpdf" \
        package/dist/coherentpdf.browser.min.js
    tar -xOzf "$engines/$cpdf_package" package/LICENSE.md > "$public/cpdf/LICENSE.md"
    [[ -s "$public/cpdf/coherentpdf.browser.min.js" ]] || fail "CoherentPDF was not staged."
}

# The merge-worker patch is applied to the staged BentoPDF tree only for the build and is
# reversed on exit. A tree left patched by an interrupted build is built as it is.
build_bento() {
    local origin="$1"
    cd "$bento"
    local merge_patch="$root/web/bento-merge-worker.patch"
    local analytics_patch="$root/web/bento-analytics.patch"
    if patch --batch --forward --dry-run -p1 < "$merge_patch" >/dev/null; then
        patch --batch --forward -p1 < "$merge_patch"
    else
        patch --batch --dry-run -R -p1 < "$merge_patch" >/dev/null
        echo "The BentoPDF merge-worker patch is already applied."
    fi
    # Expand the path now: the trap runs when the phase subshell exits, after this returns.
    trap "patch --batch -R -p1 < $(printf '%q' "$merge_patch")" EXIT
    if patch --batch --forward --dry-run -p1 < "$analytics_patch" >/dev/null; then
        patch --batch --forward -p1 < "$analytics_patch"
    else
        patch --batch --dry-run -R -p1 < "$analytics_patch" >/dev/null
    fi
    trap "patch --batch -R -p1 < $(printf '%q' "$analytics_patch"); patch --batch -R -p1 < $(printf '%q' "$merge_patch")" EXIT
    node scripts/generate-blog.mjs
    node scripts/generate-static-tool-links.mjs
    SIMPLE_MODE=true DISABLE_GITHUB_STARS=true VITE_BRAND_NAME='Local PDF' VITE_USE_CDN=false \
        VITE_WASM_PYMUPDF_URL="$origin/engines/pymupdf/" \
        VITE_WASM_GS_URL="$origin/engines/ghostscript/assets/" \
        VITE_WASM_CPDF_URL="$origin/engines/cpdf/" \
        VITE_TESSERACT_WORKER_URL="$origin/ocr/worker.min.js" \
        VITE_TESSERACT_CORE_URL="$origin/ocr/core" VITE_TESSERACT_LANG_URL="$origin/ocr/lang" \
        VITE_TESSERACT_AVAILABLE_LANGUAGES="$(IFS=,; echo "${language_codes[*]}")" \
        NODE_OPTIONS=--max-old-space-size="$bento_node_heap_mb" npm exec -- vite build
    [[ -d "$bento/dist" ]]
}

build_local_tools() {
    local platform="$1"
    cd "$root/web"
    if [[ "$platform" == android ]]; then
        LOCALPDF_ANDROID_BUILD=1 npm exec -- vite build
    else
        npm exec -- vite build
    fi
    npm exec -- vite build --config vite.compat.config.js
    [[ -s "$root/web/dist-compat/android-webview-compat.js" ]]
}

stage_rust_wasm() {
    local dist="$1" wasm="$2"
    if [[ -z "$wasm" ]]; then
        npm run --prefix "$root/web" build:rust-wasm-candidate
        wasm="$root/web/.rust-candidate-build/local_pdf_wasm.wasm"
    fi
    cp "$root/web/local-pdf-merge.worker.js" "$dist/workers/"
    mkdir -p "$dist/rust"
    local runtime
    for runtime in merge-worker-router merge-router merge-wasm-runtime size-wasm-runtime \
        wasm-loader wasm-runtime; do
        cp "$root/web/pdf-$runtime.js" "$dist/rust/"
    done
    cp "$wasm" "$dist/rust/local_pdf_wasm.wasm"
    [[ -s "$dist/rust/local_pdf_wasm.wasm" ]] || fail "The Rust WASM module was not staged."
}

stage_models_and_licenses() {
    local platform="$1" dist="$2"
    local web_modules="$root/web/node_modules"
    mkdir -p "$dist/models/whisper-tiny" "$dist/ort" "$dist/local-fonts" "$dist/licenses"
    cp -R "$build/model/." "$dist/models/whisper-tiny/"
    # The Android Vite build emits ONNX Runtime's WASM at a fixed path; it must be the
    # same file as the runtime copied next to it.
    if [[ "$platform" == android ]]; then
        cmp "$dist/ort/$ort_wasm" "$web_modules/onnxruntime-web/dist/$ort_wasm"
    fi
    cp "$web_modules/onnxruntime-web/dist/"ort-wasm-simd-threaded{,.jsep}.{wasm,mjs} "$dist/ort/"
    cp "$build/local-fonts/"* "$dist/local-fonts/"
    cp "$bento/LICENSE" "$dist/licenses/BentoPDF-AGPL-3.0.txt"
    cp "$web_modules/core-js/LICENSE" "$dist/licenses/core-js-MIT.txt"
    cp "$web_modules/@jsquash/webp/LICENSE" "$dist/licenses/jsquash-webp-Apache-2.0.txt"
    cp "$root/web/libwebp-LICENSE.txt" "$dist/licenses/libwebp-BSD-3-Clause.txt"
    cp "$root/THIRD_PARTY.md" "$dist/licenses/NOTICE.txt"
}

assemble_dist() {
    local platform="$1" dist="$2" prebuilt_wasm="$3"
    mkdir -p "$dist"
    rsync -a --delete --exclude=/ocr/lang/*.map "$bento/dist/" "$dist/"
    cp -R "$root/web/dist/." "$dist/"
    cp "$root/web/dist-compat/android-webview-compat.js" "$dist/"
    stage_rust_wasm "$dist" "$prebuilt_wasm"
    stage_models_and_licenses "$platform" "$dist"
    python3 "$root/prepare-web.py" "$dist"
    python3 "$root/scripts/configure-payments.py" "$platform" "$dist"
    [[ -s "$dist/tool-catalog.json" ]] || fail "The tool catalog was not generated."
}

main() {
    local platform="${1:-android}" origin assets prebuilt_wasm=''
    case "$platform" in
        android)
            origin=https://appassets.androidplatform.net
            assets="$build/app-assets"
            ;;
        ios)
            origin=http://127.0.0.1:48765
            assets="$build/ios-assets"
            prebuilt_wasm="${2:-}"
            ;;
        *)
            echo 'Usage: bash build-web.sh [android|ios]' >&2
            exit 2
            ;;
    esac
    if [[ -z "$prebuilt_wasm" ]]; then
        check_rust_toolchain
    fi
    mkdir -p "$build" "$build/engines" "$build/model/onnx" "$build/local-fonts"

    prepare_bento_source
    stage_ocr
    download_model_and_fonts
    stage_pdf_engines
    run_logged "$build/bento-build.log" "$bento_log_tail_lines" build_bento "$origin"
    run_logged "$build/local-tools-build.log" "$local_tools_log_tail_lines" \
        build_local_tools "$platform"
    assemble_dist "$platform" "$assets/tools" "$prebuilt_wasm"
    if [[ "$platform" == ios ]]; then
        python3 "$root/scripts/configure-analytics.py" "$assets"
    fi
}

main "$@"
