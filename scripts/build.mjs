#!/usr/bin/env node
// Builds a Chrome Web Store-ready MV3 package in `dist/` with local ONNX WASM assets (0 remote CDN code).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// 1. Copy static extension files
for (const file of ["manifest.json", "background.js"]) {
  fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
}
for (const dir of ["icons", "_locales", "popup", "options", "content"]) {
  copyDir(path.join(ROOT, dir), path.join(DIST, dir));
}
fs.mkdirSync(path.join(DIST, "offscreen"), { recursive: true });
for (const f of ["offscreen.html", "pcm-worklet.js"]) {
  fs.copyFileSync(
    path.join(ROOT, "offscreen", f),
    path.join(DIST, "offscreen", f),
  );
}

// 2. Bundle offscreen/offscreen.js (includes @huggingface/transformers locally — MV3 CSP safe)
await esbuild.build({
  entryPoints: [path.join(ROOT, "offscreen", "offscreen.js")],
  bundle: true,
  format: "esm",
  target: "chrome128",
  outfile: path.join(DIST, "offscreen", "offscreen.bundle.js"),
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});

// 3. Copy only the Chrome-used onnxruntime-web asyncify WASM & MJS worker into dist/wasm/ (no CDN loading)
const wasmDest = path.join(DIST, "wasm");
fs.mkdirSync(wasmDest, { recursive: true });
const ortCandidates = [
  path.join(ROOT, "node_modules", "onnxruntime-web", "dist"),
  path.join(ROOT, "node_modules", "@huggingface", "transformers", "dist"),
];
let copiedWasm = 0;
for (const dir of ortCandidates) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (/^ort-wasm-simd-threaded\.asyncify\.(wasm|mjs)$/.test(f)) {
      fs.copyFileSync(path.join(dir, f), path.join(wasmDest, f));
      copiedWasm++;
    }
  }
}

console.log(`Built dist/ cleanly (offscreen bundled, ${copiedWasm} local WASM/worker assets).`);
