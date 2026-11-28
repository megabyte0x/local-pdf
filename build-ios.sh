#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

command -v xcodegen >/dev/null || { echo 'Install XcodeGen (brew install xcodegen).' >&2; exit 1; }
bash build-web.sh ios
xcodegen generate --spec ios/project.yml
if [[ "$#" -gt 0 ]]; then
  xcodebuild -project ios/LocalPDF.xcodeproj -scheme LocalPDF "$@"
fi
