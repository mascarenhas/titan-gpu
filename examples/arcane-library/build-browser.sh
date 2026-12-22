#!/bin/sh
# Browser build of the SAME source, linked against the compiled browser providers of titan-gpu
# (gpu.a) and titan-cui (cui.a). Output: build/browser/www/ with the image (arcane-library.mjs
# + .wasm), the generated reflection grants (cui/*.bindings.mjs, gpu/gpu-webgl.bindings.mjs)
# and the host page. Override the checkouts with GPU_ROOT / CUI_ROOT.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
gpu=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui=${CUI_ROOT:-$(cd "$gpu/.." && pwd)/titan-cui}
www="$here/build/browser/www"
mkdir -p "$www/cui" "$www/gpu"
bpath="$gpu/build/browser-production"
if [ -d "$cui/build/browser-production/provider" ]; then
  bpath="$bpath;$cui/build/browser-production/provider"
fi
TITAN_PATH_0_7="$bpath" \
  titanc -q --incremental -T browser --tree "$here/src" -o "$here/build/browser/obj" \
  --exe "$www/arcane-library.mjs" main
if [ -d "$cui/gen/browser" ]; then
  cp "$cui"/gen/browser/cui.bindings.mjs "$cui"/gen/browser/cui-page.bindings.mjs \
    "$cui"/gen/browser/cui-webgl.bindings.mjs "$www/cui/"
else
  sdk_b="$(dirname "$(command -v titanc)")/../lib/titan-browser/0.7/cui"
  cp "$sdk_b/cui.bindings.mjs" "$sdk_b/cui-page.bindings.mjs" "$sdk_b/cui-webgl.bindings.mjs" "$www/cui/"
fi
cp "$gpu/web/gpu-webgl.bindings.mjs" "$www/gpu/"
cp "$here/web/index.html" "$here/web/host.mjs" "$www/"
ls -la "$www/arcane-library.wasm" | awk '{print "built " $9 " (" $5 " B)"}'
