#!/usr/bin/env bash
# Build, sign and verify the offline Local PDF Android APK.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

readonly root="$PWD"
readonly build="$root/build"
readonly out="$root/out"
readonly manifest="$root/android/src/main/AndroidManifest.xml"
readonly sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/android-sdk}}"
readonly tools="$sdk/build-tools/35.0.0"
readonly sdk_jar="$sdk/platforms/android-36/android.jar"
readonly java_release=17
readonly android_api_min=28
readonly zip_alignment_bytes=4
readonly key_alias=localpdf
readonly key_size_bits=3072
readonly key_validity_days=10000

fail() {
    echo "$*" >&2
    exit 1
}

require_file() {
    [[ -s "$1" ]] || fail "Expected a non-empty file: $1"
}

read_app_version() {
    python3 - "$manifest" <<'PY'
import sys
import xml.etree.ElementTree as XML

android_namespace = "{http://schemas.android.com/apk/res/android}"
print(XML.parse(sys.argv[1]).getroot().attrib[android_namespace + "versionName"])
PY
}

check_release_version() {
    local app_version="$1"
    [[ -n "$app_version" ]] || fail "The Android manifest has no versionName."
    local expected="${LOCALPDF_EXPECTED_VERSION:-}"
    if [[ -n "$expected" && "$app_version" != "$expected" ]]; then
        fail "The Android manifest version $app_version does not match" \
            "the release tag version $expected."
    fi
}

compile_classes() {
    local -a source_files class_files
    mapfile -t source_files < <(find "$root/android/src/main/java" -name '*.java' | sort)
    (( ${#source_files[@]} > 0 )) || fail "No Java sources under android/src/main/java."
    javac --release "$java_release" -cp "$sdk_jar" -d "$build/classes" "${source_files[@]}"
    mapfile -t class_files < <(find "$build/classes" -name '*.class' | sort)
    (( ${#class_files[@]} > 0 )) || fail "javac produced no classes."
    "$tools/d8" --release --min-api "$android_api_min" --lib "$sdk_jar" \
        --output "$build/dex" "${class_files[@]}"
    require_file "$build/dex/classes.dex"
}

package_unsigned_apk() {
    [[ -d "$build/app-assets/tools" ]] || fail "The offline web bundle was not staged."
    mkdir -p "$out" "$build/classes" "$build/dex"
    "$tools/aapt2" compile --dir "$root/android/src/main/res" -o "$build/resources.zip"
    python3 "$root/scripts/configure-analytics.py" "$build/app-assets" "$manifest" \
        "$build/AndroidManifest.xml"
    "$tools/aapt2" link -I "$sdk_jar" --manifest "$build/AndroidManifest.xml" \
        -A "$build/app-assets" -o "$build/unsigned.apk" "$build/resources.zip"
    compile_classes
    (cd "$build/dex" && zip -q -0 "$build/unsigned.apk" classes.dex)
    "$tools/zipalign" -f "$zip_alignment_bytes" "$build/unsigned.apk" "$build/aligned.apk"
    require_file "$build/aligned.apk"
}

# Local builds keep a generated keystore password next to the keystore; CI passes it in.
load_key_password() {
    local key="$1"
    if [[ -z "${LOCALPDF_KEY_PASSWORD:-}" ]]; then
        local password_file="${key}.password"
        if [[ ! -f "$password_file" ]]; then
            mkdir -p "$(dirname "$key")"
            (umask 077 && openssl rand -hex 32 > "$password_file")
        fi
        read -r LOCALPDF_KEY_PASSWORD < "$password_file"
        export LOCALPDF_KEY_PASSWORD
    fi
    [[ -n "$LOCALPDF_KEY_PASSWORD" ]] || fail "The signing key password is empty."
}

ensure_keystore() {
    local key="$1"
    if [[ ! -f "$key" ]]; then
        keytool -genkeypair -keystore "$key" \
            -storepass:env LOCALPDF_KEY_PASSWORD -keypass:env LOCALPDF_KEY_PASSWORD \
            -alias "$key_alias" -dname 'CN=Local PDF' -keyalg RSA \
            -keysize "$key_size_bits" -validity "$key_validity_days"
    fi
    require_file "$key"
}

sign_and_verify_apk() {
    local key="$1" apk="$2"
    "$tools/apksigner" sign --ks "$key" --ks-key-alias "$key_alias" \
        --ks-pass env:LOCALPDF_KEY_PASSWORD --key-pass env:LOCALPDF_KEY_PASSWORD \
        --v4-signing-enabled false --out "$apk" "$build/aligned.apk"
    "$tools/apksigner" verify --verbose "$apk"
    "$tools/aapt2" dump permissions "$apk"
    require_file "$apk"
    ls -lh "$apk"
}

main() {
    local app_version
    app_version="$(read_app_version)"
    check_release_version "$app_version"

    bash "$root/build-web.sh"
    package_unsigned_apk

    local key="${LOCALPDF_KEYSTORE:-$HOME/.config/local-pdf/signing.jks}"
    load_key_password "$key"
    ensure_keystore "$key"
    sign_and_verify_apk "$key" "$out/Local-PDF-$app_version.apk"
}

main "$@"
