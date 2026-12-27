#!/usr/bin/env node
// Sub Everything — Live Real-Chrome E2E Runner (via jev-browser CDP)
// Tests real Chrome Built-in AI / Hunyuan-MT 1.8B / Whisper on real websites
// (YouTube today; Udemy / Coursera ready via SITES config).
//
// Usage:
//   npm run test:e2e:yt                                         # YouTube Transcript (CC) E2E
//   npm run test:e2e:yt:whisper                                 # YouTube Whisper (Audio AI) E2E
//   node tests/live-cdp.mjs --site youtube --mode transcript
//   node tests/live-cdp.mjs --site udemy --mode transcript
//   node tests/live-cdp.mjs --site youtube --target <target_id>

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const SITES = {
  youtube: {
    label: "YouTube",
    filter: "youtube.com",
    match: "youtube.com/watch",
    defaultUrl: "https://www.youtube.com/watch?v=8pDqJVdNa44",
    whisperUrl: "https://www.youtube.com/watch?v=J8EWSLZ36s0",
  },
  udemy: {
    label: "Udemy",
    filter: "udemy.com",
    match: "udemy.com/course",
    defaultUrl: null,
  },
  ted: {
    label: "TED",
    filter: "ted.com",
    match: "ted.com/talks/",
    defaultUrl: "https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity",
  },
  vimeo: {
    label: "Vimeo",
    filter: "vimeo.com",
    match: "vimeo.com/",
    defaultUrl: "https://vimeo.com/76979871",
  },
  bilibili: {
    label: "Bilibili",
    filter: "bilibili.com",
    match: "bilibili.com/",
    defaultUrl: "https://www.bilibili.com/en/video/BV1sdSJzgEy1/",
  },
};

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SITE_KEY = getArg("--site", "youtube").toLowerCase();
const MODE = getArg("--mode", "transcript").toLowerCase();
const EXPLICIT_TARGET = getArg("--target", "");

const site = SITES[SITE_KEY];
if (!site) {
  console.error(`Unknown --site "${SITE_KEY}". Supported: ${Object.keys(SITES).join(", ")}`);
  process.exit(1);
}
if (!["transcript", "whisper"].includes(MODE)) {
  console.error(`Unknown --mode "${MODE}". Supported: transcript, whisper`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function jevCall(tool, payload) {
  return execFileSync("jev-browser", ["call", tool, JSON.stringify(payload)], {
    encoding: "utf8",
    timeout: 20000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseTabsOutput(raw) {
  const tabs = [];
  const matches = raw.match(/\{[\s\S]*?\}/g) || [];
  for (const chunk of matches) {
    try {
      const obj = JSON.parse(chunk);
      if (obj.target_id) tabs.push(obj);
    } catch { /* ignore */ }
  }
  return tabs;
}

function jevRun(js, targetId) {
  const raw = execFileSync("jev-browser", ["run", js, "--target", targetId, "--json"], {
    encoding: "utf8",
    timeout: 25000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(raw);
  if (!parsed?.ok) {
    throw new Error(`jev-browser run failed: ${parsed?.error || raw}`);
  }
  return parsed.result;
}

function resolveTargetTab() {
  if (EXPLICIT_TARGET) return { target_id: EXPLICIT_TARGET, url: "(explicit target)" };
  const raw = jevCall("browser_tabs", { filter: site.filter });
  const tabs = parseTabsOutput(raw);
  const matched = tabs.find((t) => (t.url || "").includes(site.match)) || tabs[0];
  if (!matched) {
    throw new Error(
      `No open ${site.label} tab found in Chrome (matching "${site.match}"). ` +
      (site.defaultUrl
        ? `Open ${site.defaultUrl} in Chrome and re-run.`
        : `Open a logged-in ${site.label} video tab in Chrome and re-run.`)
    );
  }
  return matched;
}

function readSubState(targetId, { skipAd = true } = {}) {
  return jevRun(`
    return await page.evaluate((shouldSkipAd) => {
      if (shouldSkipAd) {
        const skipBtn = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button");
        if (skipBtn) skipBtn.click();
      }
      const adShowing = Boolean(document.querySelector(".ad-showing"));
      const host = document.querySelector("[data-sub-everything-host]");
      const freeHost = document.querySelector("[data-sub-everything-free-overlay]");
      const hudRoot = host?.shadowRoot?.getElementById("hud") ? host.shadowRoot : freeHost?.shadowRoot;
      const subRoot = host?.shadowRoot?.getElementById("sub-overlay") ? host.shadowRoot : freeHost?.shadowRoot;
      const v = document.querySelector("video.html5-main-video, video");
      return {
        hasVideo: Boolean(v),
        adShowing,
        paused: Boolean(v?.paused),
        injected: Boolean(hudRoot),
        active: Boolean(hudRoot?.getElementById("hud")?.classList.contains("is-visible")),
        engine: (hudRoot?.getElementById("hud-engine")?.textContent || "").trim(),
        subVisible: Boolean(subRoot?.getElementById("sub-overlay")?.classList.contains("is-visible")),
        src: (subRoot?.getElementById("sub-src")?.textContent || "").trim(),
        tr: (subRoot?.getElementById("sub-tr")?.textContent || "").trim(),
      };
    }, ${JSON.stringify(skipAd)});
  `, targetId);
}

async function runTranscriptCheck(targetId) {
  // 1. Ensure video is playing & subtitles are enabled (short single-shot CDP call)
  const init = jevRun(`
    return await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const skipBtn = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button");
      if (skipBtn) skipBtn.click();

      const v = document.querySelector("video.html5-main-video, video");
      if (!v) return { error: "No <video> element found on page" };
      if (v.paused) {
        v.muted = true;
        try { await v.play(); } catch {}
      }
      const host = document.querySelector("[data-sub-everything-host]");
      const freeHost = document.querySelector("[data-sub-everything-free-overlay]");
      const hudRoot = host?.shadowRoot?.getElementById("hud") ? host.shadowRoot : freeHost?.shadowRoot;
      if (!hudRoot) return { error: "Sub Everything not injected on this tab (reload extension + refresh tab)" };

      const hud = hudRoot.getElementById("hud");
      if (!hud?.classList.contains("is-visible")) {
        hudRoot.getElementById("fab")?.click();
        await sleep(120);
        hudRoot.getElementById("prompt-cta")?.click();
      }
      return { ok: true };
    });
  `, targetId);
  if (init.error) throw new Error(init.error);

  // 2. Poll in Node (never exceed 20s inside a single CDP evaluate) until real captions + translation render
  const deadline = Date.now() + 35000;
  let st = null;
  while (Date.now() < deadline) {
    st = readSubState(targetId, { skipAd: true });
    if (st.adShowing) {
      // YouTube requires a trusted mouse event for Skip Ad; use CDP browser_click if visible
      try { jevCall("browser_click", { target_id: targetId, selector: ".ytp-skip-ad-button" }); } catch { /* not skippable yet */ }
    }
    if (!st.adShowing && st.subVisible && st.src.length > 0 && st.tr.length > 0 && st.tr !== "…") break;
    await sleep(1000);
  }

  console.log(`  INFO  Engine: "${st.engine}"${st.adShowing ? " (ad still playing)" : ""}`);
  console.log(`  INFO  src: "${st.src.slice(0, 72)}"`);
  console.log(`  INFO  tr : "${st.tr.slice(0, 72)}"`);

  assert.equal(st.adShowing, false, "YouTube pre-roll ad is still playing; skip ad and re-run");
  assert.ok(st.engine && st.engine !== "Loading…" && !st.engine.includes("Enable Chrome AI flags"), `Unexpected engine state: "${st.engine}"`);
  assert.equal(st.subVisible, true, "Subtitle overlay did not become visible");
  assert.ok(st.src.length > 0, "Source subtitle is empty");
  assert.ok(st.tr.length > 0 && st.tr !== "…", `Translation did not resolve: "${st.tr}"`);
  console.log("  PASS  1. Real local AI translation rendered on live video.");

  // 3. Test HUD Collapse/Expand & Float on page -> Dock back to video (short single-shot CDP call)
  const ui = jevRun(`
    return await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const getRoots = () => {
        const host = document.querySelector("[data-sub-everything-host]");
        const freeHost = document.querySelector("[data-sub-everything-free-overlay]");
        const hudRoot = host?.shadowRoot?.getElementById("hud") ? host.shadowRoot : freeHost?.shadowRoot;
        const subRoot = host?.shadowRoot?.getElementById("sub-overlay") ? host.shadowRoot : freeHost?.shadowRoot;
        return { host, freeHost, hudRoot, subRoot };
      };

      let r = getRoots();
      const hudEl = r.hudRoot?.getElementById("hud");
      if (hudEl?.classList.contains("is-collapsed")) {
        r.hudRoot.getElementById("hud-collapse")?.click();
        await sleep(120);
      }

      // Collapse -> Expand
      r.hudRoot?.getElementById("hud-collapse")?.click();
      await sleep(120);
      const collapsed = Boolean(r.hudRoot?.getElementById("hud")?.classList.contains("is-collapsed"));
      r.hudRoot?.getElementById("hud-collapse")?.click();
      await sleep(120);
      const expanded = !r.hudRoot?.getElementById("hud")?.classList.contains("is-collapsed");

      // Float on page -> Dock back to video
      const floatPageBtn = r.hudRoot?.getElementById("hud-float-page");
      if (floatPageBtn && !floatPageBtn.classList.contains("is-active")) {
        r.hudRoot.getElementById("hud-float")?.click();
        floatPageBtn.click();
        await sleep(150);
      }
      const afterFloat = getRoots();
      const inFreeHost = Boolean(afterFloat.freeHost?.shadowRoot?.getElementById("sub-overlay"));

      afterFloat.hudRoot?.getElementById("hud-float")?.click();
      afterFloat.hudRoot?.getElementById("hud-float-page")?.click();
      await sleep(150);
      const afterDock = getRoots();
      return {
        collapsed,
        expanded,
        inFreeHost,
        hostConnected: Boolean(afterDock.host?.isConnected),
        subBackInHost: Boolean(afterDock.host?.shadowRoot?.getElementById("sub-overlay")),
        subStillVisible: Boolean(afterDock.subRoot?.getElementById("sub-overlay")?.classList.contains("is-visible")),
      };
    });
  `, targetId);

  assert.equal(ui.collapsed, true, "HUD collapse failed (if you just reloaded the extension, refresh the tab first)");
  assert.equal(ui.expanded, true, "HUD expand failed");
  console.log("  PASS  2. HUD Collapse & Expand verified.");

  assert.equal(ui.inFreeHost, true, "Float on page did not move subtitle to viewport host");
  assert.equal(ui.hostConnected, true, "Video shadowHost disconnected after Dock back to video");
  assert.equal(ui.subBackInHost, true, "Subtitle did not dock back into video shadowHost");
  assert.equal(ui.subStillVisible, true, "Subtitle disappeared after Dock back to video");
  console.log("  PASS  3. Float on page & Dock back to video verified.");
}

async function runWhisperCheck(targetId) {
  console.log("  INFO  Whisper mode requires tabCapture user gesture. If Whisper is not yet running on this tab,");
  console.log("        click the Sub Everything toolbar icon -> 'Start Whisper Audio AI' within 25s...");

  // Ensure audible playback
  const init = jevRun(`
    return await page.evaluate(async () => {
      const v = document.querySelector("video.html5-main-video, video");
      if (!v) return { error: "No <video> element found on page" };
      v.muted = false;
      v.volume = Math.max(v.volume || 0, 0.35);
      if (v.paused) { try { await v.play(); } catch {} }
      return { ok: true };
    });
  `, targetId);
  if (init.error) throw new Error(init.error);

  const startDeadline = Date.now() + 25000;
  let st = null;
  while (Date.now() < startDeadline) {
    st = readSubState(targetId, { skipAd: true });
    if (st.engine.toLowerCase().includes("whisper")) break;
    await sleep(1000);
  }
  assert.ok(st?.engine?.toLowerCase().includes("whisper"), `Whisper did not start within 25s (HUD: "${st?.engine || "inactive"}")`);

  const trDeadline = Date.now() + 45000;
  while (Date.now() < trDeadline) {
    st = readSubState(targetId, { skipAd: true });
    if (st.subVisible && st.src.length > 0 && st.tr.length > 0 && st.tr !== "…") break;
    await sleep(1000);
  }

  console.log(`  INFO  HUD: "${st.engine}"`);
  console.log(`  INFO  src: "${st.src.slice(0, 72)}"`);
  console.log(`  INFO  tr : "${st.tr.slice(0, 72)}"`);

  assert.equal(st.subVisible, true, "Whisper subtitle overlay did not become visible");
  assert.ok(st.src.length > 0, "Whisper did not emit transcript text");
  assert.ok(st.tr.length > 0 && st.tr !== "…", `Whisper translation did not resolve: "${st.tr}"`);
  console.log("  PASS  Live Whisper audio transcription & translation verified.");
}

async function main() {
  const tab = resolveTargetTab();
  console.log(`Running Live Real-Chrome E2E [${site.label} · ${MODE}]`);
  console.log(`  TAB   ${tab.target_id} (${tab.url || ""})`);

  if (MODE === "transcript") {
    await runTranscriptCheck(tab.target_id);
  } else {
    await runWhisperCheck(tab.target_id);
  }
  console.log(`\nPASS: ${site.label} (${MODE}) live E2E succeeded.`);
}

main().catch((err) => {
  console.error(`\nFAIL: ${err?.message || err}`);
  process.exit(1);
});
