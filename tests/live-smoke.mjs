#!/usr/bin/env node
// Sub Everything — Live Public Website Smoke Test (YouTube)
// Run on demand before Chrome Web Store releases to catch real-world YouTube DOM changes.
// Usage: npm run test:live

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..", "dist");
const require = createRequire(import.meta.url);

function resolvePlaywright() {
  const pnpmDir = path.join(os.homedir(), "Documents/projects/Personals/e2e/node_modules/.pnpm");
  const entry = fs.readdirSync(pnpmDir).find((d) => /^playwright(?:-core)?@/.test(d));
  return require(path.join(pnpmDir, entry, "node_modules/playwright-core"));
}

async function main() {
  const { chromium } = resolvePlaywright();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-everything-live-"));
  let context = null;
  console.log("Running Live Website Smoke Test (real YouTube)...");
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        "--headless=new",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
      ],
    });
    const page = await context.newPage();
    await page.goto("https://www.youtube.com/watch?v=8pDqJVdNa44", { waitUntil: "domcontentloaded", timeout: 25000 });
    await page.waitForTimeout(4000);

    const status = await page.evaluate(() => {
      const host = document.querySelector("[data-sub-everything-host]");
      const sr = host?.shadowRoot;
      const fabVisible = Boolean(sr?.getElementById("fab-wrap")?.classList.contains("is-visible"));
      if (sr) sr.getElementById("fab").click();
      return {
        hasVideo: Boolean(document.querySelector("video.html5-main-video, video")),
        hasHost: Boolean(host),
        fabVisible,
        promptTitle: sr?.getElementById("prompt-title")?.textContent || "",
      };
    });

    assert.equal(status.hasVideo, true, "YouTube video element not found");
    assert.equal(status.hasHost, true, "Sub Everything failed to inject on live YouTube");
    assert.equal(status.fabVisible, true, "Floating FAB not visible on live YouTube");
    assert.equal(status.promptTitle, "Enable bilingual subtitles?", `Unexpected prompt: ${status.promptTitle}`);
    console.log("  PASS  Live YouTube DOM & FAB mount verified.");
  } finally {
    if (context) await context.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("  FAIL ", err?.stack || err);
  process.exit(1);
});
