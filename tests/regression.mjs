#!/usr/bin/env node
// Sub Everything — Full MV3 Regression Test Suite (16 tests)
// Locks in: CWS manifest/policy hygiene (incl. all_frames), MV3 service worker, Popup UX,
// 0-DOM non-video guard, Shadow DOM FAB/hide, WebVTT + expectedOutputs + [/]/R shortcuts,
// Live DOM fallback, Options + Offscreen CSP, 7-Platform Adapter Matrix, Study Mode,
// Auto-Merge + Glossary Masking + 1-click Keep Term, Click-to-Pick Selector, Document PiP,
// Transcript/Anki Export + Options Selector Remove, and CJK Auto-Merge + Japanese Segmenter.
//
// Usage:
//   npm run test:regression   (rebuilds dist/ + runs full suite)
//   node tests/regression.mjs [--headed]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "dist");
const HEADED = process.argv.includes("--headed");
const require = createRequire(import.meta.url);

function resolvePlaywright() {
  const roots = [
    path.join(os.homedir(), "Documents/projects/Personals/e2e"),
    path.join(os.homedir(), "Documents/projects/Personals/jev-browser"),
  ];
  for (const pkg of ["playwright", "playwright-core"]) {
    try { return require(pkg); } catch { /* continue */ }
  }
  for (const root of roots) {
    for (const rel of ["node_modules/playwright", "node_modules/playwright-core"]) {
      const full = path.join(root, rel);
      if (fs.existsSync(full)) return require(full);
    }
    const pnpmDir = path.join(root, "node_modules", ".pnpm");
    if (fs.existsSync(pnpmDir)) {
      const entries = fs.readdirSync(pnpmDir).filter((d) => /^playwright(?:-core)?@/.test(d)).sort().reverse();
      for (const d of entries) {
        for (const sub of ["playwright", "playwright-core"]) {
          const full = path.join(pnpmDir, d, "node_modules", sub);
          if (fs.existsSync(full)) return require(full);
        }
      }
    }
  }
  throw new Error("Playwright not found on this machine.");
}

function startFixtureServer() {
  const vtt = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:05.000",
    "<i>Welcome</i> to React 19",
    "",
    "00:00:05.000 --> 00:00:10.000",
    "Let us inspect Server Components",
    "",
  ].join("\n");

  const vttFrag = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:02.000",
    "If you use React",
    "",
    "00:00:02.100 --> 00:00:04.200",
    "with useState and API calls for Tanjiro.",
    "",
  ].join("\n");

  const vttJa = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:01.500",
    "これはテスト",
    "",
    "00:00:01.600 --> 00:00:03.200",
    "です。",
    "",
  ].join("\n");

  const ytJson3 = JSON.stringify({
    events: [
      { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "All code is" }] },
      { tStartMs: 2100, dDurationMs: 2200, segs: [{ utf8: "slop until tested." }] },
      { tStartMs: 8000, dDurationMs: 3000, segs: [{ utf8: "Second look-ahead sentence." }] },
    ],
  });
  const ttmlSample = `<?xml version="1.0" encoding="utf-8"?><tt xml:lang="en" ttp:tickRate="10000000"><body><div><p begin="10000000t" end="40000000t">Netflix tick cue</p></div></body></tt>`;

  const pages = {
    "/no-video": `<!doctype html><html><head><meta charset="utf-8"><title>Catalog Page</title></head><body><h1>Course List</h1><p>No video here.</p></body></html>`,
    "/video-vtt": `<!doctype html><html><head><meta charset="utf-8"><title>React 19 | Udemy</title></head><body>
      <div data-purpose="video-player" style="width:800px;height:450px;background:#111">
        <video id="v" style="width:800px;height:450px">
          <track kind="subtitles" srclang="en" label="English" src="/sub.vtt">
        </video>
      </div>
    </body></html>`,
    "/video-frag": `<!doctype html><html><head><meta charset="utf-8"><title>Hooks Deep Dive | Udemy</title></head><body>
      <div data-purpose="video-player" style="width:800px;height:450px;background:#111">
        <video id="v" style="width:800px;height:450px">
          <track kind="subtitles" srclang="en" label="English" src="/frag.vtt">
        </video>
      </div>
    </body></html>`,
    "/video-ja": `<!doctype html><html><head><meta charset="utf-8"><title>Japanese Lesson</title></head><body>
      <div data-purpose="video-player" style="width:800px;height:450px;background:#111">
        <video id="v" style="width:800px;height:450px">
          <track kind="subtitles" srclang="ja" label="Japanese" src="/ja.vtt">
        </video>
      </div>
    </body></html>`,
    "/video-live-dom": `<!doctype html><html><head><meta charset="utf-8"><title>Live Lecture</title></head><body>
      <div data-purpose="video-player" style="width:800px;height:450px;background:#111;position:relative">
        <video id="v" style="width:800px;height:450px"></video>
        <div class="caption-line">Hello world from live captions</div>
      </div>
    </body></html>`,
  };

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/sub.vtt") {
        res.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8" });
        return res.end(vtt);
      }
      if (req.url === "/frag.vtt") {
        res.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8" });
        return res.end(vttFrag);
      }
      if (req.url === "/ja.vtt") {
        res.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8" });
        return res.end(vttJa);
      }
      if (req.url.startsWith("/api/timedtext")) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(ytJson3);
      }
      if (req.url === "/subs.ttml") {
        res.writeHead(200, { "Content-Type": "application/ttml+xml; charset=utf-8" });
        return res.end(ttmlSample);
      }
      const html = pages[req.url] || pages["/no-video"];
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function runTest(name, fn, results) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  PASS  ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, err });
    console.error(`  FAIL  ${name} (${Date.now() - t0}ms)\n        ${err?.stack || err}`);
  }
}

async function main() {
  assert.ok(fs.existsSync(path.join(EXT_DIR, "manifest.json")), "dist/manifest.json missing — run `npm run build` first.");

  const { chromium } = resolvePlaywright();
  const { server, baseUrl } = await startFixtureServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-everything-reg-"));
  const results = [];
  let context = null;

  console.log(`Running Sub Everything Regression Suite (${HEADED ? "headed" : "headless=new"})...`);
  try {
    await runTest("1. Static CWS Policy & Bundle Integrity (dist/manifest.json, locales, icons, wasm)", async () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
      assert.equal(manifest.manifest_version, 3);
      assert.ok(!manifest.permissions.includes("scripting"), "Unused `scripting` permission violates CWS policy");
      assert.ok(!manifest.host_permissions, "Redundant `host_permissions` triggers CWS In-Depth Review");
      assert.match(manifest.content_security_policy?.extension_pages || "", /wasm-unsafe-eval/);

      for (const size of [16, 32, 48, 128]) {
        assert.ok(fs.existsSync(path.join(EXT_DIR, "icons", `icon-${size}.png`)), `Missing icon-${size}.png`);
      }
      for (const loc of ["en", "vi"]) {
        JSON.parse(fs.readFileSync(path.join(EXT_DIR, "_locales", loc, "messages.json"), "utf8"));
      }
      assert.ok(fs.existsSync(path.join(EXT_DIR, "offscreen", "offscreen.bundle.js")), "Missing offscreen.bundle.js");
      const wasmFiles = fs.readdirSync(path.join(EXT_DIR, "wasm")).filter((f) => f.endsWith(".wasm"));
      assert.ok(wasmFiles.length > 0, "Expected local .wasm assets in dist/wasm/");
    }, results);

    const launchArgs = [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
    ];
    if (!HEADED) launchArgs.unshift("--headless=new");

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: launchArgs,
    });

    let extensionId = "";

    await runTest("2. MV3 Service Worker registers cleanly", async () => {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 8000 });
      const m = /^chrome-extension:\/\/([a-z]{32})\//.exec(sw.url());
      assert.ok(m, `Expected chrome-extension:// URL, got ${sw.url()}`);
      extensionId = m[1];
    }, results);

    await runTest("3. Popup UI, 0-scroll notes guard & uncommitted Qwen pending flow", async () => {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);

      for (const sel of ["#btn-toggle", "#select-source", "#select-target", "#engine-select", "#btn-settings"]) {
        assert.equal(await page.locator(sel).isVisible(), true, `Expected ${sel} visible`);
      }
      assert.equal(await page.locator("#notes-row").isVisible(), false, "Notes row should hide when 0 saved lines");
      assert.equal(await page.locator("#engine-select option").count(), 3);

      // Selecting Qwen when not downloaded shows download confirmation without committing broken state
      await page.selectOption("#engine-select", "qwen");
      assert.equal(await page.locator("#engine-actions").isVisible(), true, "Qwen download action bar should appear");
      await page.click("#engine-cancel");
      assert.equal(await page.locator("#engine-actions").isVisible(), false, "Cancel should restore active engine");
      assert.deepEqual(errors, [], `Popup pageerrors: ${errors.join("; ")}`);
      await page.close();
    }, results);

    await runTest("4. Non-video page stays 100% invisible (0 Shadow DOM nodes)", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/no-video`, { waitUntil: "networkidle" });
      await page.waitForTimeout(300);
      const count = await page.evaluate(() => document.querySelectorAll("[data-sub-everything-host]").length);
      assert.equal(count, 0);
      await page.close();
    }, results);

    await runTest("5. Video page auto-mounts Shadow DOM FAB + prompt card + Hide on site", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.waitForTimeout(450);

      const res = await page.evaluate(async () => {
        const sr = document.querySelector("[data-sub-everything-host]")?.shadowRoot;
        if (!sr) return { mounted: false };
        const fabVisible = sr.getElementById("fab-wrap").classList.contains("is-visible");
        sr.getElementById("fab").click();
        const cardOpen = sr.getElementById("prompt-card").classList.contains("is-open");
        sr.getElementById("prompt-dismiss").click();
        await new Promise((r) => setTimeout(r, 100));
        return {
          mounted: true,
          fabVisible,
          cardOpen,
          fabVisibleAfterDismiss: sr.getElementById("fab-wrap").classList.contains("is-visible"),
        };
      });
      assert.equal(res.mounted, true);
      assert.equal(res.fabVisible, true);
      assert.equal(res.cardOpen, true);
      assert.equal(res.fabVisibleAfterDismiss, false);
      await page.close();
    }, results);

    await runTest("6. WebVTT + Gemini Nano expectedOutputs contract + segmented cue + [/]/R shortcuts + Save", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((n) => n.remove());
        delete window.__subEverythingLoaded;
        const v = document.getElementById("v");
        let t = 2;
        Object.defineProperty(v, "currentTime", { get: () => t, set: (x) => { t = x; }, configurable: true });
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "nano", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(p) { Object.assign(store, p); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        window.__mockStore = store;
        window.__nanoCalls = [];
        const ATTESTED = new Set(["de", "en", "es", "fr", "ja"]);
        self.LanguageModel = {
          async availability(opts) {
            window.__nanoCalls.push({ fn: "availability", opts });
            const lang = opts?.expectedOutputs?.[0]?.languages?.[0];
            if (!ATTESTED.has(lang)) throw new Error(`Missing or invalid expectedOutputs: ${JSON.stringify(opts)}`);
            return "available";
          },
          async create(opts) {
            window.__nanoCalls.push({ fn: "create", opts });
            const lang = opts?.expectedOutputs?.[0]?.languages?.[0];
            if (!ATTESTED.has(lang)) throw new Error(`Missing or invalid expectedOutputs: ${JSON.stringify(opts)}`);
            return {
              async prompt(p) {
                return p.split("\n").filter((l) => /^\[\d+\]/.test(l)).map((l) => l.replace(/^(\[\d+\])\s*(.+)$/, "$1 [VI] $2")).join("\n");
              },
              destroy() {},
            };
          },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(250);

      const res = await page.evaluate(async () => {
        const sr = document.querySelector("[data-sub-everything-host]").shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 60));
        }
        const src1 = sr.getElementById("sub-src").textContent;
        const tr1 = sr.getElementById("sub-tr").textContent;
        const engine1 = sr.getElementById("hud-engine").textContent;

        const v = document.getElementById("v");
        v.textTracks[0].addCue(new VTTCue(10, 15, "Streaming <b>segmented</b> VTT"));
        v.currentTime = 12;
        v.dispatchEvent(new Event("timeupdate"));
        await new Promise((r) => setTimeout(r, 150));
        const src2 = sr.getElementById("sub-src").textContent;
        const tr2 = sr.getElementById("sub-tr").textContent;

        sr.getElementById("hud-save").click();
        await new Promise((r) => setTimeout(r, 50));

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true }));
        const timeAfterPrev = v.currentTime;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true }));
        const timeAfterNext = v.currentTime;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
        const timeAfterRepeat = v.currentTime;

        sr.getElementById("hud-close").click();
        return {
          engine1,
          src1,
          tr1,
          src2,
          tr2,
          timeAfterPrev,
          timeAfterNext,
          timeAfterRepeat,
          nanoCallsCount: window.__nanoCalls.length,
          savedNotesCount: window.__mockStore.savedNotes.length,
          hudVisibleAfterClose: sr.getElementById("hud").classList.contains("is-visible"),
        };
      });

      assert.match(res.engine1, /Gemini Nano/);
      assert.ok(res.nanoCallsCount >= 2, "Expected LanguageModel availability + create with expectedOutputs");
      assert.equal(res.src1, "Welcome to React 19");
      assert.equal(res.tr1, "[VI] Welcome to React 19");
      assert.equal(res.src2, "Streaming segmented VTT");
      assert.equal(res.tr2, "[VI] Streaming segmented VTT");
      assert.ok(res.timeAfterPrev < 10, `Expected [ to jump back (<10s), got ${res.timeAfterPrev}`);
      assert.ok(res.timeAfterNext >= 10, `Expected ] to jump forward (>=10s), got ${res.timeAfterNext}`);
      assert.ok(res.timeAfterRepeat >= 10 && res.timeAfterRepeat < 11, `Expected R to repeat cue start (~10s), got ${res.timeAfterRepeat}`);
      assert.equal(res.savedNotesCount, 1);
      assert.equal(res.hudVisibleAfterClose, false);
      await page.close();
    }, results);

    await runTest("7. Live DOM fallback auto-selects fast Translator for vi (no Nano lag/warning)", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-live-dom`, { waitUntil: "networkidle" });
      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((n) => n.remove());
        delete window.__subEverythingLoaded;
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "auto", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(p) { Object.assign(store, p); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[TR-VI] " + t; }, destroy() {} }; },
        };
        self.LanguageModel = {
          async availability() { throw new Error("Should not call LanguageModel first in auto+vi live mode"); },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const sr = document.querySelector("[data-sub-everything-host]").shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[TR-VI]")) {
          await new Promise((r) => setTimeout(r, 60));
        }
        const first = {
          engine: sr.getElementById("hud-engine").textContent,
          src: sr.getElementById("sub-src").textContent,
          tr: sr.getElementById("sub-tr").textContent,
        };
        // Mutate live caption DOM and verify MutationObserver updates translation
        document.querySelector(".caption-line").textContent = "Second live caption sentence";
        const deadline2 = Date.now() + 1500;
        while (Date.now() < deadline2 && !sr.getElementById("sub-tr").textContent.includes("Second")) {
          await new Promise((r) => setTimeout(r, 60));
        }
        return { first, secondTr: sr.getElementById("sub-tr").textContent };
      });

      assert.equal(res.first.engine, "Translator · Live");
      assert.equal(res.first.tr, "[TR-VI] Hello world from live captions");
      assert.equal(res.secondTr, "[TR-VI] Second live caption sentence");
      await page.close();
    }, results);

    await runTest("8. Options page & Offscreen AI runtime load with 0 CSP/JS errors", async () => {
      const optPage = await context.newPage();
      const optErrors = [];
      optPage.on("pageerror", (e) => optErrors.push(e.message));
      await optPage.goto(`chrome-extension://${extensionId}/options/options.html`);
      assert.equal(await optPage.locator("#auto-empty").isVisible(), true);
      assert.deepEqual(optErrors, [], `Options pageerrors: ${optErrors.join("; ")}`);
      await optPage.close();

      const offPage = await context.newPage();
      const offErrors = [];
      offPage.on("pageerror", (e) => offErrors.push(e.message));
      await offPage.goto(`chrome-extension://${extensionId}/offscreen/offscreen.html`, { waitUntil: "networkidle" });
      await offPage.waitForTimeout(300);
      const workletRes = await offPage.evaluate(async () => {
        try {
          const ac = new AudioContext();
          await ac.audioWorklet.addModule(chrome.runtime.getURL("offscreen/pcm-worklet.js"));
          const node = new AudioWorkletNode(ac, "pcm-capture-processor", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
          node.port.close();
          await ac.close();
          return { ok: true };
        } catch (e) {
          return { ok: false, error: String(e?.message || e) };
        }
      });
      assert.equal(workletRes.ok, true, `Offscreen AudioWorkletNode failed: ${workletRes.error}`);
      assert.deepEqual(offErrors, [], `Offscreen CSP/bundle errors: ${offErrors.join("; ")}`);
      await offPage.close();
    }, results);

    await runTest("9. 7-Platform Adapter Matrix (YouTube, Udemy, Coursera, Netflix, Prime, Vimeo, Video.js)", async () => {
      const PLATFORMS = [
        {
          site: "youtube",
          html: `<div id="movie_player" style="width:800px;height:450px;position:relative"><video class="html5-main-video" style="width:800px;height:450px"></video><div class="ytp-caption-window-container"><span class="ytp-caption-segment">YouTube live line</span></div></div>`,
          updateSel: ".ytp-caption-segment",
        },
        {
          site: "udemy",
          html: `<div data-purpose="video-player" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><div data-purpose="captions-cue-text">Udemy lecture line</div></div>`,
          updateSel: '[data-purpose="captions-cue-text"]',
        },
        {
          site: "coursera",
          html: `<div class="video-js" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><span data-testid="caption-text">Coursera lecture line</span></div>`,
          updateSel: '[data-testid="caption-text"]',
        },
        {
          site: "netflix",
          html: `<div class="watch-video--player-view" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><div class="player-timedtext"><div class="player-timedtext-text-container">Netflix dialogue line</div></div></div>`,
          updateSel: ".player-timedtext-text-container",
        },
        {
          site: "primevideo",
          html: `<div class="webPlayerSDKContainer" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><div class="atvwebplayersdk-captions-overlay"><span class="atvwebplayersdk-captions-text">Prime Video line</span></div></div>`,
          updateSel: ".atvwebplayersdk-captions-text",
        },
        {
          site: "vimeo",
          html: `<div class="vp-player-inner" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><div class="vp-captions"><span>Vimeo showcase line</span></div></div>`,
          updateSel: ".vp-captions span",
        },
        {
          site: "videojs",
          html: `<div class="video-js" style="width:800px;height:450px;position:relative"><video style="width:800px;height:450px"></video><div class="vjs-text-track-display"><div class="vjs-text-track-cue">edX FrontendMasters line</div></div></div>`,
          updateSel: ".vjs-text-track-cue",
        },
      ];

      const page = await context.newPage();
      for (const p of PLATFORMS) {
        await page.goto(`${baseUrl}/no-video`, { waitUntil: "domcontentloaded" });
        await page.evaluate(({ site, html }) => {
          document.body.innerHTML = html;
          delete window.__subEverythingLoaded;
          window.__subEverythingForceSite = site;
          const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "auto", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
          window.chrome = {
            storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
            runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
            i18n: { getUILanguage: () => "vi" },
          };
          self.Translator = {
            async availability() { return "available"; },
            async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
          };
        }, p);
        await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
        await page.waitForTimeout(150);

        const out = await page.evaluate(async (sel) => {
          const sr = document.querySelector("[data-sub-everything-host]")?.shadowRoot;
          if (!sr) return { mounted: false };
          sr.getElementById("fab").click();
          const hasCCPrompt = sr.getElementById("prompt-title").textContent === "Enable bilingual subtitles?";
          sr.getElementById("prompt-cta").click();
          const deadline = Date.now() + 1500;
          while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
            await new Promise((r) => setTimeout(r, 50));
          }
          const tr1 = sr.getElementById("sub-tr").textContent;
          document.querySelector(sel).textContent = "Updated next sentence";
          const deadline2 = Date.now() + 1200;
          while (Date.now() < deadline2 && !sr.getElementById("sub-tr").textContent.includes("Updated")) {
            await new Promise((r) => setTimeout(r, 50));
          }
          return { mounted: true, hasCCPrompt, tr1, tr2: sr.getElementById("sub-tr").textContent };
        }, p.updateSel);

        assert.equal(out.mounted, true, `[${p.site}] Shadow DOM host failed to mount`);
        assert.equal(out.hasCCPrompt, true, `[${p.site}] Failed to detect captions`);
        assert.match(out.tr1, /^\[VI\] /, `[${p.site}] Initial caption not translated: ${out.tr1}`);
        assert.equal(out.tr2, "[VI] Updated next sentence", `[${p.site}] Live DOM update missed`);
      }
      await page.close();
    }, results);

    await runTest("10. Study Mode: Blur-until-Pause, Click-to-Lookup + Save Word, Auto-pause & A/S/D shortcuts", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const video = document.getElementById("v");
        let fakePaused = false;
        let fakeTime = 1.0;
        window.__fakeVideoState = { get paused() { return fakePaused; }, set paused(v) { fakePaused = v; }, get time() { return fakeTime; }, set time(v) { fakeTime = v; } };
        Object.defineProperty(video, "paused", { get: () => fakePaused, configurable: true });
        Object.defineProperty(video, "currentTime", {
          get: () => fakeTime,
          set: (v) => { fakeTime = Number(v); },
          configurable: true,
        });
        video.pause = () => { fakePaused = true; video.dispatchEvent(new Event("pause")); };
        video.play = async () => { fakePaused = false; video.dispatchEvent(new Event("play")); };

        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "auto", studyMode: false, autoPause: false, autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.__studyStore = store;
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const video = document.getElementById("v");
        const sr = document.querySelector("[data-sub-everything-host]")?.shadowRoot;
        if (!sr) return { mounted: false };

        // Enable subtitles
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitUntil = async (fn, timeout = 2000) => {
          const end = Date.now() + timeout;
          while (Date.now() < end) {
            if (fn()) return true;
            await wait(40);
          }
          return false;
        };

        await waitUntil(() => sr.getElementById("sub-tr").textContent.includes("[VI]"));

        // 1. Toggle Study Mode ON
        sr.getElementById("hud-study").click();
        await wait(80);
        const overlay = sr.getElementById("sub-overlay");
        const studyOn = overlay.classList.contains("is-study");
        const autoPauseVisible = !sr.getElementById("hud-autopause").classList.contains("is-hidden");
        const blurredWhilePlaying = getComputedStyle(sr.getElementById("sub-tr")).filter.includes("blur");

        // Pausing clears blur (wait past 140ms CSS filter transition)
        video.pause();
        await wait(220);
        const clearWhenPaused = overlay.classList.contains("is-paused") && !getComputedStyle(sr.getElementById("sub-tr")).filter.includes("blur");
        await video.play();
        await wait(220);

        // 2. Click-to-Lookup word
        const words = Array.from(sr.querySelectorAll(".se-word"));
        const wordCount = words.length;
        const targetWord = words.find((w) => w.textContent === "Welcome") || words[0];
        targetWord.click();
        await waitUntil(() => sr.getElementById("word-pop-tr").textContent.includes("[VI]"));
        const popOpen = sr.getElementById("word-pop").classList.contains("is-open");
        const pausedOnLookup = window.__fakeVideoState.paused === true;
        const lookupTr = sr.getElementById("word-pop-tr").textContent;

        // Save word
        sr.getElementById("word-pop-save").click();
        await wait(80);
        const savedLabel = sr.getElementById("word-pop-save").textContent;

        // Close lookup -> resumes playback
        sr.getElementById("word-pop-close").click();
        await wait(50);
        const popClosed = !sr.getElementById("word-pop").classList.contains("is-open");
        const resumedAfterClose = window.__fakeVideoState.paused === false;

        // 3. Auto-pause near end of cue 1 (end = 5.0)
        sr.getElementById("hud-autopause").click();
        await wait(40);
        window.__fakeVideoState.time = 4.92;
        video.dispatchEvent(new Event("timeupdate"));
        await wait(40);
        const autoPausedAtCueEnd = window.__fakeVideoState.paused === true;

        // 4. Shortcuts: D -> cue 2 (>= 5.0), A -> cue 1 (< 5.0), S -> repeat & play
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
        const timeAfterD = window.__fakeVideoState.time;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
        const timeAfterA = window.__fakeVideoState.time;
        window.__fakeVideoState.paused = true;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
        await wait(30);
        const playedAfterS = window.__fakeVideoState.paused === false;

        // Input guard: typing 'd' inside an <input> must NOT seek video
        const inp = document.createElement("input");
        document.body.appendChild(inp);
        inp.focus();
        const timeBeforeInputD = window.__fakeVideoState.time;
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
        const inputIgnored = window.__fakeVideoState.time === timeBeforeInputD;

        return {
          mounted: true,
          studyOn,
          autoPauseVisible,
          blurredWhilePlaying,
          clearWhenPaused,
          wordCount,
          popOpen,
          pausedOnLookup,
          lookupTr,
          savedLabel,
          popClosed,
          resumedAfterClose,
          autoPausedAtCueEnd,
          timeAfterD,
          timeAfterA,
          playedAfterS,
          inputIgnored,
        };
      });

      assert.equal(res.mounted, true);
      assert.equal(res.studyOn, true, "Study Mode class not applied");
      assert.equal(res.autoPauseVisible, true, "Auto-pause HUD toggle should appear in Study Mode");
      assert.equal(res.blurredWhilePlaying, true, "Translation should blur while playing in Study Mode");
      assert.equal(res.clearWhenPaused, true, "Translation should unblur when paused");
      assert.ok(res.wordCount >= 3, `Expected segmented words, got ${res.wordCount}`);
      assert.equal(res.popOpen, true, "Word lookup popover failed to open");
      assert.equal(res.pausedOnLookup, true, "Video should auto-pause on word click");
      assert.match(res.lookupTr, /^\[VI\] /, `Unexpected lookup translation: ${res.lookupTr}`);
      assert.equal(res.savedLabel, "Saved ✓");
      assert.equal(res.popClosed, true);
      assert.equal(res.resumedAfterClose, true, "Video should resume after closing word lookup");
      assert.equal(res.autoPausedAtCueEnd, true, "Auto-pause should pause near cue end");
      assert.ok(res.timeAfterD >= 5.0, `Expected D to jump to cue 2 (>=5s), got ${res.timeAfterD}`);
      assert.ok(res.timeAfterA < 1.0, `Expected A to jump back to cue 1 (<1s), got ${res.timeAfterA}`);
      assert.equal(res.playedAfterS, true, "Expected S to replay and resume video");
      assert.equal(res.inputIgnored, true, "Shortcuts must not hijack typing inside <input>");
      await page.close();
    }, results);

    await runTest("11. v2 Quality: Auto-merge cues, Glossary + CamelCase/Acronym masking on Translator, 1-click Keep Term & Options Glossary", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-frag`, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const video = document.getElementById("v");
        let fakeTime = 1.0;
        Object.defineProperty(video, "currentTime", { get: () => fakeTime, set: (v) => { fakeTime = Number(v); }, configurable: true });
        const store = {
          targetLang: "vi",
          tone: "terms",
          display: "dual",
          size: "md",
          preferredEngine: "translator",
          studyMode: true,
          autoPause: false,
          customGlossary: ["Tanjiro"],
          autoDomains: {},
          hiddenDomains: {},
          savedNotes: [],
        };
        window.__qStore = store;
        window.__seenTranslatorInputs = [];
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        // Aggressive translator that replaces any non-placeholder word with "DICH" to prove masked terms survive intact
        self.Translator = {
          async availability() { return "available"; },
          async create() {
            return {
              async translate(t) {
                window.__seenTranslatorInputs.push(t);
                return t.split(/\s+/).map((w) => (/^SETERM\d+X/i.test(w) ? w : "DICH")).join(" ");
              },
              destroy() {},
            };
          },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const hosts = [...document.querySelectorAll("[data-sub-everything-host]")];
        const sr = hosts[hosts.length - 1]?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("DICH")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        const mergedSrc = sr.getElementById("sub-src").textContent;
        const translated = sr.getElementById("sub-tr").textContent;
        const rawInputToTranslator = window.__seenTranslatorInputs[0] || "";

        // Test 1-click Keep Term from Study Mode word popup on "calls"
        const words = Array.from(sr.querySelectorAll(".se-word"));
        const callsEl = words.find((w) => w.textContent === "calls");
        callsEl.click();
        await new Promise((r) => setTimeout(r, 100));
        sr.getElementById("word-pop-keep").click();
        await new Promise((r) => setTimeout(r, 150));

        return {
          mergedSrc,
          translated,
          rawInputToTranslator,
          glossaryAfterKeep: [...window.__qStore.customGlossary],
        };
      });

      assert.equal(res.mergedSrc, "If you use React with useState and API calls for Tanjiro.", "Fragmented cues should auto-merge into 1 sentence");
      assert.ok(!res.rawInputToTranslator.includes("React"), "React should be masked before Translator");
      assert.ok(!res.rawInputToTranslator.includes("useState"), "CamelCase useState should be auto-masked");
      assert.ok(!res.rawInputToTranslator.includes("API"), "Acronym API should be auto-masked");
      assert.ok(!res.rawInputToTranslator.includes("Tanjiro"), "Custom glossary term Tanjiro should be masked");
      assert.ok(res.translated.includes("React"), `React missing in output: ${res.translated}`);
      assert.ok(res.translated.includes("useState"), `useState missing in output: ${res.translated}`);
      assert.ok(res.translated.includes("API"), `API missing in output: ${res.translated}`);
      assert.ok(res.translated.includes("Tanjiro"), `Tanjiro missing in output: ${res.translated}`);
      assert.ok(res.glossaryAfterKeep.includes("calls"), "1-click Keep term should append word to customGlossary");

      // Also verify Options page Glossary + Anki Export controls render cleanly
      const optPage = await context.newPage();
      const optErrors = [];
      optPage.on("pageerror", (e) => optErrors.push(e.message));
      await optPage.goto(`chrome-extension://${extensionId}/options/options.html`);
      await optPage.fill("#glossary-input", "Zustand, EBITDA");
      await optPage.click("#btn-save-glossary");
      await optPage.waitForTimeout(100);
      const statusText = await optPage.locator("#glossary-status").textContent();
      assert.equal(statusText, "2 custom terms");
      assert.equal(await optPage.locator("#btn-export-anki").isVisible(), true);
      assert.deepEqual(optErrors, [], `Options pageerrors: ${optErrors.join("; ")}`);

      await optPage.close();
      await page.close();
    }, results);

    await runTest("12. Click-to-Pick Selector: stable selector skips hash classes, saves per domain & translates live updates", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/no-video`, { waitUntil: "domcontentloaded" });

      await page.evaluate(() => {
        document.body.innerHTML = `
          <div class="custom-lms-player" style="width:800px;height:450px;position:relative;background:#111">
            <video id="v" style="width:800px;height:450px"></video>
            <div class="sc-fKGOjr anime-subtitle-box" style="position:absolute;bottom:40px;left:40px;color:#fff">
              <span class="css-9a8b7c">First niche subtitle line</span>
            </div>
          </div>
        `;
        delete window.__subEverythingLoaded;
        delete window.__subEverythingForceSite;
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", customSelectors: {}, autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.__pickStore = store;
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const hosts = [...document.querySelectorAll("[data-sub-everything-host]")];
        const sr = hosts[hosts.length - 1]?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-pick").click();
        await new Promise((r) => setTimeout(r, 60));

        const pickerMounted = Boolean(document.querySelector("[data-sub-everything-picker]"));
        // Click inner span with hash class -> should climb to stable .anime-subtitle-box
        const span = document.querySelector(".anime-subtitle-box span");
        span.click();

        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        const pickerRemoved = !document.querySelector("[data-sub-everything-picker]");
        const tr1 = sr.getElementById("sub-tr").textContent;
        const savedSel = Object.values(window.__pickStore.customSelectors)[0] || "";
        const nativeHidden = getComputedStyle(document.querySelector(".anime-subtitle-box")).opacity === "0";

        // Update caption DOM -> live observer picks up next line via custom selector
        span.textContent = "Second line after pick";
        const deadline2 = Date.now() + 1200;
        while (Date.now() < deadline2 && !sr.getElementById("sub-tr").textContent.includes("Second")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        return { pickerMounted, pickerRemoved, savedSel, nativeHidden, tr1, tr2: sr.getElementById("sub-tr").textContent };
      });

      assert.equal(res.pickerMounted, true, "Picker overlay should mount");
      assert.equal(res.pickerRemoved, true, "Picker overlay should unmount after click");
      assert.equal(res.savedSel, ".anime-subtitle-box", `Expected stable semantic selector, got ${res.savedSel}`);
      assert.equal(res.nativeHidden, true, "Picked subtitle element should be hidden natively");
      assert.equal(res.tr1, "[VI] First niche subtitle line");
      assert.equal(res.tr2, "[VI] Second line after pick");
      await page.close();
    }, results);

    await runTest("13. Document PiP: Floating subtitle mirror, Play/Pause sync, Save forwarding & clean teardown", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const video = document.getElementById("v");
        let fakePaused = false;
        let fakeTime = 1.0;
        Object.defineProperty(video, "paused", { get: () => fakePaused, configurable: true });
        Object.defineProperty(video, "currentTime", { get: () => fakeTime, set: (v) => { fakeTime = Number(v); }, configurable: true });
        video.pause = () => { fakePaused = true; video.dispatchEvent(new Event("pause")); };
        video.play = async () => { fakePaused = false; video.dispatchEvent(new Event("play")); };

        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.__pipStore = store;
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
        // Mock Document PiP API (use defineProperty since Chromium exposes a non-writable getter)
        window.__pipClosed = false;
        window.__pipDoc = document.implementation.createHTMLDocument("PiP");
        Object.defineProperty(window, "documentPictureInPicture", {
          configurable: true,
          value: {
            async requestWindow() {
              const listeners = {};
              return {
                document: window.__pipDoc,
                closed: false,
                addEventListener(ev, fn) { listeners[ev] = fn; },
                close() {
                  this.closed = true;
                  window.__pipClosed = true;
                  listeners.pagehide?.();
                },
              };
            },
          },
        });
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const hosts = [...document.querySelectorAll("[data-sub-everything-host]")];
        const sr = hosts[hosts.length - 1]?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }

        sr.getElementById("hud-pip").click();
        await new Promise((r) => setTimeout(r, 80));
        const pipSrc1 = window.__pipDoc.getElementById("pip-src")?.textContent || "";
        const pipTr1 = window.__pipDoc.getElementById("pip-tr")?.textContent || "";

        // Click Play/Pause button inside PiP -> pauses video
        window.__pipDoc.getElementById("pip-play").click();
        await new Promise((r) => setTimeout(r, 40));
        const pausedFromPip = document.getElementById("v").paused === true;

        // Click Save button inside PiP -> forwards to savedNotes
        window.__pipDoc.getElementById("pip-save").click();
        await new Promise((r) => setTimeout(r, 60));
        const savedCount = window.__pipStore.savedNotes.length;

        // Closing subtitles tears down PiP window cleanly
        sr.getElementById("hud-close").click();
        await new Promise((r) => setTimeout(r, 40));
        return { pipSrc1, pipTr1, pausedFromPip, savedCount, pipClosed: window.__pipClosed };
      });

      assert.equal(res.pipSrc1, "Welcome to React 19");
      assert.equal(res.pipTr1, "[VI] Welcome to React 19");
      assert.equal(res.pausedFromPip, true, "PiP Play/Pause button should control video");
      assert.equal(res.savedCount, 1, "PiP Save button should save subtitle note");
      assert.equal(res.pipClosed, true, "Stopping subtitles should close PiP cleanly");
      await page.close();
    }, results);

    await runTest("14. Export & Settings Integrity: SUB_GET_TRANSCRIPT, Anki CSV format & Custom Selector removal", async () => {
      // A. Verify SUB_GET_TRANSCRIPT returns full translated cues
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const listeners = [];
        window.__msgListeners = listeners;
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener(fn) { listeners.push(fn); } }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const transcript = await page.evaluate(async () => {
        const sr = document.querySelector("[data-sub-everything-host]")?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        return await new Promise((resolve) => {
          for (const fn of window.__msgListeners) {
            fn({ type: "SUB_GET_TRANSCRIPT" }, {}, (resp) => resolve(resp));
          }
        });
      });

      assert.ok(transcript && Array.isArray(transcript.cues), "SUB_GET_TRANSCRIPT should return cues array");
      assert.equal(transcript.cues.length, 2, `Expected 2 cues, got ${transcript.cues.length}`);
      assert.equal(transcript.cues[0].translated, "[VI] Welcome to React 19");
      await page.close();

      // B. Verify Options page Anki CSV export + Custom Selector list & removal
      const optPage = await context.newPage();
      await optPage.goto(`chrome-extension://${extensionId}/options/options.html`);
      const optOut = await optPage.evaluate(async () => {
        await chrome.storage.local.set({
          customSelectors: { "crunchyroll.com": ".anime-sub" },
          savedNotes: [{ time: "00:12", src: 'say "hello"', translated: "nói xin chào", context: "Greeting", title: "Ep 1", domain: "crunchyroll.com" }],
        });
        // Reload to render seeded storage
        location.reload();
        return true;
      });
      await optPage.waitForLoadState("networkidle");
      await optPage.waitForTimeout(200);

      const selText = await optPage.locator("#selector-list").textContent();
      assert.ok(selText.includes("crunchyroll.com") && selText.includes(".anime-sub"), `Expected custom selector rendered, got: ${selText}`);

      // Capture Blob content downloaded by Export Anki CSV
      const csvText = await optPage.evaluate(async () => {
        let captured = "";
        const origCreate = URL.createObjectURL;
        URL.createObjectURL = (blob) => {
          blob.text().then((t) => { captured = t; });
          return origCreate.call(URL, blob);
        };
        document.getElementById("btn-export-anki").click();
        const end = Date.now() + 1000;
        while (Date.now() < end && !captured) await new Promise((r) => setTimeout(r, 20));
        return captured;
      });
      assert.ok(csvText.includes('""hello""'), `Anki CSV should escape quotes: ${csvText}`);
      assert.ok(csvText.includes("nói xin chào"), `Anki CSV should include translation: ${csvText}`);

      // Remove custom selector and verify persisted deletion
      await optPage.locator("#selector-list button").first().click();
      await optPage.waitForTimeout(100);
      const afterRemove = await optPage.evaluate(async () => (await chrome.storage.local.get(["customSelectors"])).customSelectors);
      assert.equal(afterRemove["crunchyroll.com"], undefined, "Custom selector should be removed from storage");
      assert.equal(optOut, true);
      await optPage.close();
    }, results);

    await runTest("15. CJK Auto-Merge (no space joiner), Japanese Intl.Segmenter word lookup & all_frames manifest", async () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
      assert.equal(manifest.content_scripts?.[0]?.all_frames, true, "Expected all_frames: true for embedded iframe players");

      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-ja`, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const video = document.getElementById("v");
        let fakeTime = 0.5;
        Object.defineProperty(video, "currentTime", { get: () => fakeTime, set: (v) => { fakeTime = Number(v); }, configurable: true });
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", studyMode: true, autoPause: false, autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const hosts = [...document.querySelectorAll("[data-sub-everything-host]")];
        const sr = hosts[hosts.length - 1]?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        const words = Array.from(sr.querySelectorAll(".se-word")).map((w) => w.textContent);
        return {
          mergedJa: sr.getElementById("sub-src").textContent,
          words,
        };
      });

      assert.equal(res.mergedJa, "これはテストです。", `CJK cues should merge without ASCII spaces, got: ${res.mergedJa}`);
      assert.ok(res.words.length >= 3, `Expected Intl.Segmenter to split Japanese into >=3 words, got: ${JSON.stringify(res.words)}`);
      await page.close();
    }, results);

    await runTest("16. Universal Subtitle Network Interceptor: upgrades Live -> 45s Look-Ahead on YouTube JSON3 & Netflix TTML", async () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
      const hookEntry = manifest.content_scripts?.find((c) => c.js?.includes("content/sub-intercept.js"));
      assert.ok(hookEntry, "manifest.json missing content/sub-intercept.js");
      assert.equal(hookEntry.world, "MAIN");
      assert.equal(hookEntry.run_at, "document_start");

      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-live-dom`, { waitUntil: "networkidle" });
      await page.waitForTimeout(150);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        delete window.__subEverythingInterceptLoaded;
        const video = document.getElementById("v");
        let fakeTime = 1.0;
        Object.defineProperty(video, "currentTime", { get: () => fakeTime, set: (v) => { fakeTime = Number(v); }, configurable: true });
        const listeners = [];
        window.__t16Listeners = listeners;
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener(fn) { listeners.push(fn); } }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-intercept.js") });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const hosts = [...document.querySelectorAll("[data-sub-everything-host]")];
        const sr = hosts[hosts.length - 1]?.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const waitUntil = async (fn, ms = 2000) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (fn()) return true;
            await new Promise((r) => setTimeout(r, 40));
          }
          return false;
        };
        await waitUntil(() => sr.getElementById("hud-engine").textContent.includes("Live"));
        const hudBefore = sr.getElementById("hud-engine").textContent;

        // Player fetches YouTube JSON3 /api/timedtext -> interceptor should upgrade Live -> Look-Ahead!
        await fetch("/api/timedtext?lang=en&fmt=json3");
        await waitUntil(() => !sr.getElementById("hud-engine").textContent.includes("Live"));
        await waitUntil(() => sr.getElementById("sub-tr").textContent.includes("All code is slop until tested."));
        const hudAfter = sr.getElementById("hud-engine").textContent;
        const tr1 = sr.getElementById("sub-tr").textContent;

        // Verify cue 2 (at 8s) was ALREADY pre-translated while video is still at 1s!
        const transcript = await new Promise((resolve) => {
          for (const fn of window.__t16Listeners) fn({ type: "SUB_GET_TRANSCRIPT" }, {}, resolve);
        });
        const preTranslatedCue2 = transcript?.cues?.[1]?.translated || "";

        // Also verify Netflix TTML tick parsing via interceptor
        let ttmlEvent = null;
        window.addEventListener("__sub_everything_net_sub__", (e) => { ttmlEvent = e.detail; }, { once: true });
        await fetch("/subs.ttml");
        await waitUntil(() => Boolean(ttmlEvent));

        return { hudBefore, hudAfter, tr1, preTranslatedCue2, ttmlCaptured: Boolean(ttmlEvent?.body?.includes("Netflix tick cue")) };
      });

      assert.match(res.hudBefore, /Live/, `Expected Live mode initially, got ${res.hudBefore}`);
      assert.ok(!res.hudAfter.includes("Live"), `Expected upgrade out of Live mode, got ${res.hudAfter}`);
      assert.equal(res.tr1, "[VI] All code is slop until tested.");
      assert.equal(res.preTranslatedCue2, "[VI] Second look-ahead sentence.", "Cue 2 should be pre-translated 45s ahead!");
      assert.equal(res.ttmlCaptured, true, "TTML subtitle response should be intercepted");
      await page.close();
    }, results);

    await runTest("17. v1.0.2 HUD Collapse, Float on Page, YouTube SPA Re-attach & Drag Lock", async () => {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-vtt`, { waitUntil: "networkidle" });
      await page.waitForTimeout(150);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host], [data-sub-everything-free-overlay]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const video = document.getElementById("v");
        let fakeTime = 1.0;
        Object.defineProperty(video, "currentTime", { get: () => fakeTime, set: (v) => { fakeTime = Number(v); }, configurable: true });
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.__t17Store = store;
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const host = document.querySelector("[data-sub-everything-host]");
        const sr = host.shadowRoot;
        sr.getElementById("fab").click();
        sr.getElementById("prompt-cta").click();
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }

        // 1. Collapse & expand HUD
        sr.getElementById("hud-collapse").click();
        await new Promise((r) => setTimeout(r, 40));
        const collapsed = sr.getElementById("hud").classList.contains("is-collapsed");
        sr.getElementById("hud-collapse").click();
        await new Promise((r) => setTimeout(r, 40));
        const expanded = !sr.getElementById("hud").classList.contains("is-collapsed");

        // 2. Float on page -> moves sub-overlay to viewport free host
        sr.getElementById("hud-float").click();
        sr.getElementById("hud-float-page").click();
        await new Promise((r) => setTimeout(r, 60));
        const freeHost = document.querySelector("[data-sub-everything-free-overlay]");
        const inFreeHost = Boolean(freeHost?.shadowRoot?.getElementById("sub-overlay"));
        const dockLabel = sr.getElementById("hud-float-page").textContent;

        // 3. Simulate YouTube SPA removing shadowHost while <video> remains connected, then Dock back to video
        host.remove();
        const hostRemoved = !host.isConnected;
        sr.getElementById("hud-float-page").click();
        await new Promise((r) => setTimeout(r, 60));
        const hostReattached = Boolean(document.querySelector("[data-sub-everything-host]")?.isConnected);
        const subBackInHost = Boolean(sr.getElementById("sub-overlay"));
        const subStillVisible = Boolean(sr.getElementById("sub-overlay")?.classList.contains("is-visible"));

        // 4. Drag lock when Float on page is OFF: dragging far below player must NOT detach overlayFree
        const sub = sr.getElementById("sub-overlay");
        const rect = sub.getBoundingClientRect();
        sub.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: rect.left + 10, clientY: rect.top + 10 }));
        sub.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 1, clientX: rect.left + 10, clientY: window.innerHeight + 300 }));
        sub.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: rect.left + 10, clientY: window.innerHeight + 300 }));
        await new Promise((r) => setTimeout(r, 40));
        const stayedLocked = window.__t17Store.overlayFree === false && Boolean(sr.getElementById("sub-overlay"));

        return { collapsed, expanded, inFreeHost, dockLabel, hostRemoved, hostReattached, subBackInHost, subStillVisible, stayedLocked };
      });

      assert.equal(res.collapsed, true, "HUD should collapse when clicking collapse button");
      assert.equal(res.expanded, true, "HUD should expand when clicking collapsed icon");
      assert.equal(res.inFreeHost, true, "Float on page should move #sub-overlay to viewport free host");
      assert.equal(res.dockLabel, "Dock back to video");
      assert.equal(res.hostRemoved, true, "Precondition: shadowHost detached");
      assert.equal(res.hostReattached, true, "Dock back to video must re-attach detached shadowHost");
      assert.equal(res.subBackInHost, true, "#sub-overlay should be back inside video shadowHost");
      assert.equal(res.subStillVisible, true, "#sub-overlay should remain visible after docking back");
      assert.equal(res.stayedLocked, true, "Dragging with Float on page OFF must stay locked inside video");
      await page.close();
    }, results);

    await runTest("18. v1.0.2 Whisper Live Flow, Scoped Interceptor & 20-Language Popup", async () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
      const hookEntry = manifest.content_scripts?.find((c) => c.js?.includes("content/sub-intercept.js"));
      assert.ok(!hookEntry.matches.includes("<all_urls>"), "sub-intercept.js must not run on <all_urls>");
      assert.ok(hookEntry.matches.includes("https://*.youtube.com/*"), "sub-intercept.js must include YouTube");
      assert.ok(hookEntry.matches.includes("https://*.udemy.com/*"), "sub-intercept.js must include Udemy");

      // Verify Whisper live message flow on a no-CC video page
      const page = await context.newPage();
      await page.goto(`${baseUrl}/video-live-dom`, { waitUntil: "networkidle" });
      await page.waitForTimeout(150);

      await page.evaluate(() => {
        document.querySelectorAll("[data-sub-everything-host]").forEach((el) => el.remove());
        delete window.__subEverythingLoaded;
        const listeners = [];
        window.__t18Listeners = listeners;
        const store = { targetLang: "vi", tone: "natural", display: "dual", size: "md", preferredEngine: "translator", autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
        window.chrome = {
          storage: { local: { async get() { return { ...store }; }, async set(x) { Object.assign(store, x); } } },
          runtime: { onMessage: { addListener(fn) { listeners.push(fn); } }, sendMessage: async () => ({ ok: true }) },
          i18n: { getUILanguage: () => "vi" },
        };
        self.Translator = {
          async availability() { return "available"; },
          async create() { return { async translate(t) { return "[VI] " + t; }, destroy() {} }; },
        };
      });
      await page.addScriptTag({ path: path.join(EXT_DIR, "content", "sub-everything.js") });
      await page.waitForTimeout(200);

      const res = await page.evaluate(async () => {
        const sr = document.querySelector("[data-sub-everything-host]")?.shadowRoot;
        const fabDotVisible = sr.getElementById("fab-dot").classList.contains("is-visible");
        const whisperHintVisible = sr.getElementById("prompt-whisper-hint").classList.contains("is-visible");
        const probe = await new Promise((resolve) => {
          for (const fn of window.__t18Listeners) fn({ type: "SUB_PROBE" }, {}, resolve);
        });
        await new Promise((resolve) => {
          for (const fn of window.__t18Listeners) fn({ type: "SUB_WHISPER_STARTED" }, {}, resolve);
        });
        const engineText = sr.getElementById("hud-engine").textContent;
        for (const fn of window.__t18Listeners) {
          fn({ type: "SUB_WHISPER_LINE", text: "Welcome to the live Whisper test." }, {}, () => {});
        }
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && !sr.getElementById("sub-tr").textContent.includes("[VI]")) {
          await new Promise((r) => setTimeout(r, 40));
        }
        // Regression guard: video timeupdate must NOT hide Whisper subtitles when cues[] is empty
        const v = document.querySelector("video");
        v.dispatchEvent(new Event("timeupdate"));
        await new Promise((r) => setTimeout(r, 40));
        return {
          fabDotVisible,
          whisperHintVisible,
          hasVideo: probe?.hasVideo,
          hasCC: probe?.hasCC,
          engineText,
          visible: sr.getElementById("sub-overlay").classList.contains("is-visible"),
          src: sr.getElementById("sub-src").textContent,
          tr: sr.getElementById("sub-tr").textContent,
        };
      });

      assert.equal(res.fabDotVisible, true, "No-CC video should show mic badge on FAB");
      assert.equal(res.whisperHintVisible, true, "No-CC video prompt should highlight Whisper toolbar hint");
      assert.equal(res.hasVideo, true, "Probe should detect video");
      assert.equal(res.hasCC, false, "Probe should report no CC on video-live-dom");
      assert.equal(res.engineText, "Whisper · Live");
      assert.equal(res.visible, true, "Whisper line should show subtitle overlay");
      assert.equal(res.src, "Welcome to the live Whisper test.");
      assert.equal(res.tr, "[VI] Welcome to the live Whisper test.");

      // Verify Popup supports all 20 target languages (including newly added it/nl/pl/uk/sv)
      const popPage = await context.newPage();
      await popPage.goto(`chrome-extension://${extensionId}/popup/popup.html`);
      const langValues = await popPage.locator("#select-target option").evaluateAll((opts) => opts.map((o) => o.value));
      assert.equal(langValues.length, 20, `Expected 20 target languages, got ${langValues.length}`);
      for (const code of ["it", "nl", "pl", "uk", "sv"]) {
        assert.ok(langValues.includes(code), `Missing language option: ${code}`);
      }
      await popPage.close();
      await page.close();
    }, results);
  } finally {
    if (context) await context.close().catch(() => {});
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\nSummary: ${passed}/${results.length} passed.`);
  if (passed !== results.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
