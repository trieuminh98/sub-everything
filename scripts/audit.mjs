#!/usr/bin/env node
// Sub Everything — Automated CWS Policy + UI/UX Audit Gate (Pre-commit & CI)
// Checks:
//  1. Chrome Web Store MV3 Policy, permissions, remote-code ban, CSP, i18n parity, secrets, bundle assets
//  2. Rendered UI/UX geometry via headless Chromium (Popup 360x600 0-scroll/0-overflow, HUD fit, Word Popover 1-line buttons, Options layout)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const require = createRequire(import.meta.url);

const ALLOWED_PERMISSIONS = new Set(["storage", "activeTab", "tabCapture", "offscreen"]);
const SECRET_RE = /\b(?:sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/;

const failures = [];
const warnings = [];
function check(ok, msg) {
  if (ok) console.log(`  PASS  ${msg}`);
  else {
    failures.push(msg);
    console.error(`  FAIL  ${msg}`);
  }
}
function warn(msg) {
  warnings.push(msg);
  console.warn(`  WARN  ${msg}`);
}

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
  return null;
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

console.log("=== 1. Chrome Web Store Policy & Bundle Audit ===");
check(fs.existsSync(path.join(DIST, "manifest.json")), "dist/manifest.json exists");

const manifest = JSON.parse(fs.readFileSync(path.join(DIST, "manifest.json"), "utf8"));
check(manifest.manifest_version === 3, "Manifest V3");
const extraPerms = (manifest.permissions || []).filter((p) => !ALLOWED_PERMISSIONS.has(p));
check(extraPerms.length === 0, `Least-privilege permissions only (${(manifest.permissions || []).join(", ")})`);
check(!manifest.host_permissions, "No redundant host_permissions (avoids unnecessary CWS In-Depth Review)");
check(
  manifest.content_security_policy?.extension_pages === "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  "Strict MV3 extension_pages CSP",
);

// Icons & i18n parity
for (const sz of [16, 32, 48, 128]) {
  check(fs.existsSync(path.join(DIST, "icons", `icon-${sz}.png`)), `Icon icons/icon-${sz}.png present`);
}
const localesDir = path.join(DIST, "_locales");
const localeCodes = fs.readdirSync(localesDir).filter((d) => fs.existsSync(path.join(localesDir, d, "messages.json"))).sort();
const enLoc = JSON.parse(fs.readFileSync(path.join(localesDir, "en/messages.json"), "utf8"));
const enKeys = Object.keys(enLoc);
for (const code of localeCodes) {
  if (code === "en") continue;
  const loc = JSON.parse(fs.readFileSync(path.join(localesDir, code, "messages.json"), "utf8"));
  const missing = enKeys.filter((k) => !loc[k]);
  const extra = Object.keys(loc).filter((k) => !enLoc[k]);
  check(missing.length === 0 && extra.length === 0, `i18n locale parity (en <-> ${code})${missing.length ? ` missing: ${missing.slice(0, 3).join(",")}` : ""}`);
}

// Remote code & secret scan on first-party source files in dist/
const firstPartyFiles = walkFiles(DIST).filter(
  (f) => /\.(?:js|html|css|json)$/.test(f) && !f.endsWith("offscreen.bundle.js") && !f.includes(`${path.sep}wasm${path.sep}`),
);
let remoteScriptHit = null;
let evalHit = null;
let secretHit = null;
for (const f of firstPartyFiles) {
  const txt = fs.readFileSync(f, "utf8");
  const rel = path.relative(DIST, f);
  if (/<script[^>]+src\s*=\s*["']https?:\/\//i.test(txt)) remoteScriptHit = rel;
  if (f.endsWith(".js") && /\b(?:eval|new\s+Function)\s*\(/.test(txt)) evalHit = rel;
  if (SECRET_RE.test(txt)) secretHit = rel;
}
check(!remoteScriptHit, `Zero remote <script> tags${remoteScriptHit ? ` (found in ${remoteScriptHit})` : ""}`);
check(!evalHit, `Zero eval()/new Function() in first-party JS${evalHit ? ` (found in ${evalHit})` : ""}`);
check(!secretHit, `Zero hardcoded API keys/secrets${secretHit ? ` (found in ${secretHit})` : ""}`);

// Bundle assets & size sanity
check(fs.existsSync(path.join(DIST, "offscreen/offscreen.bundle.js")), "offscreen.bundle.js present");
const wasmFiles = fs.readdirSync(path.join(DIST, "wasm")).filter((f) => f.endsWith(".wasm"));
check(wasmFiles.length > 0, `Local WASM assets bundled (${wasmFiles.length} .wasm files)`);
const totalBytes = walkFiles(DIST).reduce((acc, f) => acc + fs.statSync(f).size, 0);
const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
if (totalBytes > 120 * 1024 * 1024) warn(`Uncompressed dist/ is ${totalMb} MB (>120 MB)`);
else console.log(`  INFO  Uncompressed dist/ size: ${totalMb} MB`);

console.log("\n=== 2. UI/UX Geometric & Visual Integrity Audit ===");
const pw = resolvePlaywright();
if (!pw) {
  warn("Playwright not found — skipping headless UI/UX geometry checks.");
} else {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "se-ui-audit-"));
  let context = null;
  try {
    context = await pw.chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: ["--headless=new", `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 8000 });
    const extId = /^chrome-extension:\/\/([a-z]{32})\//.exec(sw.url())[1];

    // A. Popup geometry (360x600 on realistic domain youtube.com with all controls visible)
    const p1 = await context.newPage();
    const p1Errors = [];
    p1.on("pageerror", (e) => p1Errors.push(e.message));
    await p1.setViewportSize({ width: 360, height: 600 });
    await p1.goto(`chrome-extension://${extId}/popup/popup.html`);
    await p1.waitForTimeout(150);
    await p1.evaluate(() => {
      document.getElementById("domain-name").textContent = "youtube.com";
      document.getElementById("btn-pick-sub").style.display = "inline";
      document.getElementById("btn-export-md").style.display = "inline";
      document.getElementById("btn-export-srt").style.display = "inline";
      document.getElementById("btn-unhide").style.display = "inline";
      document.getElementById("notes-row").style.display = "flex";
      document.getElementById("saved-count").textContent = "3 saved lines";
    });
    await p1.waitForTimeout(80);
    const pop = await p1.evaluate(() => {
      const footer = document.querySelector(".popup-footer").getBoundingClientRect();
      const settingsBtn = document.getElementById("btn-settings").getBoundingClientRect();
      const pickBtn = document.getElementById("btn-pick-sub").getBoundingClientRect();
      return {
        scrollH: document.documentElement.scrollHeight,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        footerH: Math.round(footer.height),
        footerGap: Math.round(pickBtn.left - settingsBtn.right),
      };
    });
    check(p1Errors.length === 0, `Popup 0 JS errors${p1Errors.length ? `: ${p1Errors.join("; ")}` : ""}`);
    check(!pop.overflowX, "Popup 0 horizontal overflow at 360px (all footer links visible)");
    check(pop.scrollH <= 600, `Popup height <= 600px on real domain (${pop.scrollH}px, 0 scrollbar)`);
    check(pop.footerH <= 44 && pop.footerGap >= 6, `Popup footer 1-line & uncrowded (h=${pop.footerH}px, gap=${pop.footerGap}px)`);
    await p1.close();

    // B. In-Video HUD + Word Lookup Popover on 720x405 player
    const p2 = await context.newPage();
    const p2Errors = [];
    p2.on("pageerror", (e) => p2Errors.push(e.message));
    await p2.setViewportSize({ width: 800, height: 500 });
    await p2.setContent(`<!doctype html><html><body style="margin:20px;background:#111">
      <div data-purpose="video-player" style="width:720px;height:405px;background:#000;position:relative">
        <video id="v" style="width:720px;height:405px"></video>
      </div>
    </body></html>`);
    await p2.evaluate(() => {
      const store = { targetLang: "vi", tone: "terms", display: "dual", size: "md", preferredEngine: "translator", studyMode: true, autoPause: true, autoDomains: {}, hiddenDomains: {}, savedNotes: [] };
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
    await p2.addScriptTag({ path: path.join(DIST, "content/sub-everything.js") });
    await p2.waitForTimeout(150);
    const hud = await p2.evaluate(async () => {
      const sr = document.querySelector("[data-sub-everything-host]").shadowRoot;
      sr.getElementById("fab").click();
      sr.getElementById("prompt-cta").click();
      await new Promise((r) => setTimeout(r, 80));
      sr.getElementById("hud-engine").textContent = "Hunyuan-MT 1.8B (en→vi)";
      sr.getElementById("sub-overlay").classList.add("is-visible", "is-word-open");
      sr.getElementById("word-pop").classList.add("is-open");
      const hRect = sr.getElementById("hud").getBoundingClientRect();
      const pRect = document.querySelector('[data-purpose="video-player"]').getBoundingClientRect();
      const keepH = sr.getElementById("word-pop-keep").getBoundingClientRect().height;
      const saveH = sr.getElementById("word-pop-save").getBoundingClientRect().height;
      return {
        hudFits: hRect.width <= pRect.width - 24 && hRect.left >= pRect.left,
        hudW: Math.round(hRect.width),
        keepH: Math.round(keepH),
        saveH: Math.round(saveH),
      };
    });
    check(p2Errors.length === 0, `In-Video HUD 0 JS errors`);
    check(hud.hudFits, `HUD fits cleanly inside 720px player (width=${hud.hudW}px)`);
    check(hud.keepH <= 32 && hud.saveH <= 32, `Word Lookup buttons stay 1-line (Keep=${hud.keepH}px, Save=${hud.saveH}px)`);
    await p2.close();

    // C. Options page layout
    const p3 = await context.newPage();
    const p3Errors = [];
    p3.on("pageerror", (e) => p3Errors.push(e.message));
    await p3.setViewportSize({ width: 800, height: 900 });
    await p3.goto(`chrome-extension://${extId}/options/options.html`);
    await p3.waitForTimeout(100);
    const opt = await p3.evaluate(() => ({
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      saveBtnW: Math.round(document.getElementById("btn-save-glossary").getBoundingClientRect().width),
    }));
    check(p3Errors.length === 0, "Options page 0 JS errors");
    check(!opt.overflowX, "Options page 0 horizontal overflow");
    check(opt.saveBtnW > 80 && opt.saveBtnW <= 220, `Options Save Glossary button proportioned (${opt.saveBtnW}px)`);
    await p3.close();
  } finally {
    if (context) await context.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

console.log(`\nAudit Summary: ${failures.length} failed, ${warnings.length} warnings.`);
if (failures.length > 0) process.exit(1);
