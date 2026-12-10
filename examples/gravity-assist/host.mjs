// Browser host for examples/gravity-assist: composes the generated reflection grants of
// titan-cui (`cui`, `cui-page`, `cui-webgl`) and titan-gpu (`gpu-webgl`). Accepts program
// arguments via `?args=--preset=1,--steps=240,--freeze` or URL hash JSON `{"args": [...]}`.
const hash = location.hash.length > 1 ? JSON.parse(decodeURIComponent(location.hash.slice(1))) : {};
const query = new URLSearchParams(location.search).get("args");
const args = hash.args ?? (query ? query.split(",") : []);
const decoder = new TextDecoder();
const text = bytes => (bytes ? decoder.decode(bytes) : "");

let webglContext = null;
{
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = realGetContext.call(this, type, ...rest);
    if (type === "webgl2" && ctx) webglContext = ctx;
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
  gl: () => webglContext,
};
window.__gravity = state;
window.addEventListener("unhandledrejection", ev => {
  state.rejections.push(String(ev.reason?.stack ?? ev.reason));
});

const sink = (list, log) => chunk => {
  const s = typeof chunk === "string" ? chunk : decoder.decode(chunk);
  list.push(s);
  log(s.replace(/\n$/, ""));
};

const stage = document.getElementById("stage");
const modPaths = hash.modules ?? [
  "./cui/cui.bindings.mjs",
  "./cui/cui-page.bindings.mjs",
  "./cui/cui-webgl.bindings.mjs",
  "./gpu/gpu-webgl.bindings.mjs",
];
const modules = await Promise.all(modPaths.map(p => import(p)));
const generated = modules.map(m => m.createGenerated({ root: stage }, { allowAmbient: m.requestedGlobalAnchors }));
const composed = modules[0].composeBindings(generated);
const { default: create } = await import(hash.image ?? "./gravity-assist.mjs");
const instance = create({
  ...composed,
  stdout: sink(state.out, console.log),
  stderr: sink(state.err, console.warn),
  env: hash.env ?? {},
});
try {
  await instance.initialize();
  state.status = "running";
  const result = await instance.run(args);
  state.kind = result.kind;
  state.code = result.status;
  if (result.kind === "failed") {
    state.failure = `${text(result.bytes)}\n${text(result.trace)}`;
    state.status = "failed";
    console.error(state.failure);
  } else {
    state.status = "done";
  }
} catch (error) {
  state.status = "failed";
  state.failure = String(error?.stack ?? error);
  console.error(state.failure);
} finally {
  await instance.dispose();
}
