# How to render an isometric scene with dynamic lighting and wall cutaway

This guide shows how to combine `gpu.math`, `gpu.batch`, and offscreen `gpu.Target` passes to render a 2:1 isometric room with:

1. Depth-sorted floor and wall tiles with per-tile foreground wall cutaway.
2. A hard-edged visibility-polygon lightmap multiplied over the floor (`BLEND_MULTIPLY`) while faded walls still cast shadows.
3. Additive lantern glow (`BLEND_ADDITIVE`).
4. A manual 2x2 box-filter atlas downsample chain (`gl_VertexID` + `texelFetch`) with 4-px sprite gutters for crisp zoom across `0.4x .. 2.5x` without v1 mipmaps.

For a complete working program using passes 1–3, see `examples/viewport-demo/iso_room.titan`.

## 1. Project 2:1 isometric tiles and draw with `gpu.batch`

Use `gpu.math.iso_project(x, y, tile_w, tile_h)` with `tile_h = tile_w * 0.5` so map `+x` runs down-right and map `+y` runs down-left in a y-down pixel space (`gmath.ortho(0.0, w, h, 0.0, -1.0, 1.0)`).

Record `Batch:index_count()` boundaries between groups so one `Batch:upload` drives multiple blend modes and textures in a single render pass:

- **Floor tiles** (`0 .. floor_end`): drawn with `BLEND_ALPHA` (or `BLEND_PREMULTIPLIED` for premultiplied atlases).
- **Walls and characters** (`floor_end .. walls_end`): sorted back-to-front by map depth; foreground wall tiles in front of the player pass `alpha = 0.3` to `Batch:corners` while their wall segments remain in the visibility occluder list so they continue casting shadows.
- **Additive glows** (`walls_end .. end`): drawn last with `BLEND_ADDITIVE` using `Batch:fan` (for premultiplied glow or lightmap shaders whose RGB is already scaled by alpha or outputs `vec4(light_rgb, 0.0)`, use `BLEND_PREMULTIPLIED_ADDITIVE` so source alpha does not attenuate or zero the emitted light).

## 2. Render a visibility-polygon lightmap and multiply it over the floor

Compute the 2D visibility polygon from the light origin `(lx, ly)` against your wall segments on the CPU, project its vertices with `iso_project`, and feed the closed ring to `Batch:fan` into an offscreen plain `FORMAT_RGBA8` target (`opaque = false`). Clear that lightmap target to your ambient light color (for example `gpu.rgba(0.25, 0.25, 0.25, 1.0)`), draw the lit visibility fan into it with `BLEND_OPAQUE`, and multiply the resulting texture over the floor in the main target pass using `BLEND_MULTIPLY`.

Because a `gpu.Target`'s color texture stores row 0 at the bottom, flip V (`v0 = 1.0, v1 = 0.0`) when drawing the full-screen lightmap quad into a y-down orthographic pass.

```titan module name=iso_passes
local gpu = import "gpu"
local batch = import "gpu.batch"
local gmath = import "gpu.math"

record IsoPipelines
  const alpha: gpu.Pipeline
  const multiply: gpu.Pipeline
  const flat: gpu.Pipeline
  const glow: gpu.Pipeline
end

function create_iso_pipelines(dev: gpu.Device): IsoPipelines
  return IsoPipelines {
    alpha = batch.pipeline(dev, gpu.BLEND_ALPHA),
    multiply = batch.pipeline(dev, gpu.BLEND_MULTIPLY),
    flat = batch.pipeline(dev, gpu.BLEND_OPAQUE, false),
    glow = batch.pipeline(dev, gpu.BLEND_ADDITIVE, false),
  }
end

function render_iso_frame(dev: gpu.Device, pipes: IsoPipelines, target: gpu.Target, lightmap: gpu.Target,
                          atlas: gpu.Texture, sampler: gpu.Sampler, lights: batch.Batch, world: batch.Batch,
                          screen: batch.Batch, floor_end: integer, walls_end: integer, view: gmath.Mat4)
  const w, h = target.width * 1.0, target.height * 1.0
  const screen_view = gmath.ortho(0.0, w, h, 0.0, -1.0, 1.0)
  screen:clear()
  -- Target color textures have row 0 at the bottom: flip V for y-down screen space.
  screen:quad(0.0, 0.0, w, h, 0.0, 1.0, 1.0, 0.0)

  lights:upload(dev, view)
  world:upload(dev, view)
  screen:upload(dev, screen_view)

  -- Pass 1: draw visibility fan onto the ambient-cleared lightmap.
  dev:pass(lightmap, function (p: gpu.Pass)
    p:set_pipeline(pipes.flat)
    lights:draw(p)
  end, gpu.rgba(0.25, 0.25, 0.25, 1.0))

  -- Pass 2: floor -> multiply lightmap -> back-to-front walls/player (with faded foreground walls) -> additive glow.
  dev:pass(target, function (p: gpu.Pass)
    p:set_pipeline(pipes.alpha)
    p:set_texture(0, atlas, sampler)
    world:draw(p, 0, floor_end)

    p:set_pipeline(pipes.multiply)
    p:set_texture(0, lightmap.color, sampler)
    screen:draw(p)

    p:set_pipeline(pipes.alpha)
    p:set_texture(0, atlas, sampler)
    world:draw(p, floor_end, walls_end - floor_end)

    p:set_pipeline(pipes.glow)
    world:draw(p, walls_end)
  end, gpu.rgba(0.06, 0.05, 0.08, 1.0))
end
```

If you write a custom quad batcher with a vertex layout other than `gpu.batch.LAYOUT`, allocate its index buffer once with `gpu.batch.quad_indices(max_quads)` sized to match your vertex buffer's quad capacity (`4 * max_quads` vertices) so `Pass:draw_indexed` satisfies `max_index < vertex_capacity`.

## 3. Build a manual 2x2 atlas downsample chain for smooth zoom

`gpu` v1 textures have a single level (no automatic mipmaps). When zooming a high-resolution sprite atlas below `0.75x`, bilinear sampling of the full-resolution texture shimmers. Generate a 2- or 3-level chain once on the GPU when uploading the atlas:

1. **Pack sprites with 4-px gutters** (2-px extruded or transparent border around each cell on a power-of-four-divisible atlas size) so two successive 2x2 box-filter passes never bleed neighboring sprites across cell edges. Premultiply RGB by alpha in the atlas (and draw with `gpu.BLEND_PREMULTIPLIED`) so transparent gutter texels do not create dark fringes.
2. **Render each half-resolution level with a `gl_VertexID` full-screen triangle** (no vertex buffer needed: pass `vertices = nil` to `create_pipeline`) and `texelFetch` averaging each 2x2 texel block.
3. **Select the level from zoom:** sample level 1 (`1x`) above `0.75x`, level 2 (`1/2x`) in `[0.38x, 0.75x]`, and level 3 (`1/4x`) below `0.38x`. Normalized sprite UVs stay identical across all three levels.

```titan module name=atlas_mip_chain
local gpu = import "gpu"

const FULLSCREEN_VS: string = [[
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
]]

const HALVE_FS: string = [[
uniform sampler2D u_source;
out vec4 frag_color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2;
  frag_color = 0.25 * (
    texelFetch(u_source, p, 0)
    + texelFetch(u_source, p + ivec2(1, 0), 0)
    + texelFetch(u_source, p + ivec2(0, 1), 0)
    + texelFetch(u_source, p + ivec2(1, 1), 0)
  );
}
]]

local function halve_level(dev: gpu.Device, pipe: gpu.Pipeline, sampler: gpu.Sampler, src: gpu.Texture): gpu.Texture
  const w, h = src.width // 2, src.height // 2
  const dst = dev:create_texture(w, h)
  local ok = false
  defer if not ok then dst:close() end
  const target = dev:create_target(dst, false, false)
  defer target:close()
  dev:pass(target, function (p: gpu.Pass)
    p:set_pipeline(pipe)
    p:set_texture(0, src, sampler)
    p:draw(0, 3)
  end)
  ok = true
  return dst
end

function build_downsample_chain(dev: gpu.Device, level0: gpu.Texture): {gpu.Texture}
  const sampler = dev:create_sampler(gpu.FILTER_NEAREST, gpu.WRAP_CLAMP, gpu.WRAP_CLAMP)
  defer sampler:close()
  const shader = dev:create_shader(FULLSCREEN_VS, HALVE_FS)
  defer shader:close()
  const pipe = dev:create_pipeline { shader = shader, samplers = { "u_source" } }
  defer pipe:close()
  const level1 = halve_level(dev, pipe, sampler, level0)
  local ok = false
  defer if not ok then level1:close() end
  const level2 = halve_level(dev, pipe, sampler, level1)
  ok = true
  return { level0, level1, level2 }
end
```

Close `level1` and `level2` (along with `level0`) when shutting down or rebuilding for a new `gpu.Device`.

## Related documentation

- [`gpu.batch` reference](../reference/gpu-batch.md)
- [`gpu.math` reference](../reference/gpu-math.md)
- [About context ownership, GL state, and v1 boundaries](../explanation/ownership-and-state.md)
