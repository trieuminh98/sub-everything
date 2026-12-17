// Sub Everything — Universal Content Script (Shadow DOM isolated)
// - Completely invisible on pages with no visible <video> (>= 320x180).
// - Shows a quiet floating logo button on video pages when off (dismissible per domain).
// - Runs 100% local bilingual subtitles via Chrome Translator / Gemini Nano on YouTube, Udemy, Coursera & HTML5 video.

(() => {
  if (window.__subEverythingLoaded) return;
  window.__subEverythingLoaded = true;

  const HOST_ATTR = "data-sub-everything-host";
  const STYLE_ATTR = "data-sub-everything-hide-native";
  const hostName = location.hostname.toLowerCase().replace(/^www\./, "");
  const SITE_ADAPTERS = {
    youtube: {
      match: /(^|\.)youtube\.com$/,
      captionSelector: ".ytp-caption-segment",
      hideNativeCss: ".ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }",
    },
    udemy: {
      match: /(^|\.)udemy\.com$/,
      captionSelector: '[data-purpose="captions-cue-text"], [class*="captions-display-module--captions-cue-text"], [class*="captions-display--captions-cue-text"]',
      hideNativeCss: '[data-purpose="captions-cue-text"], [class*="captions-display-module--captions-container"], [class*="captions-display--captions-container"], .vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }',
    },
    coursera: {
      match: /(^|\.)coursera\.org$/,
      captionSelector: '.rc-Phrase, [data-testid="caption-text"], .vjs-text-track-cue',
      hideNativeCss: '.vjs-text-track-display, [data-testid="caption-text"] { opacity: 0 !important; pointer-events: none !important; }',
    },
    netflix: {
      match: /(^|\.)netflix\.com$/,
      captionSelector: ".player-timedtext-text-container",
      hideNativeCss: ".player-timedtext { opacity: 0 !important; pointer-events: none !important; }",
    },
    primevideo: {
      match: /(^|\.)(primevideo\.com|amazon\.(com|co\.uk|de|jp))$/,
      captionSelector: ".atvwebplayersdk-captions-text",
      hideNativeCss: ".atvwebplayersdk-captions-overlay { opacity: 0 !important; pointer-events: none !important; }",
    },
    vimeo: {
      match: /(^|\.)vimeo\.com$/,
      captionSelector: ".vp-captions span",
      hideNativeCss: ".vp-captions { opacity: 0 !important; pointer-events: none !important; }",
    },
    videojs: {
      match: /(^|\.)(edx\.org|frontendmasters\.com|skillshare\.com|linkedin\.com|pluralsight\.com|bilibili\.com)$/,
      captionSelector: ".vjs-text-track-cue, .bpx-player-subtitle-panel-text, [class*='caption'], [class*='subtitle']",
      hideNativeCss: ".vjs-text-track-display, .bpx-player-subtitle-wrap { opacity: 0 !important; pointer-events: none !important; }",
    },
  };

  function detectSiteKind(hostname) {
    for (const [key, cfg] of Object.entries(SITE_ADAPTERS)) {
      if (cfg.match.test(hostname)) return key;
    }
    return "generic";
  }

  const siteKind = window.__subEverythingForceSite || detectSiteKind(hostName);
  const siteAdapter = SITE_ADAPTERS[siteKind] || null;

  let settings = {
    sourceLang: "auto",
    targetLang: "vi",
    tone: "natural",
    display: "dual",
    size: "md",
    preferredEngine: "auto",
    hymtDownloaded: false,
    autoDomains: {},
    hiddenDomains: {},
    overlayBottomPx: 64,
    studyMode: false,
    autoPause: false,
    customGlossary: [],
    customSelectors: {},
    savedNotes: [],
  };

  let video = null;
  let player = null;
  let shadowHost = null;
  let shadow = null;
  let hideStyle = null;

  let active = false;
  let whisperActive = false;
  let promptOpen = false;
  let cues = [];
  let cueSeenKeys = new Set();
  let activeTextTrack = null;
  let meta = { title: "", channel: "", description: "" };
  let detectedSourceLang = "en";
  let engine = null;
  let translating = false;
  let activeMediaKey = "";
  let liveMode = false;
  let captionObserver = null;
  let lastLiveText = "";
  let liveTranslateSeq = 0;
  let idleTimer = null;
  const liveCache = new Map();
  const liveHistory = [];
  const liveTimeline = [];
  const wordCache = new Map();
  let lastAutoPausedCueId = null;
  let wasPlayingBeforeLookup = false;
  let currentRenderedSrc = "";
  let lookupWordText = "";
  let lookupWordTr = "";
  let lookupSeq = 0;
  let pipWin = null;
  let pipUi = null;
  let interceptedCache = null; // { mediaKey, lang, cues }

  // UI refs inside Shadow DOM
  let ui = {};

  function safeStorageSet(patch) {
    try {
      return chrome.storage?.local?.set(patch)?.catch?.(() => {}) || Promise.resolve();
    } catch {
      return Promise.resolve();
    }
  }

  function safeSendMessage(msg) {
    try {
      return chrome.runtime?.sendMessage(msg)?.catch?.(() => null) || Promise.resolve(null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function cleanSubtitleText(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function findBestVideo() {
    if (siteKind === "youtube") {
      const yt = document.querySelector("video.html5-main-video") || document.querySelector("#movie_player video");
      if (yt) return yt;
    }
    const videos = Array.from(document.querySelectorAll("video")).filter((v) => {
      const r = v.getBoundingClientRect();
      return (r.width >= 320 && r.height >= 180) || v.readyState > 0;
    });
    if (!videos.length) return null;
    // Prioritize playing video first, then largest visible area
    const playing = videos.find((v) => !v.paused && !v.ended);
    if (playing) return playing;
    let best = videos[0];
    let bestArea = -1;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  function findPlayerContainer(v) {
    if (!v) return document.body;
    const fs = document.fullscreenElement;
    if (fs && fs !== v && fs.tagName !== "VIDEO" && fs.contains(v)) return fs;

    const parent = v.parentElement;
    if (!parent || parent === document.documentElement) return document.body;

    // Generic geometry-based walk: pick the outermost ancestor (up to 5 levels)
    // whose bounding box tightly wraps the <video> without relying on site class names.
    const vr = v.getBoundingClientRect();
    let best = parent;
    if (vr.width >= 60 && vr.height >= 40) {
      let cur = parent;
      for (let depth = 0; depth < 5 && cur && cur !== document.body && cur !== document.documentElement; depth++) {
        try {
          const disp = getComputedStyle(cur).display;
          if (disp !== "inline" && disp !== "contents") {
            const cr = cur.getBoundingClientRect();
            const coversVideo = cr.width >= vr.width * 0.9 && cr.height >= vr.height * 0.9;
            const tightToVideo = cr.width <= vr.width * 1.25 + 32 && cr.height <= vr.height * 1.25 + 64;
            if (coversVideo && tightToVideo) best = cur;
          }
        } catch { /* ignore */ }
        cur = cur.parentElement;
      }
    }
    return best && best !== v && best.tagName !== "VIDEO" ? best : (parent || document.body);
  }

  function ensurePositioned(el) {
    if (!el || el === document.body || el === document.documentElement) return;
    try {
      if (getComputedStyle(el).position === "static") el.style.position = "relative";
    } catch { /* ignore */ }
  }

  function getYouTubeVideoId() {
    try {
      const u = new URL(location.href);
      if (u.pathname === "/watch") return u.searchParams.get("v");
      const m = /^\/(?:shorts|live)\/([^/?]+)/.exec(u.pathname);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function getMediaKey(v) {
    if (siteKind === "youtube") return getYouTubeVideoId() || location.href;
    if (siteKind === "udemy") return location.pathname;
    const src = v?.currentSrc || v?.src || "";
    // Ephemeral blob: URLs change between VTT fetch and MSE attach; stabilize on page path
    return `${location.pathname}${location.search}|${src.startsWith("blob:") ? "blob" : src}`;
  }

  function pickHtml5TextTrack(v) {
    const tracks = Array.from(v?.textTracks || []).filter(
      (t) => !t.kind || t.kind === "subtitles" || t.kind === "captions",
    );
    if (!tracks.length) return null;
    const target = (settings.targetLang || "vi").toLowerCase();
    const isTarget = (t) => (t.language || "").toLowerCase().startsWith(target);
    const isEn = (t) => /^en\b/i.test(t.language || "") || /english/i.test(t.label || "");
    return (
      tracks.find((t) => t.mode === "showing" && !isTarget(t)) ||
      tracks.find((t) => isEn(t) && !/auto/i.test(t.label || "")) ||
      tracks.find((t) => isEn(t)) ||
      tracks.find((t) => !isTarget(t)) ||
      tracks[0]
    );
  }

  function getCustomSelector() {
    return String(settings.customSelectors?.[hostName] || "").trim();
  }

  function parseTimestampSec(str, tickRate = 10000000) {
    const s = String(str || "").trim();
    if (!s) return NaN;
    if (/^\d+t$/i.test(s)) return parseInt(s, 10) / tickRate;
    if (/^[\d.]+s$/i.test(s)) return parseFloat(s);
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s);
    if (!m) return NaN;
    const h = Number(m[1] || 0);
    const min = Number(m[2] || 0);
    const sec = Number(m[3] || 0);
    const ms = Number((m[4] || "0").padEnd(3, "0"));
    return h * 3600 + min * 60 + sec + ms / 1000;
  }

  const NON_SUB_URL_RE = /(?:thumb(?:nail)?s?[-_]?sprites?|storyboard|preview[-_]?sprites?|chapters?)\.(?:vtt|srt)(?:[?#]|$)/i;
  const SPRITE_CUE_RE = /\.(?:jpe?g|png|webp|avif)(?:#xywh=\d+,\d+,\d+,\d+)?$/i;

  function parseInterceptedSubtitle(url, body) {
    if (typeof url === "string" && NON_SUB_URL_RE.test(url)) return null;
    const trimmed = String(body || "").trim();
    if (!trimmed) return null;
    let lang = "en";
    try {
      const u = new URL(url, location.href);
      const qLang = u.searchParams.get("lang") || u.searchParams.get("tlang");
      if (qLang) {
        lang = qLang.split("-")[0].toLowerCase();
      } else {
        const pathLang = /\/(en|vi|ja|ko|zh|es|pt|fr|de|id|th|hi|ru|ar|tr)(?:[_-][A-Za-z]{2,4})?\//i.exec(u.pathname);
        if (pathLang) lang = pathLang[1].toLowerCase();
      }
    } catch { /* ignore */ }

    const rawCues = [];

    // 1. YouTube JSON3 ({ events: [...] })
    if (trimmed.startsWith("{")) {
      try {
        const json = JSON.parse(trimmed);
        const events = Array.isArray(json?.events) ? json.events : [];
        for (const ev of events) {
          if (!Array.isArray(ev.segs)) continue;
          const text = cleanSubtitleText(ev.segs.map((s) => s.utf8 || "").join(""));
          if (!text) continue;
          const start = (ev.tStartMs || 0) / 1000;
          const dur = Math.max(0.8, (ev.dDurationMs || 2500) / 1000);
          rawCues.push({ id: rawCues.length, start, end: start + dur, text, translated: "" });
        }
      } catch { return null; }
    } else if (/^WEBVTT\b/i.test(trimmed) || /\d{1,2}:\d{2}[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}/.test(trimmed)) {
      // 2. WebVTT / SRT
      const blocks = trimmed.replace(/\r\n/g, "\n").split(/\n{2,}/);
      for (const blk of blocks) {
        const lines = blk.split("\n").map((l) => l.trim()).filter(Boolean);
        const timeIdx = lines.findIndex((l) => l.includes("-->"));
        if (timeIdx === -1) continue;
        const [a, b] = lines[timeIdx].split("-->").map((p) => p.trim().split(/\s+/)[0]);
        const start = parseTimestampSec(a);
        const end = parseTimestampSec(b);
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        const text = cleanSubtitleText(lines.slice(timeIdx + 1).join(" "));
        if (!text) continue;
        rawCues.push({ id: rawCues.length, start, end: Math.max(start + 0.5, end), text, translated: "" });
      }
    } else if (trimmed.startsWith("<")) {
      // 3. TTML / DFXP (Netflix, Prime, Disney+) or YouTube XML (<text start="" dur="">)
      try {
        const doc = new DOMParser().parseFromString(trimmed, "text/xml");
        const ttEl = doc.querySelector("tt");
        const xmlLang = ttEl?.getAttribute("xml:lang") || ttEl?.getAttribute("lang");
        if (xmlLang) lang = xmlLang.split("-")[0].toLowerCase();
        const tickRate = Number(ttEl?.getAttribute("ttp:tickRate") || ttEl?.getAttribute("tickRate") || 10000000) || 10000000;

        const pNodes = Array.from(doc.querySelectorAll("p[begin], text[start]"));
        for (const node of pNodes) {
          const text = cleanSubtitleText(node.textContent || "");
          if (!text) continue;
          let start = NaN;
          let end = NaN;
          if (node.hasAttribute("begin")) {
            start = parseTimestampSec(node.getAttribute("begin"), tickRate);
            end = node.hasAttribute("end")
              ? parseTimestampSec(node.getAttribute("end"), tickRate)
              : start + (parseTimestampSec(node.getAttribute("dur"), tickRate) || 2.5);
          } else {
            start = parseFloat(node.getAttribute("start") || "NaN");
            end = start + (parseFloat(node.getAttribute("dur") || "2.5") || 2.5);
          }
          if (!Number.isFinite(start)) continue;
          rawCues.push({ id: rawCues.length, start, end: Math.max(start + 0.5, Number.isFinite(end) ? end : start + 2.5), text, translated: "" });
        }
      } catch { return null; }
    }

    if (!rawCues.length) return null;
    // Reject thumbnail sprite VTTs (e.g. Udemy thumb-sprites.vtt with "sprite.jpg#xywh=...")
    const spriteHits = rawCues.slice(0, 5).filter((c) => SPRITE_CUE_RE.test(c.text.trim())).length;
    if (spriteHits >= Math.min(2, rawCues.length)) return null;
    rawCues.sort((a, b) => a.start - b.start);
    return { lang, cues: mergeFragmentedCues(rawCues, lang) };
  }

  window.addEventListener("__sub_everything_net_sub__", (ev) => {
    const detail = ev?.detail;
    if (!detail?.body) return;
    const parsed = parseInterceptedSubtitle(detail.url, detail.body);
    if (!parsed || !parsed.cues.length) return;

    const key = getMediaKey(video);
    // Ignore auto-translated track matching targetLang if we already have source cues
    const target = (settings.targetLang || "vi").split("-")[0].toLowerCase();
    if (parsed.lang === target && interceptedCache?.mediaKey === key && interceptedCache.cues.length > 0) return;

    interceptedCache = { mediaKey: key, lang: parsed.lang, cues: parsed.cues };

    // Upgrade active Live DOM session immediately to full look-ahead cue mode (0ms pre-translation!)
    if (active && liveMode && !whisperActive) {
      stopLiveObserver();
      cues = parsed.cues.map((c) => ({ ...c, translated: "" }));
      detectedSourceLang = parsed.lang || detectedSourceLang;
      const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
      if (ui.hudEngine && engine) {
        ui.hudEngine.textContent = `${engine.name} (${src}→${settings.targetLang})`;
      }
      renderCurrentCue();
      pumpLookAhead();
    } else if (!active && ui.fabWrap) {
      renderUiState();
    }
  });

  function hasDetectableCaptions(v) {
    if (!v) return false;
    if (getCustomSelector()) return true;
    if (interceptedCache?.mediaKey === getMediaKey(v) && interceptedCache.cues.length > 0) return true;
    if (siteKind === "youtube") return Boolean(getYouTubeVideoId() || document.querySelector(".ytp-caption-segment"));
    if (pickHtml5TextTrack(v)) return true;
    if (siteAdapter?.captionSelector && document.querySelector(siteAdapter.captionSelector)) return true;
    if (siteKind === "udemy" && document.querySelector('[data-purpose="captions-dropdown-button"]')) return true;
    return false;
  }

  const CJK_LANGS = new Set(["ja", "zh", "ko"]);
  const SENTENCE_END_RE = /[.?!。？！]["'”’)\]]*$/;

  function mergeFragmentedCues(list, lang = "en") {
    if (!Array.isArray(list) || list.length < 2) return list;
    const isCjk = CJK_LANGS.has(String(lang || "").split("-")[0].toLowerCase());
    const maxChars = isCjk ? 55 : 135;
    const maxDur = 7.0;
    const maxGap = 0.8;
    const joiner = isCjk ? "" : " ";
    const merged = [];

    for (const c of list) {
      const prev = merged[merged.length - 1];
      const canMerge =
        prev &&
        !prev.translated &&
        !c.translated &&
        !SENTENCE_END_RE.test(prev.text) &&
        c.start - prev.end <= maxGap &&
        c.end - prev.start <= maxDur &&
        prev.text.length + c.text.length + joiner.length <= maxChars;
      if (canMerge) {
        prev.end = Math.max(prev.end, c.end);
        prev.text = `${prev.text}${joiner}${c.text}`.replace(/\s+/g, " ").trim();
      } else {
        merged.push({ ...c, id: merged.length });
      }
    }
    return merged;
  }

  function extractCuesFromTrack(track, list = [], seen = new Set(), lang = "en") {
    const raw = track?.cues;
    if (!raw || !raw.length) return 0;
    const incoming = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      const text = cleanSubtitleText(c.text);
      if (!text) continue;
      const start = Number(c.startTime || 0);
      const end = Math.max(start + 0.5, Number(c.endTime || start + 2.5));
      const key = `${start.toFixed(2)}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      incoming.push({ id: list.length + incoming.length, start, end, text, translated: "" });
    }
    if (!incoming.length) return 0;
    incoming.sort((a, b) => a.start - b.start);
    const mergedIncoming = mergeFragmentedCues(incoming, lang);
    for (const c of mergedIncoming) {
      c.id = list.length;
      list.push(c);
    }
    list.sort((a, b) => a.start - b.start);
    return mergedIncoming.length;
  }

  function extractJsonObjectAfter(text, marker) {
    const idx = text.indexOf(marker);
    if (idx === -1) return null;
    const start = text.indexOf("{", idx + marker.length);
    if (start === -1) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
          }
        }
      }
    }
    return null;
  }

  async function fetchYouTubeCaptions(videoId) {
    let playerResp = null;
    try {
      const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, { credentials: "include" });
      const html = await res.text();
      playerResp = extractJsonObjectAfter(html, "ytInitialPlayerResponse = ");
    } catch { /* ignore */ }

    const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const details = playerResp?.videoDetails || {};
    const info = {
      title: details.title || document.title.replace(/\s*-\s*YouTube$/i, ""),
      channel: details.author || "",
      description: String(details.shortDescription || "").replace(/\s+/g, " ").slice(0, 220),
    };
    if (!tracks.length) return { meta: info, lang: "en", cues: [], gated: false, textTrack: null };

    const target = (settings.targetLang || "vi").toLowerCase();
    const pick =
      tracks.find((t) => /^en/i.test(t.languageCode) && t.kind !== "asr") ||
      tracks.find((t) => /^en/i.test(t.languageCode)) ||
      tracks.find((t) => !(t.languageCode || "").toLowerCase().startsWith(target)) ||
      tracks[0];

    try {
      const u = new URL(pick.baseUrl);
      u.searchParams.set("fmt", "json3");
      const capRes = await fetch(u.toString(), { credentials: "include" });
      const raw = await capRes.text();
      if (!raw || !raw.trim().startsWith("{")) {
        return { meta: info, lang: pick.languageCode || "en", cues: [], gated: true, textTrack: null };
      }
      const json = JSON.parse(raw);
      const events = Array.isArray(json?.events) ? json.events : [];
      const out = [];
      for (const ev of events) {
        if (!Array.isArray(ev.segs)) continue;
        const text = cleanSubtitleText(ev.segs.map((s) => s.utf8 || "").join(""));
        if (!text) continue;
        const start = (ev.tStartMs || 0) / 1000;
        const dur = Math.max(0.8, (ev.dDurationMs || 2500) / 1000);
        out.push({ id: out.length, start, end: start + dur, text, translated: "" });
      }
      const merged = mergeFragmentedCues(out, pick.languageCode || "en");
      return { meta: info, lang: pick.languageCode || "en", cues: merged, gated: merged.length === 0, textTrack: null };
    } catch {
      return { meta: info, lang: pick.languageCode || "en", cues: [], gated: true, textTrack: null };
    }
  }

  async function fetchHtml5Captions(v) {
    const info = {
      title: document.title.replace(/\s*\|\s*(Udemy|Coursera)$/i, "").trim(),
      channel: hostName,
      description: "",
    };
    const track = pickHtml5TextTrack(v);
    if (!track) {
      return { meta: info, lang: "en", cues: [], seenKeys: new Set(), gated: siteKind === "udemy" || siteKind === "coursera", textTrack: null };
    }
    if (track.mode === "disabled" || track.mode === "showing") track.mode = "hidden";

    const list = [];
    const seen = new Set();
    const lang = (track.language || "en").split("-")[0].toLowerCase() || "en";
    const deadline = Date.now() + 2200;
    while (Date.now() < deadline) {
      extractCuesFromTrack(track, list, seen, lang);
      if (list.length > 0) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    return { meta: info, lang, cues: list, seenKeys: seen, gated: list.length === 0, textTrack: track };
  }

  const LANG_NAMES = {
    vi: "Vietnamese", en: "English", ja: "Japanese", ko: "Korean", zh: "Chinese",
    es: "Spanish", pt: "Portuguese", fr: "French", de: "German", id: "Indonesian",
    th: "Thai", hi: "Hindi", ru: "Russian", ar: "Arabic", tr: "Turkish",
  };
  const NANO_ATTESTED_LANGS = new Set(["de", "en", "es", "fr", "ja"]);

  const TECH_GLOSSARY_PRESET = [
    "Server Components", "Server Component", "pull request", "merge conflict", "rate limit",
    "TypeScript", "JavaScript", "Kubernetes", "WebAssembly", "PostgreSQL", "GraphQL",
    "Tailwind", "Next.js", "Node.js", "React", "Docker", "Redis", "Prisma", "Webpack", "Vite",
    "middleware", "microservice", "microservices", "webhook", "webhooks", "endpoint", "endpoints",
    "payload", "closure", "closures", "hydration", "latency", "throughput", "benchmark",
    "embedding", "embeddings", "fine-tune", "fine-tuning", "tokenizer", "refactor", "refactoring",
    "boolean", "async", "await", "callback", "props", "JSX", "TSX", "CLI", "CI/CD",
  ];

  // Auto-detect CamelCase (useState, WebGPU), 2-6 letter acronyms (API, LLM, SQL), snake_case / file.ext
  const AUTO_TECH_RE = /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z]{2,6}(?:\/[A-Z]{2,4})?|[a-z0-9]+_[a-z0-9_]+|[a-zA-Z0-9-]+\.(?:tsx?|jsx?|mjs|cjs|json|css|html|py|go|rs|sql|yaml|yml))\b/g;
  const COMMON_CAPS_STOP = new Set(["I", "A", "OK", "TV", "US", "UK", "EU", "AM", "PM", "NO", "YES", "OR", "IN", "ON", "AT", "TO", "BY", "OF", "IF", "IS", "IT", "WE", "HE", "ME", "MY"]);

  let cachedGlossaryKey = "";
  let cachedGlossaryRe = null;

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function getGlossaryRegex(customTerms) {
    const custom = Array.isArray(customTerms) ? customTerms : [];
    const key = custom.join("|");
    if (cachedGlossaryRe && key === cachedGlossaryKey) return cachedGlossaryRe;
    const all = Array.from(new Set([...TECH_GLOSSARY_PRESET, ...custom.map((t) => String(t || "").trim()).filter(Boolean)]))
      .sort((a, b) => b.length - a.length);
    cachedGlossaryKey = key;
    cachedGlossaryRe = all.length
      ? new RegExp(`(?<![A-Za-z0-9_])(?:${all.map(escapeRegex).join("|")})(?![A-Za-z0-9_])`, "gi")
      : null;
    return cachedGlossaryRe;
  }

  function maskGlossaryTerms(text, customTerms) {
    if (!text) return { masked: text, tokens: [] };
    const tokens = [];
    const addToken = (match) => {
      const idx = tokens.length;
      tokens.push(match);
      return `SETERM${idx}X`;
    };
    let out = text;
    const re = getGlossaryRegex(customTerms);
    if (re) out = out.replace(re, (m) => addToken(m));
    out = out.replace(AUTO_TECH_RE, (m) => {
      if (/^SETERM\d+X$/i.test(m) || COMMON_CAPS_STOP.has(m)) return m;
      return addToken(m);
    });
    return { masked: out, tokens };
  }

  function unmaskGlossaryTerms(translated, tokens) {
    if (!translated || !tokens?.length) return translated;
    return translated.replace(/\bSETERM\s*(\d+)\s*X\b/gi, (full, num) => {
      const orig = tokens[Number(num)];
      return orig !== undefined ? orig : full;
    });
  }

  const translatorPrewarmCache = new Map(); // "en->vi" -> Promise<Translator|null>

  // Kick off Translator.create() synchronously during a user click so Chrome allows
  // downloading "downloadable" language packs (which require an active user gesture).
  function prewarmTranslator(srcLang, targetLang) {
    if (typeof self.Translator === "undefined") return null;
    const sLang = (srcLang || "en").split("-")[0].toLowerCase();
    const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
    if (!sLang || !tLang || sLang === tLang) return null;
    const key = `${sLang}->${tLang}`;
    if (translatorPrewarmCache.has(key)) return translatorPrewarmCache.get(key);
    const p = Promise.resolve()
      .then(() => self.Translator.create({ sourceLanguage: sLang, targetLanguage: tLang }))
      .catch(() => {
        translatorPrewarmCache.delete(key);
        return null;
      });
    translatorPrewarmCache.set(key, p);
    return p;
  }

  async function createEngine(srcLang, targetLang, info, tone, preferred, preferFast = false) {
    const sLang = (srcLang || "en").split("-")[0].toLowerCase();
    const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
    const tName = LANG_NAMES[tLang] || tLang;
    const keepTerms = tone === "terms";

    async function tryTranslator() {
      if (typeof self.Translator === "undefined") return null;
      try {
        const key = `${sLang}->${tLang}`;
        let translator = translatorPrewarmCache.has(key) ? await translatorPrewarmCache.get(key) : null;
        if (!translator) {
          const avail = await self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang });
          if (avail === "available" || avail === "downloadable" || avail === "downloading") {
            translator = await self.Translator.create({ sourceLanguage: sLang, targetLanguage: tLang });
          }
        }
        if (translator) {
          return {
            name: "Translator",
            batchSize: 5,
            async translateBatch(batch) {
              const map = new Map();
              for (const c of batch) {
                try {
                  if (keepTerms) {
                    const { masked, tokens } = maskGlossaryTerms(c.text, settings.customGlossary);
                    const res = await translator.translate(masked);
                    map.set(c.id, unmaskGlossaryTerms(String(res || "").trim(), tokens));
                  } else {
                    const res = await translator.translate(c.text);
                    map.set(c.id, String(res || "").trim());
                  }
                } catch { /* skip */ }
              }
              return map;
            },
            destroy() {
              // Keep prewarmed translator reusable across quick toggles unless created ad-hoc
              if (!translatorPrewarmCache.has(key)) {
                try { translator.destroy?.(); } catch { /* ignore */ }
              }
            },
          };
        }
      } catch { /* fall through */ }
      return null;
    }

    async function tryNano() {
      if (typeof self.LanguageModel === "undefined") return null;
      const attestedLang = NANO_ATTESTED_LANGS.has(tLang) ? tLang : "en";
      const expectedOutputs = [{ type: "text", languages: [attestedLang] }];
      try {
        const avail = await self.LanguageModel.availability({ expectedOutputs });
        if (avail === "available" || avail === "downloadable" || avail === "downloading") {
          const customList = Array.isArray(settings.customGlossary) && settings.customGlossary.length
            ? ` Always keep these terms untranslated: ${settings.customGlossary.slice(0, 30).join(", ")}.`
            : "";
          const styleRule = keepTerms
            ? `Keep technical, domain-specific, or well-known English terms intact when natural.${customList}`
            : "Translate into smooth, natural conversational language matching the video tone.";
          const baseSession = await self.LanguageModel.create({
            expectedOutputs,
            initialPrompts: [{
              role: "system",
              content: [
                `You are a subtitle translator. Translate every input line from ${LANG_NAMES[sLang] || sLang} into ${tName}.`,
                `Video: "${info.title}".`,
                styleRule,
                `Output ONLY the ${tName} translation in exact format: [id] translation. Never repeat the source language.`,
              ].join("\n"),
            }],
          });
          return {
            name: "Gemini Nano",
            batchSize: 5,
            async translateBatch(batch, prevContext = []) {
              const ctx = Array.isArray(prevContext) && prevContext.length
                ? `Previous context (do not translate):\n${prevContext.map((p) => `- ${p.text}`).join("\n")}\n\n`
                : "";
              const prompt = `${ctx}${batch.map((c) => `[${c.id}] ${c.text}`).join("\n")}`;
              let sess = baseSession, cloned = false;
              try {
                if (typeof baseSession.clone === "function") {
                  sess = await baseSession.clone();
                  cloned = true;
                }
                const out = await sess.prompt(prompt);
                const map = new Map();
                const lines = String(out || "").split("\n").map((l) => l.trim()).filter(Boolean);
                for (const line of lines) {
                  const m = /^(?:\[(\d+)\]|(\d+)[.):-])\s*(.+)$/.exec(line);
                  if (m) map.set(Number(m[1] ?? m[2]), m[3].trim());
                }
                if (map.size === 0 && lines.length === batch.length) batch.forEach((c, i) => map.set(c.id, lines[i]));
                else if (map.size === 0 && batch.length === 1 && lines.length > 0) map.set(batch[0].id, lines.join(" "));
                return map;
              } finally {
                if (cloned) try { sess.destroy?.(); } catch { /* ignore */ }
              }
            },
            destroy() { try { baseSession.destroy?.(); } catch { /* ignore */ } },
          };
        }
      } catch { /* fall through */ }
      return null;
    }

    function tryQwenOffscreen() {
      let fallbackEngine = null;
      let ready = false;
      let loadFailed = false;
      let lastError = "";

      async function getFallback() {
        if (fallbackEngine) return fallbackEngine;
        fallbackEngine = (await tryTranslator()) || (await tryNano());
        return fallbackEngine;
      }

      // Check/warm Hunyuan-MT in background; serve instant Translator/Nano during cold load or on failure
      const warmPromise = safeSendMessage({ type: "BG_OFFSCREEN_STATUS" }).then((st) => {
        if (st?.qwenReady) {
          ready = true;
          return true;
        }
        return safeSendMessage({ type: "BG_LOAD_QWEN" }).then((r) => {
          ready = Boolean(r?.ok);
          if (!ready) {
            loadFailed = true;
            lastError = r?.error || "Hunyuan-MT load failed";
          } else if (active && ui.hudEngine) {
            ui.hudEngine.textContent = liveMode ? "Hunyuan-MT 1.8B · Live" : `Hunyuan-MT 1.8B (${sLang}→${tLang})`;
          }
          return ready;
        });
      }).catch((e) => {
        loadFailed = true;
        lastError = e?.message || String(e);
        return false;
      });

      return {
        name: "Hunyuan-MT 1.8B",
        batchSize: 3,
        async translateBatch(batch, prevContext) {
          const tokenMap = new Map();
          const prepared = keepTerms
            ? batch.map((c) => {
                const { masked, tokens } = maskGlossaryTerms(c.text, settings.customGlossary);
                tokenMap.set(c.id, tokens);
                return { ...c, text: masked };
              })
            : batch;

          // Instant Translator/Nano bridge while Hunyuan-MT warms up or if it failed to load
          if (!ready) {
            const fb = await getFallback();
            if (fb) {
              if (loadFailed && active && ui.hudEngine) {
                ui.hudEngine.textContent = liveMode ? `${fb.name} · Live` : `${fb.name} (${sLang}→${tLang})`;
              }
              return fb.translateBatch(batch, prevContext);
            }
            if (!loadFailed) await warmPromise;
          }

          const map = new Map();
          if (ready) {
            const res = await safeSendMessage({
              type: "BG_TRANSLATE_QWEN",
              payload: { batch: prepared, prevContext, sourceLang: sLang, targetLang: tLang, tone, meta: info },
            });
            if (res?.ok && Array.isArray(res.entries)) {
              for (const [id, text] of res.entries) {
                const toks = tokenMap.get(id);
                map.set(id, toks?.length ? unmaskGlossaryTerms(text, toks) : text);
              }
            } else if (res?.error) {
              lastError = res.error;
            }
          }

          const missing = batch.filter((c) => !map.has(c.id));
          if (missing.length) {
            const fb = await getFallback();
            if (fb) {
              const fbMap = await fb.translateBatch(missing, prevContext);
              for (const [k, v] of fbMap.entries()) map.set(k, v);
            } else if (map.size === 0 && active && ui.hudEngine) {
              ui.hudEngine.textContent = lastError
                ? `AI error: ${String(lastError).slice(0, 42)}`
                : "Translation unavailable";
            }
          }
          return map;
        },
        destroy() { try { fallbackEngine?.destroy?.(); } catch { /* ignore */ } },
      };
    }

    if (preferred === "qwen") return tryQwenOffscreen();
    if (preferred === "translator" || (preferred === "auto" && (preferFast || !NANO_ATTESTED_LANGS.has(tLang)))) {
      return (await tryTranslator()) || (await tryNano());
    }
    return (await tryNano()) || (await tryTranslator());
  }

  function ensureHideNativeStyle(enabled) {
    if (enabled) {
      if (!hideStyle) {
        hideStyle = document.createElement("style");
        hideStyle.setAttribute(STYLE_ATTR, "1");
        document.head.appendChild(hideStyle);
      }
      const rules = [
        "video::cue { color: transparent !important; background: transparent !important; text-shadow: none !important; }",
      ];
      for (const cfg of Object.values(SITE_ADAPTERS)) {
        if (cfg.hideNativeCss) rules.push(cfg.hideNativeCss);
      }
      const customSel = getCustomSelector();
      if (customSel) {
        rules.push(`${customSel} { opacity: 0 !important; pointer-events: none !important; }`);
      }
      hideStyle.textContent = rules.join("\n");
    } else if (hideStyle) {
      hideStyle.remove();
      hideStyle = null;
    }
  }

  function mountShadowUi() {
    if (shadowHost && shadowHost.isConnected) return;
    shadowHost = document.createElement("div");
    shadowHost.setAttribute(HOST_ATTR, "1");
    Object.assign(shadowHost.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483640",
    });
    shadow = shadowHost.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        :host { all: initial; font-family: "Be Vietnam Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        * { box-sizing: border-box; }
        .fab-wrap { position: absolute; top: 14px; right: 14px; pointer-events: auto; display: none; flex-direction: column; align-items: flex-end; gap: 8px; }
        .fab-wrap.is-visible { display: flex; }
        .fab { position: relative; width: 40px; height: 40px; padding: 0; border-radius: 10px; border: 1px solid oklch(32% 0.012 44); background: oklch(18% 0.011 42); display: grid; place-items: center; cursor: pointer; opacity: 0.72; transition: opacity 140ms ease, transform 140ms ease; }
        .fab:hover, .fab:focus-visible, .fab[aria-expanded="true"] { opacity: 1; transform: translateY(-1px); }
        .fab-dot { position: absolute; top: 6px; right: 6px; width: 7px; height: 7px; border-radius: 999px; background: oklch(74% 0.125 30); display: none; }
        .fab-dot.is-visible { display: block; }
        .prompt-card { width: 280px; padding: 14px; border-radius: 10px; background: oklch(98.8% 0.0045 80); color: oklch(21% 0.012 38); border: 1px solid oklch(86% 0.009 55); box-shadow: 0 14px 28px oklch(14% 0.01 40 / 0.4); display: none; flex-direction: column; gap: 10px; }
        .prompt-card.is-open { display: flex; }
        .prompt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 14px; font-weight: 600; }
        .prompt-close { width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: oklch(45% 0.013 45); cursor: pointer; font-size: 14px; }
        .prompt-desc { margin: 0; font-size: 12.5px; color: oklch(45% 0.013 45); line-height: 1.45; }
        .prompt-cta { min-height: 40px; padding: 0 12px; border: 0; border-radius: 8px; background: oklch(18% 0.011 42); color: oklch(96.5% 0.006 70); font-size: 13px; font-weight: 600; cursor: pointer; }
        .prompt-cta:disabled { opacity: 0.55; cursor: not-allowed; }
        .prompt-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: oklch(45% 0.013 45); }
        .prompt-foot label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
        .prompt-dismiss { border: 0; background: transparent; color: oklch(45% 0.013 45); font-size: 12px; cursor: pointer; padding: 2px 0; }
        .prompt-dismiss:hover { text-decoration: underline; }
        .hud { position: absolute; top: 14px; right: 14px; max-width: calc(100% - 28px); pointer-events: auto; display: none; flex-wrap: wrap; align-items: center; gap: 5px; padding: 4px 8px 4px 10px; border-radius: 8px; background: oklch(18% 0.011 42 / 0.94); border: 1px solid oklch(32% 0.012 44); color: oklch(96.5% 0.006 70); transition: opacity 150ms ease; }
        .hud.is-visible { display: flex; }
        .hud.is-idle { opacity: 0.16; }
        .hud:hover, .hud:focus-within { opacity: 1; }
        .hud-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: oklch(78% 0.01 62); white-space: nowrap; }
        .hud-dot { width: 7px; height: 7px; border-radius: 999px; background: oklch(74% 0.125 30); }
        .hud-btn { min-height: 28px; padding: 0 8px; border-radius: 6px; border: 1px solid oklch(30% 0.012 44); background: transparent; color: oklch(88% 0.006 70); font-size: 11.5px; font-weight: 500; cursor: pointer; white-space: nowrap; }
        .hud-btn:hover { background: oklch(24% 0.012 42); color: oklch(96.5% 0.006 70); }
        .hud-btn[aria-pressed="true"] { background: oklch(26% 0.02 38); border-color: oklch(74% 0.125 30 / 0.55); color: oklch(91% 0.095 82); }
        .hud-close { border-color: transparent; color: oklch(78% 0.01 62); min-width: 28px; padding: 0; }
        .sub-overlay { position: absolute; left: 50%; bottom: 64px; transform: translateX(-50%); max-width: 84%; pointer-events: auto; text-align: center; cursor: grab; touch-action: none; display: none; }
        .sub-overlay.is-visible { display: block; }
        .sub-box { background: oklch(13% 0.009 42); border: 1px solid oklch(32% 0.012 44); border-radius: 8px; padding: 9px 15px 10px; }
        .sub-src { color: oklch(96.5% 0.006 70); font-size: var(--sub-src-size, 15px); font-weight: 400; line-height: 1.45; }
        .sub-src.is-hidden { display: none; }
        .sub-tr { margin-top: 3px; color: oklch(91% 0.095 82); font-size: var(--sub-tr-size, 18px); font-weight: 600; line-height: 1.5; padding-block: 0.06em; transition: filter 140ms ease, opacity 140ms ease; }
        .sub-overlay.is-study:not(.is-paused):not(.is-word-open) .sub-tr { filter: blur(6px); opacity: 0.72; }
        .sub-overlay.is-study:hover .sub-tr,
        .sub-overlay.is-study.is-paused .sub-tr,
        .sub-overlay.is-study.is-word-open .sub-tr { filter: none; opacity: 1; }
        .se-word { cursor: pointer; border-radius: 3px; padding: 0 1px; transition: background 100ms ease, color 100ms ease; }
        .se-word:hover, .se-word.is-selected { background: oklch(74% 0.125 30 / 0.28); color: oklch(98% 0.005 70); }
        .word-pop { position: absolute; left: 50%; bottom: calc(100% + 8px); transform: translateX(-50%); min-width: 230px; max-width: 340px; padding: 10px 12px; border-radius: 8px; background: oklch(18% 0.011 42); border: 1px solid oklch(74% 0.125 30 / 0.6); color: oklch(96.5% 0.006 70); box-shadow: 0 10px 24px oklch(10% 0.01 40 / 0.55); text-align: left; display: none; cursor: default; }
        .word-pop.is-open { display: block; }
        .word-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .word-pop-term { font-size: 14px; font-weight: 600; color: oklch(96.5% 0.006 70); }
        .word-pop-tr { margin-top: 4px; font-size: 14px; font-weight: 600; color: oklch(91% 0.095 82); line-height: 1.4; }
        .word-pop-actions { margin-top: 8px; display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
        .word-pop-btn { min-height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid oklch(32% 0.012 44); background: transparent; color: oklch(96.5% 0.006 70); font-size: 11.5px; font-weight: 500; white-space: nowrap; cursor: pointer; }
        .word-pop-btn:hover { background: oklch(24% 0.012 42); }
        .word-pop-close { border: 0; background: transparent; color: oklch(78% 0.01 62); cursor: pointer; font-size: 13px; padding: 2px 4px; }
        .hud-btn.is-hidden { display: none; }
      </style>

      <div class="fab-wrap" id="fab-wrap">
        <button class="fab" id="fab" type="button" aria-expanded="false" title="Sub Everything (Alt+S)">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <rect x="4" y="7" width="11" height="3.2" rx="1.6" fill="#f5f1ea"/>
            <rect x="4" y="13.4" width="16" height="3.6" rx="1.8" fill="#f2cf7e"/>
          </svg>
          <span class="fab-dot" id="fab-dot"></span>
        </button>
        <div class="prompt-card" id="prompt-card" role="dialog">
          <div class="prompt-head">
            <span id="prompt-title">Enable bilingual subtitles?</span>
            <button class="prompt-close" id="prompt-close" type="button" aria-label="Close">✕</button>
          </div>
          <p class="prompt-desc" id="prompt-desc">Captions detected on this video. Click once to translate locally.</p>
          <button class="prompt-cta" id="prompt-cta" type="button">Enable subtitles</button>
          <div class="prompt-foot">
            <label><input type="checkbox" id="prompt-auto" /> <span>Always on this site</span></label>
            <div style="display:flex;gap:10px;align-items:center">
              <button class="prompt-dismiss" id="prompt-pick" type="button">Pick sub</button>
              <button class="prompt-dismiss" id="prompt-dismiss" type="button">Hide</button>
            </div>
          </div>
        </div>
      </div>

      <div class="hud" id="hud" role="toolbar">
        <span class="hud-status"><span class="hud-dot"></span><span id="hud-engine">Loading…</span></span>
        <button class="hud-btn" id="hud-study" type="button" aria-pressed="false" title="Study Mode: blur translation until pause, click words to look up, A/S/D keys">Study</button>
        <button class="hud-btn is-hidden" id="hud-autopause" type="button" aria-pressed="false" title="Auto-pause at the end of each subtitle line">⏸ Line</button>
        <button class="hud-btn" id="hud-pip" type="button" aria-pressed="false" title="Open always-on-top floating subtitle bar (Document PiP)">PiP</button>
        <button class="hud-btn" id="hud-tone" type="button" aria-pressed="false">Natural</button>
        <button class="hud-btn" id="hud-display" type="button" aria-pressed="true">Bilingual</button>
        <button class="hud-btn" id="hud-save" type="button">Save</button>
        <button class="hud-btn hud-close" id="hud-close" type="button" aria-label="Close">✕</button>
      </div>

      <div class="sub-overlay" id="sub-overlay" title="Drag vertically to reposition">
        <div class="word-pop" id="word-pop" role="dialog" aria-label="Word lookup">
          <div class="word-pop-head">
            <span class="word-pop-term" id="word-pop-term"></span>
            <button class="word-pop-close" id="word-pop-close" type="button" aria-label="Close lookup">✕</button>
          </div>
          <div class="word-pop-tr" id="word-pop-tr">…</div>
          <div class="word-pop-actions">
            <button class="word-pop-btn" id="word-pop-keep" type="button" title="Keep this term untranslated in Keep Terms mode">Keep term</button>
            <button class="word-pop-btn" id="word-pop-save" type="button">Save word</button>
          </div>
        </div>
        <div class="sub-box">
          <div class="sub-src" id="sub-src"></div>
          <div class="sub-tr" id="sub-tr"></div>
        </div>
      </div>
    `;

    ui = {
      fabWrap: shadow.getElementById("fab-wrap"),
      fab: shadow.getElementById("fab"),
      fabDot: shadow.getElementById("fab-dot"),
      promptCard: shadow.getElementById("prompt-card"),
      promptTitle: shadow.getElementById("prompt-title"),
      promptDesc: shadow.getElementById("prompt-desc"),
      promptCta: shadow.getElementById("prompt-cta"),
      promptClose: shadow.getElementById("prompt-close"),
      promptAuto: shadow.getElementById("prompt-auto"),
      promptPick: shadow.getElementById("prompt-pick"),
      promptDismiss: shadow.getElementById("prompt-dismiss"),
      hud: shadow.getElementById("hud"),
      hudEngine: shadow.getElementById("hud-engine"),
      hudStudy: shadow.getElementById("hud-study"),
      hudAutoPause: shadow.getElementById("hud-autopause"),
      hudPip: shadow.getElementById("hud-pip"),
      hudTone: shadow.getElementById("hud-tone"),
      hudDisplay: shadow.getElementById("hud-display"),
      hudSave: shadow.getElementById("hud-save"),
      hudClose: shadow.getElementById("hud-close"),
      subOverlay: shadow.getElementById("sub-overlay"),
      subSrc: shadow.getElementById("sub-src"),
      subTr: shadow.getElementById("sub-tr"),
      wordPop: shadow.getElementById("word-pop"),
      wordPopTerm: shadow.getElementById("word-pop-term"),
      wordPopTr: shadow.getElementById("word-pop-tr"),
      wordPopKeep: shadow.getElementById("word-pop-keep"),
      wordPopSave: shadow.getElementById("word-pop-save"),
      wordPopClose: shadow.getElementById("word-pop-close"),
    };

    ui.fab.addEventListener("click", (e) => {
      e.stopPropagation();
      promptOpen = !promptOpen;
      renderUiState();
    });
    ui.promptClose.addEventListener("click", (e) => {
      e.stopPropagation();
      promptOpen = false;
      renderUiState();
    });
    ui.promptPick.addEventListener("click", (e) => {
      e.stopPropagation();
      promptOpen = false;
      renderUiState();
      startSubtitlePicker();
    });
    ui.promptDismiss.addEventListener("click", async (e) => {
      e.stopPropagation();
      promptOpen = false;
      settings.hiddenDomains = { ...(settings.hiddenDomains || {}), [hostName]: true };
      await safeStorageSet({ hiddenDomains: settings.hiddenDomains });
      renderUiState();
    });
    ui.promptCta.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (ui.promptAuto.checked && hostName) {
        settings.autoDomains = { ...(settings.autoDomains || {}), [hostName]: true };
        await safeStorageSet({ autoDomains: settings.autoDomains });
      }
      promptOpen = false;
      await startSubtitles();
    });

    ui.hudStudy.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.studyMode = !settings.studyMode;
      if (!settings.studyMode) closeWordPopup(false);
      await safeStorageSet({ studyMode: settings.studyMode });
      renderUiState();
      if (currentRenderedSrc) setSourceText(currentRenderedSrc);
    });
    ui.hudAutoPause.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.autoPause = !settings.autoPause;
      lastAutoPausedCueId = null;
      await safeStorageSet({ autoPause: settings.autoPause });
      renderUiState();
    });
    ui.hudPip.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleDocumentPip();
    });
    ui.hudTone.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.tone = settings.tone === "natural" ? "terms" : "natural";
      await safeStorageSet({ tone: settings.tone });
      await rebuildEngineAndRetranslate();
    });
    ui.hudDisplay.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.display = settings.display === "dual" ? "target" : "dual";
      await safeStorageSet({ display: settings.display });
      renderUiState();
    });
    ui.hudSave.addEventListener("click", async (e) => {
      e.stopPropagation();
      const src = ui.subSrc.textContent || "";
      const tr = ui.subTr.textContent || "";
      if (!src && !tr) return;
      const entry = {
        time: formatTime(video?.currentTime || 0),
        src,
        translated: tr,
        title: meta.title || document.title,
        domain: hostName,
      };
      const next = [...(settings.savedNotes || []), entry].slice(-200);
      settings.savedNotes = next;
      await safeStorageSet({ savedNotes: next });
      ui.hudSave.textContent = "Saved ✓";
      setTimeout(() => { if (ui.hudSave) ui.hudSave.textContent = "Save"; }, 1200);
    });
    ui.hudClose.addEventListener("click", (e) => {
      e.stopPropagation();
      stopSubtitles();
    });

    // Click-to-lookup word inside source subtitle when Study Mode is active
    ui.subSrc.addEventListener("click", (e) => {
      const wordEl = e.target?.closest?.(".se-word");
      if (!wordEl || !settings.studyMode) return;
      e.stopPropagation();
      openWordPopup(wordEl.dataset.word || wordEl.textContent || "", wordEl);
    });
    ui.wordPopClose.addEventListener("click", (e) => {
      e.stopPropagation();
      closeWordPopup(true);
    });
    ui.wordPopKeep.addEventListener("click", async (e) => {
      e.stopPropagation();
      const term = lookupWordText.trim();
      if (!term) return;
      const existing = Array.isArray(settings.customGlossary) ? settings.customGlossary : [];
      if (!existing.some((t) => t.toLowerCase() === term.toLowerCase())) {
        settings.customGlossary = [...existing, term].slice(-200);
      }
      settings.tone = "terms";
      await safeStorageSet({ customGlossary: settings.customGlossary, tone: "terms" });
      ui.wordPopKeep.textContent = "Kept ✓";
      setTimeout(() => { if (ui.wordPopKeep) ui.wordPopKeep.textContent = "Keep term"; }, 1200);
      await rebuildEngineAndRetranslate();
    });
    ui.wordPopSave.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!lookupWordText) return;
      const entry = {
        time: formatTime(video?.currentTime || 0),
        src: lookupWordText,
        translated: lookupWordTr || "",
        context: currentRenderedSrc,
        title: meta.title || document.title,
        domain: hostName,
      };
      const next = [...(settings.savedNotes || []), entry].slice(-200);
      settings.savedNotes = next;
      await safeStorageSet({ savedNotes: next });
      ui.wordPopSave.textContent = "Saved ✓";
      setTimeout(() => { if (ui.wordPopSave) ui.wordPopSave.textContent = "Save word"; }, 1200);
    });

    // Vertical drag for subtitle overlay (skip when clicking words or lookup dialog)
    let dragY = 0, startBottom = settings.overlayBottomPx || 64;
    ui.subOverlay.addEventListener("pointerdown", (e) => {
      if (e.target?.closest?.(".se-word, .word-pop")) return;
      dragY = e.clientY;
      startBottom = parseFloat(ui.subOverlay.style.bottom) || settings.overlayBottomPx || 64;
      ui.subOverlay.setPointerCapture(e.pointerId);
    });
    ui.subOverlay.addEventListener("pointermove", (e) => {
      if (!ui.subOverlay.hasPointerCapture(e.pointerId)) return;
      const next = Math.max(44, Math.min(280, Math.round(startBottom + (dragY - e.clientY))));
      ui.subOverlay.style.bottom = `${next}px`;
      settings.overlayBottomPx = next;
    });
    ui.subOverlay.addEventListener("pointerup", () => {
      safeStorageSet({ overlayBottomPx: settings.overlayBottomPx });
    });

    ensurePositioned(player);
    player.appendChild(shadowHost);
    player.addEventListener("mousemove", resetHudIdle, { passive: true });
    renderUiState();
  }

  function resetHudIdle() {
    if (!ui.hud) return;
    ui.hud.classList.remove("is-idle");
    clearTimeout(idleTimer);
    if (active) idleTimer = setTimeout(() => ui.hud?.classList.add("is-idle"), 2400);
  }

  function renderUiState() {
    if (!ui.fabWrap) return;
    const isHiddenDomain = Boolean(settings.hiddenDomains?.[hostName]);
    const hasCC = hasDetectableCaptions(video);

    ui.fabWrap.classList.toggle("is-visible", Boolean(video) && !active && !isHiddenDomain);
    ui.fabDot.classList.toggle("is-visible", !hasCC);
    ui.fab.setAttribute("aria-expanded", String(promptOpen));
    ui.promptCard.classList.toggle("is-open", promptOpen && !active);
    ui.promptAuto.checked = Boolean(settings.autoDomains?.[hostName]);

    if (hasCC) {
      ui.promptTitle.textContent = "Enable bilingual subtitles?";
      ui.promptDesc.textContent = "Captions detected on this video. Click once to translate 100% locally.";
      ui.promptCta.textContent = "Enable subtitles";
      ui.promptCta.disabled = false;
    } else {
      ui.promptTitle.textContent = "No captions detected";
      ui.promptDesc.textContent = "No CC track found. Click the Sub Everything toolbar icon to start local Whisper AI audio (~70 MB, 1-time).";
      ui.promptCta.textContent = "Try live DOM captions";
      ui.promptCta.disabled = false;
    }

    ui.hud.classList.toggle("is-visible", active);
    ui.hudStudy.setAttribute("aria-pressed", String(Boolean(settings.studyMode)));
    ui.hudAutoPause.classList.toggle("is-hidden", !settings.studyMode);
    ui.hudAutoPause.setAttribute("aria-pressed", String(Boolean(settings.autoPause)));
    const canPip = typeof window.documentPictureInPicture?.requestWindow === "function" && window.top === window;
    ui.hudPip.classList.toggle("is-hidden", !canPip);
    ui.hudPip.setAttribute("aria-pressed", String(Boolean(pipWin && !pipWin.closed)));
    ui.hudTone.textContent = settings.tone === "terms" ? "Keep Terms" : "Natural";
    ui.hudTone.setAttribute("aria-pressed", String(settings.tone === "terms"));
    ui.hudDisplay.textContent = settings.display === "dual" ? "Bilingual" : "Target only";
    ui.hudDisplay.setAttribute("aria-pressed", String(settings.display === "dual"));

    const sizes = { sm: ["13px", "15.5px"], md: ["15px", "18px"], lg: ["17.5px", "21px"] }[settings.size] || ["15px", "18px"];
    ui.subOverlay.style.setProperty("--sub-src-size", sizes[0]);
    ui.subOverlay.style.setProperty("--sub-tr-size", sizes[1]);
    ui.subOverlay.style.bottom = `${settings.overlayBottomPx || 64}px`;
    ui.subOverlay.classList.toggle("is-study", Boolean(settings.studyMode));
    ui.subOverlay.classList.toggle("is-paused", Boolean(video?.paused));
    ui.subSrc.classList.toggle("is-hidden", settings.display === "target");
  }

  function syncPlayState() {
    if (!ui.subOverlay) return;
    const paused = Boolean(video?.paused);
    ui.subOverlay.classList.toggle("is-paused", paused);
    if (pipUi) {
      pipUi.wrap.classList.toggle("is-paused", paused);
      pipUi.playBtn.textContent = paused ? "▶" : "⏸";
    }
  }

  function syncPipSubtitle(srcText, trText) {
    if (!pipUi || !pipWin || pipWin.closed) return;
    pipUi.src.textContent = srcText || "";
    pipUi.src.style.display = settings.display === "target" ? "none" : "block";
    pipUi.tr.textContent = trText || "";
    pipUi.wrap.classList.toggle("is-study", Boolean(settings.studyMode));
    pipUi.wrap.classList.toggle("is-paused", Boolean(video?.paused));
  }

  function closeDocumentPip() {
    if (pipWin && !pipWin.closed) {
      try { pipWin.close(); } catch { /* ignore */ }
    }
    pipWin = null;
    pipUi = null;
    if (ui.hudPip) ui.hudPip.setAttribute("aria-pressed", "false");
  }

  async function toggleDocumentPip() {
    if (pipWin && !pipWin.closed) {
      closeDocumentPip();
      return;
    }
    if (typeof window.documentPictureInPicture?.requestWindow !== "function") return;
    try {
      const win = await window.documentPictureInPicture.requestWindow({ width: 520, height: 148 });
      pipWin = win;
      win.document.title = `Sub Everything — ${meta.title || hostName}`;
      win.document.body.style.margin = "0";
      win.document.body.innerHTML = `
        <style>
          * { box-sizing: border-box; }
          body { margin: 0; background: oklch(14% 0.01 42); color: oklch(96.5% 0.006 70); font-family: "Be Vietnam Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; height: 100vh; display: flex; flex-direction: column; }
          .pip-wrap { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 10px 14px 12px; gap: 8px; }
          .pip-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: oklch(72% 0.01 62); }
          .pip-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .pip-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
          .pip-btn { min-height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid oklch(30% 0.012 44); background: transparent; color: oklch(96.5% 0.006 70); font-size: 11.5px; cursor: pointer; }
          .pip-btn:hover { background: oklch(22% 0.012 42); }
          .pip-lines { flex: 1; display: flex; flex-direction: column; justify-content: center; text-align: center; gap: 4px; }
          .pip-src { font-size: 14px; color: oklch(94% 0.006 70); line-height: 1.4; }
          .pip-tr { font-size: 16.5px; font-weight: 600; color: oklch(91% 0.095 82); line-height: 1.45; transition: filter 140ms ease; }
          .pip-wrap.is-study:not(.is-paused) .pip-tr { filter: blur(6px); }
          .pip-wrap.is-study:hover .pip-tr, .pip-wrap.is-study.is-paused .pip-tr { filter: none; }
        </style>
        <div class="pip-wrap" id="pip-wrap">
          <div class="pip-bar">
            <span class="pip-title" id="pip-title"></span>
            <div class="pip-actions">
              <button class="pip-btn" id="pip-play" type="button" title="Play / Pause">⏸</button>
              <button class="pip-btn" id="pip-repeat" type="button" title="Repeat line (S)">↺</button>
              <button class="pip-btn" id="pip-save" type="button">Save</button>
            </div>
          </div>
          <div class="pip-lines">
            <div class="pip-src" id="pip-src"></div>
            <div class="pip-tr" id="pip-tr"></div>
          </div>
        </div>
      `;
      pipUi = {
        wrap: win.document.getElementById("pip-wrap"),
        title: win.document.getElementById("pip-title"),
        playBtn: win.document.getElementById("pip-play"),
        repeatBtn: win.document.getElementById("pip-repeat"),
        saveBtn: win.document.getElementById("pip-save"),
        src: win.document.getElementById("pip-src"),
        tr: win.document.getElementById("pip-tr"),
      };
      pipUi.title.textContent = meta.title || document.title || hostName;
      pipUi.playBtn.addEventListener("click", () => {
        if (!video) return;
        if (video.paused) video.play?.().catch(() => {});
        else video.pause?.();
        syncPlayState();
      });
      pipUi.repeatBtn.addEventListener("click", () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
      });
      pipUi.saveBtn.addEventListener("click", () => {
        ui.hudSave?.click();
        pipUi.saveBtn.textContent = "Saved ✓";
        setTimeout(() => { if (pipUi?.saveBtn) pipUi.saveBtn.textContent = "Save"; }, 1200);
      });
      win.addEventListener("pagehide", () => {
        pipWin = null;
        pipUi = null;
        if (ui.hudPip) ui.hudPip.setAttribute("aria-pressed", "false");
      });
      if (ui.hudPip) ui.hudPip.setAttribute("aria-pressed", "true");
      syncPlayState();
      syncPipSubtitle(currentRenderedSrc || ui.subSrc?.textContent || "", ui.subTr?.textContent || "");
    } catch {
      closeDocumentPip();
    }
  }

  function setSourceText(text) {
    currentRenderedSrc = text || "";
    if (!ui.subSrc) return;
    if (!settings.studyMode || !currentRenderedSrc) {
      ui.subSrc.textContent = currentRenderedSrc;
      return;
    }
    const lang = settings.sourceLang === "auto" ? (detectedSourceLang || "en") : settings.sourceLang;
    const frag = document.createDocumentFragment();
    try {
      if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
        const seg = new Intl.Segmenter(lang, { granularity: "word" });
        for (const part of seg.segment(currentRenderedSrc)) {
          if (part.isWordLike) {
            const span = document.createElement("span");
            span.className = "se-word";
            span.dataset.word = part.segment;
            span.textContent = part.segment;
            frag.appendChild(span);
          } else {
            frag.appendChild(document.createTextNode(part.segment));
          }
        }
      } else {
        for (const tok of currentRenderedSrc.split(/(\s+)/)) {
          if (/\S/.test(tok)) {
            const span = document.createElement("span");
            span.className = "se-word";
            span.dataset.word = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || tok;
            span.textContent = tok;
            frag.appendChild(span);
          } else {
            frag.appendChild(document.createTextNode(tok));
          }
        }
      }
      ui.subSrc.textContent = "";
      ui.subSrc.appendChild(frag);
    } catch {
      ui.subSrc.textContent = currentRenderedSrc;
    }
  }

  function closeWordPopup(resumeIfWasPlaying) {
    if (!ui.wordPop) return;
    const wasOpen = ui.wordPop.classList.contains("is-open");
    ui.wordPop.classList.remove("is-open");
    ui.subOverlay?.classList.remove("is-word-open");
    ui.subSrc?.querySelectorAll(".se-word.is-selected").forEach((el) => el.classList.remove("is-selected"));
    lookupWordText = "";
    lookupWordTr = "";
    if (wasOpen && resumeIfWasPlaying && wasPlayingBeforeLookup && video?.paused) {
      video.play?.().catch(() => {});
    }
    wasPlayingBeforeLookup = false;
  }

  async function openWordPopup(rawWord, wordEl) {
    const word = String(rawWord || "").trim();
    if (!word || !ui.wordPop) return;
    if (!ui.wordPop.classList.contains("is-open")) {
      wasPlayingBeforeLookup = Boolean(video && !video.paused);
    }
    if (video && !video.paused) video.pause();
    syncPlayState();

    ui.subSrc?.querySelectorAll(".se-word.is-selected").forEach((el) => el.classList.remove("is-selected"));
    wordEl?.classList.add("is-selected");
    lookupWordText = word;
    lookupWordTr = "";
    ui.wordPopTerm.textContent = word;
    ui.wordPopSave.textContent = "Save word";
    ui.wordPop.classList.add("is-open");
    ui.subOverlay.classList.add("is-word-open");

    const cacheKey = `${word.toLowerCase()}|${settings.targetLang}`;
    if (wordCache.has(cacheKey)) {
      lookupWordTr = wordCache.get(cacheKey);
      ui.wordPopTr.textContent = lookupWordTr;
      return;
    }

    ui.wordPopTr.textContent = "…";
    const seq = ++lookupSeq;
    try {
      let tr = "";
      if (engine) {
        const map = await engine.translateBatch([{ id: 1, text: word }], []);
        tr = String(map.get(1) || "").trim();
      }
      if (seq !== lookupSeq || !ui.wordPop.classList.contains("is-open")) return;
      lookupWordTr = tr || word;
      wordCache.set(cacheKey, lookupWordTr);
      ui.wordPopTr.textContent = lookupWordTr;
    } catch {
      if (seq === lookupSeq && ui.wordPop) ui.wordPopTr.textContent = "Lookup unavailable";
    }
  }

  function stopLiveObserver() {
    if (captionObserver) {
      captionObserver.disconnect();
      captionObserver = null;
    }
    liveMode = false;
  }

  function detachTrackListener() {
    if (activeTextTrack) {
      try { activeTextTrack.removeEventListener("cuechange", onTrackCueChange); } catch { /* ignore */ }
      activeTextTrack = null;
    }
  }

  function onTrackCueChange() {
    if (!active || !activeTextTrack) return;
    const added = extractCuesFromTrack(activeTextTrack, cues, cueSeenKeys);
    if (added > 0 && liveMode) {
      stopLiveObserver();
      if (ui.hudEngine) ui.hudEngine.textContent = `${engine?.name || "AI"} (${detectedSourceLang}→${settings.targetLang})`;
    }
    if (!liveMode) {
      renderCurrentCue();
      pumpLookAhead();
    }
  }

  function readLiveDomCaptionText() {
    const customSel = getCustomSelector();
    if (customSel) {
      try {
        const nodes = Array.from(document.querySelectorAll(customSel));
        if (nodes.length) return cleanSubtitleText(nodes.map((n) => n.textContent || "").join(" "));
        return "";
      } catch { /* fall through */ }
    }
    if (siteAdapter?.captionSelector) {
      const scope = siteKind === "youtube" ? player : document;
      const nodes = Array.from(scope.querySelectorAll(siteAdapter.captionSelector));
      if (nodes.length) return cleanSubtitleText(nodes.map((n) => n.textContent || "").join(" "));
    }
    return cleanSubtitleText(Array.from(player.querySelectorAll('[class*="caption"], [class*="subtitle"]')).filter((n) => n.children.length === 0).map((n) => n.textContent || "").join(" "));
  }

  // Click-to-Pick Selector (stable semantic selector generator + Shadow DOM highlighter)
  const SEMANTIC_SUB_CLASS_RE = /(?:caption|subtitle|timedtext|cue|lyric|track|sub[-_]?text|sub[-_]?line)/i;
  const HASH_CLASS_RE = /(?:^(?:css|sc|jss|styled|emotion)-[a-z0-9]+$|__[a-f0-9]{5,}$|^[a-z]{1,3}[A-Z0-9]{5,}$)/;

  function cssEscapeIdent(val) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(val);
    return String(val).replace(/([^\w-])/g, "\\$1");
  }

  function isStableClass(cls) {
    if (!cls || cls.length < 2 || cls.length > 48) return false;
    if (HASH_CLASS_RE.test(cls)) return false;
    if (/^(?:is-|has-|active|visible|hidden|show|open|hover|focus)/.test(cls)) return false;
    return true;
  }

  function buildStableSelector(rawEl) {
    if (!rawEl || rawEl.nodeType !== 1) return "";
    let el = rawEl;
    // Climb out of inline formatting / leaf span into semantic caption container if immediate parent matches
    for (let step = 0; step < 2 && el.parentElement && el.parentElement !== document.body; step++) {
      const tag = el.tagName.toLowerCase();
      const parentCls = Array.from(el.parentElement.classList || []);
      const parentSemantic = parentCls.some((c) => SEMANTIC_SUB_CLASS_RE.test(c) && isStableClass(c));
      if ((tag === "span" || tag === "b" || tag === "i" || tag === "font" || tag === "p") && parentSemantic) {
        el = el.parentElement;
      } else {
        break;
      }
    }

    // 1. Stable semantic data attributes
    for (const attr of ["data-testid", "data-purpose", "data-uia", "data-cue", "data-subtitle"]) {
      const val = el.getAttribute(attr);
      if (val && val.length <= 64) return `[${attr}="${val.replace(/"/g, '\\"')}"]`;
    }

    // 2. Semantic subtitle class
    const classes = Array.from(el.classList || []).filter(isStableClass);
    const semanticCls = classes.find((c) => SEMANTIC_SUB_CLASS_RE.test(c));
    if (semanticCls) return `.${cssEscapeIdent(semanticCls)}`;

    // 3. Stable id (non-numeric)
    if (el.id && !/\d{4,}/.test(el.id) && el.id.length <= 40) {
      return `#${cssEscapeIdent(el.id)}`;
    }

    // 4. Non-hash class combo
    if (classes.length > 0) {
      return classes.slice(0, 2).map((c) => `.${cssEscapeIdent(c)}`).join("");
    }

    // 5. Fallback: short structural path (no :nth-child on leaf so multi-line cues still match)
    const parts = [];
    let cur = el;
    for (let i = 0; i < 3 && cur && cur !== document.body && cur !== document.documentElement; i++) {
      const t = cur.tagName.toLowerCase();
      const c = Array.from(cur.classList || []).filter(isStableClass)[0];
      parts.unshift(c ? `${t}.${cssEscapeIdent(c)}` : t);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  let pickerHost = null;
  let pickerCleanup = null;

  function stopSubtitlePicker() {
    if (pickerCleanup) {
      pickerCleanup();
      pickerCleanup = null;
    }
    if (pickerHost) {
      pickerHost.remove();
      pickerHost = null;
    }
  }

  function startSubtitlePicker() {
    stopSubtitlePicker();
    pickerHost = document.createElement("div");
    pickerHost.setAttribute("data-sub-everything-picker", "1");
    Object.assign(pickerHost.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483647",
    });
    const pShadow = pickerHost.attachShadow({ mode: "open" });
    pShadow.innerHTML = `
      <style>
        :host { all: initial; font-family: "Be Vietnam Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        .pick-bar { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); pointer-events: auto; display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: 10px; background: oklch(18% 0.011 42); color: oklch(96.5% 0.006 70); border: 1px solid oklch(74% 0.125 30); box-shadow: 0 12px 28px oklch(10% 0.01 40 / 0.5); font-size: 13px; }
        .pick-cancel { padding: 4px 10px; border-radius: 6px; border: 1px solid oklch(36% 0.012 44); background: transparent; color: oklch(96.5% 0.006 70); font-size: 12px; cursor: pointer; }
        .pick-box { position: fixed; border: 2px solid oklch(74% 0.125 30); background: oklch(74% 0.125 30 / 0.16); border-radius: 4px; pointer-events: none; display: none; }
      </style>
      <div class="pick-bar" role="dialog">
        <span>Click the subtitle text on the video · Esc to cancel</span>
        <button class="pick-cancel" id="pick-cancel" type="button">Cancel</button>
      </div>
      <div class="pick-box" id="pick-box"></div>
    `;
    const box = pShadow.getElementById("pick-box");
    const cancelBtn = pShadow.getElementById("pick-cancel");

    const isOwnNode = (node) =>
      !node || node === pickerHost || node === shadowHost || pickerHost.contains(node) || shadowHost?.contains(node);

    const onMove = (e) => {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || isOwnNode(target)) {
        box.style.display = "none";
        return;
      }
      const r = target.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      box.style.display = "block";
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    };

    const onClick = async (e) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
      if (path.includes(cancelBtn)) return;
      const target = e.target;
      if (!target || isOwnNode(target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const sel = buildStableSelector(target);
      stopSubtitlePicker();
      if (!sel) return;

      settings.customSelectors = { ...(settings.customSelectors || {}), [hostName]: sel };
      await safeStorageSet({ customSelectors: settings.customSelectors });
      if (active) {
        ensureHideNativeStyle(true);
        startLiveDomObserver();
      } else {
        await startSubtitles();
      }
    };

    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stopSubtitlePicker();
      }
    };

    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      stopSubtitlePicker();
    });
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    pickerCleanup = () => {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    };
    document.documentElement.appendChild(pickerHost);
  }

  function startLiveDomObserver() {
    stopLiveObserver();
    liveMode = true;
    if (siteKind === "youtube") {
      const cc = document.querySelector(".ytp-subtitles-button");
      if (cc && cc.getAttribute("aria-pressed") === "false") cc.click();
    }
    let inFlight = false;
    let pending = "";
    const flush = async () => {
      if (!active || !engine || inFlight || !pending) return;
      const text = pending;
      pending = "";
      if (liveCache.has(text)) {
        ui.subTr.textContent = liveCache.get(text);
        return;
      }
      inFlight = true;
      const seq = ++liveTranslateSeq;
      try {
        const prevCtx = liveHistory.slice(-2).map((t) => ({ text: t }));
        const map = await engine.translateBatch([{ id: seq, text }], prevCtx);
        const tr = map.get(seq) || "";
        if (tr) {
          liveCache.set(text, tr);
          liveHistory.push(text);
          if (liveHistory.length > 10) liveHistory.shift();
          if (active) {
            ui.subTr.textContent = tr;
            syncPipSubtitle(currentRenderedSrc, tr);
          }
        }
      } finally {
        inFlight = false;
        if (active && pending) setTimeout(flush, 40);
      }
    };
    const handleDom = () => {
      if (!active || !liveMode) return;
      const text = readLiveDomCaptionText();
      if (!text) {
        ui.subOverlay.classList.remove("is-visible");
        lastLiveText = "";
        return;
      }
      if (text === lastLiveText) return;
      if (lastLiveText && settings.studyMode && settings.autoPause && video && !video.paused) {
        video.pause();
        syncPlayState();
      }
      lastLiveText = text;
      liveTimeline.push({ start: Math.max(0, Number(video?.currentTime || 0)), text });
      if (liveTimeline.length > 30) liveTimeline.shift();
      ui.subOverlay.classList.add("is-visible");
      setSourceText(text);
      if (liveCache.has(text)) {
        const cached = liveCache.get(text);
        ui.subTr.textContent = cached;
        syncPipSubtitle(text, cached);
        return;
      }
      if (!ui.subTr.textContent) ui.subTr.textContent = "…";
      syncPipSubtitle(text, ui.subTr.textContent);
      pending = text;
      flush();
    };
    const root = siteKind === "youtube" ? player : (player.parentElement || document.body);
    captionObserver = new MutationObserver(handleDom);
    captionObserver.observe(root, { childList: true, subtree: true, characterData: true });
    handleDom();
  }

  function renderCurrentCue() {
    if (!active || liveMode || !ui.subOverlay) return;
    if (!cues.length) {
      ui.subOverlay.classList.remove("is-visible");
      return;
    }
    const t = video.currentTime;
    let cur = null;
    for (let i = cues.length - 1; i >= 0; i--) {
      if (t >= cues[i].start && t <= cues[i].end) { cur = cues[i]; break; }
    }
    if (!cur) {
      ui.subOverlay.classList.remove("is-visible");
      return;
    }
    ui.subOverlay.classList.add("is-visible");
    if (cur.text !== currentRenderedSrc) setSourceText(cur.text);
    const trOut = cur.translated || "…";
    ui.subTr.textContent = trOut;
    syncPipSubtitle(cur.text, trOut);
    if (settings.studyMode && settings.autoPause && !video.paused && cur.end - t <= 0.14 && lastAutoPausedCueId !== cur.id) {
      lastAutoPausedCueId = cur.id;
      video.pause();
      syncPlayState();
    }
  }

  async function pumpLookAhead() {
    if (!active || liveMode || translating || !engine || !cues.length) return;
    const t = video.currentTime;
    const startIdx = cues.findIndex((c) => c.end >= t - 1 && c.start <= t + 45 && !c.translated);
    if (startIdx === -1) return;
    translating = true;
    try {
      const batch = [];
      for (let i = startIdx; i < cues.length && batch.length < engine.batchSize; i++) {
        if (!cues[i].translated) batch.push(cues[i]);
      }
      if (!batch.length) return;
      const prevCtx = cues.slice(Math.max(0, startIdx - 2), startIdx);
      const map = await engine.translateBatch(batch, prevCtx);
      for (const c of batch) {
        if (map.has(c.id)) c.translated = map.get(c.id);
      }
      renderCurrentCue();
    } finally {
      translating = false;
      if (active && !liveMode) {
        const more = cues.some((c) => c.end >= video.currentTime - 1 && c.start <= video.currentTime + 45 && !c.translated);
        if (more) setTimeout(pumpLookAhead, 80);
      }
    }
  }

  function onTimeUpdate() {
    if (!active) return;
    if (activeTextTrack) extractCuesFromTrack(activeTextTrack, cues, cueSeenKeys);
    renderCurrentCue();
    pumpLookAhead();
  }

  async function rebuildEngineAndRetranslate() {
    if (!active) return;
    for (const c of cues) c.translated = "";
    liveCache.clear();
    lastLiveText = "";
    engine?.destroy();
    const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
    engine = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine);
    renderUiState();
    if (engine) {
      ui.hudEngine.textContent = liveMode ? `${engine.name} · Live` : `${engine.name} (${src}→${settings.targetLang})`;
      if (!liveMode) { renderCurrentCue(); pumpLookAhead(); }
    } else {
      ui.hudEngine.textContent = "Local AI unavailable";
    }
  }

  async function startSubtitles() {
    if (!video || !video.isConnected) attachToVideo();
    if (!video) return;
    // Pre-warm Chrome Translator synchronously while the click user gesture is still active
    // so "downloadable" language packs (e.g. en->vi on Udemy) can initialize without NotAllowedError.
    const guessSrc = settings.sourceLang === "auto" ? (interceptedCache?.lang || detectedSourceLang || "en") : settings.sourceLang;
    prewarmTranslator(guessSrc, settings.targetLang || "vi");
    active = true;
    promptOpen = false;
    chrome.storage.local.get({ usageCount: 0 }).then((d) => {
      const next = (Number(d?.usageCount) || 0) + 1;
      if (next <= 20) chrome.storage.local.set({ usageCount: next }).catch(() => {});
    }).catch(() => {});
    stopLiveObserver();
    detachTrackListener();
    liveCache.clear();
    liveHistory.length = 0;
    liveTimeline.length = 0;
    wordCache.clear();
    lastAutoPausedCueId = null;
    closeWordPopup(false);
    lastLiveText = "";
    cues = [];
    cueSeenKeys = new Set();
    ensureHideNativeStyle(true);
    renderUiState();
    resetHudIdle();
    ui.hudEngine.textContent = "Fetching captions…";

    const curKey = getMediaKey(video);
    let data;
    // Fast-path (0ms): skip slow watch-page HTML fetch if network interceptor already captured full cues
    if (interceptedCache?.mediaKey === curKey && interceptedCache.cues.length > 0) {
      data = {
        meta: {
          title: document.title.replace(/\s*(?:-\s*YouTube|\|\s*(?:Udemy|Coursera))$/i, "").trim(),
          channel: hostName,
          description: "",
        },
        lang: interceptedCache.lang || "en",
        cues: interceptedCache.cues.map((c) => ({ ...c, translated: "" })),
        seenKeys: new Set(),
        textTrack: null,
      };
    } else {
      data = siteKind === "youtube"
        ? await fetchYouTubeCaptions(getYouTubeVideoId())
        : await fetchHtml5Captions(video);
      if (!active) return;
      if (data.cues.length === 0 && interceptedCache?.mediaKey === curKey && interceptedCache.cues.length > 0) {
        data.cues = interceptedCache.cues.map((c) => ({ ...c, translated: "" }));
        data.lang = interceptedCache.lang || data.lang;
      }
    }

    meta = data.meta;
    cues = data.cues;
    cueSeenKeys = data.seenKeys || new Set();
    detectedSourceLang = data.lang || "en";
    if (data.textTrack) {
      activeTextTrack = data.textTrack;
      activeTextTrack.addEventListener("cuechange", onTrackCueChange);
    }

    const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
    ui.hudEngine.textContent = "Loading local AI…";
    engine?.destroy();
    const useFastLive = cues.length === 0;
    engine = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine, useFastLive);
    if (!active) return;
    if (!engine) {
      ui.hudEngine.textContent = "Enable Chrome AI flags";
      return;
    }

    if (cues.length > 0) {
      ui.hudEngine.textContent = `${engine.name} (${src}→${settings.targetLang})`;
      renderCurrentCue();
      pumpLookAhead();
    } else {
      ui.hudEngine.textContent = `${engine.name} · Live`;
      startLiveDomObserver();
    }
  }

  function stopSubtitles() {
    active = false;
    if (whisperActive) {
      whisperActive = false;
      safeSendMessage({ type: "BG_STOP_WHISPER" });
    }
    stopLiveObserver();
    detachTrackListener();
    engine?.destroy();
    engine = null;
    ensureHideNativeStyle(false);
    closeWordPopup(false);
    closeDocumentPip();
    lastAutoPausedCueId = null;
    if (ui.subOverlay) ui.subOverlay.classList.remove("is-visible");
    renderUiState();
  }

  async function handleWhisperTranscript(text) {
    if (!active || !whisperActive || !text) return;
    if (!engine) {
      const src = settings.sourceLang === "auto" ? "en" : settings.sourceLang;
      engine = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine);
    }
    if (currentRenderedSrc && text !== currentRenderedSrc && settings.studyMode && settings.autoPause && video && !video.paused) {
      video.pause();
      syncPlayState();
    }
    liveTimeline.push({ start: Math.max(0, Number(video?.currentTime || 0)), text });
    if (liveTimeline.length > 30) liveTimeline.shift();
    ui.subOverlay.classList.add("is-visible");
    setSourceText(text);
    if (liveCache.has(text)) {
      ui.subTr.textContent = liveCache.get(text);
      return;
    }
    if (!engine) {
      ui.subTr.textContent = text;
      return;
    }
    ui.subTr.textContent = "…";
    const seq = ++liveTranslateSeq;
    const prevCtx = liveHistory.slice(-2).map((t) => ({ text: t }));
    const map = await engine.translateBatch([{ id: seq, text }], prevCtx);
    const tr = map.get(seq) || "";
    if (tr) {
      liveCache.set(text, tr);
      liveHistory.push(text);
      if (liveHistory.length > 10) liveHistory.shift();
      if (active) ui.subTr.textContent = tr;
    }
  }

  // Learning keyboard shortcuts while subtitles are active:
  // Always: [ prev cue, ] next cue, R repeat cue, Escape closes lookup popup
  // Study Mode: A prev cue, S repeat cue, D next cue (also supports liveTimeline fallback for A/S)
  document.addEventListener("keydown", (e) => {
    if (!active || !video || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape" && ui.wordPop?.classList.contains("is-open")) {
      closeWordPopup(true);
      e.preventDefault();
      return;
    }
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable) return;

    const k = e.key.toLowerCase();
    const isPrev = e.key === "[" || (settings.studyMode && k === "a");
    const isNext = e.key === "]" || (settings.studyMode && k === "d");
    const isRepeat = k === "r" || (settings.studyMode && k === "s");
    if (!isPrev && !isNext && !isRepeat) return;

    if (cues.length) {
      const t = video.currentTime;
      let idx = cues.findIndex((c) => t >= c.start && t <= c.end);
      if (idx === -1) idx = Math.max(0, cues.findIndex((c) => c.start > t) - 1);
      if (idx === -1) idx = cues.length - 1;

      if (isPrev) {
        const prev = cues[Math.max(0, idx - 1)];
        if (prev) {
          lastAutoPausedCueId = null;
          video.currentTime = Math.max(0, prev.start + 0.05);
          e.preventDefault();
        }
      } else if (isNext) {
        const next = cues[Math.min(cues.length - 1, idx + 1)];
        if (next) {
          lastAutoPausedCueId = null;
          video.currentTime = next.start + 0.05;
          e.preventDefault();
        }
      } else if (isRepeat) {
        const cur = cues[Math.max(0, idx)];
        if (cur) {
          lastAutoPausedCueId = null;
          video.currentTime = Math.max(0, cur.start + 0.05);
          if (video.paused) video.play?.().catch(() => {});
          e.preventDefault();
        }
      }
    } else if (liveTimeline.length) {
      if (isPrev && liveTimeline.length >= 2) {
        video.currentTime = Math.max(0, liveTimeline[liveTimeline.length - 2].start);
        e.preventDefault();
      } else if (isRepeat) {
        video.currentTime = Math.max(0, liveTimeline[liveTimeline.length - 1].start);
        if (video.paused) video.play?.().catch(() => {});
        e.preventDefault();
      }
    }
  });

  function attachToVideo() {
    const nextVideo = findBestVideo();
    if (!nextVideo) return false;
    if (video === nextVideo && shadowHost?.isConnected) return true;
    if (video) {
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("seeked", onTimeUpdate);
      video.removeEventListener("pause", syncPlayState);
      video.removeEventListener("play", syncPlayState);
    }
    video = nextVideo;
    player = findPlayerContainer(video);
    activeMediaKey = getMediaKey(video);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("seeked", onTimeUpdate);
    video.addEventListener("pause", syncPlayState);
    video.addEventListener("play", syncPlayState);
    mountShadowUi();
    return true;
  }

  document.addEventListener("fullscreenchange", () => {
    if (!shadowHost || !player) return;
    const fs = document.fullscreenElement;
    const target = fs && fs !== video ? fs : player;
    ensurePositioned(target);
    if (shadowHost.parentElement !== target) target.appendChild(shadowHost);
  });

  // Watch for dynamically mounted videos & SPA lecture transitions
  setInterval(() => {
    if (!video || !video.isConnected) {
      if (attachToVideo() && settings.autoDomains?.[hostName] && !active) {
        startSubtitles();
      }
      return;
    }
    const nextKey = getMediaKey(video);
    if (nextKey && nextKey !== activeMediaKey) {
      activeMediaKey = nextKey;
      if (active) startSubtitles();
      else renderUiState();
    }
  }, 1400);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "SUB_PROBE") {
      attachToVideo();
      sendResponse({
        hasVideo: Boolean(video && video.isConnected),
        hasCC: hasDetectableCaptions(video),
        active,
        whisperActive,
        engineName: engine?.name || "",
      });
      return true;
    }
    if (msg?.type === "SUB_WHISPER_STARTED") {
      attachToVideo();
      active = true;
      whisperActive = true;
      promptOpen = false;
      ensureHideNativeStyle(true);
      renderUiState();
      resetHudIdle();
      if (ui.hudEngine) ui.hudEngine.textContent = "Whisper · Live";
      sendResponse({ ok: true });
      return true;
    }
    if (msg?.type === "SUB_WHISPER_LINE" && msg.text) {
      handleWhisperTranscript(msg.text);
      return false;
    }
    if (msg?.type === "AI_PROGRESS" && ui.hudEngine && active) {
      ui.hudEngine.textContent = `${msg.status || "Loading…"} ${msg.pct}%`;
      return false;
    }
    if (msg?.type === "SUB_TOGGLE") {
      if (active) {
        stopSubtitles();
        sendResponse({ active: false });
      } else {
        startSubtitles().then(() => sendResponse({ active, engineName: engine?.name || "" }));
      }
      return true;
    }
    if (msg?.type === "SUB_START_PICKER") {
      attachToVideo();
      startSubtitlePicker();
      sendResponse({ ok: true });
      return true;
    }
    if (msg?.type === "SUB_GET_TRANSCRIPT") {
      sendResponse({
        title: meta.title || document.title,
        domain: hostName,
        cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.text, translated: c.translated || "" })),
      });
      return true;
    }
    if (msg?.type === "SUB_SETTINGS_UPDATED" && msg.settings) {
      const prevLang = `${settings.sourceLang}|${settings.targetLang}|${settings.tone}|${settings.preferredEngine}|${(settings.customGlossary || []).join(",")}`;
      const prevStudy = Boolean(settings.studyMode);
      settings = { ...settings, ...msg.settings };
      const nextLang = `${settings.sourceLang}|${settings.targetLang}|${settings.tone}|${settings.preferredEngine}|${(settings.customGlossary || []).join(",")}`;
      if (prevStudy && !settings.studyMode) closeWordPopup(false);
      renderUiState();
      if (prevStudy !== Boolean(settings.studyMode) && currentRenderedSrc) setSourceText(currentRenderedSrc);
      if (active && prevLang !== nextLang) rebuildEngineAndRetranslate();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });

  // Bootstrap settings & auto-attach if a video is present
  chrome.storage.local.get(Object.keys(settings)).then((stored) => {
    settings = { ...settings, ...stored };
    if (!settings.targetLang) {
      const uiLang = (chrome.i18n?.getUILanguage?.() || navigator.language || "en").split("-")[0].toLowerCase();
      settings.targetLang = uiLang !== "en" ? uiLang : "vi";
    }
    if (attachToVideo()) {
      // Pre-warm cached Hunyuan-MT into GPU silently on video pages so subtitles start with 0ms wait
      if (settings.preferredEngine === "qwen" && settings.hymtDownloaded) {
        safeSendMessage({ type: "BG_LOAD_QWEN" });
      }
      if (settings.autoDomains?.[hostName]) {
        startSubtitles();
      }
    }
  }).catch(() => {});
})();
