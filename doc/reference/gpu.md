# `gpu` reference

Core render-pass GPU rendering module: context ownership (`ContextOwner`, `HostContext`), devices (`open_gl`, `open_webgl2`, `Device`, `Limits`), CPU staging (`Floats`, `Indices`), GPU resources (`Buffer`, `Texture`, `Sampler`, `Shader`, `Pipeline`, `Target`), std140 uniform layouts (`uniform_block`), and scoped render passes (`Pass`).

For the rationale behind epochs, ticketed exclusive sections, directional Baseline B, and allocation-level opacity, see [About context ownership, GL state, and v1 boundaries](../explanation/ownership-and-state.md).

```titan signature
local gpu = import "gpu"
local gmath = import "gpu.math"
```

## Conventions

- **Coordinate systems:** Clip space is OpenGL's (`y` up, `z` in `[-1, 1]`). Front faces are counter-clockwise (`CCW`). Row 0 of uploaded texture pixels is `v = 0`. Row 0 of a `Target`'s color texture is the bottom of the rendered image. `Device:read_pixels` flips rows and returns pixels top to bottom.
- **Shaders and bindings:** Shaders contain no `#version` directive and no `precision` qualifiers; `create_shader` prepends `#version 330 core` on desktop OpenGL or `#version 300 es` (with `highp` defaults) on OpenGL ES 3.0 and WebGL2. Uniform data travels only in `layout(std140)` uniform blocks; textures travel only through single `sampler2D` uniforms bound to numbered slots.
- **Vertex layouts:** Always pass the attribute array in parentheses: `gpu.vertex_layout({ gpu.attr("a_pos", gpu.ATTR_FLOAT3) })`. A bare `{ ... }` argument in Titan is parsed as a named call.
- **Hard caps:** Every `Limits` field is clamped to portable v1 ceilings: `max_texture_size <= 16384`, `max_uniform_block_size <= 16384`, `max_uniform_slots <= 8`, `max_sampler_slots <= 8`, `max_vertex_attributes <= 16`, `max_vertex_stride = 255`.

## Context ownership

### `ContextOwner`

```titan signature
interface ContextOwner
  function gl_epoch(): integer
  function gl_acquire(who: string): (integer, integer)
  function gl_release(ticket: integer)
  function gl_owns_errors(): boolean
end
```

Structural interface representing the single authority over one physical GL or WebGL2 context. `cui.Context` (from `titan-cui >= 0.3.0`) satisfies `ContextOwner` directly; `HostContext` serves hosts without CUI.

- `gl_epoch()`: returns the positive monotonic generation of GL objects currently alive, or `0` when the context is unavailable, lost, retired, abandoned, or closed. Epochs are never reused by an owner.
- `gl_acquire(who)`: enters an exclusive section on the context, returning `(epoch, ticket)` with `ticket >= 1`. Raises when unusable or already held.
- `gl_release(ticket)`: releases the active section if and only if `ticket` matches the current holder; stale or duplicate tickets are no-ops. Never raises.
- `gl_owns_errors()`: returns `true` when `gpu` may read and clear the GL error flag (`cui.app.App`, `host_context(true)`); `false` on a foreign host context (`cui.hud.Hud`, `cui.web.Hud`, `host_context(false)`), where `gpu` never calls `glGetError`.

Never attach two independent `ContextOwner` authorities to the same physical GL context.

### `HostContext`

```titan signature
record HostContext
end
```

Standalone `ContextOwner` for a host-managed GL or WebGL2 context (GLFW, SDL, EGL, or a browser canvas without CUI). The host must keep the context current on the calling thread during all `gpu` calls.

### `host_context`

```titan signature
function host_context(owns_errors: boolean?): HostContext
```

Creates a `HostContext` with a fresh positive epoch.

- `owns_errors`: whether `gpu` may read and clear `glGetError` (default `false`).

### `HostContext:gl_epoch`

```titan signature
function HostContext:gl_epoch(): integer
```

Returns the current positive epoch, or `0` after `retire`.

### `HostContext:gl_acquire`

```titan signature
function HostContext:gl_acquire(who: string): (integer, integer)
```

Acquires exclusive access and returns `(epoch, ticket)`. Raises `gpu.lost` after `retire` or `gpu.busy` if already held.

### `HostContext:gl_release`

```titan signature
function HostContext:gl_release(ticket: integer)
```

Releases the active lock when `ticket` matches the active ticket. Idempotent and never raises.

### `HostContext:gl_owns_errors`

```titan signature
function HostContext:gl_owns_errors(): boolean
```

Returns the `owns_errors` policy chosen at `host_context(...)`.

### `HostContext:retire`

```titan signature
function HostContext:retire()
```

Sets the epoch to `0`. Every `Device` opened with this owner becomes permanently dead and makes zero further GL calls. Close GPU objects *before* `retire` if the GL context will outlive them and its memory should be reclaimed. Idempotent.

## Opening a device

### `open_gl`

*Native only (`titan-gpu`).*

```titan signature target=native
function open_gl(loader: foreign function (const *char): *void, owner: ContextOwner): Device
```

Opens a `Device` on the OpenGL 3.3 core or OpenGL ES 3.0+ context current on the calling thread. Resolves every required entry point through `loader` (`SDL_GL_GetProcAddress`, `glfwGetProcAddress`, `eglGetProcAddress`, or `cui.draw.gl_loader`) without linking any GL or window-system library.

Raises `gpu.unsupported` if a required entry point is missing or the context version is below OpenGL 3.3 core / OpenGL ES 3.0, or propagates `owner:gl_acquire` failures.

### `open_webgl2`

*Browser only (`titan-gpu-browser`).*

```titan signature target=browser
local browser = import "browser"
function open_webgl2(gl: browser.BrowserHandle, owner: ContextOwner): Device
```

Opens a `Device` on a borrowed `WebGL2RenderingContext` handle. The caller retains ownership of `gl`; the page must compose `gpu/webgl.bindings.mjs` (and opt-in `gpu/capture.bindings.mjs` for `read_pixels`) with `directBlobBorrow: true`.

Raises `gpu.unsupported` if `gl` is not a WebGL 2.0 context, `gpu.gl_error` if WebGL calls throw (for example a missing grant), or propagates `owner:gl_acquire` failures.

## Errors

### `Error`

```titan signature
record Error
  const operation: string
  const message: string
end
```

Error record raised by `gpu` operations. Owner errors (such as `cui.Error` with `gl.busy` or `callback.reentry`) propagate unchanged. Module initialization registers a `__tostring` metamethod via `string.convertible` returning `self:text()` (`"operation: message"`), so `string.tostring`, `string.format("%s", ...)`, and uncaught `gpu.Error` values format cleanly on native and browser targets instead of printing `(error object is a userdata value)`.

### `Error:text`

```titan signature
function Error:text(): string
```

Returns `self.operation .. ": " .. self.message`.

### Error codes (`Error.operation`)

| Code | Meaning |
| --- | --- |
| `gpu.lost` | Context epoch changed, retired, or WebGL2 context lost; device is permanently dead |
| `gpu.closed` | Device, resource, target, or pass used after close or outside pass lifetime |
| `gpu.busy` | Another user holds the context, or a factory/upload/readback/nested pass ran while a pass on this device is open |
| `gpu.wrong_task` | `Pass` method called from a different Task/coroutine than the one that opened the pass |
| `gpu.device` | Resource, shader, pipeline, or target belongs to a different `Device` (or `cui.Context` mismatch in `gpu.cui`) |
| `gpu.kind` | Buffer kind mismatch (`BUFFER_VERTEX`/`BUFFER_INDEX`/`BUFFER_UNIFORM`) or `UniformLayout` member type mismatch |
| `gpu.range` | Out-of-bounds offset, alignment, count, index exceeding vertex capacity, invalid enum/name, or size violation |
| `gpu.unbound` | Draw or bind called without a pipeline, required vertex/instance/index buffer, uniform slot, or sampler slot |
| `gpu.opaque` | `Texture:write` called on an opaque texture allocation |
| `gpu.opaque_mismatch` | `create_target` requested plain vs opaque opacity contradicting the texture's locked opacity |
| `gpu.borrowed` | `Texture:write` called on a borrowed texture (such as a `gpu.cui` viewport lease) |
| `gpu.feedback` | `Pass:set_texture` bound the pass's own target color texture as a sampler input |
| `gpu.gl_error` | A checked factory, readback or upload reported a GL error on an owned channel, object allocation failed, or a WebGL2 call threw |
| `gpu.errors_foreign` | `Device:take_error` or `Device:set_checked_uploads(true)` called when `owner:gl_owns_errors()` is `false` |
| `gpu.shader` | `#version` included in shader source, compile/link error, or program reflection mismatch against pipeline declarations |
| `gpu.framebuffer` | Incomplete framebuffer status during target creation or texture clear |
| `gpu.unsupported` | Unsupported GL/WebGL version, missing loader symbol, non-`FORMAT_RGBA8` target texture, or unsupported uniform array type |
| `gpu.poisoned` | Post-pass baseline GL state restoration threw after a live pass body succeeded; device is unusable and must be replaced |

## Device, limits, and colors

### `Limits`

```titan signature
record Limits
  const max_texture_size: integer
  const uniform_alignment: integer
  const max_uniform_block_size: integer
  const max_uniform_slots: integer
  const max_sampler_slots: integer
  const max_vertex_attributes: integer
  const max_vertex_stride: integer
end
```

Device capabilities queried at `open_gl` / `open_webgl2` and clamped to portable v1 ceilings:

- `max_texture_size`: maximum width or height of any `Texture` or `Target` (at most `16384`).
- `uniform_alignment`: required byte alignment for non-zero `Pass:set_uniforms` offsets (fallback `256` if driver reports `< 1`).
- `max_uniform_block_size`: maximum byte size of a uniform block (at most `16384`).
- `max_uniform_slots`: uniform block binding slots per pipeline (at most `8`).
- `max_sampler_slots`: 2D sampler slots per pipeline (at most `8`).
- `max_vertex_attributes`: combined vertex + instance attributes per pipeline (at most `16`).
- `max_vertex_stride`: maximum vertex buffer stride in bytes (`255`).

### `Color`

```titan signature
record Color
  const r: float
  const g: float
  const b: float
  const a: float
end
```

Straight (unpremultiplied) RGBA color in `[0.0, 1.0]`.

### `rgba`

```titan signature
function rgba(r: float, g: float, b: float, a: float): Color
```

Constructs a `Color`.

### `Device`

```titan signature
record Device
  const backend: string
  const es: boolean
end
```

Owns every GPU object created during one context epoch.

- `backend`: `"opengl"` natively or `"webgl2"` in the browser.
- `es`: `true` when shaders compile as `#version 300 es` (OpenGL ES 3.0 and WebGL2); `false` on desktop OpenGL 3.3+ core (`#version 330 core`).

### `Device:is_live`

```titan signature
function Device:is_live(): boolean
```

Returns `true` while the device is not closed, not poisoned, and `owner:gl_epoch()` still matches its opening epoch. Permanently `false` once the epoch moves on.

### `Device:live_objects`

```titan signature
function Device:live_objects(): integer
```

Returns the count of currently unclosed public resources (`Buffer`, `Texture`, `Sampler`, `Shader`, `Pipeline`, `Target`) owned by this device.

### `Device:describe`

```titan signature
function Device:describe(): string
```

Returns `"GL_VERSION | GL_RENDERER"` queried when the device opened.

### `Device:limits`

```titan signature
function Device:limits(): Limits
```

Returns the device's `Limits`.

### `Device:set_checked_uploads`

```titan signature
function Device:set_checked_uploads(enabled: boolean)
```

Enables or disables GL error polling around `Buffer:write`, `Buffer:write_floats`, `Buffer:write_indices`, and `Texture:write`. Initially `false` on each new device on both native and browser targets. Does not affect factory or `read_pixels` checks, and does not check draws. Both settings require a usable device outside a pass and acquire the owner's exclusive section; neither reads GL or flushes deferred deletions.

Enabling requires `owner:gl_owns_errors() == true` (`gpu.errors_foreign` otherwise). Disabling on a foreign channel is allowed. In checked mode, each nonempty upload drains stale flags before submission and checks afterward, raising `gpu.gl_error` for a reported error. Without checks, GL flag-only failures do not raise; validation and WebGL exception handling remain active. Enable this option on each replacement device to retain pre-0.2 immediate upload diagnostics.

### `Device:close`

```titan signature
function Device:close()
```

Deletes every GL object still tracked by this device (subsequent use of its objects raises `gpu.closed`). Idempotent. On a dead epoch, releases CPU/browser handles with zero GL calls. Inside this device's own pass, defers GL deletion until the pass ends. Raises the owner's busy error without closing the device if another user holds the context.

### `Device:take_error`

```titan signature
function Device:take_error(): integer
```

Reads and clears the first pending GL error (`0` if none). Requires `owner:gl_owns_errors() == true`; raises `gpu.errors_foreign` on foreign host contexts (`cui.hud`, `host_context(false)`). Uploads and draws leave flags unchecked by default. Read them before a subsequent checked factory, readback or upload drains them as stale; this call does not attribute an error to a particular operation.

## CPU staging (`Floats` and `Indices`)

### `Floats`

```titan signature
record Floats
  const count: integer
end
```

Native/Wasm contiguous array of `count` 32-bit floats uploaded in place by `Buffer:write_floats` without per-call packing. Starts zero-initialized; all element indices are 0-based.

### `floats`

```titan signature
function floats(count: integer): Floats
```

Allocates a zeroed `Floats` of `count` elements (`1 .. 536870911`; raises `gpu.range` outside).

### `Floats:set`

```titan signature
function Floats:set(index: integer, v: float)
```

Writes one float at 0-based `index`. Raises `gpu.range` out of bounds.

### `Floats:set2`

```titan signature
function Floats:set2(index: integer, a: float, b: float)
```

Writes two consecutive floats starting at 0-based `index`.

### `Floats:set3`

```titan signature
function Floats:set3(index: integer, a: float, b: float, c: float)
```

Writes three consecutive floats starting at 0-based `index`.

### `Floats:set4`

```titan signature
function Floats:set4(index: integer, a: float, b: float, c: float, d: float)
```

Writes four consecutive floats starting at 0-based `index`.

### `Floats:set_mat4`

```titan signature
function Floats:set_mat4(index: integer, m: const? {float})
```

Writes 16 floats from `m` (column-major order, such as `Mat4:to_array()`) starting at 0-based `index`. Raises `gpu.range` if `#m ~= 16` or out of bounds.

### `Floats:get`

```titan signature
function Floats:get(index: integer): float
```

Returns the float at 0-based `index`.

### `Indices`

```titan signature
record Indices
  const count: integer
end
```

Contiguous array of `count` 32-bit unsigned indices uploaded in place by `Buffer:write_indices`. Starts zero-initialized; all element indices are 0-based.

### `indices`

```titan signature
function indices(count: integer): Indices
```

Allocates a zeroed `Indices` of `count` elements (`1 .. 536870911`; raises `gpu.range` outside).

### `Indices:set`

```titan signature
function Indices:set(index: integer, v: integer)
```

Stores one unsigned 32-bit index (`0 .. 4294967295`) at 0-based `index`.

### `Indices:set3`

```titan signature
function Indices:set3(index: integer, a: integer, b: integer, c: integer)
```

Stores one triangle's three indices starting at 0-based `index`.

### `Indices:get`

```titan signature
function Indices:get(index: integer): integer
```

Returns the index stored at 0-based `index`.

## Buffers

### Buffer kind constants

```titan signature
const BUFFER_VERTEX: integer
const BUFFER_INDEX: integer
const BUFFER_UNIFORM: integer
```

- `BUFFER_VERTEX`: per-vertex or per-instance attribute data (`Pass:set_vertices`, `Pass:set_instances`).
- `BUFFER_INDEX`: 32-bit unsigned triangle/line indices (`Pass:set_indices`, written only via `Buffer:write_indices`). Always zero-initialized on creation across both native and browser backends.
- `BUFFER_UNIFORM`: one or more std140 uniform blocks (`Pass:set_uniforms`).

### `Buffer`

```titan signature
record Buffer
  const kind: integer
  const byte_size: integer
end
```

GPU buffer allocation of `byte_size` bytes with fixed `kind`.

### `Device:create_buffer`

```titan signature
function Device:create_buffer(kind: integer, byte_size: integer, dynamic: boolean?): Buffer
```

Allocates a GPU buffer outside a render pass.

- `kind`: `BUFFER_VERTEX`, `BUFFER_INDEX`, or `BUFFER_UNIFORM` (raises `gpu.kind` otherwise).
- `byte_size`: multiple of 4 in `4 .. 2147483644` (raises `gpu.range` otherwise).
- `dynamic`: usage hint (`true` for per-frame streaming buffers; default `false`).

Index buffers are zero-initialized on creation so `max_index` starts safely at `0`.

### `Buffer:write`

```titan signature
function Buffer:write(offset: integer, bytes: string)
```

Uploads raw packed bytes (for example from `string.pack`) at byte `offset`. For `BUFFER_VERTEX` and `BUFFER_UNIFORM` only (`BUFFER_INDEX` raises `gpu.kind`). Not callable inside a pass. Both `offset` and `#bytes` must be multiples of 4 within `byte_size`. GL flags are unchecked unless `Device:set_checked_uploads(true)` was called; WebGL exceptions still raise.

### `Buffer:write_floats`

```titan signature
function Buffer:write_floats(offset: integer, data: Floats, first: integer?, count: integer?)
```

Uploads `count` floats starting at 0-based `first` (default `0`, remaining floats) into byte `offset` (multiple of 4). For `BUFFER_VERTEX` and `BUFFER_UNIFORM` only; not inside a pass. GL flags are unchecked unless checked uploads are enabled.

### `Buffer:write_indices`

```titan signature
function Buffer:write_indices(offset: integer, data: Indices, first: integer?, count: integer?)
```

Uploads `count` 32-bit indices starting at 0-based `first` into byte `offset` (multiple of 4). For `BUFFER_INDEX` only; not inside a pass. GL flags are unchecked unless checked uploads are enabled. Each nonthrowing unchecked submission raises the buffer's conservative upper bound `max_index`, even if GL only flags an error; the bound never decreases. This can reject a later `Pass:draw_indexed` with `gpu.range` although that failed submission left the old indices intact. A checked failure does not change the bound.

### `Buffer:is_closed`

```titan signature
function Buffer:is_closed(): boolean
```

Returns `true` if `Buffer:close` or `Device:close` ran.

### `Buffer:close`

```titan signature
function Buffer:close()
```

Marks the buffer closed and deletes its GL buffer (immediately if idle and live, deferred if in a pass or busy, or CPU-only if dead). Idempotent and never raises.

## Textures

### Texture format constants

```titan signature
const FORMAT_RGBA8: integer
const FORMAT_RGBA8_SRGB: integer
const FORMAT_R8: integer
```

- `FORMAT_RGBA8`: 4 bytes/texel unsigned-normalized RGBA8; the only format allowed as a `Target` color attachment.
- `FORMAT_RGBA8_SRGB`: 4 bytes/texel sRGB-encoded RGB with linear alpha (decoded to linear when sampled; not renderable as a `Target`).
- `FORMAT_R8`: 1 byte/texel single-channel red texture (samples as `(r, 0, 0, 1)`; not renderable as a `Target`).

### `Texture`

```titan signature
record Texture
  const width: integer
  const height: integer
  const format: integer
end
```

Single-level (no mipmaps in v1) 2D texture. Row 0 of uploaded pixels maps to `v = 0`. Opacity (plain vs opaque) belongs to the `Texture` allocation once its first `Target` locks it.

### `Device:create_texture`

```titan signature
function Device:create_texture(width: integer, height: integer, pixels: string?, format: integer?): Texture
```

Creates a 2D texture outside a pass.

- `width`, `height`: `1 .. Limits.max_texture_size`.
- `pixels`: optional tightly packed byte string of length `width * height * bytes_per_pixel(format)` (4 bytes for `RGBA8`/`RGBA8_SRGB`, 1 byte for `R8`), rows from `v = 0`. When `nil`, the texture is cleared to `(0, 0, 0, 0)` deterministically on every backend.
- `format`: default `FORMAT_RGBA8`.

### `Texture:write`

```titan signature
function Texture:write(x: integer, y: integer, width: integer, height: integer, pixels: string)
```

Updates a sub-rectangle `(x, y, width, height)` with tightly packed rows from `v = y`. Not callable inside a pass. Raises `gpu.borrowed` on a lent texture (such as a `gpu.cui` lease), `gpu.opaque` on an opaque texture allocation, or `gpu.range` on out-of-bounds rectangles or mismatched byte lengths. GL flags are unchecked unless checked uploads are enabled; WebGL exceptions still raise.

### `Texture:is_closed`

```titan signature
function Texture:is_closed(): boolean
```

Returns `true` if `Texture:close` or `Device:close` ran.

### `Texture:close`

```titan signature
function Texture:close()
```

Marks the texture closed and deletes its GL object (unless borrowed, in which case only the loan ends). Every `Target` attached to this texture becomes unusable. Idempotent and never raises.

## Samplers

### Filter and wrap constants

```titan signature
const FILTER_NEAREST: integer
const FILTER_LINEAR: integer
const WRAP_CLAMP: integer
const WRAP_REPEAT: integer
const WRAP_MIRROR: integer
```

- `FILTER_NEAREST`, `FILTER_LINEAR`: nearest-texel or bilinear filtering (minification and magnification).
- `WRAP_CLAMP`, `WRAP_REPEAT`, `WRAP_MIRROR`: clamp-to-edge, repeat, or mirrored-repeat addressing per axis.

### `Sampler`

```titan signature
record Sampler
  const filter: integer
  const wrap_u: integer
  const wrap_v: integer
end
```

Immutable sampling parameters separate from `Texture`, allowing one texture to be sampled with different filter or wrap modes across passes or slots.

### `Device:create_sampler`

```titan signature
function Device:create_sampler(filter: integer?, wrap_u: integer?, wrap_v: integer?): Sampler
```

Creates a sampler outside a pass. Defaults: `FILTER_LINEAR`, `WRAP_CLAMP`, `WRAP_CLAMP`.

### `Sampler:is_closed`

```titan signature
function Sampler:is_closed(): boolean
```

Returns `true` if `Sampler:close` or `Device:close` ran.

### `Sampler:close`

```titan signature
function Sampler:close()
```

Closes the sampler and deletes its GL sampler object. Idempotent and never raises.

## Shaders

### `Shader`

```titan signature
record Shader
end
```

Compiled vertex and fragment stages. Once passed to `Device:create_pipeline`, the `Shader` may be closed immediately without affecting the created `Pipeline`.

### `Device:create_shader`

```titan signature
function Device:create_shader(vertex: string, fragment: string): Shader
```

Compiles vertex and fragment GLSL stages outside a pass.

- Sources must **not** contain `#version` (raises `gpu.shader`).
- On desktop OpenGL 3.3+ (`dev.es == false`), `create_shader` prepends `#version 330 core\n#line 1\n`.
- On OpenGL ES 3.0 and WebGL2 (`dev.es == true`), `create_shader` prepends `#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n#line 1\n`.
- Raises `gpu.shader` containing the full compiler log if either stage fails.

### `Shader:close`

```titan signature
function Shader:close()
```

Deletes the compiled shader stages. Existing `Pipeline` objects linked from this shader continue working. Idempotent and never raises.

## Vertex layouts

### Attribute format constants

```titan signature
const ATTR_FLOAT: integer
const ATTR_FLOAT2: integer
const ATTR_FLOAT3: integer
const ATTR_FLOAT4: integer
const ATTR_UBYTE4_NORM: integer
```

- `ATTR_FLOAT` .. `ATTR_FLOAT4`: 1 to 4 32-bit floats (`4`, `8`, `12`, `16` bytes), feeding GLSL `float`, `vec2`, `vec3`, `vec4`.
- `ATTR_UBYTE4_NORM`: 4 unsigned bytes (`4` bytes) normalized to `[0.0, 1.0]`, feeding GLSL `vec4`.

### `VertexAttribute`

```titan signature
record VertexAttribute
  const name: string
  const format: integer
  const offset: integer
end
```

Describes one vertex or instance attribute: its GLSL `in` variable `name`, its `ATTR_*` `format`, and its byte `offset` within one vertex (`-1` before layout resolution means tightly packed after the previous attribute).

### `attr`

```titan signature
function attr(name: string, format: integer, offset: integer?): VertexAttribute
```

Builds a `VertexAttribute` for `vertex_layout`. `offset` defaults to `-1` (packed); explicit offsets must be multiples of 4 below `255`.

### `VertexLayout`

```titan signature
record VertexLayout
  const attributes: const {VertexAttribute}
  const stride: integer
end
```

Immutable layout of one vertex or instance buffer slot, with resolved attribute offsets in location order and total byte `stride`.

### `vertex_layout`

```titan signature
function vertex_layout(attributes: const? {VertexAttribute}, stride: integer?): VertexLayout
```

Builds a `VertexLayout` from `attributes` (an empty array is valid for vertex shaders that read only `gl_VertexID`).

- Always call with parentheses around the array literal: `gpu.vertex_layout({ gpu.attr("a_pos", gpu.ATTR_FLOAT3) })`.
- `stride`: byte stride between vertices (default tightly packed extent; must be a multiple of 4 in `extent .. 255`).
- Rejects duplicate attribute names or extents exceeding 255 bytes (`gpu.range`).

```titan fragment
const layout = gpu.vertex_layout({
  gpu.attr("a_pos", gpu.ATTR_FLOAT3),
  gpu.attr("a_uv", gpu.ATTR_FLOAT2),
  gpu.attr("a_color", gpu.ATTR_UBYTE4_NORM),
})
if layout.stride ~= 24 then return end
```

## Uniform blocks (`std140`)

### `UniformBlock`

```titan signature
record UniformBlock
  const name: string
  const byte_size: integer
end
```

Declares a `layout(std140)` uniform block's GLSL name and byte size for `Device:create_pipeline`.

### Uniform member type constants

```titan signature
const UNIFORM_FLOAT: integer
const UNIFORM_VEC2: integer
const UNIFORM_VEC3: integer
const UNIFORM_VEC4: integer
const UNIFORM_MAT4: integer
```

| Constant | GLSL type | Size (bytes) | Alignment (bytes) | Arrays allowed |
| --- | --- | --- | --- | --- |
| `UNIFORM_FLOAT` | `float` | 4 | 4 | No |
| `UNIFORM_VEC2` | `vec2` | 8 | 8 | No |
| `UNIFORM_VEC3` | `vec3` | 12 | 16 | No (a trailing `float` packs into the final 4 bytes) |
| `UNIFORM_VEC4` | `vec4` | 16 | 16 | Yes |
| `UNIFORM_MAT4` | `mat4` | 64 | 16 | Yes |

### `UniformField`

```titan signature
record UniformField
  const name: string
  const kind: integer
  const count: integer
end
```

One member of a std140 block (`count == 0` for scalar/vector/matrix members; `count > 0` for fixed-length arrays).

### `field`

```titan signature
function field(name: string, kind: integer, count: integer?): UniformField
```

Creates a `UniformField` for `uniform_block`. `name` must be a valid GLSL identifier (ASCII letters/digits/`_`, no `gl_` prefix, no `__`). Only `UNIFORM_VEC4` and `UNIFORM_MAT4` support non-zero `count` (`1 .. 1024`; smaller types raise `gpu.unsupported`).

### `UniformLayout`

```titan signature
record UniformLayout
  const block: UniformBlock
  const byte_size: integer
  const glsl: string
  const fields: const {UniformField}
end
```

Computed std140 layout returned by `uniform_block`:

- `block`: ready for `create_pipeline`'s `uniform_blocks` list.
- `byte_size`: total size in bytes, rounded up to a multiple of 16.
- `glsl`: generated `layout(std140) uniform <name> { ... };\n` declaration to splice directly into vertex and fragment shader sources.
- `fields`: frozen copy of the member declarations.

### `uniform_block`

```titan signature
function uniform_block(name: string, fields: const? {UniformField}): UniformLayout
```

Computes std140 byte offsets and generates `UniformLayout.glsl`. All members are float-based so one `Floats` stages the block; blocks needing `int` or `bool` members can still use `UniformBlock` directly with `Buffer:write` and `string.pack`. Raises `gpu.range` on invalid names, duplicate members, empty `fields`, or blocks exceeding `16384` bytes.

### `UniformLayout:offset`

```titan signature
function UniformLayout:offset(name: string, element: integer?): integer
```

Returns the byte offset of member `name` (and 0-based array `element`, default `0`).

### `UniformLayout:floats`

```titan signature
function UniformLayout:floats(): Floats
```

Allocates a zeroed `Floats` sized `byte_size // 4` for staging this block.

### `UniformLayout:set_float`

```titan signature
function UniformLayout:set_float(data: Floats, name: string, v: float, element: integer?)
```

Stages a `float` member into `data`. Raises `gpu.kind` on type mismatch or `gpu.range` on invalid name, element, or undersized `data`.

### `UniformLayout:set_vec2`

```titan signature
function UniformLayout:set_vec2(data: Floats, name: string, x: float, y: float, element: integer?)
```

Stages a `vec2` member into `data`.

### `UniformLayout:set_vec3`

```titan signature
function UniformLayout:set_vec3(data: Floats, name: string, x: float, y: float, z: float, element: integer?)
```

Stages a `vec3` member into `data`.

### `UniformLayout:set_vec4`

```titan signature
function UniformLayout:set_vec4(data: Floats, name: string, x: float, y: float, z: float, w: float,
                                element: integer?)
```

Stages a `vec4` member (or array `element`) into `data`.

### `UniformLayout:set_mat4`

```titan signature
function UniformLayout:set_mat4(data: Floats, name: string, m: gmath.Mat4, element: integer?)
```

Stages a `mat4` member (or array `element`) directly from a `gpu.math.Mat4`.

## Blending

### Blend factor and equation constants

```titan signature
const FACTOR_ZERO: integer
const FACTOR_ONE: integer
const FACTOR_SRC_COLOR: integer
const FACTOR_ONE_MINUS_SRC_COLOR: integer
const FACTOR_DST_COLOR: integer
const FACTOR_ONE_MINUS_DST_COLOR: integer
const FACTOR_SRC_ALPHA: integer
const FACTOR_ONE_MINUS_SRC_ALPHA: integer
const FACTOR_DST_ALPHA: integer
const FACTOR_ONE_MINUS_DST_ALPHA: integer

const EQUATION_ADD: integer
const EQUATION_SUBTRACT: integer
const EQUATION_REVERSE_SUBTRACT: integer
const EQUATION_MIN: integer
const EQUATION_MAX: integer
```

### `Blend`

```titan signature
record Blend
  const src_color: integer
  const dst_color: integer
  const src_alpha: integer
  const dst_alpha: integer
  const equation: integer
end
```

Blend state constructed with `blend(...)` or selected from the `BLEND_*` presets.

### `blend`

```titan signature
function blend(src_color: integer, dst_color: integer, src_alpha: integer, dst_alpha: integer,
               equation: integer?): Blend
```

Builds a custom enabled `Blend` state (`equation` defaults to `EQUATION_ADD`).

### Blend presets

```titan signature
const BLEND_OPAQUE: Blend
const BLEND_ALPHA: Blend
const BLEND_PREMULTIPLIED: Blend
const BLEND_ADDITIVE: Blend
const BLEND_PREMULTIPLIED_ADDITIVE: Blend
const BLEND_MULTIPLY: Blend
```

| Preset | Blend behavior | Common use |
| --- | --- | --- |
| `BLEND_OPAQUE` | Blending disabled (source replaces destination) | Opaque 3D meshes, full-screen passes |
| `BLEND_ALPHA` | Straight-alpha over (`SRC_ALPHA, 1 - SRC_ALPHA` RGB; `ONE, 1 - SRC_ALPHA` A) | Straight-RGBA sprites, faded walls |
| `BLEND_PREMULTIPLIED` | Premultiplied-alpha over (`ONE, 1 - SRC_ALPHA` RGB and A) | Premultiplied sprite atlases |
| `BLEND_ADDITIVE` | Straight-alpha additive (`SRC_ALPHA, ONE` RGB; `ZERO, ONE` A) | Straight-RGBA lanterns, sparks, bloom |
| `BLEND_PREMULTIPLIED_ADDITIVE` | Premultiplied additive (`ONE, ONE` RGB; `ZERO, ONE` A) | Premultiplied lightmaps, halos, linear-light glow shaders |
| `BLEND_MULTIPLY` | Multiplicative tint (`DST_COLOR, ZERO` RGB; `ZERO, ONE` A) | Lightmaps over lit floors |

`BLEND_ADDITIVE` uses `FACTOR_SRC_ALPHA, FACTOR_ONE` on RGB, multiplying source RGB by source alpha before adding. For premultiplied light or glow shaders whose RGB is already scaled by alpha—or that emit linear light as `vec4(light_rgb, 0.0)`—use `BLEND_PREMULTIPLIED_ADDITIVE` so emitted light is neither double-attenuated nor zeroed by source alpha.

## Depth, stencil, rasterizer, and pipelines

### Comparison, stencil, cull, and topology constants

```titan signature
const COMPARE_NEVER: integer
const COMPARE_LESS: integer
const COMPARE_EQUAL: integer
const COMPARE_LESS_EQUAL: integer
const COMPARE_GREATER: integer
const COMPARE_NOT_EQUAL: integer
const COMPARE_GREATER_EQUAL: integer
const COMPARE_ALWAYS: integer

const STENCIL_KEEP: integer
const STENCIL_ZERO: integer
const STENCIL_REPLACE: integer
const STENCIL_INCREMENT: integer
const STENCIL_DECREMENT: integer
const STENCIL_INVERT: integer
const STENCIL_INCREMENT_WRAP: integer
const STENCIL_DECREMENT_WRAP: integer

const CULL_NONE: integer
const CULL_BACK: integer
const CULL_FRONT: integer

const TOPOLOGY_TRIANGLES: integer
const TOPOLOGY_TRIANGLE_STRIP: integer
const TOPOLOGY_LINES: integer
const TOPOLOGY_LINE_STRIP: integer
```

### `Stencil`

```titan signature
record Stencil
  const compare: integer
  const pass_op: integer
  const fail_op: integer
  const depth_fail_op: integer
  const read_mask: integer
  const write_mask: integer
end
```

Stencil test and update operations applied symmetrically to front and back faces. The reference value is set per pass via `Pass:set_stencil_reference` (default `0`).

### `stencil`

```titan signature
function stencil(compare: integer, pass_op: integer, fail_op: integer?, depth_fail_op: integer?,
                 read_mask: integer?, write_mask: integer?): Stencil
```

Builds a `Stencil` state for `Device:create_pipeline`. Requires a `Target` created with `depth = true` (D24S8); without a stencil attachment, the stencil test always passes.

- `fail_op`, `depth_fail_op`: default `STENCIL_KEEP`.
- `read_mask`, `write_mask`: 8-bit masks in `0 .. 255` (default `0xFF`).

### `Pipeline`

```titan signature
record Pipeline
end
```

Immutable linked shader program, vertex array configuration, uniform/sampler bindings, and fixed-function render state.

### `Device:create_pipeline`

```titan signature
function Device:create_pipeline(shader: Shader, vertices: VertexLayout?, instances: VertexLayout?,
                                uniform_blocks: (const? {UniformBlock})?, samplers: (const? {string})?,
                                blend: Blend?, depth_test: boolean?, depth_write: boolean?,
                                depth_compare: integer?, cull: integer?, topology: integer?,
                                stencil: Stencil?, color_write: boolean?): Pipeline
```

Links `shader`, checks program reflection strictly against the declared inputs, and creates an immutable `Pipeline` outside a pass.

- `shader`: compiled stages (may be closed once `create_pipeline` returns).
- `vertices`: per-vertex `VertexLayout` (locations `0 .. #vertices.attributes - 1`), or `nil` for `gl_VertexID`-only shaders.
- `instances`: per-instance `VertexLayout` (locations following `vertices`, divisor `1`); if non-`nil`, must contain at least one attribute.
- `uniform_blocks`: declared std140 blocks; block `i` binds to `Pass:set_uniforms(i - 1, ...)`.
- `samplers`: declared `sampler2D` names; sampler `i` binds to `Pass:set_texture(i - 1, ...)`.
- `blend`: default `BLEND_OPAQUE`.
- `depth_test`: default `false`; `depth_write`: default `false` (writes occur only when `depth_test` is enabled).
- `depth_compare`: default `COMPARE_LESS_EQUAL`.
- `cull`: default `CULL_NONE`.
- `topology`: default `TOPOLOGY_TRIANGLES`.
- `stencil`: optional `Stencil` state (default disabled).
- `color_write`: default `true`. Pass `false` for stencil-only or depth-only mask passes so all four color channels (`R, G, B, A`) stay untouched on both plain and opaque targets.

**Program reflection rules** (violations raise `gpu.shader`):
1. Every active non-`gl_` vertex attribute read by the vertex shader must appear in `vertices` or `instances` and have type `float`, `vec2`, `vec3`, or `vec4` (extra layout attributes ignored by the shader are allowed).
2. Active uniform blocks must match `uniform_blocks` 1-to-1 by name, and each rounded-to-16 byte size must match the shader's std140 block size.
3. Outside uniform blocks, only declared single `sampler2D` uniforms may be active, matching `samplers` 1-to-1 (no loose scalar/vector/matrix uniforms and no sampler arrays).

### `Pipeline:is_closed`

```titan signature
function Pipeline:is_closed(): boolean
```

Returns `true` if `Pipeline:close` or `Device:close` ran.

### `Pipeline:close`

```titan signature
function Pipeline:close()
```

Closes the pipeline and deletes its GL program and VAO. Idempotent and never raises.

## Render targets and readback

### `Target`

```titan signature
record Target
  const color: Texture
  const width: integer
  const height: integer
  const opaque: boolean
  const depth: boolean
end
```

Offscreen framebuffer attaching `color` (a `FORMAT_RGBA8` `Texture`) and optionally a D24S8 depth + stencil renderbuffer. Row 0 of `color` is the bottom of the image.

### `Device:create_target`

```titan signature
function Device:create_target(color: Texture, depth: boolean?, opaque: boolean?): Target
```

Creates an offscreen `Target` drawing into `color` outside a pass.

- `color`: `FORMAT_RGBA8` texture of this device (`FORMAT_RGBA8_SRGB` and `FORMAT_R8` raise `gpu.unsupported`).
- `depth`: attach a 24-bit depth + 8-bit stencil renderbuffer (default `false`).
- `opaque`: locks allocation-level opacity on `color`.
  - When `opaque == nil`, inherits `true` if `color` is already opaque (such as a borrowed `gpu.cui` viewport texture), otherwise `false` (plain).
  - If `color` already has an assigned opacity that disagrees with the requested value, raises `gpu.opaque_mismatch`.
  - When `color` first becomes opaque, `create_target` clears it once to `(0, 0, 0, 1)` with full color mask. Subsequent compatible opaque targets on the same `color` do **not** reclear it.
  - Every pass into an opaque target masks alpha writes (`ColorMask(true, true, true, false)`, or all `false` when `Pipeline.color_write == false`), including clears.

### `Target:is_usable`

```titan signature
function Target:is_usable(): boolean
```

Returns `true` when the target is not closed, its `color` texture is not closed, and its `Device` is still live.

### `Target:is_closed`

```titan signature
function Target:is_closed(): boolean
```

Returns `true` if `Target:close` or `Device:close` ran.

### `Target:close`

```titan signature
function Target:close()
```

Deletes the framebuffer and optional depth/stencil renderbuffer. Does **not** close `self.color`. Idempotent and never raises.

### `Device:read_pixels`

```titan signature
function Device:read_pixels(target: Target): string
```

Reads `target`'s color attachment as tightly packed stored RGBA8 bytes (`width * height * 4` bytes), flipped to **top-to-bottom** row order without alpha conversion. The RGB channels reflect whatever alpha convention was written into `target` (opaque targets store alpha `255`, whereas a translucent intermediate accumulated with premultiplied source-over stores premultiplied RGB); convert explicitly only when exporting with a known alpha representation. Not callable inside a pass.

In the browser, the page must compose `gpu/capture.bindings.mjs`; without that opt-in grant, `read_pixels` raises `gpu.gl_error` and leaves the device usable.

## Scoped render passes

### `Pass`

```titan signature
record Pass
end
```

Handle valid only inside its `Device:pass` or `Device:screen_pass` callback, on the Task/coroutine that opened the pass, while the device's epoch stays live.

### `Device:pass`

```titan signature
function Device:pass(target: Target, body: function(Pass), clear: Color?, clear_depth: boolean?,
                     clear_stencil: integer?)
```

Acquires the context exclusively, enters Baseline B (`B_gpu_enter`), binds `target`, sets viewport `(0, 0, target.width, target.height)`, applies optional clears, runs `body(pass)`, restores Baseline B (`B_gpu_exit`) and framebuffer `0`, flushes deferred deletes, and releases the context ticket.

- `clear`: clears color to `clear` (on an opaque target, alpha remains `1.0`).
- `clear_depth`: clears depth to `1.0` (default `false`).
- `clear_stencil`: clears stencil to `0 .. 255` (raises `gpu.range` outside).

If `body` raises, its error propagates after epoch-checked cleanup and ticket release. If `body` succeeds and baseline restoration fails on a live epoch, the device is marked poisoned and `gpu.poisoned` is raised.

### `Device:screen_pass`

```titan signature
function Device:screen_pass(width: integer, height: integer, body: function(Pass), clear: Color?,
                            clear_depth: boolean?, clear_stencil: integer?)
```

Runs a render pass into whatever framebuffer the external host already has bound, with viewport `(0, 0, width, height)`, writing all four RGBA channels (`opaque = false`) and leaving the host's framebuffer binding intact on exit (it does not restore the host's previous viewport). Because framebuffer-touching `gpu` calls (`pass`, `read_pixels`, `create_target`, clearing `create_texture`) leave draw and read framebuffer `0` bound (while neutral calls like `create_buffer` may leave it unchanged), hosts must explicitly bind their intended framebuffer before calling `screen_pass` and before `Hud:render`; see [External host state contract](../explanation/ownership-and-state.md#external-host-state-contract). Intended for standalone hosts (and `cui.hud` coexistence) rather than `gpu.cui` viewports.

### `Pass:set_pipeline`

```titan signature
function Pass:set_pipeline(pipeline: Pipeline)
```

Activates `pipeline` and **clears all prior vertex, instance, index, uniform, and texture bindings** on this pass. Rebind every resource the new pipeline reads before drawing.

### `Pass:set_vertices`

```titan signature
function Pass:set_vertices(buffer: Buffer, offset: integer?)
```

Binds a `BUFFER_VERTEX` buffer starting at byte `offset` (default `0`, multiple of 4). Requires a current pipeline with non-empty vertex attributes (`gpu.unbound` otherwise).

### `Pass:set_instances`

```titan signature
function Pass:set_instances(buffer: Buffer, offset: integer?)
```

Binds a `BUFFER_VERTEX` buffer for per-instance attributes (divisor `1`) starting at byte `offset` (default `0`, multiple of 4). Requires a current pipeline with an instance layout.

### `Pass:set_indices`

```titan signature
function Pass:set_indices(buffer: Buffer)
```

Binds a `BUFFER_INDEX` buffer for `Pass:draw_indexed`.

### `Pass:set_uniforms`

```titan signature
function Pass:set_uniforms(slot: integer, buffer: Buffer, offset: integer?, size: integer?)
```

Binds a `BUFFER_UNIFORM` buffer to 0-based `slot`.

- When both `offset` and `size` are `nil`, binds the entire buffer (`buffer.byte_size >= round16(block.byte_size)`).
- Otherwise, `offset` (default `0`) must be a multiple of `Limits.uniform_alignment`, and `size` (default `round16(block.byte_size)`) must hold the block within `buffer.byte_size`.

### `Pass:set_texture`

```titan signature
function Pass:set_texture(slot: integer, texture: Texture, sampler: Sampler)
```

Binds `texture` and `sampler` to 0-based sampler `slot`. Raises `gpu.feedback` if `texture` is the color texture of this pass's `Target`.

### `Pass:set_viewport`

```titan signature
function Pass:set_viewport(x: integer, y: integer, width: integer, height: integer)
```

Sets the pixel viewport rectangle (origin **bottom-left**). Each pass begins with `(0, 0, width, height)` covering the full target.

### `Pass:set_scissor`

```titan signature
function Pass:set_scissor(x: integer, y: integer, width: integer, height: integer)
```

Clips draws to the pixel rectangle `(x, y, width, height)` (origin **bottom-left**). Passing `width == 0` or `height == 0` disables the scissor test.

### `Pass:set_stencil_reference`

```titan signature
function Pass:set_stencil_reference(value: integer)
```

Sets the stencil reference value (`0 .. 255`, default `0`) for subsequent draws in this pass.

### `Pass:draw`

```titan signature
function Pass:draw(first: integer, count: integer, instances: integer?)
```

Draws `count` vertices starting at `first`, `instances` times (default `1`). If `count == 0` or `instances == 0`, does nothing with zero GL calls. Validates live resources, required bindings, and vertex/instance buffer capacities before dispatching.

### `Pass:draw_indexed`

```titan signature
function Pass:draw_indexed(first: integer, count: integer, instances: integer?)
```

Draws `count` indices starting at index `first` (not byte offset), `instances` times (default `1`). If `count == 0` or `instances == 0`, does nothing with zero GL calls. Validates live resources, index range within the bound `BUFFER_INDEX`, and `ib.max_index < vertex_capacity` before dispatching.

## Directional GL state contract (Baseline B)

- **On pass entry (`B_gpu_enter`):** `gpu` never assumes the previous context user preserved GPU state. It explicitly binds the target framebuffer (unless `screen_pass`), sets viewport, disables scissor/blend/depth/cull/stencil/rasterizer-discard/sample-coverage/alpha-to-coverage/polygon-offset, resets depth range to `[0, 1]` (using `DepthRange` on desktop core, `DepthRangef` on OpenGL ES 3, and `depthRange` on WebGL2), and sets color/depth/stencil masks before clearing (using `ClearDepth`, `ClearDepthf`, or `clearDepth` respectively). Every texture and pixel transfer explicitly normalizes pack/unpack alignment (`1`), skips/row-length (`0`), pixel buffer bindings (`0`), and on WebGL2 `UNPACK_FLIP_Y_WEBGL = false` and `UNPACK_PREMULTIPLY_ALPHA_WEBGL = false`.
- **On pass exit (`B_gpu_exit`):** `gpu` unbinds every texture unit and sampler it touched (returning to texture unit `0`), unbinds every uniform block slot it touched, unbinds VAO, program, array/uniform/pack/unpack buffers (and element array buffer on ES/WebGL2), disables all toggled capabilities, restores full write masks `(true, true, true, true)` / depth `true` / stencil `0xFF`, and binds draw and read framebuffer `0` (except `screen_pass`, which preserves the host's framebuffer binding). For standalone hosts and non-zero framebuffers, see [External host state contract](../explanation/ownership-and-state.md#external-host-state-contract).
