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
    ted: {
      match: /(^|\.)ted\.com$/,
      captionSelector: ".vjs-text-track-cue, [data-testid='caption'], [class*='caption']",
      hideNativeCss: ".vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }",
    },
    bilibili: {
      match: /(^|\.)(bilibili\.com|bilibili\.tv)$/,
      captionSelector: ".bpx-player-subtitle-panel-text, .bilibili-player-video-subtitle span, .subtitle-item-text",
      hideNativeCss: ".bpx-player-subtitle-wrap, .bilibili-player-video-subtitle { opacity: 0 !important; pointer-events: none !important; }",
    },
    videojs: {
      match: /(^|\.)(edx\.org|frontendmasters\.com|skillshare\.com|linkedin\.com|pluralsight\.com)$/,
      captionSelector: ".vjs-text-track-cue, [class*='caption'], [class*='subtitle']",
      hideNativeCss: ".vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }",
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
    uiLang: "",
    sourceLang: "auto",
    targetLang: "vi",
    tone: "natural",
    display: "dual",
    size: "md",
    preferredEngine: "auto",
    hymtDownloaded: false,
    autoStartAll: false,
    autoDomains: {},
    hiddenDomains: {},
    hudCollapsed: false,
    hudTopPx: 14,
    hudRightPx: 14,
    hudFree: false,
    hudFreeTopPx: 14,
    hudFreeRightPx: 14,
    overlayBottomPx: 64,
    overlayBottomByDomain: {},
    overlayLeftPct: 50,
    overlayFree: false,
    studyHintSeen: false,
    skipLanguages: [],
    overlayFreeLeftPct: 50,
    overlayFreeBottomPx: 28,
    studyMode: false,
    autoPause: false,
    customGlossary: [],
    customSelectors: {},
    savedNotes: [],
    firstRunSeen: false,
  };

  let video = null;
  let player = null;
  let shadowHost = null;
  let shadow = null;
  let freeOverlayHost = null;
  let freeOverlayShadow = null;
  let videoObserver = null;
  let videoInView = true;
  let hideStyle = null;

  let active = false;
  let whisperActive = false;
  let userPausedAutoInTab = false;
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

  const initialRuntimeId = (() => { try { return chrome?.runtime?.id || null; } catch { return null; } })();
  function isContextAlive() {
    if (!initialRuntimeId) return true;
    try { return Boolean(chrome?.runtime?.id); } catch { return false; }
  }

  function safeStorageGet(keys) {
    if (!isContextAlive()) return Promise.resolve({});
    try {
      return chrome.storage?.local?.get(keys)?.catch?.(() => ({})) || Promise.resolve({});
    } catch {
      return Promise.resolve({});
    }
  }

  function safeStorageSet(patch) {
    if (!isContextAlive()) return Promise.resolve();
    try {
      return chrome.storage?.local?.set(patch)?.catch?.(() => {}) || Promise.resolve();
    } catch {
      return Promise.resolve();
    }
  }

  function safeSendMessage(msg) {
    if (!isContextAlive()) return Promise.resolve(null);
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
    if (siteKind === "udemy" || siteKind === "ted" || siteKind === "vimeo" || siteKind === "bilibili") {
      return location.pathname;
    }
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
        // Bilibili BCC JSON subtitle format: { body: [{ from, to, content }] }
        if (!rawCues.length && Array.isArray(json?.body)) {
          for (const item of json.body) {
            const text = cleanSubtitleText(item?.content || "");
            const start = Number(item?.from);
            const end = Number(item?.to);
            if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
            rawCues.push({ id: rawCues.length, start, end: Math.max(start + 0.5, end), text, translated: "" });
          }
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
      const prevLang = detectedSourceLang;
      stopLiveObserver();
      cues = parsed.cues.map((c) => ({ ...c, translated: "" }));
      detectedSourceLang = parsed.lang || detectedSourceLang;
      if (settings.sourceLang === "auto" && parsed.lang && parsed.lang !== prevLang) {
        rebuildEngineAndRetranslate();
      } else {
        if (engine) setHudStatus("ready", readyHudLabel());
        renderCurrentCue();
        pumpLookAhead();
      }
    } else if (!active && ui.fabWrap) {
      renderUiState();
    }
  });

  function probeYouTubeHasCaptions(videoId) {
    if (!videoId) return null;
    let result = null;
    const onRes = (e) => {
      const d = e?.detail;
      if (d && (!d.videoId || d.videoId === videoId) && typeof d.hasTracks === "boolean") {
        result = d.hasTracks;
      }
    };
    window.addEventListener("__sub_everything_yt_probe_res__", onRes, { once: true });
    try { window.dispatchEvent(new CustomEvent("__sub_everything_yt_probe_req__")); } catch { /* ignore */ }
    window.removeEventListener("__sub_everything_yt_probe_res__", onRes);
    return result;
  }

  function hasDetectableCaptions(v) {
    if (!v) return false;
    if (getCustomSelector()) return true;
    if (interceptedCache?.mediaKey === getMediaKey(v) && interceptedCache.cues.length > 0) return true;
    if (siteKind === "youtube") {
      if (document.querySelector(".ytp-caption-segment")) return true;
      const vid = getYouTubeVideoId();
      if (!vid) return false;
      const probed = probeYouTubeHasCaptions(vid);
      if (probed !== null) return probed;
      return true;
    }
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
    // Fallback for players (e.g. Vimeo) that reset track.mode="disabled" or block cross-origin track.cues
    // while exposing a fetchable <track src="https://...vtt"> URL in the DOM.
    if (!list.length && v) {
      const trackEls = Array.from(v.querySelectorAll("track[src]")).filter((el) => {
        const src = el.getAttribute("src") || el.src || "";
        return /^https?:\/\//i.test(src) && (!el.kind || el.kind === "subtitles" || el.kind === "captions");
      });
      const matchedEl =
        trackEls.find((el) => (el.srclang || "").split("-")[0].toLowerCase() === lang) ||
        trackEls.find((el) => /^en\b/i.test(el.srclang || "")) ||
        trackEls[0];
      if (matchedEl?.src) {
        try {
          const res = await fetch(matchedEl.src);
          if (res.ok) {
            const raw = await res.text();
            const parsed = parseInterceptedSubtitle(matchedEl.src, raw);
            if (parsed?.cues?.length) {
              return { meta: info, lang: parsed.lang || lang, cues: parsed.cues, seenKeys: new Set(), gated: false, textTrack: null };
            }
          }
        } catch { /* fall through to live DOM */ }
      }
    }
    return { meta: info, lang, cues: list, seenKeys: seen, gated: list.length === 0, textTrack: track };
  }

  const LANG_NAMES = {
    vi: "Vietnamese", en: "English", ja: "Japanese", ko: "Korean", zh: "Chinese",
    es: "Spanish", pt: "Portuguese", fr: "French", de: "German", it: "Italian",
    nl: "Dutch", pl: "Polish", uk: "Ukrainian", sv: "Swedish", id: "Indonesian",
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
    // Chrome Translator occasionally drops the 'M' or lowercases placeholders (e.g. SETERM0X -> seter0x)
    return translated.replace(/\bSETER[MN]?\s*(\d+)\s*X\b/gi, (full, num) => {
      const orig = tokens[Number(num)];
      return orig !== undefined ? orig : full;
    });
  }

  const translatorPrewarmCache = new Map(); // "en->vi" -> Promise<Translator|null>
  const translatorPrewarmErrors = new Map(); // "en->vi" -> Error

  // Kick off Translator.create() synchronously during a user click so Chrome allows
  // downloading "downloadable" language packs (which require an active user gesture).
  function prewarmTranslator(srcLang, targetLang) {
    if (typeof self.Translator === "undefined") return null;
    const sLang = (srcLang || "en").split("-")[0].toLowerCase();
    const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
    if (!sLang || !tLang || sLang === tLang) return null;
    const key = `${sLang}->${tLang}`;
    if (translatorPrewarmCache.has(key)) return translatorPrewarmCache.get(key);
    translatorPrewarmErrors.delete(key);
    let settled = false;
    const p = Promise.resolve()
      .then(() => self.Translator.create({
        sourceLanguage: sLang,
        targetLanguage: tLang,
        monitor(m) {
          m?.addEventListener?.("downloadprogress", (ev) => {
            if (settled || !active || !ui.hudEngine || hudStatusKind !== "loading") return;
            const ratio = typeof ev?.loaded === "number" ? (ev.total ? ev.loaded / ev.total : ev.loaded) : 0;
            if (ratio <= 0 || ratio >= 1) return;
            const pct = Math.max(1, Math.min(99, Math.round(ratio * 100)));
            setHudStatus("loading", `Downloading Translator… ${pct}%`);
          });
        },
      }))
      .then((res) => {
        settled = true;
        return res;
      })
      .catch((err) => {
        settled = true;
        translatorPrewarmCache.delete(key);
        translatorPrewarmErrors.set(key, err);
        return null;
      });
    translatorPrewarmCache.set(key, p);
    return p;
  }

  const BUILTIN_AI_STALL_MS = 20000;
  let lastEngineError = null; // { code, message, canRetry, canSwitchQwen }
  let hudStatusKind = "idle"; // "idle" | "loading" | "ready" | "error"
  let consecutiveTranslateErrors = 0;
  let autoHealCount = 0;
  let autoHealInFlight = null;
  let sessionSeq = 0;
  let whisperEngineInit = null;
  let whisperEngineFailed = false;
  let liveNoCaptionTimer = null;

  function classifyBuiltinAiError(err, engineLabel) {
    const msg = String(err?.message || err || "").replace(/\s+/g, " ").trim();
    const name = String(err?.name || "");
    if (err?.code === "AI_TIMEOUT" || /timed out|stalled/i.test(msg)) {
      return { code: "DOWNLOAD_TIMEOUT", message: `${engineLabel} timed out · Click Retry`, canRetry: true, canSwitchQwen: true };
    }
    if (name === "NotAllowedError" || /user activation|user gesture/i.test(msg)) {
      return { code: "GESTURE_REQUIRED", message: `Click Retry to download ${engineLabel}`, canRetry: true, canSwitchQwen: false };
    }
    if (name === "NotSupportedError" || /not supported|unsupported/i.test(msg)) {
      return { code: "UNSUPPORTED_PAIR", message: `${engineLabel}: language pair unsupported`, canRetry: true, canSwitchQwen: true };
    }
    const short = msg ? msg.slice(0, 48) : `${engineLabel} failed`;
    return { code: "LOAD_FAILED", message: `${engineLabel}: ${short}`, canRetry: true, canSwitchQwen: true };
  }

  function createWithProgressTimeout(factory, { label, timeoutMs = BUILTIN_AI_STALL_MS, onProgress }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          const e = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
          e.code = "AI_TIMEOUT";
          reject(e);
        }, timeoutMs);
      };
      arm();
      const monitor = (m) => {
        m?.addEventListener?.("downloadprogress", (ev) => {
          if (settled) return;
          arm();
          const ratio = typeof ev?.loaded === "number" ? (ev.total ? ev.loaded / ev.total : ev.loaded) : 0;
          if (ratio <= 0 || ratio >= 1) return;
          const pct = Math.max(1, Math.min(99, Math.round(ratio * 100)));
          onProgress?.(pct);
        });
      };
      Promise.resolve()
        .then(() => factory(monitor))
        .then((res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res);
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";
  let hudLocaleDict = null;
  let hudLocaleLoadedFor = "";

  function loadHudLocale(rawLang) {
    const req = String(rawLang || "");
    if (req === hudLocaleLoadedFor && hudLocaleDict) return;
    hudLocaleLoadedFor = req;
    if (!req) {
      hudLocaleDict = null;
      return;
    }
    safeSendMessage({ type: "BG_GET_LOCALE", lang: req }).then((res) => {
      if (res?.ok && res.messages && hudLocaleLoadedFor === req) {
        hudLocaleDict = res.messages;
      }
    });
  }

  function hudT(key, fallback = "") {
    const fromDict = hudLocaleDict?.[key]?.message;
    if (fromDict) return fromDict;
    try {
      return chrome.i18n?.getMessage?.(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function buildHudReportUrl(errDetail = "") {
    let version = "1.1.0";
    try { version = chrome.runtime.getManifest?.().version || version; } catch { /* ignore */ }
    const chromeMatch = navigator.userAgent.match(/Chrome\/([\d.]+)/);
    const chromeVer = chromeMatch ? chromeMatch[1] : "unknown";
    const capsStr = `tr:${typeof self.Translator !== "undefined" ? 1 : 0},nano:${typeof self.LanguageModel !== "undefined" ? 1 : 0},gpu:${navigator.gpu ? 1 : 0}`;
    const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
    const shortErr = String(errDetail || lastEngineError?.message || "").replace(/\s+/g, " ").trim().slice(0, 140);
    const debugInfo = `v${version} | Chrome ${chromeVer} | engine=${engine?.name || settings.preferredEngine} | lang=${src}->${settings.targetLang} | caps=${capsStr} | err=${shortErr}`;
    const params = new URLSearchParams({
      usp: "pp_url",
      "entry.311753473": debugInfo,
      "entry.119033380": shortErr || "Local AI / Subtitle error",
    });
    if (hostName) params.set("entry.252572354", hostName);
    return `${FEEDBACK_FORM_URL}?${params.toString()}`;
  }

  let lastHudErrorDetail = "";
  let studyHintTimer = null;

  function setHudStatus(kind, text, opts = {}) {
    hudStatusKind = kind;
    if (!ui.hud || !ui.hudEngine) return;
    ui.hudEngine.textContent = text;
    ui.hudEngine.title = opts.detail || text;
    if (kind === "error") lastHudErrorDetail = opts.detail || text;
    ui.hud.classList.toggle("is-loading", kind === "loading");
    ui.hud.classList.toggle("is-error", kind === "error");
    if (ui.hudRetry) ui.hudRetry.classList.toggle("is-hidden", kind !== "error" || opts.canRetry === false);
    if (ui.hudSwitchQwen) {
      const showSwitch = kind === "error" && Boolean(opts.canSwitchQwen) && settings.preferredEngine !== "qwen";
      ui.hudSwitchQwen.classList.toggle("is-hidden", !showSwitch);
    }
    if (ui.hudReport) {
      ui.hudReport.textContent = hudT("btnReport", "Report");
      ui.hudReport.classList.toggle("is-hidden", kind !== "error" || opts.canReport === false);
    }
    if (kind === "loading" || kind === "error") {
      ui.hud.classList.remove("is-idle");
      clearTimeout(idleTimer);
      if (kind === "error") {
        // Auto-expand collapsed HUD so user always sees the error and Retry button
        ui.hud.classList.remove("is-collapsed");
        ensureHideNativeStyle(false);
      }
    } else if (kind === "ready") {
      if (active) ensureHideNativeStyle(true);
      resetHudIdle();
    }
  }

  async function createEngine(srcLang, targetLang, info, tone, preferred, preferFast = false) {
    const sLang = (srcLang || "en").split("-")[0].toLowerCase();
    const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
    const tName = LANG_NAMES[tLang] || tLang;
    const keepTerms = tone === "terms";
    lastEngineError = null;

    if (sLang && tLang && sLang === tLang && preferred !== "qwen") {
      lastEngineError = {
        code: "SAME_LANG",
        message: `Source & target are both ${tLang.toUpperCase()}`,
        canRetry: true,
        canSwitchQwen: false,
      };
    }

    async function tryTranslator() {
      if (typeof self.Translator === "undefined") {
        if (!lastEngineError) {
          lastEngineError = { code: "NO_CHROME_AI", message: "Enable Chrome AI flags or switch AI", canRetry: true, canSwitchQwen: true };
        }
        return null;
      }
      if (sLang === tLang) return null;
      try {
        const key = `${sLang}->${tLang}`;
        let translator = null;
        if (translatorPrewarmCache.has(key)) {
          translator = await createWithProgressTimeout(
            () => translatorPrewarmCache.get(key),
            {
              label: "Translator",
              onProgress: (pct) => { if (active) setHudStatus("loading", `Downloading Translator… ${pct}%`); },
            },
          ).catch((err) => {
            translatorPrewarmCache.delete(key);
            lastEngineError = classifyBuiltinAiError(err, "Translator");
            return null;
          });
          if (!translator && translatorPrewarmErrors.has(key)) {
            const preErr = translatorPrewarmErrors.get(key);
            translatorPrewarmErrors.delete(key);
            lastEngineError = classifyBuiltinAiError(preErr, "Translator");
            if (lastEngineError.code === "GESTURE_REQUIRED" || lastEngineError.code === "UNSUPPORTED_PAIR") {
              return null;
            }
          }
        }
        if (!translator) {
          const avail = await self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang });
          if (avail === "available" || avail === "downloadable" || avail === "downloading") {
            if (avail !== "available" && active) setHudStatus("loading", "Downloading Translator…");
            translator = await createWithProgressTimeout(
              (monitor) => self.Translator.create({ sourceLanguage: sLang, targetLanguage: tLang, monitor }),
              {
                label: "Translator",
                onProgress: (pct) => { if (active) setHudStatus("loading", `Downloading Translator… ${pct}%`); },
              },
            );
          } else if (!lastEngineError || lastEngineError.code === "NO_CHROME_AI") {
            lastEngineError = {
              code: "UNSUPPORTED_PAIR",
              message: `Translator unavailable (${sLang}→${tLang})`,
              canRetry: true,
              canSwitchQwen: true,
            };
          }
        }
        if (translator) {
          lastEngineError = null;
          return {
            name: "Translator",
            batchSize: 5,
            async translateBatch(batch) {
              const map = new Map();
              let lastErr = null;
              for (const c of batch) {
                const cleanSrc = String(c.text || "").replace(/\[(?:music|applause|laughter)\]/gi, "").trim();
                if (!cleanSrc) {
                  if (c.text) map.set(c.id, String(c.text).trim());
                  continue;
                }
                try {
                  let out = "";
                  if (keepTerms) {
                    const { masked, tokens } = maskGlossaryTerms(c.text, settings.customGlossary);
                    const res = await translator.translate(masked);
                    out = unmaskGlossaryTerms(String(res || "").trim(), tokens).trim();
                  } else {
                    const res = await translator.translate(c.text);
                    out = String(res || "").trim();
                  }
                  if (out) map.set(c.id, out);
                } catch (err) {
                  lastErr = err;
                }
              }
              if (map.size === 0 && lastErr) throw lastErr;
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
      } catch (err) {
        lastEngineError = classifyBuiltinAiError(err, "Translator");
      }
      return null;
    }

    async function tryNano() {
      if (typeof self.LanguageModel === "undefined") {
        if (!lastEngineError) {
          lastEngineError = { code: "NO_CHROME_AI", message: "Enable Chrome AI flags or switch AI", canRetry: true, canSwitchQwen: true };
        }
        return null;
      }
      const attestedLang = NANO_ATTESTED_LANGS.has(tLang) ? tLang : "en";
      const expectedOutputs = [{ type: "text", languages: [attestedLang] }];
      try {
        const avail = await self.LanguageModel.availability({ expectedOutputs });
        if (avail === "available" || avail === "downloadable" || avail === "downloading") {
          if (avail !== "available" && active) setHudStatus("loading", "Downloading Gemini Nano…");
          const customList = Array.isArray(settings.customGlossary) && settings.customGlossary.length
            ? ` Always keep these terms untranslated: ${settings.customGlossary.slice(0, 30).join(", ")}.`
            : "";
          const styleRule = keepTerms
            ? `Keep technical, domain-specific, or well-known English terms intact when natural.${customList}`
            : "Translate into smooth, natural conversational language matching the video tone.";
          const baseSession = await createWithProgressTimeout(
            (monitor) => self.LanguageModel.create({
              expectedOutputs,
              monitor,
              initialPrompts: [{
                role: "system",
                content: [
                  `You are a subtitle translator. Translate every input line from ${LANG_NAMES[sLang] || sLang} into ${tName}.`,
                  `Video: "${info.title}".`,
                  styleRule,
                  `Output ONLY the ${tName} translation in exact format: [id] translation. Never repeat the source language.`,
                ].join("\n"),
              }],
            }),
            {
              label: "Gemini Nano",
              onProgress: (pct) => { if (active) setHudStatus("loading", `Downloading Gemini Nano… ${pct}%`); },
            },
          );
          lastEngineError = null;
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
                else if (map.size === 0 && batch.length > 1) {
                  // Self-heal unnumbered multi-cue output by falling back to the first cue alone
                  const singleOut = await sess.prompt(`[${batch[0].id}] ${batch[0].text}`);
                  const cleaned = String(singleOut || "").replace(/^(?:\[\d+\]|\d+[.):-])\s*/, "").trim();
                  if (cleaned) map.set(batch[0].id, cleaned);
                }
                return map;
              } finally {
                if (cloned) try { sess.destroy?.(); } catch { /* ignore */ }
              }
            },
            destroy() { try { baseSession.destroy?.(); } catch { /* ignore */ } },
          };
        } else if (!lastEngineError) {
          lastEngineError = { code: "NO_CHROME_AI", message: "Enable Chrome AI flags or switch AI", canRetry: true, canSwitchQwen: true };
        }
      } catch (err) {
        if (!lastEngineError || lastEngineError.code === "NO_CHROME_AI") {
          lastEngineError = classifyBuiltinAiError(err, "Gemini Nano");
        }
      }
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

      // Check/warm Hunyuan-MT asynchronously (never holds MV3 port open across a 1.1 GB download)
      const warmPromise = safeSendMessage({ type: "BG_OFFSCREEN_STATUS" }).then((st) => {
        if (st?.qwenReady) {
          ready = true;
          return true;
        }
        return safeSendMessage({ type: "BG_LOAD_QWEN", async: true }).then((r) => {
          if (r?.qwenReady) {
            ready = true;
            return true;
          }
          if (!r?.ok) {
            loadFailed = true;
            lastError = r?.error || "Hunyuan-MT load failed";
            if (active && ui.hudEngine) {
              setHudStatus("error", `AI error: ${String(lastError).slice(0, 42)}`, { detail: lastError, canRetry: true, canSwitchQwen: false });
            }
          }
          return false;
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

          // Poll offscreen readiness if async download is still in flight
          if (!ready && !loadFailed) {
            await warmPromise;
            if (!ready) {
              const st = await safeSendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null);
              if (st?.qwenReady) {
                ready = true;
              } else if (st?.qwen?.lastError && !st?.qwen?.loading) {
                loadFailed = true;
                lastError = st.qwen.lastError;
              }
            }
          }

          // Instant Translator/Nano bridge while Hunyuan-MT warms up or if it failed to load
          if (!ready) {
            const fb = await getFallback();
            if (fb) {
              if (loadFailed && active && ui.hudEngine) {
                setHudStatus("ready", liveMode ? `${fb.name} · Live` : `${fb.name} (${sLang}→${tLang})`);
              }
              return fb.translateBatch(batch, prevContext);
            }
            // No Chrome AI fallback available: wait cleanly while Hunyuan-MT is still downloading
            if (!loadFailed) {
              while (!ready && !loadFailed && active && isContextAlive()) {
                const st = await safeSendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null);
                if (st?.qwenReady) {
                  ready = true;
                  break;
                }
                if (st?.qwen?.loading) {
                  await new Promise((r) => setTimeout(r, 1200));
                  continue;
                }
                loadFailed = true;
                lastError = st?.qwen?.lastError || "Hunyuan-MT load failed";
                break;
              }
            }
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
                const out = toks?.length ? unmaskGlossaryTerms(text, toks) : text;
                if (String(out || "").trim()) map.set(id, String(out).trim());
              }
            } else {
              ready = false;
              lastError = res?.error || "Hunyuan-MT translation failed";
            }
          }

          const missing = batch.filter((c) => !map.has(c.id));
          if (missing.length) {
            const fb = await getFallback();
            if (fb) {
              const fbMap = await fb.translateBatch(missing, prevContext);
              for (const [k, v] of fbMap.entries()) map.set(k, v);
            } else if (map.size === 0 && active && ui.hudEngine) {
              const errMsg = lastError ? `AI error: ${String(lastError).slice(0, 42)}` : "Translation unavailable";
              setHudStatus("error", errMsg, { detail: lastError || errMsg, canRetry: true, canSwitchQwen: false });
            }
          }
          return map;
        },
        destroy() { try { fallbackEngine?.destroy?.(); } catch { /* ignore */ } },
      };
    }

    if (preferFast) {
      const fast = await tryTranslator();
      if (fast) return fast;
    }
    if (preferred === "qwen") return tryQwenOffscreen();
    let picked = null;
    if (preferred === "translator" || (preferred === "auto" && (preferFast || !NANO_ATTESTED_LANGS.has(tLang)))) {
      picked = (await tryTranslator()) || (await tryNano());
    } else {
      picked = (await tryNano()) || (await tryTranslator());
    }
    if (!picked && preferred === "auto" && settings.hymtDownloaded && lastEngineError?.code !== "SAME_LANG") {
      lastEngineError = null;
      return tryQwenOffscreen();
    }
    return picked;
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
    if (shadowHost) {
      ensureShadowHostConnected();
      return;
    }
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
        :host { all: initial; font-family: ui-rounded, "SF Pro Rounded", "Be Vietnam Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        * { box-sizing: border-box; }
        .fab-wrap { position: absolute; top: 14px; right: 14px; pointer-events: auto; display: none; flex-direction: column; align-items: flex-end; gap: 8px; }
        .fab-wrap.is-visible { display: flex; }
        .fab-row { display: flex; align-items: center; gap: 8px; }
        .fab-coach { display: none; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: oklch(97.5% 0.012 95); color: oklch(20% 0.014 255); border: 1.5px solid oklch(71% 0.16 92); box-shadow: 0 3px 0 0 oklch(71% 0.16 92), 0 8px 18px oklch(14% 0.014 255 / 0.32); font-size: 12px; font-weight: 700; white-space: nowrap; }
        .fab-coach.is-visible { display: inline-flex; }
        .fab-coach-close { width: 18px; height: 18px; padding: 0; border: 0; border-radius: 999px; background: oklch(92% 0.02 95); color: oklch(34% 0.014 255); font-size: 11px; line-height: 1; display: grid; place-items: center; cursor: pointer; }
        .fab-coach-close:hover { background: oklch(87% 0.175 96); color: oklch(20% 0.014 255); }
        .fab { position: relative; width: 42px; height: 42px; padding: 0; border-radius: 14px; border: 1.5px solid oklch(34% 0.02 255); background: oklch(19% 0.018 255); box-shadow: 0 3px 0 0 oklch(71% 0.16 92); display: grid; place-items: center; cursor: grab; touch-action: none; user-select: none; opacity: 0.82; transition: opacity 140ms ease, transform 140ms cubic-bezier(0.34, 1.56, 0.64, 1); }
        .fab.is-dragging { cursor: grabbing; opacity: 1; }
        .fab:hover, .fab:focus-visible, .fab[aria-expanded="true"] { opacity: 1; transform: translateY(-1px); }
        .fab-dot { position: absolute; top: -5px; right: -5px; width: 18px; height: 18px; border-radius: 999px; background: oklch(87% 0.175 96); color: oklch(20% 0.014 255); border: 1.5px solid oklch(19% 0.018 255); display: none; place-items: center; box-shadow: 0 2px 6px oklch(0% 0 0 / 0.35); }
        .fab-dot.is-visible { display: grid; }
        .prompt-card { width: 284px; padding: 14px; border-radius: 16px; background: oklch(97.5% 0.012 95); color: oklch(20% 0.014 255); border: 1.5px solid oklch(85% 0.02 95); box-shadow: 0 4px 0 0 oklch(78% 0.035 88), 0 14px 28px oklch(14% 0.014 255 / 0.36); display: none; flex-direction: column; gap: 10px; }
        .prompt-card.is-open { display: flex; }
        .prompt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 14px; font-weight: 700; letter-spacing: -0.015em; }
        .prompt-close { width: 28px; height: 28px; border: 0; border-radius: 999px; background: transparent; color: oklch(46% 0.014 255); cursor: pointer; font-size: 14px; }
        .prompt-close:hover { background: oklch(93% 0.018 95); color: oklch(20% 0.014 255); }
        .prompt-desc { margin: 0; font-size: 12.5px; color: oklch(42% 0.014 255); line-height: 1.45; }
        .prompt-whisper-hint { display: none; align-items: center; gap: 8px; padding: 9px 11px; border-radius: 11px; background: oklch(94% 0.065 96); border: 1.5px solid oklch(74% 0.14 92); color: oklch(22% 0.016 255); font-size: 12px; font-weight: 600; line-height: 1.35; }
        .prompt-whisper-hint.is-visible { display: flex; }
        .prompt-cta { min-height: 40px; padding: 0 12px; border: 1.5px solid oklch(71% 0.16 92); border-radius: 12px; background: oklch(87% 0.175 96); color: oklch(20% 0.014 255); box-shadow: 0 3px 0 0 oklch(71% 0.16 92); font-size: 13px; font-weight: 700; cursor: pointer; transition: transform 140ms cubic-bezier(0.34, 1.56, 0.64, 1); }
        .prompt-cta:hover:not(:disabled) { transform: translateY(-1px); }
        .prompt-cta:active:not(:disabled) { transform: translateY(2px); }
        .prompt-cta.is-secondary { min-height: 34px; background: oklch(99% 0.006 95); color: oklch(28% 0.014 255); border: 1.5px solid oklch(85% 0.02 95); box-shadow: 0 2px 0 0 oklch(80% 0.03 88); font-size: 12px; font-weight: 600; }
        .prompt-cta.is-secondary:hover { background: oklch(94% 0.02 95); }
        .prompt-cta:disabled { opacity: 0.55; cursor: not-allowed; }
        .prompt-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: oklch(44% 0.014 255); }
        .prompt-foot label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-weight: 500; }
        .prompt-dismiss { border: 0; background: transparent; color: oklch(46% 0.15 250); font-size: 12px; font-weight: 600; cursor: pointer; padding: 2px 0; }
        .prompt-dismiss:hover { text-decoration: underline; }
        .hud { position: absolute; top: 14px; right: 14px; max-width: calc(100% - 28px); pointer-events: auto; display: none; flex-wrap: wrap; align-items: center; gap: 5px; padding: 4px 8px 4px 10px; border-radius: 13px; background: oklch(19% 0.018 255 / 0.94); border: 1.5px solid oklch(33% 0.02 255); color: oklch(97% 0.01 95); box-shadow: 0 3px 0 0 oklch(12% 0.014 255 / 0.8); transition: opacity 150ms ease; }
        .hud.is-visible { display: flex; }
        .hud.is-idle { opacity: 0.16; }
        .hud.is-loading, .hud.is-error { opacity: 1; }
        .hud.is-error { border-color: oklch(68% 0.19 22 / 0.85); }
        .hud:hover, .hud:focus-within { opacity: 1; }
        .hud.is-collapsed { width: 38px; height: 38px; padding: 0; gap: 0; border-radius: 13px; justify-content: center; cursor: pointer; }
        .hud.is-collapsed .hud-item, .hud.is-collapsed .hud-status { display: none; }
        .hud.is-collapsed .hud-collapse { width: 100%; height: 100%; min-height: 0; padding: 0; border: 0; border-radius: 12px; display: grid; place-items: center; position: relative; }
        .hud.is-collapsed .hud-collapse-icon-open { display: none; }
        .hud.is-collapsed .hud-collapse-icon-closed { display: grid; place-items: center; }
        .hud:not(.is-collapsed) .hud-collapse-icon-closed { display: none; }
        .hud-collapse-dot { position: absolute; top: 5px; right: 5px; width: 6px; height: 6px; border-radius: 999px; background: oklch(84% 0.145 152); }
        .hud.is-loading .hud-collapse-dot { background: oklch(87% 0.175 96); }
        .hud.is-error .hud-collapse-dot { background: oklch(68% 0.19 22); }
        .hud-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: oklch(84% 0.012 95); white-space: nowrap; cursor: grab; touch-action: none; user-select: none; }
        .hud.is-dragging, .hud.is-dragging .hud-status, .hud.is-dragging .hud-collapse { cursor: grabbing; opacity: 1; }
        .hud-dot { width: 7px; height: 7px; border-radius: 999px; background: oklch(84% 0.145 152); }
        .hud.is-loading .hud-dot { background: oklch(87% 0.175 96); }
        .hud.is-error .hud-dot { background: oklch(68% 0.19 22); }
        .study-hint { display: none; margin: 0 auto 6px; padding: 4px 12px; border-radius: 999px; background: oklch(22% 0.02 255 / 0.94); border: 1px solid oklch(87% 0.175 96 / 0.55); color: oklch(94% 0.12 96); font-size: 11.5px; font-weight: 600; width: fit-content; max-width: 100%; }
        .study-hint.is-visible { display: block; }
        .hud-btn-retry { border-color: oklch(87% 0.175 96 / 0.7); color: oklch(93% 0.14 96); }
        .hud-btn-retry:hover { background: oklch(28% 0.025 255); }
        .hud-btn { min-height: 28px; padding: 0 8px; border-radius: 8px; border: 1px solid oklch(33% 0.02 255); background: transparent; color: oklch(91% 0.01 95); font-size: 11.5px; font-weight: 600; cursor: pointer; white-space: nowrap; }
        .hud-btn:hover { background: oklch(26% 0.02 255); color: oklch(98% 0.008 95); }
        .hud-btn[aria-pressed="true"] { background: oklch(87% 0.175 96 / 0.2); border-color: oklch(87% 0.175 96 / 0.65); color: oklch(94% 0.13 96); }
        .hud-float-wrap { position: relative; display: inline-flex; }
        .hud-menu { position: absolute; top: calc(100% + 6px); right: 0; min-width: 192px; padding: 4px; border-radius: 12px; background: oklch(19% 0.018 255 / 0.98); border: 1.5px solid oklch(33% 0.02 255); box-shadow: 0 10px 24px oklch(0% 0 0 / 0.45); display: none; flex-direction: column; gap: 2px; z-index: 10; }
        .hud-menu.is-open { display: flex; }
        .hud-menu-item { width: 100%; min-height: 30px; padding: 5px 10px; border: 0; border-radius: 8px; background: transparent; color: oklch(93% 0.01 95); font-size: 12px; font-weight: 600; text-align: left; cursor: pointer; white-space: nowrap; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .hud-menu-item:hover { background: oklch(27% 0.02 255); color: oklch(98% 0.008 95); }
        .hud-menu-item.is-active { color: oklch(92% 0.14 96); }
        .hud-menu-item.is-hidden { display: none; }
        .hud-close, .hud-collapse { border-color: transparent; color: oklch(80% 0.012 95); min-width: 28px; padding: 0; display: inline-grid; place-items: center; }
        .sub-overlay { position: absolute; left: 50%; bottom: 64px; transform: translateX(-50%); max-width: 84%; pointer-events: auto; text-align: center; cursor: grab; touch-action: none; display: none; user-select: none; }
        .sub-overlay.is-visible { display: block; }
        .sub-overlay.is-pip-open { display: none; }
        .sub-overlay.is-dragging { cursor: grabbing; }
        .sub-box { background: oklch(14% 0.014 255 / 0.68); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); border: 1px solid oklch(97% 0.01 95 / 0.16); border-radius: 14px; padding: 9px 16px 10px; box-shadow: 0 4px 18px oklch(0% 0 0 / 0.28); }
        .sub-src { color: oklch(97.5% 0.008 95); font-size: var(--sub-src-size, 15px); font-weight: 500; line-height: 1.45; text-shadow: 0 1px 2px oklch(0% 0 0 / 0.78); }
        .sub-src.is-hidden { display: none; }
        .sub-tr { margin-top: 3px; color: oklch(92% 0.135 96); font-size: var(--sub-tr-size, 18px); font-weight: 700; line-height: 1.5; padding-block: 0.06em; text-shadow: 0 1px 2px oklch(0% 0 0 / 0.8); transition: filter 140ms ease, opacity 140ms ease; }
        .sub-overlay.is-study:not(.is-paused):not(.is-word-open) .sub-tr { filter: blur(6px); opacity: 0.72; }
        .sub-overlay.is-study:hover .sub-tr,
        .sub-overlay.is-study.is-paused .sub-tr,
        .sub-overlay.is-study.is-word-open .sub-tr { filter: none; opacity: 1; }
        .se-word { cursor: pointer; border-radius: 5px; padding: 0 2px; transition: background 100ms ease, color 100ms ease; }
        .se-word:hover, .se-word.is-selected { background: oklch(87% 0.175 96 / 0.3); color: oklch(98% 0.01 95); }
        .word-pop { position: absolute; left: 50%; bottom: calc(100% + 8px); transform: translateX(-50%); min-width: 230px; max-width: 340px; padding: 10px 12px; border-radius: 14px; background: oklch(19% 0.018 255); border: 1.5px solid oklch(87% 0.175 96 / 0.7); color: oklch(97% 0.01 95); box-shadow: 0 10px 24px oklch(10% 0.014 255 / 0.55); text-align: left; display: none; cursor: default; }
        .word-pop.is-open { display: block; }
        .word-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .word-pop-term { font-size: 14px; font-weight: 700; color: oklch(97% 0.01 95); }
        .word-pop-tr { margin-top: 4px; font-size: 14px; font-weight: 700; color: oklch(92% 0.135 96); line-height: 1.4; }
        .word-pop-actions { margin-top: 8px; display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
        .word-pop-btn { min-height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid oklch(34% 0.02 255); background: transparent; color: oklch(97% 0.01 95); font-size: 11.5px; font-weight: 600; white-space: nowrap; cursor: pointer; }
        .word-pop-btn:hover { background: oklch(27% 0.02 255); }
        .word-pop-close { border: 0; background: transparent; color: oklch(80% 0.012 95); cursor: pointer; font-size: 13px; padding: 2px 4px; }
        .hud-btn.is-hidden, .hud-float-wrap.is-hidden { display: none; }
      </style>

      <div class="fab-wrap" id="fab-wrap">
        <div class="fab-row">
          <div class="fab-coach" id="fab-coach" role="status">
            <span>Bilingual subs · Alt+S</span>
            <button class="fab-coach-close" id="fab-coach-close" type="button" aria-label="Dismiss tip">✕</button>
          </div>
          <button class="fab" id="fab" type="button" aria-expanded="false" title="Sub Everything (Alt+S)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <rect x="4" y="6.8" width="11" height="3.4" rx="1.7" fill="#f7f5ec"/>
              <rect x="4" y="13.2" width="16" height="3.8" rx="1.9" fill="#eed65a"/>
            </svg>
            <span class="fab-dot" id="fab-dot" aria-hidden="true">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                <rect x="9" y="2" width="6" height="11" rx="3"/>
                <path d="M5 10v1a7 7 0 0 0 14 0v-1"/>
                <line x1="12" y1="18" x2="12" y2="22"/>
              </svg>
            </span>
          </button>
        </div>
        <div class="prompt-card" id="prompt-card" role="dialog">
          <div class="prompt-head">
            <span id="prompt-title">Enable bilingual subtitles?</span>
            <button class="prompt-close" id="prompt-close" type="button" aria-label="Close">✕</button>
          </div>
          <p class="prompt-desc" id="prompt-desc">Captions detected on this video. Click once to translate locally.</p>
          <div class="prompt-whisper-hint" id="prompt-whisper-hint">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex:0 0 auto">
              <rect x="9" y="2" width="6" height="11" rx="3"/>
              <path d="M5 10v1a7 7 0 0 0 14 0v-1"/>
              <line x1="12" y1="18" x2="12" y2="22"/>
            </svg>
            <span>Click toolbar icon (top-right) → Start Whisper AI</span>
          </div>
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
        <button class="hud-btn hud-item hud-btn-retry is-hidden" id="hud-retry" type="button" title="Retry loading local AI">Retry</button>
        <button class="hud-btn hud-item hud-btn-retry is-hidden" id="hud-switch-qwen" type="button" title="Switch to built-in Hunyuan-MT 1.8B offline model (~1.1 GB)">Use Hunyuan-MT</button>
        <button class="hud-btn hud-item is-hidden" id="hud-report" type="button" title="Report issue (pre-filled form)">Report</button>
        <button class="hud-btn hud-item" id="hud-study" type="button" aria-pressed="false" title="Study Mode: blur translation until pause, click words to look up, A/S/D keys">Study</button>
        <button class="hud-btn hud-item is-hidden" id="hud-autopause" type="button" aria-pressed="false" title="Auto-pause at the end of each subtitle line">⏸ Line</button>
        <div class="hud-float-wrap hud-item" id="hud-float-wrap">
          <button class="hud-btn" id="hud-float" type="button" aria-haspopup="menu" aria-expanded="false" aria-pressed="false" title="Float subtitles outside video">Float ▾</button>
          <div class="hud-menu" id="hud-float-menu" role="menu">
            <button class="hud-menu-item" id="hud-float-page" type="button" role="menuitem">Float on page</button>
            <button class="hud-menu-item" id="hud-pip" type="button" role="menuitem">Floating window (PiP)</button>
          </div>
        </div>
        <button class="hud-btn hud-item" id="hud-tone" type="button" aria-pressed="false">Natural</button>
        <button class="hud-btn hud-item" id="hud-display" type="button" aria-pressed="true">Bilingual</button>
        <button class="hud-btn hud-item" id="hud-save" type="button">Save</button>
        <button class="hud-btn hud-item hud-close" id="hud-close" type="button" aria-label="Close" title="Turn off subtitles">✕</button>
        <button class="hud-btn hud-collapse" id="hud-collapse" type="button" aria-expanded="true" title="Collapse toolbar">
          <svg class="hud-collapse-icon-open" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="hud-collapse-icon-closed" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <rect x="4" y="7" width="11" height="3.2" rx="1.6" fill="#f5f1ea"/>
              <rect x="4" y="13.4" width="16" height="3.6" rx="1.8" fill="#f2cf7e"/>
            </svg>
            <span class="hud-collapse-dot"></span>
          </span>
        </button>
      </div>

      <div class="sub-overlay" id="sub-overlay" title="Drag anywhere to reposition · Double-click to reset">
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
        <div class="study-hint" id="study-hint" role="status"></div>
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
      fabCoach: shadow.getElementById("fab-coach"),
      fabCoachClose: shadow.getElementById("fab-coach-close"),
      promptCard: shadow.getElementById("prompt-card"),
      promptTitle: shadow.getElementById("prompt-title"),
      promptDesc: shadow.getElementById("prompt-desc"),
      promptWhisperHint: shadow.getElementById("prompt-whisper-hint"),
      promptCta: shadow.getElementById("prompt-cta"),
      promptClose: shadow.getElementById("prompt-close"),
      promptAuto: shadow.getElementById("prompt-auto"),
      promptPick: shadow.getElementById("prompt-pick"),
      promptDismiss: shadow.getElementById("prompt-dismiss"),
      hud: shadow.getElementById("hud"),
      hudEngine: shadow.getElementById("hud-engine"),
      hudRetry: shadow.getElementById("hud-retry"),
      hudSwitchQwen: shadow.getElementById("hud-switch-qwen"),
      hudReport: shadow.getElementById("hud-report"),
      hudStudy: shadow.getElementById("hud-study"),
      hudAutoPause: shadow.getElementById("hud-autopause"),
      hudFloatWrap: shadow.getElementById("hud-float-wrap"),
      hudFloat: shadow.getElementById("hud-float"),
      hudFloatMenu: shadow.getElementById("hud-float-menu"),
      hudFloatPage: shadow.getElementById("hud-float-page"),
      hudPip: shadow.getElementById("hud-pip"),
      hudTone: shadow.getElementById("hud-tone"),
      hudDisplay: shadow.getElementById("hud-display"),
      hudSave: shadow.getElementById("hud-save"),
      hudCollapse: shadow.getElementById("hud-collapse"),
      hudClose: shadow.getElementById("hud-close"),
      subOverlay: shadow.getElementById("sub-overlay"),
      studyHint: shadow.getElementById("study-hint"),
      subSrc: shadow.getElementById("sub-src"),
      subTr: shadow.getElementById("sub-tr"),
      wordPop: shadow.getElementById("word-pop"),
      wordPopTerm: shadow.getElementById("word-pop-term"),
      wordPopTr: shadow.getElementById("word-pop-tr"),
      wordPopKeep: shadow.getElementById("word-pop-keep"),
      wordPopSave: shadow.getElementById("word-pop-save"),
      wordPopClose: shadow.getElementById("word-pop-close"),
    };

    // Shared 2D drag for both FAB icon and HUD/collapsed icon — drags inside video AND freely outside onto the web page
    let suppressIconClick = false;
    function wireCornerDrag(handleEl, boxEl) {
      let down = false, moved = false, startX = 0, startY = 0, startVpTop = 14, startVpRight = 14;
      handleEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        down = true;
        moved = false;
        const bRect = boxEl.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startVpTop = bRect.top;
        startVpRight = window.innerWidth - bRect.right;
        try { handleEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      });
      handleEl.addEventListener("pointermove", (e) => {
        if (!down) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        if (!moved) {
          moved = true;
          boxEl.classList.add("is-dragging");
          handleEl.classList.add("is-dragging");
        }
        const bRect = boxEl.getBoundingClientRect();
        const vpTop = Math.max(8, Math.min(window.innerHeight - bRect.height - 8, Math.round(startVpTop + dy)));
        const vpRight = Math.max(8, Math.min(window.innerWidth - bRect.width - 8, Math.round(startVpRight - dx)));

        const canFree = !document.fullscreenElement && window === window.top;
        const pRect = (shadowHost?.parentElement || player)?.getBoundingClientRect();
        const insidePlayer = pRect && pRect.width > 0 && pRect.height > 0
          && vpTop >= pRect.top - 8
          && vpTop + bRect.height <= pRect.bottom + 8
          && (window.innerWidth - vpRight) <= pRect.right + 8
          && (window.innerWidth - vpRight - bRect.width) >= pRect.left - 8;

        if (canFree && (settings.hudFree || !insidePlayer)) {
          if (!settings.hudFree) {
            settings.hudFree = true;
            mountHudInCurrentMode();
            try { handleEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          }
          settings.hudFreeTopPx = vpTop;
          settings.hudFreeRightPx = vpRight;
          ui.fabWrap.style.top = `${vpTop}px`;
          ui.fabWrap.style.right = `${vpRight}px`;
          ui.hud.style.top = `${vpTop}px`;
          ui.hud.style.right = `${vpRight}px`;
        } else if (pRect && pRect.width > 0 && pRect.height > 0) {
          const maxTop = Math.max(14, Math.round(pRect.height - bRect.height - 8));
          const maxRight = Math.max(14, Math.round(pRect.width - bRect.width - 8));
          const nextTop = Math.max(8, Math.min(maxTop, Math.round(vpTop - pRect.top)));
          const nextRight = Math.max(8, Math.min(maxRight, Math.round(vpRight - (window.innerWidth - pRect.right))));
          settings.hudTopPx = nextTop;
          settings.hudRightPx = nextRight;
          ui.fabWrap.style.top = `${nextTop}px`;
          ui.fabWrap.style.right = `${nextRight}px`;
          ui.hud.style.top = `${nextTop}px`;
          ui.hud.style.right = `${nextRight}px`;
        }
      });
      const finish = () => {
        if (!down) return;
        down = false;
        boxEl.classList.remove("is-dragging");
        handleEl.classList.remove("is-dragging");
        if (moved) {
          suppressIconClick = true;
          setTimeout(() => { suppressIconClick = false; }, 0);
          safeStorageSet({
            hudTopPx: settings.hudTopPx,
            hudRightPx: settings.hudRightPx,
            hudFree: Boolean(settings.hudFree),
            hudFreeTopPx: settings.hudFreeTopPx,
            hudFreeRightPx: settings.hudFreeRightPx,
          });
        }
      };
      handleEl.addEventListener("pointerup", finish);
      handleEl.addEventListener("pointercancel", finish);
    }

    wireCornerDrag(ui.fab, ui.fabWrap);
    wireCornerDrag(ui.hudCollapse, ui.hud);
    const hudStatusEl = shadow.querySelector(".hud-status");
    if (hudStatusEl) {
      wireCornerDrag(hudStatusEl, ui.hud);
      hudStatusEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        settings.hudFree = false;
        settings.hudTopPx = 14;
        settings.hudRightPx = 14;
        renderUiState();
        safeStorageSet({ hudFree: false, hudTopPx: 14, hudRightPx: 14 });
      });
    }

    ui.fab.addEventListener("click", (e) => {
      e.stopPropagation();
      if (suppressIconClick) return;
      if (!settings.firstRunSeen) {
        settings.firstRunSeen = true;
        safeStorageSet({ firstRunSeen: true });
      }
      promptOpen = !promptOpen;
      renderUiState();
    });
    ui.fabCoachClose?.addEventListener("click", (e) => {
      e.stopPropagation();
      settings.firstRunSeen = true;
      safeStorageSet({ firstRunSeen: true });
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

    ui.hudRetry.addEventListener("click", async (e) => {
      e.stopPropagation();
      consecutiveTranslateErrors = 0;
      autoHealCount = 0;
      translatorPrewarmCache.clear();
      const guessSrc = settings.sourceLang === "auto" ? (interceptedCache?.lang || detectedSourceLang || "en") : settings.sourceLang;
      if (settings.preferredEngine !== "qwen") prewarmTranslator(guessSrc, settings.targetLang || "vi");
      if (cues.length > 0 || liveMode || whisperActive) {
        await rebuildEngineAndRetranslate();
      } else {
        await startSubtitles();
      }
    });
    ui.hudSwitchQwen.addEventListener("click", async (e) => {
      e.stopPropagation();
      consecutiveTranslateErrors = 0;
      autoHealCount = 0;
      settings.preferredEngine = "qwen";
      await safeStorageSet({ preferredEngine: "qwen" });
      if (cues.length > 0 || liveMode || whisperActive) {
        await rebuildEngineAndRetranslate();
      } else {
        await startSubtitles();
      }
    });
    ui.hudReport?.addEventListener("click", (e) => {
      e.stopPropagation();
      window.open(buildHudReportUrl(lastHudErrorDetail), "_blank", "noopener");
    });
    ui.hudStudy.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.studyMode = !settings.studyMode;
      if (!settings.studyMode) closeWordPopup(false);
      const patch = { studyMode: settings.studyMode };
      if (settings.studyMode && !settings.studyHintSeen) {
        settings.studyHintSeen = true;
        patch.studyHintSeen = true;
        if (ui.studyHint) {
          ui.studyHint.textContent = hudT("hudStudyHint", "Tip: Click any word to look up · Press R to repeat · A/D to jump");
          ui.studyHint.classList.add("is-visible");
          clearTimeout(studyHintTimer);
          studyHintTimer = setTimeout(() => ui.studyHint?.classList.remove("is-visible"), 5500);
        }
      }
      await safeStorageSet(patch);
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
    const closeFloatMenu = () => {
      ui.hudFloatMenu?.classList.remove("is-open");
      ui.hudFloat?.setAttribute("aria-expanded", "false");
    };
    ui.hudFloat.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = !ui.hudFloatMenu.classList.contains("is-open");
      ui.hudFloatMenu.classList.toggle("is-open", willOpen);
      ui.hudFloat.setAttribute("aria-expanded", String(willOpen));
    });
    ui.hudFloatPage.addEventListener("click", async (e) => {
      e.stopPropagation();
      closeFloatMenu();
      if (settings.overlayFree) {
        settings.overlayFree = false;
        settings.overlayLeftPct = 50;
        settings.overlayBottomPx = 64;
      } else {
        if (pipWin && !pipWin.closed) closeDocumentPip();
        settings.overlayFree = true;
        // Place neatly below the video player when room exists, otherwise near bottom of viewport
        const pRect = (shadowHost?.parentElement || player)?.getBoundingClientRect();
        const belowSpace = pRect ? window.innerHeight - pRect.bottom : 0;
        settings.overlayFreeLeftPct = 50;
        settings.overlayFreeBottomPx = belowSpace >= 84
          ? Math.max(20, Math.round(belowSpace - 76))
          : 28;
      }
      await safeStorageSet({
        overlayFree: settings.overlayFree,
        overlayLeftPct: settings.overlayLeftPct,
        overlayBottomPx: settings.overlayBottomPx,
        overlayFreeLeftPct: settings.overlayFreeLeftPct,
        overlayFreeBottomPx: settings.overlayFreeBottomPx,
      });
      renderUiState();
    });
    ui.hudPip.addEventListener("click", (e) => {
      e.stopPropagation();
      closeFloatMenu();
      toggleDocumentPip();
    });
    document.addEventListener("click", closeFloatMenu);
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
    ui.hudCollapse.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (suppressIconClick) return;
      settings.hudCollapsed = !settings.hudCollapsed;
      await safeStorageSet({ hudCollapsed: settings.hudCollapsed });
      renderUiState();
      resetHudIdle();
    });
    ui.hudClose.addEventListener("click", (e) => {
      e.stopPropagation();
      userPausedAutoInTab = true;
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

    // Free 2D drag (X + Y) — stays inside player by default, auto-detaches to viewport when dragged outside video
    let dragX = 0, dragY = 0, startCenterX = 0, startVpBottom = 0;
    ui.subOverlay.addEventListener("pointerdown", (e) => {
      if (e.target?.closest?.(".se-word, .word-pop")) return;
      const oRect = ui.subOverlay.getBoundingClientRect();
      dragX = e.clientX;
      dragY = e.clientY;
      startCenterX = oRect.left + oRect.width / 2;
      startVpBottom = window.innerHeight - oRect.bottom;
      ui.subOverlay.classList.add("is-dragging");
      try { ui.subOverlay.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    ui.subOverlay.addEventListener("pointermove", (e) => {
      if (!ui.subOverlay.classList.contains("is-dragging")) return;
      const oRect = ui.subOverlay.getBoundingClientRect();
      const halfW = Math.min(oRect.width / 2, window.innerWidth * 0.45);
      const vpCenterX = Math.max(halfW + 12, Math.min(window.innerWidth - halfW - 12, startCenterX + (e.clientX - dragX)));
      const vpBottom = Math.max(12, Math.min(window.innerHeight - oRect.height - 12, Math.round(startVpBottom + (dragY - e.clientY))));

      const canFree = !document.fullscreenElement && window === window.top;
      const pRect = (shadowHost?.parentElement || player)?.getBoundingClientRect();

      if (canFree && settings.overlayFree) {
        const freeLeftPct = Math.round((vpCenterX / window.innerWidth) * 1000) / 10;
        ui.subOverlay.style.left = `${freeLeftPct}%`;
        ui.subOverlay.style.bottom = `${vpBottom}px`;
        settings.overlayFreeLeftPct = freeLeftPct;
        settings.overlayFreeBottomPx = vpBottom;
      } else if (pRect && pRect.width > 0 && pRect.height > 0) {
        const pHalfW = Math.min(oRect.width / 2, pRect.width * 0.45);
        const relLeftPx = Math.max(pHalfW + 12, Math.min(pRect.width - pHalfW - 12, vpCenterX - pRect.left));
        const nextLeftPct = Math.round((relLeftPx / pRect.width) * 1000) / 10;
        const maxBottom = Math.max(280, Math.round(pRect.height - oRect.height - 16));
        const nextBottom = Math.max(20, Math.min(maxBottom, Math.round(vpBottom - (window.innerHeight - pRect.bottom))));
        ui.subOverlay.style.left = `${nextLeftPct}%`;
        ui.subOverlay.style.bottom = `${nextBottom}px`;
        settings.overlayLeftPct = nextLeftPct;
        settings.overlayBottomPx = nextBottom;
      }
    });
    const finishDrag = () => {
      if (!ui.subOverlay.classList.contains("is-dragging")) return;
      ui.subOverlay.classList.remove("is-dragging");
      const nextByDomain = { ...(settings.overlayBottomByDomain || {}) };
      if (hostName && !settings.overlayFree) nextByDomain[hostName] = settings.overlayBottomPx;
      settings.overlayBottomByDomain = nextByDomain;
      safeStorageSet({
        overlayLeftPct: settings.overlayLeftPct,
        overlayBottomPx: settings.overlayBottomPx,
        overlayBottomByDomain: nextByDomain,
        overlayFree: Boolean(settings.overlayFree),
        overlayFreeLeftPct: settings.overlayFreeLeftPct,
        overlayFreeBottomPx: settings.overlayFreeBottomPx,
      });
    };
    ui.subOverlay.addEventListener("pointerup", finishDrag);
    ui.subOverlay.addEventListener("pointercancel", finishDrag);
    ui.subOverlay.addEventListener("dblclick", (e) => {
      if (e.target?.closest?.(".se-word, .word-pop")) return;
      settings.overlayFree = false;
      settings.overlayLeftPct = 50;
      settings.overlayBottomPx = 64;
      const nextByDomain = { ...(settings.overlayBottomByDomain || {}) };
      if (hostName) delete nextByDomain[hostName];
      settings.overlayBottomByDomain = nextByDomain;
      mountOverlayInCurrentMode();
      ui.subOverlay.style.left = "50%";
      ui.subOverlay.style.bottom = "64px";
      safeStorageSet({ overlayFree: false, overlayLeftPct: 50, overlayBottomPx: 64, overlayBottomByDomain: nextByDomain });
    });

    ensurePositioned(player);
    player.appendChild(shadowHost);
    player.addEventListener("mousemove", resetHudIdle, { passive: true });
    renderUiState();
  }

  function ensureFreeOverlayHost() {
    if (freeOverlayHost && freeOverlayHost.isConnected) return freeOverlayShadow;
    freeOverlayHost = document.createElement("div");
    freeOverlayHost.setAttribute("data-sub-everything-free-overlay", "1");
    Object.assign(freeOverlayHost.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483641",
    });
    freeOverlayShadow = freeOverlayHost.attachShadow({ mode: "open" });
    const baseStyle = shadow?.querySelector("style");
    if (baseStyle) freeOverlayShadow.appendChild(baseStyle.cloneNode(true));
    document.documentElement.appendChild(freeOverlayHost);
    return freeOverlayShadow;
  }

  function syncFreeOverlayVisibility() {
    if (!freeOverlayHost) return;
    // Hide floating viewport overlay only when video is both scrolled off-screen and paused
    const shouldHide = !videoInView && Boolean(video?.paused);
    freeOverlayHost.style.display = shouldHide ? "none" : "";
  }

  function ensureShadowHostConnected() {
    if (!shadowHost) return;
    if (!video || !video.isConnected) {
      const next = findBestVideo();
      if (next) video = next;
    }
    if (!video || !video.isConnected) return;
    const fs = document.fullscreenElement;
    const target = fs && fs !== video && fs.contains(video) ? fs : findPlayerContainer(video);
    if (!target) return;
    player = target;
    if (!shadowHost.isConnected || shadowHost.parentElement !== target) {
      ensurePositioned(target);
      target.appendChild(shadowHost);
      target.removeEventListener("mousemove", resetHudIdle);
      target.addEventListener("mousemove", resetHudIdle, { passive: true });
    }
  }

  function mountOverlayInCurrentMode() {
    if (!ui.subOverlay || !shadow) return;
    const canFree = !document.fullscreenElement && window === window.top;
    const useFree = Boolean(settings.overlayFree) && canFree;
    const useHudFree = Boolean(settings.hudFree) && canFree;
    if (useFree) {
      const fShadow = ensureFreeOverlayHost();
      if (ui.subOverlay.parentNode !== fShadow) fShadow.appendChild(ui.subOverlay);
      syncFreeOverlayVisibility();
    } else {
      ensureShadowHostConnected();
      if (ui.subOverlay.parentNode !== shadow) shadow.appendChild(ui.subOverlay);
      if (freeOverlayHost && !useHudFree) freeOverlayHost.style.display = "none";
    }
  }

  function mountHudInCurrentMode() {
    if (!ui.fabWrap || !ui.hud || !shadow) return;
    const canFree = !document.fullscreenElement && window === window.top;
    const useHudFree = Boolean(settings.hudFree) && canFree;
    const useSubFree = Boolean(settings.overlayFree) && canFree;
    if (useHudFree) {
      const fShadow = ensureFreeOverlayHost();
      if (ui.fabWrap.parentNode !== fShadow) fShadow.appendChild(ui.fabWrap);
      if (ui.hud.parentNode !== fShadow) fShadow.appendChild(ui.hud);
      syncFreeOverlayVisibility();
    } else {
      ensureShadowHostConnected();
      if (ui.fabWrap.parentNode !== shadow) shadow.appendChild(ui.fabWrap);
      if (ui.hud.parentNode !== shadow) shadow.appendChild(ui.hud);
      if (freeOverlayHost && !useSubFree) freeOverlayHost.style.display = "none";
    }
  }

  function resetHudIdle() {
    if (!ui.hud) return;
    ui.hud.classList.remove("is-idle");
    clearTimeout(idleTimer);
    if (active && hudStatusKind !== "loading" && hudStatusKind !== "error") {
      idleTimer = setTimeout(() => ui.hud?.classList.add("is-idle"), 2400);
    }
  }

  let lastReportedNeedsWhisper = null;

  function renderUiState() {
    if (!ui.fabWrap) return;
    const isHiddenDomain = Boolean(settings.hiddenDomains?.[hostName]);
    const hasCC = hasDetectableCaptions(video);
    const needsWhisper = Boolean(video) && !active && !isHiddenDomain && !hasCC;

    ui.fabWrap.classList.toggle("is-visible", Boolean(video) && !active && !isHiddenDomain);
    ui.fabCoach?.classList.toggle("is-visible", Boolean(video) && !active && !isHiddenDomain && !promptOpen && !settings.firstRunSeen);
    ui.fabDot.classList.toggle("is-visible", !hasCC);
    ui.fab.title = hasCC
      ? "Sub Everything (Alt+S)"
      : "No captions detected — Click toolbar icon for Whisper Audio AI";
    ui.fab.setAttribute("aria-expanded", String(promptOpen));
    ui.promptCard.classList.toggle("is-open", promptOpen && !active);
    ui.promptAuto.checked = Boolean(settings.autoDomains?.[hostName]);

    if (hasCC) {
      ui.promptTitle.textContent = "Enable bilingual subtitles?";
      ui.promptDesc.textContent = "Captions detected on this video. Click once to translate 100% locally.";
      ui.promptWhisperHint?.classList.remove("is-visible");
      ui.promptCta.classList.remove("is-secondary");
      ui.promptCta.textContent = "Enable subtitles";
      ui.promptCta.disabled = false;
    } else {
      ui.promptTitle.textContent = "No captions · Use Whisper AI";
      ui.promptDesc.textContent = "No CC track on this video. Use local Whisper Audio AI from the Chrome toolbar to transcribe speech (~70 MB, 1-time).";
      ui.promptWhisperHint?.classList.add("is-visible");
      ui.promptCta.classList.add("is-secondary");
      ui.promptCta.textContent = "Try live DOM captions";
      ui.promptCta.disabled = false;
    }

    if (lastReportedNeedsWhisper !== needsWhisper) {
      lastReportedNeedsWhisper = needsWhisper;
      safeSendMessage({ type: "BG_TAB_CAPTION_STATE", needsWhisper });
    }

    ui.hud.classList.toggle("is-visible", active);
    const collapsed = Boolean(settings.hudCollapsed);
    ui.hud.classList.toggle("is-collapsed", collapsed);
    mountHudInCurrentMode();
    const useHudFree = Boolean(settings.hudFree) && !document.fullscreenElement && window === window.top;
    const hudTop = Math.max(8, Number((useHudFree ? settings.hudFreeTopPx : settings.hudTopPx) ?? 14));
    const hudRight = Math.max(8, Number((useHudFree ? settings.hudFreeRightPx : settings.hudRightPx) ?? 14));
    ui.fabWrap.style.top = `${hudTop}px`;
    ui.fabWrap.style.right = `${hudRight}px`;
    ui.hud.style.top = `${hudTop}px`;
    // Keep expanded HUD inside container width if icon was dragged near left edge
    const containerW = useHudFree
      ? window.innerWidth
      : ((shadowHost?.parentElement || player)?.getBoundingClientRect?.().width || 0);
    const clampedHudRight = !collapsed && containerW > 0
      ? Math.min(hudRight, Math.max(8, Math.round(containerW - 620 - 12)))
      : hudRight;
    ui.hud.style.right = `${Math.max(8, clampedHudRight)}px`;
    if (ui.hudCollapse) {
      ui.hudCollapse.setAttribute("aria-expanded", String(!collapsed));
      ui.hudCollapse.title = collapsed ? "Expand Sub Everything toolbar" : "Collapse toolbar";
    }
    ui.hudStudy.setAttribute("aria-pressed", String(Boolean(settings.studyMode)));
    ui.hudAutoPause.classList.toggle("is-hidden", !settings.studyMode);
    ui.hudAutoPause.setAttribute("aria-pressed", String(Boolean(settings.autoPause)));
    const canTopFloat = window.top === window;
    const canPip = typeof window.documentPictureInPicture?.requestWindow === "function" && canTopFloat;
    const isPipOpen = Boolean(pipWin && !pipWin.closed);
    const isFreeOpen = Boolean(settings.overlayFree) && canTopFloat && !document.fullscreenElement;
    if (ui.hudFloatWrap) ui.hudFloatWrap.classList.toggle("is-hidden", !canTopFloat);
    if (ui.hudFloat) ui.hudFloat.setAttribute("aria-pressed", String(isPipOpen || isFreeOpen));
    if (ui.hudFloatPage) {
      ui.hudFloatPage.textContent = isFreeOpen ? "Dock back to video" : "Float on page";
      ui.hudFloatPage.classList.toggle("is-active", isFreeOpen);
    }
    ui.hudPip.classList.toggle("is-hidden", !canPip);
    ui.hudPip.textContent = isPipOpen ? "Close floating window" : "Floating window (PiP)";
    ui.hudPip.classList.toggle("is-active", isPipOpen);
    ui.hudPip.setAttribute("aria-pressed", String(isPipOpen));
    ui.hudTone.textContent = settings.tone === "terms" ? "Keep Terms" : "Natural";
    ui.hudTone.setAttribute("aria-pressed", String(settings.tone === "terms"));
    ui.hudDisplay.textContent = settings.display === "dual" ? "Bilingual" : "Target only";
    ui.hudDisplay.setAttribute("aria-pressed", String(settings.display === "dual"));

    const sizes = { sm: ["13px", "15.5px"], md: ["15px", "18px"], lg: ["17.5px", "21px"] }[settings.size] || ["15px", "18px"];
    ui.subOverlay.style.setProperty("--sub-src-size", sizes[0]);
    ui.subOverlay.style.setProperty("--sub-tr-size", sizes[1]);
    mountOverlayInCurrentMode();
    const useFree = Boolean(settings.overlayFree) && !document.fullscreenElement && window === window.top;
    if (useFree) {
      ui.subOverlay.style.left = `${settings.overlayFreeLeftPct ?? 50}%`;
      ui.subOverlay.style.bottom = `${settings.overlayFreeBottomPx ?? 28}px`;
    } else {
      const domainBottom = hostName ? settings.overlayBottomByDomain?.[hostName] : undefined;
      ui.subOverlay.style.left = `${settings.overlayLeftPct ?? 50}%`;
      ui.subOverlay.style.bottom = `${domainBottom ?? settings.overlayBottomPx ?? 64}px`;
    }
    ui.subOverlay.classList.toggle("is-study", Boolean(settings.studyMode));
    ui.subOverlay.classList.toggle("is-paused", Boolean(video?.paused));
    ui.subOverlay.classList.toggle("is-pip-open", Boolean(pipWin && !pipWin.closed));
    ui.subSrc.classList.toggle("is-hidden", settings.display === "target");
  }

  function syncPlayState() {
    if (!ui.subOverlay) return;
    const paused = Boolean(video?.paused);
    ui.subOverlay.classList.toggle("is-paused", paused);
    syncFreeOverlayVisibility();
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
    ui.subOverlay?.classList.remove("is-pip-open");
    renderUiState();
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
        ui.subOverlay?.classList.remove("is-pip-open");
        renderUiState();
      });
      if (ui.hudPip) ui.hudPip.setAttribute("aria-pressed", "true");
      ui.subOverlay?.classList.add("is-pip-open");
      renderUiState();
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
      if (!engine) {
        ui.wordPopTr.textContent = hudT("hudLookupUnavailable", "Lookup unavailable");
        return;
      }
      const map = await engine.translateBatch([{ id: 1, text: word }], []);
      const tr = String(map.get(1) || "").trim();
      if (seq !== lookupSeq || !ui.wordPop.classList.contains("is-open")) return;
      if (!tr) {
        ui.wordPopTr.textContent = hudT("hudLookupUnavailable", "Lookup unavailable");
        return;
      }
      lookupWordTr = tr;
      wordCache.set(cacheKey, lookupWordTr);
      ui.wordPopTr.textContent = lookupWordTr;
    } catch {
      if (seq === lookupSeq && ui.wordPop) ui.wordPopTr.textContent = hudT("hudLookupUnavailable", "Lookup unavailable");
    }
  }

  function stopLiveObserver() {
    clearTimeout(liveNoCaptionTimer);
    liveNoCaptionTimer = null;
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
    const added = extractCuesFromTrack(activeTextTrack, cues, cueSeenKeys, detectedSourceLang);
    if (added > 0 && liveMode) {
      stopLiveObserver();
      if (engine) setHudStatus("ready", readyHudLabel());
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
        const cached = liveCache.get(text);
        ui.subOverlay.classList.add("is-visible");
        setSourceText(text);
        ui.subTr.textContent = cached;
        syncPipSubtitle(text, cached);
        return;
      }
      inFlight = true;
      const seq = ++liveTranslateSeq;
      try {
        const prevCtx = liveHistory.slice(-2).map((t) => ({ text: t }));
        const map = await engine.translateBatch([{ id: seq, text }], prevCtx);
        const tr = map.get(seq) || "";
        if (tr) {
          consecutiveTranslateErrors = 0;
          autoHealCount = 0;
          if ((hudStatusKind === "error" || hudStatusKind === "loading") && active) {
            setHudStatus("ready", `${engine.name} · Live`);
          }
          liveCache.set(text, tr);
          liveHistory.push(text);
          if (liveHistory.length > 10) liveHistory.shift();
          if (active && seq === liveTranslateSeq) {
            ui.subOverlay.classList.add("is-visible");
            setSourceText(text);
            ui.subTr.textContent = tr;
            syncPipSubtitle(text, tr);
          }
        } else {
          consecutiveTranslateErrors += 1;
          if (consecutiveTranslateErrors === 2 && autoHealCount < 1) {
            const healed = await trySelfHealEngine();
            if (healed && !pending) pending = text;
          } else if (consecutiveTranslateErrors >= 3 && active && hudStatusKind !== "error") {
            setHudStatus("error", "Live translation stalled · Click Retry", {
              canRetry: true,
              canSwitchQwen: settings.preferredEngine !== "qwen",
            });
          }
        }
      } catch (err) {
        consecutiveTranslateErrors += 1;
        if (consecutiveTranslateErrors === 2 && autoHealCount < 1) {
          const healed = await trySelfHealEngine();
          if (healed && !pending) pending = text;
        } else if (consecutiveTranslateErrors >= 3 && active) {
          const msg = String(err?.message || "Translation failed").slice(0, 44);
          setHudStatus("error", `AI error: ${msg}`, {
            detail: err?.message,
            canRetry: true,
            canSwitchQwen: settings.preferredEngine !== "qwen",
          });
        }
      } finally {
        inFlight = false;
        if (active && pending && consecutiveTranslateErrors < 3) setTimeout(flush, 25);
      }
    };
    let sawAnyCaption = false;
    const armNoCaptionWatchdog = () => {
      clearTimeout(liveNoCaptionTimer);
      liveNoCaptionTimer = setTimeout(() => {
        if (!active || !liveMode || sawAnyCaption || whisperActive) return;
        if (video && video.paused) {
          armNoCaptionWatchdog();
          return;
        }
        setHudStatus("error", hudT("hudNoCaptions", "No captions found · Turn on CC or click icon for Whisper"), {
          detail: hudT("hudNoCaptionsDetail", "Turn on CC in the player, use Pick sub, or click the Sub Everything toolbar icon for Whisper AI."),
          canRetry: true,
          canSwitchQwen: false,
        });
        safeSendMessage({ type: "BG_TAB_CAPTION_STATE", needsWhisper: true });
      }, 6000);
    };

    const handleDom = () => {
      if (!active || !liveMode) return;
      const text = readLiveDomCaptionText();
      if (!text) {
        ui.subOverlay.classList.remove("is-visible");
        lastLiveText = "";
        return;
      }
      sawAnyCaption = true;
      clearTimeout(liveNoCaptionTimer);
      if ((hudStatusKind === "error" || hudStatusKind === "loading") && engine) {
        setHudStatus("ready", readyHudLabel());
      }
      if (text === lastLiveText) return;
      if (lastLiveText && settings.studyMode && settings.autoPause && video && !video.paused) {
        video.pause();
        syncPlayState();
      }
      lastLiveText = text;
      liveTimeline.push({ start: Math.max(0, Number(video?.currentTime || 0)), text });
      if (liveTimeline.length > 30) liveTimeline.shift();
      if (liveCache.has(text)) {
        const cached = liveCache.get(text);
        ui.subOverlay.classList.add("is-visible");
        setSourceText(text);
        ui.subTr.textContent = cached;
        syncPipSubtitle(text, cached);
        return;
      }
      // Keep previous subtitle intact until the new translation is ready (no "…" flash)
      pending = text;
      flush();
    };
    const root = siteKind === "youtube" ? player : (player.parentElement || document.body);
    captionObserver = new MutationObserver(handleDom);
    captionObserver.observe(root, { childList: true, subtree: true, characterData: true });
    handleDom();
    if (!sawAnyCaption) armNoCaptionWatchdog();
  }

  function renderCurrentCue() {
    if (!active || liveMode || whisperActive || !ui.subOverlay) return;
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
    // Keep previous subtitle on screen until this cue's translation is ready (no "…" flash)
    if (!cur.translated) return;
    ui.subOverlay.classList.add("is-visible");
    if (cur.text !== currentRenderedSrc) setSourceText(cur.text);
    ui.subTr.textContent = cur.translated;
    syncPipSubtitle(cur.text, cur.translated);
    if (settings.studyMode && settings.autoPause && !video.paused && cur.end - t <= 0.14 && lastAutoPausedCueId !== cur.id) {
      lastAutoPausedCueId = cur.id;
      video.pause();
      syncPlayState();
    }
  }

  async function pumpLookAhead() {
    if (!active || liveMode || translating || !engine || !cues.length || !isContextAlive()) return;
    const t = video.currentTime;
    // Prioritize the currently playing cue first with batchSize=1 so on-screen text appears 3x faster
    let currentIdx = -1;
    for (let i = cues.length - 1; i >= 0; i--) {
      if (t >= cues[i].start && t <= cues[i].end && !cues[i].translated) { currentIdx = i; break; }
    }
    const startIdx = currentIdx !== -1
      ? currentIdx
      : cues.findIndex((c) => c.end >= t - 0.5 && c.start <= t + 60 && !c.translated);
    if (startIdx === -1) return;
    translating = true;
    try {
      const targetBatchSize = currentIdx !== -1 ? 1 : engine.batchSize;
      const batch = [];
      for (let i = startIdx; i < cues.length && batch.length < targetBatchSize; i++) {
        if (!cues[i].translated) batch.push(cues[i]);
      }
      if (!batch.length) return;
      const prevCtx = cues.slice(Math.max(0, startIdx - 2), startIdx);
      const map = await engine.translateBatch(batch, prevCtx);
      let filled = 0;
      for (const c of batch) {
        if (map.has(c.id)) {
          c.translated = map.get(c.id);
          filled += 1;
        }
      }
      if (filled > 0) {
        consecutiveTranslateErrors = 0;
        autoHealCount = 0;
        if (hudStatusKind === "error" || hudStatusKind === "loading") {
          const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
          setHudStatus("ready", `${engine.name} (${src}→${settings.targetLang})`);
        }
      } else {
        consecutiveTranslateErrors += 1;
      }
      renderCurrentCue();
    } catch (err) {
      consecutiveTranslateErrors += 1;
      if (consecutiveTranslateErrors >= 3 && active) {
        const msg = String(err?.message || "Translation failed").slice(0, 44);
        setHudStatus("error", `AI error: ${msg}`, { detail: err?.message, canRetry: true, canSwitchQwen: settings.preferredEngine !== "qwen" });
      }
    } finally {
      translating = false;
      if (active && !liveMode && isContextAlive()) {
        if (consecutiveTranslateErrors === 2 && autoHealCount < 1) {
          trySelfHealEngine().then((healed) => {
            if (healed && active && !liveMode) setTimeout(pumpLookAhead, 50);
          });
          return;
        }
        if (consecutiveTranslateErrors >= 3) {
          if (hudStatusKind !== "error") {
            setHudStatus("error", hudT("hudStalled", "Translation stalled · Click Retry"), { canRetry: true, canSwitchQwen: settings.preferredEngine !== "qwen" });
          }
          return;
        }
        const more = cues.some((c) => c.end >= video.currentTime - 0.5 && c.start <= video.currentTime + 60 && !c.translated);
        if (more) {
          const delay = consecutiveTranslateErrors === 0 ? 15 : consecutiveTranslateErrors === 1 ? 250 : 1200;
          setTimeout(pumpLookAhead, delay);
        }
      }
    }
  }

  function readyHudLabel() {
    if (whisperActive) return "Whisper · Live";
    const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
    return liveMode ? `${engine.name} · Live` : `${engine.name} (${src}→${settings.targetLang})`;
  }

  async function trySelfHealEngine() {
    if (!active || autoHealCount >= 1) return false;
    if (autoHealInFlight) return autoHealInFlight;
    const seq = sessionSeq;
    autoHealCount += 1;
    autoHealInFlight = (async () => {
      translatorPrewarmCache.clear();
      translatorPrewarmErrors.clear();
      engine?.destroy();
      engine = null;
      const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
      setHudStatus("loading", hudT("hudReconnectingAi", "Reconnecting local AI…"));
      const next = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine, liveMode || whisperActive);
      if (!active || seq !== sessionSeq) {
        next?.destroy?.();
        return false;
      }
      engine = next;
      if (engine) {
        consecutiveTranslateErrors = 0;
        setHudStatus("ready", readyHudLabel());
        return true;
      }
      const err = lastEngineError || { message: "Local AI unavailable", canRetry: true, canSwitchQwen: true };
      setHudStatus("error", err.message, err);
      return false;
    })().finally(() => { autoHealInFlight = null; });
    return autoHealInFlight;
  }

  function onTimeUpdate() {
    if (!active) return;
    if (activeTextTrack) extractCuesFromTrack(activeTextTrack, cues, cueSeenKeys, detectedSourceLang);
    renderCurrentCue();
    pumpLookAhead();
  }

  async function rebuildEngineAndRetranslate() {
    if (!active) return;
    const seq = ++sessionSeq;
    consecutiveTranslateErrors = 0;
    autoHealCount = 0;
    whisperEngineFailed = false;
    for (const c of cues) c.translated = "";
    liveCache.clear();
    lastLiveText = "";
    engine?.destroy();
    engine = null;
    const src = settings.sourceLang === "auto" ? detectedSourceLang : settings.sourceLang;
    setHudStatus("loading", hudT("hudLoadingAi", "Loading local AI…"));
    const next = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine, liveMode || whisperActive);
    if (!active || seq !== sessionSeq) {
      next?.destroy?.();
      return;
    }
    engine = next;
    renderUiState();
    if (engine) {
      setHudStatus("ready", readyHudLabel());
      if (!liveMode && !whisperActive) { renderCurrentCue(); pumpLookAhead(); }
    } else {
      const err = lastEngineError || { message: "Local AI unavailable", canRetry: true, canSwitchQwen: true };
      setHudStatus("error", err.message, err);
    }
  }

  async function startSubtitles(opts = {}) {
    if (!isContextAlive()) {
      if (!opts.auto && ui.hud) {
        ui.hud.classList.add("is-visible");
        setHudStatus("error", hudT("hudExtUpdated", "Extension updated — reload this tab"), { canRetry: false, canSwitchQwen: false, canReport: false });
      }
      return;
    }
    const seq = ++sessionSeq;
    userPausedAutoInTab = false;
    if (whisperActive) {
      whisperActive = false;
      safeSendMessage({ type: "BG_STOP_WHISPER" });
    }
    if (!video || !video.isConnected) attachToVideo();
    if (!video) return;
    consecutiveTranslateErrors = 0;
    autoHealCount = 0;
    whisperEngineFailed = false;
    // Pre-warm Chrome Translator synchronously while the click user gesture is still active
    // so "downloadable" language packs (e.g. en->vi on Udemy) can initialize without NotAllowedError.
    const guessSrc = settings.sourceLang === "auto" ? (interceptedCache?.lang || detectedSourceLang || "en") : settings.sourceLang;
    if (settings.preferredEngine !== "qwen") prewarmTranslator(guessSrc, settings.targetLang || "vi");
    active = true;
    promptOpen = false;
    if (!settings.firstRunSeen) {
      settings.firstRunSeen = true;
      safeStorageSet({ firstRunSeen: true });
    }
    safeStorageGet({ usageCount: 0 }).then((d) => {
      const next = (Number(d?.usageCount) || 0) + 1;
      if (next <= 20) safeStorageSet({ usageCount: next });
    });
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
    renderUiState();
    setHudStatus("loading", hudT("hudFetching", "Fetching captions…"));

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
      if (!active || seq !== sessionSeq) return;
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
    const tgt = (settings.targetLang || "vi").split("-")[0].toLowerCase();
    const srcBase = (src || "").split("-")[0].toLowerCase();
    const skippedLangs = Array.isArray(settings.skipLanguages) ? settings.skipLanguages : [];
    // When auto-starting on a video already in the user's main language or skipLanguages, exit silently
    if (opts.auto && srcBase && (srcBase === tgt || skippedLangs.includes(srcBase))) {
      stopSubtitles();
      return;
    }
    setHudStatus("loading", hudT("hudLoadingAi", "Loading local AI…"));
    engine?.destroy();
    engine = null;
    const useFastLive = cues.length === 0;
    const nextEngine = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine, useFastLive);
    if (!active || seq !== sessionSeq) {
      nextEngine?.destroy?.();
      return;
    }
    engine = nextEngine;
    if (!engine) {
      if (opts.auto && lastEngineError?.code === "SAME_LANG") {
        stopSubtitles();
        return;
      }
      const err = lastEngineError || { message: "Enable Chrome AI flags", canRetry: true, canSwitchQwen: true };
      setHudStatus("error", err.message, err);
      return;
    }

    if (cues.length > 0) {
      setHudStatus("ready", `${engine.name} (${src}→${settings.targetLang})`);
      renderCurrentCue();
      pumpLookAhead();
    } else {
      setHudStatus("ready", `${engine.name} · Live`);
      startLiveDomObserver();
    }
  }

  function stopSubtitles() {
    sessionSeq += 1;
    active = false;
    whisperEngineFailed = false;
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
    consecutiveTranslateErrors = 0;
    autoHealCount = 0;
    setHudStatus("idle", "Off");
    if (ui.subOverlay) ui.subOverlay.classList.remove("is-visible");
    renderUiState();
  }

  async function handleWhisperTranscript(text) {
    if (!active || !whisperActive || !text || !ui.subOverlay) return;
    if (!engine && !whisperEngineFailed) {
      if (!whisperEngineInit) {
        const seq = sessionSeq;
        const src = settings.sourceLang === "auto" ? "en" : settings.sourceLang;
        whisperEngineInit = createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine, true)
          .then((next) => {
            if (!active || !whisperActive || seq !== sessionSeq) {
              next?.destroy?.();
              return null;
            }
            engine = next;
            if (!engine) {
              whisperEngineFailed = true;
              const err = lastEngineError || { message: "Local AI unavailable", canRetry: true, canSwitchQwen: true };
              setHudStatus("error", err.message, err);
            } else if (hudStatusKind === "loading") {
              setHudStatus("ready", "Whisper · Live");
            }
            return engine;
          })
          .finally(() => { whisperEngineInit = null; });
      }
      await whisperEngineInit;
    }
    if (!active || !whisperActive) return;
    if (currentRenderedSrc && text !== currentRenderedSrc && settings.studyMode && settings.autoPause && video && !video.paused) {
      video.pause();
      syncPlayState();
    }
    liveTimeline.push({ start: Math.max(0, Number(video?.currentTime || 0)), text });
    if (liveTimeline.length > 30) liveTimeline.shift();
    if (liveCache.has(text)) {
      const cached = liveCache.get(text);
      ui.subOverlay.classList.add("is-visible");
      setSourceText(text);
      ui.subTr.textContent = cached;
      syncPipSubtitle(text, cached);
      return;
    }
    if (!engine) {
      ui.subOverlay.classList.add("is-visible");
      setSourceText(text);
      ui.subTr.textContent = text;
      syncPipSubtitle(text, text);
      return;
    }
    // Keep previous subtitle visible while translating; swap atomically when ready (no "…" flash)
    const seq = ++liveTranslateSeq;
    const prevCtx = liveHistory.slice(-2).map((t) => ({ text: t }));
    let tr = text;
    try {
      const map = await engine.translateBatch([{ id: seq, text }], prevCtx);
      const translated = map.get(seq) || "";
      if (translated) {
        tr = translated;
        consecutiveTranslateErrors = 0;
        autoHealCount = 0;
        if ((hudStatusKind === "error" || hudStatusKind === "loading") && active) {
          setHudStatus("ready", "Whisper · Live");
        }
      } else {
        consecutiveTranslateErrors += 1;
        if (consecutiveTranslateErrors === 2 && autoHealCount < 1) {
          await trySelfHealEngine();
        } else if (consecutiveTranslateErrors >= 3 && active && hudStatusKind !== "error") {
          setHudStatus("error", "Whisper translate failed · Click Retry", {
            canRetry: true,
            canSwitchQwen: settings.preferredEngine !== "qwen",
          });
        }
      }
    } catch (err) {
      consecutiveTranslateErrors += 1;
      if (consecutiveTranslateErrors === 2 && autoHealCount < 1) {
        await trySelfHealEngine();
      } else if (consecutiveTranslateErrors >= 3 && active) {
        const msg = String(err?.message || "Translation failed").slice(0, 44);
        setHudStatus("error", `AI error: ${msg}`, {
          detail: err?.message,
          canRetry: true,
          canSwitchQwen: settings.preferredEngine !== "qwen",
        });
      }
    }
    if (tr !== text) {
      liveCache.set(text, tr);
      liveHistory.push(text);
      if (liveHistory.length > 10) liveHistory.shift();
    }
    if (active && whisperActive && seq === liveTranslateSeq) {
      ui.subOverlay.classList.add("is-visible");
      setSourceText(text);
      ui.subTr.textContent = tr;
      syncPipSubtitle(text, tr);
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
    if (videoObserver) { videoObserver.disconnect(); videoObserver = null; }
    videoInView = true;
    if (typeof IntersectionObserver === "function") {
      videoObserver = new IntersectionObserver((entries) => {
        videoInView = Boolean(entries[0]?.isIntersecting);
        syncFreeOverlayVisibility();
      }, { threshold: 0.05 });
      videoObserver.observe(video);
    }
    mountShadowUi();
    ensureShadowHostConnected();
    renderUiState();
    return true;
  }

  document.addEventListener("fullscreenchange", () => {
    if (!shadowHost || !player) return;
    const fs = document.fullscreenElement;
    const target = fs && fs !== video ? fs : player;
    ensurePositioned(target);
    if (shadowHost.parentElement !== target) target.appendChild(shadowHost);
    renderUiState();
  });

  function shouldAutoStartOnSite() {
    if (userPausedAutoInTab || settings.hiddenDomains?.[hostName]) return false;
    return Boolean(settings.autoStartAll || settings.autoDomains?.[hostName]);
  }

  // Watch for dynamically mounted videos, pre-roll ad -> main video handoffs, & SPA lecture transitions
  const watcherTimer = setInterval(() => {
    if (!isContextAlive()) {
      if (active && ui.hud) {
        setHudStatus("error", hudT("hudExtUpdated", "Extension updated — reload this tab"), { canRetry: false, canSwitchQwen: false, canReport: false });
      }
      clearInterval(watcherTimer);
      return;
    }
    const vr = video?.isConnected ? video.getBoundingClientRect() : null;
    const videoCollapsed = !vr || vr.width < 160 || vr.height < 90;
    const candidate = video && !videoCollapsed ? findBestVideo() : null;
    const switchedToPlaying = Boolean(candidate && candidate !== video && !candidate.paused && !candidate.ended);
    if (!video || !video.isConnected || videoCollapsed || switchedToPlaying) {
      const prevVideo = video;
      if (attachToVideo()) {
        if (active && !whisperActive && video !== prevVideo) startSubtitles();
        else if (!active && shouldAutoStartOnSite() && hasDetectableCaptions(video)) startSubtitles({ auto: true });
      }
      return;
    }
    if (shadowHost && !shadowHost.isConnected) {
      ensureShadowHostConnected();
      renderUiState();
    }
    const nextKey = getMediaKey(video);
    if (nextKey && nextKey !== activeMediaKey) {
      activeMediaKey = nextKey;
      ensureShadowHostConnected();
      if (active && !whisperActive) startSubtitles();
      else if (!active && shouldAutoStartOnSite() && hasDetectableCaptions(video)) startSubtitles({ auto: true });
      else renderUiState();
    }
  }, 1400);

  const isTopFrame = window === window.top;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "SUB_PROBE") {
      attachToVideo();
      const hasVideo = Boolean(video && video.isConnected);
      if (!hasVideo) {
        // Avoid racing ahead of an embedded video <iframe> when all_frames: true
        if (!isTopFrame) return false;
        if (document.querySelector("iframe")) {
          setTimeout(() => {
            sendResponse({
              hasVideo: Boolean(video && video.isConnected),
              hasCC: hasDetectableCaptions(video),
              active,
              whisperActive,
              engineName: engine?.name || "",
            });
          }, 80);
          return true;
        }
      }
      sendResponse({
        hasVideo,
        hasCC: hasDetectableCaptions(video),
        active,
        whisperActive,
        engineName: engine?.name || "",
      });
      return true;
    }
    if (msg?.type === "SUB_WHISPER_STARTED") {
      attachToVideo();
      if (!(video && video.isConnected) && (!isTopFrame || document.querySelector("iframe"))) return false;
      sessionSeq += 1;
      active = true;
      whisperActive = true;
      whisperEngineFailed = false;
      promptOpen = false;
      stopLiveObserver();
      detachTrackListener();
      renderUiState();
      setHudStatus("ready", "Whisper · Live");
      sendResponse({ ok: true });
      return true;
    }
    if (msg?.type === "SUB_WHISPER_ENDED") {
      if (whisperActive) {
        whisperActive = false;
        setHudStatus("error", msg.reason || hudT("hudWhisperStopped", "Whisper stopped · Restart from extension icon"), {
          detail: msg.reason,
          canRetry: false,
          canSwitchQwen: false,
        });
      }
      return false;
    }
    if (msg?.type === "SUB_WHISPER_LINE" && msg.text) {
      handleWhisperTranscript(msg.text);
      return false;
    }
    if (msg?.type === "AI_PROGRESS" && ui.hudEngine && active) {
      const isQwenActive = settings.preferredEngine === "qwen" || engine?.name === "Hunyuan-MT 1.8B";
      if (whisperActive && msg.engine !== "whisper") return false;
      if (!whisperActive && msg.engine === "whisper") return false;
      if (msg.engine === "qwen" && !isQwenActive) return false;
      if (msg.pct >= 100) {
        if (whisperActive) {
          setHudStatus("ready", "Whisper · Live");
        } else if (engine) {
          consecutiveTranslateErrors = 0;
          setHudStatus("ready", readyHudLabel());
          if (!liveMode) {
            renderCurrentCue();
            pumpLookAhead();
          }
        }
      } else {
        setHudStatus("loading", `${msg.status || "Loading…"} ${msg.pct}%`);
      }
      return false;
    }
    if (msg?.type === "AI_ERROR" && ui.hudEngine && active) {
      const isQwenActive = settings.preferredEngine === "qwen" || engine?.name === "Hunyuan-MT 1.8B";
      if (whisperActive && msg.engine !== "whisper") return false;
      if (!whisperActive && msg.engine === "whisper") return false;
      if (msg.engine === "qwen" && !isQwenActive) return false;
      const errText = String(msg.error || "Local AI failed").slice(0, 46);
      setHudStatus("error", `AI error: ${errText}`, {
        detail: msg.error,
        canRetry: true,
        canSwitchQwen: msg.engine !== "qwen" && settings.preferredEngine !== "qwen",
      });
      return false;
    }
    if (msg?.type === "SUB_TOGGLE") {
      attachToVideo();
      if (!(video && video.isConnected) && (!isTopFrame || document.querySelector("iframe"))) return false;
      if (active) {
        userPausedAutoInTab = true;
        stopSubtitles();
        sendResponse({ active: false });
      } else {
        startSubtitles().then(() => sendResponse({ active, engineName: engine?.name || "" }));
      }
      return true;
    }
    if (msg?.type === "SUB_START_PICKER") {
      attachToVideo();
      if (!(video && video.isConnected) && (!isTopFrame || document.querySelector("iframe"))) return false;
      startSubtitlePicker();
      sendResponse({ ok: true });
      return true;
    }
    if (msg?.type === "SUB_GET_TRANSCRIPT") {
      if (!(video && video.isConnected) && !cues.length && (!isTopFrame || document.querySelector("iframe"))) return false;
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
      loadHudLocale(settings.uiLang);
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
  safeStorageGet(Object.keys(settings)).then((stored) => {
    settings = { ...settings, ...stored };
    loadHudLocale(settings.uiLang);
    if (!settings.targetLang) {
      let uiLang = "en";
      try { uiLang = (chrome.i18n?.getUILanguage?.() || navigator.language || "en").split("-")[0].toLowerCase(); } catch { /* ignore */ }
      settings.targetLang = LANG_NAMES[uiLang] ? uiLang : "en";
    }
    if (attachToVideo()) {
      // Pre-warm cached Hunyuan-MT into GPU silently on video pages so subtitles start with 0ms wait
      if (settings.preferredEngine === "qwen" && settings.hymtDownloaded) {
        safeSendMessage({ type: "BG_LOAD_QWEN", async: true });
      }
      if (shouldAutoStartOnSite() && hasDetectableCaptions(video)) {
        startSubtitles({ auto: true });
      }
    }
  }).catch(() => {});

  // React live if user enables Auto-start or changes UI language while a video tab is already open
  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area !== "local" || !isContextAlive()) return;
    if (changes.uiLang) {
      settings.uiLang = changes.uiLang.newValue || "";
      loadHudLocale(settings.uiLang);
    }
    if (changes.targetLang?.newValue) settings.targetLang = changes.targetLang.newValue;
    if (Array.isArray(changes.skipLanguages?.newValue)) settings.skipLanguages = changes.skipLanguages.newValue;
    if (changes.preferredEngine?.newValue) settings.preferredEngine = changes.preferredEngine.newValue;
    if (typeof changes.hymtDownloaded?.newValue === "boolean") settings.hymtDownloaded = changes.hymtDownloaded.newValue;
    if (typeof changes.autoStartAll?.newValue === "boolean") {
      settings.autoStartAll = changes.autoStartAll.newValue;
      if (settings.autoStartAll && !active && video?.isConnected && shouldAutoStartOnSite() && hasDetectableCaptions(video)) {
        startSubtitles({ auto: true });
      }
    }
  });
})();
