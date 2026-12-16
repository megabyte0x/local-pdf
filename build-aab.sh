#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

readonly root="$PWD"
readonly manifest="$root/android/src/main/AndroidManifest.xml"
readonly sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/android-sdk}}"
readonly tools="$sdk/build-tools/35.0.0"
readonly sdk_jar="$sdk/platforms/android-36/android.jar"
readonly key_alias=localpdf

fail() {
    echo "$*" >&2
    exit 1
}

select_bundletool() {
    if [[ -n "${BUNDLETOOL_JAR:-}" ]]; then
        [[ -r "$BUNDLETOOL_JAR" && -s "$BUNDLETOOL_JAR" ]] ||
            fail "Cannot read bundletool JAR: $BUNDLETOOL_JAR"
        bundletool_cmd=(java -jar "$BUNDLETOOL_JAR")
    elif command -v bundletool >/dev/null; then
        bundletool_cmd=(bundletool)
    elif [[ -r /tmp/bundletool.jar && -s /tmp/bundletool.jar ]]; then
        bundletool_cmd=(java -jar /tmp/bundletool.jar)
    else
        fail 'bundletool not found. Set BUNDLETOOL_JAR to the bundletool-all JAR, install bundletool on PATH, or place the JAR at /tmp/bundletool.jar.'
    fi
}

build_base_module() {
    local work="$1"
    local -a sources classes
    mkdir -p "$work/classes" "$work/base/dex" "$work/base/manifest"
    "$tools/aapt2" compile --dir "$root/android/src/main/res" -o "$work/resources.zip"
    "$tools/aapt2" link --proto-format -I "$sdk_jar" --manifest "$manifest" \
        -A "$root/build/app-assets" -o "$work/resources.apk" "$work/resources.zip"
    unzip -q "$work/resources.apk" -d "$work/base"
    mv "$work/base/AndroidManifest.xml" "$work/base/manifest/"

    mapfile -t sources < <(find "$root/android/src/main/java" -name '*.java' | sort)
    javac --release 17 -cp "$sdk_jar" -d "$work/classes" "${sources[@]}"
    mapfile -t classes < <(find "$work/classes" -name '*.class' | sort)
    "$tools/d8" --release --min-api 28 --lib "$sdk_jar" \
        --output "$work/base/dex" "${classes[@]}"
    [[ -s "$work/base/dex/classes.dex" ]] || fail 'd8 produced no classes.dex.'

    (cd "$work/base" && zip -q -r "$work/base.zip" manifest dex res assets resources.pb)
}

prepare_signing_key() {
    local key="$1" password_file="$1.password"
    if [[ -z "${LOCALPDF_KEY_PASSWORD:-}" ]]; then
        if [[ ! -f "$password_file" ]]; then
            [[ ! -e "$key" ]] ||
                fail 'Set LOCALPDF_KEY_PASSWORD or provide the existing keystore password file.'
            mkdir -p "$(dirname "$key")"
            (umask 077 && openssl rand -hex 32 > "$password_file")
        fi
        read -r LOCALPDF_KEY_PASSWORD < "$password_file"
    fi
    [[ -n "$LOCALPDF_KEY_PASSWORD" ]] || fail 'The signing key password is empty.'
    export LOCALPDF_KEY_PASSWORD

    if [[ ! -f "$key" ]]; then
        mkdir -p "$(dirname "$key")"
        (umask 077 && keytool -genkeypair -keystore "$key" \
            -storepass:env LOCALPDF_KEY_PASSWORD -keypass:env LOCALPDF_KEY_PASSWORD \
            -alias "$key_alias" -dname 'CN=Local PDF' -keyalg RSA -keysize 3072 -validity 10000)
    fi
}

main() {
    select_bundletool
    [[ -s "$sdk_jar" ]] || fail "Install Android SDK platform 36: $sdk_jar is missing."
    local version key
    version="$(python3 - "$manifest" <<'PY'
import sys
import xml.etree.ElementTree as XML

print(XML.parse(sys.argv[1]).getroot().attrib["{http://schemas.android.com/apk/res/android}versionName"])
PY
)"
    [[ -n "$version" ]] || fail 'The Android manifest has no versionName.'
    key="${LOCALPDF_KEYSTORE:-$HOME/.config/local-pdf/signing.jks}"

    bash "$root/build-web.sh"
    mkdir -p "$root/out"
    work="$(mktemp -d "$root/out/.aab.XXXXXXXX")"
    trap 'rm -rf "$work"' EXIT
    build_base_module "$work"
    "${bundletool_cmd[@]}" build-bundle --modules="$work/base.zip" --output="$work/signed.aab"

    prepare_signing_key "$key"
    jarsigner -keystore "$key" -storepass:env LOCALPDF_KEY_PASSWORD \
        -keypass:env LOCALPDF_KEY_PASSWORD "$work/signed.aab" "$key_alias"
    jarsigner -verify "$work/signed.aab"
    mv -f "$work/signed.aab" "$root/out/Local-PDF-$version.aab"
    ls -lh "$root/out/Local-PDF-$version.aab"
}

main "$@"
