#!/bin/sh
# Native screenshots under Xvfb (X11, llvmpipe; RENDERER_OPENGL is forced by the app):
#   tools/capture-native.sh NAME FRAMES [app flags...]
# saves shots/NAME.png at frame FRAMES and the run's log as build/NAME.log.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
gpu=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui=${CUI_ROOT:-$(cd "$gpu/.." && pwd)/titan-cui}
name=$1
frames=$2
shift 2
npath="$gpu/build/linux-production"
[ -d "$cui/build/linux-production" ] && npath="$npath;$cui/build/linux-production"
export TITAN_PATH_0_6="$npath;;"
mkdir -p "$here/shots" "$here/build"
CUI_BACKEND=x11 CUI_SCREENSHOT="$here/shots/$name.png" CUI_SCREENSHOT_FRAMES="$frames" \
  timeout 300 xvfb-run -a -s "-screen 0 1280x800x24" "$here/build/native/arcane-library" \
  --frames=$((frames + 5)) "$@" > "$here/build/$name.log" 2>&1
tail -n 2 "$here/build/$name.log"
