---
name: titan-gpu
description: Build, review, and test portable 2D/3D GPU rendering in Titan 0.6.6+ with titan-gpu 0.2 (gpu, gpu.math, gpu.mesh, gpu.batch, gpu.cui) and titan-gpu-browser on native OpenGL 3.3 core / ES 3.0 and browser WebGL2. Covers ContextOwner epochs and ticketed passes, std140 uniform_block, immutable pipelines, allocation-opaque Targets, zero-copy gpu.cui Viewports and Interaction state, browser reflection grant manifests, WEBGL_lose_context recovery, and standalone / cui.hud host integration.
---

# Using `titan-gpu`

Load `titan-programmer` first for Titan syntax (and `titan-cui` when combining with CUI widgets). Operational guide for `titan-gpu 0.2` on Titan `0.6.6+`: native OpenGL 3.3 core / OpenGL ES 3.0 plus the browser companion rock `titan-gpu-browser` (WebGL2).

## Navigate the manual

When installed via LuaRocks, `doc/` and `skills/` live in the rock directory (`luarocks show --rock-dir titan-gpu`).

| Need | Read |
| --- | --- |
| Module map and platforms | [`doc/index.md`](../../doc/index.md) |
| First `gpu.cui` viewport step by step | [`doc/tutorials/first-viewport.md`](../../doc/tutorials/first-viewport.md) |
| 2:1 isometric tiles, lightmaps, wall cutaway, 2x2 atlas downsampling | [`doc/how-to/isometric-lighting.md`](../../doc/how-to/isometric-lighting.md) |
| Browser builds, WebGL2 grants, `WEBGL_lose_context` recovery | [`doc/how-to/browser-and-grants.md`](../../doc/how-to/browser-and-grants.md) |
| Standalone host (`host_context`, `screen_pass`) and `cui.hud` coexistence | [`doc/how-to/standalone-host.md`](../../doc/how-to/standalone-host.md) |
| Epochs, ticketed sections, Baseline B, allocation opacity, v1 non-goals | [`doc/explanation/ownership-and-state.md`](../../doc/explanation/ownership-and-state.md) |
| Exact API signatures (100% coverage) | [`gpu.md`](../../doc/reference/gpu.md), [`gpu-math.md`](../../doc/reference/gpu-math.md), [`gpu-mesh.md`](../../doc/reference/gpu-mesh.md), [`gpu-batch.md`](../../doc/reference/gpu-batch.md), [`gpu-cui.md`](../../doc/reference/gpu-cui.md) |

## Mandatory invariants

1. **Header-free and CUI-optional.** Application code never writes `foreign import` for GL/EGL and never links `-lGL` or `-lEGL`. Programs that do not import `gpu.cui` load no `cui` module and link no CUI provider. `gpu.math`, `gpu.mesh`, and CPU `gpu.batch` need no GPU context.
2. **One `ContextOwner` per physical context.** `cui.Context` satisfies `gpu.ContextOwner` directly (`gl_epoch`, `gl_acquire`, `gl_release`, `gl_owns_errors`). For standalone hosts without CUI, use one `gpu.host_context(owns_errors?)`. With native `cui.hud`, pass `h:ui()` as the sole owner—never attach a second `HostContext` or `Hud` to the same physical context.
3. **Teardown order with `defer`.** Place `defer window:close()` first, then `defer host:close()`, `defer view:close()`, and `defer scene:close()` after it so GPU objects delete cleanly while the context epoch is live. On a dead/lost context (`owner:retire()` or `hud:abandon()`), `:close()` performs CPU/handle cleanup with zero GL calls.
4. **Pair scene resources with their `Device`.** `Host:device()` returns `nil` when CUI uses its software renderer / Canvas 2D or while a WebGL2 context is lost, and returns a **new** `gpu.Device` after context restoration or `gpu.poisoned`. Check `scene.dev ~= dev` on every render: close stale resources (safe, zero GL calls) and recreate them on the new `dev`.
5. **No GPU mutations inside a pass or CUI paint callback.** Never call `create_*`, `Buffer:write*`, `Texture:write`, `Device:read_pixels`, `Viewport:target_for`, `Viewport:show`, or nested `Device:pass` inside a `Device:pass` body or a CUI `draw.canvas` paint callback (`gpu.busy` / `gl.busy` / `callback.reentry`). Do not pass a `Pass` to another coroutine (`gpu.wrong_task`).
6. **Shader dialect and reflection rules.** Write **no `#version` line** and no `precision` statements in shader sources (`create_shader` prefixes `#version 330 core` or `#version 300 es` with `highp`). Put all non-sampler uniforms in `layout(std140)` uniform blocks (`gpu.uniform_block`), and bind only single `sampler2D` uniforms outside blocks. Active attributes, blocks (with rounded-to-16 byte sizes), and samplers must match `create_pipeline` declarations (`gpu.shader` otherwise).
7. **`Pass:set_pipeline` clears all bindings.** Every `set_pipeline` unbinds prior vertices, instances, indices, uniforms, and textures on that pass; rebind everything the new pipeline reads before calling `draw` or `draw_indexed`.
8. **Allocation-level opacity and renderable formats.** Only `FORMAT_RGBA8` textures can back a `Target` (`FORMAT_RGBA8_SRGB` and `FORMAT_R8` raise `gpu.unsupported`). Opacity locks onto the `Texture` at its first `Target` (borrowed `gpu.cui` leases start locked opaque); mismatching a second target raises `gpu.opaque_mismatch`, and `Texture:write` on an opaque or borrowed texture raises `gpu.opaque` / `gpu.borrowed`. For stencil-only or depth-only mask passes, set `color_write = false` on `create_pipeline` so RGB and A stay untouched.
9. **External host framebuffer and state contract.** Framebuffer-touching `gpu` calls (`Device:pass`, `Viewport:show`, `create_target`, clearing `create_texture`, and `read_pixels`) leave draw and read framebuffer `0` bound and Baseline B exit state, while neutral calls like `create_buffer` may leave the host binding unchanged. Never assume a binding after guest code: external hosts must explicitly bind their intended framebuffer (whether `0` or a non-zero FBO such as Qt `QOpenGLWidget` or GTK `GLArea`) before `screen_pass`, before `Hud:render()`, and before host draws; see [`doc/explanation/ownership-and-state.md#external-host-state-contract`](../../doc/explanation/ownership-and-state.md#external-host-state-contract).

## Upload diagnostics

`Buffer:write`, `write_floats`, `write_indices`, and `Texture:write` do not read GL errors by default on native or browser targets. Factories and `Device:read_pixels` stay checked on an owned error channel. Use `dev:set_checked_uploads(true)` outside a pass for per-upload diagnostics; each new/replacement Device starts disabled. Enabling on a foreign channel raises `gpu.errors_foreign`; `false` is allowed there. Both settings still enforce device liveness and exclusive sections.

`dev:take_error()` explicitly reads an owned channel; call it immediately after a suspect unchecked upload or draw, before another checked operation drains the flag. WebGL exceptions and Titan bounds/ownership/epoch checks still raise. Unchecked index submissions conservatively raise the index bound even on a flag-only failure, so later indexed draws can be rejected. Enable checked uploads to preserve pre-0.2 error attribution, including inside `gpu.mesh` and `gpu.batch`.

## Common traps

- **Parentheses on `gpu.vertex_layout({ ... })`:** Write `gpu.vertex_layout({ gpu.attr("a_pos", gpu.ATTR_FLOAT3) })` with parentheses. A bare `gpu.vertex_layout { ... }` is parsed as a Titan named call and fails to compile.
- **`cui.STACK` overlay panels need `height = cui.FIT`:** When placing HUD controls over a `gpu.cui.Viewport` inside a `cui.STACK` container, give the overlay panel `height = cui.FIT` (and fixed or fitted width). Default fill height covers the viewport and steals hover and presses while wheel and focused keyboard input still arrive.
- **`clicked` and `pressed` can both be `true` in one frame:** A fast tap or synthetic click reports `it.pressed == true` and `it.clicked == true` together, then `it.released == true` on the next frame. Drive drags from `it.pressed`, `it.drag_dx`, `it.drag_dy`, and `it.released`, and discrete clicks from `it.clicked`.
- **Target row 0 is the bottom:** Uploaded texture row 0 is `v = 0` (top-down), whereas a `Target`'s color texture stores row 0 at the bottom. `Viewport:show` and `Viewport:paint` flip V once automatically; when sampling your own offscreen `Target.color` (such as a lightmap) in a y-down orthographic pass, flip V (`v0 = 1.0, v1 = 0.0`). `Device:read_pixels` returns rows top to bottom.
- **`Buffer.max_index` and `gpu.batch.quad_indices`:** `Pass:draw_indexed` rejects any draw where the index buffer's conservative submitted-index bound (`max_index`) is `>=` the bound vertex buffer's vertex capacity—even if the drawn sub-range uses smaller indices or an unchecked upload failed by setting a GL flag. Size `gpu.batch.quad_indices(max_quads)` to match the paired vertex buffer's quad capacity (`4 * max_quads` vertices).
- **Software OpenGL (Mesa `llvmpipe`):** `cui.app` defaults to CUI's software renderer on software GL drivers, making `Host:device()` return `nil`. Pass `renderer = app.RENDERER_OPENGL` in `app.create` (or set `CUI_RENDERER=opengl`) when testing on `llvmpipe`.
- **`BLEND_ADDITIVE` vs `BLEND_PREMULTIPLIED_ADDITIVE`:** `BLEND_ADDITIVE` uses straight-alpha RGB factors (`SRC_ALPHA, ONE`), multiplying source RGB by source alpha before adding. For premultiplied lightmaps, halos, or glow shaders whose RGB is already scaled by alpha (or that output `vec4(light_rgb, 0.0)`), use `BLEND_PREMULTIPLIED_ADDITIVE` (`ONE, ONE` RGB; `ZERO, ONE` A) so emitted light is not attenuated or zeroed.
- **No mipmaps in v1:** For zoomed 2D sprite atlases (`0.4x .. 2.5x`), pack sprites with 4-px premultiplied gutters and generate 1/2 and 1/4 levels with a `gl_VertexID` + `texelFetch` 2x2 box-filter pass (see `doc/how-to/isometric-lighting.md`).

## Quick reference patterns

### Uniform block and pipeline

```titan module name=skill_pipeline
local gpu = import "gpu"
local mesh = import "gpu.mesh"

const FRAME = gpu.uniform_block("Frame", {
  gpu.field("mvp", gpu.UNIFORM_MAT4),
  gpu.field("tint", gpu.UNIFORM_VEC4),
})

const VS: string = FRAME.glsl .. [[
in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = mvp * vec4(a_position, 1.0);
}
]]

const FS: string = FRAME.glsl .. [[
in vec2 v_uv;
out vec4 frag_color;
void main() { frag_color = vec4(v_uv, 0.5, 1.0) * tint; }
]]

function make_pipeline(dev: gpu.Device): gpu.Pipeline
  const shader = dev:create_shader(VS, FS)
  defer shader:close()
  return dev:create_pipeline {
    shader = shader,
    vertices = mesh.LAYOUT,
    uniform_blocks = { FRAME.block },
    blend = gpu.BLEND_ALPHA,
    depth_test = true,
    depth_write = true,
    cull = gpu.CULL_BACK,
  }
end
```

### Zero-copy `gpu.cui` viewport with focus and input

```titan module name=skill_viewport
local cui = import "cui"
local app = import "cui.app"
local gpu = import "gpu"
local gcui = import "gpu.cui"

function run_viewport(window: app.App)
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
    const it = view:show(ui, "scene", function (target: gpu.Target)
      const dev? = host:device()
      if dev == nil then return end
      dev:pass(target, function (_: gpu.Pass)
      end, gpu.rgba(0.08, 0.1, 0.14, 1.0), true)
    end, false, nil, nil, true)
    if it.drag_dx ~= 0.0 or it.wheel_y ~= 0.0 then ui:request_redraw() end
  end)
end
```

## Browser grants and hosting

Install `titan-gpu-browser` (source rock; reinstall after upgrading `titan-browser` or `titan-cui-browser`), compile with `titanc -T browser`, copy `$(titanc --print-root)/lib/titan-browser/0.6/gpu/` next to the page, compose `gpu/webgl.bindings.mjs` (`web/gpu-webgl.bindings.mjs` in a checkout) with the context owner's bindings, and pass **`directBlobBorrow: true`** to `create(...)`:

- Omit `gpu/capture.bindings.mjs` unless the page explicitly authorizes `Device:read_pixels`; without it, `read_pixels` raises `gpu.gl_error` and leaves the device live.
- Every guest sharing one `WebGL2RenderingContext` shares the union of composed grants for that context.

## Verification commands (repository checkout)

```sh
make && make lint && make test          # native provider + OpenGL 3.3 core & ES 3 conformance
make audit-linux                        # verify NEEDED is libc, libm, libgcc_s only
make browser && make lint-browser       # WebAssembly provider + browser strict lint
make browser-test                       # headless Chromium WebGL2, loss, and grant gates
make gen-check                          # verify web/*.bindings.mjs match .d.ts & backend calls
make cui-test CUI=DIR                   # gpu.cui + isometric room on Xvfb X11 & cage Wayland
make consumer                           # verify gpu-only builds/runs without cui (dynamic & --static)
lua scripts/doc_check.lua               # 100% public reference coverage & strict lint of all doc snippets
```
