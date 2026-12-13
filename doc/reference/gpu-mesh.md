# `gpu.mesh` reference

Procedural 3D and 2D meshes producing interleaved `gpu.Floats` vertices and 32-bit `gpu.Indices`, plus upload and draw helpers. Available on both native and browser targets; building meshes on the CPU requires no GPU context.

```titan signature
local gpu = import "gpu"
local mesh = import "gpu.mesh"
```

## Vertex format and winding

Every builder emits vertices matching `LAYOUT`: `a_position` (`vec3`), `a_normal` (`vec3`, unit outward), and `a_uv` (`vec2`), packed at 32 bytes (`8` floats) per vertex. Triangles wind counter-clockwise when viewed from outside (front faces under `gpu.CULL_BACK`). Texture coordinates place `v = 0` at the top edge so textures uploaded top row first appear upright.

All division counts must lie in `[min, 4096]` and all dimension sizes must be strictly positive and finite; invalid parameters raise a string error.

## Constants

### `LAYOUT`

```titan signature
const LAYOUT: gpu.VertexLayout
```

Vertex layout shared by every mesh: `a_position` (`ATTR_FLOAT3`, offset 0), `a_normal` (`ATTR_FLOAT3`, offset 12), and `a_uv` (`ATTR_FLOAT2`, offset 24), stride 32 bytes.

### `FLOATS_PER_VERTEX`

```titan signature
const FLOATS_PER_VERTEX: integer
```

Number of floats per vertex in `Mesh.vertices` (`8`).

## Types and upload

### `Mesh`

```titan signature
record Mesh
  const vertices: gpu.Floats
  const indices: gpu.Indices
  const layout: gpu.VertexLayout
  const vertex_count: integer
  const index_count: integer
end
```

CPU-side geometry produced by a mesh builder.

- `vertices`: `vertex_count * FLOATS_PER_VERTEX` floats laid out as `layout`.
- `indices`: `index_count` 32-bit triangle indices (three per triangle).
- `layout`: `LAYOUT`.
- `vertex_count`, `index_count`: counts of vertices and indices.

### `MeshBuffers`

```titan signature
record MeshBuffers
  const vertices: gpu.Buffer
  const indices: gpu.Buffer
  const index_count: integer
end
```

GPU vertex and index buffers created by `Mesh:upload`. Close with `defer buffers:close()`.

### `Mesh:upload`

```titan signature
function Mesh:upload(dev: gpu.Device): MeshBuffers
```

Creates static `BUFFER_VERTEX` and `BUFFER_INDEX` buffers on `dev` and uploads `self.vertices` and `self.indices`. Call outside a render pass. If either buffer creation or upload raises, the partially created buffers are closed before the error propagates. Allocations are checked on an owned error channel; uploads follow `dev`'s checked-upload setting (disabled by default). Enable checked uploads before this call for immediate error attribution: index-buffer creation can otherwise drain a flag left by the vertex upload.

### `MeshBuffers:draw`

```titan signature
function MeshBuffers:draw(pass: gpu.Pass, instances: integer?)
```

Binds `self.vertices` and `self.indices` on `pass` and calls `pass:draw_indexed(0, self.index_count, instances)`. Set a pipeline whose vertex layout matches `LAYOUT` before calling.

- `instances`: instance count (default `1`).

### `MeshBuffers:close`

```titan signature
function MeshBuffers:close()
```

Closes both GPU buffers. Idempotent and never raises.

## Procedural builders

### `uv_sphere`

```titan signature
function uv_sphere(radius: float, segments: integer?, rings: integer?): Mesh
```

Builds a UV sphere centered at the origin with poles on the `y` axis. Coordinate `u` wraps once around from `-x` toward `+z`; `v` runs from `0` at the north pole (`+y`) to `1` at the south pole (`-y`). Seam vertices are duplicated for clean equirectangular texture wrapping.

- `radius`: sphere radius (`> 0`).
- `segments`: longitudinal divisions (default `32`, minimum `3`).
- `rings`: latitudinal divisions from pole to pole (default `16`, minimum `2`).

### `ring_disc`

```titan signature
function ring_disc(inner: float, outer: float, segments: integer?): Mesh
```

Builds a flat annulus in the `xz` plane centered at the origin with normal `+y` (draw with `gpu.CULL_NONE` to view both sides). Coordinate `u` runs radially from `0` at `inner` to `1` at `outer`; `v` runs once around.

- `inner`: inner radius (`>= 0`).
- `outer`: outer radius (`> inner`).
- `segments`: circumferential divisions (default `64`, minimum `3`).

### `quad`

```titan signature
function quad(width: float?, height: float?): Mesh
```

Builds a single-cell rectangle in the `xy` plane centered at the origin, facing `+z`, with `(u, v) = (0, 0)` at its top-left corner.

- `width`: span along `x` (default `1.0`).
- `height`: span along `y` (default `1.0`).

### `box`

```titan signature
function box(width: float?, height: float?, depth: float?): Mesh
```

Builds an origin-centered box with flat-shaded faces (24 vertices, 36 indices). Each face maps `(0, 0) .. (1, 1)` upright when seen from outside (top face has `-z` up, bottom face has `+z` up).

- `width`, `height`, `depth`: spans along `x`, `y`, and `z` (default `1.0` each).

### `grid_plane`

```titan signature
function grid_plane(width: float?, depth: float?, columns: integer?, rows: integer?): Mesh
```

Builds a subdivided rectangle in the `xz` plane centered at the origin, facing `+y`, with `(u, v) = (0, 0)` at `(-x, -z)` and `(1, 1)` at `(+x, +z)`.

- `width`, `depth`: spans along `x` and `z` (default `1.0` each).
- `columns`, `rows`: cell counts along `x` and `z` (default `1` each, minimum `1`).

### `torus`

```titan signature
function torus(radius: float, tube: float, segments: integer?, sides: integer?): Mesh
```

Builds a torus around the `y` axis with major radius `radius` and tube radius `tube`. Coordinate `u` runs around the `y` axis; `v` runs around the tube cross-section.

- `radius`, `tube`: major and minor radii (`> 0`).
- `segments`: divisions around the `y` axis (default `48`, minimum `3`).
- `sides`: divisions around the tube (default `16`, minimum `3`).

### `cone`

```titan signature
function cone(radius: float, height: float, segments: integer?): Mesh
```

Builds a closed cone whose circular base lies on the `xz` plane (facing `-y`) and whose apex sits at `(0, height, 0)`. On the side, `u` runs around the circumference and `v` runs from `0` at the apex to `1` at the base.

- `radius`, `height`: base radius and cone height (`> 0`).
- `segments`: circumferential divisions (default `32`, minimum `3`).

```titan fragment
const sphere = mesh.uv_sphere(1.0, 32, 16)
const rings = mesh.ring_disc(1.2, 2.3, 64)
if sphere.index_count == 0 or rings.vertex_count == 0 then return end
```
