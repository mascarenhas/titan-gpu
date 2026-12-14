# `gpu.cui` reference

Zero-copy integration between `gpu` and `titan-cui` (`>= 0.3.0, < 0.5`). Available on both native and browser targets. Programs that do not import `gpu.cui` load no `cui` module and link no CUI provider.

```titan signature
local cui = import "cui"
local draw = import "cui.draw"
local gpu = import "gpu"
local gcui = import "gpu.cui"
```

## Ownership, leases, and teardown

- **Shared context:** `cui.Context` satisfies `gpu.ContextOwner` directly. Every `Host` opened on `ui` acquires and releases `ui`'s GL/WebGL2 context through `gl_acquire` / `gl_release`, so CUI and any number of `Host` instances never touch the context simultaneously.
- **Transactional leases:** Each `Viewport` holds a *lease* consisting of a CUI-owned `cui.draw.Image` (`draw.create_target`), a borrowed opaque `gpu.Texture`, and an attached `gpu.Target`. On resize or device replacement, the new lease is staged completely before replacing and closing the old one; if staging fails, the previous image stays intact. Each `show` pins its frame's `Image` for CUI's end-of-frame paint pass, even if the viewport is resized or closed later in the same frame.
- **Teardown order:** Close `Viewport`, `Host`, and your own GPU resources *before* closing the `cui.app.App` (place `defer window:close()` first, then `defer host:close()` and `defer view:close()` after it). Closing the `App` first is still safe, but skips explicit GL deletes because the context epoch has ended. All calls belong on the Task that builds CUI frames.
- **Overlay panels over a viewport:** When stacking UI controls over a `Viewport` with `cui.STACK`, give overlay panels `height = cui.FIT` (and a fitted or fixed width). A panel left at default fill height covers the entire canvas and steals hover and pointer presses while wheel and focused keyboard events still reach the viewport.

## Host

### `Host`

```titan signature
record Host
end
```

The `gpu` attachment for one `cui.Context` (an `App`'s window/canvas or a native `cui.hud.Hud`).

### `attach`

```titan signature
function attach(ui: cui.Context): Host
```

Attaches a `Host` to `ui`. Cheap: no `gpu.Device` is opened until `Host:device()` or `Viewport:target_for()` runs. Attaching multiple `Host` values to the same `cui.Context` is supported (each shares the context exclusively, one pass at a time).

### `Host:device`

```titan signature
function Host:device(): gpu.Device?
```

Returns the live `gpu.Device` for `ui`, or `nil` when no GPU context is currently available (the `Context` uses CUI's software renderer or Canvas 2D, its WebGL2 context is currently lost, the `Context` was closed/abandoned, or the `Host` is closed).

The same `Device` is returned while its epoch stays live and unpoisoned. After context restoration or device poisoning, `Host:device()` opens and returns a **new** `Device` and closes the old one. Track which `Device` owns your scene objects (`scene:device() ~= dev`); when a new `Device` appears, close the old scene objects (which makes zero GL calls on a dead epoch) and recreate them on the new `Device`.

### `Host:viewport`

```titan signature
function Host:viewport(depth: boolean?): Viewport
```

Creates a new `Viewport` bound to this `Host`.

- `depth`: when `true`, attaches a D24S8 depth + stencil renderbuffer to the viewport's render targets (default `false`).

Raises `gpu.closed` if the `Host` is closed.

### `Host:close`

```titan signature
function Host:close()
```

Closes every open `Viewport` created by this `Host` and then closes its `Device` (deleting all GPU objects created with that device). Idempotent. Raises the owner's busy error (`gl.busy`), leaving the `Host` open, if called while another user holds the context (for example inside a pass); call it again once the pass ends.

## Viewport and interaction

### `Viewport`

```titan signature
record Viewport
end
```

A leased opaque render target displayed inside a CUI canvas. Starts opaque black until first rendered; alpha stays `1.0` regardless of shader output or blending so CUI composites the exact RGB pixels without alpha double-darkening. Target row 0 is the bottom of the image; `show` and `paint` flip V once for CUI's top-down coordinates.

### `Viewport:target_for`

```titan signature
function Viewport:target_for(width_px: integer, height_px: integer): gpu.Target?
```

Returns the opaque `gpu.Target` sized `width_px` x `height_px` pixels, or `nil` when `Host:device()` is `nil` or either dimension is `< 1`. Stages a new lease whenever the device, pixel dimensions, or target usability changed, keeping the prior picture intact if staging raises. Call in a frame body or between frames, never inside a CUI paint callback or an active `gpu.Pass`. Raises `gpu.closed` after `close`.

### `Interaction`

```titan signature
record Interaction
  const x: float
  const y: float
  const w: float
  const h: float
  const scale: float
  const hovered: boolean
  const pressed: boolean
  const clicked: boolean
  const released: boolean
  const drag_dx: float
  const drag_dy: float
  const mouse_x: float
  const mouse_y: float
  const wheel_x: float
  const wheel_y: float
  const focused: boolean
end
```

Per-frame layout and input state returned by `Viewport:show`:

- `x`, `y`, `w`, `h`: canvas rectangle from the previous layout pass in window points (`w` and `h` are `0.0` on the canvas's very first frame).
- `scale`: pixels per point (`ui:dpi_scale()`). While unclamped, the target pixel size is `round(w * scale)` x `round(h * scale)` and `(mouse_x * scale, mouse_y * scale)` maps pointer coordinates to target pixels from the top-left corner; if either dimension exceeds `Device:limits().max_texture_size`, the target is clamped to that limit, so derive exact pixel coordinates with `(mouse_x * target.width / w, mouse_y * target.height / h)` when huge canvases are possible.
- `hovered`: pointer is currently over the canvas.
- `pressed`: canvas holds pointer capture (from press until release or cancellation).
- `clicked`: canvas was clicked this frame. A quick tap or synthetic click can report `pressed == true` and `clicked == true` in the **same frame**, followed by `released == true` on the next frame; drive drags from `pressed`, `drag_dx`/`drag_dy`, and `released`, and discrete clicks from `clicked`.
- `released`: canvas released pointer capture this frame (it held capture on the prior `show`, or was clicked within this frame, and is no longer pressed).
- `drag_dx`, `drag_dy`: pointer delta in points (`+x` right, `+y` down) since the prior `show` while `pressed` was true in both frames; `0.0` otherwise, including on the initial press frame and single-frame click.
- `mouse_x`, `mouse_y`: pointer position relative to the canvas's top-left corner in points.
- `wheel_x`, `wheel_y`: scroll wheel delta aimed at the canvas this frame in lines (`+wheel_y` scrolls up).
- `focused`: canvas currently holds keyboard focus (only possible when `focusable = true`).

### `Viewport:show`

```titan signature
function Viewport:show(ui: cui.Context, id: string, render: function(gpu.Target), dirty: boolean?,
                       width: cui.Size?, height: cui.Size?, focusable: boolean?): Interaction
```

Registers a CUI canvas displaying this viewport, invokes `render(target)` synchronously inside the frame body when needed, and returns `Interaction`.

- `ui`: must be the `cui.Context` passed to `attach` (raises `gpu.device` otherwise).
- `id`: canvas identity within the current CUI `id_scope`.
- `render`: callback receiving the pixel-sized opaque `gpu.Target` (clamped to `Device:limits().max_texture_size`). Errors raised by `render` propagate; if the first render of a new target fails, the viewport retries on the next frame.
- `dirty`: when `false`, `render` runs only for a newly staged target (first non-zero size, resize, or restored device) until one call succeeds; a paused scene skips rendering and costs zero GPU work. Default (`nil` or `true`) renders every frame while sized and live.
- `width`, `height`: CUI sizes (default `cui.FILL` for both). While collapsed (`width_px < 1` or `height_px < 1`), nothing renders and no redraw loop is triggered; once sized or resized, the canvas requests one redraw so the new pixel dimensions take effect.
- `focusable`: when `true`, the canvas is a keyboard tab stop, takes keyboard focus on click, and reports `Interaction.focused` so the caller can read `ui:key_down` / `ui:key_pressed`.

Raises `gpu.closed` if the viewport is closed, or `gpu.device` if `ui` belongs to another `Host`.

### `Viewport:focus`

```titan signature
function Viewport:focus(ui: cui.Context, id: string)
```

Requests keyboard focus for the `focusable` canvas shown with `id` starting on the next frame (for example at startup or after closing a modal dialog). Call in the frame body inside the same `id_scope` as `Viewport:show`. Raises `gpu.closed` if closed or `gpu.device` if `ui` does not match the host's `Context`.

### `Viewport:paint`

```titan signature
function Viewport:paint(d: draw.DrawList, x: float, y: float, w: float, h: float, u0: float?, v0: float?,
                        u1: float?, v1: float?)
```

Paints the viewport's current picture (or a sub-rectangle of it) inside any `cui.draw.canvas` paint callback, useful for minimaps or split crops.

- `x`, `y`, `w`, `h`: destination rectangle in canvas-local points.
- `u0, v0, u1, v1`: normalized crop coordinates with `(0.0, 0.0)` at the **top-left** of the picture (defaults `0.0, 0.0, 1.0, 1.0`). `paint` applies the single V-flip internally.

Does nothing before the first target is created, after `close`, or while the image is lost.

### `Viewport:close`

```titan signature
function Viewport:close()
```

Ends the current lease and detaches the viewport from its `Host`. A picture already submitted to `Viewport:show` earlier in the same frame still paints cleanly at frame end. Idempotent and never raises.

```titan module
local cui = import "cui"
local app = import "cui.app"
local controls = import "cui.controls"
local layout = import "cui.layout"
local gpu = import "gpu"
local gcui = import "gpu.cui"

function run_overlay_demo(window: app.App)
  const host = gcui.attach(window:ui())
  defer host:close()
  const view = host:viewport(true)
  defer view:close()
  local paused = false
  window:run(function (ui: cui.Context)
    layout.box { ui = ui, id = "root", direction = cui.STACK, width = cui.FILL, height = cui.FILL, body = function ()
      const it = view:show(ui, "scene", function (target: gpu.Target)
        const dev? = host:device()
        if dev == nil then return end
        dev:pass(target, function (_: gpu.Pass)
        end, gpu.rgba(0.06, 0.08, 0.12, 1.0), true)
      end, not paused, nil, nil, true)
      if it.wheel_y ~= 0.0 then ui:request_redraw() end
      -- Give overlaid panels height = cui.FIT so they do not cover the canvas.
      layout.column { ui = ui, id = "hud", width = cui.px(220.0), height = cui.FIT, body = function ()
        const changed, next_paused = controls.switch { ui = ui, label = "Pause", value = paused }
        if changed then
          paused = next_paused
          ui:request_redraw()
        end
      end }
    end }
  end)
end
```
