#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
root="$PWD"
build="$root/build"
out="$root/out"
sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/android-sdk}}"
tools="$sdk/build-tools/35.0.0"
sdk_jar="$sdk/platforms/android-35/android.jar"
app_version="$(python3 -c 'import xml.etree.ElementTree as XML; print(XML.parse("android/src/main/AndroidManifest.xml").getroot().attrib["{http://schemas.android.com/apk/res/android}versionName"])')"
if [[ -n "${LOCALPDF_EXPECTED_VERSION:-}" && "$app_version" != "$LOCALPDF_EXPECTED_VERSION" ]]; then
  echo "The Android manifest version $app_version does not match the release tag version $LOCALPDF_EXPECTED_VERSION." >&2
  exit 1
fi

bash "$root/build-web.sh"
mkdir -p "$out" "$build/classes" "$build/dex"
"$tools/aapt2" compile --dir "$root/android/src/main/res" -o "$build/resources.zip"
"$tools/aapt2" link -I "$sdk_jar" --manifest "$root/android/src/main/AndroidManifest.xml" \
  -A "$build/app-assets" -o "$build/unsigned.apk" "$build/resources.zip"
mapfile -t source_files < <(find "$root/android/src/main/java" -name '*.java' | sort)
javac --release 17 -cp "$sdk_jar" -d "$build/classes" "${source_files[@]}"
mapfile -t class_files < <(find "$build/classes" -name '*.class' | sort)
"$tools/d8" --release --min-api 28 --lib "$sdk_jar" --output "$build/dex" "${class_files[@]}"
(cd "$build/dex" && zip -q -0 "$build/unsigned.apk" classes.dex)
"$tools/zipalign" -f 4 "$build/unsigned.apk" "$build/aligned.apk"

key="${LOCALPDF_KEYSTORE:-$HOME/.config/local-pdf/signing.jks}"
if [[ -z "${LOCALPDF_KEY_PASSWORD:-}" ]]; then
  password_file="${key}.password"
  if [[ ! -f "$password_file" ]]; then
    mkdir -p "$(dirname "$key")"
    (umask 077 && openssl rand -hex 32 > "$password_file")
  fi
  read -r LOCALPDF_KEY_PASSWORD < "$password_file"
  export LOCALPDF_KEY_PASSWORD
fi
if [[ ! -f "$key" ]]; then
  keytool -genkeypair -keystore "$key" -storepass:env LOCALPDF_KEY_PASSWORD -keypass:env LOCALPDF_KEY_PASSWORD \
    -alias localpdf -dname 'CN=Local PDF' -keyalg RSA -keysize 3072 -validity 10000
fi
"$tools/apksigner" sign --ks "$key" --ks-key-alias localpdf --ks-pass env:LOCALPDF_KEY_PASSWORD \
  --key-pass env:LOCALPDF_KEY_PASSWORD --v4-signing-enabled false --out "$out/Local-PDF-$app_version.apk" "$build/aligned.apk"
"$tools/apksigner" verify --verbose "$out/Local-PDF-$app_version.apk"
"$tools/aapt2" dump permissions "$out/Local-PDF-$app_version.apk"
ls -lh "$out/Local-PDF-$app_version.apk"
