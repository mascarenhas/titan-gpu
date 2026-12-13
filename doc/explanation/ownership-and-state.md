# About context ownership, GL state, and v1 boundaries

`titan-gpu` is designed to share one OpenGL or WebGL2 context safely with another renderer (such as `titan-cui`) without hidden global state, polling races, or wrapper libraries linked at build time. This note explains the mechanisms behind that design and the deliberate scope boundaries of v1.

## Epochs and ticketed critical sections

OpenGL and WebGL2 contexts are stateful, thread-bound, and mortal: a native window can close and reopen, and a browser canvas can lose and restore its WebGL2 context at any moment. Rather than letting `gpu` guess whether its objects still exist, `gpu` delegates authority to a single `ContextOwner`:

- **Monotonic epochs (`gl_epoch`):** Every incarnation of a context has a positive integer epoch that an owner never reuses, with `0` meaning unavailable, lost, retired, or closed. A `Device` captures the epoch at `open_gl` / `open_webgl2`. If the owner later reports a different epoch, the device is permanently dead (`Device:is_live() == false`). Every subsequent draw, upload, or factory raises `gpu.lost`, and every `:close()` performs CPU-only cleanup (closing browser `BrowserHandle`s, zero GL calls) so a stale object can never delete a resource ID recycled by a newer context.
- **Ticketed mutual exclusion (`gl_acquire` / `gl_release`):** Every factory, upload, readback, and render pass acquires a monotonic positive `ticket` before issuing any GL call and releases that exact ticket in a `defer` installed immediately before any fallible step. Releasing a stale or duplicate ticket is a safe no-op that cannot unlock a newer holder. While a ticket is held, `cui.Context` rejects frame calls, image calls, rendering, and closing with `gl.busy`, and any second `gpu` user is likewise rejected.
- **Task and epoch binding on `Pass`:** A `Pass` records both its opening epoch and `coroutine.running()`. Calling any `Pass` method from another coroutine raises `gpu.wrong_task`, and losing the context mid-pass (for example across an unexpected suspension) raises `gpu.lost` before touching GL.

Because mutual exclusion relies on one ticket counter per physical context, one physical GL context must have **exactly one** `ContextOwner`.

## Directional Baseline B

OpenGL state is global across everyone sharing a context. Older integrations often assume both sides preserve a symmetric "clean state," which fails in practice: CUI's renderer leaves blending enabled and binds its own buffers, and `cui.hud` paints directly into whichever framebuffer the host bound.

`gpu` replaces symmetry with a **directional** state contract:

- **Entry (`B_gpu_enter`):** At the start of every pass, `gpu` sets every capability, mask, viewport, depth range, and framebuffer binding it depends on, never assuming the previous user left them clean. Before every texture upload or pixel readback, `gpu` normalizes pack and unpack pixel-store parameters and unbinds pixel pack/unpack buffers. Across backends, `gpu` calls only dialect-valid functions (`DepthRange`/`ClearDepth` on desktop OpenGL core, `DepthRangef`/`ClearDepthf` on OpenGL ES 3, and `depthRange`/`clearDepth` on WebGL2).
- **Exit (`B_gpu_exit`):** On pass exit—whether the pass body returns normally or raises—`gpu` unbinds every texture unit, sampler, uniform slot, VAO, program, and buffer it touched, disables toggled capabilities, restores full color/depth/stencil write masks, and rebinds framebuffer `0` (except `screen_pass`, which preserves the host's framebuffer binding).
- **Poisoning on failed restore:** If a pass body succeeds on a live epoch and restoring `B_gpu_exit` itself throws (for example a broken WebGL wrapper or revoked grant), `gpu` refuses to hand corrupted state silently back to CUI: it marks the device poisoned and raises `gpu.poisoned`, causing `gpu.cui.Host:device()` to open a fresh `Device` on the next call.

## External host state contract

Standalone OpenGL hosts (SDL, GLFW, EGL, Qt `QOpenGLWidget`, GTK `GLArea`, or custom engines with MSAA/HDR/post-processing framebuffers) and `cui.hud` / `cui.web.Hud` overlays share the context under these explicit rules:

- **Framebuffer-touching calls leave framebuffer `0` bound:** Every `gpu` section that binds an offscreen framebuffer—`Device:pass`, `Device:read_pixels`, `Device:create_target`, clearing `Device:create_texture` / borrowed viewport targets, and flushes deleting deferred framebuffers—leaves **draw and read framebuffer `0`** bound and **Baseline B** exit state. Neutral calls that do not touch framebuffers (such as `Device:create_buffer`) may leave the host's framebuffer binding unchanged; never rely on `gpu` to reset a binding implicitly.
- **Explicitly bind your destination before `screen_pass`, `Hud:render`, and host draws:** `Device:screen_pass` draws into whichever framebuffer is bound at entry and keeps that binding intact on exit, while earlier offscreen `Device:pass`, `gpu.cui.Viewport:show`, target/clearing factory, or readback calls in the same frame will have rebound framebuffer `0`. External hosts must explicitly bind their intended framebuffer (whether `0` or a non-zero FBO) before calling `Device:screen_pass`, before `Hud:render()`, and before issuing their own draws.
- **State left changed by `gpu`:** `Device:screen_pass` and `Device:pass` set the GL viewport to `(0, 0, width, height)` and do not restore the host's previous viewport. `Device:screen_pass` writes to the host framebuffer's alpha channel (`opaque = false`). Clearing factories turn off scissor and rasterizer discard and update clear color and color mask; `create_pipeline` with samplers leaves program `0`; `B_gpu_exit` resets capability enables and write masks, while blend, depth, stencil, and cull *functions* retain the last pipeline's values.
- **Desktop state `gpu` relies on the host to keep:** On desktop OpenGL, `gpu` never sets `GL_POLYGON_MODE` (expects `GL_FILL`), `GL_PRIMITIVE_RESTART` / `GL_PRIMITIVE_RESTART_FIXED_INDEX` (expects disabled), or `GL_FRAMEBUFFER_SRGB` (expects the host's intended setting for `screen_pass`, matching `cui.hud`'s host obligations).

## Error-channel ownership

OpenGL maintains a single per-context error flag cleared by `glGetError()`. Calling `glGetError()` unconditionally inside a library breaks external hosts that check their own GL errors. `ContextOwner:gl_owns_errors()` separates the two cases:

- **Owned error channel (`true`, used by `cui.app.App` and `host_context(true)`):** Factories and `read_pixels` drain stale errors and check `glGetError()`, rolling back staged objects and raising `gpu.gl_error` when GL flags an error. Draws and `Buffer:write`, `write_floats`, `write_indices`, and `Texture:write` do not poll the error flag by default, avoiding synchronous GPU-process round trips during each frame. `dev:set_checked_uploads(true)` enables a drain and check around each upload for debugging, on native and browser targets alike. `Device:take_error()` reads a pending flag explicitly; call it before another checked operation drains that flag.
- **Foreign error channel (`false`, used by `cui.hud.Hud`, `cui.web.Hud`, and `host_context(false)`):** `gpu` never calls `glGetError()`, leaving host error diagnostics untouched, and `Device:take_error()` raises `gpu.errors_foreign`. The tradeoff is documented: a silent GL allocation failure on a foreign error channel is not caught by `glGetError()`.

Checked uploads start disabled on every new device, including one opened after context restoration. `set_checked_uploads(false)` also works on a foreign channel without reading GL; enabling there raises `gpu.errors_foreign`. Both settings require a usable device outside a pass and respect the owner's exclusive section. Bounds, alignment, kind, epoch and ownership validation remain active regardless of the switch, and WebGL exceptions still propagate.

An unchecked upload can fail by setting only a GL flag. Its data may remain unchanged; a later checked operation can discard that flag as stale. An unchecked index submission still raises the buffer's conservative maximum so a draw cannot read beyond the vertex buffer. This bound never decreases and can reject a draw even after a flagged upload failed. Checked mode preserves the previous bound when the error check fails.

## Allocation-level opacity on textures

CUI composites `cui.draw.Image` textures using a straight-RGBA shader. If an offscreen 3D or 2D pass writes fragment alpha `< 1.0` (for example from a `BLEND_ALPHA` or `BLEND_OPAQUE` pass), compositing that render target over CUI's background leaks transparent holes or double-darkens semi-transparent pixels.

To prevent alpha leakage even when two `Target` framebuffers attach the same color texture, opacity is an immutable property of the **`Texture` allocation**, not of one `Target`:

1. A new `FORMAT_RGBA8` texture starts unassigned. Its first `create_target(..., opaque)` locks it permanently to either **plain** or **opaque** (borrowed `gpu.cui` viewport textures start locked to **opaque**).
2. Any later `create_target` on the same texture that requests the opposite opacity raises `gpu.opaque_mismatch`.
3. When a texture first becomes opaque, `gpu` clears it once to `(0, 0, 0, 1)`. Every pass into an opaque target masks alpha writes (`ColorMask(true, true, true, false)`, or all `false` when `Pipeline.color_write == false`), including clears. `Texture:write` is refused (`gpu.opaque`) so CPU uploads cannot inject non-1 alpha.
4. Independent offscreen plain targets (such as a lightmap or translucent intermediate texture) remain unaffected and write all four channels freely.

## Transactional viewport leases

Instead of exposing raw foreign-texture registration or App pre-render hooks in `titan-cui`, `gpu.cui.Viewport` borrows CUI-owned `cui.draw.Image` render targets (`cui.draw.create_target`):

- **Zero pixel copies:** `gpu` attaches the CUI `Image`'s underlying GL texture name (or WebGL2 texture handle) to its own framebuffer and optional D24S8 renderbuffer; CUI blits that same texture during its own frame pass with a single vertical flip.
- **All-or-nothing swaps:** On resize or context restore, `Viewport` stages the new `Image`, borrowed `Texture`, and `Target` completely before swapping the active lease and closing the previous one. A failed allocation leaves the previous picture intact.
- **Frame-pinned presentation:** Each `Viewport:show` captures the frame's `Image` reference inside its paint closure so resizing or closing the viewport later in the same frame still draws a valid picture.
- **No idle redraw loops:** With `dirty = false`, `render` runs only until one render succeeds for a newly staged target; collapsed canvases (`width_px < 1` or `height_px < 1`) render nothing and never spin `request_redraw()`.

## Deliberate v1 boundaries

`titan-gpu` 0.2 targets portable OpenGL 3.3 core, OpenGL ES 3.0, and WebGL2 with a small, auditable surface. The following capabilities are intentionally excluded from v1:

- **No WGSL / WebGPU / Vulkan / Metal / Direct3D backends** (and no renderer-neutral HUD seam beyond OpenGL/WebGL2 `cui.hud` / `cui.web`).
- **No MSAA, mipmaps, multiple render targets (MRT), float or depth textures, or compute shaders.** For zoomed 2D atlases without mipmaps, see the manual 2x2 downsample recipe in [How to render an isometric scene with dynamic lighting and wall cutaway](../how-to/isometric-lighting.md#3-build-a-manual-2x2-atlas-downsample-chain-for-smooth-zoom).
- **No software GPU fallback** when CUI runs on its software renderer or Canvas 2D (`Host:device()` returns `nil`).
- **No translucent viewports** (viewports are always opaque allocations; draw your own background clear inside the scene).
- **No multi-window coordination** (one `cui.app.App` window at a time, matching `titan-cui`).
- **No isolation between guests of one GL context:** multiple `Host`s or renderers sharing one context share the same GL namespace and browser grant union and trust each other.
