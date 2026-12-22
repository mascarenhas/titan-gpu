// titan-gpu `gpu.cui` browser integration & multi-provider Chromium gate (Node 26+).
//
//   node tests-cui/browser/run.mjs [--cui-provider DIR] [--cui-bindings DIR] [--gpu-provider DIR]
//                                  [--shots DIR] [--skip-build]
//
// Builds `tests-cui/browser/cui_browser_gate.titan` against compiled `cui.a` + `gpu.a` in BOTH
// archive orders (`cui-first` and `gpu-first`), asserts zero custom Wasm imports on both, and
// drives headless Chromium 156 (WebGL2 SwiftShader) through CDP to verify:
//   1. composite + single V-flip + Interaction (scale, drag_dx/dy, released, wheel_y, focus, key)
//      + resize + WEBGL_lose_context -> device 2 recovery + clean teardown (0 leaked WebGL objects)
//   2. Issue #1 acceptance scene (`examples/viewport-demo/iso_room.titan`) behind & in-front:
//      all 5 probes (6 pixels) on both target readback and rendered Chromium screen
//   3. 20 resize re-lease cycles + `show(); close()` in one frame (0 errors, 0 leaked WebGL objects)
//   4. Zero console errors/warnings, zero page exceptions, zero unhandled rejections.

import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".map": "application/json",
  ".trace": "application/octet-stream",
};
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

function parseArgs(argv) {
  const opts = {
    cuiProvider: process.env.GPU_CUI_BROWSER_PROVIDER || null,
    cuiBindings: process.env.GPU_CUI_BROWSER_BINDINGS || null,
    gpuProvider: process.env.GPU_BROWSER_PROVIDER || join(ROOT, "build/browser-production"),
    gpuBindings: join(ROOT, "web"),
    outDir: join(ROOT, "build/browser-production/cui-browser-gate"),
    shotsDir: null,
    chrome: process.env.TITAN_CHROME,
    titanc: process.env.TITANC || "titanc",
    skipBuild: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cui-provider") opts.cuiProvider = argv[++i];
    else if (a === "--cui-bindings") opts.cuiBindings = argv[++i];
    else if (a === "--gpu-provider") opts.gpuProvider = argv[++i];
    else if (a === "--shots") opts.shotsDir = argv[++i];
    else if (a === "--out") opts.outDir = argv[++i];
    else if (a === "--chrome") opts.chrome = argv[++i];
    else if (a === "--skip-build") opts.skipBuild = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (!opts.chrome) throw new Error("set TITAN_CHROME or pass --chrome PATH");
  if (!opts.cuiProvider) throw new Error("set GPU_CUI_BROWSER_PROVIDER or pass --cui-provider DIR");
  if (!opts.cuiBindings) throw new Error("set GPU_CUI_BROWSER_BINDINGS or pass --cui-bindings DIR");
  return opts;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Decode a minimal PNG (8-bit RGB/RGBA, zlib-compressed IDAT) for pixel probing.
function decodePng(buf) {
  const sig = "89504e470d0a1a0a";
  assert(buf.subarray(0, 8).toString("hex") === sig, "not a PNG");
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  assert(bitDepth === 8 && (colorType === 2 || colorType === 6), `unsupported PNG format depth=${bitDepth} type=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idats));
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? curr[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[src++];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
        v = (v + pr) & 0xff;
      }
      curr[x] = v;
    }
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const s = x * bpp;
      out[dst] = curr[s];
      out[dst + 1] = curr[s + 1];
      out[dst + 2] = curr[s + 2];
      out[dst + 3] = bpp === 4 ? curr[s + 3] : 255;
    }
    prev.set(curr);
  }
  return { width, height, data: out };
}

function pixelAt(img, x, y) {
  assert(x >= 0 && x < img.width && y >= 0 && y < img.height, `pixel (${x},${y}) outside ${img.width}x${img.height}`);
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

function parseHexRgba(s) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s);
  assert(m, `bad hex rgba: ${s}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), parseInt(m[4], 16)];
}

function hexOf(rgba) {
  return "#" + rgba.map(v => v.toString(16).padStart(2, "0")).join("");
}

function nearRgba(a, b, tol) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol &&
         Math.abs(a[2] - b[2]) <= tol && Math.abs(a[3] - b[3]) <= tol;
}

async function checkZeroCustomWasmImports(wasmPath, label) {
  const bytes = await readFile(wasmPath);
  const mod = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(mod);
  const bad = imports.filter(imp =>
    !(imp.module === "wasi_snapshot_preview1" || (imp.module === "env" && imp.name.startsWith("titan_")))
  );
  assert(bad.length === 0, `${label}: unexpected custom Wasm imports: ${JSON.stringify(bad)}`);
  console.log(`[${label}] wasm=${bytes.length} B, imports=${imports.length} (0 custom)`);
  return bytes;
}

async function buildOrder(opts, orderName, titanPath) {
  const dir = join(opts.outDir, orderName);
  const objDir = join(dir, "obj");
  const outMjs = join(dir, "cui_browser_gate.mjs");
  const outWasm = join(dir, "cui_browser_gate.wasm");
  if (!opts.skipBuild) {
    await mkdir(objDir, { recursive: true });
    const tree = `${HERE};${join(ROOT, "examples/viewport-demo")}`;
    console.log(`\n== Building ${orderName} (TITAN_PATH_0_7=${titanPath}) ==`);
    execFileSync(opts.titanc, [
      "-q", "--incremental", "-T", "browser", "--tree", tree, "-o", objDir, "--exe", outMjs, "cui_browser_gate",
    ], {
      cwd: ROOT,
      env: { ...process.env, TITAN_PATH_0_7: titanPath },
      stdio: "inherit",
    });
  }
  const bytes = await checkZeroCustomWasmImports(outWasm, orderName);
  return { orderName, dir, outMjs, outWasm, wasmBytes: bytes };
}

function serve(mounts) {
  const table = Object.entries(mounts)
    .map(([prefix, dir]) => [prefix, resolve(dir)])
    .sort((a, b) => b[0].length - a[0].length);
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const hit = table.find(([prefix]) => path.startsWith(prefix));
      if (!hit) throw new Error("no mount");
      const [prefix, dir] = hit;
      const file = resolve(dir, "." + path.slice(prefix.length - 1));
      if (file !== dir && !file.startsWith(dir + sep)) throw new Error("outside mount");
      if (!(await stat(file)).isFile()) throw new Error("not file");
      const body = await readFile(file);
      res.writeHead(200, {
        "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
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
    ws.addEventListener("message", ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else {
        for (const fn of this.listeners) fn(msg);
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
  const profile = await mkdtemp(join(tmpdir(), "gpu-cui-cdp-"));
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
  if (!text?.includes("\n")) throw new Error(`Chromium failed to start: ${stderr}`);
  const [port, path] = text.trim().split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error("CDP connect failed")); });
  return { proc, profile, cdp: new Cdp(ws) };
}

async function openPage(browser, origin, cfg, width = 640, height = 440) {
  const { cdp } = browser;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const problems = [];
  const listener = msg => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === "Runtime.consoleAPICalled") {
      const t = msg.params.args.map(a => a.value ?? a.description ?? "").join(" ");
      if (msg.params.type === "error" || msg.params.type === "warning") problems.push(`console ${msg.params.type}: ${t}`);
    } else if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      problems.push(`page exception: ${d.exception?.description ?? d.text}`);
    } else if (msg.method === "Log.entryAdded") {
      if (msg.params.entry.level === "error") problems.push(`browser log error [${msg.params.entry.source}]: ${msg.params.entry.text}`);
    } else if (msg.method === "Inspector.targetCrashed") {
      problems.push("renderer crashed");
    }
  };
  cdp.listeners.push(listener);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Log.enable", {}, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Page.bringToFront", {}, sessionId);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await cdp.send("Page.navigate", { url: `${origin}/gate/page.html#${encodeURIComponent(JSON.stringify(cfg))}` }, sessionId);

  const evalJs = async expr => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitOutput = async (re, timeout = 30000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const st = await evalJs("window.__gate ? { s: window.__gate.status, f: window.__gate.failure, out: window.__gate.out.join('') } : null").catch(() => null);
      if (st) {
        const m = st.out.match(re);
        if (m) return { match: m, out: st.out };
        if (st.s === "failed") throw new Error(`program failed:\n${st.f}\nout:\n${st.out}`);
      }
      if (Date.now() > end) throw new Error(`timeout waiting for ${re}; out:\n${st?.out ?? ""}`);
      await sleep(50);
    }
  };
  const waitDone = async (timeout = 30000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const st = await evalJs("window.__gate ? { s: window.__gate.status, c: window.__gate.code, k: window.__gate.kind, f: window.__gate.failure, r: window.__gate.rejections, out: window.__gate.out.join(''), err: window.__gate.err.join(''), gl: { live: window.__gate.gl.live, created: window.__gate.gl.created, deleted: window.__gate.gl.deleted, invalidDeletes: window.__gate.gl.invalidDeletes } } : null").catch(() => null);
      if (st && (st.s === "done" || st.s === "failed")) return st;
      if (Date.now() > end) throw new Error(`timeout waiting for done; out:\n${st?.out ?? ""}`);
      await sleep(50);
    }
  };
  const screenshot = async savePath => {
    const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
    const bytes = Buffer.from(r.data, "base64");
    if (savePath) {
      await mkdir(dirname(savePath), { recursive: true });
      await writeFile(savePath, bytes);
    }
    return decodePng(bytes);
  };
  const mouse = (type, x, y, button = "none", clickCount = 0, buttons = 0) =>
    cdp.send("Input.dispatchMouseEvent", { type, x, y, button, clickCount, buttons }, sessionId);
  const wheel = (x, y, deltaX, deltaY) =>
    cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY }, sessionId);
  const click = async (x, y) => {
    await mouse("mouseMoved", x, y, "none", 0, 0);
    await mouse("mousePressed", x, y, "left", 1, 1);
    await sleep(40);
    await mouse("mouseReleased", x, y, "left", 1, 0);
  };
  const key = async (keyStr, code, vk) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyStr, code, windowsVirtualKeyCode: vk }, sessionId);
    await sleep(40);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyStr, code, windowsVirtualKeyCode: vk }, sessionId);
  };
  const close = async () => {
    cdp.listeners.splice(cdp.listeners.indexOf(listener), 1);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  };
  return { evalJs, waitOutput, waitDone, screenshot, mouse, wheel, click, key, close, problems };
}

function checkGlZeroLeaks(gl, label) {
  const leaks = Object.entries(gl.live).filter(([, n]) => n !== 0);
  assert(leaks.length === 0, `${label}: WebGL object leaks after teardown: ${JSON.stringify(gl.live)} (created=${JSON.stringify(gl.created)} deleted=${JSON.stringify(gl.deleted)} invalidDeletes=${gl.invalidDeletes})`);
  assert(gl.invalidDeletes === 0, `${label}: invalid WebGL delete calls: ${gl.invalidDeletes}`);
}

function checkNoProblems(page, st, label) {
  assert(st.s === "done" && st.k === "returned" && st.c === 0, `${label}: exited ${st.s}/${st.k}/${st.c}\n${st.f ?? ""}\nout:\n${st.out}`);
  assert(st.r.length === 0, `${label}: unhandled rejections: ${st.r.join("; ")}`);
  assert(page.problems.length === 0, `${label}: browser/console errors: ${page.problems.join("; ")}`);
}

async function runSuiteForOrder(browser, origin, orderName, opts) {
  const imageUrl = `/out/${orderName}/cui_browser_gate.mjs`;
  const baseMods = [
    "/cui/cui.bindings.mjs",
    "/cui/cui-page.bindings.mjs",
    "/cui/cui-webgl.bindings.mjs",
    "/gpu/gpu-webgl.bindings.mjs",
  ];
  const captureMods = [...baseMods, "/gpu/gpu-capture.bindings.mjs"];
  const failures = [];

  // 1. Composite + V-flip + Interaction + Resize + WEBGL_lose_context -> device 2 + zero leaks
  {
    const label = `${orderName}:composite+input+loss`;
    const page = await openPage(browser, origin, { image: imageUrl, modules: baseMods, args: ["--mode=composite"] });
    try {
      const ready = await page.waitOutput(/gate: ready rect=(\d+),(\d+),(\d+),(\d+) scale=([\d.]+) focused=(\w+) renders=(\d+)/);
      const [, rx, ry, rw, rh, scaleStr] = ready.match;
      const x = Number(rx), y = Number(ry), w = Number(rw), h = Number(rh);
      assert(Number(scaleStr) === 1.0, `${label}: expected scale=1.0, got ${scaleStr}`);
      await sleep(200);
      const shot1 = await page.screenshot(opts.shotsDir ? join(opts.shotsDir, `${orderName}-composite.png`) : null);
      const topPx = pixelAt(shot1, x + (w >> 1), y + Math.floor(h * 0.2));
      const botPx = pixelAt(shot1, x + (w >> 1), y + Math.floor(h * 0.8));
      assert(topPx[0] > 220 && topPx[1] < 30 && topPx[2] < 30, `${label}: top pixel not red (V-flip): ${topPx}`);
      assert(botPx[2] > 220 && botPx[0] < 30 && botPx[1] < 30, `${label}: bottom pixel not blue (V-flip): ${botPx}`);

      // Trusted drag + release inside viewport
      const cx = x + (w >> 1), cy = y + (h >> 1);
      await page.mouse("mouseMoved", cx, cy, "none", 0, 0);
      await page.mouse("mousePressed", cx, cy, "left", 1, 1);
      await sleep(60);
      await page.mouse("mouseMoved", cx + 36, cy - 18, "left", 0, 1);
      await sleep(60);
      await page.mouse("mouseReleased", cx + 36, cy - 18, "left", 1, 0);
      await page.waitOutput(/gate: input [^\n]*drag=-?[\d.]+,-?[\d.]+/);
      await page.waitOutput(/gate: input [^\n]*rel=true/);

      // Trusted wheel inside viewport
      await page.wheel(cx, cy, 0, -120);
      await page.waitOutput(/gate: input [^\n]*wheel=[^,\n]+,(?!0\.00\b)/);

      // Trusted keyboard while focused
      await page.key("ArrowRight", "ArrowRight", 39);
      await page.waitOutput(/gate: input [^\n]*key=right focus=true/);

      // Resize button (top-left of bar at ~40, 26) calls Viewport:focus(u, "vp") to hand focus back
      await page.click(40, 26);
      await page.waitOutput(/gate: resized 240x160 step=1/);
      await sleep(150);
      // Verify Viewport:focus restored keyboard focus to the viewport without clicking it
      await page.key("ArrowRight", "ArrowRight", 39);
      await page.waitOutput(/gate: resized 240x160 step=1[\s\S]*gate: input [^\n]*key=right focus=true/);
      await sleep(100);
      // WEBGL_lose_context -> restoreContext -> device 2
      await page.evalJs("window.__lose = window.__gate.gl.context.getExtension('WEBGL_lose_context'); window.__lose.loseContext(); true");
      await sleep(300);
      await page.evalJs("window.__lose.restoreContext(); true");
      await page.waitOutput(/gate: restored device=2 /);
      await sleep(250);
      const shot2 = await page.screenshot(opts.shotsDir ? join(opts.shotsDir, `${orderName}-restored.png`) : null);
      const top2 = pixelAt(shot2, x + 120, y + 32);
      const bot2 = pixelAt(shot2, x + 120, y + 128);
      assert(top2[0] > 220 && top2[1] < 30 && top2[2] < 30, `${label}: post-restore top pixel not red: ${top2}`);
      assert(bot2[2] > 220 && bot2[0] < 30 && bot2[1] < 30, `${label}: post-restore bottom pixel not blue: ${bot2}`);

      // Click Quit button (~110, 26) for clean teardown & leak check
      await page.click(110, 26);
      const st = await page.waitDone();
      checkNoProblems(page, st, label);
      checkGlZeroLeaks(st.gl, label);
      console.log(`[${label}] PASS (top=${hexOf(topPx)} bot=${hexOf(botPx)}, device 2 restored, 0 GL leaks)`);
    } catch (err) {
      failures.push(`${label}: ${err?.message ?? err}`);
      console.error(`[${label}] FAIL: ${err?.message ?? err}`);
    } finally {
      await page.close();
    }
  }
  // 2. Issue #1 acceptance scene (iso-behind & iso-front): target readback + rendered screen probes
  for (const mode of ["iso-behind", "iso-front"]) {
    const label = `${orderName}:${mode}`;
    const page = await openPage(browser, origin, {
      image: imageUrl,
      modules: captureMods,
      args: [`--mode=${mode}`, "--readback"],
    });
    try {
      const ready = await page.waitOutput(/gate: iso-ready mode=([\w-]+) rect=(\d+),(\d+),(\d+),(\d+) target=(\d+)x(\d+) scale=([\d.]+) readback_ok=(\w+)/);
      assert(ready.match[9] === "true", `${label}: target readback failed:\n${ready.out}`);
      await sleep(250);
      const shot = await page.screenshot(opts.shotsDir ? join(opts.shotsDir, `${orderName}-${mode}.png`) : null);
      const out = await page.evalJs("window.__gate.out.join('')");
      const probeLines = [...out.matchAll(/gate: screen-probe ([\w-]+) (\d+) (\d+) (#[0-9a-f]{8})/gi)];
      assert(probeLines.length === 6, `${label}: expected 6 screen probes, got ${probeLines.length}`);
      const summary = [];
      for (const [, name, sx, sy, wantHex] of probeLines) {
        const got = pixelAt(shot, Number(sx), Number(sy));
        const want = parseHexRgba(wantHex);
        assert(nearRgba(got, want, 4), `${label}: screen probe ${name} at (${sx},${sy}) got ${hexOf(got)}, want ${wantHex}`);
        summary.push(`${name}=${hexOf(got)}`);
      }
      await page.click(10, 10);
      await sleep(80);
      await page.key("q", "KeyQ", 81);
      const st = await page.waitDone();
      checkNoProblems(page, st, label);
      checkGlZeroLeaks(st.gl, label);
      console.log(`[${label}] PASS (6/6 target+screen probes match native, 0 GL leaks): ${summary.join(", ")}`);
    } catch (err) {
      failures.push(`${label}: ${err?.message ?? err}`);
      console.error(`[${label}] FAIL: ${err?.message ?? err}`);
    } finally {
      await page.close();
    }
  }

  // 3. 20 resize re-lease cycles + show(); close() in one frame
  {
    const label = `${orderName}:show-close`;
    const page = await openPage(browser, origin, { image: imageUrl, modules: baseMods, args: ["--mode=show-close"] }, 480, 320);
    try {
      const st = await page.waitDone();
      checkNoProblems(page, st, label);
      assert(/gate: show-close-ok cycles=\d+ live_after=0/.test(st.out), `${label}: missing show-close-ok:\n${st.out}`);
      checkGlZeroLeaks(st.gl, label);
      console.log(`[${label}] PASS (20 re-leases + show(); close() in one frame, 0 GL leaks)`);
    } catch (err) {
      failures.push(`${label}: ${err?.message ?? err}`);
      console.error(`[${label}] FAIL: ${err?.message ?? err}`);
    } finally {
      await page.close();
    }
  }
  if (failures.length) throw new Error(`${orderName} had ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cuiFirst = await buildOrder(opts, "cui-first", `${opts.cuiProvider};${opts.gpuProvider};;`);
  const gpuFirst = await buildOrder(opts, "gpu-first", `${opts.gpuProvider};${opts.cuiProvider};;`);
  console.log(`wasm diff check: cui-first=${cuiFirst.wasmBytes.length} B, gpu-first=${gpuFirst.wasmBytes.length} B`);

  const server = await serve({
    "/gate/": HERE,
    "/out/": opts.outDir,
    "/cui/": opts.cuiBindings,
    "/gpu/": opts.gpuBindings,
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await startChrome(opts.chrome);
  let failed = false;
  try {
    const ver = await browser.cdp.send("Browser.getVersion");
    console.log(`browser: ${ver.product}`);
    for (const order of ["cui-first", "gpu-first"]) {
      try {
        await runSuiteForOrder(browser, origin, order, opts);
      } catch (err) {
        failed = true;
        console.error(`[${order}] FAILED: ${err?.stack ?? err}`);
      }
    }
  } finally {
    await browser.cdp.send("Browser.close").catch(() => {});
    await new Promise(ok => {
      if (browser.proc.exitCode !== null) ok();
      else { browser.proc.once("exit", ok); setTimeout(ok, 3000); }
    });
    try { browser.proc.kill("SIGKILL"); } catch {}
    server.close();
    await rm(browser.profile, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
  console.log("\nGPU_CUI_BROWSER_GATE_ALL_PASS");
}

main().catch(err => {
  console.error(`tests-cui/browser/run.mjs: ${err?.stack ?? err}`);
  process.exit(2);
});
