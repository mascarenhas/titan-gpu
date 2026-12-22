# Changelog

## 0.3.0 (2026-12-21)

Titan 0.7.0 (ABI 3) compatibility release. Requires **Titan 0.7**
(`titan ~> 0.7`, `titan-browser ~> 0.7`) and **titan-cui 0.5**
(`titan-cui ~> 0.5`, `titan-cui-browser ~> 0.5`). The browser companion must
match `0.3.0`. Users on Titan 0.6 should stay on `titan-gpu` `0.2.1`
(`luarocks install titan-gpu 0.2.1` and `luarocks install titan-gpu-browser 0.2.1`).

- **Titan 0.7.0 (ABI 3) toolchain & packaging:** Bumped `titan-gpu` and
  `titan-gpu-browser` to `0.3.0-1` (`titan-gpu == 0.3.0`), updated module paths
  to `0.7` / `TITAN_PATH_0_7`, and updated `cmd_consumer` to require the real
  0.7 standard provider files (`titan.so`/`titan.a` on Unix, `titan.dll` on
  Windows).
- **Browser compressed trace support:** Tracked `.wasm.trace.gz` in `.gitignore`
  and updated docs, examples, CI, and smoke checks for Titan 0.7's compressed
  trace sidecars and symbolized `file:line` error reporting.

## 0.2.1 (2026-12-13)

- Widen `titan-cui` / `titan-cui-browser` dependency bounds to
  `>= 0.3.0, < 0.5` so `titan-gpu` and `titan-gpu-browser` install and build
  cleanly alongside `titan-cui 0.4.0` (mobile touch scrolling, density,
  missing-glyph rendering, expanded Lucide icons, and viewport metadata).
- Reinstall `titan-gpu-browser` when upgrading `titan-cui-browser` from
  `0.3.x` to `0.4.0` so the static browser archive (`gpu.a`) links against the
  `0.4.0` `cui.a` module prefix.

Requires `titan >= 0.6.6, < 0.7`, `titan-browser >= 0.6.6, < 0.7`,
and `titan-cui >= 0.3.0, < 0.5`. The browser companion must match `0.2.1`.

## 0.2.0 (2026-12-13)

- **Breaking:** Buffer and texture sub-writes no longer poll GL errors by default
  on native or browser targets, avoiding synchronous WebGL error reads in each
  frame. Factories and `read_pixels` remain checked on owned error channels.
- Add `Device:set_checked_uploads(enabled)` for per-upload diagnostics. Enable it
  on each new device to retain pre-0.2 immediate upload errors. Foreign contexts
  accept `false` and reject `true` without reading the host's flag.
- Unchecked index submissions conservatively raise the draw-validation bound
  even when GL reports a flag-only failure; a later indexed draw may therefore
  reject. WebGL exceptions, range, ownership and epoch checks are unchanged.
- `Device:take_error()` remains available for explicit diagnostics. Read a flag
  before the next checked operation drains it as stale.

Requires `titan >= 0.6.6, < 0.7`, `titan-browser >= 0.6.6, < 0.7`,
and `titan-cui >= 0.3.0, < 0.4`. The browser companion must match `0.2.0`.
Applications constraining `titan-gpu < 0.2` must update that constraint to adopt
this release.

## 0.1.1 (2026-12-12)

Premultiplied additive blend preset, readable uncaught `gpu.Error` formatting,
documentation site, and Arcane Library polish. Requires `titan >= 0.6.6, < 0.7`
and `titan-browser >= 0.6.6, < 0.7` (keeping `titan-cui >= 0.3.0, < 0.4`).

- Add `gpu.BLEND_PREMULTIPLIED_ADDITIVE` (`FACTOR_ONE, FACTOR_ONE` RGB;
  `FACTOR_ZERO, FACTOR_ONE` A; `EQUATION_ADD`) for premultiplied lightmaps,
  halos, and linear-light glow shaders, and document the straight-alpha
  (`FACTOR_SRC_ALPHA, FACTOR_ONE`) caveat on `gpu.BLEND_ADDITIVE` (`#1`).
- Register `string.convertible` (`__tostring`) on `gpu.Error` at module
  initialization so uncaught `gpu.Error` values format as `"operation: message"`
  on native and browser targets instead of `(error object is a userdata value)`
  (`titan#477`).
- Add the `gpu.titan-lang.dev` documentation site (`site/`) and Cloudflare
  Workers deployment workflow.
- Polish `examples/arcane-library`: isometric tile-axis movement with
  WASD/arrow keys, `stoneWallCorner_S` library corner miter, raised `6.0×` max
  zoom, flattened `src/` module layout, and mobile collapsible HUD overlays
  with a bottom arrow pad.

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
