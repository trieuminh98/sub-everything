// Sub Everything — Popup Controller (4 Local Engines: Translator, Gemini Nano, Qwen WebGPU, Whisper)
const SUPPORTED_TARGETS = new Set([
  "vi", "en", "ja", "ko", "zh", "es", "pt", "fr", "de", "it", "nl", "pl", "uk", "sv", "id", "th", "hi", "ru", "ar", "tr",
]);
const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";
const CWS_REVIEW_URL = "https://chromewebstore.google.com/detail/sub-everything/kanofnleoggalgdpccajgmbjbljicmcn/reviews";
const FEEDBACK_PROMPT_MIN_USES = 5;

function buildFeedbackUrl(reason = "") {
  const version = chrome.runtime.getManifest?.().version || "1.0.2";
  const chromeMatch = navigator.userAgent.match(/Chrome\/([\d.]+)/);
  const chromeVer = chromeMatch ? chromeMatch[1] : "unknown";
  const engine = tabProbe.engineName || resolvedCommittedEngine();
  const debugInfo = `v${version} | Chrome ${chromeVer} | engine=${engine} | lang=${settings.sourceLang}->${settings.targetLang} | video=${tabProbe.hasVideo} | cc=${tabProbe.hasCC} | active=${tabProbe.active}`;
  const params = new URLSearchParams({ usp: "pp_url", "entry.311753473": debugInfo });
  if (domain) params.set("entry.252572354", domain);
  const autoReason = reason || (tabProbe.hasVideo && !tabProbe.hasCC ? "Subtitles didn't show on a website" : "");
  if (autoReason) params.set("entry.119033380", autoReason);
  return `${FEEDBACK_FORM_URL}?${params.toString()}`;
}

function msg(key, fallback) {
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
      const a = await self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang });
      translator = a === "available" || a === "downloadable" || a === "downloading";
    }
  } catch { /* ignore */ }
  try {
    if (typeof self.LanguageModel !== "undefined") {
      const a = await self.LanguageModel.availability({
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      });
      nano = a === "available" || a === "downloadable" || a === "downloading";
    }
  } catch { /* ignore */ }
  return { translator, nano, webgpu };
}

let activeTab = null;
let domain = "";
let tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "", disconnected: false };
let caps = { translator: true, nano: false, webgpu: false };
let offscreenStatus = { qwenReady: false, whisperReady: false, whisperCapturingTab: null };
let settings = {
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
  autoDomains: {},
  hiddenDomains: {},
  savedNotes: [],
  usageCount: 0,
  feedbackPromptDismissed: false,
};
let pendingEngine = null; // uncommitted dropdown selection (e.g. qwen before download)
let downloading = null; // null | "qwen" | "whisper"
let downloadPct = 0;

function resolvedCommittedEngine() {
  if (settings.preferredEngine === "qwen" && (offscreenStatus.qwenReady || settings.hymtDownloaded)) return "qwen";
  if (settings.preferredEngine === "nano" && caps.nano) return "nano";
  if (settings.preferredEngine === "translator") return "translator";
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
  btnUnhide.style.display = domain && settings.hiddenDomains?.[domain] ? "inline" : "none";
  document.getElementById("btn-pick-sub").style.display = tabProbe.hasVideo ? "inline" : "none";
  const showTranscriptExport = Boolean(tabProbe.active && tabProbe.hasCC);
  document.getElementById("btn-export-md").style.display = showTranscriptExport ? "inline" : "none";
  document.getElementById("btn-export-srt").style.display = showTranscriptExport ? "inline" : "none";

  const isWhisperDownloading = downloading === "whisper";

  if (tabProbe.disconnected) {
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
    toggleBtn.disabled = isWhisperDownloading;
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
    toggleBtn.disabled = false;
    toggleBtn.setAttribute("aria-pressed", String(tabProbe.active));
    toggleText.textContent = tabProbe.active ? msg("btnActive", "Subtitles active") : msg("btnEnable", "Enable subtitles");
    toggleKbd.textContent = "Alt+S";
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
    desc.textContent = `Download Hunyuan-MT 1.8B once (~1.1 GB) — dedicated local translation model. Video stays on ${activeName} until ready.`;
    actionBtn.textContent = downloading === "qwen" ? `Downloading Hunyuan-MT… ${downloadPct}%` : "Download Hunyuan-MT (~1.1 GB)";
    actionBtn.disabled = downloading === "qwen";
    cancelBtn.textContent = `Keep ${activeName}`;
    actions.style.display = "flex";
  } else if (shown === "qwen") {
    rec.textContent = `${msg("engineRunning", "Active:")} Hunyuan-MT 1.8B`;
    desc.textContent = "Dedicated 1.8B translation model cached offline in your browser.";
    actions.style.display = "none";
  } else if (shown === "nano") {
    rec.textContent = `${msg("engineRunning", "Active:")} Gemini Nano`;
    desc.textContent = "On-device context-aware translation with technical term preservation.";
    actions.style.display = "none";
  } else {
    rec.textContent = `${msg("engineRunning", "Active:")} Translator`;
    desc.textContent = "Instant local Google Translator built into Chrome (0 MB download).";
    actions.style.display = "none";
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
  const select = document.getElementById("engine-select");
  const showProgress = downloading === "qwen" || downloading === "whisper";
  if (progress) progress.classList.toggle("is-visible", showProgress);
  if (fill) fill.style.transform = `scaleX(${downloadPct / 100})`;
  if (select) select.disabled = Boolean(downloading);
  if (actionBtn && downloading === "qwen") {
    actionBtn.textContent = `Downloading Hunyuan-MT… ${downloadPct}%`;
    actionBtn.disabled = true;
  }
}

chrome.runtime.onMessage.addListener((m) => {
  if (m?.type === "AI_PROGRESS" && m.engine) {
    const wasDownloading = downloading;
    downloading = m.pct >= 100 ? null : m.engine;
    downloadPct = m.pct || 0;
    // Update progress bar directly without mutating <select>/<option> while open (prevents macOS native dropdown freeze)
    if (downloading && wasDownloading === downloading) {
      updateProgressUi();
    } else {
      render();
    }
  }
});

async function init() {
  applyI18n();
  const stored = await chrome.storage.local.get(Object.keys(settings));
  settings = { ...settings, ...stored };
  if (!settings.targetLang) settings.targetLang = defaultTargetLang();

  const [c, offSt, tabs] = await Promise.all([
    detectLocalCapabilities(settings.sourceLang, settings.targetLang),
    chrome.runtime.sendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);
  caps = c;
  if (offSt) offscreenStatus = offSt;
  activeTab = tabs?.[0] || null;
  domain = getDomain(activeTab?.url || "");

  if (activeTab?.id && activeTab?.url && /^https?:/i.test(activeTab.url)) {
    try {
      const res = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_PROBE" });
      if (res && typeof res === "object") tabProbe = { ...res, disconnected: false };
    } catch {
      tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "", disconnected: true };
    }
  }
  render();
}

document.getElementById("btn-toggle").addEventListener("click", async () => {
  if (!activeTab?.id) return;
  if (tabProbe.disconnected) {
    await chrome.tabs.reload(activeTab.id);
    window.close();
    return;
  }
  if (!tabProbe.hasVideo) return;

  // If no CC track & currently off -> start Whisper Local Audio capture (valid MV3 user gesture!)
  if (!tabProbe.hasCC && !tabProbe.active) {
    downloading = "whisper";
    downloadPct = 5;
    render();
    const res = await chrome.runtime.sendMessage({
      type: "BG_START_WHISPER",
      tabId: activeTab.id,
      sourceLang: settings.sourceLang,
    }).catch((e) => ({ ok: false, error: e?.message }));
    downloading = null;
    if (res?.ok) {
      settings.whisperDownloaded = true;
      offscreenStatus.whisperReady = true;
      tabProbe.active = true;
      tabProbe.whisperActive = true;
    }
    render();
    return;
  }

  try {
    const res = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_TOGGLE" });
    if (res && typeof res === "object") tabProbe = { ...tabProbe, ...res };
  } catch { /* ignore */ }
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

document.getElementById("engine-action").addEventListener("click", async () => {
  downloading = "qwen";
  downloadPct = 5;
  render();
  const res = await chrome.runtime.sendMessage({ type: "BG_LOAD_QWEN" }).catch((e) => ({ ok: false, error: e?.message }));
  downloading = null;
  if (res?.ok) {
    offscreenStatus.qwenReady = true;
    settings.hymtDownloaded = true;
    pendingEngine = null;
    await persistSettings({ preferredEngine: "qwen", hymtDownloaded: true });
  }
  render();
});

document.getElementById("engine-cancel").addEventListener("click", () => {
  pendingEngine = null;
  render();
});

document.getElementById("btn-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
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
  await navigator.clipboard.writeText(md);
  const btn = document.getElementById("btn-export");
  btn.textContent = "Copied ✓";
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
  const data = await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_GET_TRANSCRIPT" }).catch(() => null);
  const cues = Array.isArray(data?.cues) ? data.cues : [];
  if (!cues.length) return;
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
  await chrome.tabs.sendMessage(activeTab.id, { type: "SUB_START_PICKER" }).catch(() => {});
  window.close();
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
