// Sub Everything — MV3 Service Worker
// Coordinates Alt+S shortcut, default settings, Offscreen AI runtime (Qwen + Whisper), and tabCapture stream IDs.

const OFFSCREEN_URL = "offscreen/offscreen.html";
const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";

function buildUninstallUrl() {
  const version = chrome.runtime.getManifest?.().version || "1.1.0";
  const params = new URLSearchParams({
    usp: "pp_url",
    "entry.119033380": "I uninstalled Sub Everything",
    "entry.311753473": `v${version} | uninstall`,
  });
  return `${FEEDBACK_FORM_URL}?${params.toString()}`;
}

function registerUninstallUrl() {
  try {
    chrome.runtime.setUninstallURL(buildUninstallUrl(), () => { void chrome.runtime.lastError; });
  } catch { /* ignore */ }
}

const DEFAULT_SETTINGS = {
  uiLang: "", // "" = auto-detect from Chrome UI language, or explicit "en" | "vi"
  sourceLang: "auto",
  targetLang: "", // empty = auto-resolve from browser UI language
  tone: "natural",
  display: "dual",
  size: "md",
  preferredEngine: "auto", // "auto" | "translator" | "nano" | "qwen"
  hymtDownloaded: false,
  whisperDownloaded: false,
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
  overlayFreeLeftPct: 50,
  overlayFreeBottomPx: 28,
  studyMode: false,
  studyHintSeen: false,
  autoPause: false,
  skipLanguages: [],
  customGlossary: [],
  customSelectors: {},
  savedNotes: [],
  usageCount: 0,
  feedbackPromptDismissed: false,
  firstRunSeen: false,
};

let creatingOffscreen = null;

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existing.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA", "WORKERS"],
    justification: "Run on-device Qwen WebGPU translation and Whisper tab-audio speech-to-text locally.",
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function sendToOffscreen(type, payload = {}, { retry = true } = {}) {
  await ensureOffscreenDocument();
  try {
    return await chrome.runtime.sendMessage({ target: "offscreen", type, payload });
  } catch (err) {
    const msg = String(err?.message || err || "");
    if (retry && /receiving end does not exist|message port closed/i.test(msg)) {
      await ensureOffscreenDocument();
      return chrome.runtime.sendMessage({ target: "offscreen", type, payload });
    }
    throw err;
  }
}

function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out (${Math.round(ms / 1000)}s)`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

chrome.runtime.onInstalled.addListener(async (details) => {
  registerUninstallUrl();
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const patch = {};
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[k] === undefined) patch[k] = v;
  }
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
  if (details?.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("options/options.html#welcome") }).catch(() => {});
  }
});

registerUninstallUrl();

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-subtitles") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SUB_TOGGLE" });
  } catch { /* non-scriptable tab */ }
});

function stopWhisperForTab(tabId) {
  chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STATUS" }).then((st) => {
    if (st?.whisperCapturingTab === tabId) {
      chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STOP_WHISPER" }).catch(() => {});
    }
  }).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => {
  // Cleanly stop Whisper audio capture if its source tab closes
  stopWhisperForTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }
  if (changeInfo.status === "loading") {
    stopWhisperForTab(tabId);
  }
});

const SUPPORTED_UI_LOCALES = {
  en: "en",
  vi: "vi",
  ja: "ja",
  ko: "ko",
  zh: "zh_CN",
  zh_cn: "zh_CN",
  "zh-cn": "zh_CN",
  es: "es",
};
const localeCache = new Map();

function normalizeUiLocale(raw) {
  const s = String(raw || "").trim().toLowerCase().replace("-", "_");
  if (SUPPORTED_UI_LOCALES[s]) return SUPPORTED_UI_LOCALES[s];
  const base = s.split("_")[0];
  return SUPPORTED_UI_LOCALES[base] || "en";
}

async function loadLocaleMessages(rawLang) {
  const code = normalizeUiLocale(rawLang || chrome.i18n?.getUILanguage?.() || "en");
  if (localeCache.has(code)) return { lang: code, messages: localeCache.get(code) };
  try {
    const res = await fetch(chrome.runtime.getURL(`_locales/${code}/messages.json`));
    if (res.ok) {
      const json = await res.json();
      localeCache.set(code, json);
      return { lang: code, messages: json };
    }
  } catch { /* ignore */ }
  return { lang: code, messages: null };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === "offscreen") return false;

  if (msg.type === "BG_GET_LOCALE") {
    loadLocaleMessages(msg.lang)
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch(() => sendResponse({ ok: false, lang: "en", messages: null }));
    return true;
  }

  if (msg.type === "BG_OFFSCREEN_STATUS") {
    chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
      .then(async (ctxs) => {
        if (!ctxs.length) return sendResponse({ qwenReady: false, whisperReady: false, whisperCapturingTab: null });
        const st = await chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STATUS" }).catch(() => null);
        sendResponse(st || { qwenReady: false, whisperReady: false, whisperCapturingTab: null });
      })
      .catch(() => sendResponse({ qwenReady: false, whisperReady: false, whisperCapturingTab: null }));
    return true;
  }

  if (msg.type === "BG_LOAD_QWEN") {
    sendToOffscreen("OFFSCREEN_LOAD_QWEN", { async: Boolean(msg.async) })
      .then(async (res) => {
        if (res?.ok && res?.qwenReady) await chrome.storage.local.set({ hymtDownloaded: true });
        sendResponse(res);
      })
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "BG_TRANSLATE_QWEN") {
    withTimeout(sendToOffscreen("OFFSCREEN_TRANSLATE_QWEN", msg.payload), 60000, "Hunyuan-MT translation")
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "BG_START_WHISPER") {
    const tabId = msg.tabId || sender?.tab?.id;
    if (!tabId) {
      sendResponse({ ok: false, error: "No active tab for audio capture" });
      return true;
    }
    (async () => {
      try {
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
        const res = await sendToOffscreen("OFFSCREEN_START_WHISPER", {
          streamId,
          tabId,
          sourceLang: msg.sourceLang || "auto",
        });
        if (res?.ok) {
          await chrome.storage.local.set({ whisperDownloaded: true });
          chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
          try {
            await chrome.tabs.sendMessage(tabId, { type: "SUB_WHISPER_STARTED" });
          } catch {
            chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STOP_WHISPER" }).catch(() => {});
            sendResponse({ ok: false, error: "Reload this tab before starting Whisper." });
            return;
          }
        }
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  if (msg.type === "BG_STOP_WHISPER") {
    chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STOP_WHISPER" })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "WHISPER_TRANSCRIPT" && msg.tabId && msg.text) {
    chrome.tabs.sendMessage(msg.tabId, {
      type: "SUB_WHISPER_LINE",
      text: msg.text,
    }).catch(() => {});
    return false;
  }

  if (msg.type === "WHISPER_CAPTURE_ENDED" && msg.tabId) {
    chrome.tabs.sendMessage(msg.tabId, {
      type: "SUB_WHISPER_ENDED",
      reason: msg.reason || "Whisper audio capture ended.",
    }).catch(() => {});
    return false;
  }

  if (msg.type === "BG_TAB_CAPTION_STATE") {
    const tabId = sender?.tab?.id;
    if (tabId) {
      if (msg.needsWhisper) {
        chrome.action.setBadgeBackgroundColor({ tabId, color: "#d97757" }).catch(() => {});
        chrome.action.setBadgeText({ tabId, text: "MIC" }).catch(() => {});
      } else {
        chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
      }
    }
    return false;
  }

  if (msg.type === "AI_PROGRESS" || msg.type === "AI_ERROR") {
    if (msg.type === "AI_PROGRESS" && msg.engine === "qwen" && msg.pct >= 100) {
      chrome.storage.local.set({ hymtDownloaded: true }).catch(() => {});
    }
    if (msg.type === "AI_PROGRESS" && msg.engine === "whisper" && msg.pct >= 100) {
      chrome.storage.local.set({ whisperDownloaded: true }).catch(() => {});
    }
    // Broadcast to all web tabs so switching tabs never drops loading/error updates
    chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then((tabs) => {
      for (const tab of tabs) {
        if (tab?.id) chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      }
    }).catch(() => {});
    return false;
  }

  return false;
});
