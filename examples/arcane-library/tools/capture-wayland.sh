#!/bin/sh
# Native screenshots on Wayland (cage headless compositor; EGL on llvmpipe):
#   tools/capture-wayland.sh NAME FRAMES [app flags...]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
gpu=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui=${CUI_ROOT:-$(cd "$gpu/.." && pwd)/titan-cui}
name=$1
frames=$2
shift 2
npath="$gpu/build/linux-production"
[ -d "$cui/build/linux-production" ] && npath="$npath;$cui/build/linux-production"
export TITAN_PATH_0_7="$npath;;"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$(mktemp -d)}"
mkdir -p "$here/shots" "$here/build"
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman CUI_BACKEND=wayland \
  CUI_SCREENSHOT="$here/shots/$name.png" CUI_SCREENSHOT_FRAMES="$frames" \
  timeout 300 cage -- "$here/build/native/arcane-library" --frames=$((frames + 5)) "$@" > "$here/build/$name.log" 2>&1
grep -E "^dungeon: (device|frame)|cui: saved" "$here/build/$name.log" | tail -n 3
