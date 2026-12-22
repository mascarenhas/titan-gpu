// titan-gpu browser test runner (test-only; Node 26+, global WebSocket).
//
//   node tests/browser/run.mjs PLAN.json
//
// Serves the plan's mounts over HTTP, starts headless Chromium (WebGL2 on SwiftShader) and,
// for each run, opens tests/browser/page.html with the run's suite, composed bindings,
// arguments and environment. A run passes when the suite exits 0 and the page reported no
// console error or warning, no browser error log entry, no page exception and no unhandled
// rejection. The plan (written by scripts/build_gpu.lua):
//
//   { "chrome": PATH, "mounts": { "/": DIR, "/out/": DIR, ... },
//     "runs": [ { "name", "image", "modules": [URL...], "args": [...], "env": {...},
//                 "timeout": MS? } ] }
//
// Exit status: 0 every run passed, 1 a run failed, 2 the harness itself failed.

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, extname, sep } from "node:path";

const MIME = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
               ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json",
               ".map": "application/json", ".trace": "application/octet-stream" };
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

function serve(mounts) {
  const table = Object.entries(mounts).map(([prefix, dir]) => [prefix, resolve(dir)])
    .sort((a, b) => b[0].length - a[0].length);
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const hit = table.find(([prefix]) => path.startsWith(prefix));
      if (!hit) throw new Error("no mount");
      const [prefix, dir] = hit;
      const file = resolve(dir, "." + path.slice(prefix.length - 1));
      if (file !== dir && !file.startsWith(dir + sep)) throw new Error("outside the mount");
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise(ok => server.listen(0, "127.0.0.1", () => ok(server)));
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", event => {
      const msg = JSON.parse(event.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else {
        for (const listener of this.listeners) listener(msg);
      }
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.next++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(msg));
    });
  }
}

async function startChrome(chrome) {
  const profile = await mkdtemp(join(tmpdir(), "gpu-cdp-"));
  const proc = spawn(chrome, [
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", d => { stderr = (stderr + d).slice(-8192); });
  let text;
  for (let i = 0; i < 200 && !text?.includes("\n"); i++) {
    try { text = await readFile(join(profile, "DevToolsActivePort"), "utf8"); } catch {}
    await sleep(50);
  }
  if (!text?.includes("\n")) throw new Error(`Chromium did not start: ${stderr}`);
  const [port, path] = text.trim().split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error("CDP connect failed")); });
  return { proc, profile, cdp: new Cdp(ws) };
}

async function runOne(browser, origin, run) {
  const { cdp } = browser;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const problems = [];
  const notes = [];
  const listener = msg => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = msg.params.args.map(a => a.value ?? a.description ?? "").join(" ");
      if (msg.params.type === "error" || msg.params.type === "warning") problems.push(`console ${msg.params.type}: ${text}`);
    } else if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      problems.push(`page exception: ${d.exception?.description ?? d.text}`);
    } else if (msg.method === "Log.entryAdded") {
      const e = msg.params.entry;
      if (e.level === "error") problems.push(`browser log error [${e.source}]: ${e.text}`);
      else if (e.level === "warning") notes.push(`[${e.source}] ${e.text}`);
    } else if (msg.method === "Inspector.targetCrashed") {
      problems.push("renderer crashed");
    }
  };
  cdp.listeners.push(listener);
  const evaluate = async expression => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  try {
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Log.enable", {}, sessionId);
    await cdp.send("Page.enable", {}, sessionId);
    const config = { image: run.image, modules: run.modules ?? [], args: run.args ?? [], env: run.env ?? {} };
    await cdp.send("Page.navigate", { url: `${origin}/tests/browser/page.html#${encodeURIComponent(JSON.stringify(config))}` },
                   sessionId);
    const end = Date.now() + (run.timeout ?? 180000);
    let state;
    for (;;) {
      await sleep(100);
      state = await evaluate("window.__run && { status: window.__run.status }").catch(() => null);
      if (state && (state.status === "done" || state.status === "failed")) break;
      if (Date.now() > end) { problems.push("timed out"); break; }
    }
    const full = await evaluate("JSON.stringify(window.__run ?? null)").then(JSON.parse).catch(() => null);
    return { full, problems, notes };
  } finally {
    cdp.listeners.splice(cdp.listeners.indexOf(listener), 1);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

async function main() {
  const plan = JSON.parse(await readFile(process.argv[2], "utf8"));
  const server = await serve(plan.mounts);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await startChrome(plan.chrome);
  let failed = false;
  try {
    const version = await browser.cdp.send("Browser.getVersion");
    console.log(`browser: ${version.product} (${version.userAgent})`);
    for (const run of plan.runs) {
      console.log(`\n== ${run.name}: ${run.image} with ${(run.modules ?? []).join(", ") || "no gpu grants"}`);
      const { full, problems, notes } = await runOne(browser, origin, run);
      if (full?.info) {
        const i = full.info;
        console.log(`context: GL_VERSION=${JSON.stringify(i.version)} GL_RENDERER=${JSON.stringify(i.renderer)} ` +
                    `UNMASKED_RENDERER=${JSON.stringify(i.unmasked_renderer)} UNMASKED_VENDOR=${JSON.stringify(i.unmasked_vendor)} ` +
                    `GLSL=${JSON.stringify(i.shading)}`);
      }
      if (full) {
        process.stdout.write(full.out.join(""));
        if (full.err.length) process.stdout.write(`[stderr]\n${full.err.join("")}`);
        for (const r of full.rejections) problems.push(`unhandled rejection: ${r}`);
        if (full.failure) problems.push(`failure: ${full.failure}`);
        if (full.status !== "done") problems.push(`page status ${full.status}`);
        else if (run.expect_fail_output) {
          const combined = full.out.join("") + full.err.join("");
          if (full.code === 0) problems.push("expected nonzero exit for uncaught gpu.Error");
          if (!combined.includes(run.expect_fail_output)) problems.push(`expected ${JSON.stringify(run.expect_fail_output)} in output`);
          if (combined.includes("error object is a userdata value")) problems.push("uncaught gpu.Error fell back to raw userdata message");
          if (combined.includes("<none>:0") || !/\.titan:\d+/.test(combined)) {
            problems.push("uncaught gpu.Error lacked a symbolized .titan:line trace");
          }
        } else if (full.kind !== "returned" || full.code !== 0) problems.push(`suite ended ${full.kind} with status ${full.code}`);
      } else {
        problems.push("the page never reported its state");
      }
      for (const n of notes) console.log(`note: ${n}`);
      if (problems.length) {
        failed = true;
        console.log(`[${run.name}] FAILED:\n  ${problems.join("\n  ")}`);
      } else if (run.expect_fail_output) {
        console.log(`[${run.name}] passed: exit ${full.code} (expected failure matched), no console or page error, no unhandled rejection`);
      } else {
        console.log(`[${run.name}] passed: exit 0, no console or page error, no unhandled rejection`);
      }
    }
  } finally {
    await browser.cdp.send("Browser.close").catch(() => {});
    await new Promise(ok => { if (browser.proc.exitCode !== null) ok(); else { browser.proc.once("exit", ok); setTimeout(ok, 3000); } });
    try { browser.proc.kill("SIGKILL"); } catch {}
    server.close();
    await rm(browser.profile, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

main().catch(error => {
  console.error(`run.mjs: ${error?.stack ?? error}`);
  process.exit(2);
});
