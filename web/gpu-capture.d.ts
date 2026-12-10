// titan-gpu browser backend: framebuffer readback (module `gpu.capture`).
//
// `Device:read_pixels` reads a render target back through the readPixels sink.
// Readback is a separate host opt-in, never part of the default GPU grants
// (web/gpu-webgl.d.ts): without web/gpu-capture.bindings.mjs the call is
// refused, read_pixels raises, and the device and the context stay usable.

declare interface WebGL2RenderingContext {
  readPixels(x: number, y: number, width: number, height: number, format: number, type: number,
             dstData: Uint8Array | null): void;
}
