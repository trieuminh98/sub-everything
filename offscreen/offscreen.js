// Sub Everything — MV3 Offscreen Document Local AI Runtime
// Runs Qwen WebGPU (translation) and Whisper (tab audio speech-to-text) 100% on-device.
// Loads ONNX WASM locally from chrome.runtime.getURL("wasm/") — zero remote code execution.

import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("wasm/");

const QWEN_MODEL = "onnx-community/Qwen2.5-0.5B-Instruct";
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
    emitProgress("qwen", 2, gpu ? "Loading Qwen (WebGPU)…" : "Loading Qwen (WASM)…");
    const fileTotals = new Map();
    const pipe = await pipeline("text-generation", QWEN_MODEL, {
      device: gpu ? "webgpu" : "wasm",
      dtype: gpu ? "q4f16" : "q4",
      progress_callback: (info) => {
        if (info?.file && info?.total) {
          fileTotals.set(info.file, { loaded: info.loaded || 0, total: info.total });
          let loaded = 0, total = 0;
          for (const v of fileTotals.values()) { loaded += v.loaded; total += v.total; }
          if (total > 0) emitProgress("qwen", (loaded / total) * 100, "Downloading Qwen…");
        }
      },
    });
    qwenPipe = pipe;
    emitProgress("qwen", 100, "Qwen ready");
    return pipe;
  })().finally(() => { qwenLoading = null; });

  return qwenLoading;
}

async function translateWithQwen({ batch, prevContext = [], sourceLang = "en", targetLang = "vi", tone = "natural", meta = {} }) {
  const pipe = await ensureQwen();
  const styleRule = tone === "terms"
    ? "Keep technical or well-known English terms intact when natural."
    : "Translate into smooth, natural conversational language.";

  const ctx = prevContext.length
    ? `Context (do not translate):\n${prevContext.map((c) => `- ${c.text}`).join("\n")}\n\n`
    : "";

  const messages = [
    {
      role: "system",
      content: [
        `You translate video subtitles from ${sourceLang} to language "${targetLang}".`,
        meta?.title ? `Video: "${meta.title}".` : "",
        styleRule,
        "Output ONLY matching lines in exact format: [id] translation (no notes).",
      ].filter(Boolean).join(" "),
    },
    {
      role: "user",
      content: `${ctx}${batch.map((c) => `[${c.id}] ${c.text}`).join("\n")}`,
    },
  ];

  const out = await pipe(messages, {
    max_new_tokens: Math.min(256, Math.max(64, batch.length * 42)),
    do_sample: false,
    return_full_text: false,
  });

  const generated = out?.[0]?.generated_text;
  const rawText = Array.isArray(generated)
    ? String(generated[generated.length - 1]?.content || "")
    : String(generated || "");

  const map = new Map();
  const lines = rawText.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = /^(?:\[(\d+)\]|(\d+)[.):-])\s*(.+)$/.exec(line);
    if (m) map.set(Number(m[1] ?? m[2]), m[3].trim());
  }
  if (map.size === 0 && lines.length === batch.length) {
    batch.forEach((c, i) => map.set(c.id, lines[i]));
  } else if (map.size === 0 && batch.length === 1 && lines.length > 0) {
    map.set(batch[0].id, lines.join(" "));
  }
  return Array.from(map.entries());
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

  // Preserve audible playback for the user while tapping 16kHz mono audio for Whisper
  const audioCtx = new AudioContext({ sampleRate: 16000 });
  const source = audioCtx.createMediaStreamSource(stream);
  source.connect(audioCtx.destination);

  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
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

  processor.onaudioprocess = (ev) => {
    if (!activeCapture || activeCapture !== capture) return;
    const input = ev.inputBuffer.getChannelData(0);
    capture.pcmChunks.push(new Float32Array(input));
    // Cap buffer at ~10 seconds to prevent memory buildup
    if (capture.pcmChunks.length > 40) capture.pcmChunks.shift();
  };

  capture.timer = setInterval(async () => {
    if (capture.busy || capture.pcmChunks.length < 6) return;
    const chunks = capture.pcmChunks.splice(0, capture.pcmChunks.length);
    const pcm = concatFloat32(chunks);
    // Skip near-silence to avoid Whisper hallucinating phantom phrases
    if (rmsEnergy(pcm) < 0.006) return;

    capture.busy = true;
    try {
      const opts = { chunk_length_s: 15, stride_length_s: 2, return_timestamps: false };
      if (sourceLang && sourceLang !== "auto") opts.language = sourceLang;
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
