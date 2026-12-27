#!/bin/zsh
# Compile shared native sources with offline tests. No active profile, OAuth or Keychain access.
set -euo pipefail
ROOT=${0:A:h:h}
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
OUT="$ROOT/build/native-tests"
mkdir -p "$OUT"
SRC=("$ROOT"/native/SafariAgent/Core/*.swift "$ROOT"/native/SafariAgent/Providers/*.swift)
xcrun swiftc -swift-version 5 -module-cache-path "$OUT/module-cache" -o "$OUT/NativeTests" \
  "${SRC[@]}" "$ROOT/native/Tests/main.swift" -framework SafariServices
"$OUT/NativeTests" "$@"
