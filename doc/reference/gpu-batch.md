# `gpu.batch` reference

Dynamic 2D and isometric batcher collecting textured quads, rotated sprites, free quads, convex polygons, and triangle fans into CPU staging arrays, uploading them once per frame, and drawing arbitrary index ranges inside a `gpu.Pass`. Available on both native and browser targets.

```titan signature
local gpu = import "gpu"
local gmath = import "gpu.math"
local batch = import "gpu.batch"
```

## Frame lifecycle

1. Call `b:clear()` to reset vertex and index counts without freeing memory.
2. Append geometry (`quad`, `corners`, `sprite`, `polygon`, `fan`, or raw `vertex` / `triangle`), recording `b:index_count()` boundaries where textures or blend modes change.
3. Outside a pass, call `b:upload(dev, view)` with a projection matrix (such as `gmath.ortho(0.0, w, h, 0.0, -1.0, 1.0)`). GPU buffers are created or grown only when the device changes or the geometry outgrows them.
4. Inside `dev:pass(...)`, bind a compatible pipeline (from `batch.pipeline` or any pipeline reading `LAYOUT` and `VIEW` at slot `0`), bind textures, and call `b:draw(pass, first, count)` for each range.

## Constants

### `LAYOUT`

```titan signature
const LAYOUT: gpu.VertexLayout
```

Per-vertex layout for every `Batch`: `a_position` (`ATTR_FLOAT2`, offset 0), `a_uv` (`ATTR_FLOAT2`, offset 8), and `a_color` (`ATTR_FLOAT4`, offset 16), stride 32 bytes.

### `VIEW`

```titan signature
const VIEW: gpu.UniformBlock
```

Uniform block `{ name = "BatchView", byte_size = 64 }` bound at slot `0`, holding `mat4 batch_view`.

### `FLOATS_PER_VERTEX`

```titan signature
const FLOATS_PER_VERTEX: integer
```

Number of floats per batch vertex (`8`: `x, y, u, v, r, g, b, a`).

### `VERTEX_SHADER`

```titan signature
const VERTEX_SHADER: string
```

Default vertex shader reading `BatchView` and `LAYOUT`, forwarding `v_uv` and `v_color`, and writing `gl_Position = batch_view * vec4(a_position, 0.0, 1.0)`.

### `TEXTURED_FRAGMENT`

```titan signature
const TEXTURED_FRAGMENT: string
```

Default textured fragment shader multiplying `texture(batch_texture, v_uv)` (sampler slot `0`) by `v_color`.

### `COLOR_FRAGMENT`

```titan signature
const COLOR_FRAGMENT: string
```

Default untextured fragment shader writing `v_color`.

## Standalone helpers

### `quad_indices`

```titan signature
function quad_indices(max_quads: integer): gpu.Indices
```

Builds a `gpu.Indices` array of `max_quads * 6` triangle indices (`0, 1, 2, 0, 2, 3`, advancing by 4 vertices per quad) for custom-vertex-layout quad batchers.

- `max_quads`: number of quads (`1 .. 16777216`; raises `gpu.range` outside this range).

Because `gpu` validates that a bound index buffer's highest stored index (`max_index`) is strictly less than the vertex buffer's vertex capacity regardless of the drawn sub-range, size `max_quads` to match the paired vertex buffer's capacity in quads (`4 * max_quads` vertices).

### `pipeline`

```titan signature
function pipeline(dev: gpu.Device, blend: gpu.Blend?, textured: boolean?, fragment: string?,
                  samplers: (const? {string})?): gpu.Pipeline
```

Creates a `gpu.Pipeline` compatible with `Batch:draw`, using `VERTEX_SHADER`, `LAYOUT`, and `VIEW` in uniform slot `0`.

- `blend`: blend state (default `gpu.BLEND_ALPHA`).
- `textured`: when `fragment` is `nil`, `true` (default) selects `TEXTURED_FRAGMENT` with sampler `batch_texture` in slot `0`; `false` selects `COLOR_FRAGMENT` with no samplers.
- `fragment`: optional custom fragment shader source receiving `in vec2 v_uv;` and `in vec4 v_color;`.
- `samplers`: sampler names declared by custom `fragment` (default empty when `fragment` is given).

## Batch

### `Batch`

```titan signature
record Batch
end
```

Dynamic CPU staging buffers paired with lazily grown GPU vertex, index, and uniform buffers. Close with `defer b:close()`.

### `new`

```titan signature
function new(vertices: integer?): Batch
```

Creates an empty `Batch`.

- `vertices`: initial vertex capacity before doubling (default `1024`; valid range `4 .. 16777216`, raises `gpu.range` outside).

### `Batch:clear`

```titan signature
function Batch:clear()
```

Resets vertex, index, and uploaded counts to `0` while retaining allocated CPU and GPU buffers. Previously uploaded geometry cannot be drawn until the next `upload`.

### `Batch:vertex_count`

```titan signature
function Batch:vertex_count(): integer
```

Returns the number of vertices appended since the last `clear`.

### `Batch:index_count`

```titan signature
function Batch:index_count(): integer
```

Returns the number of indices appended since the last `clear`. Capture this value before and after a group of calls to pass `(first, count)` ranges to `Batch:draw`.

### `Batch:vertex`

```titan signature
function Batch:vertex(x: float, y: float, u: float, v: float, r: float, g: float, b: float, a: float): integer
```

Appends one vertex and returns its 0-based index (since `clear`) for use with `Batch:triangle`. Raises `gpu.closed` after `close` or `gpu.range` if vertex count exceeds `16777216`.

### `Batch:triangle`

```titan signature
function Batch:triangle(a: integer, b: integer, c: integer)
```

Appends one triangle referencing three 0-based vertex indices returned by `Batch:vertex`. Raises `gpu.range` if any index is outside `0 .. vertex_count() - 1` or total indices exceed `50331648`.

### `Batch:corners`

```titan signature
function Batch:corners(x0: float, y0: float, x1: float, y1: float, x2: float, y2: float, x3: float, y3: float,
                       u0: float?, v0: float?, u1: float?, v1: float?, r: float?, g: float?, b: float?, a: float?)
```

Appends a free quad with corners `(x0, y0)` top-left, `(x1, y1)` top-right, `(x2, y2)` bottom-right, and `(x3, y3)` bottom-left (suited to isometric diamonds and vertical wall faces).

- `u0, v0, u1, v1`: UV rectangle (default `0.0, 0.0, 1.0, 1.0`).
- `r, g, b, a`: straight RGBA tint (default `1.0, 1.0, 1.0, 1.0`).

### `Batch:quad`

```titan signature
function Batch:quad(x: float, y: float, w: float, h: float, u0: float?, v0: float?, u1: float?, v1: float?,
                    r: float?, g: float?, b: float?, a: float?)
```

Appends an axis-aligned rectangle with top-left corner `(x, y)` and size `(w, h)`. UV and color defaults match `corners`.

### `Batch:sprite`

```titan signature
function Batch:sprite(x: float, y: float, w: float, h: float, angle: float?, origin_x: float?, origin_y: float?,
                      u0: float?, v0: float?, u1: float?, v1: float?, r: float?, g: float?, b: float?, a: float?)
```

Appends a `w` x `h` sprite whose local pivot `(origin_x, origin_y)` (relative to its top-left corner; default `(w * 0.5, h * 0.5)`) sits at `(x, y)`, rotated clockwise by `angle` radians (default `0.0`) on a y-down coordinate system. UV and color defaults match `corners`.

### `Batch:polygon`

```titan signature
function Batch:polygon(points: const? {float}, r: float, g: float, b: float, a: float)
```

Appends a solid-colored convex polygon from flat `x, y` pairs (`#points` even and `>= 6`, i.e., at least 3 vertices), triangulated as a fan from vertex 0 with UVs `(0, 0)`. Raises `gpu.range` on odd or short arrays.

### `Batch:fan`

```titan signature
function Batch:fan(cx: float, cy: float, points: const? {float}, cr: float, cg: float, cb: float, ca: float,
                   er: float, eg: float, eb: float, ea: float)
```

Appends a closed triangle fan radiating from center `(cx, cy)` (colored `cr, cg, cb, ca`) to perimeter `points` (flat `x, y` pairs, at least 3 points in either winding order, colored `er, eg, eb, ea`). Connects the last perimeter point back to the first. Useful for visibility polygons, lightmaps, and radial glows.

### `Batch:upload`

```titan signature
function Batch:upload(dev: gpu.Device, view: gmath.Mat4)
```

Uploads `view` and all appended vertices and indices to `dev`'s GPU buffers. Call outside a render pass before drawing. Switching `dev` (for example after context recovery) automatically releases old GPU buffers and allocates fresh ones on `dev`. Raises `gpu.closed` after `close`.

### `Batch:draw`

```titan signature
function Batch:draw(pass: gpu.Pass, first: integer?, count: integer?)
```

Binds the batch's vertex, index, and uniform buffers (slot `0`) on `pass` and draws `count` indices starting at `first` (defaults: `first = 0`, `count = uploaded_indices - first`). A `count` of `0` (including when `upload` has not sent geometry yet) is a no-op. Raises `gpu.range` if `first` or `count` is negative or exceeds what the last `upload` sent.

### `Batch:close`

```titan signature
function Batch:close()
```

Closes the batch's GPU buffers and marks the batch closed. Idempotent and never raises.

```titan fragment
const b = batch.new(32)
defer b:close()
b:quad(10.0, 20.0, 64.0, 64.0)
const split_at = b:index_count()
b:fan(42.0, 52.0, { 10.0, 20.0, 74.0, 20.0, 74.0, 84.0, 10.0, 84.0 },
      1.0, 0.9, 0.7, 1.0, 1.0, 0.6, 0.2, 0.0)
if split_at ~= 6 or b:index_count() ~= 18 then return end
```
