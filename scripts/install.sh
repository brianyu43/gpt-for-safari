#!/bin/zsh
# Install this build without modifying an existing installation or opening Safari.
set -euo pipefail
ROOT=${0:A:h:h}
CONFIG=${1:-Release}
[[ "$CONFIG" = Debug || "$CONFIG" = Release ]] || exit 2
SRC="$ROOT/build/DerivedData/Build/Products/$CONFIG/GPT for Safari.app"
DEST="${LUMA_INSTALL_DIR:-$HOME/Applications}/GPT for Safari.app"
[[ -d "$SRC" ]] || { echo "Build GPT for Safari first with scripts/build.sh." >&2; exit 1; }
[[ ! -e "$DEST" && ! -L "$DEST" ]] || { echo "Installation already exists at $DEST. It was left untouched." >&2; exit 1; }
codesign --verify --deep --strict "$SRC"
mkdir -p "${DEST:h}"
ditto --norsrc --noextattr --noacl "$SRC" "$DEST"
codesign --verify --deep --strict "$DEST"
echo "Installed $DEST"
