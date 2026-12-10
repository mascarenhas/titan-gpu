// Deterministic acceptance suite for examples/gravity-assist (Design R2 §10.2).
// Verifies:
//   1. orbit.titan & textures.titan byte-identical to original Three.js reference (when --orig-dir supplied)
//   2. Zero custom Wasm imports on gravity-assist.wasm
//   3. Exact 240-step Preset 1 telemetry equality against the fixed independent orbit.titan oracle
//      tuple (steps=223, CAPTURED) across X11 Xvfb, Wayland cage, and Chromium 156
//   4. Fixed pixel probes (Saturn sunlit limb, B-ring, Cassini Division gap, trail/spacecraft,
//      HUD card) non-degenerate and consistent across X11, Wayland, and Chromium 156
//   5. Paused Plan mode (`dirty = false` skips redundant GPU renders)
//   6. Chromium 156 trusted input (drag orbit, wheel zoom, arrow orbit, Space burn, OS key-repeat
//      suppression for `?` and `Enter`, drag-through over Burn +dv causing no burn, held Burn +dv
//      stopping immediately on release without adding TAP_PULSE_SECS, `?` Help open/close + focus
//      restore), resize, and mid-flight WEBGL_lose_context -> device 2 recovery matching the
//      uninterrupted Preset 1 oracle at step 223.
//
// Build first from repo root:
//   make examples CUI=... && make browser-examples CUI_BROWSER=...
// Usage:
//   node examples/gravity-assist/verify-gravity.mjs [--shots DIR] [--swarm-shots DIR]

import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const GPU_N = process.env.GPU_NATIVE_PROVIDER || join(ROOT, "build/linux-production");
const NATIVE_BIN = join(ROOT, "build/linux-production/examples/gravity-assist/gravity-assist");
const BROWSER_WWW = join(ROOT, "build/browser-production/examples/gravity-assist/www");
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

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Independently established from the unmodified Three.js orbit.titan (Preset 1, zero thruster input).
const PRESET1_240_ORACLE = {
  preset: 1,
  steps: 223,
  t: "5.182917",
  phase: "CAPTURED",
  hud: "CAPTURED | v 1.64 | Δv -0.04 | Titan 0.5 | Fuel 100%",
  pos: "-9.55751,-0.18511,2.26442",
  vel: "-1.42728,0.20894,0.77109",
  saturn: "9.82384",
  titan: "0.54266",
  gate: "8.44231",
  fuel: "100.00",
  dv: "-0.04168",
};
const PRESET1_180_ORACLE = {
  preset: 1,
  steps: 180,
  t: "4.200000",
  phase: "CRUISE",
  pos: "-7.86954,0.01755,3.31600",
  vel: "-2.16765,-0.27588,-1.71895",
  saturn: "8.53966",
  titan: "2.30242",
  gate: "10.39348",
  fuel: "100.00",
  dv: "0.17190",
};

function assertOracle(tel, oracle, label) {
  const fields = ["preset", "steps", "t", "phase", "pos", "vel", "saturn", "titan", "gate", "fuel", "dv"];
  if (oracle.hud !== undefined) fields.push("hud");
  for (const k of fields) {
    assert(tel[k] === oracle[k],
      `${label}: oracle mismatch on ${k}: got=${JSON.stringify(tel[k])} want=${JSON.stringify(oracle[k])}\n  full=${JSON.stringify(tel)}`);
  }
}

function parseArgs(argv) {
  const opts = {
    origDir: process.env.GRAVITY_ORIG_DIR || null,
    cuiProvider: process.env.GPU_CUI_NATIVE_PROVIDER || null,
    gpuProvider: GPU_N,
    nativeBin: NATIVE_BIN,
    browserWww: BROWSER_WWW,
    shotsDir: join(ROOT, "build/browser-production/examples/gravity-assist/shots"),
    swarmShots: null,
    chrome: process.env.TITAN_CHROME,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--orig-dir") opts.origDir = argv[++i];
    else if (a === "--cui-provider") opts.cuiProvider = argv[++i];
    else if (a === "--gpu-provider") opts.gpuProvider = argv[++i];
    else if (a === "--native-bin") opts.nativeBin = argv[++i];
    else if (a === "--browser-www") opts.browserWww = argv[++i];
    else if (a === "--shots") opts.shotsDir = argv[++i];
    else if (a === "--swarm-shots") opts.swarmShots = argv[++i];
    else if (a === "--chrome") opts.chrome = argv[++i];
    else throw new Error(`unknown option: ${a}`);
  }
  if (!opts.chrome) throw new Error("set TITAN_CHROME or pass --chrome PATH");
  return opts;
}

function decodePng(buf) {
  assert(buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", "not a PNG");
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
    } else if (type === "IDAT") idats.push(data);
    else if (type === "IEND") break;
  }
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

function patchMean(img, x0, y0, r = 2) {
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = x0 + dx, y = y0 + dy;
      if (x >= 0 && x < img.width && y >= 0 && y < img.height) {
        const i = (y * img.width + x) * 4;
        sr += img.data[i]; sg += img.data[i + 1]; sb += img.data[i + 2]; n++;
      }
    }
  }
  return [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)];
}

function maxPixelInBox(img, x0, y0, x1, y1, scoreFn) {
  let best = -1, bestRgb = [0, 0, 0], bestXY = [x0, y0];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * img.width + x) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      const sc = scoreFn(r, g, b);
      if (sc > best) { best = sc; bestRgb = [r, g, b]; bestXY = [x, y]; }
    }
  }
  return { score: best, rgb: bestRgb, xy: bestXY };
}

function diffCount(imgA, imgB, x0, y0, x1, y1, thr = 10) {
  let changed = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * imgA.width + x) * 4;
      if (Math.abs(imgA.data[i] - imgB.data[i]) > thr ||
          Math.abs(imgA.data[i + 1] - imgB.data[i + 1]) > thr ||
          Math.abs(imgA.data[i + 2] - imgB.data[i + 2]) > thr) {
        changed++;
      }
    }
  }
  return changed;
}

function parseTelemetry(output, tag = "frozen") {
  const re = new RegExp(
    `gravity: ${tag} preset=(\\d+) steps=(\\d+) t=([\\d.]+) phase=(\\S+) hud="([^"]+)" pos=([^\\s]+) vel=([^\\s]+) saturn=([\\d.]+) titan=([\\d.]+) gate=([\\d.]+) fuel=([\\d.]+) dv=([+-]?[\\d.]+) renders=(\\d+) devices=(\\d+)`
  );
  const m = output.match(re);
  assert(m, `missing gravity: ${tag} telemetry in:\n${output}`);
  return {
    preset: Number(m[1]),
    steps: Number(m[2]),
    t: m[3],
    phase: m[4],
    hud: m[5],
    pos: m[6],
    vel: m[7],
    saturn: m[8],
    titan: m[9],
    gate: m[10],
    fuel: m[11],
    dv: m[12],
    renders: Number(m[13]),
    devices: Number(m[14]),
  };
}

function probeGravityImage(img, label) {
  assert(img.width >= 640 && img.height >= 400, `${label}: unexpected image size ${img.width}x${img.height}`);
  const sx = x => Math.round((x / 1280) * img.width);
  const sy = y => Math.round((y / 800) * img.height);
  // 1. Deep-space background corner (bottom-right)
  const spaceBg = patchMean(img, sx(1240), sy(760), 4);
  assert(spaceBg[0] < 20 && spaceBg[1] < 20 && spaceBg[2] < 20, `${label}: space background not dark: ${spaceBg}`);
  // 2. HUD card panel (top-left, dark surface > space bg)
  const hudPanel = patchMean(img, sx(180), sy(120), 4);
  assert(hudPanel[0] > spaceBg[0] + 4 || hudPanel[1] > spaceBg[1] + 4, `${label}: HUD panel missing: ${hudPanel}`);
  // 3. Saturn sunlit limb (bright warm ivory/gold near right-of-center)
  const saturn = maxPixelInBox(img, sx(650), sy(320), sx(820), sy(480), (r, g, b) => (r + g) - b * 0.5);
  assert(saturn.rgb[0] > 170 && saturn.rgb[1] > 150 && saturn.rgb[0] > saturn.rgb[2] + 20,
    `${label}: Saturn limb missing or degenerate: ${JSON.stringify(saturn)}`);
  // 4. Saturn ring brightness vs Cassini Division gap (scan rightward along ring ansa from Saturn's right limb)
  const ringBright = maxPixelInBox(img, sx(810), sy(340), sx(910), sy(420), (r, g, b) => (r + g + b));
  assert(ringBright.rgb[0] > 120 && ringBright.rgb[1] > 110, `${label}: Saturn B-ring missing: ${JSON.stringify(ringBright)}`);
  const ringGap = maxPixelInBox(img, sx(835), sy(345), sx(925), sy(425), (r, g, b) => 765 - (r + g + b));
  assert(ringBright.rgb[0] - ringGap.rgb[0] > 50,
    `${label}: Cassini Division gap contrast too low: bright=${ringBright.rgb} gap=${ringGap.rgb}`);
  // 5. Flown trail / Titan / spacecraft region (upper/center-left arc around Titan)
  const trail = maxPixelInBox(img, sx(420), sy(200), sx(760), sy(560), (r, g, b) => r + g);
  assert(trail.rgb[0] > 140 && trail.rgb[1] > 110, `${label}: trail/Titan region degenerate: ${JSON.stringify(trail)}`);
  return { size: `${img.width}x${img.height}`, spaceBg, hudPanel, saturn: saturn.rgb, ringBright: ringBright.rgb, ringGap: ringGap.rgb, trail: trail.rgb };
}

function serveDir(root) {
  const abs = resolve(root);
  const server = createServer(async (req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const file = resolve(abs, "." + (p === "/" ? "/index.html" : p));
      if (file !== abs && !file.startsWith(abs + sep)) throw new Error("outside");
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
  const profile = await mkdtemp(join(tmpdir(), "grav-cdp-"));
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

async function openGravityPage(browser, origin, args, width = 1280, height = 800, captureWebgl = false) {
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
  if (captureWebgl) {
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const realGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          const ctx = realGetContext.call(this, type, ...rest);
          if (type === "webgl2" && ctx) window.__testWebgl2 = ctx;
          return ctx;
        };
      })();`,
    }, sessionId);
  }
  await cdp.send("Page.bringToFront", {}, sessionId);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  const hash = encodeURIComponent(JSON.stringify({ args }));
  await cdp.send("Page.navigate", { url: `${origin}/index.html#${hash}` }, sessionId);
  const evalJs = async expr => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitOutput = async (re, timeout = 30000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const st = await evalJs("window.__gravity ? { s: window.__gravity.status, f: window.__gravity.failure, out: window.__gravity.out.join('') } : null").catch(() => null);
      if (st) {
        const m = st.out.match(re);
        if (m) return { match: m, out: st.out };
        if (st.s === "failed") throw new Error(`gravity-assist failed:\n${st.f}\nout:\n${st.out}`);
      }
      if (Date.now() > end) throw new Error(`timeout waiting for ${re}; out:\n${st?.out ?? ""}`);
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
  const resize = (w, h) =>
    cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
  const mouse = (type, x, y, button = "none", clickCount = 0, buttons = 0) =>
    cdp.send("Input.dispatchMouseEvent", { type, x, y, button, clickCount, buttons }, sessionId);
  const wheel = (x, y, dx, dy) =>
    cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy }, sessionId);
  const key = async (keyStr, code, vk, modifiers = 0, holdMs = 50) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyStr, code, windowsVirtualKeyCode: vk, modifiers }, sessionId);
    await sleep(holdMs);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyStr, code, windowsVirtualKeyCode: vk, modifiers }, sessionId);
  };
  const keyEvent = (type, keyStr, code, vk, modifiers = 0, autoRepeat = false) =>
    cdp.send("Input.dispatchKeyEvent", { type, key: keyStr, code, windowsVirtualKeyCode: vk, modifiers, autoRepeat }, sessionId);
  const checkClean = async label => {
    const st = await evalJs("window.__gravity ? { s: window.__gravity.status, f: window.__gravity.failure, r: window.__gravity.rejections } : null");
    assert(st && st.s !== "failed", `${label}: failed: ${st?.f}`);
    assert((st.r ?? []).length === 0, `${label}: unhandled rejections: ${st.r.join("; ")}`);
    assert(problems.length === 0, `${label}: console/page errors: ${problems.join("; ")}`);
  };
  const close = async () => {
    cdp.listeners.splice(cdp.listeners.indexOf(listener), 1);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  };
  return { evalJs, waitOutput, screenshot, resize, mouse, wheel, key, keyEvent, checkClean, close, problems };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.shotsDir, { recursive: true });

  // 1. Verbatim check on orbit.titan & textures.titan (when reference directory is supplied)
  if (opts.origDir) {
    for (const f of ["orbit.titan", "textures.titan"]) {
      const a = await readFile(join(opts.origDir, f));
      const b = await readFile(join(HERE, f));
      assert(a.equals(b), `${f} differs from original Three.js reference!`);
    }
    console.log("[verbatim] PASS: orbit.titan and textures.titan byte-identical to Three.js reference");
  }
  // 2. Zero custom Wasm imports check on gravity-assist.wasm
  const wasmPath = join(opts.browserWww, "gravity-assist.wasm");
  const wasmBytes = await readFile(wasmPath);
  const mod = await WebAssembly.compile(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  const custom = imports.filter(i => !(i.module === "wasi_snapshot_preview1" || (i.module === "env" && i.name.startsWith("titan_"))));
  assert(custom.length === 0, `unexpected custom Wasm imports: ${JSON.stringify(custom)}`);
  console.log(`[wasm] PASS: gravity-assist.wasm=${wasmBytes.length} B, imports=${imports.length} (0 custom)`);

  // 3. Native X11 Xvfb (scale=1 via CUI_SCALE=1) 240 steps + paused plan mode check
  const nativeTitanPath = opts.cuiProvider ? `${opts.cuiProvider};${opts.gpuProvider};;` : `${opts.gpuProvider};;`;
  const x11ShotPath = join(opts.shotsDir, "gravity-x11-240.png");
  const x11Out = execFileSync("xvfb-run", [
    "-a", "-s", "-screen 0 1280x800x24", opts.nativeBin,
    "--preset=1", "--launch", "--steps=240", "--freeze", "--opengl",
  ], {
    env: {
      ...process.env,
      TITAN_PATH_0_6: nativeTitanPath,
      LIBGL_ALWAYS_SOFTWARE: "1",
      CUI_RENDERER: "opengl",
      CUI_SCALE: "1",
      CUI_SCREENSHOT: x11ShotPath,
      CUI_SCREENSHOT_FRAMES: "5",
    },
    encoding: "utf8",
  });
  const x11Tel = parseTelemetry(x11Out, "frozen");
  assertOracle(x11Tel, PRESET1_240_ORACLE, "X11-240");
  const x11Img = decodePng(await readFile(x11ShotPath));
  const x11Probes = probeGravityImage(x11Img, "X11-240");
  console.log(`[X11-240] PASS: oracle match ${x11Tel.hud} (steps=${x11Tel.steps} t=${x11Tel.t} pos=${x11Tel.pos}) probes=${JSON.stringify(x11Probes)}`);

  // Paused plan mode check (`dirty = false` skips redundant GPU renders)
  const planOut = execFileSync("xvfb-run", [
    "-a", "-s", "-screen 0 1280x800x24", opts.nativeBin,
    "--preset=1", "--plan", "--frames=10", "--opengl",
  ], {
    env: {
      ...process.env,
      TITAN_PATH_0_6: nativeTitanPath,
      LIBGL_ALWAYS_SOFTWARE: "1",
      CUI_RENDERER: "opengl",
      CUI_SCALE: "1",
    },
    encoding: "utf8",
  });
  const planTel = parseTelemetry(planOut, "done");
  assert(planTel.phase === "PLAN" && planTel.renders <= 3, `Plan mode rendered too many times: ${JSON.stringify(planTel)}`);
  console.log(`[X11-plan-idle] PASS: phase=PLAN renders=${planTel.renders} over 10 frames (dirty=false working)`);
  // 4. Native Wayland cage 240 steps
  const wlShotPath = join(opts.shotsDir, "gravity-wayland-240.png");
  const xdg = await mkdtemp(join(tmpdir(), "grav-wl-"));
  let wlOut;
  try {
    wlOut = execFileSync("cage", [
      "--", "sh", "-c",
      `unset DISPLAY; TITAN_PATH_0_6='${nativeTitanPath}' LIBGL_ALWAYS_SOFTWARE=1 CUI_RENDERER=opengl CUI_SCALE=1 CUI_SCREENSHOT='${wlShotPath}' CUI_SCREENSHOT_FRAMES=5 '${opts.nativeBin}' --preset=1 --launch --steps=240 --freeze --opengl`,
    ], {
      env: { ...process.env, WLR_BACKENDS: "headless", WLR_LIBINPUT_NO_DEVICES: "1", XDG_RUNTIME_DIR: xdg },
      encoding: "utf8",
    });
  } finally {
    await rm(xdg, { recursive: true, force: true });
  }
  const wlTel = parseTelemetry(wlOut, "frozen");
  assertOracle(wlTel, PRESET1_240_ORACLE, "Wayland-240");
  const wlImg = decodePng(await readFile(wlShotPath));
  const wlProbes = probeGravityImage(wlImg, "Wayland-240");
  console.log(`[Wayland-240] PASS: exact oracle match, probes=${JSON.stringify(wlProbes)}`);

  // 5. Chromium 156 WebGL2 acceptance suite
  const server = await serveDir(opts.browserWww);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await startChrome(opts.chrome);
  try {
    console.log(`browser: ${(await browser.cdp.send("Browser.getVersion")).product}`);

    // 5a. Deterministic 240-step frozen telemetry + pixel probes + parity with fixed oracle
    {
      const page = await openGravityPage(browser, origin, ["--preset=1", "--launch", "--steps=240", "--freeze"]);
      try {
        const res = await page.waitOutput(/gravity: frozen [^\n]+/);
        const brTel = parseTelemetry(res.out, "frozen");
        assertOracle(brTel, PRESET1_240_ORACLE, "Browser-240");
        await sleep(300);
        const brShotPath = join(opts.shotsDir, "gravity-browser-240.png");
        const brImg = await page.screenshot(brShotPath);
        const brProbes = probeGravityImage(brImg, "Browser-240");
        await page.checkClean("Browser-240");
        console.log(`[Browser-240] PASS: exact 240-step oracle match across X11/Wayland/Chromium, probes=${JSON.stringify(brProbes)}`);
      } finally {
        await page.close();
      }
    }

    // 5b. Mid-flight cruise + ballistic guide screenshot (180 steps)
    {
      const page = await openGravityPage(browser, origin, ["--preset=1", "--launch", "--steps=180", "--guide", "--freeze"]);
      try {
        const res = await page.waitOutput(/gravity: frozen [^\n]+/);
        const br180 = parseTelemetry(res.out, "frozen");
        assertOracle(br180, PRESET1_180_ORACLE, "Browser-180-guide");
        await sleep(300);
        await page.screenshot(join(opts.shotsDir, "gravity-browser-180-guide.png"));
        await page.checkClean("Browser-180-guide");
        console.log("[Browser-180-guide] PASS (exact step-180 oracle match)");
      } finally {
        await page.close();
      }
    }

    // 5c. Trusted input (drag, wheel, arrows, Space burn, repeat suppression, drag-through,
    //     held-release Burn +dv without extra pulse, `?` Help open/close + focus restore) & resize
    {
      const page = await openGravityPage(browser, origin, ["--preset=1", "--launch", "--input-log"]);
      try {
        await page.waitOutput(/gravity: device 1 /);
        const rectRes = await page.waitOutput(/gravity: ui burn_rect=([\d.]+),([\d.]+),([\d.]+),([\d.]+) retro_rect=([\d.]+),([\d.]+),([\d.]+),([\d.]+)/);
        const burnRect = {
          x: Number(rectRes.match[1]), y: Number(rectRes.match[2]),
          w: Number(rectRes.match[3]), h: Number(rectRes.match[4]),
        };
        const burnCx = Math.round(burnRect.x + burnRect.w * 0.5);
        const burnCy = Math.round(burnRect.y + burnRect.h * 0.5);
        await sleep(150);

        // Drag-through from viewport across Burn +dv must NOT engage burn or trigger tap pulse.
        await page.mouse("mouseMoved", 560, burnCy, "none", 0, 0);
        await page.mouse("mousePressed", 560, burnCy, "left", 1, 1);
        await sleep(60);
        await page.mouse("mouseMoved", burnCx, burnCy, "left", 0, 1);
        await sleep(150);
        await page.mouse("mouseReleased", burnCx, burnCy, "left", 1, 0);
        await sleep(120);
        const afterDragThrough = await page.evalJs("window.__gravity.out.join('')");
        assert(!/gravity: input btn=burn/.test(afterDragThrough),
          `drag-through unexpectedly activated Burn +dv:\n${afterDragThrough}`);
        assert(/gravity: input drag /.test(afterDragThrough),
          `expected viewport drag log during drag-through:\n${afterDragThrough}`);

        // Held pointer burn on Burn +dv: engages on press over button, stops immediately on release
        // with pulse=0.00 (no extra TAP_PULSE_SECS appended on release).
        await page.mouse("mouseMoved", burnCx, burnCy, "none", 0, 0);
        await sleep(40);
        await page.mouse("mousePressed", burnCx, burnCy, "left", 1, 1);
        await page.waitOutput(/gravity: input btn=burn held=true/);
        await page.waitOutput(/gravity: input burn mode=1 /);
        await sleep(180);
        await page.mouse("mouseReleased", burnCx, burnCy, "left", 1, 0);
        await page.waitOutput(/gravity: input btn=burn held=false/);
        const afterHeldRelease = await page.waitOutput(/gravity: input btn=burn held=false[\s\S]*gravity: input burn mode=0 pulse=0\.00 /);
        assert(!/gravity: input btn=burn pulse/.test(afterHeldRelease.out),
          `held Burn +dv release unexpectedly added TAP_PULSE_SECS:\n${afterHeldRelease.out}`);

        // Re-focus 3D viewport, then test wheel zoom, arrow orbit, and Space burn.
        await page.mouse("mouseMoved", 860, 420, "none", 0, 0);
        await page.mouse("mousePressed", 860, 420, "left", 1, 1);
        await sleep(50);
        await page.mouse("mouseReleased", 860, 420, "left", 1, 0);
        await sleep(60);

        await page.wheel(860, 420, 0, -120);
        await page.waitOutput(/gravity: input wheel /);

        await page.key("ArrowRight", "ArrowRight", 39, 0, 120);
        await page.waitOutput(/gravity: input arrow /);

        await page.key(" ", "Space", 32, 0, 220);
        await page.waitOutput(/gravity: input burn mode=1 /);

        // OS key-repeat suppression on Enter: 1 initial keyDown + 3 repeats -> exactly 1 launch.
        await page.keyEvent("keyDown", "Enter", "Enter", 13, 0, false);
        await sleep(50);
        await page.keyEvent("keyDown", "Enter", "Enter", 13, 0, true);
        await sleep(40);
        await page.keyEvent("keyDown", "Enter", "Enter", 13, 0, true);
        await sleep(40);
        await page.keyEvent("keyDown", "Enter", "Enter", 13, 0, true);
        await sleep(60);
        await page.keyEvent("keyUp", "Enter", "Enter", 13, 0, false);
        await sleep(80);
        const afterEnterRepeat = await page.evalJs("window.__gravity.out.join('')");
        const enterMatches = afterEnterRepeat.match(/gravity: input key=enter/g) ?? [];
        assert(enterMatches.length === 1,
          `Enter repeat fired ${enterMatches.length} times (expected 1):\n${afterEnterRepeat}`);

        // OS key-repeat suppression on `?` Help sheet toggle: 1 keyDown + 3 repeats -> opened once, not toggled closed.
        await page.keyEvent("keyDown", "?", "Slash", 191, 8, false);
        await page.waitOutput(/gravity: input help=opened-key/);
        await sleep(50);
        await page.keyEvent("keyDown", "?", "Slash", 191, 8, true);
        await sleep(40);
        await page.keyEvent("keyDown", "?", "Slash", 191, 8, true);
        await sleep(40);
        await page.keyEvent("keyDown", "?", "Slash", 191, 8, true);
        await sleep(80);
        await page.keyEvent("keyUp", "?", "Slash", 191, 8, false);
        await sleep(120);
        const afterHelpRepeat = await page.evalJs("window.__gravity.out.join('')");
        const openMatches = afterHelpRepeat.match(/gravity: input help=opened-key/g) ?? [];
        const closeMatches = afterHelpRepeat.match(/gravity: input help=closed-key/g) ?? [];
        assert(openMatches.length === 1 && closeMatches.length === 0,
          `? repeat toggled Help sheet (opened=${openMatches.length}, closed=${closeMatches.length}):\n${afterHelpRepeat}`);
        const helpImg = await page.screenshot(join(opts.shotsDir, "gravity-browser-help.png"));
        const sheetPx = patchMean(helpImg, 1080, 300, 4);
        assert(sheetPx[0] > 18 || sheetPx[1] > 18 || sheetPx[2] > 18, `Help sheet not visible on right: ${sheetPx}`);

        // Close Help sheet via fresh `?` press and verify focus returns to viewport without clicking.
        await page.key("?", "Slash", 191, 8, 60);
        await page.waitOutput(/gravity: input help=closed-key/);
        await sleep(200);
        await page.key("ArrowLeft", "ArrowLeft", 37, 0, 120);
        await page.waitOutput(/gravity: input help=closed-key[\s\S]*gravity: input arrow /);

        // Resize 1280x800 -> 960x640 -> 1280x800
        await page.resize(960, 640);
        await sleep(250);
        const smallShot = await page.screenshot(join(opts.shotsDir, "gravity-browser-resized.png"));
        assert(smallShot.width === 960 && smallShot.height === 640, `resize shot wrong size ${smallShot.width}x${smallShot.height}`);
        await page.resize(1280, 800);
        await sleep(200);
        await page.checkClean("Browser-input+help+resize");
        console.log("[Browser-input+help+resize] PASS (drag-through, held-release, repeat suppression, wheel, arrows, Space burn, ? Help + focus restore, resize)");
      } finally {
        await page.close();
      }
    }

    // 5d. Mid-flight WEBGL_lose_context -> device 2 recovery matching uninterrupted oracle at step 223
    {
      const page = await openGravityPage(browser, origin, ["--preset=1", "--launch", "--steps=80"], 1280, 800, true);
      try {
        const dev1Res = await page.waitOutput(/gravity: device 1 frame=\d+ steps=(\d+) /);
        const dev1Steps = Number(dev1Res.match[1]);
        assert(dev1Steps >= 80 && dev1Steps < 200, `unexpected device 1 step count: ${dev1Steps}`);
        const beforeLoss = await page.screenshot();
        await page.evalJs("window.__lose = window.__testWebgl2.getExtension('WEBGL_lose_context'); window.__lose.loseContext(); true");
        await sleep(250);
        await page.screenshot(join(opts.shotsDir, "gravity-browser-loss-lost.png"));
        await page.evalJs("window.__lose.restoreContext(); true");
        const dev2Res = await page.waitOutput(/gravity: device 2 frame=\d+ steps=(\d+) /);
        const dev2Steps = Number(dev2Res.match[1]);
        assert(dev2Steps >= dev1Steps && dev2Steps < 223,
          `device 2 did not resume mid-flight (dev1Steps=${dev1Steps}, dev2Steps=${dev2Steps})`);
        const settledRes = await page.waitOutput(/gravity: settled [^\n]+/, 30000);
        const settledTel = parseTelemetry(settledRes.out, "settled");
        assert(settledTel.devices === 2, `expected settled telemetry on device 2, got devices=${settledTel.devices}`);
        assertOracle(settledTel, PRESET1_240_ORACLE, "Browser-loss-settled");
        await sleep(200);
        const afterRestore = await page.screenshot(join(opts.shotsDir, "gravity-browser-restored.png"));
        const restoredProbes = probeGravityImage(afterRestore, "Browser-restored");
        const changed = diffCount(beforeLoss, afterRestore, 360, 40, 1240, 760);
        assert(changed > 100, `scene did not continue animating after context restore (changed=${changed} px)`);
        await page.checkClean("Browser-loss-recovery");
        console.log(`[Browser-loss-recovery] PASS (device 2 rebuilt mid-flight at step ${dev2Steps}, settled matches step-223 oracle identically, changed=${changed} px, probes=${JSON.stringify(restoredProbes)})`);
      } finally {
        await page.close();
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

  // Copy key screenshots to swarm shots/ if requested
  if (opts.swarmShots) {
    await mkdir(opts.swarmShots, { recursive: true });
    for (const name of [
      "gravity-x11-240.png",
      "gravity-wayland-240.png",
      "gravity-browser-240.png",
      "gravity-browser-180-guide.png",
      "gravity-browser-help.png",
      "gravity-browser-restored.png",
    ]) {
      await copyFile(join(opts.shotsDir, name), join(opts.swarmShots, name));
    }
    console.log(`[shots] copied 6 key PNGs to ${opts.swarmShots}`);
  }
  console.log("\nGRAVITY_ASSIST_D10_ACCEPTANCE_ALL_PASS");
}

main().catch(err => {
  console.error(`verify-gravity.mjs: ${err?.stack ?? err}`);
  process.exit(1);
});
