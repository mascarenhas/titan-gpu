# titan-gpu

Portable SDL3-GPU-style 2D/3D GPU rendering library for Titan (OpenGL 3.3 Core / OpenGL ES 3 native + WebGL2 browser), with zero-copy `titan-cui` viewport integration.

The `gpu` module offers devices, buffers, textures, samplers, shaders, immutable pipelines,
render targets and scoped render passes. Natively every OpenGL entry point is resolved at run
time through the loader of whoever owns the context (CUI's App, SDL_GL, GLFW, EGL): the provider
links no GL, EGL or window-system library.

## Building and testing

Needs Titan 0.6.5 (`titanc` on `PATH`).

```sh
make                         # build/<platform>-<profile>/gpu.so and gpu.a
make lint                    # strict lint of the provider and the test suites
make test                    # conformance suites on OpenGL 3.3 core and OpenGL ES 3
LIBGL_ALWAYS_SOFTWARE=1 make test   # the same on Mesa llvmpipe
make audit-linux             # NEEDED is libc, libm and libgcc_s only
```

The native suites run on a test-only surfaceless EGL host (`tests/egl_host`, Linux with Mesa):
a counting loader, failure injection and baseline-state checks. It is never shipped.

## Layout

| Path | Contents |
| --- | --- |
| `src/gpu/gpu.titan` | public types, constants, `ContextOwner`, `HostContext` |
| `src/gpu/*.titan` | contributors: devices, buffers, textures, pipelines, targets, passes |
| `src/gpu/*.native.titan`, `gl.h`, `gl.c` | the OpenGL backend and its private loader (contract at the top of `backend.native.titan`) |
| `tests/` | conformance suites (`*_test.titan`) and the EGL host |
| `scripts/build_gpu.lua` | all build logic (`Makefile` wraps it) |
