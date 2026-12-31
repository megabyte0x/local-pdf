#!/usr/bin/env bash
# Boots one simulator, loads the sample files, and runs the named picture tests on it.
# Pictures go to a scratch branch while the tests run, so progress can be followed.
set -euo pipefail
device="$1"; key="$2"; tests="${3:-}"
out=/tmp/out; mkdir -p $out /tmp/samples
cp store-media/samples/* /tmp/samples/
say() { echo "$(date -u +%T) $*" | tee -a $out/run.log; }
limit() { perl -e 'alarm shift; exec @ARGV' "$@" || say "gave up: $*"; }
publish() {
  ( cd $out; [[ -d .git ]] || git init -q -b out; git add -A
    git -c user.name='Store media' -c user.email='actions@users.noreply.github.com' commit -q --amend -m "$key $GITHUB_SHA" 2>/dev/null ||
      git -c user.name='Store media' -c user.email='actions@users.noreply.github.com' commit -qm "$key $GITHUB_SHA" || true
    git push -qf "https://x-access-token:$GH_TOKEN@github.com/$GITHUB_REPOSITORY" "out:refs/heads/claude/store-media-out-$key" ) || true
}
# The list is cut short, which ends ps early; that is no failure.
top_now() { { ps -Aro %cpu,comm | sed 's|/.*/||' | awk 'NR<20' >> $out/run.log; } || true; }
# Without a named runtime, simctl takes the newest that fits the device.
runtime=""; [[ "$device" == *Duo* ]] && runtime=com.apple.CoreSimulator.SimRuntime.iOS-27-1
[[ -n "${RUNTIME:-}" ]] && runtime=$(xcrun simctl list runtimes | grep "iOS $RUNTIME" | tail -1 | sed 's/.* - //')
udid=$(xcrun simctl create store "$device" $runtime)
sudo mdutil -a -i off > /dev/null 2>&1 || true
say "boot $device"; xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b > /dev/null; say booted; publish
limit 60 xcrun simctl status_bar "$udid" override --time 9:41 --batteryState discharging --batteryLevel 100 \
  --cellularMode active --cellularBars 4 --wifiBars 3 --dataNetwork wifi
limit 120 xcrun simctl addmedia "$udid" /tmp/samples/scan-3.jpg /tmp/samples/scan-2.jpg /tmp/samples/scan-1.jpg
say "media in"; limit 90 xcrun simctl launch "$udid" com.apple.DocumentsApp; sleep 8; say "files app"
shared=~/Library/Developer/CoreSimulator/Devices/$udid/data/Containers/Shared/AppGroup
for m in "$shared"/*/.com.apple.mobile_container_manager.metadata.plist; do
  if [[ $(plutil -extract MCMMetadataIdentifier raw "$m") == group.com.apple.FileProvider.LocalStorage ]]; then
    mkdir -p "$(dirname "$m")/File Provider Storage"
    cp /tmp/samples/*.pdf "$(dirname "$m")/File Provider Storage/"; say "files ready"
  fi
done
limit 60 xcrun simctl terminate "$udid" com.apple.DocumentsApp; publish
# A fresh simulator indexes for minutes; wait until the Mac is calm, so taps and takes are smooth.
# Its photo analysis, search index and Siri are not needed here and eat the whole Mac.
for d in mediaanalysisd photoanalysisd searchd suggestd siriknowledged assistantd biomesyncd duetexpertd knowledgeconstructiond \
         intelligenceplatformd modelcatalogd triald geoanalyticsd healthd chronod newsd; do
  for n in com.apple.$d; do perl -e 'alarm shift; exec @ARGV' 10 xcrun simctl spawn "$udid" launchctl bootout "user/$(id -u)/$n" > /dev/null 2>&1 || true; done
done
top_now
for n in $(seq 12); do
  load=$(sysctl -n vm.loadavg | awk '{print int($2)}'); say "load $load"; publish; (( load < 5 )) && break; sleep 15
done
top_now; publish
export TEST_RUNNER_SHOTS=$out TEST_RUNNER_SAMPLES=/tmp/samples
only=(); for t in $tests; do only+=("-only-testing:StoreMedia/StoreMedia/$t"); done
( while sleep 25; do publish; done ) & pusher=$!
if [[ "$tests" == *Film* ]]; then
  xcrun simctl io "$udid" recordVideo --codec h264 --force /tmp/film.mov > /tmp/rec.log 2>&1 & rec=$!
  for _ in $(seq 40); do grep -qi "recording started" /tmp/rec.log && break; sleep 0.25; done; say "recording $(date -u +%s.%N)"
fi
xcrun simctl spawn "$udid" log stream --style compact --predicate 'eventMessage CONTAINS "WEBDBG"' > $out/web.log 2>/dev/null & 
say "tests: $tests"
xcodebuild test-without-building -project ios/LocalPDF.xcodeproj -scheme StoreMedia -configuration Debug \
  -destination "id=$udid" -derivedDataPath /tmp/dd -parallel-testing-enabled NO "${only[@]}" \
  -test-timeouts-enabled YES -default-test-execution-time-allowance 1500 -maximum-test-execution-time-allowance 1500 \
  > $out/test.log 2>&1 || true
if [[ -n "${rec:-}" ]]; then kill -INT "$rec"; wait "$rec" || true; cat /tmp/rec.log; ls -la /tmp/film.mov; mv /tmp/film.mov $out/film.mov; fi
kill $pusher || true; wait $pusher 2>/dev/null || true
say done
grep -E 'FORM |ASKED|MISSING|CUT|EMPTY|PICKED|DRAG|KEPT|OPENED |BUTTON|SAVE |SAVED|Test Case.*(passed|failed)|error:' $out/test.log | cut -c1-240 > $out/summary.txt || true
cat $out/summary.txt; publish
