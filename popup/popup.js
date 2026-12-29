// Sub Everything — Popup Controller (4 Local Engines: Translator, Gemini Nano, Qwen WebGPU, Whisper)
const SUPPORTED_TARGETS = new Set([
  "vi", "en", "ja", "ko", "zh", "es", "pt", "fr", "de", "it", "nl", "pl", "uk", "sv", "id", "th", "hi", "ru", "ar", "tr",
]);
const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";
const CWS_REVIEW_URL = "https://chromewebstore.google.com/detail/sub-everything/kanofnleoggalgdpccajgmbjbljicmcn/reviews";
const FEEDBACK_PROMPT_MIN_USES = 5;

function buildFeedbackUrl(reason = "", errDetail = "") {
  const version = chrome.runtime.getManifest?.().version || "1.1.0";
  const chromeMatch = navigator.userAgent.match(/Chrome\/([\d.]+)/);
  const chromeVer = chromeMatch ? chromeMatch[1] : "unknown";
  const engine = tabProbe.engineName || resolvedCommittedEngine();
  const capsStr = `tr:${caps.translator ? 1 : 0},nano:${caps.nano ? 1 : 0},gpu:${caps.webgpu ? 1 : 0}`;
  const errText = String(errDetail || aiError?.message || "").replace(/\s+/g, " ").trim().slice(0, 140);
  const debugInfo = `v${version} | Chrome ${chromeVer} | engine=${engine} | lang=${settings.sourceLang}->${settings.targetLang} | caps=${capsStr} | video=${tabProbe.hasVideo} | cc=${tabProbe.hasCC} | active=${tabProbe.active}${errText ? ` | err=${errText}` : ""}`;
  const params = new URLSearchParams({ usp: "pp_url", "entry.311753473": debugInfo });
  if (domain) params.set("entry.252572354", domain);
  const autoReason = reason || errText || (tabProbe.hasVideo && !tabProbe.hasCC ? "Subtitles didn't show on a website" : "");
  if (autoReason) params.set("entry.119033380", autoReason);
  return `${FEEDBACK_FORM_URL}?${params.toString()}`;
}

let uiMessages = null;

const SUPPORTED_UI_LOCALES = {
  en: "en",
  vi: "vi",
  ja: "ja",
  ko: "ko",
  zh: "zh_CN",
  zh_cn: "zh_CN",
  es: "es",
};

function resolveUiLang(stored) {
  const s = String(stored || "").trim().toLowerCase().replace("-", "_");
  if (SUPPORTED_UI_LOCALES[s]) return SUPPORTED_UI_LOCALES[s];
  const base = s.split("_")[0];
  if (SUPPORTED_UI_LOCALES[base]) return SUPPORTED_UI_LOCALES[base];
  const browser = (chrome.i18n?.getUILanguage?.() || navigator.language || "en").toLowerCase().replace("-", "_");
  return SUPPORTED_UI_LOCALES[browser] || SUPPORTED_UI_LOCALES[browser.split("_")[0]] || "en";
}

async function loadUiLocale(lang) {
  const target = resolveUiLang(lang);
  document.documentElement.lang = target.replace("_", "-");
  try {
    const url = chrome.runtime?.getURL
      ? chrome.runtime.getURL(`_locales/${target}/messages.json`)
      : `../_locales/${target}/messages.json`;
    const res = await fetch(url);
    if (res.ok) uiMessages = await res.json();
  } catch { /* fallback to chrome.i18n */ }
  applyI18n();
}

function msg(key, fallback) {
  const fromDict = uiMessages?.[key]?.message;
  if (fromDict) return fromDict;
  try { return chrome.i18n?.getMessage(key) || fallback; } catch { return fallback; }
}

function applyI18n() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const val = msg(el.dataset.i18n, "");
    if (val) el.textContent = val;
  });
}

function defaultTargetLang() {
  const ui = (chrome.i18n?.getUILanguage?.() || navigator.language || "en").split("-")[0].toLowerCase();
  return SUPPORTED_TARGETS.has(ui) ? ui : "en";
}

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function withTimeout(promise, ms, fallbackValue) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallbackValue), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function isRestrictedUrl(url) {
  if (!url) return true;
  if (!/^https?:/i.test(url)) return true;
  if (/^https?:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore)\b/i.test(url)) return true;
  if (/\.pdf(?:[?#]|$)/i.test(url)) return true;
  return false;
}

async function detectLocalCapabilities(sourceLang = "auto", targetLang = "en") {
  let translator = false;
  let nano = false;
  const webgpu = Boolean(navigator.gpu);
  const tLang = (targetLang || "en").split("-")[0].toLowerCase();
  const sLang = sourceLang && sourceLang !== "auto"
    ? sourceLang.split("-")[0].toLowerCase()
    : (tLang === "en" ? "es" : "en");
  try {
    if (typeof self.Translator !== "undefined" && sLang !== tLang) {
      const a = await withTimeout(self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang }), 5000, "unavailable");
      translator = a === "available" || a === "downloadable" || a === "downloading";
    }
  } catch { /* ignore */ }
  try {
    if (typeof self.LanguageModel !== "undefined") {
      const a = await withTimeout(self.LanguageModel.availability({
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      }), 5000, "unavailable");
      nano = a === "available" || a === "downloadable" || a === "downloading";
    }
  } catch { /* ignore */ }
  return { translator, nano, webgpu };
}

let activeTab = null;
let domain = "";
let tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "", disconnected: false, restricted: false };
let caps = { translator: true, nano: false, webgpu: false };
let offscreenStatus = { qwenReady: false, whisperReady: false, whisperCapturingTab: null };
let settings = {
  uiLang: "",
  sourceLang: "auto",
  targetLang: defaultTargetLang(),
  tone: "natural",
  display: "dual",
  size: "md",
  preferredEngine: "auto",
  hymtDownloaded: false,
  whisperDownloaded: false,
  studyMode: false,
  autoPause: false,
  autoStartAll: false,
  autoDomains: {},
  hiddenDomains: {},
  savedNotes: [],
  usageCount: 0,
  feedbackPromptDismissed: false,
};
let pendingEngine = null; // uncommitted dropdown selection (e.g. qwen before download)
let downloading = null; // null | "qwen" | "whisper"
let downloadPct = 0;
let downloadStatus = "";
let aiError = null; // null | { engine: string, message: string }
let toggling = false;
let liveEventReceived = false;
let downloadWatchdog = null;

function stopDownloadWatchdog() {
  if (downloadWatchdog) {
    clearInterval(downloadWatchdog);
    downloadWatchdog = null;
  }
}

function startDownloadWatchdog() {
  stopDownloadWatchdog();
  let whisperReadyGrace = 0;
  downloadWatchdog = setInterval(async () => {
    if (!downloading) {
      stopDownloadWatchdog();
      return;
    }
    const target = downloading;
    const st = await chrome.runtime.sendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null);
    if (!downloading || downloading !== target) return;
    if (!st) return;
    offscreenStatus = st;
    const eng = st[target];
    if (target === "qwen" && st.qwenReady) {
      downloading = null;
      stopDownloadWatchdog();
      settings.hymtDownloaded = true;
      if (pendingEngine === "qwen") {
        pendingEngine = null;
        persistSettings({ preferredEngine: "qwen", hymtDownloaded: true }).catch(() => {});
      }
      render();
      return;
    }
    if (target === "whisper" && st.whisperReady && st.whisperCapturingTab === activeTab?.id) {
      downloading = null;
      stopDownloadWatchdog();
      settings.whisperDownloaded = true;
      tabProbe.active = true;
      tabProbe.whisperActive = true;
      render();
      return;
    }
    // Allow 1 grace tick right after Whisper weights finish while tabCapture attaches
    if (target === "whisper" && st.whisperReady && !eng?.loading && !eng?.lastError && whisperReadyGrace < 1) {
      whisperReadyGrace += 1;
      return;
    }
    if (!eng?.loading) {
      downloading = null;
      downloadStatus = "";
      stopDownloadWatchdog();
      aiError = { engine: target, message: eng?.lastError || "Download interrupted — click Retry." };
      render();
    }
  }, 4000);
}

function resolvedCommittedEngine() {
  if (settings.preferredEngine === "qwen" && (offscreenStatus.qwenReady || settings.hymtDownloaded)) return "qwen";
  if (settings.preferredEngine === "nano" && caps.nano) return "nano";
  if (settings.preferredEngine === "translator") return "translator";
  if (!caps.nano && !caps.translator && (offscreenStatus.qwenReady || settings.hymtDownloaded)) return "qwen";
  return caps.nano ? "nano" : "translator";
}

function engineLabel(id) {
  return id === "nano" ? "Gemini Nano" : id === "qwen" ? "Hunyuan-MT 1.8B" : "Translator";
}

async function persistSettings(patch) {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set(patch);
  if (activeTab?.id) {
    chrome.tabs.sendMessage(activeTab.id, { type: "SUB_SETTINGS_UPDATED", settings }).catch(() => {});
  }
}

function render() {
  const brandSite = document.getElementById("brand-site");
  const statusEl = document.getElementById("popup-status");
  const toggleBtn = document.getElementById("btn-toggle");
  const toggleText = document.getElementById("btn-toggle-text");
  const toggleKbd = document.getElementById("btn-toggle-kbd");
  const domainName = document.getElementById("domain-name");
  const chkAuto = document.getElementById("chk-auto");
  const btnUnhide = document.getElementById("btn-unhide");

  domainName.textContent = domain || "this site";
  chkAuto.checked = Boolean(domain && settings.autoDomains?.[domain]);
  chkAuto.disabled = !domain;
  const autoAllBar = document.getElementById("auto-all-bar");
  if (autoAllBar) autoAllBar.style.display = settings.autoStartAll ? "flex" : "none";
  btnUnhide.style.display = domain && settings.hiddenDomains?.[domain] ? "inline" : "none";
  document.getElementById("btn-pick-sub").style.display = tabProbe.hasVideo ? "inline" : "none";
  const showTranscriptExport = Boolean(tabProbe.active && tabProbe.hasCC);
  document.getElementById("btn-export-md").style.display = showTranscriptExport ? "inline" : "none";
  document.getElementById("btn-export-srt").style.display = showTranscriptExport ? "inline" : "none";

  const isWhisperDownloading = downloading === "whisper";

  if (tabProbe.restricted) {
    brandSite.textContent = domain || "Restricted page";
    statusEl.textContent = "○ Blocked";
    statusEl.classList.add("is-off");
    toggleBtn.disabled = true;
    toggleBtn.setAttribute("aria-pressed", "false");
    toggleText.textContent = "Page doesn't allow extensions";
    toggleKbd.textContent = "";
  } else if (tabProbe.disconnected) {
    brandSite.textContent = domain || "this tab";
    statusEl.textContent = "○ Reload";
    statusEl.classList.add("is-off");
    toggleBtn.disabled = false;
    toggleBtn.setAttribute("aria-pressed", "false");
    toggleText.textContent = "Reload tab to connect";
    toggleKbd.textContent = "↻";
  } else if (!tabProbe.hasVideo) {
    brandSite.textContent = domain || msg("siteNoVideo", "No video on this tab");
    statusEl.textContent = `○ ${msg("statusNoVideo", "No video")}`;
    statusEl.classList.add("is-off");
    toggleBtn.disabled = true;
    toggleBtn.setAttribute("aria-pressed", "false");
    toggleText.textContent = msg("btnNoVideo", "Open a page with video");
    toggleKbd.textContent = "";
  } else if (!tabProbe.hasCC && !tabProbe.active) {
    brandSite.textContent = domain ? `${domain} · ${msg("siteNoCC", "No CC track")}` : msg("siteNoCC", "No CC track");
    statusEl.textContent = `○ ${msg("statusNoCC", "No CC")}`;
    statusEl.classList.add("is-off");
    toggleBtn.disabled = isWhisperDownloading || toggling;
    toggleBtn.setAttribute("aria-pressed", "false");
    toggleText.textContent = isWhisperDownloading
      ? `Loading Whisper… ${downloadPct}%`
      : settings.whisperDownloaded || offscreenStatus.whisperReady
        ? "Start Whisper AI"
        : "Download & Start Whisper (~70 MB)";
    toggleKbd.textContent = isWhisperDownloading ? "" : "Live";
  } else {
    const detail = tabProbe.whisperActive ? "Whisper AI listening" : msg("siteReady", "Video & captions detected");
    brandSite.textContent = domain ? `${domain} · ${detail}` : detail;
    toggleBtn.disabled = toggling;
    toggleBtn.setAttribute("aria-pressed", String(tabProbe.active));
    toggleText.textContent = toggling
      ? (tabProbe.active ? "Stopping…" : "Starting…")
      : (tabProbe.active ? msg("btnActive", "Subtitles active") : msg("btnEnable", "Enable subtitles"));
    toggleKbd.textContent = toggling ? "" : "Alt+S";
    statusEl.textContent = tabProbe.active
      ? `● ${msg("statusActive", "Translating")}`
      : `○ ${msg("statusOff", "Off")}`;
    statusEl.classList.toggle("is-off", !tabProbe.active);
  }

  document.getElementById("select-source").value = settings.sourceLang || "auto";
  document.getElementById("select-target").value = settings.targetLang || defaultTargetLang();

  document.querySelectorAll("[data-tone]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tone === settings.tone)));
  document.querySelectorAll("[data-display]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.display === settings.display)));
  document.querySelectorAll("[data-size]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.size === settings.size)));
  const chkStudy = document.getElementById("chk-study");
  if (chkStudy) chkStudy.checked = Boolean(settings.studyMode);

  const moreSummary = document.getElementById("more-summary-text");
  if (moreSummary) {
    const sizeLabel = { sm: "S", md: "M", lg: "L" }[settings.size] || "M";
    const parts = [
      settings.tone === "terms" ? msg("toneTerms", "Keep Terms") : msg("toneNatural", "Natural"),
      settings.display === "target" ? msg("displayTarget", "Target only") : msg("displayDual", "Bilingual"),
      sizeLabel,
    ];
    if (settings.studyMode) parts.push("Study");
    moreSummary.textContent = parts.join(", ");
  }

  // Engine selector (committed vs pending)
  const select = document.getElementById("engine-select");
  const rec = document.getElementById("engine-rec");
  const desc = document.getElementById("engine-desc");
  const actions = document.getElementById("engine-actions");
  const actionBtn = document.getElementById("engine-action");
  const cancelBtn = document.getElementById("engine-cancel");
  const progress = document.getElementById("engine-progress");
  const fill = document.getElementById("engine-progress-fill");

  const committed = resolvedCommittedEngine();
  const shown = pendingEngine || committed;
  const qwenReady = offscreenStatus.qwenReady || settings.hymtDownloaded;

  const optNano = select.querySelector('option[value="nano"]');
  const nextNanoText = caps.nano
    ? "Gemini Nano (Smart · Recommended)"
    : "Gemini Nano (Unavailable on this device)";
  if (optNano.disabled !== !caps.nano) optNano.disabled = !caps.nano;
  if (optNano.textContent !== nextNanoText) optNano.textContent = nextNanoText;

  const optQwen = select.querySelector('option[value="qwen"]');
  const nextQwenText = qwenReady
    ? "Hunyuan-MT 1.8B (Downloaded · Ready)"
    : caps.webgpu
      ? "Hunyuan-MT 1.8B WebGPU (Optional · ~1.1 GB)"
      : "Hunyuan-MT 1.8B WASM (Optional · ~1.1 GB)";
  if (optQwen.disabled) optQwen.disabled = false;
  if (optQwen.textContent !== nextQwenText) optQwen.textContent = nextQwenText;

  select.disabled = Boolean(downloading);
  if (select.value !== shown) select.value = shown;

  updateProgressUi();

  if (shown === "qwen" && !qwenReady) {
    const activeName = engineLabel(committed);
    rec.textContent = `${msg("engineTemp", "Using:")} ${activeName}`;
    desc.textContent = `Download Hunyuan-MT 1.8B once (~1.1 GB). Video stays on ${activeName} until ready.`;
    desc.style.display = "block";
    actionBtn.textContent = downloading === "qwen"
      ? `${downloadStatus || "Downloading Hunyuan-MT…"} ${downloadPct}%`
      : "Download Hunyuan-MT (~1.1 GB)";
    actionBtn.disabled = downloading === "qwen";
    cancelBtn.textContent = `Keep ${activeName}`;
    cancelBtn.disabled = downloading === "qwen";
    actions.style.display = "flex";
  } else if (shown === "qwen") {
    rec.textContent = downloading === "qwen"
      ? `${downloadStatus || "Loading…"} ${downloadPct}%`
      : `${msg("engineRunning", "Active:")} Hunyuan-MT 1.8B`;
    desc.style.display = "none";
    actions.style.display = "none";
  } else if (shown === "nano") {
    rec.textContent = `${msg("engineRunning", "Active:")} Gemini Nano`;
    desc.style.display = "none";
    actions.style.display = "none";
  } else if (!caps.translator) {
    rec.textContent = "Unavailable";
    desc.textContent = "Chrome AI unavailable here. Pick Hunyuan-MT 1.8B above or click ? for setup.";
    desc.style.display = "block";
    actions.style.display = "none";
  } else {
    rec.textContent = `${msg("engineRunning", "Active:")} Translator`;
    desc.style.display = "none";
    actions.style.display = "none";
  }

  const errBox = document.getElementById("engine-error");
  const errText = document.getElementById("engine-error-text");
  const retryBtn = document.getElementById("engine-retry");
  if (errBox && errText) {
    errBox.style.display = aiError ? "flex" : "none";
    if (aiError) {
      errText.textContent = aiError.message;
      if (retryBtn) {
        const canRetryWhisper = Boolean(tabProbe.hasVideo && !tabProbe.disconnected && !tabProbe.restricted && !tabProbe.hasCC);
        const hideRetry = aiError.engine === "transcript" || (aiError.engine === "whisper" && !canRetryWhisper);
        retryBtn.style.display = hideRetry ? "none" : "inline-flex";
      }
    }
  }

  // Hide saved-notes bar completely when 0 saved lines (keeps Popup compact, 0 dead buttons)
  const count = Array.isArray(settings.savedNotes) ? settings.savedNotes.length : 0;
  const notesRow = document.getElementById("notes-row");
  notesRow.style.display = count > 0 ? "flex" : "none";
  document.getElementById("saved-count").textContent = `${count} saved ${count === 1 ? "line" : "lines"}`;

  // Show lightweight 2-step feedback prompt only after user has real value (>= 5 sessions)
  const promptEl = document.getElementById("feedback-prompt");
  if (promptEl) {
    const showPrompt = Number(settings.usageCount || 0) >= FEEDBACK_PROMPT_MIN_USES && !settings.feedbackPromptDismissed;
    promptEl.style.display = showPrompt ? "flex" : "none";
  }
}

function updateProgressUi() {
  const progress = document.getElementById("engine-progress");
  const fill = document.getElementById("engine-progress-fill");
  const actionBtn = document.getElementById("engine-action");
  const toggleText = document.getElementById("btn-toggle-text");
  const select = document.getElementById("engine-select");
  const showProgress = downloading === "qwen" || downloading === "whisper";
  if (progress) progress.classList.toggle("is-visible", showProgress);
  if (fill) fill.style.transform = `scaleX(${downloadPct / 100})`;
  if (select) select.disabled = Boolean(downloading);
  if (actionBtn && downloading === "qwen") {
    actionBtn.textContent = `${downloadStatus || "Downloading Hunyuan-MT…"} ${downloadPct}%`;
    actionBtn.disabled = true;
  }
  if (toggleText && downloading === "whisper") {
    toggleText.textContent = `${downloadStatus || "Loading Whisper…"} ${downloadPct}%`;
  }
}

chrome.runtime.onMessage.addListener((m) => {
  if (m?.type === "AI_PROGRESS" && m.engine) {
    liveEventReceived = true;
    const wasDownloading = downloading;
    aiError = null;
    downloadPct = m.pct || 0;
    downloadStatus = m.status || "";
    if (m.pct >= 100) {
      if (downloading === m.engine) {
        downloading = null;
        stopDownloadWatchdog();
      }
      if (m.engine === "qwen") {
        offscreenStatus.qwenReady = true;
        settings.hymtDownloaded = true;
        if (pendingEngine === "qwen") {
          pendingEngine = null;
          persistSettings({ preferredEngine: "qwen", hymtDownloaded: true }).catch(() => {});
        }
      } else if (m.engine === "whisper") {
        offscreenStatus.whisperReady = true;
        settings.whisperDownloaded = true;
        if (activeTab?.id) {
          chrome.tabs.sendMessage(activeTab.id, { type: "SUB_PROBE" })
            .then((res) => { if (res && typeof res === "object") { tabProbe = { ...res, disconnected: false, restricted: false }; render(); } })
            .catch(() => {});
        }
      }
      render();
      return;
    }
    downloading = m.engine;
    startDownloadWatchdog();
    // Update progress bar directly without mutating <select>/<option> while open (prevents macOS native dropdown freeze)
    if (wasDownloading === downloading) {
      updateProgressUi();
    } else {
      render();
    }
    return;
  }
  if (m?.type === "AI_ERROR" && m.engine) {
    liveEventReceived = true;
    if (downloading === m.engine) {
      downloading = null;
      stopDownloadWatchdog();
    }
    downloadStatus = "";
    aiError = { engine: m.engine, message: m.error || `${m.engine} failed to load` };
    render();
  }
});

async function init() {
  applyI18n();
  const stored = await chrome.storage.local.get(Object.keys(settings));
  settings = { ...settings, ...stored };
  if (!settings.targetLang) settings.targetLang = defaultTargetLang();
  await loadUiLocale(resolveUiLang(settings.uiLang));

  const [c, offSt, tabs] = await Promise.all([
    detectLocalCapabilities(settings.sourceLang, settings.targetLang),
    chrome.runtime.sendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);
  caps = c;
  activeTab = tabs?.[0] || null;
  domain = getDomain(activeTab?.url || "");

  if (offSt && !liveEventReceived) {
    offscreenStatus = offSt;
    if (offSt.qwen?.loading) {
      downloading = "qwen";
      downloadPct = offSt.qwen.pct || 2;
      downloadStatus = offSt.qwen.status || "Downloading Hunyuan-MT…";
      if (!offSt.qwenReady && !settings.hymtDownloaded) pendingEngine = "qwen";
      startDownloadWatchdog();
    } else if (offSt.whisper?.loading) {
      downloading = "whisper";
      downloadPct = offSt.whisper.pct || 2;
      downloadStatus = offSt.whisper.status || "Loading Whisper…";
      startDownloadWatchdog();
    } else if (offSt.qwen?.lastError && !offSt.qwenReady && !settings.hymtDownloaded) {
      aiError = { engine: "qwen", message: offSt.qwen.lastError };
    } else if (offSt.whisper?.lastError && !offSt.whisperReady) {
      aiError = { engine: "whisper", message: offSt.whisper.lastError };
    }
  }

  if (activeTab?.id && activeTab?.url) {
    if (isRestrictedUrl(activeTab.url)) {
      tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "", disconnected: false, restricted: true };
    } else {
      try {
        const res = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_PROBE" });
        if (res && typeof res === "object") tabProbe = { ...res, disconnected: false, restricted: false };
      } catch {
        tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "", disconnected: true, restricted: false };
      }
    }
  }
  render();
}

document.getElementById("btn-toggle").addEventListener("click", async () => {
  if (!activeTab?.id || toggling || tabProbe.restricted) return;
  if (tabProbe.disconnected) {
    await chrome.tabs.reload(activeTab.id);
    window.close();
    return;
  }
  if (!tabProbe.hasVideo) return;

  // If no CC track & currently off -> start Whisper Local Audio capture (valid MV3 user gesture!)
  if (!tabProbe.hasCC && !tabProbe.active) {
    aiError = null;
    downloading = "whisper";
    downloadPct = 2;
    downloadStatus = "Loading Whisper…";
    startDownloadWatchdog();
    render();
    const res = await chrome.runtime.sendMessage({
      type: "BG_START_WHISPER",
      tabId: activeTab.id,
      sourceLang: settings.sourceLang,
    }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
    downloading = null;
    downloadStatus = "";
    stopDownloadWatchdog();
    if (res?.ok) {
      settings.whisperDownloaded = true;
      offscreenStatus.whisperReady = true;
      tabProbe.active = true;
      tabProbe.whisperActive = true;
    } else {
      aiError = { engine: "whisper", message: res?.error || "Failed to start Whisper audio AI" };
    }
    render();
    return;
  }

  toggling = true;
  render();
  try {
    const res = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_TOGGLE" });
    if (res && typeof res === "object") tabProbe = { ...tabProbe, ...res, disconnected: false };
  } catch {
    tabProbe = { ...tabProbe, disconnected: true };
  } finally {
    toggling = false;
  }
  render();
});

document.getElementById("chk-auto").addEventListener("change", async (e) => {
  if (!domain) return;
  const autoDomains = { ...(settings.autoDomains || {}), [domain]: e.target.checked };
  await persistSettings({ autoDomains });
});

document.getElementById("chk-study").addEventListener("change", async (e) => {
  await persistSettings({ studyMode: e.target.checked });
});

document.getElementById("select-source").addEventListener("change", async (e) => {
  await persistSettings({ sourceLang: e.target.value });
  caps = await detectLocalCapabilities(settings.sourceLang, settings.targetLang);
  render();
});

document.getElementById("select-target").addEventListener("change", async (e) => {
  await persistSettings({ targetLang: e.target.value });
  caps = await detectLocalCapabilities(settings.sourceLang, settings.targetLang);
  render();
});

document.querySelectorAll("[data-tone]").forEach((b) =>
  b.addEventListener("click", async () => {
    await persistSettings({ tone: b.dataset.tone });
    render();
  }),
);

document.querySelectorAll("[data-display]").forEach((b) =>
  b.addEventListener("click", async () => {
    await persistSettings({ display: b.dataset.display });
    render();
  }),
);

document.querySelectorAll("[data-size]").forEach((b) =>
  b.addEventListener("click", async () => {
    await persistSettings({ size: b.dataset.size });
    render();
  }),
);

document.getElementById("engine-select").addEventListener("change", async (e) => {
  const val = e.target.value;
  if (val === "qwen" && !(offscreenStatus.qwenReady || settings.hymtDownloaded)) {
    pendingEngine = "qwen"; // keep uncommitted until download finishes!
    render();
    return;
  }
  pendingEngine = null;
  await persistSettings({ preferredEngine: val });
  render();
});

async function startQwenDownload() {
  aiError = null;
  downloading = "qwen";
  downloadPct = 2;
  downloadStatus = "Loading Hunyuan-MT…";
  startDownloadWatchdog();
  render();
  const res = await chrome.runtime.sendMessage({ type: "BG_LOAD_QWEN", async: true })
    .catch((e) => ({ ok: false, error: e?.message || String(e) }));
  if (!res?.ok) {
    downloading = null;
    downloadStatus = "";
    stopDownloadWatchdog();
    aiError = { engine: "qwen", message: res?.error || "Failed to start Hunyuan-MT download" };
    render();
    return;
  }
  if (res.qwenReady) {
    downloading = null;
    downloadStatus = "";
    stopDownloadWatchdog();
    offscreenStatus.qwenReady = true;
    settings.hymtDownloaded = true;
    pendingEngine = null;
    await persistSettings({ preferredEngine: "qwen", hymtDownloaded: true });
    render();
  }
}

document.getElementById("engine-action").addEventListener("click", startQwenDownload);

document.getElementById("engine-retry").addEventListener("click", async () => {
  const target = aiError?.engine;
  if (target === "whisper") {
    if (!tabProbe.hasVideo || tabProbe.disconnected || tabProbe.restricted || tabProbe.hasCC) return;
    document.getElementById("btn-toggle").click();
  } else {
    await startQwenDownload();
  }
});

document.getElementById("engine-report")?.addEventListener("click", () => {
  const errMsg = aiError?.message || "Local AI error";
  chrome.tabs.create({ url: buildFeedbackUrl(errMsg, errMsg) });
});

document.getElementById("engine-error-dismiss").addEventListener("click", () => {
  aiError = null;
  render();
});

document.getElementById("engine-cancel").addEventListener("click", () => {
  if (downloading === "qwen") return;
  pendingEngine = null;
  render();
});

document.getElementById("btn-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById("btn-guide")?.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("options/options.html#welcome") });
});

document.getElementById("btn-auto-all-off")?.addEventListener("click", async () => {
  await persistSettings({ autoStartAll: false });
  render();
});

document.getElementById("btn-unhide").addEventListener("click", async () => {
  if (!domain) return;
  const hiddenDomains = { ...(settings.hiddenDomains || {}) };
  delete hiddenDomains[domain];
  await persistSettings({ hiddenDomains });
  render();
});

document.getElementById("btn-export").addEventListener("click", async () => {
  const notes = Array.isArray(settings.savedNotes) ? settings.savedNotes : [];
  if (!notes.length) return;
  const md = notes
    .map((n) => `- **[${n.time || "00:00"}]** ${n.src}\n  - ${n.translated} *(${n.title || n.domain || ""})*`)
    .join("\n");
  const btn = document.getElementById("btn-export");
  try {
    await navigator.clipboard.writeText(md);
    btn.textContent = "Copied ✓";
  } catch {
    btn.textContent = "Copy failed";
  }
  setTimeout(() => { btn.textContent = msg("notesExport", "Copy notes"); }, 1400);
});

function formatSrtTime(sec) {
  const msTotal = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function downloadFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportActiveTranscript(kind) {
  if (!activeTab?.id) return;
  let data = null;
  try {
    data = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_GET_TRANSCRIPT" });
  } catch {
    tabProbe = { ...tabProbe, disconnected: true };
    render();
    return;
  }
  const cues = Array.isArray(data?.cues) ? data.cues : [];
  if (!cues.length) {
    aiError = { engine: "transcript", message: "No downloadable CC transcript on this video yet." };
    render();
    return;
  }
  const slug = String(data.title || domain || "transcript").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "transcript";
  if (kind === "srt") {
    const srt = cues
      .map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}${c.translated ? `\n${c.translated}` : ""}`)
      .join("\n\n");
    downloadFile(`${slug}.srt`, `${srt}\n`);
  } else {
    const header = `# ${data.title || domain || "Transcript"}\n\n`;
    const body = cues
      .map((c) => {
        const mm = String(Math.floor(c.start / 60)).padStart(2, "0");
        const ss = String(Math.floor(c.start % 60)).padStart(2, "0");
        return `- **[${mm}:${ss}]** ${c.text}${c.translated ? `\n  - ${c.translated}` : ""}`;
      })
      .join("\n");
    downloadFile(`${slug}.md`, `${header}${body}\n`, "text/markdown;charset=utf-8");
  }
}

document.getElementById("btn-pick-sub").addEventListener("click", async () => {
  if (!activeTab?.id) return;
  try {
    await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_START_PICKER" });
    window.close();
  } catch {
    tabProbe = { ...tabProbe, disconnected: true };
    render();
  }
});
document.getElementById("btn-export-md").addEventListener("click", () => exportActiveTranscript("md"));
document.getElementById("btn-export-srt").addEventListener("click", () => exportActiveTranscript("srt"));

document.getElementById("btn-feedback").addEventListener("click", () => {
  chrome.tabs.create({ url: buildFeedbackUrl() });
});

async function dismissFeedbackPrompt() {
  settings.feedbackPromptDismissed = true;
  await chrome.storage.local.set({ feedbackPromptDismissed: true });
  render();
}

document.getElementById("btn-prompt-yes").addEventListener("click", async () => {
  await dismissFeedbackPrompt();
  chrome.tabs.create({ url: CWS_REVIEW_URL });
});

document.getElementById("btn-prompt-no").addEventListener("click", async () => {
  await dismissFeedbackPrompt();
  chrome.tabs.create({ url: buildFeedbackUrl() });
});

document.getElementById("btn-prompt-dismiss").addEventListener("click", dismissFeedbackPrompt);

init();
