#!/bin/bash
# Run on a disposable iPhone simulator. The fixture sender replaces the app root
# in a temporary copy only. The share extension is the real build.
set -euo pipefail
ios="$(cd "$(dirname "$0")/../.." && pwd)"
device="${1:?Pass the UDID of a disposable iPhone simulator}"
out="$(mktemp -d "${TMPDIR:-/tmp}/binder-share.XXXXXX")"
echo "Test project and logs in $out"
rsync -a --exclude=.build --exclude=xcuserdata "$ios/" "$out/ios/"
cd "$out/ios"
cp tools/share-smoke/Host.swift App/
cp tools/share-smoke/ProviderUITests.swift UITests/
sed -i '' 's/^            RootView()/            if ProcessInfo.processInfo.arguments.contains("-fixtureHost") { FixtureHost() } else { RootView()/;s/\.keepsakeAppearance(model.appearance)/.keepsakeAppearance(model.appearance) }/' App/KeepsakeApp.swift
xcodebuild -project Keepsake.xcodeproj -scheme Keepsake -destination "platform=iOS Simulator,id=$device" \
    -derivedDataPath "$out/build" -parallel-testing-enabled NO test -only-testing:KeepsakeUITests/ProviderUITests
