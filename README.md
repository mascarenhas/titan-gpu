# titan-gpu

Portable SDL3-GPU-style 2D/3D GPU rendering library for Titan (OpenGL 3.3 Core / OpenGL ES 3 native + WebGL2 browser), with zero-copy `titan-cui` viewport integration.

The `gpu` module offers devices, buffers, textures, samplers, shaders, immutable pipelines,
render targets and scoped render passes. Natively every OpenGL entry point is resolved at run
time through the loader of whoever owns the context (CUI's App, SDL_GL, GLFW, EGL): the provider
links no GL, EGL or window-system library.

In the browser, `gpu.open_webgl2(gl, owner)` opens a device on a borrowed
`WebGL2RenderingContext` handle. The backend calls WebGL2 through `titan.browser` reflection and
its bounded zero-copy upload/readback sinks, with no custom Wasm import and no authored
JavaScript. The page composes the generated manifests next to its other bindings:

| Manifest | Grants |
| --- | --- |
| `gpu-webgl.bindings.mjs` | the WebGL2 calls `gpu` draws with, and `WebGLActiveInfo` `name`, `size`, `type` only |
| `gpu-capture.bindings.mjs` | `readPixels`, for `Device:read_pixels` (opt-in: without it, `read_pixels` raises and the device keeps working) |

```js
import * as gpuWebgl from "./gpu-webgl.bindings.mjs";
import * as gpuCapture from "./gpu-capture.bindings.mjs";
const generated = [gpuWebgl, gpuCapture].map(m => m.createGenerated({}, { allowAmbient: m.requestedGlobalAnchors }));
const instance = create({ ...gpuWebgl.composeBindings(generated, myBindings), directBlobBorrow: true });
```

## Modules

| Module | What it is |
| --- | --- |
| `gpu` | the core API, plus `gpu.uniform_block(name, fields)`: std140 offsets, the GLSL `layout(std140)` declaration and typed staging into `gpu.Floats` |
| `gpu.math` | `Vec2`/`Vec3`/`Mat4` (column-major, right-handed, OpenGL clip `z` in [-1, 1]): `perspective`, `ortho`, `look_at`, `translate`, `scale`, `rotate_x/y/z`, `mul`, `transform_point`, `inverse`, `iso_project`/`iso_unproject` |
| `gpu.mesh` | procedural meshes `{ vertices, indices, layout }`: `uv_sphere`, `ring_disc`, `quad`, `box`, `grid_plane`, `torus`, `cone` |
| `gpu.batch` | a dynamic 2D/isometric batcher: textured and tinted quads, rotated sprites, free quads, polygons and fans (lightmaps), drawn in index ranges; GPU buffers are made again only when outgrown. `quad_indices(n)` serves batchers with a vertex layout of their own |
| `gpu.cui` | `gpu` inside titan-cui: `attach(ui)` gives a `Host` whose `device()` draws on the Context's own GPU context, and whose `viewport()` shows what a device renders in a CUI canvas with no pixel copy |

The pure modules (`gpu.math`, `gpu.mesh`, `gpu.batch` on the CPU side) need no context. A
program that does not import `gpu.cui` loads no CUI module and needs no `cui` provider
(`make consumer` checks it, dynamic and `--static`). Vertex layouts are written with
parentheses, `gpu.vertex_layout({ gpu.attr(...), ... })`: a bare `{ ... }` argument is a named
call.

### A viewport in a CUI app

```lua
local gcui = import "gpu.cui"

const host = gcui.attach(window:ui())
defer host:close()
const view = host:viewport(true)          -- with depth + stencil
defer view:close()
window:run(function (ui: cui.Context)
  if first_frame then view:focus(ui, "scene") end
  const it = view:show(ui, "scene", function (target: gpu.Target)
    const dev? = host:device()            -- the device the target belongs to
    if dev == nil then return end
    dev:pass(target, function (p: gpu.Pass) ... end, gpu.rgba(0.0, 0.0, 0.0, 1.0))
  end, scene_changed, nil, nil, true)     -- dirty, width, height, focusable
  -- it.x/y/w/h (points), it.scale (pixels per point), hovered/pressed/clicked/released,
  -- drag_dx/drag_dy, mouse_x/mouse_y, wheel_x/wheel_y, focused
end)
```

`render` runs only when the picture must change (`dirty`), or once for a new or resized target
even when paused; a collapsed canvas renders nothing and asks for no frames. Each target is an
opaque Image CUI owns, staged completely before it replaces the current one.
`Viewport:paint(d, x, y, w, h, u0, v0, u1, v1)` paints crops of the picture (top-left origin) in
other canvases. `Host:device()` is nil while the Context draws without OpenGL (the software
renderer). A quick click can report `pressed` and `clicked` in one frame: drive drags from
`pressed`/`drag_dx`/`drag_dy`/`released`. Panels stacked over a viewport (`cui.STACK`) should
be `height = cui.FIT`, or they cover the canvas and take its hover and presses.

`examples/viewport-demo` docks the titan-cui issue #1 scene (`iso_room.titan`: a 2:1 isometric
room corner with a door, a CPU visibility-polygon lightmap multiplied over the floor with hard
shadow edges, and front wall tiles that fade in front of the player but keep casting shadows)
next to an inspector. `viewport-demo --opengl` forces CUI's OpenGL renderer, which a software
OpenGL such as Mesa's llvmpipe otherwise does not get.

## Building and testing

Needs Titan 0.6.5 (`titanc` on `PATH`); the browser targets also need the Titan browser SDK,
wasi-sdk 34 (`WASI_SDK_PATH`), `titan-dts-gen`, Node 26+ (`TITAN_NODE`) and a headless Chromium
(`TITAN_CHROME`).

```sh
make                         # build/<platform>-<profile>/gpu.so and gpu.a
make lint                    # strict lint of the provider and the test suites
make test                    # conformance suites on OpenGL 3.3 core and OpenGL ES 3
LIBGL_ALWAYS_SOFTWARE=1 make test   # the same on Mesa llvmpipe
make audit-linux             # NEEDED is libc, libm and libgcc_s only
make browser                 # build/browser-<profile>/gpu.a
make lint-browser            # strict lint for the browser target
make browser-test            # the suites in headless Chromium (WebGL2 on SwiftShader)
make gen                     # regenerate web/*.bindings.mjs from web/*.d.ts
make gen-check               # fail when they are stale or disagree with the backend's calls
make cui-test CUI=DIR        # gpu.cui + the issue #1 scene on a real App: Xvfb X11 and cage Wayland
make examples CUI=DIR        # build/<platform>-<profile>/examples/{viewport-demo,gpu-only}
make consumer                # examples/gpu-only against the provider alone, dynamic and --static
```

`gpu.cui` imports `cui` (titan-cui 0.3.0 or later): either installed in the SDK tree, or a
titan-cui provider directory named with `CUI=DIR` (`CUI_BROWSER=DIR` for the browser targets),
for example `../titan-cui/build/linux-production`. The `cui-test` suites (`tests-cui/`) force
CUI's OpenGL renderer and fail without OpenGL (`GPU_CUI_ALLOW_NO_GL=1` skips instead); they
check the composite and its single V flip, crops at scale 1 and 1.5 (X11 `CUI_SCALE`; on
Wayland the compositor's output scale through `wlr-randr`), ownership against CUI, two hosts,
transactional leases, input, paused and collapsed canvases (no redraw loops), App close and
reopen, and five pixel probes of the issue #1 scene in the target and on screen.
`GPU_SHOTS=DIR` saves their screenshots.

The suites run on a test-only GL host (`tests/gl_host`, never shipped) with one API on both
targets: a counting loader, failure injection and baseline-state checks. Natively it is a
surfaceless EGL context (Linux with Mesa); in the browser it is a WebGL2 canvas whose methods
`tests/browser/gl_host.mjs` wraps before the manifests pin them. `make browser-test` runs every
suite with both manifests, plus the browser-only tests (`*_test.browser.titan`): handle balance,
a restore failure poisoning the device, a real `WEBGL_lose_context` loss and restore, and the
manifest gates. These run with no `gpu` grant, with only CUI's `cui-webgl.bindings.mjs`
(`CUI_WEBGL=FILE`, default `../titan-cui/gen/browser/`), and without the capture grant.

## Layout

| Path | Contents |
| --- | --- |
| `src/gpu/gpu.titan` | public types, constants, `ContextOwner`, `HostContext` |
| `src/gpu/*.titan` | contributors: devices, buffers, textures, pipelines, targets, passes, GL enums |
| `src/gpu/*.native.titan`, `gl.h`, `gl.c` | the OpenGL backend and its private loader (contract at the top of `backend.native.titan`) |
| `src/gpu/*.browser.titan` | the WebGL2 backend (same contract) |
| `web/*.d.ts`, `web/*.bindings.mjs` | the WebGL2 grants and the manifests `titan-dts-gen` generates from them |
| `src/gpu/uniform.titan` | `gpu.uniform_block` (std140) |
| `src/gpu/{math,mesh,batch}/` | `gpu.math`, `gpu.mesh`, `gpu.batch` (pure Titan) |
| `src/gpu/cui/` | `gpu.cui` (`open.native.titan`/`open.browser.titan`: the device and lent texture per target) |
| `tests/` | conformance suites (`*_test.titan`, `kit_*_test.titan` for the helpers), browser-only suites, the GL hosts and the Chromium runner |
| `tests-cui/` | the `gpu.cui` suites and the issue #1 acceptance probes, on a real `cui.app.App` |
| `examples/` | `viewport-demo` (the issue #1 room in a CUI app) and `gpu-only` (no CUI) |
| `titan-gpu-0.1.0-1.rockspec`, `titan-gpu-browser-0.1.0-1.rockspec` | the native and browser rocks (`stage`, `stage-browser`) |
| `scripts/build_gpu.lua` | all build logic (`Makefile` wraps it) |
