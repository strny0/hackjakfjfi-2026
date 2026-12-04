#!/usr/bin/env bash
# Build the emu2 DOS emulator at a pinned commit into .cache/emu2/emu2, and the same commit with
# tools/emu2-cov.patch (coverage bitmaps, see the patch's src/cov.h) into .cache/emu2/emu2-cov.
# Idempotent: rebuilds a binary only if its stamp (commit + patch hash) changed.
# Usage: tools/build_emu2.sh   (EMU2_REPO=<url or local clone> to build from elsewhere)
set -euo pipefail

COMMIT=9d8698d
REPO=${EMU2_REPO:-https://github.com/dmsc/emu2.git}
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PATCH=$ROOT/tools/emu2-cov.patch
DEST=$ROOT/.cache/emu2
SRC=$DEST/src
SRC_COV=$DEST/src-cov
JOBS=$(nproc 2>/dev/null || echo 2)

mkdir -p "$DEST"
if [[ ! -d $SRC/.git ]]; then
    rm -rf "$SRC"
    git clone --quiet "$REPO" "$SRC"
fi
if ! git -C "$SRC" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
    git -C "$SRC" fetch --quiet origin
fi

# build <src dir> <binary name> <stamp> [patch]
build() {
    local src=$1 bin=$2 stamp=$3 patch=${4:-}
    if [[ -x $DEST/$bin && -f $DEST/$bin.stamp && $(cat "$DEST/$bin.stamp") == "$stamp" ]]; then
        echo "$bin ($stamp) already installed at $DEST/$bin"
        return
    fi
    if [[ $src != "$SRC" ]]; then
        rm -rf "$src"
        git -C "$SRC" worktree prune
        git -C "$SRC" worktree add --quiet --detach "$src" "$COMMIT"
    fi
    git -C "$src" -c advice.detachedHead=false checkout --quiet --force "$COMMIT"
    git -C "$src" clean -qfdx
    [[ -n $patch ]] && git -C "$src" apply "$patch"
    make -C "$src" -j"$JOBS" >/dev/null
    install -m 755 "$src/emu2" "$DEST/$bin"
    echo "$stamp" > "$DEST/$bin.stamp"
    echo "installed $bin ($stamp) at $DEST/$bin"
}

build "$SRC" emu2 "$COMMIT"
build "$SRC_COV" emu2-cov "$COMMIT+$(sha256sum "$PATCH" | cut -c1-12)" "$PATCH"
