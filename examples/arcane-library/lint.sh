#!/bin/sh
# Strict lint of the example (every rule on, warnings and hints denied), native and browser,
# against the compiled gpu and cui providers.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
gpu=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui=${CUI_ROOT:-$(cd "$gpu/.." && pwd)/titan-cui}
modules="main dungeon.renderer dungeon.map dungeon.sight dungeon.explorer dungeon.atlas dungeon.inflate dungeon.level dungeon.atlas_data"
lint="--lint --lint-enable=all --lint-deny=warnings --lint-deny=hints"
npath="$gpu/build/linux-production"
[ -d "$cui/build/linux-production" ] && npath="$npath;$cui/build/linux-production"
bpath="$gpu/build/browser-production"
[ -d "$cui/build/browser-production/provider" ] && bpath="$bpath;$cui/build/browser-production/provider"
TITAN_PATH_0_6="$npath;;" titanc $lint -t "$here/src" $modules
echo "lint (native): clean"
TITAN_PATH_0_6="$bpath" titanc $lint -T browser -t "$here/src" $modules
echo "lint (browser): clean"
