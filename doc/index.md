# titan-gpu

`titan-gpu` provides a portable, render-pass 2D/3D GPU rendering API for Titan (`>= 0.6.6, < 0.7`) across five modules: `gpu`, `gpu.math`, `gpu.mesh`, `gpu.batch`, and `gpu.cui`. Natively, `gpu` runs on OpenGL 3.3 core or OpenGL ES 3.0 by resolving entry points through the context owner's loader (`cui.app`, `cui.hud`, SDL, GLFW, or EGL) without linking GL, EGL, or window-system libraries. In the browser (`titan-gpu-browser`), `gpu` drives a borrowed `WebGL2RenderingContext` through `titan.browser` reflection and bounded zero-copy sinks, with zero custom WebAssembly imports and zero authored JavaScript.

```titan module
local cui = import "cui"
local app = import "cui.app"
local gpu = import "gpu"
local gcui = import "gpu.cui"

function main(_args: {string}): integer
  const window = app.create { title = "titan-gpu", width = 640, height = 400 }
  defer window:close()
  const host = gcui.attach(window:ui())
  defer host:close()
  const view = host:viewport()
  defer view:close()
  window:run(function (ui: cui.Context)
    view:show(ui, "viewport", function (target: gpu.Target)
      const dev? = host:device()
      if dev == nil then return end
      dev:pass(target, function (_: gpu.Pass)
      end, gpu.rgba(0.1, 0.14, 0.2, 1.0))
    end, false)
  end)
  return 0
end
```

Follow **Part I** for a step-by-step lesson, consult **Part II** for task recipes, look up exact signatures in **Part III**, and read **Part IV** for context ownership, GL state contracts, and v1 boundaries. If you use a coding agent with `titan-gpu`, load the operational skill shipped at [skills/titan-gpu/SKILL.md](../skills/titan-gpu/SKILL.md).

## Part I — Tutorial

| Tutorial | Summary |
| --- | --- |
| [Your first viewport](tutorials/first-viewport.md) | Build one Titan program that opens a `gpu.cui` viewport, compiles shaders, uploads geometry, and draws an interactive lit quad on native OpenGL and browser WebGL2. |

## Part II — How-to Guides

| Guide | Summary |
| --- | --- |
| [How to render an isometric scene with dynamic lighting and wall cutaway](how-to/isometric-lighting.md) | Draw 2:1 isometric tiles with `gpu.batch`, render a visibility-polygon lightmap with `Batch:fan` and `BLEND_MULTIPLY`, fade foreground walls, and build a manual 2x2 atlas downsample chain with 4-px gutters. |
| [How to build and host a browser app with WebGL2 grants](how-to/browser-and-grants.md) | Compile with `titan-gpu-browser`, compose `gpu/webgl.bindings.mjs` and opt-in `gpu/capture.bindings.mjs`, handle `WEBGL_lose_context` recovery, and understand the shared-context trust boundary. |
| [How to integrate `gpu` with a standalone OpenGL host or `cui.hud`](how-to/standalone-host.md) | Use `gpu.host_context`, `gpu.open_gl`, and `Device:screen_pass` without `cui.app`, or coexist with native `cui.hud` under one `ContextOwner`. |

## Part III — Reference

| Module | Contents |
| --- | --- |
| [`gpu`](reference/gpu.md) | `ContextOwner`, `HostContext`, `Error`, `Device`, `Limits`, `Color`, `Floats`, `Indices`, `Buffer`, `Texture`, `Sampler`, `Shader`, `VertexAttribute`, `VertexLayout`, `UniformBlock`, `UniformField`, `UniformLayout`, `Blend`, `Stencil`, `Pipeline`, `Target`, `Pass`, `open_gl` (native), `open_webgl2` (browser) |
| [`gpu.math`](reference/gpu-math.md) | `Vec2`, `Vec3`, `Vec4`, column-major right-handed `Mat4` for OpenGL clip space (z in [-1, 1]), camera/transform builders, and `iso_project` / `iso_unproject` |
| [`gpu.mesh`](reference/gpu-mesh.md) | `LAYOUT`, `FLOATS_PER_VERTEX`, `Mesh`, `MeshBuffers`, `uv_sphere`, `ring_disc`, `quad`, `box`, `grid_plane`, `torus`, `cone` |
| [`gpu.batch`](reference/gpu-batch.md) | `Batch`, `LAYOUT`, `VIEW`, `FLOATS_PER_VERTEX`, default shaders, `quad_indices`, `pipeline`, dynamic quad/sprite/polygon/fan batching |
| [`gpu.cui`](reference/gpu-cui.md) | `Host`, `attach`, `Viewport`, `Interaction`, zero-copy leased render targets, DPI scaling, pointer/wheel/focus handling |

## Part IV — Explanation

| Topic | Summary |
| --- | --- |
| [About context ownership, GL state, and v1 boundaries](explanation/ownership-and-state.md) | Why epochs and ticketed sections exist, the directional Baseline B contract, allocation-level opacity on textures, transactional viewport leases, and deliberate v1 scope limits. |

## Platforms

| Target | Graphics API | Rock & provider | Notes |
| --- | --- | --- | --- |
| Linux, BSD | OpenGL 3.3 core or OpenGL ES 3.0 | `titan-gpu` (`gpu.so` + `gpu.a`) | Runtime entry-point loader; links only `libc`, `libm`, `libgcc_s` |
| macOS | OpenGL 3.3 core (4.1 core) | `titan-gpu` (`gpu.so` + `gpu.a`) | Runtime loader through `cui.app` (Cocoa) or host context; hosted CI OpenGL lane wired, hardware receipt pending |
| Windows | OpenGL 3.3 core (or ES 3.0) | `titan-gpu` (`gpu.dll`) | MSYS2 CLANG64; runtime loader through `cui.app` (Win32) or host context; hosted CI Mesa OpenGL lane wired, hardware receipt pending |
| Browser | WebGL2 | `titan-gpu-browser` (`gpu.a`) | Ships `gpu/webgl.bindings.mjs` and opt-in `gpu/capture.bindings.mjs` |

Programs that do not import `gpu.cui` load no `cui` module and link no CUI provider.
