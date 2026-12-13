// Sub Everything — Popup Controller (4 Local Engines: Translator, Gemini Nano, Qwen WebGPU, Whisper)
const SUPPORTED_TARGETS = new Set([
  "vi", "en", "ja", "ko", "zh", "es", "pt", "fr", "de", "id", "th", "hi", "ru", "ar", "tr",
]);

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
  if (ui !== "en" && SUPPORTED_TARGETS.has(ui)) return ui;
  return "vi";
}

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

async function detectLocalCapabilities() {
  let translator = false;
  let nano = false;
  const webgpu = Boolean(navigator.gpu);
  try {
    if (typeof self.Translator !== "undefined") {
      const a = await self.Translator.availability({ sourceLanguage: "en", targetLanguage: "vi" });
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
let tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "" };
let caps = { translator: true, nano: false, webgpu: false };
let offscreenStatus = { qwenReady: false, whisperReady: false, whisperCapturingTab: null };
let settings = {
  sourceLang: "auto",
  targetLang: defaultTargetLang(),
  tone: "natural",
  display: "dual",
  size: "md",
  preferredEngine: "auto",
  qwenDownloaded: false,
  whisperDownloaded: false,
  autoDomains: {},
  hiddenDomains: {},
  savedNotes: [],
};
let pendingEngine = null; // uncommitted dropdown selection (e.g. qwen before download)
let downloading = null; // null | "qwen" | "whisper"
let downloadPct = 0;

function resolvedCommittedEngine() {
  if (settings.preferredEngine === "qwen" && (offscreenStatus.qwenReady || settings.qwenDownloaded)) return "qwen";
  if (settings.preferredEngine === "nano" && caps.nano) return "nano";
  if (settings.preferredEngine === "translator") return "translator";
  return caps.nano ? "nano" : "translator";
}

function engineLabel(id) {
  return id === "nano" ? "Gemini Nano" : id === "qwen" ? "Qwen WebGPU" : "Translator";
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

  const isWhisperDownloading = downloading === "whisper";

  if (!tabProbe.hasVideo) {
    brandSite.textContent = domain ? `${domain} · ${msg("siteNoVideo", "No video on this tab")}` : msg("siteNoVideo", "No video on this tab");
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
  const qwenReady = offscreenStatus.qwenReady || settings.qwenDownloaded;

  const optNano = select.querySelector('option[value="nano"]');
  optNano.disabled = !caps.nano;
  optNano.textContent = caps.nano
    ? "Gemini Nano (Smart · Recommended)"
    : "Gemini Nano (Unavailable on this device)";

  const optQwen = select.querySelector('option[value="qwen"]');
  optQwen.disabled = false;
  optQwen.textContent = qwenReady
    ? "Qwen Local (Downloaded · Ready)"
    : caps.webgpu
      ? "Qwen WebGPU (Optional · ~520 MB)"
      : "Qwen Local WASM (Optional · ~520 MB)";

  select.value = shown;

  const showProgress = downloading === "qwen" || downloading === "whisper";
  progress.classList.toggle("is-visible", showProgress);
  fill.style.transform = `scaleX(${downloadPct / 100})`;

  if (shown === "qwen" && !qwenReady) {
    const activeName = engineLabel(committed);
    rec.textContent = `${msg("engineTemp", "Using:")} ${activeName}`;
    desc.textContent = `Download Qwen once (~520 MB) to run offline in-browser without the 22 GB Chrome disk rule. Video stays on ${activeName} until ready.`;
    actionBtn.textContent = downloading === "qwen" ? `Downloading Qwen… ${downloadPct}%` : "Download Qwen (~520 MB)";
    actionBtn.disabled = downloading === "qwen";
    cancelBtn.textContent = `Keep ${activeName}`;
    actions.style.display = "flex";
  } else if (shown === "qwen") {
    rec.textContent = `${msg("engineRunning", "Active:")} Qwen Local`;
    desc.textContent = "Cached offline in your browser. Runs locally with zero API keys.";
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
}

chrome.runtime.onMessage.addListener((m) => {
  if (m?.type === "AI_PROGRESS" && m.engine) {
    downloading = m.pct >= 100 ? null : m.engine;
    downloadPct = m.pct || 0;
    render();
  }
});

async function init() {
  applyI18n();
  const stored = await chrome.storage.local.get(Object.keys(settings));
  settings = { ...settings, ...stored };
  if (!settings.targetLang) settings.targetLang = defaultTargetLang();

  const [c, offSt, tabs] = await Promise.all([
    detectLocalCapabilities(),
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
      if (res && typeof res === "object") tabProbe = res;
    } catch {
      tabProbe = { hasVideo: false, hasCC: false, active: false, whisperActive: false, engineName: "" };
    }
  }
  render();
}

document.getElementById("btn-toggle").addEventListener("click", async () => {
  if (!activeTab?.id || !tabProbe.hasVideo) return;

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

document.getElementById("select-source").addEventListener("change", async (e) => {
  await persistSettings({ sourceLang: e.target.value });
});

document.getElementById("select-target").addEventListener("change", async (e) => {
  await persistSettings({ targetLang: e.target.value });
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
  if (val === "qwen" && !(offscreenStatus.qwenReady || settings.qwenDownloaded)) {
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
    settings.qwenDownloaded = true;
    pendingEngine = null;
    await persistSettings({ preferredEngine: "qwen", qwenDownloaded: true });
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

init();
