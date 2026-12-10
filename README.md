# titan-gpu

Portable SDL3-GPU-style 2D/3D GPU rendering library for Titan (OpenGL 3.3 Core / OpenGL ES 3 native + WebGL2 browser), with zero-copy `titan-cui` viewport integration.

The `gpu` module offers devices, buffers, textures, samplers, shaders, immutable pipelines,
render targets and scoped render passes. Natively every OpenGL entry point is resolved at run
time through the loader of whoever owns the context (CUI's App, SDL_GL, GLFW, EGL): the provider
links no GL, EGL or window-system library.

In the browser, `gpu.open_webgl2(gl, owner)` opens a device on a borrowed
`WebGL2RenderingContext` handle. The backend calls WebGL2 through `titan.browser` reflection and
its bounded zero-copy upload/readback sinks, with no custom Wasm import and no authored
JavaScript. The page composes the generated manifests next to its other bindings:

| Manifest | Grants |
| --- | --- |
| `gpu-webgl.bindings.mjs` | the WebGL2 calls `gpu` draws with, and `WebGLActiveInfo` `name`, `size`, `type` only |
| `gpu-capture.bindings.mjs` | `readPixels`, for `Device:read_pixels` (opt-in: without it, `read_pixels` raises and the device keeps working) |

```js
import * as gpuWebgl from "./gpu-webgl.bindings.mjs";
import * as gpuCapture from "./gpu-capture.bindings.mjs";
const generated = [gpuWebgl, gpuCapture].map(m => m.createGenerated({}, { allowAmbient: m.requestedGlobalAnchors }));
const instance = create({ ...gpuWebgl.composeBindings(generated, myBindings), directBlobBorrow: true });
```

## Building and testing

Needs Titan 0.6.5 (`titanc` on `PATH`); the browser targets also need the Titan browser SDK,
wasi-sdk 34 (`WASI_SDK_PATH`), `titan-dts-gen`, Node 26+ (`TITAN_NODE`) and a headless Chromium
(`TITAN_CHROME`).

```sh
make                         # build/<platform>-<profile>/gpu.so and gpu.a
make lint                    # strict lint of the provider and the test suites
make test                    # conformance suites on OpenGL 3.3 core and OpenGL ES 3
LIBGL_ALWAYS_SOFTWARE=1 make test   # the same on Mesa llvmpipe
make audit-linux             # NEEDED is libc, libm and libgcc_s only
make browser                 # build/browser-<profile>/gpu.a
make lint-browser            # strict lint for the browser target
make browser-test            # the suites in headless Chromium (WebGL2 on SwiftShader)
make gen                     # regenerate web/*.bindings.mjs from web/*.d.ts
make gen-check               # fail when they are stale or disagree with the backend's calls
```

The suites run on a test-only GL host (`tests/gl_host`, never shipped) with one API on both
targets: a counting loader, failure injection and baseline-state checks. Natively it is a
surfaceless EGL context (Linux with Mesa); in the browser it is a WebGL2 canvas whose methods
`tests/browser/gl_host.mjs` wraps before the manifests pin them. `make browser-test` runs every
suite with both manifests, plus the browser-only tests (`*_test.browser.titan`): handle balance,
a restore failure poisoning the device, a real `WEBGL_lose_context` loss and restore, and the
manifest gates. These run with no `gpu` grant, with only CUI's `cui-webgl.bindings.mjs`
(`CUI_WEBGL=FILE`, default `../titan-cui/gen/browser/`), and without the capture grant.

## Layout

| Path | Contents |
| --- | --- |
| `src/gpu/gpu.titan` | public types, constants, `ContextOwner`, `HostContext` |
| `src/gpu/*.titan` | contributors: devices, buffers, textures, pipelines, targets, passes, GL enums |
| `src/gpu/*.native.titan`, `gl.h`, `gl.c` | the OpenGL backend and its private loader (contract at the top of `backend.native.titan`) |
| `src/gpu/*.browser.titan` | the WebGL2 backend (same contract) |
| `web/*.d.ts`, `web/*.bindings.mjs` | the WebGL2 grants and the manifests `titan-dts-gen` generates from them |
| `tests/` | conformance suites (`*_test.titan`), browser-only suites, the GL hosts and the Chromium runner |
| `scripts/build_gpu.lua` | all build logic (`Makefile` wraps it) |
