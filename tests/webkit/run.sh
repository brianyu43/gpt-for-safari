#!/bin/bash
# Run after "npm run build" in extension/. No Safari profile or network needed.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ! -s extension/dist/content.js ]]; then
  echo "Build extension/dist/content.js before running the WebKit smoke test." >&2
  exit 1
fi
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
out="$PWD/build/webkit-tests"
mkdir -p "$out"
xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" \
  -module-cache-path "$out/modules" tests/webkit/main.swift -o "$out/webkit-check"
"$out/webkit-check"
