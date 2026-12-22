#!/bin/sh
# Native build, linked against the compiled providers: titan-gpu (gpu, gpu.batch, gpu.cui, ...)
# and titan-cui 0.3.0 with its GPU seam. Override the checkouts with GPU_ROOT / CUI_ROOT.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
gpu_root=${GPU_ROOT:-$(cd "$here/../.." && pwd)}
cui_root=${CUI_ROOT:-$(cd "$gpu_root/.." && pwd)/titan-cui}
path="$gpu_root/build/linux-production"
if [ -d "$cui_root/build/linux-production" ]; then
  path="$path;$cui_root/build/linux-production"
fi
export TITAN_PATH_0_7="$path;;"
titanc -q --incremental --tree "$here/src" -o "$here/build/native" --exe "$here/build/native/arcane-library" main
echo "built $here/build/native/arcane-library"
