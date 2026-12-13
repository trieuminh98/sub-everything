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
      playerSelector: "#movie_player, #ytd-player .html5-video-player, .html5-video-player",
      captionSelector: ".ytp-caption-segment",
      hideNativeCss: ".ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }",
    },
    udemy: {
      match: /(^|\.)udemy\.com$/,
      playerSelector: '[data-purpose="video-player"], [class*="video-player--video-wrapper"], [class*="shaka-video-container"], .video-js',
      captionSelector: '[data-purpose="captions-cue-text"], [class*="captions-display--captions-cue-text"]',
      hideNativeCss: '[data-purpose="captions-cue-text"], [class*="captions-display--captions-container"], .vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }',
    },
    coursera: {
      match: /(^|\.)coursera\.org$/,
      playerSelector: '.rc-VideoMiniPlayer, .vjs-tech, .video-js, [data-testid="video-player"]',
      captionSelector: '.rc-Phrase, [data-testid="caption-text"], .vjs-text-track-cue',
      hideNativeCss: '.vjs-text-track-display, [data-testid="caption-text"] { opacity: 0 !important; pointer-events: none !important; }',
    },
    netflix: {
      match: /(^|\.)netflix\.com$/,
      playerSelector: '.watch-video--player-view, [data-uia="video-canvas"]',
      captionSelector: ".player-timedtext-text-container",
      hideNativeCss: ".player-timedtext { opacity: 0 !important; pointer-events: none !important; }",
    },
    primevideo: {
      match: /(^|\.)(primevideo\.com|amazon\.(com|co\.uk|de|jp))$/,
      playerSelector: ".webPlayerSDKContainer, .cascadesContainer",
      captionSelector: ".atvwebplayersdk-captions-text",
      hideNativeCss: ".atvwebplayersdk-captions-overlay { opacity: 0 !important; pointer-events: none !important; }",
    },
    vimeo: {
      match: /(^|\.)vimeo\.com$/,
      playerSelector: ".vp-player-inner, .player",
      captionSelector: ".vp-captions span",
      hideNativeCss: ".vp-captions { opacity: 0 !important; pointer-events: none !important; }",
    },
    videojs: {
      match: /(^|\.)(edx\.org|frontendmasters\.com|skillshare\.com|linkedin\.com|pluralsight\.com|bilibili\.com)$/,
      playerSelector: ".video-js, .plyr, .bpx-player-video-area, [class*='video-player']",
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
    autoDomains: {},
    hiddenDomains: {},
    overlayBottomPx: 64,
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

  // UI refs inside Shadow DOM
  let ui = {};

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
    if (siteKind === "youtube") {
      return (
        document.getElementById("movie_player") ||
        document.querySelector("#ytd-player .html5-video-player") ||
        document.querySelector(".html5-video-player") ||
        v.parentElement ||
        document.body
      );
    }
    if (siteAdapter?.playerSelector) {
      const matched = v.closest(siteAdapter.playerSelector) || document.querySelector(siteAdapter.playerSelector);
      if (matched) return matched;
    }
    return (
      v.closest('[data-purpose="video-player"], .video-js, .plyr, .jwplayer, [class*="video-player"], [class*="player-container"]') ||
      v.parentElement ||
      document.body
    );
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
    return `${location.pathname}${location.search}|${v?.currentSrc || v?.src || ""}`;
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

  function hasDetectableCaptions(v) {
    if (!v) return false;
    if (siteKind === "youtube") return Boolean(getYouTubeVideoId() || document.querySelector(".ytp-caption-segment"));
    if (pickHtml5TextTrack(v)) return true;
    if (siteAdapter?.captionSelector && document.querySelector(siteAdapter.captionSelector)) return true;
    if (siteKind === "udemy" && document.querySelector('[data-purpose="captions-dropdown-button"]')) return true;
    return false;
  }

  function extractCuesFromTrack(track, list = [], seen = new Set()) {
    const raw = track?.cues;
    if (!raw || !raw.length) return 0;
    let added = 0;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      const text = cleanSubtitleText(c.text);
      if (!text) continue;
      const start = Number(c.startTime || 0);
      const end = Math.max(start + 0.5, Number(c.endTime || start + 2.5));
      const key = `${start.toFixed(2)}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ id: list.length, start, end, text, translated: "" });
      added++;
    }
    if (added > 0) list.sort((a, b) => a.start - b.start);
    return added;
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
      return { meta: info, lang: pick.languageCode || "en", cues: out, gated: out.length === 0, textTrack: null };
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
    const deadline = Date.now() + 2200;
    while (Date.now() < deadline) {
      extractCuesFromTrack(track, list, seen);
      if (list.length > 0) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const lang = (track.language || "en").split("-")[0].toLowerCase() || "en";
    return { meta: info, lang, cues: list, seenKeys: seen, gated: list.length === 0, textTrack: track };
  }

  const LANG_NAMES = {
    vi: "Vietnamese", en: "English", ja: "Japanese", ko: "Korean", zh: "Chinese",
    es: "Spanish", pt: "Portuguese", fr: "French", de: "German", id: "Indonesian",
    th: "Thai", hi: "Hindi", ru: "Russian", ar: "Arabic", tr: "Turkish",
  };
  const NANO_ATTESTED_LANGS = new Set(["de", "en", "es", "fr", "ja"]);

  async function createEngine(srcLang, targetLang, info, tone, preferred, preferFast = false) {
    const sLang = (srcLang || "en").split("-")[0].toLowerCase();
    const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
    const tName = LANG_NAMES[tLang] || tLang;

    async function tryTranslator() {
      if (typeof self.Translator === "undefined") return null;
      try {
        const avail = await self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang });
        if (avail === "available" || avail === "downloadable" || avail === "downloading") {
          const translator = await self.Translator.create({ sourceLanguage: sLang, targetLanguage: tLang });
          return {
            name: "Translator",
            batchSize: 5,
            async translateBatch(batch) {
              const map = new Map();
              for (const c of batch) {
                try {
                  const res = await translator.translate(c.text);
                  map.set(c.id, String(res || "").trim());
                } catch { /* skip */ }
              }
              return map;
            },
            destroy() { try { translator.destroy?.(); } catch { /* ignore */ } },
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
          const styleRule = tone === "terms"
            ? "Keep technical, domain-specific, or well-known English terms intact when natural."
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
            async translateBatch(batch) {
              const prompt = batch.map((c) => `[${c.id}] ${c.text}`).join("\n");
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
      return {
        name: "Qwen Local",
        batchSize: 4,
        async translateBatch(batch, prevContext) {
          const res = await chrome.runtime.sendMessage({
            type: "BG_TRANSLATE_QWEN",
            payload: { batch, prevContext, sourceLang: sLang, targetLang: tLang, tone, meta: info },
          });
          if (!res?.ok || !Array.isArray(res.entries)) return new Map();
          return new Map(res.entries);
        },
        destroy() {},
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
        const rules = [
          "video::cue { color: transparent !important; background: transparent !important; text-shadow: none !important; }",
        ];
        for (const cfg of Object.values(SITE_ADAPTERS)) {
          if (cfg.hideNativeCss) rules.push(cfg.hideNativeCss);
        }
        hideStyle.textContent = rules.join("\n");
        document.head.appendChild(hideStyle);
      }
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
        .hud { position: absolute; top: 14px; right: 14px; pointer-events: auto; display: none; align-items: center; gap: 6px; padding: 4px 8px 4px 10px; border-radius: 8px; background: oklch(18% 0.011 42); border: 1px solid oklch(32% 0.012 44); color: oklch(96.5% 0.006 70); transition: opacity 150ms ease; }
        .hud.is-visible { display: flex; }
        .hud.is-idle { opacity: 0.16; }
        .hud:hover, .hud:focus-within { opacity: 1; }
        .hud-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: oklch(78% 0.01 62); white-space: nowrap; }
        .hud-dot { width: 7px; height: 7px; border-radius: 999px; background: oklch(74% 0.125 30); }
        .hud-btn { min-height: 30px; padding: 0 8px; border-radius: 6px; border: 1px solid oklch(32% 0.012 44); background: transparent; color: oklch(96.5% 0.006 70); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
        .hud-btn:hover { background: oklch(24% 0.012 42); }
        .hud-btn[aria-pressed="true"] { border-color: oklch(74% 0.125 30); color: oklch(91% 0.095 82); }
        .hud-close { border-color: transparent; color: oklch(78% 0.01 62); min-width: 28px; padding: 0; }
        .sub-overlay { position: absolute; left: 50%; bottom: 64px; transform: translateX(-50%); max-width: 84%; pointer-events: auto; text-align: center; cursor: grab; touch-action: none; display: none; }
        .sub-overlay.is-visible { display: block; }
        .sub-box { background: oklch(13% 0.009 42); border: 1px solid oklch(32% 0.012 44); border-radius: 8px; padding: 9px 15px 10px; }
        .sub-src { color: oklch(96.5% 0.006 70); font-size: var(--sub-src-size, 15px); font-weight: 400; line-height: 1.45; }
        .sub-src.is-hidden { display: none; }
        .sub-tr { margin-top: 3px; color: oklch(91% 0.095 82); font-size: var(--sub-tr-size, 18px); font-weight: 600; line-height: 1.5; padding-block: 0.06em; }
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
            <button class="prompt-dismiss" id="prompt-dismiss" type="button">Hide on site</button>
          </div>
        </div>
      </div>

      <div class="hud" id="hud" role="toolbar">
        <span class="hud-status"><span class="hud-dot"></span><span id="hud-engine">Loading…</span></span>
        <button class="hud-btn" id="hud-tone" type="button" aria-pressed="false">Natural</button>
        <button class="hud-btn" id="hud-display" type="button" aria-pressed="true">Bilingual</button>
        <button class="hud-btn" id="hud-save" type="button">Save</button>
        <button class="hud-btn hud-close" id="hud-close" type="button" aria-label="Close">✕</button>
      </div>

      <div class="sub-overlay" id="sub-overlay" title="Drag vertically to reposition">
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
      promptDismiss: shadow.getElementById("prompt-dismiss"),
      hud: shadow.getElementById("hud"),
      hudEngine: shadow.getElementById("hud-engine"),
      hudTone: shadow.getElementById("hud-tone"),
      hudDisplay: shadow.getElementById("hud-display"),
      hudSave: shadow.getElementById("hud-save"),
      hudClose: shadow.getElementById("hud-close"),
      subOverlay: shadow.getElementById("sub-overlay"),
      subSrc: shadow.getElementById("sub-src"),
      subTr: shadow.getElementById("sub-tr"),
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
    ui.promptDismiss.addEventListener("click", async (e) => {
      e.stopPropagation();
      promptOpen = false;
      settings.hiddenDomains = { ...(settings.hiddenDomains || {}), [hostName]: true };
      await chrome.storage.local.set({ hiddenDomains: settings.hiddenDomains });
      renderUiState();
    });
    ui.promptCta.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (ui.promptAuto.checked && hostName) {
        settings.autoDomains = { ...(settings.autoDomains || {}), [hostName]: true };
        await chrome.storage.local.set({ autoDomains: settings.autoDomains });
      }
      promptOpen = false;
      await startSubtitles();
    });

    ui.hudTone.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.tone = settings.tone === "natural" ? "terms" : "natural";
      await chrome.storage.local.set({ tone: settings.tone });
      await rebuildEngineAndRetranslate();
    });
    ui.hudDisplay.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.display = settings.display === "dual" ? "target" : "dual";
      await chrome.storage.local.set({ display: settings.display });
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
      await chrome.storage.local.set({ savedNotes: next });
      ui.hudSave.textContent = "Saved ✓";
      setTimeout(() => { if (ui.hudSave) ui.hudSave.textContent = "Save"; }, 1200);
    });
    ui.hudClose.addEventListener("click", (e) => {
      e.stopPropagation();
      stopSubtitles();
    });

    // Vertical drag for subtitle overlay
    let dragY = 0, startBottom = settings.overlayBottomPx || 64;
    ui.subOverlay.addEventListener("pointerdown", (e) => {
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
      chrome.storage.local.set({ overlayBottomPx: settings.overlayBottomPx }).catch(() => {});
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
    ui.hudTone.textContent = settings.tone === "terms" ? "Keep Terms" : "Natural";
    ui.hudTone.setAttribute("aria-pressed", String(settings.tone === "terms"));
    ui.hudDisplay.textContent = settings.display === "dual" ? "Bilingual" : "Target only";
    ui.hudDisplay.setAttribute("aria-pressed", String(settings.display === "dual"));

    const sizes = { sm: ["13px", "15.5px"], md: ["15px", "18px"], lg: ["17.5px", "21px"] }[settings.size] || ["15px", "18px"];
    ui.subOverlay.style.setProperty("--sub-src-size", sizes[0]);
    ui.subOverlay.style.setProperty("--sub-tr-size", sizes[1]);
    ui.subOverlay.style.bottom = `${settings.overlayBottomPx || 64}px`;
    ui.subSrc.classList.toggle("is-hidden", settings.display === "target");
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
    if (siteAdapter?.captionSelector) {
      const scope = siteKind === "youtube" ? player : document;
      const nodes = Array.from(scope.querySelectorAll(siteAdapter.captionSelector));
      if (nodes.length) return cleanSubtitleText(nodes.map((n) => n.textContent || "").join(" "));
    }
    return cleanSubtitleText(Array.from(player.querySelectorAll('[class*="caption"], [class*="subtitle"]')).filter((n) => n.children.length === 0).map((n) => n.textContent || "").join(" "));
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
          if (active) ui.subTr.textContent = tr;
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
      lastLiveText = text;
      ui.subOverlay.classList.add("is-visible");
      ui.subSrc.textContent = text;
      if (liveCache.has(text)) {
        ui.subTr.textContent = liveCache.get(text);
        return;
      }
      if (!ui.subTr.textContent) ui.subTr.textContent = "…";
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
    ui.subSrc.textContent = cur.text;
    ui.subTr.textContent = cur.translated || "…";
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
    active = true;
    promptOpen = false;
    stopLiveObserver();
    detachTrackListener();
    liveCache.clear();
    liveHistory.length = 0;
    lastLiveText = "";
    cues = [];
    cueSeenKeys = new Set();
    ensureHideNativeStyle(true);
    renderUiState();
    resetHudIdle();
    ui.hudEngine.textContent = "Fetching captions…";

    const data = siteKind === "youtube"
      ? await fetchYouTubeCaptions(getYouTubeVideoId())
      : await fetchHtml5Captions(video);
    if (!active) return;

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
      chrome.runtime.sendMessage({ type: "BG_STOP_WHISPER" }).catch(() => {});
    }
    stopLiveObserver();
    detachTrackListener();
    engine?.destroy();
    engine = null;
    ensureHideNativeStyle(false);
    if (ui.subOverlay) ui.subOverlay.classList.remove("is-visible");
    renderUiState();
  }

  async function handleWhisperTranscript(text) {
    if (!active || !whisperActive || !text) return;
    if (!engine) {
      const src = settings.sourceLang === "auto" ? "en" : settings.sourceLang;
      engine = await createEngine(src, settings.targetLang, meta, settings.tone, settings.preferredEngine);
    }
    ui.subOverlay.classList.add("is-visible");
    ui.subSrc.textContent = text;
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

  // Learning keyboard shortcuts while subtitles are active: [ prev cue, ] next cue, R repeat cue
  document.addEventListener("keydown", (e) => {
    if (!active || !video || !cues.length || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable) return;

    const t = video.currentTime;
    let idx = cues.findIndex((c) => t >= c.start && t <= c.end);
    if (idx === -1) idx = cues.findIndex((c) => c.start > t) - 1;

    if (e.key === "[") {
      const prev = cues[Math.max(0, idx - 1)];
      if (prev) { video.currentTime = Math.max(0, prev.start + 0.05); e.preventDefault(); }
    } else if (e.key === "]") {
      const next = cues[Math.min(cues.length - 1, idx + 1)];
      if (next) { video.currentTime = next.start + 0.05; e.preventDefault(); }
    } else if (e.key === "r" || e.key === "R") {
      const cur = cues[Math.max(0, idx)];
      if (cur) { video.currentTime = Math.max(0, cur.start + 0.05); e.preventDefault(); }
    }
  });

  function attachToVideo() {
    const nextVideo = findBestVideo();
    if (!nextVideo) return false;
    if (video === nextVideo && shadowHost?.isConnected) return true;
    if (video) {
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("seeked", onTimeUpdate);
    }
    video = nextVideo;
    player = findPlayerContainer(video);
    activeMediaKey = getMediaKey(video);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("seeked", onTimeUpdate);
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
    if (msg?.type === "SUB_SETTINGS_UPDATED" && msg.settings) {
      const prevLang = `${settings.sourceLang}|${settings.targetLang}|${settings.tone}|${settings.preferredEngine}`;
      settings = { ...settings, ...msg.settings };
      const nextLang = `${settings.sourceLang}|${settings.targetLang}|${settings.tone}|${settings.preferredEngine}`;
      renderUiState();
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
    if (attachToVideo() && settings.autoDomains?.[hostName]) {
      startSubtitles();
    }
  }).catch(() => {});
})();
