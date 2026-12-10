# `gpu.math` reference

Pure-Titan vectors, column-major right-handed 4x4 matrices for OpenGL clip space (y up, z in [-1, 1]), and 2:1 isometric tile-map projections. Available on both native and browser targets; importing `gpu.math` requires no GPU context and grants no browser authority.

```titan signature
local gmath = import "gpu.math"
```

## Conventions

- **Column-major storage:** `Mat4` stores element `(row r, column c)` in field `m<4c + r>`, matching the 16-float order read by GLSL `mat4` and std140 uniform blocks. Fields `m12`, `m13`, and `m14` hold translation.
- **Multiplication order:** `mul(a, b)` computes `a * b` (column vectors on the right), so `b` applies first and `a` applies second.
- **Angles and handedness:** Rotations take radians and follow the right-hand rule (counter-clockwise when looking from the positive axis toward the origin).

## 2D vectors

### `Vec2`

```titan signature
record Vec2
  const x: float
  const y: float
end
```

A 2D vector or point.

### `vec2`

```titan signature
function vec2(x: float, y: float): Vec2
```

Constructs a `Vec2`.

### `Vec2:add`

```titan signature
function Vec2:add(o: Vec2): Vec2
```

Returns `self + o`.

### `Vec2:sub`

```titan signature
function Vec2:sub(o: Vec2): Vec2
```

Returns `self - o`.

### `Vec2:scale`

```titan signature
function Vec2:scale(k: float): Vec2
```

Returns `self * k`.

### `Vec2:dot`

```titan signature
function Vec2:dot(o: Vec2): float
```

Returns the dot product `self.x * o.x + self.y * o.y`.

### `Vec2:length`

```titan signature
function Vec2:length(): float
```

Returns the Euclidean length of `self`.

### `Vec2:normalize`

```titan signature
function Vec2:normalize(): Vec2
```

Returns `self` scaled to length 1, or `self` unchanged when its length is 0.

### `Vec2:lerp`

```titan signature
function Vec2:lerp(o: Vec2, t: float): Vec2
```

Returns linear interpolation `self + (o - self) * t`.

## 3D vectors

### `Vec3`

```titan signature
record Vec3
  const x: float
  const y: float
  const z: float
end
```

A 3D vector or point.

### `vec3`

```titan signature
function vec3(x: float, y: float, z: float): Vec3
```

Constructs a `Vec3`.

### `Vec3:add`

```titan signature
function Vec3:add(o: Vec3): Vec3
```

Returns `self + o`.

### `Vec3:sub`

```titan signature
function Vec3:sub(o: Vec3): Vec3
```

Returns `self - o`.

### `Vec3:scale`

```titan signature
function Vec3:scale(k: float): Vec3
```

Returns `self * k`.

### `Vec3:dot`

```titan signature
function Vec3:dot(o: Vec3): float
```

Returns the dot product of `self` and `o`.

### `Vec3:cross`

```titan signature
function Vec3:cross(o: Vec3): Vec3
```

Returns the right-handed cross product `self x o`.

### `Vec3:length`

```titan signature
function Vec3:length(): float
```

Returns the Euclidean length of `self`.

### `Vec3:normalize`

```titan signature
function Vec3:normalize(): Vec3
```

Returns `self` scaled to length 1, or `self` unchanged when its length is 0.

### `Vec3:lerp`

```titan signature
function Vec3:lerp(o: Vec3, t: float): Vec3
```

Returns linear interpolation `self + (o - self) * t`.

## 4D vectors

### `Vec4`

```titan signature
record Vec4
  const x: float
  const y: float
  const z: float
  const w: float
end
```

A 4D vector (homogeneous coordinate or RGBA value).

### `vec4`

```titan signature
function vec4(x: float, y: float, z: float, w: float): Vec4
```

Constructs a `Vec4`.

### `Vec4:add`

```titan signature
function Vec4:add(o: Vec4): Vec4
```

Returns `self + o`.

### `Vec4:sub`

```titan signature
function Vec4:sub(o: Vec4): Vec4
```

Returns `self - o`.

### `Vec4:scale`

```titan signature
function Vec4:scale(k: float): Vec4
```

Returns `self * k`.

### `Vec4:dot`

```titan signature
function Vec4:dot(o: Vec4): float
```

Returns the dot product of `self` and `o`.

### `Vec4:length`

```titan signature
function Vec4:length(): float
```

Returns the Euclidean length of `self`.

## 4x4 matrices

### `Mat4`

```titan signature
record Mat4
  const m0: float
  const m1: float
  const m2: float
  const m3: float
  const m4: float
  const m5: float
  const m6: float
  const m7: float
  const m8: float
  const m9: float
  const m10: float
  const m11: float
  const m12: float
  const m13: float
  const m14: float
  const m15: float
end
```

A 4x4 column-major matrix (`m0..m3` is column 0, `m12..m15` is column 3).

### `identity`

```titan signature
function identity(): Mat4
```

Returns the 4x4 identity matrix.

### `from_array`

```titan signature
function from_array(values: const? {float}): Mat4
```

Builds a `Mat4` from 16 floats in column-major order. Raises a string error when `#values ~= 16`.

### `Mat4:to_array`

```titan signature
function Mat4:to_array(): {float}
```

Returns a fresh 16-element array of floats in column-major order (suitable for `gpu.Floats:set_mat4`).

### `Mat4:get`

```titan signature
function Mat4:get(row: integer, col: integer): float
```

Returns element `(row, col)`, with 0-based `row` and `col` in `0 .. 3`. Raises a string error outside `0 .. 3`.

### `mul`

```titan signature
function mul(a: Mat4, b: Mat4): Mat4
```

Returns `a * b` (applies `b`, then `a`).

### `Mat4:mul`

```titan signature
function Mat4:mul(b: Mat4): Mat4
```

Returns `mul(self, b)`.

### `transpose`

```titan signature
function transpose(m: Mat4): Mat4
```

Returns the transpose of `m`.

### `inverse`

```titan signature
function inverse(m: Mat4): Mat4?
```

Returns the inverse of `m`, or `nil` when `m` is singular (determinant is 0 or NaN).

## Transforms and cameras

### `translate`

```titan signature
function translate(x: float, y: float, z: float): Mat4
```

Returns a translation matrix by `(x, y, z)`.

### `scale`

```titan signature
function scale(x: float, y: float, z: float): Mat4
```

Returns a non-uniform scaling matrix by `(x, y, z)`.

### `rotate_x`

```titan signature
function rotate_x(angle: float): Mat4
```

Returns a rotation by `angle` radians about `+x`.

### `rotate_y`

```titan signature
function rotate_y(angle: float): Mat4
```

Returns a rotation by `angle` radians about `+y`.

### `rotate_z`

```titan signature
function rotate_z(angle: float): Mat4
```

Returns a rotation by `angle` radians about `+z`.

### `rotate`

```titan signature
function rotate(angle: float, axis: Vec3): Mat4
```

Returns a rotation by `angle` radians about `axis` (normalized internally; returns `identity()` when `axis` has length 0).

### `perspective`

```titan signature
function perspective(fovy: float, aspect: float, near: float, far: float): Mat4
```

Returns a right-handed perspective projection onto OpenGL clip space (z in [-1, 1]) with the camera looking down `-z`.

- `fovy`: vertical field of view in radians (`0 < fovy < math.pi`).
- `aspect`: viewport width divided by height (`aspect > 0`).
- `near`, `far`: positive plane distances (`0 < near < far`).

Raises a string error when any constraint is violated.

### `ortho`

```titan signature
function ortho(left: float, right: float, bottom: float, top: float, near: float, far: float): Mat4
```

Returns an orthographic projection of `[left, right] x [bottom, top] x [-near, -far]` onto OpenGL clip space. Call `ortho(0.0, w, h, 0.0, -1.0, 1.0)` for 2D pixel coordinates with `+y` pointing down. Raises a string error when `right == left`, `top == bottom`, or `far == near`.

### `look_at`

```titan signature
function look_at(eye: Vec3, target: Vec3, up: Vec3?): Mat4
```

Returns a right-handed view matrix for a camera at `eye` looking at `target`.

- `up`: world up direction (default `vec3(0.0, 1.0, 0.0)`).

Raises a string error when `eye` equals `target` or the view direction is parallel to `up`.

### `transform`

```titan signature
function transform(m: Mat4, v: Vec4): Vec4
```

Returns `m * v`.

### `transform_point`

```titan signature
function transform_point(m: Mat4, p: Vec3): Vec3
```

Transforms point `p` with implicit `w = 1` and performs the perspective divide by the resulting `w` (skipping the divide when `w == 1.0` or `w == 0.0`).

### `transform_vector`

```titan signature
function transform_vector(m: Mat4, v: Vec3): Vec3
```

Transforms direction `v` with implicit `w = 0` (no translation).

## Isometric projection

### `iso_project`

```titan signature
function iso_project(x: float, y: float, tile_width: float, tile_height: float, z: float?): Vec2
```

Projects map coordinates `(x, y)` (in tile units) at height `z` (in tile heights, default `0.0`) onto 2D screen coordinates with `+y` pointing down (matching `ortho(0.0, w, h, 0.0, -1.0, 1.0)`):

- Map `+x` runs down-right; map `+y` runs down-left.
- `tile_width` and `tile_height` give the screen-space width and height of one tile diamond (`tile_height = tile_width * 0.5` for 2:1 isometric).
- Tile `(i, j)` has its top corner at `iso_project(i, j, tile_width, tile_height)`.

### `iso_unproject`

```titan signature
function iso_unproject(sx: float, sy: float, tile_width: float, tile_height: float): Vec2
```

Inverts `iso_project` at height `z = 0.0`. Taking `math.floor` of the returned `x` and `y` gives the integer tile under screen point `(sx, sy)`.

```titan fragment
const proj = gmath.perspective(0.8, 16.0 / 9.0, 0.1, 100.0)
const view = gmath.look_at(gmath.vec3(0.0, 2.0, 6.0), gmath.vec3(0.0, 0.0, 0.0))
const vp = proj:mul(view)
const ndc = gmath.transform_point(vp, gmath.vec3(0.0, 0.0, 0.0))
const screen = gmath.iso_project(3.0, 2.0, 64.0, 32.0)
const map = gmath.iso_unproject(screen.x, screen.y, 64.0, 32.0)
if ndc.z > 1.0 or map.x < 0.0 then return end
```
