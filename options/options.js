// Sub Everything — Quick-Start Guide, Local AI Diagnostics & Settings Page

let activeUiLang = "en";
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

function t(key, fallback = "") {
  const fromDict = uiMessages?.[key]?.message;
  if (fromDict) return fromDict;
  try {
    return chrome.i18n?.getMessage?.(key) || fallback;
  } catch {
    return fallback;
  }
}

async function loadUiLocale(lang) {
  activeUiLang = resolveUiLang(lang);
  document.documentElement.lang = activeUiLang.replace("_", "-");
  const uiSelect = document.getElementById("ui-lang-select");
  if (uiSelect) uiSelect.value = activeUiLang;
  try {
    const url = chrome.runtime?.getURL
      ? chrome.runtime.getURL(`_locales/${activeUiLang}/messages.json`)
      : `../_locales/${activeUiLang}/messages.json`;
    const res = await fetch(url);
    if (res.ok) uiMessages = await res.json();
  } catch { /* fallback to inline text / chrome.i18n */ }
  applyUiI18n();
}

let qsDynamicStatus = false;

function withTimeout(promise, ms, label = "Operation") {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out (${Math.round(ms / 1000)}s)`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function createTranslatorWithStallTimeout(opts, { timeoutMs = 20000, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Chrome Translator timed out (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);
    };
    arm();
    Promise.resolve()
      .then(() => self.Translator.create({
        ...opts,
        monitor(m) {
          m?.addEventListener?.("downloadprogress", (e) => {
            if (settled) return;
            arm();
            const ratio = typeof e?.loaded === "number" ? (e.total ? e.loaded / e.total : e.loaded) : 0;
            if (ratio <= 0 || ratio >= 1) return;
            onProgress?.(Math.max(1, Math.min(99, Math.round(ratio * 100))));
          });
        },
      }))
      .then((res) => {
        if (settled) {
          res?.destroy?.();
          return;
        }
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

function applyUiI18n() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    if (el.id === "qs-status" && qsDynamicStatus) return;
    const val = t(el.dataset.i18n, "");
    if (val) el.textContent = val;
  });
}

function setBadge(id, text, state) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = `diag-badge${state ? ` is-${state}` : ""}`;
}

async function runDiagnostics() {
  const data = await chrome.storage.local.get({ hymtDownloaded: false, targetLang: "vi" });
  const tLang = (data.targetLang || "vi").split("-")[0].toLowerCase();
  const sLang = tLang === "en" ? "es" : "en";

  let translatorReady = false;
  let nanoReady = false;

  // 1. Chrome Translator
  try {
    if (typeof self.Translator === "undefined") {
      setBadge("diag-translator", "Not enabled", "err");
    } else {
      const a = await withTimeout(self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang }), 5000, "Translator check");
      if (a === "available") {
        translatorReady = true;
        setBadge("diag-translator", "Ready", "ok");
      } else if (a === "downloadable" || a === "downloading") {
        translatorReady = true;
        setBadge("diag-translator", "Downloadable", "warn");
      } else {
        setBadge("diag-translator", "Unavailable", "err");
      }
    }
  } catch {
    setBadge("diag-translator", "Unavailable", "err");
  }

  // 2. Gemini Nano
  try {
    if (typeof self.LanguageModel === "undefined") {
      setBadge("diag-nano", "Not enabled", "err");
    } else {
      const a = await withTimeout(self.LanguageModel.availability({
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      }), 5000, "Gemini Nano check");
      if (a === "available") {
        nanoReady = true;
        setBadge("diag-nano", "Ready", "ok");
      } else if (a === "downloadable" || a === "downloading") {
        nanoReady = true;
        setBadge("diag-nano", "Downloadable", "warn");
      } else {
        setBadge("diag-nano", "Unavailable", "err");
      }
    }
  } catch {
    setBadge("diag-nano", "Unavailable", "err");
  }

  // 3. WebGPU
  try {
    const adapter = navigator.gpu ? await withTimeout(navigator.gpu.requestAdapter(), 5000, "WebGPU check") : null;
    if (adapter) setBadge("diag-webgpu", "Ready", "ok");
    else setBadge("diag-webgpu", "WASM fallback", "warn");
  } catch {
    setBadge("diag-webgpu", "WASM fallback", "warn");
  }

  // 4. Hunyuan-MT 1.8B
  setBadge("diag-hymt", data.hymtDownloaded ? "Cached" : "Optional", data.hymtDownloaded ? "ok" : "");

  const flagsBox = document.getElementById("flags-box");
  if (flagsBox) {
    flagsBox.style.display = translatorReady && nanoReady ? "none" : "flex";
  }
}

function wireInteractiveDemo() {
  const demoSub = document.getElementById("demo-sub");
  const demoTr = document.getElementById("demo-tr");
  const btnNat = document.getElementById("demo-tone-natural");
  const btnTerms = document.getElementById("demo-tone-terms");
  const btnStudy = document.getElementById("demo-study");
  if (!demoSub || !demoTr || !btnNat || !btnTerms || !btnStudy) return;

  btnNat.addEventListener("click", () => {
    btnNat.setAttribute("aria-pressed", "true");
    btnTerms.setAttribute("aria-pressed", "false");
    demoTr.textContent = "Hãy đưa thành phần máy chủ lên chạy mà không làm chậm thêm.";
  });

  btnTerms.addEventListener("click", () => {
    btnTerms.setAttribute("aria-pressed", "true");
    btnNat.setAttribute("aria-pressed", "false");
    demoTr.innerHTML = "Hãy triển khai <mark>Server Components</mark> mà không làm tăng độ trễ.";
  });

  btnStudy.addEventListener("click", () => {
    const next = btnStudy.getAttribute("aria-pressed") !== "true";
    btnStudy.setAttribute("aria-pressed", String(next));
    demoSub.classList.toggle("is-study", next);
  });
}

const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";
let lastDiagError = "";

function buildDiagReportUrl(errMsg = "") {
  const version = chrome.runtime.getManifest?.().version || "1.1.0";
  const chromeMatch = navigator.userAgent.match(/Chrome\/([\d.]+)/);
  const chromeVer = chromeMatch ? chromeMatch[1] : "unknown";
  const tr = document.getElementById("diag-translator")?.textContent || "?";
  const nano = document.getElementById("diag-nano")?.textContent || "?";
  const gpu = document.getElementById("diag-webgpu")?.textContent || "?";
  const hymt = document.getElementById("diag-hymt")?.textContent || "?";
  const shortErr = String(errMsg || lastDiagError || "").replace(/\s+/g, " ").trim().slice(0, 140);
  const debugInfo = `v${version} | Chrome ${chromeVer} | diag(tr=${tr},nano=${nano},gpu=${gpu},hymt=${hymt})${shortErr ? ` | err=${shortErr}` : ""}`;
  const params = new URLSearchParams({
    usp: "pp_url",
    "entry.311753473": debugInfo,
    "entry.119033380": shortErr || "Local AI diagnostics failure",
  });
  return `${FEEDBACK_FORM_URL}?${params.toString()}`;
}

function wireDiagnosticsActions() {
  document.querySelectorAll("[data-copy-flag]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const flag = btn.getAttribute("data-copy-flag");
      if (!flag) return;
      try {
        await navigator.clipboard.writeText(flag);
        const orig = btn.textContent;
        btn.textContent = "Copied ✓";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch { /* ignore */ }
    });
  });

  const testBtn = document.getElementById("btn-test-ai");
  const resultEl = document.getElementById("diag-test-result");
  const reportBtn = document.getElementById("diag-report");
  if (!testBtn || !resultEl) return;

  reportBtn?.addEventListener("click", () => {
    chrome.tabs.create({ url: buildDiagReportUrl(lastDiagError) });
  });

  testBtn.addEventListener("click", async () => {
    testBtn.disabled = true;
    lastDiagError = "";
    if (reportBtn) reportBtn.style.display = "none";
    resultEl.className = "diag-result";
    resultEl.textContent = "Running local test…";
    try {
      const { targetLang = "vi" } = await chrome.storage.local.get({ targetLang: "vi" });
      const tLang = (targetLang || "vi").split("-")[0].toLowerCase();
      const sLang = tLang === "en" ? "es" : "en";
      const sample = sLang === "es"
        ? "Los subtítulos funcionan localmente en tu navegador."
        : "Subtitles run 100% locally on your device.";

      if (typeof self.Translator === "undefined") {
        throw new Error("Chrome Translator API not enabled. Copy the flag above or switch to Hunyuan-MT in the popup.");
      }
      const t0 = performance.now();
      const translator = await createTranslatorWithStallTimeout({ sourceLanguage: sLang, targetLanguage: tLang }, { timeoutMs: 20000 });
      try {
        const out = await withTimeout(translator.translate(sample), 10000, "Translation test");
        const ms = Math.max(1, Math.round(performance.now() - t0));
        resultEl.className = "diag-result is-ok";
        resultEl.textContent = `✓ (${ms}ms) ${out}`;
        runDiagnostics();
      } finally {
        translator.destroy?.();
      }
    } catch (err) {
      lastDiagError = err?.message || String(err);
      resultEl.className = "diag-result is-err";
      resultEl.textContent = `✕ ${lastDiagError}`;
      if (reportBtn) reportBtn.style.display = "inline";
    } finally {
      testBtn.disabled = false;
    }
  });
}

async function render() {
  const data = await chrome.storage.local.get(["autoStartAll", "skipLanguages", "autoDomains", "hiddenDomains", "savedNotes", "customGlossary", "customSelectors"]);
  const autoStartAll = Boolean(data.autoStartAll);
  const skipLangs = new Set(Array.isArray(data.skipLanguages) ? data.skipLanguages : []);
  const autoDomains = data.autoDomains || {};
  const hiddenDomains = data.hiddenDomains || {};
  const customSelectors = data.customSelectors || {};
  const notes = Array.isArray(data.savedNotes) ? data.savedNotes : [];
  const glossary = Array.isArray(data.customGlossary) ? data.customGlossary : [];

  const autoAllToggle = document.getElementById("toggle-auto-all");
  if (autoAllToggle) autoAllToggle.checked = autoStartAll;
  document.querySelectorAll("[data-skip-lang]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(skipLangs.has(btn.dataset.skipLang)));
  });

  const autoKeys = Object.keys(autoDomains).filter((k) => autoDomains[k]).sort();
  const autoList = document.getElementById("auto-list");
  autoList.innerHTML = "";
  document.getElementById("auto-empty").style.display = autoKeys.length ? "none" : "block";
  for (const domain of autoKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const span = document.createElement("span");
    span.textContent = domain;
    li.appendChild(span);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      const fresh = await chrome.storage.local.get({ autoDomains: {} });
      const next = { ...(fresh.autoDomains || {}) };
      delete next[domain];
      await chrome.storage.local.set({ autoDomains: next });
      render();
    });
    li.appendChild(btn);
    autoList.appendChild(li);
  }

  const hiddenKeys = Object.keys(hiddenDomains).filter((k) => hiddenDomains[k]).sort();
  const hiddenList = document.getElementById("hidden-list");
  hiddenList.innerHTML = "";
  document.getElementById("hidden-empty").style.display = hiddenKeys.length ? "none" : "block";
  for (const domain of hiddenKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const span = document.createElement("span");
    span.textContent = domain;
    li.appendChild(span);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Show icon again";
    btn.addEventListener("click", async () => {
      const fresh = await chrome.storage.local.get({ hiddenDomains: {} });
      const next = { ...(fresh.hiddenDomains || {}) };
      delete next[domain];
      await chrome.storage.local.set({ hiddenDomains: next });
      render();
    });
    li.appendChild(btn);
    hiddenList.appendChild(li);
  }

  const selKeys = Object.keys(customSelectors).filter((k) => customSelectors[k]).sort();
  const selList = document.getElementById("selector-list");
  selList.innerHTML = "";
  document.getElementById("selector-empty").style.display = selKeys.length ? "none" : "block";
  for (const domain of selKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const info = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = domain;
    const code = document.createElement("code");
    code.className = "opt-kbd";
    code.textContent = customSelectors[domain];
    info.append(strong, document.createTextNode(" "), code);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      const fresh = await chrome.storage.local.get({ customSelectors: {} });
      const next = { ...(fresh.customSelectors || {}) };
      delete next[domain];
      await chrome.storage.local.set({ customSelectors: next });
      render();
    });
    li.appendChild(info);
    li.appendChild(btn);
    selList.appendChild(li);
  }

  document.getElementById("glossary-input").value = glossary.join(", ");
  document.getElementById("glossary-status").textContent = `${glossary.length} custom ${glossary.length === 1 ? "term" : "terms"}`;
  document.getElementById("notes-summary").textContent = `${notes.length} saved ${notes.length === 1 ? "line" : "lines"}`;
  document.getElementById("btn-export-anki").disabled = notes.length === 0;
  document.getElementById("btn-copy-notes").disabled = notes.length === 0;
  document.getElementById("btn-clear-notes").disabled = notes.length === 0;
}

function csvCell(val) {
  const s = String(val || "").replace(/"/g, '""');
  return `"${s}"`;
}

function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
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

document.getElementById("btn-save-glossary").addEventListener("click", async () => {
  const raw = document.getElementById("glossary-input").value || "";
  const terms = Array.from(
    new Set(raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)),
  ).slice(0, 200);
  await chrome.storage.local.set({ customGlossary: terms });
  const btn = document.getElementById("btn-save-glossary");
  btn.textContent = "Saved ✓";
  document.getElementById("glossary-status").textContent = `${terms.length} custom ${terms.length === 1 ? "term" : "terms"}`;
  setTimeout(() => { btn.textContent = "Save glossary"; }, 1200);
});

document.getElementById("btn-export-anki").addEventListener("click", async () => {
  const { savedNotes = [] } = await chrome.storage.local.get(["savedNotes"]);
  if (!savedNotes.length) return;
  const rows = savedNotes.map((n) => {
    const front = n.src || "";
    const backParts = [n.translated || ""];
    if (n.context) backParts.push(`Context: ${n.context}`);
    if (n.title || n.domain) backParts.push(`[${n.time || "00:00"}] ${n.title || n.domain}`);
    return `${csvCell(front)},${csvCell(backParts.filter(Boolean).join(" — "))}`;
  });
  downloadTextFile("sub-everything-anki.csv", `\uFEFF${rows.join("\n")}\n`, "text/csv;charset=utf-8");
});

document.getElementById("btn-copy-notes").addEventListener("click", async () => {
  const { savedNotes = [] } = await chrome.storage.local.get(["savedNotes"]);
  if (!savedNotes.length) return;
  const md = savedNotes
    .map((n) => `- **[${n.time || "00:00"}]** ${n.src}\n  - ${n.translated} *(${n.title || n.domain || ""})*`)
    .join("\n");
  const btn = document.getElementById("btn-copy-notes");
  try {
    await navigator.clipboard.writeText(md);
    btn.textContent = "Copied ✓";
  } catch {
    btn.textContent = "Copy failed";
  }
  setTimeout(() => { btn.textContent = "Copy Markdown"; }, 1400);
});

document.getElementById("btn-clear-notes").addEventListener("click", async () => {
  await chrome.storage.local.set({ savedNotes: [] });
  render();
});

const VALID_PAGES = new Set(["welcome", "features", "diagnostics", "settings"]);

function resolvePageFromHash() {
  const hash = (window.location.hash || "").replace(/^#/, "").toLowerCase();
  return VALID_PAGES.has(hash) ? hash : "settings";
}

function setActivePage(page, { updateHash = true } = {}) {
  const target = VALID_PAGES.has(page) ? page : "settings";
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.setAttribute("aria-selected", String(btn.dataset.tab === target));
  });
  document.querySelectorAll("[data-page]").forEach((panel) => {
    panel.hidden = panel.dataset.page !== target;
  });
  if (updateHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

function wirePageTabs() {
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setActivePage(btn.dataset.tab));
  });
  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => setActivePage(btn.dataset.goto));
  });
  window.addEventListener("hashchange", () => {
    setActivePage(resolvePageFromHash(), { updateHash: false });
  });
  setActivePage(resolvePageFromHash(), { updateHash: false });
}

const SUPPORTED_QS_TARGETS = new Set([
  "vi", "en", "ja", "ko", "zh", "es", "pt", "fr", "de", "it", "nl", "pl", "uk", "sv", "id", "th", "hi", "ru", "ar", "tr",
]);

function resolveDefaultTargetLang(stored) {
  if (stored && SUPPORTED_QS_TARGETS.has(stored)) return stored;
  const ui = (chrome.i18n?.getUILanguage?.() || navigator.language || "en").split("-")[0].toLowerCase();
  return SUPPORTED_QS_TARGETS.has(ui) ? ui : "en";
}

function setQsProgress(visible, pct = 0, text = "") {
  const wrap = document.getElementById("qs-progress");
  const fill = document.getElementById("qs-progress-fill");
  const label = document.getElementById("qs-progress-text");
  if (!wrap || !fill || !label) return;
  wrap.classList.toggle("is-visible", visible);
  fill.style.transform = `scaleX(${Math.max(0, Math.min(100, Math.round(pct))) / 100})`;
  if (text) label.textContent = text;
}

function setQsState({ statusText, statusKind = "", showTry = false, showDisable = false, showFallback = false, ctaLabel = "" }) {
  const statusEl = document.getElementById("qs-status");
  const tryEl = document.getElementById("qs-try-youtube");
  const disableEl = document.getElementById("btn-qs-disable");
  const fallbackEl = document.getElementById("qs-fallback");
  const ctaBtn = document.getElementById("btn-quickstart-enable");
  if (statusEl && statusText !== undefined) {
    qsDynamicStatus = Boolean(statusKind);
    statusEl.textContent = statusText;
    statusEl.className = `qs-status${statusKind ? ` is-${statusKind}` : ""}`;
  }
  if (tryEl) tryEl.classList.toggle("is-visible", showTry);
  if (disableEl) disableEl.style.display = showDisable ? "inline" : "none";
  if (fallbackEl) fallbackEl.classList.toggle("is-visible", showFallback);
  if (ctaBtn && ctaLabel) ctaBtn.textContent = ctaLabel;
}

async function wireQuickStartSetup() {
  const langSelect = document.getElementById("qs-target-lang");
  const ctaBtn = document.getElementById("btn-quickstart-enable");
  const disableBtn = document.getElementById("btn-qs-disable");
  const dlBtn = document.getElementById("btn-qs-download-hymt");
  const autoAllToggle = document.getElementById("toggle-auto-all");
  let qsDownloadWatchdog = null;

  const stopQsWatchdog = () => {
    if (qsDownloadWatchdog) {
      clearInterval(qsDownloadWatchdog);
      qsDownloadWatchdog = null;
    }
  };

  const completeOfflineAiReady = async () => {
    stopQsWatchdog();
    await chrome.storage.local.set({ preferredEngine: "qwen", hymtDownloaded: true, autoStartAll: true });
    setQsProgress(false);
    setQsState({
      statusText: t("qsStatusOfflineReady", "✓ Offline AI ready! Subtitles will start automatically on any video with captions."),
      statusKind: "ok",
      showTry: true,
      showDisable: true,
      showFallback: false,
      ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
    });
    if (dlBtn) dlBtn.disabled = false;
    runDiagnostics();
  };

  const startQsWatchdog = () => {
    stopQsWatchdog();
    qsDownloadWatchdog = setInterval(async () => {
      const st = await chrome.runtime.sendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null);
      if (!st) return;
      if (st.qwenReady) {
        await completeOfflineAiReady();
        return;
      }
      if (!st.qwen?.loading) {
        stopQsWatchdog();
        setQsProgress(false);
        setQsState({
          statusText: `✕ ${st.qwen?.lastError || "Offline AI download interrupted. Click retry."}`,
          statusKind: "err",
          showDisable: true,
          showFallback: true,
        });
        if (dlBtn) dlBtn.disabled = false;
      }
    }, 4000);
  };

  if (autoAllToggle) {
    autoAllToggle.addEventListener("change", async () => {
      await chrome.storage.local.set({ autoStartAll: autoAllToggle.checked });
      setQsState({
        statusText: autoAllToggle.checked
          ? t("qsStatusEnabled", "Auto-subtitles are enabled. Open any video with captions and bilingual subtitles will start automatically.")
          : t("qsStatusDisabled", "Auto-start is off. You can still turn on subtitles anytime by clicking the floating video icon or pressing Alt+S."),
        statusKind: autoAllToggle.checked ? "ok" : "",
        showTry: autoAllToggle.checked,
        showDisable: autoAllToggle.checked,
        ctaLabel: autoAllToggle.checked ? t("qsCtaEnabled", "Auto-subtitles enabled ✓") : t("qsCtaEnable", "Enable auto-subtitles on videos"),
      });
    });
  }

  if (disableBtn) {
    disableBtn.addEventListener("click", async () => {
      await chrome.storage.local.set({ autoStartAll: false });
      setQsState({
        statusText: t("qsStatusDisabled", "Auto-start is off. You can still turn on subtitles anytime by clicking the floating video icon or pressing Alt+S."),
        statusKind: "",
        showTry: false,
        showDisable: false,
        showFallback: false,
        ctaLabel: t("qsCtaEnable", "Enable auto-subtitles on videos"),
      });
      render();
    });
  }

  if (!langSelect || !ctaBtn) return;

  const [stored, offSt] = await Promise.all([
    chrome.storage.local.get({ uiLang: "", targetLang: "", autoStartAll: false, hymtDownloaded: false }),
    chrome.runtime.sendMessage({ type: "BG_OFFSCREEN_STATUS" }).catch(() => null),
  ]);
  await loadUiLocale(resolveUiLang(stored.uiLang));
  const initialLang = resolveDefaultTargetLang(stored.targetLang);
  langSelect.value = initialLang;
  if (offSt?.qwen?.loading) {
    if (dlBtn) dlBtn.disabled = true;
    setQsProgress(true, offSt.qwen.pct || 4, offSt.qwen.status || "Downloading offline AI…");
    setQsState({
      statusText: t("qsStatusDownloading", "Downloading offline AI (~1.1 GB, one-time)… Keep this tab open until complete."),
      statusKind: "",
      showDisable: Boolean(stored.autoStartAll),
      showFallback: false,
      ctaLabel: stored.autoStartAll ? t("qsCtaEnabled", "Auto-subtitles enabled ✓") : t("qsCtaEnable", "Enable auto-subtitles on videos"),
    });
    startQsWatchdog();
  } else if (stored.autoStartAll) {
    setQsState({
      statusText: t("qsStatusEnabled", "Auto-subtitles are enabled. Open any video with captions and bilingual subtitles will start automatically."),
      statusKind: "ok",
      showTry: true,
      showDisable: true,
      ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
    });
  }

  const uiSelect = document.getElementById("ui-lang-select");
  if (uiSelect) {
    uiSelect.addEventListener("change", async () => {
      const next = resolveUiLang(uiSelect.value);
      await chrome.storage.local.set({ uiLang: next });
      await loadUiLocale(next);
      const cur = await chrome.storage.local.get({ autoStartAll: false });
      if (cur.autoStartAll) {
        setQsState({
          ...(qsDynamicStatus ? {} : {
            statusText: t("qsStatusEnabled", "Auto-subtitles are enabled. Open any video with captions and bilingual subtitles will start automatically."),
            statusKind: "ok",
          }),
          showTry: true,
          showDisable: true,
          ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
        });
      }
    });
  }

  langSelect.addEventListener("change", async () => {
    const picked = langSelect.value;
    const patch = { targetLang: picked };
    if (SUPPORTED_UI_LOCALES[picked]) {
      patch.uiLang = SUPPORTED_UI_LOCALES[picked];
    }
    await chrome.storage.local.set(patch);
    if (patch.uiLang) {
      await loadUiLocale(patch.uiLang);
      const cur = await chrome.storage.local.get({ autoStartAll: false });
      if (cur.autoStartAll) {
        setQsState({
          ...(qsDynamicStatus ? {} : {
            statusText: t("qsStatusEnabled", "Auto-subtitles are enabled. Open any video with captions and bilingual subtitles will start automatically."),
            statusKind: "ok",
          }),
          showTry: true,
          showDisable: true,
          ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
        });
      }
    }
  });

  ctaBtn.addEventListener("click", async () => {
    const tLang = langSelect.value || "vi";
    const sLang = tLang === "en" ? "es" : "en";
    ctaBtn.disabled = true;
    setQsProgress(false);
    setQsState({
      statusText: t("qsStatusChecking", "Turning on auto-subtitles and checking local AI…"),
      showTry: false,
      showFallback: false,
      ctaLabel: t("qsCtaSettingUp", "Setting up…"),
    });

    await chrome.storage.local.set({ targetLang: tLang, autoStartAll: true });
    render();

    const fresh = await chrome.storage.local.get({ hymtDownloaded: false });
    if (fresh.hymtDownloaded) {
      setQsState({
        statusText: t("qsStatusReady", "✓ Ready! Subtitles will start automatically on YouTube, Udemy, Coursera, and Netflix."),
        statusKind: "ok",
        showTry: true,
        showDisable: true,
        ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
      });
      ctaBtn.disabled = false;
      runDiagnostics();
      return;
    }

    // Try Chrome Built-in Translator right inside the user click gesture (triggers download if downloadable)
    try {
      if (typeof self.Translator === "undefined") {
        throw new Error("Chrome Built-in Translator API is not enabled on this browser.");
      }
      const avail = await withTimeout(self.Translator.availability({ sourceLanguage: sLang, targetLanguage: tLang }), 5000, "Translator check");
      if (avail === "unavailable") {
        throw new Error(`Chrome Translator does not support ${sLang}→${tLang} yet.`);
      }
      if (avail === "downloadable" || avail === "downloading") {
        setQsProgress(true, 10, "Downloading Chrome language pack…");
      }
      const tr = await createTranslatorWithStallTimeout(
        { sourceLanguage: sLang, targetLanguage: tLang },
        {
          timeoutMs: 20000,
          onProgress: (pct) => setQsProgress(true, pct, `Downloading Chrome language pack… ${pct}%`),
        },
      );
      tr.destroy?.();
      setQsProgress(false);
      setQsState({
        statusText: t("qsStatusReady", "✓ Ready! Subtitles will start automatically on YouTube, Udemy, Coursera, and Netflix."),
        statusKind: "ok",
        showTry: true,
        showDisable: true,
        ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
      });
      runDiagnostics();
    } catch (err) {
      setQsProgress(false);
      const isTimeout = /timed out/i.test(String(err?.message || ""));
      setQsState({
        statusText: isTimeout
          ? `✕ ${err.message} — Retry or use offline AI below.`
          : t("qsStatusNeedAi", "Auto-subtitles are enabled, but your browser needs a local AI model first."),
        statusKind: "err",
        showTry: false,
        showDisable: true,
        showFallback: true,
        ctaLabel: t("qsCtaEnabled", "Auto-subtitles enabled ✓"),
      });
    } finally {
      ctaBtn.disabled = false;
    }
  });

  if (dlBtn) {
    dlBtn.addEventListener("click", async () => {
      dlBtn.disabled = true;
      setQsProgress(true, 4, "Starting offline AI download (Hunyuan-MT 1.8B)…");
      setQsState({
        statusText: t("qsStatusDownloading", "Downloading offline AI (~1.1 GB, one-time)… Keep this tab open until complete."),
        showFallback: false,
      });
      try {
        const res = await chrome.runtime.sendMessage({ type: "BG_LOAD_QWEN", async: true });
        if (!res?.ok) throw new Error(res?.error || "Download failed. Check your connection and retry.");
        if (res.qwenReady) {
          await completeOfflineAiReady();
        } else {
          startQsWatchdog();
        }
      } catch (err) {
        stopQsWatchdog();
        setQsProgress(false);
        setQsState({
          statusText: `✕ ${err?.message || String(err)}`,
          statusKind: "err",
          showDisable: true,
          showFallback: true,
        });
        dlBtn.disabled = false;
      }
    });
  }

  chrome.runtime?.onMessage?.addListener?.((msg) => {
    if (msg?.type === "AI_PROGRESS" && msg.engine === "qwen") {
      if ((msg.pct || 0) >= 100) {
        completeOfflineAiReady();
        return;
      }
      if (dlBtn) dlBtn.disabled = true;
      setQsProgress(true, msg.pct || 0, msg.status || `Downloading offline AI… ${Math.round(msg.pct || 0)}%`);
      startQsWatchdog();
    }
    if (msg?.type === "AI_ERROR" && msg.engine === "qwen") {
      stopQsWatchdog();
      setQsProgress(false);
      setQsState({
        statusText: `✕ ${msg.error || msg.message || "Offline AI download failed."}`,
        statusKind: "err",
        showDisable: true,
        showFallback: true,
      });
      if (dlBtn) dlBtn.disabled = false;
    }
  });

  document.querySelectorAll("[data-skip-lang]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = btn.dataset.skipLang;
      if (!code) return;
      const fresh = await chrome.storage.local.get({ skipLanguages: [] });
      const next = new Set(Array.isArray(fresh.skipLanguages) ? fresh.skipLanguages : []);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      await chrome.storage.local.set({ skipLanguages: Array.from(next) });
      render();
    });
  });

  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area !== "local") return;
    if (changes.autoStartAll || changes.skipLanguages || changes.autoDomains || changes.hiddenDomains || changes.savedNotes || changes.customGlossary || changes.customSelectors) {
      render();
    }
    if (changes.hymtDownloaded || changes.targetLang) {
      runDiagnostics();
    }
  });
}

wirePageTabs();
wireQuickStartSetup();
wireInteractiveDemo();
wireDiagnosticsActions();
runDiagnostics();
render();
