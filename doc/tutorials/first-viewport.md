# Your first viewport

In this tutorial, we will create a single Titan program that opens a `titan-cui` window, attaches a `gpu.cui` viewport, compiles a vertex and fragment shader, uploads a 3D mesh, and rotates a lit quad in response to dragging and zooming. The exact same `.titan` source compiles and runs on native OpenGL 3.3 / ES 3 and in the browser on WebGL2.

## Prerequisites

Install Titan `0.6.5` (or another `0.6.x >= 0.6.5`), `titan-cui >= 0.3.0`, and `titan-gpu >= 0.1.0`:

```sh
luarocks install titan-gpu
```

Create a fresh directory for the project:

```sh
mkdir hello-viewport && cd hello-viewport
```

## 1. Open a window with an empty viewport

Start with a minimal program in `main.titan` that opens a CUI window, attaches a `gpu.cui.Host`, creates a depth-buffered `Viewport`, and clears the viewport to deep slate blue.

```titan module name=step1
local cui = import "cui"
local app = import "cui.app"
local gpu = import "gpu"
local gcui = import "gpu.cui"

function main(_args: {string}): integer
  const window = app.create { title = "First Viewport", width = 720, height = 460 }
  defer window:close()
  const host = gcui.attach(window:ui())
  defer host:close()
  const view = host:viewport(true)
  defer view:close()
  window:run(function (ui: cui.Context)
    view:show(ui, "scene", function (target: gpu.Target)
      const dev? = host:device()
      if dev == nil then return end
      dev:pass(target, function (_: gpu.Pass)
      end, gpu.rgba(0.07, 0.11, 0.16, 1.0), true)
    end, false)
  end)
  return 0
end
```

Notice the order of `defer` statements: `defer window:close()` comes first, then `defer host:close()`, then `defer view:close()`. Because `defer` runs last-in, first-out, the viewport and GPU device close while the window's GL context is still open.

Build and run the program:

```sh
titanc -o build --exe build/hello-viewport main
./build/hello-viewport
```

A window filled with dark slate blue appears. Resize the window and notice the viewport resizes smoothly with it: even though we passed `dirty = false` to `view:show`, `Viewport` runs our `render` callback once whenever a new pixel size is staged, then pauses at zero GPU cost while the window is idle.

If your machine uses a software OpenGL driver (such as Mesa `llvmpipe`), CUI defaults to its software renderer and `host:device()` returns `nil`. Pass `renderer = app.RENDERER_OPENGL` in `app.create` (or run with `CUI_RENDERER=opengl`) to force OpenGL there.

## 2. Describe the uniforms and shaders

Next, let's draw a lit 3D quad from `gpu.mesh` (`mesh.quad`). We declare one std140 uniform block with `gpu.uniform_block` so Titan computes every byte offset and generates the exact `layout(std140)` GLSL header for our shaders.

Add the uniform block and shader strings above `main`:

```titan module name=step2
local gpu = import "gpu"
local gmath = import "gpu.math"
local mesh = import "gpu.mesh"

const FRAME = gpu.uniform_block("Frame", {
  gpu.field("mvp", gpu.UNIFORM_MAT4),
  gpu.field("model", gpu.UNIFORM_MAT4),
  gpu.field("light_dir", gpu.UNIFORM_VEC3),
  gpu.field("ambient", gpu.UNIFORM_FLOAT),
})

const VERTEX_SRC: string = FRAME.glsl .. [[
in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;
out vec3 v_normal;
out vec2 v_uv;
void main() {
  v_normal = normalize(mat3(model) * a_normal);
  v_uv = a_uv;
  gl_Position = mvp * vec4(a_position, 1.0);
}
]]

const FRAGMENT_SRC: string = FRAME.glsl .. [[
in vec3 v_normal;
in vec2 v_uv;
out vec4 frag_color;
void main() {
  vec3 base = vec3(0.25 + 0.65 * v_uv.x, 0.35 + 0.55 * (1.0 - v_uv.y), 0.72);
  float ndotl = max(dot(normalize(v_normal), normalize(light_dir)), 0.0);
  vec3 lit = base * (ambient + (1.0 - ambient) * ndotl);
  frag_color = vec4(lit, 1.0);
}
]]

record Scene
  const dev: gpu.Device
  const pipe: gpu.Pipeline
  const quad: mesh.MeshBuffers
  const ubuf: gpu.Buffer
  const staging: gpu.Floats
end

function open_scene(dev: gpu.Device): Scene
  const shader = dev:create_shader(VERTEX_SRC, FRAGMENT_SRC)
  defer shader:close()
  const pipe = dev:create_pipeline {
    shader = shader,
    vertices = mesh.LAYOUT,
    uniform_blocks = { FRAME.block },
    depth_test = true,
    depth_write = true,
  }
  const quad = mesh.quad(1.6, 1.6):upload(dev)
  const ubuf = dev:create_buffer(gpu.BUFFER_UNIFORM, FRAME.byte_size, true)
  return Scene { dev = dev, pipe = pipe, quad = quad, ubuf = ubuf, staging = FRAME:floats() }
end

function Scene:close()
  self.ubuf:close()
  self.quad:close()
  self.pipe:close()
end

function Scene:render(target: gpu.Target, yaw: float, pitch: float, dist: float)
  const aspect = target.width / target.height
  const proj = gmath.perspective(0.75, aspect, 0.1, 50.0)
  const view = gmath.look_at(gmath.vec3(0.0, 0.0, dist), gmath.vec3(0.0, 0.0, 0.0))
  const model = gmath.mul(gmath.rotate_y(yaw), gmath.rotate_x(pitch))
  const mvp = gmath.mul(proj, gmath.mul(view, model))
  FRAME:set_mat4(self.staging, "mvp", mvp)
  FRAME:set_mat4(self.staging, "model", model)
  FRAME:set_vec3(self.staging, "light_dir", 0.5, 0.7, 0.8)
  FRAME:set_float(self.staging, "ambient", 0.22)
  self.ubuf:write_floats(0, self.staging)
  self.dev:pass(target, function (p: gpu.Pass)
    p:set_pipeline(self.pipe)
    p:set_uniforms(0, self.ubuf)
    self.quad:draw(p)
  end, gpu.rgba(0.07, 0.11, 0.16, 1.0), true)
end
```

Notice two details in `open_scene`:
- Neither shader includes a `#version` line; `create_shader` supplies `#version 330 core` on desktop OpenGL and `#version 300 es` with `highp` precision on OpenGL ES and WebGL2.
- `defer shader:close()` runs as soon as `create_pipeline` finishes; linked pipelines stay valid after their source `Shader` closes.

## 3. Connect the scene, drag controls, and device recovery

Now let's put everything together in one complete `main.titan`. We keep `scene` next to its owning `gpu.Device`: whenever `host:device()` returns a new device (on the first frame, or after a browser WebGL2 context restore), we close the stale scene and call `open_scene(dev)`.

We also read `Interaction` from `view:show` to orbit the quad with pointer drags (`drag_dx`, `drag_dy`), zoom with the scroll wheel (`wheel_y`), and overlay a small Reset button in a `cui.STACK` panel sized with `height = cui.FIT` so it never blocks pointer input on the rest of the canvas.

```titan module name=step3
local cui = import "cui"
local app = import "cui.app"
local controls = import "cui.controls"
local layout = import "cui.layout"
local gpu = import "gpu"
local gcui = import "gpu.cui"
local gmath = import "gpu.math"
local mesh = import "gpu.mesh"
local math = import "math"

const FRAME = gpu.uniform_block("Frame", {
  gpu.field("mvp", gpu.UNIFORM_MAT4),
  gpu.field("model", gpu.UNIFORM_MAT4),
  gpu.field("light_dir", gpu.UNIFORM_VEC3),
  gpu.field("ambient", gpu.UNIFORM_FLOAT),
})

const VERTEX_SRC: string = FRAME.glsl .. [[
in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;
out vec3 v_normal;
out vec2 v_uv;
void main() {
  v_normal = normalize(mat3(model) * a_normal);
  v_uv = a_uv;
  gl_Position = mvp * vec4(a_position, 1.0);
}
]]

const FRAGMENT_SRC: string = FRAME.glsl .. [[
in vec3 v_normal;
in vec2 v_uv;
out vec4 frag_color;
void main() {
  vec3 base = vec3(0.25 + 0.65 * v_uv.x, 0.35 + 0.55 * (1.0 - v_uv.y), 0.72);
  float ndotl = max(dot(normalize(v_normal), normalize(light_dir)), 0.0);
  vec3 lit = base * (ambient + (1.0 - ambient) * ndotl);
  frag_color = vec4(lit, 1.0);
}
]]

record Scene
  const dev: gpu.Device
  const pipe: gpu.Pipeline
  const quad: mesh.MeshBuffers
  const ubuf: gpu.Buffer
  const staging: gpu.Floats
end

local function open_scene(dev: gpu.Device): Scene
  const shader = dev:create_shader(VERTEX_SRC, FRAGMENT_SRC)
  defer shader:close()
  const pipe = dev:create_pipeline {
    shader = shader,
    vertices = mesh.LAYOUT,
    uniform_blocks = { FRAME.block },
    depth_test = true,
    depth_write = true,
  }
  const quad = mesh.quad(1.6, 1.6):upload(dev)
  const ubuf = dev:create_buffer(gpu.BUFFER_UNIFORM, FRAME.byte_size, true)
  return Scene { dev = dev, pipe = pipe, quad = quad, ubuf = ubuf, staging = FRAME:floats() }
end

local function close_scene(scene: Scene)
  scene.ubuf:close()
  scene.quad:close()
  scene.pipe:close()
end

local function render_scene(scene: Scene, target: gpu.Target, yaw: float, pitch: float, dist: float)
  const aspect = target.width / target.height
  const proj = gmath.perspective(0.75, aspect, 0.1, 50.0)
  const view = gmath.look_at(gmath.vec3(0.0, 0.0, dist), gmath.vec3(0.0, 0.0, 0.0))
  const model = gmath.mul(gmath.rotate_y(yaw), gmath.rotate_x(pitch))
  const mvp = gmath.mul(proj, gmath.mul(view, model))
  FRAME:set_mat4(scene.staging, "mvp", mvp)
  FRAME:set_mat4(scene.staging, "model", model)
  FRAME:set_vec3(scene.staging, "light_dir", 0.5, 0.7, 0.8)
  FRAME:set_float(scene.staging, "ambient", 0.22)
  scene.ubuf:write_floats(0, scene.staging)
  scene.dev:pass(target, function (p: gpu.Pass)
    p:set_pipeline(scene.pipe)
    p:set_uniforms(0, scene.ubuf)
    scene.quad:draw(p)
  end, gpu.rgba(0.07, 0.11, 0.16, 1.0), true)
end

function main(_args: {string}): integer
  const window = app.create { title = "First Viewport", width = 720, height = 460 }
  defer window:close()
  const host = gcui.attach(window:ui())
  defer host:close()
  const view = host:viewport(true)
  defer view:close()
  local scene: Scene? = nil
  defer do
    const s? = scene
    if s ~= nil then close_scene(s) end
  end
  local yaw, pitch, dist = 0.4, -0.25, 3.2
  local dirty = true
  window:run(function (ui: cui.Context)
    layout.box { ui = ui, id = "root", direction = cui.STACK, width = cui.FILL, height = cui.FILL, body = function ()
      const it = view:show(ui, "scene", function (target: gpu.Target)
        const dev? = host:device()
        if dev == nil then return end
        local s? = scene
        if s == nil or s.dev ~= dev then
          if s ~= nil then close_scene(s) end
          s = open_scene(dev)
          scene = s
        end
        render_scene(s, target, yaw, pitch, dist)
        dirty = false
      end, dirty, nil, nil, true)
      if it.drag_dx ~= 0.0 or it.drag_dy ~= 0.0 then
        yaw = yaw + it.drag_dx * 0.01
        pitch = math.max(-1.3, math.min(1.3, pitch + it.drag_dy * 0.01))
        dirty = true
        ui:request_redraw()
      end
      if it.wheel_y ~= 0.0 then
        dist = math.max(1.8, math.min(8.0, dist - it.wheel_y * 0.25))
        dirty = true
        ui:request_redraw()
      end
      layout.column { ui = ui, id = "overlay", width = cui.FIT, height = cui.FIT, body = function ()
        if controls.button(ui, "Reset view") then
          yaw, pitch, dist = 0.4, -0.25, 3.2
          dirty = true
          ui:request_redraw()
        end
      end }
    end }
  end)
  return 0
end
```

Rebuild and run:

```sh
titanc -o build --exe build/hello-viewport main
./build/hello-viewport
```

Drag across the quad to tilt it under the directional light, scroll the wheel to zoom in and out, and click **Reset view** to snap back. When you stop moving the pointer, `dirty` returns to `false` and the application uses zero GPU work until the next input or resize.

## Where to go next

- Compile this same `main.titan` for WebAssembly and host it in a browser: [How to build and host a browser app with WebGL2 grants](../how-to/browser-and-grants.md).
- Render 2D isometric scenes with dynamic lightmaps and manual atlas downsampling: [How to render an isometric scene with dynamic lighting and wall cutaway](../how-to/isometric-lighting.md).
- Look up every type, method, and error code: [`gpu` reference](../reference/gpu.md) and [`gpu.cui` reference](../reference/gpu-cui.md).
