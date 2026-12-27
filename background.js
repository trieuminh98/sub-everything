// Sub Everything — MV3 Service Worker
// Coordinates Alt+S shortcut, default settings, Offscreen AI runtime (Qwen + Whisper), and tabCapture stream IDs.

const OFFSCREEN_URL = "offscreen/offscreen.html";
const FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/11zUbkd9YrkcwxirejmaSBcM-cHTjfWzHST4ZCbbs-v8/viewform";

function buildUninstallUrl() {
  const version = chrome.runtime.getManifest?.().version || "1.0.2";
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
  sourceLang: "auto",
  targetLang: "", // empty = auto-resolve from browser UI language
  tone: "natural",
  display: "dual",
  size: "md",
  preferredEngine: "auto", // "auto" | "translator" | "nano" | "qwen"
  hymtDownloaded: false,
  whisperDownloaded: false,
  autoDomains: {},
  hiddenDomains: {},
  hudCollapsed: false,
  hudTopPx: 14,
  hudRightPx: 14,
  hudFree: false,
  hudFreeTopPx: 14,
  hudFreeRightPx: 14,
  overlayBottomPx: 64,
  overlayLeftPct: 50,
  overlayFree: false,
  overlayFreeLeftPct: 50,
  overlayFreeBottomPx: 28,
  studyMode: false,
  autoPause: false,
  customGlossary: [],
  customSelectors: {},
  savedNotes: [],
  usageCount: 0,
  feedbackPromptDismissed: false,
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

async function sendToOffscreen(type, payload = {}) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ target: "offscreen", type, payload });
}

chrome.runtime.onInstalled.addListener(async () => {
  registerUninstallUrl();
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const patch = {};
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[k] === undefined) patch[k] = v;
  }
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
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

chrome.tabs.onRemoved.addListener((tabId) => {
  // Cleanly stop Whisper audio capture if its source tab closes
  chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STATUS" }).then((st) => {
    if (st?.whisperCapturingTab === tabId) {
      chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STOP_WHISPER" }).catch(() => {});
    }
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === "offscreen") return false;

  if (msg.type === "BG_OFFSCREEN_STATUS") {
    chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }).then(async (ctxs) => {
      if (!ctxs.length) return sendResponse({ qwenReady: false, whisperReady: false, whisperCapturingTab: null });
      const st = await chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STATUS" }).catch(() => null);
      sendResponse(st || { qwenReady: false, whisperReady: false, whisperCapturingTab: null });
    });
    return true;
  }

  if (msg.type === "BG_LOAD_QWEN") {
    sendToOffscreen("OFFSCREEN_LOAD_QWEN")
      .then(async (res) => {
        if (res?.ok) await chrome.storage.local.set({ hymtDownloaded: true });
        sendResponse(res);
      })
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "BG_TRANSLATE_QWEN") {
    sendToOffscreen("OFFSCREEN_TRANSLATE_QWEN", msg.payload)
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
          chrome.tabs.sendMessage(tabId, { type: "SUB_WHISPER_STARTED" }).catch(() => {});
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

  if (msg.type === "AI_PROGRESS") {
    // Forward live model download progress to the active tab HUD (popup also listens directly)
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (tab?.id) chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
    }).catch(() => {});
    return false;
  }

  return false;
});
