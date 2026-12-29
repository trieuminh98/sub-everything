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
let qwenRuntimeErrors = 0;
let whisperPipe = null;
let whisperLoading = null;

// Active tab audio capture state for Whisper
let activeCapture = null; // { tabId, stream, audioCtx, processor, timer, pcmChunks, busy }

const STALL_TIMEOUT_MS = 90000;
const INIT_PHASE_DELAY_MS = 3500;

const engineState = {
  qwen: { loading: false, ready: false, pct: 0, status: "", lastError: null },
  whisper: { loading: false, ready: false, pct: 0, status: "", lastError: null },
};

function shortError(err) {
  const raw = String(err?.message || err || "Unknown error").replace(/\s+/g, " ").trim();
  return raw.length > 140 ? `${raw.slice(0, 137)}…` : raw;
}

function emitProgress(engine, pct, status) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (engineState[engine]) {
    engineState[engine].loading = clamped < 100;
    engineState[engine].ready = clamped >= 100 ? true : engineState[engine].ready;
    engineState[engine].pct = clamped;
    engineState[engine].status = status;
    if (clamped < 100 || clamped === 100) engineState[engine].lastError = null;
  }
  chrome.runtime.sendMessage({
    type: "AI_PROGRESS",
    engine,
    pct: clamped,
    status,
  }).catch(() => {});
}

function emitError(engine, err) {
  const message = shortError(err);
  if (engineState[engine]) {
    engineState[engine].loading = false;
    if (!engineState[engine].ready) engineState[engine].pct = 0;
    engineState[engine].lastError = message;
    engineState[engine].status = "";
  }
  chrome.runtime.sendMessage({
    type: "AI_ERROR",
    engine,
    error: message,
  }).catch(() => {});
  return message;
}

async function runPipelineWithWatchdog(task, model, opts, engine, label) {
  let stallTimer = null;
  let initHintTimer = null;
  let settled = false;
  const fileTotals = new Map();
  let lastLoaded = 0;
  let lastPct = 2;

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      settled = true;
      clearTimeout(stallTimer);
      clearTimeout(initHintTimer);
    };
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        cleanup();
        reject(new Error(`${label} stalled (no progress for ${Math.round(STALL_TIMEOUT_MS / 1000)}s)`));
      }, STALL_TIMEOUT_MS);
    };
    const armInitHint = () => {
      clearTimeout(initHintTimer);
      initHintTimer = setTimeout(() => {
        if (settled) return;
        // Only switch label to "Initializing…" once model weights have started/finished or no download is in flight
        const hasWeights = Array.from(fileTotals.keys()).some((f) => /\.onnx/i.test(f));
        const allDone = fileTotals.size > 0 && Array.from(fileTotals.values()).every((v) => v.loaded >= v.total);
        if (!fileTotals.size || (hasWeights && allDone)) {
          emitProgress(engine, Math.max(lastPct, 5), `Initializing ${label}…`);
        }
      }, INIT_PHASE_DELAY_MS);
    };

    armStall();
    armInitHint();

    pipeline(task, model, {
      ...opts,
      progress_callback: (info) => {
        if (settled) return;
        if (info?.file && info?.total) {
          fileTotals.set(info.file, { loaded: info.loaded || 0, total: info.total });
          const weightEntries = Array.from(fileTotals.entries()).filter(([f, v]) => /\.onnx/i.test(f) || v.total >= 1_000_000);
          const tracked = weightEntries.length > 0 ? weightEntries.map(([, v]) => v) : Array.from(fileTotals.values());
          let loaded = 0, total = 0;
          for (const v of tracked) { loaded += v.loaded; total += v.total; }
          if (loaded !== lastLoaded) {
            lastLoaded = loaded;
            armStall();
            armInitHint();
          }
          // Avoid jumping to 99% on tiny config/tokenizer JSONs before the actual .onnx weights start
          if (weightEntries.length === 0) return;
          if (total > 0) {
            const pct = Math.min(99, Math.max(2, Math.round((loaded / total) * 100)));
            lastPct = pct;
            const status = loaded >= total ? `Initializing ${label}…` : `Downloading ${label}…`;
            emitProgress(engine, pct, status);
          }
        }
      },
    }).then((pipe) => {
      if (settled) return;
      cleanup();
      resolve(pipe);
    }).catch((err) => {
      if (settled) return;
      cleanup();
      reject(err);
    });
  });
}

async function createLocalPipeline(task, model, { dtype, engine, label }) {
  const gpu = await hasWebGPU();
  const primaryDevice = gpu ? "webgpu" : "wasm";
  emitProgress(engine, 2, `Loading ${label} (${gpu ? "WebGPU" : "WASM"})…`);
  try {
    return await runPipelineWithWatchdog(
      task,
      model,
      { device: primaryDevice, dtype, session_options: { logSeverityLevel: 3 } },
      engine,
      label,
    );
  } catch (err) {
    if (!gpu) throw err;
    console.warn(`[sub-everything][${engine}] WebGPU init failed, falling back to WASM:`, err);
    emitProgress(engine, 5, `${label}: switching to WASM…`);
    return await runPipelineWithWatchdog(
      task,
      model,
      { device: "wasm", dtype, session_options: { logSeverityLevel: 3 } },
      engine,
      label,
    );
  }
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

  engineState.qwen.loading = true;
  engineState.qwen.lastError = null;
  qwenLoading = (async () => {
    try {
      const pipe = await createLocalPipeline("text-generation", HYMT_MODEL, {
        dtype: "q4",
        engine: "qwen",
        label: "Hunyuan-MT",
      });
      qwenPipe = pipe;
      engineState.qwen.ready = true;
      emitProgress("qwen", 100, "Hunyuan-MT 1.8B ready");
      return pipe;
    } catch (err) {
      emitError("qwen", err);
      throw err;
    }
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
  try {
    for (const item of batch) {
      const rawSrc = String(item.text || "").trim();
      const cleanSrc = rawSrc.replace(/\[(?:music|applause|laughter)\]/gi, "").trim();
      if (!cleanSrc) {
        if (rawSrc) entries.push([item.id, rawSrc]);
        continue;
      }
      const messages = [
        {
          role: "user",
          content: `Translate the following segment into ${tName}, without additional explanation.\n\n${cleanSrc}`,
        },
      ];
      const isCompactCjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(cleanSrc);
      const maxTokens = isCompactCjk
        ? Math.min(220, Math.max(48, Math.ceil(cleanSrc.length * 2.6)))
        : Math.min(180, Math.max(32, Math.ceil(cleanSrc.length * 1.25)));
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
    qwenRuntimeErrors = 0;
    return entries;
  } catch (err) {
    qwenRuntimeErrors += 1;
    if (qwenRuntimeErrors >= 2) {
      qwenPipe = null;
      engineState.qwen.ready = false;
      qwenRuntimeErrors = 0;
      emitError("qwen", err);
    }
    throw err;
  }
}

async function ensureWhisper() {
  if (whisperPipe) return whisperPipe;
  if (whisperLoading) return whisperLoading;

  engineState.whisper.loading = true;
  engineState.whisper.lastError = null;
  whisperLoading = (async () => {
    try {
      const pipe = await createLocalPipeline("automatic-speech-recognition", WHISPER_MODEL, {
        dtype: "q8",
        engine: "whisper",
        label: "Whisper",
      });
      whisperPipe = pipe;
      engineState.whisper.ready = true;
      emitProgress("whisper", 100, "Whisper ready");
      return pipe;
    } catch (err) {
      emitError("whisper", err);
      throw err;
    }
  })().finally(() => { whisperLoading = null; });

  return whisperLoading;
}

function stopWhisperCapture({ notifyTab = false, reason = "" } = {}) {
  if (!activeCapture) return;
  const prev = activeCapture;
  activeCapture = null;
  try { clearInterval(prev.timer); } catch { /* ignore */ }
  try { prev.processor?.port?.close?.(); } catch { /* ignore */ }
  try { prev.processor?.disconnect(); } catch { /* ignore */ }
  try { prev.audioCtx?.close(); } catch { /* ignore */ }
  try { prev.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); }); } catch { /* ignore */ }
  if (notifyTab && prev.tabId) {
    chrome.runtime.sendMessage({
      type: "WHISPER_CAPTURE_ENDED",
      tabId: prev.tabId,
      reason: reason || "Whisper audio capture ended.",
    }).catch(() => {});
  }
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
  if (activeCapture && activeCapture.tabId !== tabId) {
    stopWhisperCapture({ notifyTab: true, reason: "Whisper moved to another tab." });
  } else {
    stopWhisperCapture();
  }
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

  let audioCtx = null;
  let processor = null;
  try {
    // Preserve full native playback quality for the user; resample to 16kHz only for Whisper input
    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") {
      await audioCtx.resume().catch(() => {});
    }
    if (audioCtx.state === "suspended") {
      throw new Error("AudioContext stayed suspended — interact with the page and retry.");
    }
    const inputRate = audioCtx.sampleRate || 48000;
    const maxChunks = Math.max(40, Math.ceil((10 * inputRate) / 4096));
    const minChunks = Math.max(6, Math.ceil((1.5 * inputRate) / 4096));
    const source = audioCtx.createMediaStreamSource(stream);
    source.connect(audioCtx.destination);

    await audioCtx.audioWorklet.addModule(chrome.runtime.getURL("offscreen/pcm-worklet.js"));
    processor = new AudioWorkletNode(audioCtx, "pcm-capture-processor", {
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
      errorCount: 0,
      timer: null,
    };
    activeCapture = capture;

    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (activeCapture !== capture) return;
        stopWhisperCapture({ notifyTab: true, reason: "Tab audio stream ended." });
      };
    }
    audioCtx.onstatechange = () => {
      if (activeCapture !== capture) return;
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {
          if (activeCapture === capture) {
            stopWhisperCapture({ notifyTab: true, reason: "Audio capture paused by browser." });
          }
        });
      } else if (audioCtx.state === "closed") {
        stopWhisperCapture({ notifyTab: true, reason: "Audio context closed." });
      }
    };

    processor.port.onmessage = (ev) => {
      if (!activeCapture || activeCapture !== capture) return;
      if (ev.data instanceof Float32Array) {
        capture.pcmChunks.push(ev.data);
        // Cap buffer at ~10 seconds to prevent memory buildup
        if (capture.pcmChunks.length > maxChunks) capture.pcmChunks.shift();
      }
    };

    capture.timer = setInterval(async () => {
      if (activeCapture !== capture || capture.busy || capture.pcmChunks.length < minChunks) return;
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
        capture.errorCount = 0;
        const text = String(result?.text || "").replace(/\s+/g, " ").trim();
        if (text && !/^\[.*\]$/.test(text) && text.length > 1) {
          chrome.runtime.sendMessage({
            type: "WHISPER_TRANSCRIPT",
            tabId,
            text,
          }).catch(() => {});
        }
      } catch (err) {
        capture.errorCount += 1;
        console.warn("[sub-everything][whisper]", err);
        if (capture.errorCount >= 2) {
          whisperPipe = null;
          engineState.whisper.ready = false;
          const msg = emitError("whisper", err);
          stopWhisperCapture({ notifyTab: true, reason: `Whisper error: ${msg}` });
        }
      } finally {
        capture.busy = false;
      }
    }, 3200);

    return { ok: true };
  } catch (err) {
    try { processor?.port?.close?.(); } catch { /* ignore */ }
    try { processor?.disconnect(); } catch { /* ignore */ }
    try { audioCtx?.close(); } catch { /* ignore */ }
    try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw err;
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "OFFSCREEN_STATUS") {
    sendResponse({
      qwenReady: Boolean(qwenPipe),
      whisperReady: Boolean(whisperPipe),
      whisperCapturingTab: activeCapture?.tabId ?? null,
      qwen: { ...engineState.qwen, ready: Boolean(qwenPipe) },
      whisper: { ...engineState.whisper, ready: Boolean(whisperPipe) },
    });
    return true;
  }

  if (msg.type === "OFFSCREEN_LOAD_QWEN") {
    if (msg.payload?.async) {
      ensureQwen().catch(() => {});
      sendResponse({ ok: true, started: true, qwenReady: Boolean(qwenPipe) });
      return true;
    }
    ensureQwen()
      .then(() => sendResponse({ ok: true, qwenReady: true }))
      .catch((e) => sendResponse({ ok: false, error: shortError(e) }));
    return true;
  }

  if (msg.type === "OFFSCREEN_TRANSLATE_QWEN") {
    translateWithQwen(msg.payload)
      .then((entries) => sendResponse({ ok: true, entries }))
      .catch((e) => sendResponse({ ok: false, error: shortError(e) }));
    return true;
  }

  if (msg.type === "OFFSCREEN_START_WHISPER") {
    startWhisperCapture(msg.payload)
      .then((res) => sendResponse(res))
      .catch((e) => {
        const error = emitError("whisper", e);
        sendResponse({ ok: false, error });
      });
    return true;
  }

  if (msg.type === "OFFSCREEN_STOP_WHISPER") {
    stopWhisperCapture();
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
