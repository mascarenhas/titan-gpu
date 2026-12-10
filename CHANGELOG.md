# Changelog

## 0.1.0 (2026-12-10)

Initial release of `titan-gpu` and its browser companion rock `titan-gpu-browser`:
a portable, render-pass 2D/3D GPU rendering library for Titan `>= 0.6.5, < 0.7`,
with zero-copy `titan-cui` viewport integration.

- **`gpu` core module** (OpenGL 3.3 core and OpenGL ES 3.0 natively; WebGL2 in
  the browser):
  - Explicit context ownership through the structural `ContextOwner` interface
    (`gl_epoch`, `gl_acquire`, `gl_release`, `gl_owns_errors`) and standalone
    `HostContext` (`gpu.host_context`, `HostContext:retire`).
  - Runtime OpenGL entry-point resolution via `gpu.open_gl(loader, owner)` on
    native targets (linking no GL, EGL, or window-system libraries) and
    `gpu.open_webgl2(gl, owner)` on browser targets through `titan.browser`
    reflection and bounded zero-copy sinks (zero custom Wasm imports, zero
    authored JavaScript).
  - Immutable and explicit GPU objects: `Device`, `Limits`, `Color`, `Floats`,
    `Indices`, `Buffer` (`BUFFER_VERTEX`, `BUFFER_INDEX`, `BUFFER_UNIFORM`),
    `Texture` (`FORMAT_RGBA8`, `FORMAT_RGBA8_SRGB`, `FORMAT_R8`), `Sampler`
    (`FILTER_*`, `WRAP_*`), `Shader` (dialect-prefixed `#version 330 core` /
    `#version 300 es` with program reflection checks), `VertexAttribute`,
    `VertexLayout`, `Blend` presets and custom factors/equations, `Stencil`,
    `Pipeline` (including `color_write = false` for stencil/depth-only passes),
    allocation-opaque `Target`, and task/epoch-bound scoped `Pass`
    (`Device:pass`, `Device:screen_pass`, `Device:read_pixels`).
  - `gpu.uniform_block(name, fields)` (`UniformField`, `UniformLayout`,
    `UNIFORM_*`) for std140 byte offsets, generated GLSL `layout(std140)`
    declarations, and typed staging into `gpu.Floats`.
- **Pure-Titan companion modules** (usable without `titan-cui` or an open GL
  context):
  - `gpu.math`: `Vec2`, `Vec3`, `Vec4`, column-major right-handed `Mat4` for
    OpenGL clip space (z in [-1, 1]), camera/transform builders, and 2:1
    isometric projection (`iso_project`, `iso_unproject`).
  - `gpu.mesh`: procedural meshes (`uv_sphere`, `ring_disc`, `quad`, `box`,
    `grid_plane`, `torus`, `cone`) with `LAYOUT`, `Mesh`, and `MeshBuffers`.
  - `gpu.batch`: dynamic 2D/isometric sprite, quad, convex-polygon, and
    triangle-fan batcher (`Batch`, `pipeline`, `quad_indices`).
- **`gpu.cui` viewport integration** (requires `titan-cui >= 0.3.0, < 0.4` /
  `titan-cui-browser >= 0.3.0, < 0.4`):
  - `gpu.cui.attach(ui)` opens `Device` instances on a `cui.Context`'s GPU
    context (`cui.app.App` or native `cui.hud.Hud`) and rebuilds cleanly after
    context loss or restoration.
  - `Viewport` (`target_for`, `show`, `focus`, `paint`, `close`) renders into
    transactional, CUI-owned opaque `cui.draw.Image` leases with zero pixel
    copies, returning DPI-aware `Interaction` state (`scale`, `hovered`,
    `pressed`, `clicked`, `released`, `drag_dx`, `drag_dy`, `wheel_x`,
    `wheel_y`, `focused`).
  - Programs that do not import `gpu.cui` load no CUI module and link no CUI
    provider.
- **Browser grant manifests** (`titan-gpu-browser`):
  - Generated `gpu/webgl.bindings.mjs` (`web/gpu-webgl.bindings.mjs` in source)
    granting only the WebGL2 calls `gpu` uses and exact `WebGLActiveInfo`
    reflection (`name`, `size`, `type`).
  - Separate opt-in `gpu/capture.bindings.mjs` (`web/gpu-capture.bindings.mjs`)
    granting `readPixels` for `Device:read_pixels`.
- **Examples and documentation:**
  - `examples/viewport-demo` (docked 2:1 isometric room with visibility-polygon
    lightmap, hard shadows, and foreground wall cutaway) and `examples/gpu-only`
    (CUI-free consumer).
  - Full Diátaxis manual in `doc/`, operational agent skill in
    `skills/titan-gpu/SKILL.md`, and executable documentation checker
    `scripts/doc_check.lua`.
