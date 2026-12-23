// VietLens 2.3 — Local ONNX Neural MT Runner (Transformers.js v3/v4 in Offscreen Document)
// Runs strictly ONE model in memory at a time (moxhimt-30-web OR vp2vi-polish-web) to keep RAM minimal.
import { pipeline, env } from "./transformers.web.min.js";

const MODEL_REPOS = {
  "moxhimt-30": "yennguyen45/moxhimt-30-web",
  "vp2vi": "yennguyen45/vp2vi-polish-web"
};

env.allowLocalModels = true;
env.allowRemoteModels = false;
if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
  env.localModelPath = chrome.runtime.getURL("models/");
}
env.useWasmCache = false; // Required in Chrome MV3 to prevent blob: script URLs under script-src 'self'

if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.numThreads = 1; // Extension pages are not crossOriginIsolated
}

let activeModelId = null;
let activeDevice = null;
let activePipeline = null;
let loadPromise = null;
let inferenceChain = Promise.resolve();

function runSerialized(fn) {
  const next = inferenceChain.then(() => fn(), () => fn());
  inferenceChain = next.catch(() => {});
  return next;
}

function getLocalWasmPaths(useAsyncify) {
  if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.getURL !== "function") {
    return null;
  }
  if (useAsyncify) {
    return {
      mjs: chrome.runtime.getURL("mt/ort-wasm-simd-threaded.asyncify.mjs"),
      wasm: chrome.runtime.getURL("mt/ort-wasm-simd-threaded.asyncify.wasm")
    };
  }
  return {
    mjs: chrome.runtime.getURL("mt/ort-wasm-simd-threaded.mjs"),
    wasm: chrome.runtime.getURL("mt/ort-wasm-simd-threaded.wasm")
  };
}

function pruneEncoderOutputsFromMergedDecoder(translatorPipeline) {
  try {
    const merged =
      translatorPipeline &&
      translatorPipeline.model &&
      translatorPipeline.model.sessions &&
      translatorPipeline.model.sessions.decoder_model_merged;
    if (!merged || !Array.isArray(merged.outputNames) || typeof merged.run !== "function") {
      return false;
    }
    const nonEncoderOutputs = merged.outputNames.filter((name) => !name.includes(".encoder."));
    if (nonEncoderOutputs.length === 0 || nonEncoderOutputs.length === merged.outputNames.length) {
      return false;
    }
    const origRun = merged.run.bind(merged);
    merged.run = (feeds, ...rest) => {
      let flag = false;
      const ucb = feeds && feeds.use_cache_branch;
      if (ucb && ucb.location !== "gpu-buffer") {
        try {
          flag = Boolean(ucb.data && (ucb.data[0] === true || ucb.data[0] === 1 || ucb.data[0] === 1n));
        } catch {
          flag = false;
        }
      }
      if (flag) {
        return origRun(feeds, nonEncoderOutputs);
      }
      return origRun(feeds, ...rest);
    };
    return true;
  } catch {
    return false;
  }
}

let preferredDevicePromise = null;

function runWithOrtInitLock(fn) {
  const scope = typeof globalThis !== "undefined" ? globalThis : {};
  const prev = scope.__vietlensOrtInitLock || Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn()
  );
  scope.__vietlensOrtInitLock = next.then(
    () => {},
    () => {}
  );
  return next;
}

function detectPreferredDevice() {
  if (!preferredDevicePromise) {
    preferredDevicePromise = (async () => {
      if (typeof navigator === "undefined" || !navigator.gpu || typeof navigator.gpu.requestAdapter !== "function") {
        console.info("[VietLens][MT] Fallback sang WASM: trình duyệt/GPU thiếu navigator.gpu.");
        return "wasm";
      }
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) return "webgpu";
        console.info("[VietLens][MT] Fallback sang WASM: navigator.gpu.requestAdapter() trả về null.");
      } catch (err) {
        console.warn("[VietLens][MT] Fallback sang WASM: requestAdapter() lỗi:", err && err.message ? err.message : err);
      }
      return "wasm";
    })();
  }
  return preferredDevicePromise;
}

async function disposeActiveModel() {
  if (activePipeline) {
    const old = activePipeline;
    activePipeline = null;
    activeModelId = null;
    activeDevice = null;
    try {
      if (typeof old.dispose === "function") {
        await old.dispose();
      }
    } catch {
      // Ignore disposal errors
    }
  }
}

async function ensurePipeline(modelKey) {
  const repoId = MODEL_REPOS[modelKey] || MODEL_REPOS["moxhimt-30"];
  if (activePipeline && activeModelId === repoId) {
    return activePipeline;
  }
  if (loadPromise) {
    await loadPromise.catch(() => {});
    if (activePipeline && activeModelId === repoId) {
      return activePipeline;
    }
  }

  loadPromise = (async () => {
    await disposeActiveModel();

    const forceWasmFromOcr = Boolean(
      typeof globalThis !== "undefined" &&
      globalThis.VietLensPpocrV5 &&
      typeof globalThis.VietLensPpocrV5.getBackendInfo === "function" &&
      globalThis.VietLensPpocrV5.getBackendInfo().forceWasmFallback
    );
    const preferredDevice = forceWasmFromOcr ? "wasm" : await detectPreferredDevice();
    const candidates = preferredDevice === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
    let lastError = null;

    if (typeof globalThis !== "undefined" && !globalThis.crossOriginIsolated) {
      console.info("[VietLens][MT] crossOriginIsolated = false -> ép numThreads = 1 khi chạy WASM.");
    }

    const wasmCfg = env.backends && env.backends.onnx && env.backends.onnx.wasm ? env.backends.onnx.wasm : null;
    const sharesGlobalOrtSingleton = Boolean(
      wasmCfg && typeof globalThis !== "undefined" && globalThis.ort && globalThis.ort.env && globalThis.ort.env.wasm === wasmCfg
    );
    if (sharesGlobalOrtSingleton) {
      console.info("[VietLens][MT] Phát hiện chia sẻ singleton globalThis.ort.env.wasm với PP-OCRv5 -> sẽ save/restore wasmPaths quanh khi nạp model.");
    }

    for (let i = 0; i < candidates.length; i++) {
      const dev = candidates[i];
      try {
        const pipe = await runWithOrtInitLock(async () => {
          const prevWasmPaths = wasmCfg ? wasmCfg.wasmPaths : undefined;
          try {
            if (wasmCfg) {
              const paths = getLocalWasmPaths(dev === "webgpu");
              if (paths) wasmCfg.wasmPaths = paths;
            }
            return await pipeline("translation", repoId, {
              device: dev,
              dtype: "q8"
            });
          } finally {
            if (wasmCfg && prevWasmPaths !== undefined) {
              wasmCfg.wasmPaths = prevWasmPaths;
            } else if (wasmCfg) {
              delete wasmCfg.wasmPaths;
            }
          }
        });
        pruneEncoderOutputsFromMergedDecoder(pipe);
        activePipeline = pipe;
        activeModelId = repoId;
        activeDevice = dev;
        console.info(`[VietLens][MT] Loaded ${repoId} on device=${dev}`);
        return pipe;
      } catch (err) {
        lastError = err;
        if (dev === "webgpu") {
          console.warn("[VietLens][MT] WebGPU khởi tạo thất bại, fallback sang WASM:", err && err.message ? err.message : err);
        }
      }
    }

    throw lastError || new Error(`Không nạp được model MT ${repoId}`);
  })().finally(() => {
    loadPromise = null;
  });

  return await loadPromise;
}

async function translateBatch(modelKey, texts) {
  const list = Array.isArray(texts) ? texts : [];
  if (list.length === 0) return { ok: true, translations: [], modelKey, device: activeDevice };

  return runSerialized(async () => {
    const pipe = await ensurePipeline(modelKey);
    const out = new Array(list.length).fill("");
    const nonEmptyIndices = [];
    const nonEmptyTexts = [];

    for (let i = 0; i < list.length; i++) {
      const s = String(list[i] || "").trim();
      if (s) {
        nonEmptyIndices.push(i);
        nonEmptyTexts.push(s);
      }
    }

    const mtStart = Date.now();
    if (nonEmptyTexts.length > 0) {
      const genOpts = {
        num_beams: 1,
        do_sample: false,
        no_repeat_ngram_size: 3,
        max_new_tokens: 256
      };
      // Process sequentially or in small micro-batches to keep ONNX Runtime memory bounded
      for (let i = 0; i < nonEmptyTexts.length; i++) {
        const res = await pipe(nonEmptyTexts[i], genOpts);
        const item = Array.isArray(res) ? res[0] : res;
        const translated = item && typeof item.translation_text === "string" ? item.translation_text.trim() : "";
        out[nonEmptyIndices[i]] = translated || nonEmptyTexts[i];
      }
    }
    if (typeof console !== "undefined" && console.info) {
      console.info(
        `[VietLens][PERF] mt_total: ${Date.now() - mtStart}ms, count=${nonEmptyTexts.length}, device=${activeDevice}, model=${modelKey}`
      );
    }

    return {
      ok: true,
      translations: out,
      modelKey,
      modelId: activeModelId,
      device: activeDevice
    };
  });
}

function getStatus() {
  return {
    ready: Boolean(activePipeline),
    activeModelId,
    activeDevice,
    availableModels: Object.keys(MODEL_REPOS)
  };
}

globalThis.VietLensMtRunner = {
  MODEL_REPOS,
  ensurePipeline,
  translateBatch,
  disposeActiveModel,
  getStatus
};
