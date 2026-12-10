// Host page for tests-cui/browser/run.mjs (test-only).
// Wraps WebGL2RenderingContext.prototype before importing/composing any reflection manifest so
// every WebGL object created or deleted by titan-cui and titan-gpu is counted accurately.

const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1) || "{}"));
const decoder = new TextDecoder();
const text = bytes => (bytes ? decoder.decode(bytes) : "");

const glTrack = {
  live: {},
  created: {},
  deleted: {},
  invalidDeletes: 0,
  deleteErrors: [],
  context: null,
};

{
  const proto = WebGL2RenderingContext.prototype;
  const kinds = [
    ["texture", "createTexture", "deleteTexture"],
    ["buffer", "createBuffer", "deleteBuffer"],
    ["program", "createProgram", "deleteProgram"],
    ["shader", "createShader", "deleteShader"],
    ["vao", "createVertexArray", "deleteVertexArray"],
    ["framebuffer", "createFramebuffer", "deleteFramebuffer"],
    ["renderbuffer", "createRenderbuffer", "deleteRenderbuffer"],
    ["sampler", "createSampler", "deleteSampler"],
  ];
  const sets = [];
  for (const [kind, createName, deleteName] of kinds) {
    const live = new Set();
    sets.push(live);
    glTrack.created[kind] = 0;
    glTrack.deleted[kind] = 0;
    Object.defineProperty(glTrack.live, kind, { enumerable: true, get: () => live.size });
    const realCreate = proto[createName];
    const realDelete = proto[deleteName];
    proto[createName] = function (...args) {
      const obj = realCreate.apply(this, args);
      if (obj) {
        live.add(obj);
        glTrack.created[kind]++;
      }
      return obj;
    };
    proto[deleteName] = function (obj) {
      if (obj) {
        if (!live.delete(obj)) glTrack.invalidDeletes++;
        else glTrack.deleted[kind]++;
      }
      return realDelete.call(this, obj);
    };
  }
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = realGetContext.call(this, type, ...rest);
    if (type === "webgl2" && ctx) {
      glTrack.context = ctx;
      this.addEventListener("webglcontextlost", () => {
        glTrack.liveAtLoss = Object.fromEntries(kinds.map(([k], idx) => [k, sets[idx].size]));
        for (const s of sets) s.clear();
      });
    }
    return ctx;
  };
}

const state = {
  out: [],
  err: [],
  status: "loading",
  code: null,
  kind: null,
  failure: null,
  rejections: [],
  gl: glTrack,
};
window.__gate = state;
window.addEventListener("unhandledrejection", ev => {
  state.rejections.push(String(ev.reason?.stack ?? ev.reason));
});

const sink = list => chunk => {
  list.push(typeof chunk === "string" ? chunk : decoder.decode(chunk));
};

async function main() {
  const stage = document.getElementById("stage");
  const modules = await Promise.all((cfg.modules ?? []).map(u => import(u)));
  const generated = modules.map(m => m.createGenerated({ root: stage }, { allowAmbient: m.requestedGlobalAnchors }));
  const composed = modules[0].composeBindings(generated);
  const { default: create } = await import(cfg.image);
  const instance = create({
    ...composed,
    stdout: sink(state.out),
    stderr: sink(state.err),
    env: cfg.env ?? {},
  });
  try {
    await instance.initialize();
    state.status = "running";
    const result = await instance.run(cfg.args ?? []);
    state.kind = result.kind;
    state.code = result.status;
    if (result.kind === "failed") {
      state.failure = `${text(result.bytes)}\n${text(result.trace)}`;
      state.status = "failed";
    } else {
      state.status = "done";
    }
  } finally {
    await instance.dispose();
  }
}

main().catch(err => {
  state.failure = String(err?.stack ?? err);
  state.status = "failed";
});
