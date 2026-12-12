#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
root="$PWD"
build="$root/build"
version=2.8.12
bento="$build/bentopdf-$version"
bento_archive="$build/bentopdf-$version.tar.gz"
model_revision=5332fcc35e32a33b86612b9a57a89be7906102b1
origin=https://appassets.androidplatform.net
assets="$build/app-assets"
case "${1:-android}" in
  android) ;;
  ios)
    origin=http://127.0.0.1:48765
    assets="$build/ios-assets"
    ;;
  *) echo 'Usage: bash build-web.sh [android|ios]' >&2; exit 2 ;;
esac
language_codes=(eng hin fra deu spa por ita ind)
mkdir -p "$build" "$build/engines" "$build/model/onnx" "$build/local-fonts"

download() {
  local url="$1" path="$2"
  if [[ ! -s "$path" ]]; then
    curl --retry 3 -fLsS "$url" -o "$path.part"
    mv "$path.part" "$path"
  fi
}

if [[ -f "bentopdf-$version.tar.gz" && ! -f "$bento_archive" ]]; then
  cp "bentopdf-$version.tar.gz" "$bento_archive"
fi
download "https://codeload.github.com/alam00000/bentopdf/tar.gz/refs/tags/v$version" "$bento_archive"
checksum="$(openssl dgst -sha256 "$bento_archive")"
if [[ "${checksum##* }" != 95b0bbbc798e550d6ad0aa59182a50c3e6ae64b79a360cf5a6a8888a06507525 ]]; then
  echo 'BentoPDF archive checksum mismatch' >&2
  exit 1
fi
[[ -d "$bento" ]] || tar -xzf "$bento_archive" -C "$build"
if [[ ! -x "$bento/node_modules/.bin/vite" ]]; then
  npm ci --ignore-scripts --no-audit --no-fund --prefix "$bento"
fi
if [[ ! -f "$root/web/node_modules/.package-lock.json" ||
      "$root/web/package-lock.json" -nt "$root/web/node_modules/.package-lock.json" ]]; then
  npm ci --ignore-scripts --no-audit --no-fund --prefix "$root/web"
fi

ocr="$bento/public/ocr"
mkdir -p "$ocr/core" "$ocr/lang"
cp "$bento/node_modules/tesseract.js/dist/"{worker.min.js,worker.min.js.LICENSE.txt,tesseract.min.js,tesseract.min.js.LICENSE.txt} "$ocr/"
cp "$bento/node_modules/tesseract.js-core/"*lstm.wasm.js "$ocr/core/"
cp "$bento/node_modules/tesseract.js/LICENSE.md" "$ocr/Tesseract-LICENSE.md"
cp "$bento/node_modules/tesseract.js-core/LICENSE" "$ocr/core/"
for lang in "${language_codes[@]}"; do
  download "https://tessdata.projectnaptha.com/4.0.0_fast/$lang.traineddata.gz" "$ocr/lang/$lang.traineddata.gz"
done
download "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/LICENSE" "$ocr/lang/LICENSE"

for item in config.json generation_config.json tokenizer.json tokenizer_config.json preprocessor_config.json README.md onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx; do
  download "https://huggingface.co/Xenova/whisper-tiny/resolve/$model_revision/$item?download=true" "$build/model/$item"
done
download "https://raw.githubusercontent.com/google/fonts/main/ofl/kalam/Kalam-Regular.ttf" "$build/local-fonts/Kalam-Regular.ttf"
download "https://raw.githubusercontent.com/google/fonts/main/ofl/kalam/OFL.txt" "$build/local-fonts/OFL.txt"
download "https://raw.githubusercontent.com/notofonts/noto-fonts/main/hinted/ttf/NotoSans/NotoSans-Regular.ttf" "$build/local-fonts/NotoSans-Regular.ttf"
download "https://raw.githubusercontent.com/notofonts/noto-fonts/main/LICENSE" "$build/local-fonts/Noto-OFL.txt"

if [[ ! -f "$build/engines/bentopdf-pymupdf-wasm-0.11.16.tgz" ||
      ! -f "$build/engines/bentopdf-gs-wasm-0.1.1.tgz" || ! -f "$build/engines/coherentpdf-2.5.5.tgz" ]]; then
  npm pack @bentopdf/pymupdf-wasm@0.11.16 @bentopdf/gs-wasm@0.1.1 coherentpdf@2.5.5 --silent --pack-destination "$build/engines"
fi
mkdir -p "$bento/public/engines/"{pymupdf,ghostscript,cpdf}
tar -xzf "$build/engines/bentopdf-pymupdf-wasm-0.11.16.tgz" --strip-components=1 -C "$bento/public/engines/pymupdf" package/{LICENSE,dist,assets}
tar -xzf "$build/engines/bentopdf-gs-wasm-0.1.1.tgz" --strip-components=1 -C "$bento/public/engines/ghostscript" package/{LICENSE,assets}
tar -xzf "$build/engines/coherentpdf-2.5.5.tgz" --strip-components=2 -C "$bento/public/engines/cpdf" package/dist/coherentpdf.browser.min.js
tar -xOzf "$build/engines/coherentpdf-2.5.5.tgz" package/LICENSE.md > "$bento/public/engines/cpdf/LICENSE.md"

(
  cd "$bento"
  merge_patch="$root/web/bento-merge-worker.patch"
  patch --batch --forward -p1 < "$merge_patch"
  trap 'patch --batch -R -p1 < "$merge_patch"' EXIT
  node scripts/generate-blog.mjs
  node scripts/generate-static-tool-links.mjs
  SIMPLE_MODE=true DISABLE_GITHUB_STARS=true VITE_BRAND_NAME='Local PDF' VITE_USE_CDN=false \
    VITE_WASM_PYMUPDF_URL="$origin/engines/pymupdf/" VITE_WASM_GS_URL="$origin/engines/ghostscript/assets/" \
    VITE_WASM_CPDF_URL="$origin/engines/cpdf/" VITE_TESSERACT_WORKER_URL="$origin/ocr/worker.min.js" \
    VITE_TESSERACT_CORE_URL="$origin/ocr/core" VITE_TESSERACT_LANG_URL="$origin/ocr/lang" \
    VITE_TESSERACT_AVAILABLE_LANGUAGES="$(IFS=,; echo "${language_codes[*]}")" \
    NODE_OPTIONS=--max-old-space-size=8192 npm exec -- vite build
) > "$build/bento-build.log" 2>&1 || { tail -60 "$build/bento-build.log"; exit 1; }
(
  cd "$root/web"
  if [[ "${1:-android}" == android ]]; then
    LOCALPDF_ANDROID_BUILD=1 npm exec -- vite build
  else
    npm exec -- vite build
  fi
  npm exec -- vite build --config vite.compat.config.js
) > "$build/local-tools-build.log" 2>&1 || { tail -50 "$build/local-tools-build.log"; exit 1; }

dist="$assets/tools"
mkdir -p "$dist"
rsync -a --delete --exclude=/ocr/lang/*.map "$bento/dist/" "$dist/"
cp -R "$root/web/dist/." "$dist/"
cp "$root/web/dist-compat/android-webview-compat.js" "$dist/"
if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
  echo "error: Rust/Cargo is required to build local_pdf_wasm.wasm. Install rustup and the wasm32-unknown-unknown target (see README.md)." >&2
  exit 1
fi
if [[ ! -d "$(rustc --print sysroot)/lib/rustlib/wasm32-unknown-unknown" ]]; then
  echo "error: Rust target wasm32-unknown-unknown is not installed. Run: rustup target add wasm32-unknown-unknown" >&2
  exit 1
fi
npm run --prefix "$root/web" build:rust-wasm-candidate
cp "$root/web/local-pdf-merge.worker.js" "$dist/workers/"
mkdir -p "$dist/rust"
cp "$root/web/"pdf-{merge-worker-router,merge-router,merge-wasm-runtime,size-wasm-runtime,wasm-loader,wasm-runtime}.js "$dist/rust/"
cp "$root/web/.rust-candidate-build/local_pdf_wasm.wasm" "$dist/rust/"
mkdir -p "$dist/models/whisper-tiny" "$dist/ort" "$dist/local-fonts" "$dist/licenses"
cp -R "$build/model/." "$dist/models/whisper-tiny/"
if [[ "${1:-android}" == android ]]; then
  cmp "$dist/ort/ort-wasm-simd-threaded.jsep.wasm" \
    "$root/web/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm"
fi
cp "$root/web/node_modules/onnxruntime-web/dist/"ort-wasm-simd-threaded{,.jsep}.{wasm,mjs} "$dist/ort/"
cp "$build/local-fonts/"* "$dist/local-fonts/"
cp "$bento/LICENSE" "$dist/licenses/BentoPDF-AGPL-3.0.txt"
cp "$root/web/node_modules/core-js/LICENSE" "$dist/licenses/core-js-MIT.txt"
cp "$root/web/node_modules/@jsquash/webp/LICENSE" "$dist/licenses/jsquash-webp-Apache-2.0.txt"
cp "$root/web/libwebp-LICENSE.txt" "$dist/licenses/libwebp-BSD-3-Clause.txt"
cp "$root/THIRD_PARTY.md" "$dist/licenses/NOTICE.txt"
find "$dist" -type f -name '*.map' -delete
python3 "$root/prepare-web.py" "$dist"
