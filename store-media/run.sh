#!/usr/bin/env bash
# Boots one simulator, loads the sample files, and runs the picture tests on it.
set -euo pipefail
device="$1"; key="$2"
out=/tmp/out; mkdir -p $out /tmp/samples
cp store-media/samples/* /tmp/samples/
# iPhone Duo has a runtime of its own (27.1); every other device uses 27.2.
# Without a named runtime, simctl takes the newest that fits the device.
runtime=""; [[ "$device" == *Duo* ]] && runtime=com.apple.CoreSimulator.SimRuntime.iOS-27-1
udid=$(xcrun simctl create store "$device" $runtime)
xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b > /dev/null
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 \
  --cellularMode active --cellularBars 4 --wifiBars 3 --dataNetwork wifi
xcrun simctl addmedia "$udid" /tmp/samples/scan-3.jpg /tmp/samples/scan-2.jpg /tmp/samples/scan-1.jpg
xcrun simctl launch "$udid" com.apple.DocumentsApp || true; sleep 5
shared=~/Library/Developer/CoreSimulator/Devices/$udid/data/Containers/Shared/AppGroup
for m in "$shared"/*/.com.apple.mobile_container_manager.metadata.plist; do
  if [[ $(plutil -extract MCMMetadataIdentifier raw "$m") == group.com.apple.FileProvider.LocalStorage ]]; then
    mkdir -p "$(dirname "$m")/File Provider Storage"
    cp /tmp/samples/*.pdf "$(dirname "$m")/File Provider Storage/"; echo "Files ready"
  fi
done
xcrun simctl terminate "$udid" com.apple.DocumentsApp || true
export TEST_RUNNER_SHOTS=$out TEST_RUNNER_SAMPLES=/tmp/samples
xcodebuild test-without-building -project ios/LocalPDF.xcodeproj -scheme StoreMedia -configuration Debug \
  -destination "id=$udid" -derivedDataPath /tmp/dd -parallel-testing-enabled NO > /tmp/out/test.log 2>&1 || true
grep -E 'MISSING|SAVE |Test Case.*(passed|failed)|error:' /tmp/out/test.log | cut -c1-220 | head -60
ls -la $out
