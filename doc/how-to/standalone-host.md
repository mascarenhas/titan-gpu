# How to integrate `gpu` with a standalone OpenGL host or `cui.hud`

This guide shows how to use `gpu` when your application owns its own OpenGL 3.3 core or OpenGL ES 3.0 window and event loop (SDL, GLFW, EGL, or an existing engine), either without `titan-cui` or alongside a native `cui.hud` overlay.

## Rule: one `ContextOwner` per physical GL context

Every physical OpenGL or WebGL2 context must have **exactly one** `gpu.ContextOwner`. Never attach two independent `gpu.HostContext` values, or both a `gpu.HostContext` and a `cui.hud.Hud`, to the same physical context: their tickets would not exclude each other and GL state could collide.

- **Without CUI:** Create one `gpu.host_context(owns_errors?)` and pass it to `gpu.open_gl(loader, owner)`.
- **With `cui.hud`:** Let `cui.hud.attach(loader)` be the sole authority and pass `h:ui()` (which satisfies `gpu.ContextOwner`) to `gpu.open_gl(loader, h:ui())` or `gpu.cui.attach(h:ui())`.

## 1. Use `gpu` without `titan-cui`

If your program never imports `gpu.cui`, it loads no CUI module and links no CUI provider. Make sure the host's GL context is current on the calling thread before every `gpu` call, then draw either into offscreen `Target`s (`Device:pass`) or directly into the host's currently bound framebuffer (`Device:screen_pass`). Note the [external host state contract](../explanation/ownership-and-state.md#external-host-state-contract): framebuffer-touching `gpu` calls (`Device:pass`, `create_target`, `read_pixels`, and clearing `create_texture`) leave draw and read framebuffer `0` bound (while neutral calls like `create_buffer` may leave the host binding unchanged), so hosts must explicitly bind their intended framebuffer before `screen_pass` and before their own draws:

```titan module target=native name=standalone_gl
local gpu = import "gpu"

record Renderer
  const owner: gpu.HostContext
  const dev: gpu.Device
end

function start_renderer(loader: foreign function (const *char): *void): Renderer
  -- Pass owns_errors = false (default) so gpu never reads or clears the host's GL error flag.
  const owner = gpu.host_context(false)
  const dev = gpu.open_gl(loader, owner)
  return Renderer { owner = owner, dev = dev }
end

function draw_frame(r: Renderer, width_px: integer, height_px: integer)
  -- If the host presents into a non-zero FBO, rebind it here after any offscreen pass/factory.
  -- screen_pass draws into the bound framebuffer, sets viewport (0, 0, width_px, height_px),
  -- and leaves that FBO binding intact on exit.
  r.dev:screen_pass(width_px, height_px, function (_: gpu.Pass)
    -- Bind pipelines, uniforms, textures, and issue draws here.
  end, gpu.rgba(0.05, 0.07, 0.1, 1.0), true)
end

function stop_renderer(r: Renderer, context_alive: boolean)
  if context_alive then
    -- Close GPU objects while the context is still current to delete GL names cleanly.
    r.dev:close()
    r.owner:retire()
  else
    -- Context already destroyed: retire first so close() performs zero GL calls.
    r.owner:retire()
    r.dev:close()
  end
end
```

### Choosing `owns_errors`

- Leave `owns_errors = false` (the default) when integrating into an engine or host that inspects `glGetError()` itself. `gpu` will never call `glGetError()`, preserving any host error flags; calling `dev:take_error()` raises `gpu.errors_foreign`.
- Pass `owns_errors = true` when `gpu` is the sole user of the context's error channel. Factories and readback drain and check `glGetError()`, with automatic factory rollback on error. Uploads and draws are unchecked by default. For per-upload diagnostics, call `dev:set_checked_uploads(true)` outside a pass; disable them again with `dev:set_checked_uploads(false)`. Alternatively, call `dev:take_error()` immediately after a suspect upload, before the next checked operation drains its flag. Enabling checks on a foreign channel raises `gpu.errors_foreign`; disabling there is allowed.

To retain the pre-0.2 immediate upload-error behavior, enable checked uploads on each newly opened device, including replacements after context restoration. The same policy applies on native OpenGL and browser WebGL2.

## 2. Coexist with a native `cui.hud` overlay

`cui.hud` (`titan-cui >= 0.3.0`, native only) draws a CUI overlay into a host-owned OpenGL 3.3 core or OpenGL ES 3.0 context (it is GL-only; hosts using Vulkan, Metal, or Direct3D do not use `cui.hud`). Because `h:ui()` already implements `gpu.ContextOwner` with `gl_owns_errors() == false`, pass `h:ui()` to `gpu.cui.attach(h:ui())` so `gpu` and `cui.hud` share one lock and one epoch. Per the [external host state contract](../explanation/ownership-and-state.md#external-host-state-contract), if your host presents into a non-zero framebuffer (such as Qt `QOpenGLWidget`, GTK `GLArea`, or a post-processing FBO), rebind that framebuffer before `Device:screen_pass` and again before `app.h:render()` whenever `Viewport:show`, `Device:pass`, or a GPU factory ran during the frame:

```titan module target=native name=hud_coexist
local controls = import "cui.controls"
local hud = import "cui.hud"
local gpu = import "gpu"
local gcui = import "gpu.cui"

record OverlayApp
  const h: hud.Hud
  const host: gcui.Host
end

function attach_overlay(loader: foreign function (const *char): *void): OverlayApp
  const h = hud.attach(loader)
  const host = gcui.attach(h:ui())
  return OverlayApp { h = h, host = host }
end

function render_frame(app: OverlayApp, width_pt: float, height_pt: float, scale: float, dt: float)
  const dev? = app.host:device()
  if dev ~= nil then
    const w_px = (width_pt * scale) as integer
    const h_px = (height_pt * scale) as integer
    if w_px >= 1 and h_px >= 1 then
      -- Non-zero host FBO: rebind the host's presented framebuffer before screen_pass.
      dev:screen_pass(w_px, h_px, function (_: gpu.Pass)
        -- Draw the 3D/2D scene into the host's currently bound framebuffer.
      end, gpu.rgba(0.06, 0.08, 0.12, 1.0), true)
    end
  end
  -- Build and composite the CUI overlay on top of the host framebuffer.
  app.h:begin_frame(width_pt, height_pt, scale, dt)
  controls.text(app.h:ui(), "HUD active")
  app.h:end_frame()
  -- Non-zero host FBO: if a gpu.cui.Viewport, offscreen pass, or factory ran above,
  -- rebind the host's framebuffer before app.h:render() (non-screen_pass calls leave FBO 0 bound).
  app.h:render()
end

function detach_overlay(app: OverlayApp, context_alive: boolean)
  if context_alive then
    -- Close gpu host before hud:close() so GPU objects delete while epoch is live.
    app.host:close()
    app.h:close()
  else
    -- Context already lost/destroyed: abandon() marks epoch 0 with zero GL calls.
    app.h:abandon()
    app.host:close()
  end
end
```

### Handling context teardown and `Hud:abandon`

- While the host's GL context is still current, close `app.host:close()` first and `app.h:close()` second so both `gpu` and `cui.hud` delete their GL objects cleanly.
- If the window or GL context has already been destroyed (or cannot be made current again), call `app.h:abandon()` first. `abandon()` immediately sets `h:ui():gl_epoch()` to `0` without issuing any GL call, so `app.host:close()` and any remaining `gpu` `:close()` calls perform CPU-only cleanup.

### Browser external HUDs (`cui.web.Hud`)

In the browser, `cui.web.attach_hud` provides the counterpart to native `cui.hud`. The host page owns `webglcontextlost` / `webglcontextrestored` event ordering and must retire and reattach the HUD and `gpu.cui.Host` when the canvas context is lost and restored.

## Related documentation

- [`gpu.ContextOwner` and `gpu.HostContext` reference](../reference/gpu.md#context-ownership)
- [`gpu.Device:screen_pass` reference](../reference/gpu.md#devicescreen_pass)
- [About context ownership, GL state, and v1 boundaries](../explanation/ownership-and-state.md)
