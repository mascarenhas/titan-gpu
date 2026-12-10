# titan-gpu

Portable render-pass 2D/3D GPU rendering for Titan (`>= 0.6.5, < 0.7`):
OpenGL 3.3 core and OpenGL ES 3.0 natively, WebGL2 in the browser, and
zero-copy viewports inside `titan-cui` (`>= 0.3.0, < 0.4`).

Every native OpenGL entry point is resolved at run time through the context
owner's loader (`cui.app`, `cui.hud`, SDL, GLFW, or EGL); the native provider
links no GL, EGL, or window-system library. In the browser, `gpu` drives a
borrowed `WebGL2RenderingContext` through `titan.browser` reflection and its
bounded zero-copy sinks, with zero custom WebAssembly imports and zero authored
JavaScript.

## Quick start

```titan module
local cui = import "cui"
local app = import "cui.app"
local gpu = import "gpu"
local gcui = import "gpu.cui"

function main(_args: {string}): integer
  const window = app.create { title = "Hello GPU", width = 640, height = 400 }
  defer window:close()
  const host = gcui.attach(window:ui())
  defer host:close()
  const view = host:viewport(true)
  defer view:close()
  local first = true
  window:run(function (ui: cui.Context)
    if first then
      view:focus(ui, "scene")
      first = false
    end
    view:show(ui, "scene", function (target: gpu.Target)
      const dev? = host:device()
      if dev == nil then return end
      dev:pass(target, function (_: gpu.Pass)
      end, gpu.rgba(0.08, 0.12, 0.18, 1.0), true)
    end, false, nil, nil, true)
  end)
  return 0
end
```

See the [first viewport tutorial](doc/tutorials/first-viewport.md) to draw
shaders, geometry, and interactive camera controls in this window.

## Modules

| Module | Summary |
| --- | --- |
| [`gpu`](doc/reference/gpu.md) | Core render-pass API (`Device`, `Buffer`, `Texture`, `Sampler`, `Shader`, `Pipeline`, `Target`, `Pass`), `ContextOwner` / `HostContext`, and `gpu.uniform_block` (std140 layouts) |
| [`gpu.math`](doc/reference/gpu-math.md) | `Vec2`, `Vec3`, `Vec4`, column-major right-handed `Mat4` for OpenGL clip space (z in [-1, 1]), and 2:1 isometric projection (`iso_project`, `iso_unproject`) |
| [`gpu.mesh`](doc/reference/gpu-mesh.md) | Procedural meshes (`uv_sphere`, `ring_disc`, `quad`, `box`, `grid_plane`, `torus`, `cone`) and `Mesh:upload` / `MeshBuffers:draw` |
| [`gpu.batch`](doc/reference/gpu-batch.md) | Dynamic 2D/isometric sprite, quad, convex-polygon, and triangle-fan batcher (`Batch`, `pipeline`, `quad_indices`) |
| [`gpu.cui`](doc/reference/gpu-cui.md) | Zero-copy `titan-cui` integration (`Host`, `Viewport`, `Interaction`) over a `cui.Context`'s GPU context |

`gpu.math`, `gpu.mesh`, and the CPU side of `gpu.batch` require no GPU context.
Programs that do not import `gpu.cui` load no CUI module and link no CUI
provider (verified dynamically and with `titanc --static` by `make consumer`).
Write vertex layouts with parentheses, `gpu.vertex_layout({ gpu.attr(...), ... })`:
a bare `{ ... }` argument in Titan is a named call.

## Installation

Install the native rock (which depends on `titan >= 0.6.5, < 0.7` and
`titan-cui >= 0.3.0, < 0.4`), and optionally the browser companion rock:

```sh
luarocks install titan-gpu
luarocks install titan-gpu-browser   # optional: WebAssembly / WebGL2 target
```

`titan-gpu-browser` installs `gpu.a` and two generated WebGL2 grant manifests
under `$(titanc --print-root)/lib/titan-browser/0.6/gpu/`:

| Installed manifest | Source checkout path | Grants |
| --- | --- | --- |
| `gpu/webgl.bindings.mjs` | `web/gpu-webgl.bindings.mjs` | WebGL2 calls `gpu` draws with and `WebGLActiveInfo` (`name`, `size`, `type`) only |
| `gpu/capture.bindings.mjs` | `web/gpu-capture.bindings.mjs` | `readPixels`, opt-in for `Device:read_pixels` |

Compose the manifests next to the context owner's bindings (for example CUI's
`cui-webgl.bindings.mjs`) and pass `directBlobBorrow: true` to `create(...)`:

```js
import * as gpuWebgl from "./gpu/webgl.bindings.mjs";
import * as gpuCapture from "./gpu/capture.bindings.mjs";
const generated = [gpuWebgl, gpuCapture].map(
  m => m.createGenerated({}, { allowAmbient: m.requestedGlobalAnchors }),
);
const instance = create({ ...gpuWebgl.composeBindings(generated, myBindings), directBlobBorrow: true });
```

See [How to build and host a browser app with WebGL2 grants](doc/how-to/browser-and-grants.md)
for full browser packaging and context-loss recovery.

## Documentation & agent skill

- **[Manual index (`doc/index.md`)](doc/index.md)** — Tutorial, how-to guides,
  complete API reference, and ownership/state architecture.
- **[Agent skill (`skills/titan-gpu/SKILL.md`)](skills/titan-gpu/SKILL.md)** —
  Operational rules, exact signatures, and common traps for coding agents.

## Building and testing from a checkout

Requires Titan 0.6.5 (`titanc` on `PATH`); browser targets also require the
Titan browser SDK, wasi-sdk 34 (`WASI_SDK_PATH`), `titan-dts-gen`, Node 26+
(`TITAN_NODE`), and headless Chromium (`TITAN_CHROME`).

```sh
make                                # build/<platform>-<profile>/gpu.so and gpu.a
make lint                           # strict lint of provider and test suites
make test                           # conformance suites on OpenGL 3.3 core and OpenGL ES 3
LIBGL_ALWAYS_SOFTWARE=1 make test   # conformance suites on Mesa llvmpipe
make audit-linux                    # verify NEEDED is libc, libm, and libgcc_s only
make browser                        # build/browser-<profile>/gpu.a
make lint-browser                   # strict lint for the browser target
make browser-test                   # suites and grant gates in headless Chromium (WebGL2)
make gen                            # regenerate web/*.bindings.mjs from web/*.d.ts
make gen-check                      # verify manifests match .d.ts and backend invocations
make cui-test CUI=DIR               # gpu.cui + isometric room (linux: Xvfb X11 & cage Wayland; macos: cocoa; windows: win32)
make examples CUI=DIR               # build native examples: viewport-demo, gpu-only, and gravity-assist
make browser-examples CUI_BROWSER=DIR # build browser gravity-assist into build/browser-*/examples/gravity-assist/www
make gravity-test CUI=DIR CUI_BROWSER=DIR CHROME=... # build and run gravity-assist X11/Wayland/Chromium oracle suite
make consumer                       # build/run examples/gpu-only without cui on TITAN_PATH_0_6 (dynamic & --static)
lua scripts/doc_check.lua           # verify 100% reference coverage & strict-lint all doc snippets
```

Pass `CUI=DIR` (native) or `CUI_BROWSER=DIR` (browser) to point at an
uninstalled `titan-cui` checkout provider instead of the SDK tree. Set
`GPU_SHOTS=DIR` with `make cui-test` to save verification screenshots.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/gpu/` | Core `gpu` module, native GL 3.3 / ES 3 backend (`*.native.titan`, private `gl.h`/`gl.c`), WebGL2 backend (`*.browser.titan`), and `uniform.titan` |
| `src/gpu/{math,mesh,batch}/` | Pure-Titan `gpu.math`, `gpu.mesh`, and `gpu.batch` modules |
| `src/gpu/cui/` | `gpu.cui` zero-copy CUI host and viewport integration |
| `web/` | Source `.d.ts` grant declarations and generated `gpu-{webgl,capture}.bindings.mjs` |
| `doc/` | Diátaxis manual (tutorial, how-to guides, reference, explanation) |
| `skills/titan-gpu/SKILL.md` | Agent skill cartridge |
| `examples/` | `viewport-demo` (docked 2:1 isometric room), `gpu-only`, `gravity-assist` (portable 3D slingshot), and `arcane-library` (live isometric dungeon + dynamic visibility lighting) |
| `tests/`, `tests-cui/` | Conformance, browser grant/loss, and `gpu.cui` acceptance suites |
| `scripts/` | `build_gpu.lua` (build/test/stage driver) and `doc_check.lua` (API coverage and snippet lint gate) |
| `titan-gpu-*.rockspec` | Native and browser LuaRocks format 3.0 rockspecs |

## License

[MIT](LICENSE).
