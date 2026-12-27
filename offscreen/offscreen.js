// Sub Everything — MV3 Offscreen Document Local AI Runtime
// Runs Qwen WebGPU (translation) and Whisper (tab audio speech-to-text) 100% on-device.
// Loads ONNX WASM locally from chrome.runtime.getURL("wasm/") — zero remote code execution.

import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("wasm/");
env.backends.onnx.logLevel = "error";

const HYMT_MODEL = "onnx-community/HY-MT1.5-1.8B-ONNX";
const WHISPER_MODEL = "onnx-community/whisper-tiny";

let qwenPipe = null;
let qwenLoading = null;
let whisperPipe = null;
let whisperLoading = null;

// Active tab audio capture state for Whisper
let activeCapture = null; // { tabId, stream, audioCtx, processor, timer, pcmChunks, busy }

function emitProgress(engine, pct, status) {
  chrome.runtime.sendMessage({
    type: "AI_PROGRESS",
    engine,
    pct: Math.max(0, Math.min(100, Math.round(pct))),
    status,
  }).catch(() => {});
}

async function hasWebGPU() {
  try {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function ensureQwen() {
  if (qwenPipe) return qwenPipe;
  if (qwenLoading) return qwenLoading;

  qwenLoading = (async () => {
    const gpu = await hasWebGPU();
    const stored = await chrome.storage?.local?.get(["hymtDownloaded"]).catch(() => ({})) || {};
    const verb = stored.hymtDownloaded ? "Loading Hunyuan-MT…" : "Downloading Hunyuan-MT…";
    emitProgress("qwen", 2, gpu ? "Loading Hunyuan-MT (WebGPU)…" : "Loading Hunyuan-MT (WASM)…");
    const fileTotals = new Map();
    const pipe = await pipeline("text-generation", HYMT_MODEL, {
      device: gpu ? "webgpu" : "wasm",
      dtype: "q4",
      session_options: { logSeverityLevel: 3 },
      progress_callback: (info) => {
        if (info?.file && info?.total) {
          fileTotals.set(info.file, { loaded: info.loaded || 0, total: info.total });
          let loaded = 0, total = 0;
          for (const v of fileTotals.values()) { loaded += v.loaded; total += v.total; }
          if (total > 0) emitProgress("qwen", (loaded / total) * 100, verb);
        }
      },
    });
    qwenPipe = pipe;
    emitProgress("qwen", 100, "Hunyuan-MT 1.8B ready");
    return pipe;
  })().finally(() => { qwenLoading = null; });

  return qwenLoading;
}

const LANG_NAMES = {
  vi: "Vietnamese", en: "English", ja: "Japanese", ko: "Korean", zh: "Chinese",
  es: "Spanish", pt: "Portuguese", fr: "French", de: "German", it: "Italian",
  nl: "Dutch", pl: "Polish", uk: "Ukrainian", sv: "Swedish", id: "Indonesian",
  th: "Thai", hi: "Hindi", ru: "Russian", ar: "Arabic", tr: "Turkish",
};

function isGarbledOutput(text, srcText) {
  if (!text) return true;
  if (/(?:Context\s+Translation|do not translate|Output ONLY|exact format)/i.test(text)) return true;
  // Detect 3+ repeated n-grams (e.g. "- [music] - [music] - [music]")
  if (/(.{4,24}?)\1{2,}/i.test(text)) return true;
  if (srcText && text.length > Math.max(90, srcText.length * 3.2 + 30)) return true;
  return false;
}

async function translateWithQwen({ batch, targetLang = "vi" }) {
  const pipe = await ensureQwen();
  const tName = LANG_NAMES[(targetLang || "vi").split("-")[0].toLowerCase()] || targetLang;
  const entries = [];

  // Official HY-MT1.5-1.8B prompt format: translate each segment cleanly with zero prompt-echo
  for (const item of batch) {
    const cleanSrc = String(item.text || "").replace(/\[(?:music|applause|laughter)\]/gi, "").trim();
    if (!cleanSrc) continue;
    const messages = [
      {
        role: "user",
        content: `Translate the following segment into ${tName}, without additional explanation.\n\n${cleanSrc}`,
      },
    ];
    const maxTokens = Math.min(160, Math.max(32, Math.ceil(cleanSrc.length * 1.15)));
    const out = await pipe(messages, {
      max_new_tokens: maxTokens,
      do_sample: false,
      repetition_penalty: 1.12,
      return_full_text: false,
    });
    const generated = out?.[0]?.generated_text;
    const rawText = (Array.isArray(generated)
      ? String(generated[generated.length - 1]?.content || "")
      : String(generated || "")).replace(/\s+/g, " ").trim();
    if (!isGarbledOutput(rawText, cleanSrc)) {
      entries.push([item.id, rawText]);
    }
  }
  return entries;
}

async function ensureWhisper() {
  if (whisperPipe) return whisperPipe;
  if (whisperLoading) return whisperLoading;

  whisperLoading = (async () => {
    const gpu = await hasWebGPU();
    emitProgress("whisper", 2, gpu ? "Loading Whisper (WebGPU)…" : "Loading Whisper (WASM)…");
    const fileTotals = new Map();
    const pipe = await pipeline("automatic-speech-recognition", WHISPER_MODEL, {
      device: gpu ? "webgpu" : "wasm",
      dtype: "q8",
      session_options: { logSeverityLevel: 3 },
      progress_callback: (info) => {
        if (info?.file && info?.total) {
          fileTotals.set(info.file, { loaded: info.loaded || 0, total: info.total });
          let loaded = 0, total = 0;
          for (const v of fileTotals.values()) { loaded += v.loaded; total += v.total; }
          if (total > 0) emitProgress("whisper", (loaded / total) * 100, "Downloading Whisper…");
        }
      },
    });
    whisperPipe = pipe;
    emitProgress("whisper", 100, "Whisper ready");
    return pipe;
  })().finally(() => { whisperLoading = null; });

  return whisperLoading;
}

function stopWhisperCapture() {
  if (!activeCapture) return;
  try { clearInterval(activeCapture.timer); } catch { /* ignore */ }
  try { activeCapture.processor?.port?.close?.(); } catch { /* ignore */ }
  try { activeCapture.processor?.disconnect(); } catch { /* ignore */ }
  try { activeCapture.audioCtx?.close(); } catch { /* ignore */ }
  try { activeCapture.stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  activeCapture = null;
}

function concatFloat32(chunks) {
  let len = 0;
  for (const c of chunks) len += c.length;
  const out = new Float32Array(len);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function rmsEnergy(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

function downsampleTo16k(samples, inputRate) {
  const targetRate = 16000;
  if (!inputRate || inputRate <= targetRate) return samples;
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] || 0;
    const s1 = samples[Math.min(idx + 1, samples.length - 1)] || 0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

async function startWhisperCapture({ streamId, tabId, sourceLang = "auto" }) {
  stopWhisperCapture();
  const pipe = await ensureWhisper();

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  // Preserve full native playback quality for the user; resample to 16kHz only for Whisper input
  const audioCtx = new AudioContext();
  const inputRate = audioCtx.sampleRate || 48000;
  const maxChunks = Math.max(40, Math.ceil((10 * inputRate) / 4096));
  const minChunks = Math.max(6, Math.ceil((1.5 * inputRate) / 4096));
  const source = audioCtx.createMediaStreamSource(stream);
  source.connect(audioCtx.destination);

  await audioCtx.audioWorklet.addModule(chrome.runtime.getURL("offscreen/pcm-worklet.js"));
  const processor = new AudioWorkletNode(audioCtx, "pcm-capture-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
  });
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  const capture = {
    tabId,
    stream,
    audioCtx,
    processor,
    pcmChunks: [],
    busy: false,
    timer: null,
  };
  activeCapture = capture;

  processor.port.onmessage = (ev) => {
    if (!activeCapture || activeCapture !== capture) return;
    if (ev.data instanceof Float32Array) {
      capture.pcmChunks.push(ev.data);
      // Cap buffer at ~10 seconds to prevent memory buildup
      if (capture.pcmChunks.length > maxChunks) capture.pcmChunks.shift();
    }
  };

  capture.timer = setInterval(async () => {
    if (capture.busy || capture.pcmChunks.length < minChunks) return;
    const chunks = capture.pcmChunks.splice(0, capture.pcmChunks.length);
    const pcm = downsampleTo16k(concatFloat32(chunks), inputRate);
    // Skip near-silence to avoid Whisper hallucinating phantom phrases
    if (rmsEnergy(pcm) < 0.006) return;

    capture.busy = true;
    try {
      // Whisper multilingual in Transformers.js does not auto-detect; passing language explicitly avoids per-chunk warn spam
      const whisperLang = sourceLang && sourceLang !== "auto"
        ? String(sourceLang).split("-")[0].toLowerCase()
        : "en";
      const opts = {
        chunk_length_s: 15,
        stride_length_s: 2,
        return_timestamps: false,
        task: "transcribe",
        language: whisperLang,
      };
      const result = await pipe(pcm, opts);
      const text = String(result?.text || "").replace(/\s+/g, " ").trim();
      if (text && !/^\[.*\]$/.test(text) && text.length > 1) {
        chrome.runtime.sendMessage({
          type: "WHISPER_TRANSCRIPT",
          tabId,
          text,
        }).catch(() => {});
      }
    } catch (err) {
      console.warn("[sub-everything][whisper]", err);
    } finally {
      capture.busy = false;
    }
  }, 3200);

  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "OFFSCREEN_STATUS") {
    sendResponse({
      qwenReady: Boolean(qwenPipe),
      whisperReady: Boolean(whisperPipe),
      whisperCapturingTab: activeCapture?.tabId ?? null,
    });
    return true;
  }

  if (msg.type === "OFFSCREEN_LOAD_QWEN") {
    ensureQwen()
      .then(() => sendResponse({ ok: true, qwenReady: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "OFFSCREEN_TRANSLATE_QWEN") {
    translateWithQwen(msg.payload)
      .then((entries) => sendResponse({ ok: true, entries }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "OFFSCREEN_START_WHISPER") {
    startWhisperCapture(msg.payload)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === "OFFSCREEN_STOP_WHISPER") {
    stopWhisperCapture();
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
