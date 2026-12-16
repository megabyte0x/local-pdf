#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

prebuilt_wasm=build/eas/local_pdf_wasm.wasm
if [[ -e "$prebuilt_wasm" ]]; then
    if node scripts/check-prebuilt-wasm.mjs "$prebuilt_wasm"; then
        echo 'Using prebuilt Local PDF WASM.'
        exec bash build-web.sh ios "$prebuilt_wasm"
    fi
    echo 'Invalid prebuilt Local PDF WASM; building with Cargo.' >&2
fi

export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
if ! command -v rustup >/dev/null 2>&1; then
    curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs |
        sh -s -- -y --default-toolchain none --no-modify-path
fi
rustup toolchain install --no-self-update
exec bash build-web.sh ios
