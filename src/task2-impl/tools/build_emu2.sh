#!/usr/bin/env bash
# Build the emu2 DOS emulator at a pinned commit and install it to .cache/emu2/emu2.
# Idempotent: does nothing if the installed binary was built from the pinned commit.
# Usage: tools/build_emu2.sh   (EMU2_REPO=<url or local clone> to build from elsewhere)
set -euo pipefail

COMMIT=9d8698d
REPO=${EMU2_REPO:-https://github.com/dmsc/emu2.git}
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DEST=$ROOT/.cache/emu2
SRC=$DEST/src
STAMP=$DEST/emu2.commit

if [[ -x $DEST/emu2 && -f $STAMP && $(cat "$STAMP") == "$COMMIT" ]]; then
    echo "emu2 $COMMIT already installed at $DEST/emu2"
    exit 0
fi

mkdir -p "$DEST"
if [[ ! -d $SRC/.git ]]; then
    rm -rf "$SRC"
    git clone --quiet "$REPO" "$SRC"
fi
if ! git -C "$SRC" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
    git -C "$SRC" fetch --quiet origin
fi
git -C "$SRC" -c advice.detachedHead=false checkout --quiet "$COMMIT"
make -C "$SRC" clean >/dev/null 2>&1 || true
make -C "$SRC" -j"$(nproc 2>/dev/null || echo 2)"
install -m 755 "$SRC/emu2" "$DEST/emu2"
echo "$COMMIT" > "$STAMP"
echo "installed emu2 $COMMIT at $DEST/emu2"
