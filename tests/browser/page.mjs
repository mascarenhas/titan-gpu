// titan-gpu browser test page (test-only). run.mjs passes a JSON config in the URL hash:
//
//   image     URL of the suite's .mjs (titanc --target browser --test --exe)
//   modules   URLs of the generated bindings modules to compose (gpu-webgl, gpu-capture,
//             CUI's cui-webgl, ...); with none, reflection is on but grants nothing
//   args      runner arguments (filters)
//   env       instance environment
//
// gl_host.mjs is installed first, so the WebGL2 methods it wraps are the ones the manifests
// pin. State for run.mjs lives in window.__run: out/err chunks, status (loading, running,
// done, failed), code, failure, rejections, info (the context's version and renderer).

import { install } from "./gl_host.mjs";

const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1) || "{}"));
const state = { out: [], err: [], status: "loading", code: null, kind: null, failure: null, rejections: [], info: null };
window.__run = state;
window.addEventListener("unhandledrejection", event => {
  state.rejections.push(String(event.reason?.stack ?? event.reason));
});

const decoder = new TextDecoder();
const sink = list => chunk => { list.push(typeof chunk === "string" ? chunk : decoder.decode(chunk)); };
const text = bytes => (bytes ? decoder.decode(bytes) : "");

async function main() {
  const custom = install();
  state.info = window.__gl_host.info();
  const modules = await Promise.all((cfg.modules ?? []).map(url => import(url)));
  let composed;
  if (modules.length) {
    const generated = modules.map(m => m.createGenerated({}, { allowAmbient: m.requestedGlobalAnchors }));
    composed = modules[0].composeBindings(generated, custom);
  } else {
    composed = { bindings: custom, reflection: { version: 1, brands: [] } };
  }
  const { default: create } = await import(cfg.image);
  const instance = create({ ...composed, requireTrace: true, directBlobBorrow: true,
                            stdout: sink(state.out), stderr: sink(state.err), env: cfg.env ?? {} });
  try {
    await instance.initialize();
    state.status = "running";
    const result = await instance.run(cfg.args ?? []);
    state.kind = result.kind;
    state.code = result.status;
    if (result.kind === "failed") state.failure = `${text(result.bytes)}\n${text(result.trace)}`;
  } finally {
    await instance.dispose();
  }
  state.status = "done";
}

main().catch(error => {
  state.failure = String(error?.stack ?? error);
  state.status = "failed";
});
