// Headless Chromium 156 captures of the browser build (build/browser/www), through titan-cui's
// CDP harness (titan-cui tests/browser/harness.mjs; SwiftShader WebGL2):
//   node tools/capture-browser.mjs SHOTS_DIR [scene]...
// Scenes (name: program arguments, frame to capture at):
//   hall, patrol, close, overview, debug, cutaway, library   like tools/capture-native.sh
//   input    trusted pointer, wheel and key events: click to walk, D held, wheel zoom, drag pan
//   loss     WEBGL_lose_context lose -> restore: the scene must come back on a new device
// Fails (exit 1) on a page error, an error console message, or a failed program.
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const cuiRoot = process.env.CUI_ROOT || resolve(here, "../../../titan-cui");
const harnessPath = process.env.CUI_HARNESS || join(cuiRoot, "tests/browser/harness.mjs");
const { Harness } = await import(pathToFileURL(harnessPath).href);
const [shots, ...wanted] = process.argv.slice(2);
const SCENES = {
  hall: { args: [], frame: 60 },
  patrol: { args: ["--patrol"], frame: 330 },
  close: { args: ["--zoom=2.5", "--at=13.8,10"], frame: 60 },
  overview: { args: ["--zoom=0.4", "--free"], frame: 30 },
  debug: { args: ["--zoom=0.55", "--free", "--debug"], frame: 30 },
  cutaway: { args: ["--zoom=1.8", "--at=5.2,21"], frame: 40 },
  library: { args: ["--zoom=1.3", "--at=15.2,6.4"], frame: 40 },
  input: { args: ["--input-log"], frame: 0 },
  loss: { args: [], frame: 0 },
};
const W = 1280, H = 800;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const h = await Harness.start({ root: join(here, "build/browser/www"), chrome: process.env.TITAN_CHROME, width: W, height: H });
let failed = false;
try {
  console.log(`browser: ${(await h.cdp.send("Browser.getVersion")).product}`);
  for (const name of wanted.length ? wanted : Object.keys(SCENES)) {
    const scene = SCENES[name];
    const frames = scene.frame > 0 ? [`--freeze=${scene.frame}`] : [];
    const page = await h.open("index.html", { args: [...scene.args, ...frames] }, { width: W, height: H, dpr: 1 });
    const out = () => page.eval("window.__cui.out.join('')");
    try {
      await page.waitOutput(/dungeon: device 1 at frame \d+: [^\n]*\n/, 60000);
      if (scene.frame > 0) {
        // --freeze=N: fixed steps, then time stops at frame N while the app keeps drawing.
        await page.waitOutput(/dungeon: frozen at frame \d+\n/, 120000);
        await sleep(400);
      } else if (name === "input") {
        await page.waitOutput(/dungeon: frame 60 /, 60000);
        await page.click(770, 415);                              // walk to the tile right of the explorer
        await page.waitOutput(/dungeon: input click at [^\n]* -> walk ok/, 10000);
        await sleep(1500);
        await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "d", code: "KeyD", text: "d", windowsVirtualKeyCode: 68 });
        await sleep(1000);
        await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "d", code: "KeyD", windowsVirtualKeyCode: 68 });
        await page.waitOutput(/dungeon: input keys=\(0,0\)/, 10000);
        await page.mouse("mouseMoved", 900, 450, "none", 0, 0);
        for (let i = 0; i < 3; i++) { await page.wheel(900, 450, 0, -100); await sleep(80); }
        await page.waitOutput(/dungeon: input wheel=[^\n]*\n(?:[^\n]*\n)*dungeon: input wheel=[^\n]*\n(?:[^\n]*\n)*dungeon: input wheel=/, 10000);
        await page.mouse("mouseMoved", 900, 450, "none", 0, 0);
        await page.mouse("mousePressed", 900, 450, "left", 1, 1);
        for (const [x, y] of [[850, 420], [780, 380], [700, 350]]) { await sleep(80); await page.mouse("mouseMoved", x, y, "left", 0, 1); }
        await sleep(80);
        await page.mouse("mouseReleased", 700, 350, "left", 1, 0);
        await page.waitOutput(/dungeon: input drag \(camera now free\)/, 10000);
        await sleep(800);
      } else if (name === "loss") {
        await page.waitOutput(/dungeon: frame 60 /, 60000);
        await page.eval("window.__ext = document.querySelector('#stage canvas').getContext('webgl2').getExtension('WEBGL_lose_context'), window.__ext.loseContext(), true");
        await sleep(500);
        await page.screenshot(join(shots, "browser-loss-lost.png"));
        await page.eval("window.__ext.restoreContext(), true");
        await page.waitOutput(/dungeon: device 2 at frame \d+[^\n]*\n(?:[^\n]*\n)*dungeon: frame \d+ /, 60000);
        await sleep(300);
      }
      const png = await page.screenshot(join(shots, `browser-${name}.png`));
      const text = await out();
      const lines = text.split("\n").filter(l => /^dungeon: (device|frame|input|atlas)/.test(l));
      console.log(`[${name}] ${lines.slice(0, 3).concat(lines.slice(-4)).join("\n  ")}`);
      const px = (x, y) => Array.from(png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3));
      console.log(`[${name}] ${png.width}x${png.height} center=${px(png.width >> 1, png.height >> 1)} status=${await page.eval("window.__cui.status")}`);
      const bad = page.console.filter(m => m.level === "error");
      if (page.errors.length || bad.length) { failed = true; console.log(`[${name}] page errors:`, page.errors, bad); }
      if ((await page.eval("window.__cui.status")) === "failed") { failed = true; console.log(await page.eval("window.__cui.failure")); }
    } catch (e) {
      failed = true;
      console.log(`[${name}] FAILED: ${e.message}`);
      console.log(await page.eval("JSON.stringify({ s: window.__cui?.status, f: window.__cui?.failure, e: window.__cui?.err })"));
      console.log(page.errors, page.console);
    } finally {
      await page.close();
    }
  }
} finally {
  await h.close();
}
process.exit(failed ? 1 : 0);
