# How to build and host a browser app with WebGL2 grants

This guide shows how to compile a `titan-gpu` application to WebAssembly with `titan-gpu-browser`, compose the generated WebGL2 grant manifests in a web page, recover cleanly from `WEBGL_lose_context`, and reason about the browser trust boundary.

## Prerequisites

- Titan `~> 0.7` and `titan-browser ~> 0.7`, with `wasi-sdk` 34 (`WASI_SDK_PATH`) and Binaryen 133.
- `titan-cui-browser ~> 0.5` (when importing `gpu.cui` or `cui.*`).
- `titan-gpu-browser`:

```sh
luarocks install titan-gpu
luarocks install titan-gpu-browser
```

`titan-gpu-browser` installs `gpu.a` and the generated reflection manifests into `$(titanc --print-root)/lib/titan-browser/0.7/`:

| Installed path (`lib/titan-browser/0.7/`) | Repository checkout path | Grants |
| --- | --- | --- |
| `gpu/webgl.bindings.mjs` | `web/gpu-webgl.bindings.mjs` | Only the WebGL2 calls `gpu` draws with, plus `WebGLActiveInfo` (`name`, `size`, `type`) |
| `gpu/capture.bindings.mjs` | `web/gpu-capture.bindings.mjs` | `readPixels` only, opt-in for `Device:read_pixels` |

Neither manifest grants DOM access, `getExtension`, canvas creation, or arbitrary JS reflection. `titan-gpu-browser` is a source rock compiled against the installed `titan-browser` and `titan-cui-browser`; reinstall it after upgrading either.

## 1. Compile the WebAssembly image

Match `TITAN_BUILD_PROFILE` to the installed browser SDK, then compile your program with `-T browser`:

```sh
titanc -T browser --tree src -o out --exe out/app.mjs main
```

`titanc -T browser` follows the build profile sealed into the installed browser SDK's `target.tpk` (`lib/titan-browser/0.7/build-profile` records it).

Copy the staged browser manifests next to `out/app.mjs` (include `cui/` if your app uses `gpu.cui` / `cui.app`):

```sh
cp -r "$(titanc --print-root)/lib/titan-browser/0.7/gpu" out/
cp -r "$(titanc --print-root)/lib/titan-browser/0.7/cui" out/   # if using gpu.cui
```

Deploy `out/app.mjs`, `out/app.wasm`, `out/app.wasm.trace.gz`, and the copied manifest directories together over HTTP(S).

## 2. Compose the WebGL2 grant manifests

### With `titan-cui` (`gpu.cui` + `cui.app`)

Compose `gpu/webgl.bindings.mjs` alongside CUI's base, mount-profile (`cui-panel` recommended), and `cui-webgl` manifests, and pass **`directBlobBorrow: true`** to `create(...)` so `gpu`'s bounded buffer and texture sinks upload without extra copies. Omit `gpu/capture.bindings.mjs` unless your app calls `Device:read_pixels`.

```html
<div id="app" style="position: relative; width: 100%; height: 100%">
  <canvas style="display: block; width: 100%; height: 100%"></canvas>
  <textarea></textarea>
</div>
<script type="module">
import create from "./app.mjs";
import * as cui from "./cui/cui.bindings.mjs";
import * as panel from "./cui/cui-panel.bindings.mjs";
import * as cuiWebgl from "./cui/cui-webgl.bindings.mjs";
import * as gpuWebgl from "./gpu/webgl.bindings.mjs";

const app = document.getElementById("app");
const roots = { canvas: app.querySelector("canvas"), textarea: app.querySelector("textarea") };
const generated = [
  cui.createGenerated(roots, { allowAmbient: cui.requestedGlobalAnchors }),
  panel.createGenerated(roots, { allowAmbient: panel.requestedGlobalAnchors }),
];
if (globalThis.WebGL2RenderingContext) {
  generated.push(cuiWebgl.createGenerated(roots, { allowAmbient: cuiWebgl.requestedGlobalAnchors }));
  generated.push(gpuWebgl.createGenerated({}, { allowAmbient: gpuWebgl.requestedGlobalAnchors }));
}
const { bindings, reflection } = cui.composeBindings(generated);
const instance = create({ bindings, reflection, directBlobBorrow: true });
try {
  await instance.run([]);
} finally {
  await instance.dispose();
}
</script>
```

If your application needs `Device:read_pixels` (for screenshots or test harnesses), also import `./gpu/capture.bindings.mjs` and append `gpuCapture.createGenerated({}, { allowAmbient: gpuCapture.requestedGlobalAnchors })` to `generated`. Without `gpu/capture.bindings.mjs`, `Device:read_pixels` raises `gpu.gl_error` and the `Device` remains live and usable.

### Standalone WebGL2 host (without `cui`)

When hosting `gpu.open_webgl2(gl, owner)` on your own `<canvas>` without `titan-cui`, compose `gpu/webgl.bindings.mjs` (and optional `gpu/capture.bindings.mjs`) with the host binding that lends the `WebGL2RenderingContext` handle, and pass `directBlobBorrow: true`:

```js
import create from "./app.mjs";
import * as gpuWebgl from "./gpu/webgl.bindings.mjs";

const canvas = document.querySelector("canvas");
const gl = canvas.getContext("webgl2");
const generated = [gpuWebgl.createGenerated({}, { allowAmbient: gpuWebgl.requestedGlobalAnchors })];
const composed = gpuWebgl.composeBindings(generated, { gl });
const instance = create({ ...composed, directBlobBorrow: true });
```

## 3. Handle `WEBGL_lose_context` recovery

Browsers can lose and later restore a WebGL2 context (GPU reset, tab backgrounding, or `WEBGL_lose_context`).

- **With `gpu.cui`:** CUI's WebGL2 presenter automatically tracks browser `webglcontextlost` and `webglcontextrestored` events with a monotonic epoch serial. While lost, `ui:gl_epoch()` returns `0`, `host:device()` returns `nil`, and any stale `Device` or resource raises `gpu.lost` on use without making GL calls. When restored, `host:device()` opens and returns a **new** `gpu.Device`.
- **With `gpu.open_webgl2` and `gpu.HostContext`:** Call `owner:retire()` immediately upon `webglcontextlost`. On `webglcontextrestored`, create a fresh `gpu.host_context(...)` and call `gpu.open_webgl2(gl, new_owner)`.

In both setups, keep your shaders, pipelines, textures, and buffers paired with the `gpu.Device` that created them, and rebuild them when the live `Device` changes:

```titan module target=browser name=webgl_recovery
local browser = import "browser"
local gpu = import "gpu"

record Resources
  const dev: gpu.Device
  const vbuf: gpu.Buffer
end

function open_resources(dev: gpu.Device): Resources
  return Resources { dev = dev, vbuf = dev:create_buffer(gpu.BUFFER_VERTEX, 64, false) }
end

function close_resources(res: Resources)
  res.vbuf:close()
end

function open_standalone(gl: browser.BrowserHandle): (gpu.HostContext, gpu.Device, Resources)
  const owner = gpu.host_context(false)
  const dev = gpu.open_webgl2(gl, owner)
  const res = open_resources(dev)
  return owner, dev, res
end

function on_context_lost(owner: gpu.HostContext, dev: gpu.Device, res: Resources)
  owner:retire()
  -- Dead epoch: close() releases BrowserHandles with zero WebGL calls.
  close_resources(res)
  dev:close()
end
```

## 4. Trust boundary

Reflection manifests restrict *which* WebGL2 methods and `WebGLActiveInfo` properties a Wasm instance may invoke; they do not restrict GL enum arguments or isolate multiple renderers sharing one `WebGL2RenderingContext`. Every guest bound to the same context shares the union of the page's composed grants for that context. Keep `gpu/capture.bindings.mjs` omitted in untrusted embeds that must not read back framebuffer pixels.

## Related documentation

- [`gpu.open_webgl2` reference](../reference/gpu.md#open_webgl2)
- [`gpu.cui` reference](../reference/gpu-cui.md)
- [About context ownership, GL state, and v1 boundaries](../explanation/ownership-and-state.md)
