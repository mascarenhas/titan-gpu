// titan-gpu browser backend: the WebGL2 grants (module `gpu.webgl`).
//
// `make gen` runs titan-dts-gen over this file and keeps only the generated
// JavaScript, web/gpu-webgl.bindings.mjs: a version-1 reflection manifest that
// authorizes exactly the members below. The browser backend
// (src/gpu/backend.browser.titan, passgl.browser.titan) reaches WebGL2 through
// `titan.browser` reflection by member name; `make gen-check` fails when it
// invokes a member this file does not grant, or when this file grants one it
// never invokes. No canvas or DOM root, no getExtension, no readPixels
// (readback is web/gpu-capture.d.ts, a separate opt-in).
//
// Compose it next to whoever owns the context: CUI's cui-webgl.bindings.mjs for
// a cui App, or the host page's own grants for a gpu.host_context().
// Grants constrain methods, not enum arguments, and every guest of one context
// can call the union of what the page granted for it: guests trust each other.

declare interface WebGLTexture {}
declare interface WebGLBuffer {}
declare interface WebGLProgram {}
declare interface WebGLShader {}
declare interface WebGLVertexArrayObject {}
declare interface WebGLUniformLocation {}
declare interface WebGLFramebuffer {}
declare interface WebGLRenderbuffer {}
declare interface WebGLSampler {}

/**
 * What getActiveAttrib and getActiveUniform describe (B6): exactly these three
 * read-only properties, nothing else of the object.
 */
declare interface WebGLActiveInfo {
  readonly name: string;
  readonly size: number;
  /** @titan-rename gl_type */
  readonly type: number;
}

/** The calls of the WebGL2 backend of `gpu` (Device factories, uploads, passes). */
declare interface WebGL2RenderingContext {
  // Context, limits, errors. getParameter also answers VERSION and RENDERER (strings).
  isContextLost(): boolean;
  getError(): number;
  getParameter(pname: number): number;

  // Fixed-function state (pass entry and exit, set_pipeline).
  enable(cap: number): void;
  disable(cap: number): void;
  viewport(x: number, y: number, width: number, height: number): void;
  scissor(x: number, y: number, width: number, height: number): void;
  depthRange(zNear: number, zFar: number): void;
  colorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void;
  depthMask(flag: boolean): void;
  stencilMask(mask: number): void;
  clearColor(red: number, green: number, blue: number, alpha: number): void;
  clearDepth(depth: number): void;
  clearStencil(s: number): void;
  clear(mask: number): void;
  blendEquationSeparate(modeRGB: number, modeAlpha: number): void;
  blendFuncSeparate(srcRGB: number, dstRGB: number, srcAlpha: number, dstAlpha: number): void;
  depthFunc(func: number): void;
  cullFace(mode: number): void;
  frontFace(mode: number): void;
  stencilFunc(func: number, ref: number, mask: number): void;
  stencilOp(fail: number, zfail: number, zpass: number): void;
  pixelStorei(pname: number, param: number): void;

  // Buffers. bufferSubData is also the method the bounded upload sinks call.
  createBuffer(): WebGLBuffer | null;
  deleteBuffer(buffer: WebGLBuffer | null): void;
  bindBuffer(target: number, buffer: WebGLBuffer | null): void;
  bindBufferBase(target: number, index: number, buffer: WebGLBuffer | null): void;
  bindBufferRange(target: number, index: number, buffer: WebGLBuffer | null, offset: number, size: number): void;
  bufferData(target: number, size: number, usage: number): void;
  bufferSubData(target: number, dstByteOffset: number, srcData: Uint8Array): void;

  // Textures and samplers. texImage2D and texSubImage2D are called by the sinks.
  createTexture(): WebGLTexture | null;
  deleteTexture(texture: WebGLTexture | null): void;
  activeTexture(texture: number): void;
  bindTexture(target: number, texture: WebGLTexture | null): void;
  texParameteri(target: number, pname: number, param: number): void;
  texImage2D(target: number, level: number, internalformat: number, width: number, height: number,
             border: number, format: number, type: number, pixels: Uint8Array | null): void;
  texSubImage2D(target: number, level: number, xoffset: number, yoffset: number, width: number,
                height: number, format: number, type: number, pixels: Uint8Array | null): void;
  createSampler(): WebGLSampler | null;
  deleteSampler(sampler: WebGLSampler | null): void;
  bindSampler(unit: number, sampler: WebGLSampler | null): void;
  samplerParameteri(sampler: WebGLSampler, pname: number, param: number): void;

  // Vertex arrays and draws.
  createVertexArray(): WebGLVertexArrayObject | null;
  deleteVertexArray(vertexArray: WebGLVertexArrayObject | null): void;
  bindVertexArray(array: WebGLVertexArrayObject | null): void;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number,
                      offset: number): void;
  vertexAttribDivisor(index: number, divisor: number): void;
  drawArrays(mode: number, first: number, count: number): void;
  drawArraysInstanced(mode: number, first: number, count: number, instanceCount: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
  drawElementsInstanced(mode: number, count: number, type: number, offset: number, instanceCount: number): void;

  // Shaders and programs, with the reflection that checks a program against its declaration.
  createShader(type: number): WebGLShader | null;
  deleteShader(shader: WebGLShader | null): void;
  shaderSource(shader: WebGLShader, source: string): void;
  compileShader(shader: WebGLShader): void;
  getShaderParameter(shader: WebGLShader, pname: number): boolean;
  getShaderInfoLog(shader: WebGLShader): string | null;
  createProgram(): WebGLProgram | null;
  deleteProgram(program: WebGLProgram | null): void;
  attachShader(program: WebGLProgram, shader: WebGLShader): void;
  detachShader(program: WebGLProgram, shader: WebGLShader): void;
  bindAttribLocation(program: WebGLProgram, index: number, name: string): void;
  linkProgram(program: WebGLProgram): void;
  getProgramParameter(program: WebGLProgram, pname: number): number;
  getProgramInfoLog(program: WebGLProgram): string | null;
  useProgram(program: WebGLProgram | null): void;
  getActiveAttrib(program: WebGLProgram, index: number): WebGLActiveInfo | null;
  getActiveUniform(program: WebGLProgram, index: number): WebGLActiveInfo | null;
  getActiveUniformBlockName(program: WebGLProgram, uniformBlockIndex: number): string | null;
  getActiveUniformBlockParameter(program: WebGLProgram, uniformBlockIndex: number, pname: number): number;
  getUniformLocation(program: WebGLProgram, name: string): WebGLUniformLocation | null;
  uniform1i(location: WebGLUniformLocation | null, x: number): void;
  uniformBlockBinding(program: WebGLProgram, uniformBlockIndex: number, uniformBlockBinding: number): void;

  // Render targets.
  createFramebuffer(): WebGLFramebuffer | null;
  deleteFramebuffer(framebuffer: WebGLFramebuffer | null): void;
  bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | null): void;
  framebufferTexture2D(target: number, attachment: number, textarget: number, texture: WebGLTexture | null,
                       level: number): void;
  framebufferRenderbuffer(target: number, attachment: number, renderbuffertarget: number,
                          renderbuffer: WebGLRenderbuffer | null): void;
  checkFramebufferStatus(target: number): number;
  createRenderbuffer(): WebGLRenderbuffer | null;
  deleteRenderbuffer(renderbuffer: WebGLRenderbuffer | null): void;
  bindRenderbuffer(target: number, renderbuffer: WebGLRenderbuffer | null): void;
  renderbufferStorage(target: number, internalformat: number, width: number, height: number): void;
}
