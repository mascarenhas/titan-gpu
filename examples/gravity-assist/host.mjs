// Browser host for examples/gravity-assist: statically composes the generated reflection grants
// of titan-cui (`cui`, `cui-page`, `cui-webgl`) and titan-gpu (`gpu-webgl`). Accepts only a
// validated string array of program arguments via `?args=--preset=1,--steps=240,--freeze` or
// URL hash JSON `{"args": [...]}`.
import * as cuiBindings from "./cui/cui.bindings.mjs";
import * as cuiPageBindings from "./cui/cui-page.bindings.mjs";
import * as cuiWebglBindings from "./cui/cui-webgl.bindings.mjs";
import * as gpuWebglBindings from "./gpu/gpu-webgl.bindings.mjs";
import create from "./gravity-assist.mjs";

function parseArgs() {
  if (location.hash.length > 1) {
    try {
      const raw = JSON.parse(decodeURIComponent(location.hash.slice(1)));
      if (raw && Array.isArray(raw.args) && raw.args.every(a => typeof a === "string")) {
        return raw.args;
      }
    } catch {}
  }
  const query = new URLSearchParams(location.search).get("args");
  return query ? query.split(",") : [];
}

const args = parseArgs();
const decoder = new TextDecoder();
const text = bytes => (bytes ? decoder.decode(bytes) : "");

const state = {
  out: [],
  err: [],
  status: "loading",
  code: null,
  kind: null,
  failure: null,
  rejections: [],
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
const modules = [cuiBindings, cuiPageBindings, cuiWebglBindings, gpuWebglBindings];
const generated = modules.map(m => m.createGenerated({ root: stage }, { allowAmbient: m.requestedGlobalAnchors }));
const composed = cuiBindings.composeBindings(generated);
const instance = create({
  ...composed,
  stdout: sink(state.out, console.log),
  stderr: sink(state.err, console.warn),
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
