#!/usr/bin/env node
// Sub Everything — Full MV3 Regression Test Suite (8 tests)
// Locks in: CWS manifest/policy hygiene, MV3 service worker, Popup UX, 0-DOM non-video guard,
// Shadow DOM FAB/hide, WebVTT + segmented cues + expectedOutputs contract + [/]/R shortcuts,
// Live DOM fallback (Translator auto-pick for vi), Options page, and Offscreen WASM CSP.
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

  const pages = {
    "/no-video": `<!doctype html><html><head><meta charset="utf-8"><title>Catalog Page</title></head><body><h1>Course List</h1><p>No video here.</p></body></html>`,
    "/video-vtt": `<!doctype html><html><head><meta charset="utf-8"><title>React 19 | Udemy</title></head><body>
      <div data-purpose="video-player" style="width:800px;height:450px;background:#111">
        <video id="v" style="width:800px;height:450px">
          <track kind="subtitles" srclang="en" label="English" src="/sub.vtt">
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
