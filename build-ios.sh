#!/usr/bin/env bash
# Stage the offline web bundle for iOS, regenerate the Xcode project and optionally build it.
# Arguments, when given, are passed to xcodebuild unchanged.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

fail() {
    echo "$*" >&2
    exit 1
}

command -v xcodegen >/dev/null || fail 'Install XcodeGen (brew install xcodegen).'
bash build-web.sh ios
[[ -d build/ios-assets/tools ]] || fail 'The iOS offline web bundle was not staged.'
xcodegen generate --spec ios/project.yml
[[ -d ios/LocalPDF.xcodeproj ]] || fail 'XcodeGen did not produce ios/LocalPDF.xcodeproj.'
if (( $# > 0 )); then
    xcodebuild -project ios/LocalPDF.xcodeproj -scheme LocalPDF "$@"
fi
