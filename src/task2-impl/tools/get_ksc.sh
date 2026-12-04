#!/usr/bin/env bash
# Fetch kaitai-struct-compiler 0.11 and a user-space JRE into ~/.cache (no sudo, no system Java),
# then optionally compile spec/*.ksy (hawk1.ksy, hawk2.ksy) to Python with --read-write.
#
#   tools/get_ksc.sh                 # install only; prints the ksc path
#   tools/get_ksc.sh compile [OUT]   # also compile every spec/*.ksy into OUT (default: build/ksy)
set -euo pipefail

KSC_VER=0.11
JRE_MAJOR=21
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/hawk-ksc"
KSC_DIR="$CACHE/kaitai-struct-compiler-$KSC_VER"
JRE_DIR="$CACHE/jre-$JRE_MAJOR"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$CACHE"

if [ ! -x "$JRE_DIR/bin/java" ]; then
    arch=$(uname -m); case "$arch" in x86_64) arch=x64 ;; aarch64) arch=aarch64 ;; esac
    tmp=$(mktemp -d "$CACHE/jre.XXXX")
    curl -fsSL -o "$tmp/jre.tar.gz" \
        "https://api.adoptium.net/v3/binary/latest/$JRE_MAJOR/ga/linux/$arch/jre/hotspot/normal/eclipse"
    mkdir "$tmp/x" && tar -xzf "$tmp/jre.tar.gz" -C "$tmp/x"
    rm -rf "$JRE_DIR" && mv "$tmp/x"/* "$JRE_DIR" && rm -rf "$tmp"
fi

if [ ! -x "$KSC_DIR/bin/kaitai-struct-compiler" ]; then
    tmp=$(mktemp -d "$CACHE/ksc.XXXX")
    curl -fsSL -o "$tmp/ksc.zip" \
        "https://github.com/kaitai-io/kaitai_struct_compiler/releases/download/$KSC_VER/kaitai-struct-compiler-$KSC_VER.zip"
    python3 -I -m zipfile -e "$tmp/ksc.zip" "$tmp/x"
    rm -rf "$KSC_DIR" && mv "$tmp/x/kaitai-struct-compiler-$KSC_VER" "$KSC_DIR" && rm -rf "$tmp"
    chmod +x "$KSC_DIR/bin/kaitai-struct-compiler"
fi

ksc() { JAVA_HOME="$JRE_DIR" PATH="$JRE_DIR/bin:$PATH" "$KSC_DIR/bin/kaitai-struct-compiler" "$@"; }

if [ "${1:-}" = compile ]; then
    out="${2:-$HERE/build/ksy}"
    mkdir -p "$out"
    ksc -t python --read-write --outdir "$out" "$HERE"/spec/*.ksy
    echo "compiled -> $out (runtime: uv pip install 'kaitaistruct==0.11')"
else
    ksc --version
    echo "$KSC_DIR/bin/kaitai-struct-compiler (JAVA_HOME=$JRE_DIR)"
fi
