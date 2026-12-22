#!/bin/sh
# Real input on a native X11 window (Xvfb + xdotool): a click on the scene (keyboard focus and
# click-to-walk), D held for a second (keyboard walking), the wheel over the scene (zoom), a
# drag (pan, frees the camera). The app runs in real time (no --frames); its log shows the
# effects, and shots/x11-input.png are taken by CUI_SCREENSHOT at frame $SHOT_FRAME.
#   tools/input-test.sh [SHOT_FRAME]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
gpu=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui=${CUI_ROOT:-$(cd "$gpu/.." && pwd)/titan-cui}
shot=${1:-400}
npath="$gpu/build/linux-production"
[ -d "$cui/build/linux-production" ] && npath="$npath;$cui/build/linux-production"
export TITAN_PATH_0_7="$npath;;"
mkdir -p "$here/shots" "$here/build"
disp=:$((90 + $$ % 9))
Xvfb "$disp" -screen 0 1280x800x24 >/dev/null 2>&1 &
xvfb=$!
trap 'kill $xvfb 2>/dev/null || true' EXIT
sleep 1
export DISPLAY="$disp"
log="$here/build/input-test.log"
CUI_BACKEND=x11 CUI_SCREENSHOT="$here/shots/x11-input.png" CUI_SCREENSHOT_FRAMES="$shot" \
  "$here/build/native/arcane-library" --input-log > "$log" 2>&1 &
app=$!
sleep 3
win=$(xdotool search --sync --onlyvisible --name "Arcane Library" | head -n 1)
xdotool windowactivate --sync "$win" 2>/dev/null || true
# Click on the hall floor right of the explorer (tile 8, 17): walk there.
xdotool mousemove --window "$win" 770 415 click 1
sleep 2.5
xdotool keydown d
sleep 1.0
xdotool keyup d
sleep 0.3
# Wheel up 3 notches over the scene: zoom in.
xdotool mousemove --window "$win" 900 450 click 4 click 4 click 4
sleep 0.5
# Drag from (900, 450) to (700, 350): pan (frees the camera).
xdotool mousemove --window "$win" 900 450 mousedown 1 sleep 0.15 mousemove --window "$win" 850 420 sleep 0.15 \
  mousemove --window "$win" 780 380 sleep 0.15 mousemove --window "$win" 700 350 sleep 0.15 mouseup 1
sleep 4
kill "$app" 2>/dev/null || true
wait "$app" 2>/dev/null || true
grep -E "^dungeon: (input|frame)" "$log" | tail -n 40
