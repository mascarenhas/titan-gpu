#!/usr/bin/env bash
# Install titan-gpu (and with GPU_SMOKE_BROWSER=1, titan-gpu-browser) through LuaRocks
# into a dedicated scratch Titan SDK that already holds titan + titan-cui >= 0.3.0
# (and titan-browser + titan-cui-browser >= 0.3.0 for browser smoke).
#
# Checks:
# 1. Refuses ~/.local/titan and verifies TITAN_PREFIX is an isolated installed SDK.
# 2. Packs and installs titan-gpu-0.2.1-1.src.rock from this checkout.
# 3. Verifies dist/modules, LICENSE, doc/, examples/, skills/ payload.
# 4. Builds & runs examples/gpu-only against the installed SDK alone (dynamic and
#    --static on POSIX; dynamic on Windows) with zero cui/GL/EGL NEEDED on Linux.
# 5. Builds & typechecks an outside gpu.cui consumer against the installed SDK alone.
# 6. With GPU_SMOKE_BROWSER=1: packs & installs titan-gpu-browser-0.2.1-1.src.rock,
#    verifies lib/titan-browser/0.6/{gpu.a,gpu/webgl.bindings.mjs,gpu/capture.bindings.mjs,gpu/LICENSE},
#    links an outside gpu+cui browser consumer against the installed SDK alone (0 custom
#    Wasm imports), and uninstalls both rocks leaving zero gpu residue.
#
#   TITAN_PREFIX=/path/to/scratch-sdk .github/scripts/package-smoke.sh [WORK_DIR]
set -euo pipefail

unset ROCKS_TREE TITAN_ROOT TITANC TITAN_PATH TITAN_PATH_0_6 TITAN_EXTRA_CPPFLAGS TITAN_TARGET \
  TITAN_NO_LINE_DIRECTIVES LUA_PATH LUA_CPATH LUA_PATH_5_5 LUA_CPATH_5_5 LUA_INIT LUA_INIT_5_5 \
  LUAROCKS_CONFIG LUAROCKS_CONFIG_5_5 LUAROCKS_SYSCONFDIR

die() { echo "package-smoke: $*" >&2; exit 1; }

repo=$(cd "$(dirname "$0")/../.." && pwd)
rockspec=titan-gpu-0.2.1-1.rockspec
browser_rockspec=titan-gpu-browser-0.2.1-1.rockspec
smoke_browser=${GPU_SMOKE_BROWSER:-0}
case $smoke_browser in 0 | 1) ;; *) die "GPU_SMOKE_BROWSER must be 0 or 1" ;; esac

case $(uname -s) in
  Linux | Darwin | FreeBSD | NetBSD | OpenBSD | DragonFly) windows=0 ;;
  MINGW* | MSYS*) windows=1 ;;
  *) die "unsupported host $(uname -s)" ;;
esac

to_unix() { if ((windows)); then cygpath -u "$1"; else printf '%s\n' "$1"; fi; }
to_mixed() { if ((windows)); then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }

[ -n "${TITAN_PREFIX:-}" ] || die "TITAN_PREFIX must point to a scratch Titan SDK"
prefix_u=$(cd "$(to_unix "$TITAN_PREFIX")" 2>/dev/null && pwd -P) || die "TITAN_PREFIX does not exist: $TITAN_PREFIX"
prefix_m=$(to_mixed "$prefix_u")

if [ -d "$HOME/.local/titan" ]; then
  home_sdk=$(cd "$HOME/.local/titan" && pwd -P)
  [ "$prefix_u" != "$home_sdk" ] || die "refusing to mutate developer SDK $home_sdk"
fi

export PATH="$prefix_u/bin:$PATH"
if ((windows)); then
  titanc="$prefix_u/bin/titanc.exe"
  luarocks="$prefix_u/bin/luarocks.exe"
  lua_bin="$prefix_u/bin/lua.exe"
  uninstall="$prefix_u/bin/titan-uninstall.bat"
  lr_tree="$prefix_m"
  [ -f "$prefix_u/etc/luarocks/config-5.5.lua" ] || die "missing $prefix_m/etc/luarocks/config-5.5.lua"
  lr_cfg="$prefix_m/etc/luarocks/config-5.5.lua"
  exe_ext=".exe"
else
  titanc="$prefix_u/bin/titanc"
  luarocks="$prefix_u/bin/luarocks"
  lua_bin="$prefix_u/bin/lua"
  uninstall="$prefix_u/bin/titan-uninstall"
  lr_tree="$prefix_u"
  lr_cfg=""
  exe_ext=""
fi

[ -x "$titanc" ] || die "missing $titanc"
[ -x "$luarocks" ] || die "missing $luarocks"
[ -x "$lua_bin" ] || die "missing $lua_bin"

root=$("$titanc" --print-root | tr -d '\r')
[ "$(to_mixed "$root")" = "$prefix_m" ] || die "titanc --print-root ($root) != TITAN_PREFIX ($prefix_m)"

auto_work=0
if [ $# -ge 1 ] && [ -n "$1" ]; then
  [ ! -e "$1" ] || die "workspace must not already exist: $1"
  mkdir -p "$1"
  work=$(cd "$1" && pwd -P)
else
  auto_work=1
  work=$(mktemp -d "${TMPDIR:-/tmp}/gpu-package-smoke.XXXXXX")
  work=$(cd "$work" && pwd -P)
fi

lr() {
  if ((windows)); then
    LUAROCKS_CONFIG="$lr_cfg" "$luarocks" --lua-version=5.5 --tree="$lr_tree" "$@"
  else
    "$luarocks" --lua-version=5.5 --tree="$lr_tree" "$@"
  fi
}

remove_rock() {
  if ((windows)); then
    MSYS2_ARG_CONV_EXCL='*' cmd.exe /d /c "$(cygpath -w "$uninstall") $1 0.2.1-1"
  else
    "$uninstall" "$1" 0.2.1-1
  fi
}

installed_native=0
installed_browser=0
cleanup() {
  local rc=$?
  if ((installed_browser)) && lr show titan-gpu-browser >/dev/null 2>&1; then
    echo "package-smoke: removing titan-gpu-browser after failure" >&2
    remove_rock titan-gpu-browser >&2 || true
  fi
  if ((installed_native)) && lr show titan-gpu >/dev/null 2>&1; then
    echo "package-smoke: removing titan-gpu after failure" >&2
    remove_rock titan-gpu >&2 || true
  fi
  rm -rf "$work"
  exit "$rc"
}
trap cleanup EXIT

# Preflight: refuse to mutate an SDK that already holds titan-gpu or titan-gpu-browser.
! lr show titan-gpu >/dev/null 2>&1 || die "titan-gpu is already installed in $prefix_m"
! lr show titan-gpu-browser >/dev/null 2>&1 || die "titan-gpu-browser is already installed in $prefix_m"
[ ! -e "$prefix_u/lib/titan/0.6/gpu.so" ] && [ ! -e "$prefix_u/lib/titan/0.6/gpu.a" ] && \
  [ ! -e "$prefix_u/lib/titan/0.6/gpu.dll" ] || die "pre-existing native gpu provider in $prefix_m"
if ((smoke_browser)); then
  [ ! -e "$prefix_u/lib/titan-browser/0.6/gpu.a" ] && [ ! -e "$prefix_u/lib/titan-browser/0.6/gpu" ] || \
    die "pre-existing browser gpu provider in $prefix_m"
fi

src="$work/src"
git clone -q --no-hardlinks "$repo" "$src"
git -C "$src" -c user.name=smoke -c user.email=smoke@local -c tag.gpgsign=false tag -f v0.2.1 HEAD >/dev/null
if ((windows)); then
  src_url="git+file://$(cygpath -m "$src")"
else
  src_url="git+file://$src"
fi

rewrite_rockspec() {
  local in_file=$1 out_file=$2
  "$lua_bin" - "$in_file" "$out_file" "$src_url" <<'LUA'
local in_path, out_path, url = arg[1], arg[2], arg[3]
local f = assert(io.open(in_path, "rb"))
local s = f:read("a"); f:close()
local n
s, n = s:gsub('url%s*=%s*"[^"]+"', 'url = "' .. url .. '"', 1)
assert(n == 1, "failed to rewrite source.url in " .. in_path)
local out = assert(io.open(out_path, "wb"))
assert(out:write(s)); out:close()
LUA
}

pack_dir="$work/pack"
mkdir -p "$pack_dir"
rewrite_rockspec "$src/$rockspec" "$pack_dir/$rockspec"
(cd "$pack_dir" && lr pack "$rockspec")
native_rock="$pack_dir/titan-gpu-0.2.1-1.src.rock"
[ -f "$native_rock" ] || die "missing packed $native_rock"

echo "package-smoke: installing titan-gpu-0.2.1-1 into $prefix_m"
installed_native=1
(cd "$pack_dir" && lr install "$native_rock")
if ((windows)); then
  [ -f "$prefix_u/lib/titan/0.6/gpu.dll" ] || die "gpu.dll not published"
else
  [ -f "$prefix_u/lib/titan/0.6/gpu.so" ] || die "gpu.so not published"
  [ -f "$prefix_u/lib/titan/0.6/gpu.a" ] || die "gpu.a not published"
fi
rock_dir="$prefix_u/lib/luarocks/rocks-5.5/titan-gpu/0.2.1-1"
[ -f "$rock_dir/LICENSE" ] || die "LICENSE missing from rock dir"
[ -f "$rock_dir/doc/index.md" ] || die "doc/index.md missing from rock dir"
[ -f "$rock_dir/skills/titan-gpu/SKILL.md" ] || die "skills/titan-gpu/SKILL.md missing from rock dir"
[ -f "$rock_dir/examples/gpu-only/main.titan" ] || die "examples/gpu-only/main.titan missing from rock dir"

# Outside consumer 1: gpu-only from the installed rock's examples/, no cui needed.
modes="dynamic"
if ((!windows)); then modes="dynamic static"; fi
for mode in $modes; do
  cdir="$work/consumer-$mode"
  mkdir -p "$cdir"
  exe="$cdir/gpu-only$exe_ext"
  extra=()
  if [ "$mode" = "static" ]; then extra+=(--static); fi
  "$titanc" -q -o "$cdir" --tree "$rock_dir/examples/gpu-only" "${extra[@]}" --exe "$exe" main
  "$exe"
  if [ "$(uname -s)" = "Linux" ]; then
    bad=$(readelf -d "$exe" | awk -F'[][]' '/\(NEEDED\)/ { print $2 }' | grep -E 'cui|GL|EGL' || true)
    [ -z "$bad" ] || die "consumer ($mode) unexpectedly needs: $bad"
  fi
done

# Outside consumer 2: gpu.cui consumer compiled against installed SDK providers alone.
cui_dir="$work/consumer-cui"
mkdir -p "$cui_dir"
cat >"$cui_dir/main.titan" <<'TITAN'
local io = import "io"
local cui = import "cui"
local gpucui = import "gpu.cui"
local gmath = import "gpu.math"

function main(args: {string}): integer
  const ui = cui.Context.offscreen(320, 200)
  defer ui:close()
  const host = gpucui.attach(ui)
  defer host:close()
  const vp = host:viewport(true)
  defer vp:close()
  const m = gmath.perspective(1.0, 1.5, 0.1, 100.0)
  if m.m0 == 0.0 then return 1 end
  -- Offscreen Context has no GL context, so Host:device() cleanly returns nil.
  if host:device() ~= nil then return 2 end
  io.print("smoke-cui: ok cui=" .. cui.VERSION)
  return 0
end
TITAN
"$titanc" -q -o "$cui_dir/out" --tree "$cui_dir" --exe "$cui_dir/consumer-cui$exe_ext" main
"$cui_dir/consumer-cui$exe_ext"

if ((smoke_browser)); then
  rewrite_rockspec "$src/$browser_rockspec" "$pack_dir/$browser_rockspec"
  (cd "$pack_dir" && lr pack "$browser_rockspec")
  browser_rock="$pack_dir/titan-gpu-browser-0.2.1-1.src.rock"
  [ -f "$browser_rock" ] || die "missing packed $browser_rock"

  echo "package-smoke: installing titan-gpu-browser-0.2.1-1 into $prefix_m"
  installed_browser=1
  (cd "$pack_dir" && lr install "$browser_rock")

  bdir="$prefix_u/lib/titan-browser/0.6"
  [ -s "$bdir/gpu.a" ] || die "browser gpu.a not published"
  [ -s "$bdir/gpu/webgl.bindings.mjs" ] || die "browser gpu/webgl.bindings.mjs not published"
  [ -s "$bdir/gpu/capture.bindings.mjs" ] || die "browser gpu/capture.bindings.mjs not published"
  [ -s "$bdir/gpu/LICENSE" ] || die "browser gpu/LICENSE not published"

  # Link the outside gpu.cui consumer for --target browser against installed SDK alone.
  bcons="$work/consumer-browser"
  mkdir -p "$bcons"
  "$titanc" -q -T browser -o "$bcons/obj" --tree "$cui_dir" --exe "$bcons/app.mjs" main
  [ -s "$bcons/app.wasm" ] || die "browser consumer app.wasm missing"
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const mod = new WebAssembly.Module(fs.readFileSync(process.argv[1]));
      const bad = WebAssembly.Module.imports(mod).filter(
        i => !(i.module === "wasi_snapshot_preview1" || (i.module === "env" && i.name.startsWith("titan_")))
      );
      if (bad.length) { console.error("unexpected custom Wasm imports:", bad); process.exit(1); }
    ' "$bcons/app.wasm"
  fi

  # Uninstall browser rock first (dependency order).
  remove_rock titan-gpu-browser
  installed_browser=0
  [ ! -e "$bdir/gpu.a" ] || die "gpu.a remained after uninstall"
  [ ! -e "$bdir/gpu" ] || die "browser gpu/ directory remained after uninstall"
fi

remove_rock titan-gpu
installed_native=0
[ ! -e "$prefix_u/lib/titan/0.6/gpu.so" ] || die "gpu.so remained after uninstall"
[ ! -e "$prefix_u/lib/titan/0.6/gpu.a" ] || die "gpu.a remained after uninstall"
[ ! -e "$prefix_u/lib/titan/0.6/gpu.dll" ] || die "gpu.dll remained after uninstall"
echo "package-smoke: PASS"
