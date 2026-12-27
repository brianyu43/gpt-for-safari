#!/bin/zsh
# Reuse the enrolled local identity unless the caller explicitly selects a
# signing configuration. Builds never create identities or change trust.
set -euo pipefail
ROOT=${0:A:h:h}
CONFIG=${1:-Release}
[[ "$CONFIG" = Debug || "$CONFIG" = Release ]] || { echo "Usage: scripts/build.sh [Debug|Release]" >&2; exit 2; }
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
[[ -x "$DEVELOPER_DIR/usr/bin/xcodebuild" ]] || { echo "Set DEVELOPER_DIR to the full Xcode developer directory." >&2; exit 1; }

SIGNING_DIR="$HOME/Library/Application Support/Luma/Signing"
PIN="$SIGNING_DIR/identity.sha1"
SIGN_ARGS=(CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="${SIGN_IDENTITY:--}")
LOCAL_SIGNER=""
if [[ -n "${TEAM_ID:-}" ]]; then
  SIGN_ARGS=(CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$TEAM_ID" CODE_SIGN_IDENTITY="Apple Development")
elif [[ -z "${SIGN_IDENTITY:-}" && -d "$SIGNING_DIR" ]]; then
  if [[ ! -r "$PIN" || ! -r "$SIGNING_DIR/signer.cer" ]]; then
    echo "Local signing enrollment is incomplete. Stopping before replacing the current app." >&2
    exit 1
  fi
  LOCAL_SIGNER="$(<"$PIN")"
  if [[ ! "$LOCAL_SIGNER" =~ '^[A-F0-9]{40}$' ]] ||
     [[ "$(/usr/bin/openssl x509 -inform DER -in "$SIGNING_DIR/signer.cer" -fingerprint -sha1 -noout | /usr/bin/cut -d= -f2 | /usr/bin/tr -d :)" != "$LOCAL_SIGNER" ]] ||
     ! /usr/bin/security find-identity -v -p codesigning "$HOME/Library/Keychains/login.keychain-db" | /usr/bin/awk -v pin="$LOCAL_SIGNER" '$2 == pin {seen=1} END {exit !seen}'; then
    echo "The pinned GPT for Safari identity is unavailable. Check the login Keychain." >&2
    exit 1
  fi
  if [[ ! -f "$SIGNING_DIR/signer.cer" ]] || ! /usr/bin/openssl x509 -in "$SIGNING_DIR/signer.cer" -inform DER -noout -checkend 0 >/dev/null; then
    echo "The local signing certificate is invalid or expired." >&2
    exit 1
  fi
  # Xcode's automatic signing expects an Apple team. Sign both bundles
  # explicitly with the same local identity, from the inside out.
  SIGN_ARGS=(CODE_SIGNING_ALLOWED=NO)
fi

cd "$ROOT/extension"
[[ -d node_modules ]] || npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
cd "$ROOT/native"
xcodebuild -project SafariAgent.xcodeproj -scheme SafariAgent -configuration "$CONFIG" \
  -derivedDataPath "$ROOT/build/DerivedData" "${SIGN_ARGS[@]}" build -quiet
APP="$ROOT/build/DerivedData/Build/Products/$CONFIG/GPT for Safari.app"
EXT="$APP/Contents/PlugIns/SafariAgentExtension.appex"
if [[ -n "$LOCAL_SIGNER" ]]; then
  function sign_local_bundle() {
    local bundle="$1" identifier="$2" entitlements="$3"
    local requirement="identifier \"${identifier}\" and certificate leaf = H\"${LOCAL_SIGNER}\""
    [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist")" == "$identifier" ]] || return 1
    /usr/bin/codesign --force --sign "$LOCAL_SIGNER" --timestamp=none --options runtime \
      --entitlements "$entitlements" --requirements "=designated => $requirement" "$bundle"
    /usr/bin/codesign --verify --strict --test-requirement "=$requirement" "$bundle"
  }
  sign_local_bundle "$EXT" app.safarigpt.Luma.Extension SafariAgentExtension/SafariAgentExtension.entitlements
  sign_local_bundle "$APP" app.safarigpt.Luma SafariAgent/SafariAgent.entitlements
fi
for resource in manifest.json panel.html panel.css panel.js shortcut.js content.js background.js THIRD_PARTY_NOTICES.txt; do
  cmp "$ROOT/extension/dist/$resource" "$EXT/Contents/Resources/$resource"
done
codesign --verify --strict --deep "$APP"
ditto -c -k --norsrc --keepParent "$APP" "$ROOT/build/GPT for Safari-$CONFIG.zip"
echo "Built $APP"
echo "Archive $ROOT/build/GPT for Safari-$CONFIG.zip"
