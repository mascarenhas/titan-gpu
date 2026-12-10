// Host page for the browser build of the Arcane Library example: mounts the Titan program on a
// full-window container, composing the generated reflection grants of titan-cui (cui, cui-page,
// cui-webgl) and titan-gpu (gpu-webgl). Program arguments come from the query string
// (`?args=--patrol,--zoom=1.3`) or from a JSON config in the URL hash ({"args": [...]}) as the
// headless driver (tools/capture-browser.mjs) passes them. Output goes to the console and to
// window.__cui.{out, err, status} for the driver.
const hash = location.hash.length > 1 ? JSON.parse(decodeURIComponent(location.hash.slice(1))) : {};
const query = new URLSearchParams(location.search).get("args");
const args = hash.args ?? (query ? query.split(",") : []);
const decoder = new TextDecoder();
const state = { out: [], err: [], status: "loading", failure: null };
window.__cui = state;
const sink = (list, log) => chunk => {
  const text = typeof chunk === "string" ? chunk : decoder.decode(chunk);
  list.push(text);
  log(text.replace(/\n$/, ""));
};

const stage = document.getElementById("stage");
const modules = await Promise.all([
  "./cui/cui.bindings.mjs", "./cui/cui-page.bindings.mjs", "./cui/cui-webgl.bindings.mjs", "./gpu/gpu-webgl.bindings.mjs",
].map(p => import(p)));
const generated = modules.map(m => m.createGenerated({ root: stage }, { allowAmbient: m.requestedGlobalAnchors }));
const composed = modules[0].composeBindings(generated);
const { default: create } = await import("./arcane-library.mjs");
const instance = create({ ...composed, stdout: sink(state.out, console.log), stderr: sink(state.err, console.warn) });
try {
  await instance.initialize();
  state.status = "running";
  const result = await instance.run(args);
  state.status = result.kind === "failed" ? "failed" : "returned";
  if (result.kind === "failed") {
    state.failure = `${decoder.decode(result.bytes ?? new Uint8Array())}\n${decoder.decode(result.trace ?? new Uint8Array())}`;
    console.error(state.failure);
  }
} catch (error) {
  state.status = "failed";
  state.failure = String(error?.stack ?? error);
  console.error(state.failure);
} finally {
  await instance.dispose();
}
