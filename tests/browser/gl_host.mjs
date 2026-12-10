// titan-gpu browser tests: the test-only WebGL2 host (never shipped).
//
// The browser counterpart of tests/gl_host/egl_host.c, behind the same Titan API
// (tests/gl_host/gl_host.browser.titan). page.mjs calls install() before it
// composes any manifest, so the WebGL2RenderingContext.prototype methods wrapped
// here are the ones the reflection manifests pin and the upload/readback sinks
// call. Every wrapper counts its call under the native GL entry point's name
// (createTexture -> glGenTextures, depthRange -> glDepthRangef, ...), so the
// conformance suites count, inject and check exactly as they do natively:
//
//   inject_zero(name)        the next create of that kind returns null (uncounted)
//   inject_status(status)    the next checkFramebufferStatus reports it
//   inject_after(name, n, a) after the nth call: a = 1 marks the host lost,
//                            a = 2 makes the next getError report `code`
//   inject_fail(name, code)  the next call does nothing; getError reports `code`
//   throw_on(name, n)        the nth call from now throws a JavaScript Error
//                            (a WebGL2 context that fails under the device)
//
// One canvas and one WebGL2 context serve the whole run (Chromium evicts the
// oldest of too many contexts, with a console warning). open() stands for a
// fresh context: it deletes every WebGL object created since the last open()
// and puts the state back to WebGL2's defaults, so stale objects of an older
// "context" are gone exactly as when a native context is destroyed.

const GL_NAMES = {
  createTexture: "glGenTextures", createBuffer: "glGenBuffers", createVertexArray: "glGenVertexArrays",
  createFramebuffer: "glGenFramebuffers", createRenderbuffer: "glGenRenderbuffers", createSampler: "glGenSamplers",
  deleteTexture: "glDeleteTextures", deleteBuffer: "glDeleteBuffers", deleteVertexArray: "glDeleteVertexArrays",
  deleteFramebuffer: "glDeleteFramebuffers", deleteRenderbuffer: "glDeleteRenderbuffers",
  deleteSampler: "glDeleteSamplers",
  depthRange: "glDepthRangef", clearDepth: "glClearDepthf",
  getParameter: "glGetIntegerv", getShaderParameter: "glGetShaderiv", getProgramParameter: "glGetProgramiv",
  getActiveUniformBlockParameter: "glGetActiveUniformBlockiv",
};
const glName = m => GL_NAMES[m] ?? `gl${m[0].toUpperCase()}${m.slice(1)}`;
const CREATES = ["createTexture", "createBuffer", "createVertexArray", "createFramebuffer", "createRenderbuffer",
                 "createSampler", "createProgram", "createShader"];
const DELETES = { deleteTexture: 1, deleteBuffer: 1, deleteVertexArray: 1, deleteFramebuffer: 1,
                  deleteRenderbuffer: 1, deleteSampler: 1, deleteProgram: 1, deleteShader: 1 };

export function install(width = 64, height = 64) {
  const proto = WebGL2RenderingContext.prototype;
  const real = {};
  const counts = new Map();
  let total = 0;
  const live = new Map(); // object -> delete method name
  const inj = { zero: null, status: 0, after: null, fail: null, throwOn: null, synthetic: 0 };
  let lost = false;

  const note = name => {
    total++;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    const t = inj.after;
    if (t && t.name === name && --t.left === 0) {
      inj.after = null;
      if (t.action === 1) lost = true;
      else inj.synthetic = t.code;
    }
  };

  for (const method of Object.getOwnPropertyNames(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, method);
    if (method === "constructor" || typeof d.value !== "function") continue;
    const fn = d.value;
    real[method] = fn;
    const name = glName(method);
    const isCreate = CREATES.includes(method);
    const deleter = isCreate ? method.replace("create", "delete") : null;
    proto[method] = function (...args) {
      if (isCreate && inj.zero === name) { inj.zero = null; return null; }
      const armed = inj.throwOn;
      if (armed && armed.name === name && --armed.left === 0) {
        inj.throwOn = null;
        note(name);
        throw new Error(`gl_host: injected failure of ${method}`);
      }
      if (inj.fail && inj.fail.name === name) {
        const code = inj.fail.code;
        inj.fail = null;
        note(name);
        inj.synthetic = code;
        return undefined;
      }
      note(name);
      if (method === "getError" && inj.synthetic) { const e = inj.synthetic; inj.synthetic = 0; return e; }
      const result = fn.apply(this, args);
      if (isCreate && result) live.set(result, deleter);
      else if (DELETES[method] && args[0]) live.delete(args[0]);
      if (method === "checkFramebufferStatus" && inj.status) { const s = inj.status; inj.status = 0; return s; }
      return result;
    };
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  // A page must cancel webglcontextlost for the context to come back; restoreContext() works
  // only after that event, which WebGL2 dispatches asynchronously after a loss.
  let restoreWanted = false, lostEventSeen = false;
  canvas.addEventListener("webglcontextlost", e => {
    e.preventDefault();
    lostEventSeen = true;
    if (restoreWanted) { restoreWanted = false; setTimeout(() => loseExt.restoreContext(), 0); }
  });
  document.body.appendChild(canvas);
  const gl = canvas.getContext("webgl2", { alpha: true, depth: false, stencil: false, antialias: false,
                                           premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error("gl_host: this browser gives no WebGL2 context");
  const call = (method, ...args) => real[method].apply(gl, args);
  // Extensions are enabled per context generation: asked for again after a restore.
  let loseExt = call("getExtension", "WEBGL_lose_context");
  let debugExt = call("getExtension", "WEBGL_debug_renderer_info");

  // The host's own objects (never counted, never deleted by open()).
  let host = null;
  const hostObjects = () => {
    if (host) return host;
    const h = {};
    h.buffer = call("createBuffer");
    call("bindBuffer", gl.COPY_WRITE_BUFFER, h.buffer);
    call("bufferData", gl.COPY_WRITE_BUFFER, 1 << 16, gl.STATIC_DRAW);
    call("bindBuffer", gl.COPY_WRITE_BUFFER, null);
    h.index = call("createBuffer"); // typed as an index buffer by its first binding
    call("bindVertexArray", null);
    call("bindBuffer", gl.ELEMENT_ARRAY_BUFFER, h.index);
    call("bufferData", gl.ELEMENT_ARRAY_BUFFER, 64, gl.STATIC_DRAW);
    call("bindBuffer", gl.ELEMENT_ARRAY_BUFFER, null);
    h.vao = call("createVertexArray");
    h.texture = call("createTexture");
    call("bindTexture", gl.TEXTURE_2D, h.texture);
    call("texImage2D", gl.TEXTURE_2D, 0, gl.RGBA8, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    h.color = call("createTexture");
    call("bindTexture", gl.TEXTURE_2D, h.color);
    call("texImage2D", gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    call("bindTexture", gl.TEXTURE_2D, null);
    h.fbo = call("createFramebuffer");
    call("bindFramebuffer", gl.FRAMEBUFFER, h.fbo);
    call("framebufferTexture2D", gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, h.color, 0);
    call("bindFramebuffer", gl.FRAMEBUFFER, null);
    h.sampler = call("createSampler");
    call("samplerParameteri", h.sampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    call("samplerParameteri", h.sampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const vs = call("createShader", gl.VERTEX_SHADER), fs = call("createShader", gl.FRAGMENT_SHADER);
    call("shaderSource", vs, "#version 300 es\nvoid main() { gl_Position = vec4(0.0); }\n");
    call("shaderSource", fs, "#version 300 es\nprecision mediump float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }\n");
    call("compileShader", vs);
    call("compileShader", fs);
    h.program = call("createProgram");
    call("attachShader", h.program, vs);
    call("attachShader", h.program, fs);
    call("linkProgram", h.program);
    call("deleteShader", vs);
    call("deleteShader", fs);
    host = h;
    return h;
  };
  canvas.addEventListener("webglcontextrestored", () => {
    host = null;
    live.clear();
    lostEventSeen = false;
    loseExt = call("getExtension", "WEBGL_lose_context");
    debugExt = call("getExtension", "WEBGL_debug_renderer_info");
  });

  // WebGL2's initial state (what a fresh native context has).
  const defaults = () => {
    call("bindFramebuffer", gl.FRAMEBUFFER, null);
    call("bindRenderbuffer", gl.RENDERBUFFER, null);
    for (const cap of [gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD,
                       gl.SAMPLE_COVERAGE, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.POLYGON_OFFSET_FILL]) call("disable", cap);
    call("blendFuncSeparate", gl.ONE, gl.ZERO, gl.ONE, gl.ZERO);
    call("blendEquationSeparate", gl.FUNC_ADD, gl.FUNC_ADD);
    call("depthFunc", gl.LESS);
    call("cullFace", gl.BACK);
    call("frontFace", gl.CCW);
    call("stencilFunc", gl.ALWAYS, 0, 0xFFFFFFFF);
    call("stencilOp", gl.KEEP, gl.KEEP, gl.KEEP);
    call("colorMask", true, true, true, true);
    call("depthMask", true);
    call("stencilMask", 0xFFFFFFFF);
    call("depthRange", 0, 1);
    call("clearColor", 0, 0, 0, 0);
    call("clearDepth", 1);
    call("clearStencil", 0);
    call("useProgram", null);
    call("bindVertexArray", null);
    for (const t of [gl.ARRAY_BUFFER, gl.ELEMENT_ARRAY_BUFFER, gl.UNIFORM_BUFFER, gl.PIXEL_PACK_BUFFER,
                     gl.PIXEL_UNPACK_BUFFER, gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER]) call("bindBuffer", t, null);
    for (let slot = 0; slot < 8; slot++) call("bindBufferBase", gl.UNIFORM_BUFFER, slot, null);
    for (let unit = 7; unit >= 0; unit--) {
      call("activeTexture", gl.TEXTURE0 + unit);
      call("bindTexture", gl.TEXTURE_2D, null);
      call("bindSampler", unit, null);
    }
    call("pixelStorei", gl.UNPACK_ALIGNMENT, 4);
    call("pixelStorei", gl.UNPACK_ROW_LENGTH, 0);
    call("pixelStorei", gl.UNPACK_SKIP_ROWS, 0);
    call("pixelStorei", gl.UNPACK_SKIP_PIXELS, 0);
    call("pixelStorei", gl.PACK_ALIGNMENT, 4);
    call("pixelStorei", gl.PACK_ROW_LENGTH, 0);
    call("pixelStorei", gl.PACK_SKIP_ROWS, 0);
    call("pixelStorei", gl.PACK_SKIP_PIXELS, 0);
    call("pixelStorei", gl.UNPACK_FLIP_Y_WEBGL, false);
    call("pixelStorei", gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    call("viewport", 0, 0, width, height);
    while (call("getError") !== 0) { /* drain */ }
  };

  const dirty = () => {
    const h = hostObjects();
    call("bindFramebuffer", gl.FRAMEBUFFER, h.fbo);
    call("viewport", 0, 0, 1, 1);
    call("enable", gl.SCISSOR_TEST); call("scissor", 0, 0, 1, 1);
    call("enable", gl.BLEND); call("blendFuncSeparate", gl.ZERO, gl.ZERO, gl.ZERO, gl.ZERO);
    call("blendEquationSeparate", gl.MIN, gl.MIN);
    call("enable", gl.DEPTH_TEST); call("depthFunc", gl.NEVER);
    call("enable", gl.CULL_FACE); call("cullFace", gl.FRONT_AND_BACK); call("frontFace", gl.CW);
    call("enable", gl.STENCIL_TEST); call("stencilFunc", gl.NEVER, 1, 0xFF);
    call("enable", gl.RASTERIZER_DISCARD);
    call("enable", gl.SAMPLE_COVERAGE);
    call("enable", gl.SAMPLE_ALPHA_TO_COVERAGE);
    call("enable", gl.POLYGON_OFFSET_FILL);
    call("colorMask", false, false, false, false);
    call("depthMask", false);
    call("stencilMask", 0);
    call("depthRange", 0.5, 0.5);
    call("clearDepth", 0.25);
    call("useProgram", h.program);
    call("bindVertexArray", null);                       // the default vertex array's index buffer
    call("bindBuffer", gl.ELEMENT_ARRAY_BUFFER, h.index);
    call("bindVertexArray", h.vao);
    call("bindBuffer", gl.ARRAY_BUFFER, h.buffer);
    call("bindBuffer", gl.UNIFORM_BUFFER, h.buffer);
    call("bindBuffer", gl.PIXEL_PACK_BUFFER, h.buffer);
    call("bindBuffer", gl.PIXEL_UNPACK_BUFFER, h.buffer);
    call("bindBuffer", gl.COPY_WRITE_BUFFER, h.buffer);
    for (let slot = 0; slot < 8; slot++) call("bindBufferBase", gl.UNIFORM_BUFFER, slot, h.buffer);
    for (let unit = 0; unit < 8; unit++) {
      call("activeTexture", gl.TEXTURE0 + unit);
      call("bindTexture", gl.TEXTURE_2D, h.texture);
      call("bindSampler", unit, h.sampler);
    }
    call("activeTexture", gl.TEXTURE0 + 5);
    call("pixelStorei", gl.UNPACK_ALIGNMENT, 8); call("pixelStorei", gl.UNPACK_ROW_LENGTH, 7);
    call("pixelStorei", gl.UNPACK_SKIP_ROWS, 3); call("pixelStorei", gl.UNPACK_SKIP_PIXELS, 5);
    call("pixelStorei", gl.PACK_ALIGNMENT, 8); call("pixelStorei", gl.PACK_ROW_LENGTH, 7);
    call("pixelStorei", gl.PACK_SKIP_ROWS, 3); call("pixelStorei", gl.PACK_SKIP_PIXELS, 5);
    call("pixelStorei", gl.UNPACK_FLIP_Y_WEBGL, true);
    call("pixelStorei", gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  };

  const checkBaseline = (units, slots, framebuffer) => {
    const out = [];
    const dev = (what, got, want) => { if (got !== want) out.push(`${what}=${got} (want ${want}); `); };
    const fb = framebuffer === 1 ? hostObjects().fbo : null;
    const name = o => (o === null ? 0 : o === fb ? framebuffer : o === undefined ? "undefined" : "object");
    dev("DRAW_FRAMEBUFFER", name(call("getParameter", gl.DRAW_FRAMEBUFFER_BINDING)), framebuffer);
    dev("READ_FRAMEBUFFER", name(call("getParameter", gl.READ_FRAMEBUFFER_BINDING)), framebuffer);
    for (const [cap, what] of [[gl.SCISSOR_TEST, "SCISSOR_TEST"], [gl.BLEND, "BLEND"], [gl.DEPTH_TEST, "DEPTH_TEST"],
                               [gl.CULL_FACE, "CULL_FACE"], [gl.STENCIL_TEST, "STENCIL_TEST"],
                               [gl.RASTERIZER_DISCARD, "RASTERIZER_DISCARD"], [gl.SAMPLE_COVERAGE, "SAMPLE_COVERAGE"],
                               [gl.SAMPLE_ALPHA_TO_COVERAGE, "SAMPLE_ALPHA_TO_COVERAGE"],
                               [gl.POLYGON_OFFSET_FILL, "POLYGON_OFFSET_FILL"]]) dev(what, call("isEnabled", cap), false);
    const mask = call("getParameter", gl.COLOR_WRITEMASK);
    ["r", "g", "b", "a"].forEach((c, i) => dev(`COLOR_WRITEMASK.${c}`, mask[i], true));
    dev("DEPTH_WRITEMASK", call("getParameter", gl.DEPTH_WRITEMASK), true);
    dev("STENCIL_WRITEMASK", call("getParameter", gl.STENCIL_WRITEMASK) & 0xFF, 0xFF);
    const none = (what, pname) => dev(what, call("getParameter", pname) === null ? 0 : "object", 0);
    none("CURRENT_PROGRAM", gl.CURRENT_PROGRAM);
    none("VERTEX_ARRAY_BINDING", gl.VERTEX_ARRAY_BINDING);
    none("ARRAY_BUFFER_BINDING", gl.ARRAY_BUFFER_BINDING);
    none("ELEMENT_ARRAY_BUFFER_BINDING", gl.ELEMENT_ARRAY_BUFFER_BINDING);
    none("UNIFORM_BUFFER_BINDING", gl.UNIFORM_BUFFER_BINDING);
    none("PIXEL_PACK_BUFFER_BINDING", gl.PIXEL_PACK_BUFFER_BINDING);
    none("PIXEL_UNPACK_BUFFER_BINDING", gl.PIXEL_UNPACK_BUFFER_BINDING);
    for (const [pname, what, want] of [[gl.UNPACK_ALIGNMENT, "UNPACK_ALIGNMENT", 1], [gl.UNPACK_ROW_LENGTH, "UNPACK_ROW_LENGTH", 0],
                                       [gl.UNPACK_SKIP_ROWS, "UNPACK_SKIP_ROWS", 0], [gl.UNPACK_SKIP_PIXELS, "UNPACK_SKIP_PIXELS", 0],
                                       [gl.PACK_ALIGNMENT, "PACK_ALIGNMENT", 1], [gl.PACK_ROW_LENGTH, "PACK_ROW_LENGTH", 0],
                                       [gl.PACK_SKIP_ROWS, "PACK_SKIP_ROWS", 0], [gl.PACK_SKIP_PIXELS, "PACK_SKIP_PIXELS", 0],
                                       [gl.UNPACK_FLIP_Y_WEBGL, "UNPACK_FLIP_Y_WEBGL", false],
                                       [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, "UNPACK_PREMULTIPLY_ALPHA_WEBGL", false],
                                       [gl.DEPTH_CLEAR_VALUE, "DEPTH_CLEAR_VALUE", 1]]) dev(what, call("getParameter", pname), want);
    const range = call("getParameter", gl.DEPTH_RANGE);
    dev("DEPTH_RANGE", `${range[0]},${range[1]}`, "0,1");
    dev("ACTIVE_TEXTURE", call("getParameter", gl.ACTIVE_TEXTURE) - gl.TEXTURE0, 0);
    for (let slot = 0; slot < slots; slot++) {
      dev(`UNIFORM_BUFFER_BINDING[${slot}]`, call("getIndexedParameter", gl.UNIFORM_BUFFER_BINDING, slot) === null ? 0 : "object", 0);
    }
    for (let unit = 0; unit < units; unit++) {
      call("activeTexture", gl.TEXTURE0 + unit);
      dev(`TEXTURE_BINDING_2D[${unit}]`, call("getParameter", gl.TEXTURE_BINDING_2D) === null ? 0 : "object", 0);
      dev(`SAMPLER_BINDING[${unit}]`, call("getParameter", gl.SAMPLER_BINDING) === null ? 0 : "object", 0);
    }
    call("activeTexture", gl.TEXTURE0);
    return out.join("");
  };

  const uploadState = () => {
    const out = [];
    const checkNull = (what, pname) => {
      if (call("getParameter", pname) !== null) out.push(`${what}=object (want 0); `);
    };
    checkNull("COPY_WRITE_BUFFER", gl.COPY_WRITE_BUFFER_BINDING);
    checkNull("VERTEX_ARRAY_BINDING", gl.VERTEX_ARRAY_BINDING);
    checkNull("ELEMENT_ARRAY_BUFFER", gl.ELEMENT_ARRAY_BUFFER_BINDING);
    const unit = call("getParameter", gl.ACTIVE_TEXTURE) - gl.TEXTURE0;
    if (unit !== 0) out.push(`ACTIVE_TEXTURE=${unit} (want 0); `);
    call("activeTexture", gl.TEXTURE0);
    checkNull("TEXTURE_BINDING_2D[0]", gl.TEXTURE_BINDING_2D);
    if (unit !== 0) call("activeTexture", gl.TEXTURE0 + unit);
    return out.join("");
  };

  const pixel = (x, y) => {
    const px = new Uint8Array(4);
    call("bindBuffer", gl.PIXEL_PACK_BUFFER, null);
    call("pixelStorei", gl.PACK_ALIGNMENT, 1);
    call("pixelStorei", gl.PACK_ROW_LENGTH, 0);
    call("pixelStorei", gl.PACK_SKIP_ROWS, 0);
    call("pixelStorei", gl.PACK_SKIP_PIXELS, 0);
    call("readPixels", x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return ((px[0] << 24) >>> 0) + (px[1] << 16) + (px[2] << 8) + px[3];
  };

  const describe = () => `${call("getParameter", gl.VERSION)} | ${call("getParameter", gl.RENDERER)}`;
  const info = () => ({
    version: call("getParameter", gl.VERSION),
    renderer: call("getParameter", gl.RENDERER),
    unmasked_vendor: debugExt ? call("getParameter", debugExt.UNMASKED_VENDOR_WEBGL) : null,
    unmasked_renderer: debugExt ? call("getParameter", debugExt.UNMASKED_RENDERER_WEBGL) : null,
    shading: call("getParameter", gl.SHADING_LANGUAGE_VERSION),
  });

  const ops = {
    open: () => {
      if (!call("isContextLost")) {
        for (const [object, deleter] of live) call(deleter, object);
        defaults();
      }
      live.clear();
      lost = false;
    },
    close: () => ops.open(),
    describe,
    unmasked: () => { const i = info(); return `${i.unmasked_vendor} | ${i.unmasked_renderer}`; },
    calls: () => total,
    count: n => counts.get(n) ?? 0,
    count_prefix: p => { let n = 0; for (const [k, v] of counts) if (k.startsWith(p)) n += v; return n; },
    inject_zero: n => { inj.zero = n; },
    inject_status: s => { inj.status = s; },
    inject_after: (n, nth, action, code) => { inj.after = { name: n, left: nth, action, code }; },
    inject_fail: (n, code) => { inj.fail = { name: n, code }; },
    throw_on: (n, nth) => { inj.throwOn = { name: n, left: nth }; },
    clear_injections: () => { inj.zero = null; inj.status = 0; inj.after = null; inj.fail = null; inj.throwOn = null; inj.synthetic = 0; },
    lost: () => lost,
    make_error: () => { call("enable", 0xFFFF); },
    take_error: () => call("getError"),
    dirty,
    bind_framebuffer: own => { call("bindFramebuffer", gl.FRAMEBUFFER, own ? hostObjects().fbo : null); return own ? 1 : 0; },
    check_baseline: checkBaseline,
    upload_state: uploadState,
    pixel,
    live: () => live.size,
    lose_context: () => { loseExt.loseContext(); },
    restore_context: () => { if (lostEventSeen) loseExt.restoreContext(); else restoreWanted = true; },
    context_lost: () => call("isContextLost"),
  };
  defaults();

  const state = { info, total: () => total };
  window.__gl_host = state;
  return {
    gl_host: (op, ...args) => {
      const f = ops[op];
      if (!f) throw new Error(`gl_host: unknown operation ${op}`);
      const r = f(...args);
      return r === undefined ? null : r;
    },
    gl_host_context: gl,
  };
}
