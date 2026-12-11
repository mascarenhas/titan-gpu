#!/usr/bin/env node
/**
 * Local Chromium check of the built site (run after `npm run build`):
 *   - serves dist/ with `astro preview` on a free local port
 *   - opens each route below in headless Chromium over the DevTools protocol
 *   - fails on any console error, uncaught exception or failed request
 *   - saves a PNG of each route's first screen (the landing page also in full)
 *   - asks the Pagefind index for `uniform_block`, which must return the `gpu` reference
 *
 *   TITAN_CHROME=/path/to/chrome-headless-shell node scripts/shots.mjs [--out DIR]
 *
 * DIR defaults to .generated/shots. Uses Node built-ins only (fetch, WebSocket).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROUTES = [
  { route: "/", name: "home", full: true },
  { route: "/docs/", name: "docs" },
  { route: "/docs/tutorials/first-viewport/", name: "tutorials-first-viewport" },
  { route: "/docs/reference/gpu/", name: "reference-gpu" },
  { route: "/docs/reference/gpu-cui/", name: "reference-gpu-cui" },
  { route: "/docs/how-to/isometric-lighting/", name: "how-to-isometric-lighting" },
  { route: "/skill/", name: "skill" },
  { route: "/changelog/", name: "changelog" },
];
const SEARCH = { query: "uniform_block", expect: "/docs/reference/gpu/" };
const VIEWPORT = { width: 1280, height: 900 };
const TIMEOUT_MS = 30000;

function parseArgs(argv) {
  const opts = { out: path.join(ROOT, ".generated/shots") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  return opts;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function withTimeout(promise, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${TIMEOUT_MS} ms: ${what}`)), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Resolves with the first stderr/stdout line of `child` matching `re`. */
function waitForLine(child, re, what) {
  return withTimeout(
    new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString("utf8");
        const m = buf.match(re);
        if (m) resolve(m);
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("exit", (code) => reject(new Error(`${what} exited (${code}) before it was ready:\n${buf}`)));
    }),
    what,
  );
}

/** One DevTools protocol connection with request/response and event dispatch. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await withTimeout(
      new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", () => reject(new Error(`WebSocket error: ${url}`)), { once: true });
      }),
      `connect ${url}`,
    );
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.ws.send(JSON.stringify(msg));
    return withTimeout(
      new Promise((resolve, reject) => this.pending.set(id, { resolve, reject })),
      method,
    );
  }

  once(method, sessionId) {
    return withTimeout(
      new Promise((resolve) => {
        const l = (msg) => {
          if (msg.method === method && msg.sessionId === sessionId) {
            this.listeners = this.listeners.filter((x) => x !== l);
            resolve(msg.params);
          }
        };
        this.listeners.push(l);
      }),
      method,
    );
  }
}

async function visit(cdp, base, page, outDir, problems) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const where = page.route;
  const listener = (msg) => {
    if (msg.sessionId !== sessionId) return;
    const p = msg.params;
    if (msg.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "assert")) {
      problems.push(`${where}: console.${p.type}: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    } else if (msg.method === "Runtime.exceptionThrown") {
      problems.push(`${where}: uncaught: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
    } else if (msg.method === "Log.entryAdded" && p.entry.level === "error") {
      problems.push(`${where}: ${p.entry.source}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ""}`);
    } else if (msg.method === "Network.loadingFailed" && !p.canceled) {
      problems.push(`${where}: request failed: ${p.errorText}`);
    } else if (msg.method === "Network.responseReceived" && p.response.status >= 400) {
      problems.push(`${where}: HTTP ${p.response.status}: ${p.response.url}`);
    }
  };
  cdp.listeners.push(listener);
  for (const domain of ["Page", "Runtime", "Log", "Network"]) await cdp.send(`${domain}.enable`, {}, sessionId);
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = cdp.once("Page.loadEventFired", sessionId);
  await cdp.send("Page.navigate", { url: `${base}${page.route}` }, sessionId);
  await loaded;
  // Switch lazy images to eager so full-page screenshots render below-the-fold
  // shots and img.decode() does not hang in full Chromium headless.
  await cdp.send(
    "Runtime.evaluate",
    {
      expression:
        "Promise.all([document.fonts.ready, ...[...document.images].map((i) => { if (i.loading === 'lazy') i.loading = 'eager'; return i.decode().catch(() => {}); })]).then(() => true)",
      awaitPromise: true,
    },
    sessionId,
  );
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
  fs.writeFileSync(path.join(outDir, `site-${page.name}.png`), Buffer.from(shot.data, "base64"));
  if (page.full) {
    const full = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId);
    fs.writeFileSync(path.join(outDir, `site-${page.name}-full.png`), Buffer.from(full.data, "base64"));
  }
  let search = null;
  if (page.route === "/") {
    const res = await cdp.send(
      "Runtime.evaluate",
      {
        expression: `(async () => {
          const pagefind = await import("/pagefind/pagefind.js");
          const found = await pagefind.search(${JSON.stringify(SEARCH.query)});
          const data = await Promise.all(found.results.slice(0, 10).map((r) => r.data()));
          return data.map((d) => d.url);
        })()`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
    );
    if (res.exceptionDetails) {
      problems.push(`${where}: Pagefind query failed: ${res.exceptionDetails.exception?.description}`);
    } else {
      search = res.result.value;
    }
  }
  cdp.listeners = cdp.listeners.filter((x) => x !== listener);
  await cdp.send("Target.closeTarget", { targetId });
  return search;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chrome = process.env.TITAN_CHROME;
  if (!chrome || !fs.existsSync(chrome)) throw new Error("Set TITAN_CHROME to a Chromium or chrome-headless-shell executable");
  if (!fs.existsSync(path.join(ROOT, "dist/index.html"))) throw new Error("Run `npm run build` first (dist/index.html is missing)");
  fs.mkdirSync(opts.out, { recursive: true });

  const port = await freePort();
  // `--ignore-lock` keeps the server in this child: when Astro detects an agent environment it
  // otherwise relaunches `preview` as a detached background server that outlives `stop()`.
  const preview = spawn(
    process.execPath,
    [astroBin(), "preview", "--ignore-lock", "--host", "127.0.0.1", "--port", String(port)],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "titan-gpu-shots-"));
  let browser = null;
  try {
    await waitForLine(preview, new RegExp(`127\\.0\\.0\\.1:${port}`), "astro preview");
    browser = spawn(
      chrome,
      [
        "--headless",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        `--user-data-dir=${profile}`,
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const [, wsUrl] = await waitForLine(browser, /DevTools listening on (ws:\/\/\S+)/, "Chromium");
    const cdp = await Cdp.connect(wsUrl);
    const base = `http://127.0.0.1:${port}`;
    const problems = [];
    let search = null;
    for (const page of ROUTES) {
      const found = await visit(cdp, base, page, opts.out, problems);
      if (found) search = found;
      console.log(`[shots] ${page.route} -> ${path.join(opts.out, `site-${page.name}.png`)}`);
    }
    if (search) {
      const rank = search.indexOf(SEARCH.expect);
      console.log(`[shots] Pagefind "${SEARCH.query}": ${search.length} result(s); ${SEARCH.expect} at rank ${rank + 1}`);
      if (rank < 0) problems.push(`Pagefind "${SEARCH.query}" did not return ${SEARCH.expect} (got ${search.join(", ")})`);
    }
    await cdp.send("Browser.close", {}).catch(() => {});
    cdp.ws.close();
    if (problems.length > 0) {
      console.error(`\n[shots] FAILED with ${problems.length} problem(s):`);
      for (const p of problems) console.error("  - " + p);
      process.exitCode = 1;
      return;
    }
    console.log(`[shots] PASS — ${ROUTES.length} routes, 0 console errors.`);
  } finally {
    await stop(browser);
    await stop(preview);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/** The installed Astro CLI entry point, from its package.json `bin`. */
function astroBin() {
  const dir = path.join(ROOT, "node_modules/astro");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  return path.join(dir, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.astro);
}

/** Kills `child` and waits until it has exited, so its files can be removed. */
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 3000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

main().catch((err) => {
  console.error("[shots] ERROR:", err.message || err);
  process.exit(1);
});
