# Sub Everything

Free, 100% local bilingual subtitle Chrome Extension (Manifest V3) for **YouTube**, **Udemy**, **Coursera**, and any **HTML5 `<video>`** page.

- **Zero API key, zero server cost:** Powered by Chrome Built-in AI (`Translator` API as instant default, `Gemini Nano` automatically recommended when supported, `Qwen WebGPU` optional in v1.5).
- **Invisible on non-video pages:** Injects 0 DOM nodes when a page has no visible `<video>`.
- **Shadow DOM isolated:** Site CSS never breaks subtitle typography or layout; works in fullscreen and drags vertically.
- **Global-ready i18n:** Default English UI (`_locales/en`) + Vietnamese (`_locales/vi`), supporting 15 top target languages.

## Build & Load Unpacked in Chrome

```bash
npm install
npm run build   # builds dist/ with bundled Transformers.js + local ONNX WASM (0 remote CDN code)
```

1. Open `chrome://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `dist/` (`/Users/minhtintrieu/Documents/projects/Personals/sub-everything/dist`)
4. Open any YouTube, Udemy, Coursera, or HTML5 video and click the quiet top-right subtitle icon or press `Alt+S`.
   - Shortcuts while active: `[` previous line · `]` next line · `R` repeat current line.

## Regression Test Suite (8 MV3 E2E & Policy Guards)

Runs a full rebuild (`dist/`) + real Chromium with `--load-extension` (`--headless=new`, ~4s) to verify CWS manifest policy, service worker, Popup UX, 0-DOM non-video pages, Shadow DOM FAB/hide, WebVTT + segmented cues + `LanguageModel` `expectedOutputs` contract + `[`/`]`/`R` shortcuts, live DOM Translator auto-pick, Options page, and Offscreen WASM CSP:

```bash
npm run test:regression   # rebuild dist/ + run all 8 regression tests
npm test                  # fast re-run against existing dist/
npm run test:headed       # watch in visible Chromium
npm run pack:zip          # build + pass all 8 regression tests + zip release
```

## Roadmap

- **v1.0:** Universal HTML5 `textTracks` (HLS/DASH segmented VTT) + YouTube/Udemy/Coursera adapters + Chrome `Translator` & `Gemini Nano` + Shadow DOM HUD + per-site auto-enable & dismiss + saved notes copy.
- **v1.5:** Optional **Qwen WebGPU** (~520 MB) & **Whisper Local Audio** (~70 MB) via MV3 Offscreen Document for browsers/videos without CC tracks.
- **v2.0 (Optional Lifetime Pro $5–$9):** Markdown/Obsidian/Anki export, Custom Glossary, A-B Shadowing Loop, and BYOK (Ollama / Cloud API).
