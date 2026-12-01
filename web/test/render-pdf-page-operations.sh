#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
OUTPUT_DIR="${PDF_PAGE_OPERATIONS_RENDER_DIR:-$REPO_ROOT/build/page-operations-render}"
COMPARE="${IMAGE_COMPARE:-compare}"
IDENTIFY="${IMAGE_IDENTIFY:-identify}"

command -v node >/dev/null
command -v "$COMPARE" >/dev/null
command -v "$IDENTIFY" >/dev/null
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"

npm --prefix "$REPO_ROOT/web" run build:rust-candidate
node "$SCRIPT_DIR/pdf-page-operations-render-fixtures.js" "$OUTPUT_DIR"

for name in \
  split-qpdf split-rust \
  rotation-right-pdflib rotation-right-rust \
  rotation-arbitrary-pdflib rotation-arbitrary-rust; do
  test -s "$OUTPUT_DIR/$name.png"
  colors="$("$IDENTIFY" -format '%k' "$OUTPUT_DIR/$name.png")"
  if (( colors <= 1 )); then
    printf 'PDF_RENDER_FAILED name=%s colors=%s\n' "$name" "$colors" >&2
    exit 1
  fi
done

for pair in \
  'split-qpdf split-rust' \
  'rotation-right-pdflib rotation-right-rust' \
  'rotation-arbitrary-pdflib rotation-arbitrary-rust'; do
  read -r expected actual <<<"$pair"
  expected_png="$OUTPUT_DIR/$expected.png"
  actual_png="$OUTPUT_DIR/$actual.png"
  metric="$("$COMPARE" -metric AE -fuzz 1% "$expected_png" "$actual_png" null: 2>&1 >/dev/null || true)"
  metric="${metric%% *}"
  if [[ ! "$metric" =~ ^[0-9]+$ ]]; then
    printf 'PDF_RENDER_COMPARE_FAILED pair=%s metric=%s\n' "$pair" "$metric" >&2
    exit 1
  fi
  read -r width height <<<"$("$IDENTIFY" -format '%w %h' "$expected_png")"
  total_pixels=$((width * height))
  tolerance_pixels=$((total_pixels / 100))
  printf 'PDF_RENDER_COMPARE pair=%s differing_pixels=%s tolerance=%s/%s fuzz=1%%\n' \
    "$pair" "$metric" "$tolerance_pixels" "$total_pixels"
  if (( metric > tolerance_pixels )); then
    printf 'PDF_RENDER_COMPARE_FAILED pair=%s\n' "$pair" >&2
    exit 1
  fi
done

printf 'PDF_RENDER_OUTPUT_DIR=%s\n' "$OUTPUT_DIR"
