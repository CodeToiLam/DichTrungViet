/* VietLens 2.0 — PP-OCRv5 Mobile + YOLO11n Manga109 Bubble Segmentation Pipeline
 *
 * Runs 100% offline in Offscreen Document via ONNX Runtime Web (WASM / WebGPU).
 * Models (Apache-2.0 / Open Weights):
 *   - PP-OCRv5_mobile_det_infer.onnx & PP-OCRv5_mobile_rec_infer.onnx + ppocrv5_dict.txt
 *     (supports Simplified/Traditional Chinese, Japanese Kanji/Kana, English, and handwriting)
 *   - manga109_segmentation_bubble_1024.onnx (YOLO11n instance segmentation for touching bubbles)
 */
(function (root, factory) {
  const exportsObj = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensPpocrV5 = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const DETECTION_MAX_SIDE = 1920;
  const DET_PAD_STEP = 128;
  const REC_WIDTH_BUCKETS = [160, 320, 480, 640, 960, 1280, 1920, 2048];
  const VERTICAL_CROP_ASPECT = 1.5;
  const CROP_BAND_GAP_MIN_PX = 3;
  const CROP_BAND_MIN_HEIGHT_PX = 8;
  const CROP_BAND_INK_MAX_LUM = 135;

  function pickRecWidthBucket(rawWidth) {
    for (let i = 0; i < REC_WIDTH_BUCKETS.length; i++) {
      if (rawWidth <= REC_WIDTH_BUCKETS[i]) return REC_WIDTH_BUCKETS[i];
    }
    return REC_WIDTH_BUCKETS[REC_WIDTH_BUCKETS.length - 1];
  }

  let sessionsPromise = null;
  let yoloPromise = null;

  function resolveBaseUrl(customBaseUrl) {
    if (customBaseUrl) return customBaseUrl;
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
      return chrome.runtime.getURL("ocr/ppocr/");
    }
    return "ocr/ppocr/";
  }

  function makeCanvas(w, h) {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const c = document.createElement("canvas");
      c.width = Math.max(1, w);
      c.height = Math.max(1, h);
      return c;
    }
    if (typeof OffscreenCanvas !== "undefined") {
      return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    }
    throw new Error("No canvas factory available for PP-OCRv5");
  }

  function getOrt(customOrt) {
    const o =
      customOrt ||
      (root && root.ort) ||
      globalThis.ort ||
      (typeof ort !== "undefined" ? ort : null);
    if (!o || !o.InferenceSession || typeof o.InferenceSession.create !== "function") {
      throw new Error("ONNX Runtime Web (ort) is not loaded");
    }
    return o;
  }

  let coreUnavailableError = null;
  let yoloUnavailableError = null;
  let webgpuProbePromise = null;
  let forceWasmFallback = false;
  let forceWasmReason = "";
  let yoloBytesCache = null;
  let activeCoreRef = null;
  const recreateInFlight = new Map();
  let lastError = null;
  let lastRunStats = {
    imgSize: null,
    detProvider: null,
    detMs: null,
    detBoxes: null,
    probMin: null,
    probMax: null,
    hasNaN: false,
    recProvider: null,
    recMs: null,
    recCount: null,
    readLines: null,
    yoloProvider: null,
    yoloMs: null,
    yoloBubbles: null,
    updatedAt: null
  };
  let lastBackendInfo = {
    ortVersion: null,
    crossOriginIsolated: false,
    numThreads: 1,
    webgpuAvailable: false,
    webgpuReason: "chưa kiểm tra",
    forceWasmFallback: false,
    forceWasmReason: "",
    sessions: {}
  };

  function recordLastError(label, err) {
    const msg = err && err.message ? String(err.message) : String(err || "unknown error");
    const rawStack = err && typeof err.stack === "string" ? err.stack : "";
    const shortStack = rawStack ? rawStack.split(/\r?\n/).slice(0, 5).join("\n") : "";
    lastError = {
      label: label || "ocr",
      message: msg,
      stack: shortStack,
      time: new Date().toISOString()
    };
  }

  function probeWebGpuCapability() {
    if (!webgpuProbePromise) {
      webgpuProbePromise = (async () => {
        if (typeof navigator === "undefined" || !navigator.gpu || typeof navigator.gpu.requestAdapter !== "function") {
          return { available: false, reason: "trình duyệt hoặc GPU không có navigator.gpu" };
        }
        try {
          const adapter = await navigator.gpu.requestAdapter();
          if (!adapter) {
            return { available: false, reason: "navigator.gpu.requestAdapter() trả về null" };
          }
          const info = adapter.info || null;
          const adapterLabel = info ? [info.vendor, info.architecture, info.description].filter(Boolean).join(" ") : "";
          return { available: true, reason: "ok", adapterLabel: adapterLabel || "unknown" };
        } catch (err) {
          return {
            available: false,
            reason: "requestAdapter() lỗi: " + (err && err.message ? err.message : String(err || ""))
          };
        }
      })();
    }
    return webgpuProbePromise;
  }

  async function canUseWebGpu() {
    const res = await probeWebGpuCapability();
    return Boolean(res && res.available);
  }

  function formatErrorReason(err) {
    const msg = err && err.message ? err.message : String(err || "unknown error");
    if (/wasm|asyncify|jsep|ERR_FILE_NOT_FOUND|404|failed to fetch/i.test(msg)) {
      return `thiếu hoặc lỗi file .mjs/.wasm/asyncify (${msg})`;
    }
    if (/enableMemPattern|mem.?pattern/i.test(msg)) {
      return `lỗi enableMemPattern trên WebGPU (${msg})`;
    }
    if (/backend not found/i.test(msg)) {
      return `bundle ORT chưa đăng ký backend webgpu (${msg})`;
    }
    return msg;
  }

  function applyPpocrWasmEnv(ort, baseUrl) {
    if (!ort || !ort.env || !ort.env.wasm || !baseUrl) return;
    ort.env.wasm.wasmPaths = {
      mjs: `${baseUrl}ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${baseUrl}ort-wasm-simd-threaded.asyncify.wasm`
    };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
  }

  function runWithOrtInitLock(fn) {
    const scope = typeof globalThis !== "undefined" ? globalThis : root || {};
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

  async function readTensorData(tensor) {
    if (!tensor) throw new Error("ONNX output tensor is null/undefined");
    if (typeof tensor.getData === "function") {
      try {
        return await tensor.getData();
      } catch (err) {
        if (tensor.data !== undefined && tensor.data !== null && (!tensor.location || tensor.location === "cpu")) {
          return tensor.data;
        }
        throw err;
      }
    }
    if (tensor.data !== undefined && tensor.data !== null) {
      return tensor.data;
    }
    throw new Error(`ONNX tensor has no readable data (location=${tensor.location || "unknown"})`);
  }

  function computeProbMapStats(probMap) {
    if (!probMap || !probMap.length) {
      return { min: 0, max: 0, hasNaN: false, hasNonZero: false, length: 0 };
    }
    let min = Infinity;
    let max = -Infinity;
    let hasNaN = false;
    let hasNonZero = false;
    const len = probMap.length;
    for (let i = 0; i < len; i++) {
      const v = probMap[i];
      if (!Number.isFinite(v)) {
        hasNaN = true;
        continue;
      }
      if (v < min) min = v;
      if (v > max) max = v;
      if (v > 0.0001) hasNonZero = true;
    }
    if (min === Infinity) min = 0;
    if (max === -Infinity) max = 0;
    return {
      min: Math.round(min * 10000) / 10000,
      max: Math.round(max * 10000) / 10000,
      hasNaN,
      hasNonZero,
      length: len
    };
  }

  function sampleCanvasHasContrast(rgba, pixelCount) {
    if (!rgba || pixelCount < 16) return false;
    const step = Math.max(1, Math.floor(pixelCount / 512));
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < pixelCount; i += step) {
      const o = i * 4;
      const lum = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
      if (maxLum - minLum >= 40) return true;
    }
    return false;
  }

  async function createOptimizedSession(ort, bytes, webgpuProbe, label, baseUrl, options) {
    const name = label || "model";
    const skipWebGpu = Boolean(forceWasmFallback || (options && options.forceWasm));
    return runWithOrtInitLock(async () => {
      try {
        applyPpocrWasmEnv(ort, baseUrl);
        const preferWebGpu = !skipWebGpu && Boolean(webgpuProbe && webgpuProbe.available);
        if (preferWebGpu) {
          try {
            const session = await ort.InferenceSession.create(bytes, {
              executionProviders: ["webgpu", "wasm"],
              graphOptimizationLevel: "all",
              enableMemPattern: false
            });
            lastBackendInfo.sessions[name] = {
              requestedProviders: ["webgpu", "wasm"],
              activeProvider: "webgpu",
              adapterLabel: webgpuProbe.adapterLabel || "unknown"
            };
            if (typeof console !== "undefined" && console.info) {
              console.info(`[VietLens][OCR] ${name}: khởi tạo với ["webgpu", "wasm"] (adapter: ${webgpuProbe.adapterLabel || "unknown"}).`);
            }
            return session;
          } catch (err) {
            const reason = formatErrorReason(err);
            if (typeof console !== "undefined" && console.warn) {
              console.warn(`[VietLens][OCR] ${name}: WebGPU create thất bại, fallback sang ["wasm"] — ${reason}`);
            }
            lastBackendInfo.sessions[name] = {
              requestedProviders: ["wasm"],
              activeProvider: "wasm",
              fallbackReason: reason
            };
          }
        } else {
          const reason = skipWebGpu
            ? forceWasmReason || "đã tắt WebGPU sau lỗi runtime trước đó"
            : (webgpuProbe && webgpuProbe.reason) || "WebGPU không khả dụng";
          if (typeof console !== "undefined" && console.info) {
            console.info(`[VietLens][OCR] ${name}: dùng ["wasm"] — ${reason}.`);
          }
          lastBackendInfo.sessions[name] = {
            requestedProviders: ["wasm"],
            activeProvider: "wasm",
            fallbackReason: reason
          };
        }
        applyPpocrWasmEnv(ort, baseUrl);
        return await ort.InferenceSession.create(bytes, {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "basic"
        });
      } finally {
        // Lock released cleanly by runWithOrtInitLock chain even on error
      }
    });
  }

  function getSessionProvider(label) {
    const info = lastBackendInfo && lastBackendInfo.sessions && lastBackendInfo.sessions[label];
    return (info && info.activeProvider) || "wasm";
  }

  async function recreateSessionOnWasm(core, label, reason, expectedOldSess) {
    forceWasmFallback = true;
    forceWasmReason = reason || "WebGPU run() lỗi hoặc output không hợp lệ";
    lastBackendInfo.forceWasmFallback = true;
    lastBackendInfo.forceWasmReason = forceWasmReason;

    if (recreateInFlight.has(label)) {
      return await recreateInFlight.get(label);
    }

    const rebuildPromise = (async () => {
      const currentSess =
        label === "det"
          ? core && core.detSess
          : label === "rec"
          ? core && core.recSess
          : label === "yolo-bubble"
          ? core && core.yoloSess
          : null;
      // If another caller already replaced the failing session with a WASM session, reuse it.
      if (expectedOldSess && currentSess && currentSess !== expectedOldSess && getSessionProvider(label) === "wasm") {
        return currentSess;
      }

      if (typeof console !== "undefined" && console.warn) {
        console.warn(`[VietLens][OCR] ${label}: WebGPU -> fallback WASM (${forceWasmReason}). Sẽ nhớ cờ để không lặp lại lỗi trên các trang sau.`);
      }
      const bytes =
        (core && core.modelBytes && (core.modelBytes[label] || (label === "yolo-bubble" ? core.modelBytes.yolo : null))) ||
        (label === "yolo-bubble" ? yoloBytesCache : null);
      if (!bytes) {
        const missErr = new Error(`Không có buffer model để tạo lại session WASM cho ${label}`);
        recordLastError(label, missErr);
        throw missErr;
      }
      const oldSess = currentSess;
      const wasmSess = await createOptimizedSession(
        core.ort,
        bytes,
        { available: false, reason: forceWasmReason },
        label,
        core.baseUrl,
        { forceWasm: true }
      );
      if (label === "det") {
        core.detSess = wasmSess;
      } else if (label === "rec") {
        core.recSess = wasmSess;
      } else if (label === "yolo-bubble") {
        core.yoloSess = wasmSess;
        yoloPromise = Promise.resolve(wasmSess);
      }
      if (oldSess && oldSess !== wasmSess && typeof oldSess.release === "function") {
        try {
          await oldSess.release();
        } catch (relErr) {
          if (typeof console !== "undefined" && console.warn) {
            console.warn(`[VietLens][OCR] ${label}: release session cũ lỗi (bỏ qua):`, relErr && relErr.message ? relErr.message : relErr);
          }
        }
      }
      core.preferWebGpu = false;
      return wasmSess;
    })().finally(() => {
      recreateInFlight.delete(label);
    });

    recreateInFlight.set(label, rebuildPromise);
    return await rebuildPromise;
  }

  async function ensureCoreSessions(options) {
    if (coreUnavailableError) throw coreUnavailableError;
    if (sessionsPromise) return sessionsPromise;
    const ort = getOrt(options && options.ort);
    const baseUrl = resolveBaseUrl(options && options.baseUrl);
    const isIsolated = typeof globalThis !== "undefined" && Boolean(globalThis.crossOriginIsolated);
    const ortVersion = (ort.env && ort.env.versions && ort.env.versions.web) || null;
    if (ort.env && ort.env.wasm) {
      applyPpocrWasmEnv(ort, baseUrl);
      if (!isIsolated && typeof console !== "undefined" && console.info) {
        console.info("[VietLens][PP-OCRv5] crossOriginIsolated = false -> ép ort.env.wasm.numThreads = 1 (khi fallback WASM).");
      }
    }
    lastBackendInfo.ortVersion = ortVersion;
    lastBackendInfo.crossOriginIsolated = isIsolated;
    lastBackendInfo.numThreads = (ort.env && ort.env.wasm && ort.env.wasm.numThreads) || 1;

    sessionsPromise = (async () => {
      const [detBuf, recBuf, dictText, webgpuProbe] = await Promise.all([
        fetch(`${baseUrl}PP-OCRv5_mobile_det_infer.onnx`).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status} loading PP-OCRv5 det`);
          return r.arrayBuffer();
        }),
        fetch(`${baseUrl}PP-OCRv5_mobile_rec_infer.onnx`).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status} loading PP-OCRv5 rec`);
          return r.arrayBuffer();
        }),
        fetch(`${baseUrl}ppocrv5_dict.txt`).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status} loading ppocrv5_dict`);
          return r.text();
        }),
        probeWebGpuCapability()
      ]);

      lastBackendInfo.webgpuAvailable = Boolean(webgpuProbe && webgpuProbe.available);
      lastBackendInfo.webgpuReason = (webgpuProbe && webgpuProbe.reason) || "";

      const detBytes = new Uint8Array(detBuf);
      const recBytes = new Uint8Array(recBuf);
      const detLoadStart = Date.now();
      const detSess = await createOptimizedSession(ort, detBytes, webgpuProbe, "det", baseUrl);
      const detLoadMs = Date.now() - detLoadStart;
      if (typeof console !== "undefined" && console.info) {
        console.info(`[VietLens][PERF] load_det: ${detLoadMs}ms, provider=${getSessionProvider("det")}`);
      }
      const recLoadStart = Date.now();
      const recSess = await createOptimizedSession(ort, recBytes, webgpuProbe, "rec", baseUrl);
      const recLoadMs = Date.now() - recLoadStart;
      if (typeof console !== "undefined" && console.info) {
        console.info(`[VietLens][PERF] load_rec: ${recLoadMs}ms, provider=${getSessionProvider("rec")}`);
      }

      const dict = dictText.split(/\r?\n/);
      if (dict.length > 0 && dict[dict.length - 1] === "") {
        dict[dict.length - 1] = " ";
      } else {
        dict.push(" ");
      }

      const coreObj = {
        detSess,
        recSess,
        yoloSess: null,
        dict,
        ort,
        baseUrl,
        modelBytes: { det: detBytes, rec: recBytes, yolo: yoloBytesCache },
        preferWebGpu: !forceWasmFallback && Boolean(webgpuProbe && webgpuProbe.available),
        webgpuProbe
      };
      activeCoreRef = coreObj;
      return coreObj;
    })().catch((err) => {
      sessionsPromise = null;
      recordLastError("ensureCoreSessions", err);
      const msg = err && err.message ? err.message : String(err || "");
      if (/HTTP 404|Failed to fetch|ERR_FILE_NOT_FOUND|loading PP-OCRv5|not found/i.test(msg)) {
        coreUnavailableError = err instanceof Error ? err : new Error(msg);
      }
      throw err;
    });

    return sessionsPromise;
  }

  async function ensureYoloSession(options) {
    if (yoloUnavailableError) throw yoloUnavailableError;
    if (yoloPromise) return yoloPromise;
    const core = await ensureCoreSessions(options);
    yoloPromise = (async () => {
      const yoloBuf = await fetch(`${core.baseUrl}manga109_segmentation_bubble_1024.onnx`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading manga109 YOLO bubble model`);
        return r.arrayBuffer();
      });
      yoloBytesCache = new Uint8Array(yoloBuf);
      if (core.modelBytes) core.modelBytes.yolo = yoloBytesCache;
      const yoloSess = await createOptimizedSession(
        core.ort,
        yoloBytesCache,
        core.webgpuProbe || { available: Boolean(core.preferWebGpu), reason: core.preferWebGpu ? "ok" : "WebGPU không khả dụng" },
        "yolo-bubble",
        core.baseUrl
      );
      core.yoloSess = yoloSess;
      return yoloSess;
    })().catch((err) => {
      yoloPromise = null;
      recordLastError("ensureYoloSession", err);
      const msg = err && err.message ? err.message : String(err || "");
      if (/HTTP 404|Failed to fetch|ERR_FILE_NOT_FOUND|loading manga109|not found/i.test(msg)) {
        yoloUnavailableError = err instanceof Error ? err : new Error(msg);
      }
      throw err;
    });
    return yoloPromise;
  }

  function extractContourFromBinaryPatch(mask, pw, ph, px1, py1, protoDim, inputSize) {
    const stride = inputSize / protoDim;
    const scaleX = (stride / inputSize) * 1000;
    const scaleY = (stride / inputSize) * 1000;
    const leftEdge = [];
    const rightEdge = [];
    for (let ly = 0; ly < ph; ly++) {
      let firstX = -1;
      let lastX = -1;
      const rOff = ly * pw;
      for (let lx = 0; lx < pw; lx++) {
        if (mask[rOff + lx] === 1) {
          if (firstX < 0) firstX = px1 + lx;
          lastX = px1 + lx;
        }
      }
      if (firstX >= 0) {
        const ny = Math.round((py1 + ly) * scaleY);
        leftEdge.push([ny, Math.round(firstX * scaleX)]);
        if (lastX > firstX) rightEdge.push([ny, Math.round(lastX * scaleX)]);
      }
    }
    const contour = leftEdge.concat(rightEdge.reverse());
    if (contour.length < 6) return null;
    if (contour.length > 40) {
      const step = Math.ceil(contour.length / 40);
      const sampled = [];
      for (let i = 0; i < contour.length; i += step) sampled.push(contour[i]);
      return sampled;
    }
    return contour;
  }

  /**
   * Decodes a YOLO11n prototype mask inside rawBox and performs morphological core erosion +
   * geodesic Voronoi watershed splitting when a single instance segmentation encloses a pinched
   * double/figure-8 speech bubble with >= 2 distinct interior chambers.
   */
  function decodeYolo11ProtoRegions(rawBox, coeffs, protoData, protoDim, inputSize) {
    if (!protoData || !coeffs) return null;
    const stride = inputSize / protoDim;
    const px1 = Math.max(0, Math.floor((rawBox.cx - rawBox.w / 2) / stride));
    const px2 = Math.min(protoDim, Math.ceil((rawBox.cx + rawBox.w / 2) / stride));
    const py1 = Math.max(0, Math.floor((rawBox.cy - rawBox.h / 2) / stride));
    const py2 = Math.min(protoDim, Math.ceil((rawBox.cy + rawBox.h / 2) / stride));
    const pw = px2 - px1;
    const ph = py2 - py1;
    if (pw < 2 || ph < 2) return null;

    const planeSize = protoDim * protoDim;
    const nPx = pw * ph;
    const mask = new Uint8Array(nPx);
    let maskArea = 0;
    for (let ly = 0; ly < ph; ly++) {
      const py = py1 + ly;
      const rowOff = py * protoDim;
      const outOff = ly * pw;
      for (let lx = 0; lx < pw; lx++) {
        const pIdx = rowOff + px1 + lx;
        let logit = 0;
        for (let k = 0; k < 32; k++) {
          logit += coeffs[k] * protoData[k * planeSize + pIdx];
        }
        if (logit >= 0) {
          mask[outOff + lx] = 1;
          maskArea++;
        }
      }
    }
    if (maskArea < 6) return null;

    const scaleX = (stride / inputSize) * 1000;
    const scaleY = (stride / inputSize) * 1000;

    // Morphological circular erosion on binary proto-mask to locate separate core chambers
    const rErode = Math.max(2, Math.min(4, Math.round(Math.min(pw, ph) * 0.12)));
    const rSq = rErode * rErode;
    const eroded = new Uint8Array(nPx);
    for (let ly = rErode; ly < ph - rErode; ly++) {
      for (let lx = rErode; lx < pw - rErode; lx++) {
        if (mask[ly * pw + lx] !== 1) continue;
        let fits = true;
        for (let dy = -rErode; dy <= rErode && fits; dy++) {
          const dySq = dy * dy;
          for (let dx = -rErode; dx <= rErode; dx++) {
            if (dx * dx + dySq <= rSq && mask[(ly + dy) * pw + (lx + dx)] !== 1) {
              fits = false;
              break;
            }
          }
        }
        if (fits) eroded[ly * pw + lx] = 1;
      }
    }

    const label = new Int32Array(nPx);
    const bfsQ = new Int32Array(nPx);
    const chambers = [];
    for (let i = 0; i < nPx; i++) {
      if (eroded[i] !== 1 || label[i] !== 0) continue;
      const cid = chambers.length + 1;
      let head = 0;
      let tail = 0;
      bfsQ[tail++] = i;
      label[i] = cid;
      let minLx = pw, maxLx = -1, minLy = ph, maxLy = -1;
      while (head < tail) {
        const cur = bfsQ[head++];
        const lx = cur % pw;
        const ly = (cur / pw) | 0;
        if (lx < minLx) minLx = lx;
        if (lx > maxLx) maxLx = lx;
        if (ly < minLy) minLy = ly;
        if (ly > maxLy) maxLy = ly;
        if (lx > 0 && eroded[cur - 1] === 1 && label[cur - 1] === 0) { label[cur - 1] = cid; bfsQ[tail++] = cur - 1; }
        if (lx + 1 < pw && eroded[cur + 1] === 1 && label[cur + 1] === 0) { label[cur + 1] = cid; bfsQ[tail++] = cur + 1; }
        if (ly > 0 && eroded[cur - pw] === 1 && label[cur - pw] === 0) { label[cur - pw] = cid; bfsQ[tail++] = cur - pw; }
        if (ly + 1 < ph && eroded[cur + pw] === 1 && label[cur + pw] === 0) { label[cur + pw] = cid; bfsQ[tail++] = cur + pw; }
      }
      if (tail >= Math.max(4, Math.round(maskArea * 0.04))) {
        chambers.push({ id: cid, coreArea: tail, minLx, maxLx, minLy, maxLy });
      }
    }

    if (chambers.length >= 2) {
      // Multi-source geodesic BFS watershed inside mask === 1 so pinched figure-8 bubbles split cleanly at the waist
      const validIds = new Set(chambers.map((c) => c.id));
      const owner = new Int32Array(nPx);
      const q = new Int32Array(nPx);
      let qh = 0;
      let qt = 0;
      for (let i = 0; i < nPx; i++) {
        if (validIds.has(label[i])) {
          owner[i] = label[i];
          q[qt++] = i;
        }
      }
      while (qh < qt) {
        const cur = q[qh++];
        const cid = owner[cur];
        const lx = cur % pw;
        const ly = (cur / pw) | 0;
        if (lx > 0 && mask[cur - 1] === 1 && owner[cur - 1] === 0) { owner[cur - 1] = cid; q[qt++] = cur - 1; }
        if (lx + 1 < pw && mask[cur + 1] === 1 && owner[cur + 1] === 0) { owner[cur + 1] = cid; q[qt++] = cur + 1; }
        if (ly > 0 && mask[cur - pw] === 1 && owner[cur - pw] === 0) { owner[cur - pw] = cid; q[qt++] = cur - pw; }
        if (ly + 1 < ph && mask[cur + pw] === 1 && owner[cur + pw] === 0) { owner[cur + pw] = cid; q[qt++] = cur + pw; }
      }

      const subRegions = [];
      for (let c = 0; c < chambers.length; c++) {
        const cid = chambers[c].id;
        const subMask = new Uint8Array(nPx);
        let cMinX = pw, cMaxX = -1, cMinY = ph, cMaxY = -1, cArea = 0;
        for (let ly = 0; ly < ph; ly++) {
          const rOff = ly * pw;
          for (let lx = 0; lx < pw; lx++) {
            if (owner[rOff + lx] === cid) {
              subMask[rOff + lx] = 1;
              cArea++;
              if (lx < cMinX) cMinX = lx;
              if (lx > cMaxX) cMaxX = lx;
              if (ly < cMinY) cMinY = ly;
              if (ly > cMaxY) cMaxY = ly;
            }
          }
        }
        if (cArea >= Math.max(8, Math.round(maskArea * 0.10)) && cMaxX > cMinX && cMaxY > cMinY) {
          const ny1 = Math.max(0, Math.round((py1 + cMinY) * scaleY));
          const nx1 = Math.max(0, Math.round((px1 + cMinX) * scaleX));
          const ny2 = Math.min(1000, Math.round((py1 + cMaxY + 1) * scaleY));
          const nx2 = Math.min(1000, Math.round((px1 + cMaxX + 1) * scaleX));
          if (ny2 - ny1 >= 14 && nx2 - nx1 >= 14) {
            subRegions.push({
              bbox: [ny1, nx1, ny2, nx2],
              contour: extractContourFromBinaryPatch(subMask, pw, ph, px1, py1, protoDim, inputSize)
            });
          }
        }
      }
      if (subRegions.length >= 2) {
        return subRegions;
      }
    }

    const singleContour = extractContourFromBinaryPatch(mask, pw, ph, px1, py1, protoDim, inputSize);
    return singleContour ? [{ bbox: null, contour: singleContour }] : null;
  }

  /**
   * Runs YOLO11n Manga109 speech bubble instance segmentation on a canvas.
   * Returns normalized [0..1000] bubble objects matching VietLens MangaUtils format.
   */
  async function detectYoloBubbles(sourceCanvas, origW, origH, options) {
    const core = await ensureCoreSessions(options);
    const inputSize = 1024;
    const scoreThresh = (options && options.scoreThreshold) || 0.30;
    const iouThresh = (options && options.iouThreshold) || 0.45;

    const yCanvas = makeCanvas(inputSize, inputSize);
    const yCtx = yCanvas.getContext("2d", { willReadFrequently: true });
    yCtx.imageSmoothingEnabled = true;
    yCtx.imageSmoothingQuality = "high";
    yCtx.drawImage(sourceCanvas, 0, 0, origW, origH, 0, 0, inputSize, inputSize);
    const yPx = yCtx.getImageData(0, 0, inputSize, inputSize).data;

    const planeSize = inputSize * inputSize;
    const yArr = new Float32Array(3 * planeSize);
    for (let i = 0; i < planeSize; i++) {
      const o = i * 4;
      yArr[i] = yPx[o] / 255;
      yArr[planeSize + i] = yPx[o + 1] / 255;
      yArr[planeSize * 2 + i] = yPx[o + 2] / 255;
    }

    let yoloSess = await ensureYoloSession(options);
    core.yoloSess = yoloSess;
    const bubbles = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const provider = getSessionProvider("yolo-bubble");
      const t0 = Date.now();
      let yIn = null;
      let yOut = null;
      try {
        yIn = new core.ort.Tensor("float32", yArr, [1, 3, inputSize, inputSize]);
        yOut = await yoloSess.run({ [yoloSess.inputNames[0]]: yIn });
        const vals = Object.values(yOut);
        const output0 = vals[0];
        const output1 = vals[1];
        const numAnchors = output0.dims[2];
        const data = await readTensorData(output0);

        // Guard against WebGPU returning NaN/Infinity in YOLO detection tensor
        let hasNaN = false;
        const sampleStep = Math.max(1, Math.floor(data.length / 2048));
        for (let k = 0; k < data.length; k += sampleStep) {
          if (!Number.isFinite(data[k])) {
            hasNaN = true;
            break;
          }
        }
        if (attempt === 0 && provider === "webgpu" && hasNaN && yoloBytesCache) {
          const reason = "yolo output chứa NaN trên WebGPU";
          recordLastError("yolo-bubble", new Error(reason));
          yoloSess = await recreateSessionOnWasm(core, "yolo-bubble", reason, yoloSess);
          continue;
        }

        const scaleX = origW / inputSize;
        const scaleY = origH / inputSize;

        const candidates = [];
        for (let a = 0; a < numAnchors; a++) {
          const score = data[4 * numAnchors + a];
          if (score >= scoreThresh) {
            const cx = data[0 * numAnchors + a];
            const cy = data[1 * numAnchors + a];
            const bw = data[2 * numAnchors + a];
            const bh = data[3 * numAnchors + a];
            const x1 = Math.max(0, Math.round((cx - bw / 2) * scaleX));
            const y1 = Math.max(0, Math.round((cy - bh / 2) * scaleY));
            const pxW = Math.min(origW - x1, Math.round(bw * scaleX));
            const pxH = Math.min(origH - y1, Math.round(bh * scaleY));
            if (pxW > 12 && pxH > 12) {
              const coeffs = new Float32Array(32);
              for (let k = 0; k < 32; k++) {
                coeffs[k] = data[(5 + k) * numAnchors + a];
              }
              candidates.push({
                x: x1,
                y: y1,
                w: pxW,
                h: pxH,
                score,
                rawBox: { cx, cy, w: bw, h: bh },
                coeffs
              });
            }
          }
        }
        candidates.sort((a, b) => b.score - a.score);

        const protoData = output1
          ? await readTensorData(output1).catch((protoErr) => {
              if (typeof console !== "undefined" && console.warn) {
                console.warn("[VietLens][OCR] yolo proto read failed:", protoErr && protoErr.message ? protoErr.message : protoErr);
              }
              return null;
            })
          : null;
        const protoDim = output1 && output1.dims ? output1.dims[2] : 256;
        const selected = [];

        for (let i = 0; i < candidates.length; i++) {
          const b = candidates[i];
          let keep = true;
          for (let s = 0; s < selected.length; s++) {
            const sel = selected[s];
            const ix = Math.min(b.x + b.w, sel.x + sel.w) - Math.max(b.x, sel.x);
            const iy = Math.min(b.y + b.h, sel.y + sel.h) - Math.max(b.y, sel.y);
            if (ix > 0 && iy > 0) {
              const inter = ix * iy;
              const union = b.w * b.h + sel.w * sel.h - inter;
              if (inter / Math.max(1, union) >= iouThresh) {
                keep = false;
                break;
              }
            }
          }
          if (!keep) continue;
          selected.push(b);

          const ny1 = Math.round((b.y / origH) * 1000);
          const nx1 = Math.round((b.x / origW) * 1000);
          const ny2 = Math.round(((b.y + b.h) / origH) * 1000);
          const nx2 = Math.round(((b.x + b.w) / origW) * 1000);
          const regions = protoData
            ? decodeYolo11ProtoRegions(b.rawBox, b.coeffs, protoData, protoDim, inputSize)
            : null;

          if (regions && regions.length >= 2) {
            for (let r = 0; r < regions.length; r++) {
              const reg = regions[r];
              bubbles.push({
                bbox: reg.bbox || [ny1, nx1, ny2, nx2],
                contour: reg.contour || undefined,
                boxType: "bubble",
                score: Math.round(b.score * 1000) / 1000,
                isDark: false,
                fromYolo: true,
                splitFromConjoined: true
              });
            }
          } else {
            const singleContour = regions && regions[0] ? regions[0].contour : null;
            bubbles.push({
              bbox: [ny1, nx1, ny2, nx2],
              contour: singleContour || undefined,
              boxType: "bubble",
              score: Math.round(b.score * 1000) / 1000,
              isDark: false,
              fromYolo: true
            });
          }
        }
        const elapsed = Date.now() - t0;
        lastRunStats.yoloProvider = provider;
        lastRunStats.yoloMs = elapsed;
        lastRunStats.yoloBubbles = bubbles.length;
        lastRunStats.updatedAt = new Date().toISOString();
        if (typeof console !== "undefined" && console.info) {
          console.info(`[VietLens][OCR] yolo done: provider=${provider}, ${elapsed}ms, hasNaN=${hasNaN}, bubbles=${bubbles.length}`);
          console.info(`[VietLens][PERF] yolo: ${elapsed}ms, provider=${provider}, bubbles=${bubbles.length}`);
        }
        return bubbles;
      } catch (err) {
        recordLastError("yolo-bubble", err);
        const msg = err && err.message ? err.message : String(err || "unknown yolo error");
        if (attempt === 0 && provider === "webgpu" && yoloBytesCache) {
          if (typeof console !== "undefined" && console.error) {
            console.error("[VietLens][OCR] yolo.run() lỗi trên WebGPU, thử lại bằng WASM:", err);
          }
          yoloSess = await recreateSessionOnWasm(core, "yolo-bubble", `yolo.run() lỗi: ${msg}`, yoloSess);
          continue;
        }
        if (typeof console !== "undefined" && console.error) {
          console.error(`[VietLens][OCR] yolo.run() thất bại (provider=${provider}):`, err);
        }
        throw err;
      } finally {
        try { if (yIn && yIn.dispose) yIn.dispose(); } catch {}
        if (yOut) {
          const vals = Object.values(yOut);
          for (let i = 0; i < vals.length; i++) {
            try { if (vals[i] && vals[i].dispose) vals[i].dispose(); } catch {}
          }
        }
      }
    }
    return bubbles;
  }

  function extractDbPolygonsFromProb(probMap, mw, mh, origW, origH, resizeRatio, thresh = 0.24, boxThresh = 0.28, unclipRatio = 1.75) {
    const total = mw * mh;
    const bin = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      bin[i] = probMap[i] >= thresh ? 1 : 0;
    }
    const vis = new Uint8Array(total);
    const queue = new Int32Array(total);
    const boxes = [];

    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        const sIdx = y * mw + x;
        if (!bin[sIdx] || vis[sIdx]) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = sIdx;
        vis[sIdx] = 1;
        let minX = x, maxX = x, minY = y, maxY = y;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % mw;
          const cy = (cur / mw) | 0;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          if (cx > 0 && bin[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; queue[tail++] = cur - 1; }
          if (cx + 1 < mw && bin[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; queue[tail++] = cur + 1; }
          if (cy > 0 && bin[cur - mw] && !vis[cur - mw]) { vis[cur - mw] = 1; queue[tail++] = cur - mw; }
          if (cy + 1 < mh && bin[cur + mw] && !vis[cur + mw]) { vis[cur + mw] = 1; queue[tail++] = cur + mw; }
        }

        if (tail < 8) continue;
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (Math.min(bw, bh) < 3) continue;

        let meanRect = 0;
        let rCnt = 0;
        for (let ry = minY; ry <= maxY; ry++) {
          const rOff = ry * mw;
          for (let rx = minX; rx <= maxX; rx++) {
            meanRect += probMap[rOff + rx];
            rCnt++;
          }
        }
        const rectScore = rCnt > 0 ? meanRect / rCnt : 0;
        const isVertCol = bh >= bw * 1.25 && bh / resizeRatio >= 36;
        if (rectScore < (isVertCol ? 0.19 : boxThresh)) continue;

        const area = bw * bh;
        const perim = 2 * (bw + bh);
        const offset = (area * unclipRatio) / Math.max(1, perim);
        const vertExtraPad = isVertCol ? Math.max(2, bw * 0.28) : 0;
        const ox1 = Math.max(0, Math.round((minX - offset) / resizeRatio));
        const oy1 = Math.max(0, Math.round((minY - offset - vertExtraPad) / resizeRatio));
        const ox2 = Math.min(origW, Math.round((maxX + 1 + offset) / resizeRatio));
        const oy2 = Math.min(origH, Math.round((maxY + 1 + offset + vertExtraPad) / resizeRatio));
        if (ox2 - ox1 >= 6 && oy2 - oy1 >= 6) {
          boxes.push({
            x1: ox1,
            y1: oy1,
            x2: ox2,
            y2: oy2,
            score: Math.round(rectScore * 1000) / 1000,
            isVert: oy2 - oy1 >= (ox2 - ox1) * VERTICAL_CROP_ASPECT
          });
        }
      }
    }
    return boxes;
  }

  function findCropRowBands(cropCanvas) {
    const w = cropCanvas.width;
    const h = cropCanvas.height;
    const ctx = cropCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx || w < 4 || h < CROP_BAND_MIN_HEIGHT_PX * 2) return [{ y: 0, h }];
    const px = ctx.getImageData(0, 0, w, h).data;
    const hasInk = new Uint8Array(h);
    for (let y = 0; y < h; y++) {
      const rOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = rOff + x * 4;
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        if (lum < CROP_BAND_INK_MAX_LUM) {
          hasInk[y] = 1;
          break;
        }
      }
    }
    const bands = [];
    let start = -1;
    let gap = 0;
    for (let y = 0; y < h; y++) {
      if (hasInk[y]) {
        if (start === -1) start = y;
        gap = 0;
      } else if (start !== -1) {
        gap++;
        if (gap >= CROP_BAND_GAP_MIN_PX) {
          const bh = y - gap - start + 1;
          if (bh >= CROP_BAND_MIN_HEIGHT_PX) bands.push({ y: start, h: bh });
          start = -1;
          gap = 0;
        }
      }
    }
    if (start !== -1) {
      const bh = h - start;
      if (bh >= CROP_BAND_MIN_HEIGHT_PX) bands.push({ y: start, h: bh });
    }
    return bands.length >= 2 ? bands : [{ y: 0, h }];
  }

  function decodeCtc(tensor, dict, dataOverride) {
    const seqLen = tensor.dims[1];
    const numClasses = tensor.dims[2];
    if (!dataOverride && tensor && tensor.location === "gpu-buffer") {
      throw new Error("decodeCtc requires awaited readTensorData(tensor) for GPU-resident tensors");
    }
    const data = dataOverride || tensor.data;
    let text = "";
    let prevIdx = 0;
    let scoreSum = 0;
    let scoreCnt = 0;
    let hasNaN = false;
    for (let t = 0; t < seqLen; t++) {
      const base = t * numClasses;
      let bestIdx = 0;
      let bestVal = -Infinity;
      for (let c = 0; c < numClasses; c++) {
        const val = data[base + c];
        if (!Number.isFinite(val)) {
          hasNaN = true;
          continue;
        }
        if (val > bestVal) {
          bestVal = val;
          bestIdx = c;
        }
      }
      if (bestIdx !== 0 && bestIdx !== prevIdx) {
        const ch = dict[bestIdx - 1] !== undefined ? dict[bestIdx - 1] : "";
        if (ch) {
          text += ch;
          scoreSum += bestVal;
          scoreCnt++;
        }
      }
      prevIdx = bestIdx;
    }
    return {
      text: text.trim(),
      score: scoreCnt > 0 ? Math.round((scoreSum / scoreCnt) * 1000) / 1000 : 0,
      hasNaN
    };
  }

  function lanczos3Kernel(x) {
    if (x <= -3 || x >= 3) return 0;
    if (x === 0) return 1;
    const px = Math.PI * x;
    return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
  }

  function resampleLanczos3Rgba(srcData, srcW, srcH, dstW, dstH) {
    const scaleX = dstW / srcW;
    const scaleY = dstH / srcH;
    const supX = scaleX < 1 ? 3 / scaleX : 3;
    const supY = scaleY < 1 ? 3 / scaleY : 3;
    const horiz = new Float32Array(dstW * srcH * 4);
    for (let dx = 0; dx < dstW; dx++) {
      const cx = (dx + 0.5) / scaleX - 0.5;
      const xStart = Math.max(0, Math.floor(cx - supX));
      const xEnd = Math.min(srcW - 1, Math.ceil(cx + supX));
      const wCount = xEnd - xStart + 1;
      const weights = new Float32Array(wCount);
      let wSum = 0;
      for (let i = 0; i < wCount; i++) {
        const w = lanczos3Kernel((xStart + i - cx) * (scaleX < 1 ? scaleX : 1));
        weights[i] = w;
        wSum += w;
      }
      if (wSum !== 0) {
        for (let i = 0; i < wCount; i++) weights[i] /= wSum;
      }
      for (let sy = 0; sy < srcH; sy++) {
        let r = 0, g = 0, b = 0, a = 0;
        const rowOff = sy * srcW;
        for (let i = 0; i < wCount; i++) {
          const sOff = (rowOff + xStart + i) * 4;
          const wt = weights[i];
          r += srcData[sOff] * wt;
          g += srcData[sOff + 1] * wt;
          b += srcData[sOff + 2] * wt;
          a += srcData[sOff + 3] * wt;
        }
        const hOff = (sy * dstW + dx) * 4;
        horiz[hOff] = r; horiz[hOff + 1] = g; horiz[hOff + 2] = b; horiz[hOff + 3] = a;
      }
    }
    const out = new Uint8ClampedArray(dstW * dstH * 4);
    for (let dy = 0; dy < dstH; dy++) {
      const cy = (dy + 0.5) / scaleY - 0.5;
      const yStart = Math.max(0, Math.floor(cy - supY));
      const yEnd = Math.min(srcH - 1, Math.ceil(cy + supY));
      const wCount = yEnd - yStart + 1;
      const weights = new Float32Array(wCount);
      let wSum = 0;
      for (let i = 0; i < wCount; i++) {
        const w = lanczos3Kernel((yStart + i - cy) * (scaleY < 1 ? scaleY : 1));
        weights[i] = w;
        wSum += w;
      }
      if (wSum !== 0) {
        for (let i = 0; i < wCount; i++) weights[i] /= wSum;
      }
      for (let dx = 0; dx < dstW; dx++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let i = 0; i < wCount; i++) {
          const hOff = ((yStart + i) * dstW + dx) * 4;
          const wt = weights[i];
          r += horiz[hOff] * wt;
          g += horiz[hOff + 1] * wt;
          b += horiz[hOff + 2] * wt;
          a += horiz[hOff + 3] * wt;
        }
        const oOff = (dy * dstW + dx) * 4;
        out[oOff] = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
        out[oOff + 1] = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
        out[oOff + 2] = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
        out[oOff + 3] = a < 0 ? 0 : a > 255 ? 255 : Math.round(a);
      }
    }
    return out;
  }

  async function detectBoxesOnCanvas(core, canvas, w, h, maxSideLen) {
    const maxSide = maxSideLen || DETECTION_MAX_SIDE;
    const ratio = Math.max(w, h) > maxSide ? maxSide / Math.max(w, h) : 1;
    const rw = Math.max(1, Math.round(w * ratio));
    const rh = Math.max(1, Math.round(h * ratio));
    const pw = Math.max(DET_PAD_STEP, Math.ceil(rw / DET_PAD_STEP) * DET_PAD_STEP);
    const ph = Math.max(DET_PAD_STEP, Math.ceil(rh / DET_PAD_STEP) * DET_PAD_STEP);

    const dCanvas = makeCanvas(pw, ph);
    const dCtx = dCanvas.getContext("2d", { willReadFrequently: true });
    dCtx.fillStyle = "#ffffff";
    dCtx.fillRect(0, 0, pw, ph);
    if (ratio < 0.99) {
      const sCtx = canvas.getContext("2d", { willReadFrequently: true });
      const sImg = sCtx.getImageData(0, 0, w, h);
      const rsData = resampleLanczos3Rgba(sImg.data, w, h, rw, rh);
      dCtx.putImageData(new ImageData(rsData, rw, rh), 0, 0);
    } else {
      dCtx.drawImage(canvas, 0, 0, w, h, 0, 0, rw, rh);
    }

    const dPx = dCtx.getImageData(0, 0, pw, ph).data;
    const pSz = pw * ph;
    const dArr = new Float32Array(3 * pSz);
    for (let i = 0; i < pSz; i++) {
      const o = i * 4;
      dArr[i] = (dPx[o + 2] / 255 - 0.485) / 0.229;
      dArr[pSz + i] = (dPx[o + 1] / 255 - 0.456) / 0.224;
      dArr[pSz * 2 + i] = (dPx[o] / 255 - 0.406) / 0.225;
    }

    const hasContrast = sampleCanvasHasContrast(dPx, pSz);
    for (let attempt = 0; attempt < 2; attempt++) {
      const provider = getSessionProvider("det");
      const t0 = Date.now();
      let dIn = null;
      let dOut = null;
      const usedDetSess = core.detSess;
      try {
        dIn = new core.ort.Tensor("float32", dArr, [1, 3, ph, pw]);
        dOut = await usedDetSess.run({ [usedDetSess.inputNames[0]]: dIn });
        const detTensor = Object.values(dOut)[0];
        const probMap = await readTensorData(detTensor);
        const stats = computeProbMapStats(probMap);
        const boxes = stats.hasNaN ? [] : extractDbPolygonsFromProb(probMap, pw, ph, w, h, ratio);
        const elapsed = Date.now() - t0;
        lastRunStats.imgSize = `${w}x${h}`;
        lastRunStats.detProvider = provider;
        lastRunStats.detMs = elapsed;
        lastRunStats.detBoxes = boxes.length;
        lastRunStats.probMin = stats.min;
        lastRunStats.probMax = stats.max;
        lastRunStats.hasNaN = stats.hasNaN;
        lastRunStats.updatedAt = new Date().toISOString();
        if (typeof console !== "undefined" && console.info) {
          console.info(
            `[VietLens][OCR] det done: img=${w}x${h} (pad=${pw}x${ph}), provider=${provider}, ${elapsed}ms, prob=[${stats.min}, ${stats.max}], hasNaN=${stats.hasNaN}, boxes=${boxes.length}`
          );
          console.info(
            `[VietLens][PERF] det_run: ${elapsed}ms, shape=[1,3,${ph},${pw}], provider=${provider}, boxes=${boxes.length}`
          );
        }
        const badWebGpuOutput =
          attempt === 0 &&
          provider === "webgpu" &&
          (stats.hasNaN || (!stats.hasNonZero && hasContrast));
        if (badWebGpuOutput) {
          const reason = stats.hasNaN
            ? "det output chứa NaN trên WebGPU"
            : "det output toàn 0 bất thường trên ảnh có nội dung (WebGPU)";
          recordLastError("det", new Error(reason));
          await recreateSessionOnWasm(core, "det", reason, usedDetSess);
          continue;
        }
        return boxes;
      } catch (err) {
        recordLastError("det", err);
        const msg = err && err.message ? err.message : String(err || "unknown det error");
        if (attempt === 0 && provider === "webgpu" && core.modelBytes && core.modelBytes.det) {
          if (typeof console !== "undefined" && console.error) {
            console.error(`[VietLens][OCR] det.run() lỗi trên WebGPU, thử lại bằng WASM:`, err);
          }
          await recreateSessionOnWasm(core, "det", `det.run() lỗi: ${msg}`, usedDetSess);
          continue;
        }
        if (typeof console !== "undefined" && console.error) {
          console.error(`[VietLens][OCR] det.run() thất bại (provider=${provider}):`, err);
        }
        throw err;
      } finally {
        try { if (dIn && dIn.dispose) dIn.dispose(); } catch {}
        if (dOut) {
          const vals = Object.values(dOut);
          for (let i = 0; i < vals.length; i++) {
            try { if (vals[i] && vals[i].dispose) vals[i].dispose(); } catch {}
          }
        }
      }
    }
    return [];
  }

  async function recognizeSingleBox(core, sourceCanvas, tb) {
    const cw = Math.max(1, tb.x2 - tb.x1);
    const ch = Math.max(1, tb.y2 - tb.y1);
    const crop = makeCanvas(tb.isVert ? ch : cw, tb.isVert ? cw : ch);
    const cCtx = crop.getContext("2d", { willReadFrequently: true });
    if (tb.isVert) {
      cCtx.translate(0, cw);
      cCtx.rotate(-Math.PI / 2);
      cCtx.drawImage(sourceCanvas, tb.x1, tb.y1, cw, ch, 0, 0, cw, ch);
    } else {
      cCtx.drawImage(sourceCanvas, tb.x1, tb.y1, cw, ch, 0, 0, cw, ch);
    }

    const bands = findCropRowBands(crop);
    let fullTxt = "";
    let sumScore = 0;
    let validBands = 0;

    for (let b = 0; b < bands.length; b++) {
      const band = bands[b];
      const rawTw = Math.min(2048, Math.max(8, Math.round(48 * (crop.width / Math.max(1, band.h)))));
      const tw = pickRecWidthBucket(rawTw);
      const rc = makeCanvas(tw, 48);
      const rCtx = rc.getContext("2d", { willReadFrequently: true });
      rCtx.fillStyle = "#ffffff";
      rCtx.fillRect(0, 0, tw, 48);
      rCtx.imageSmoothingEnabled = true;
      rCtx.imageSmoothingQuality = "high";
      rCtx.drawImage(crop, 0, band.y, crop.width, band.h, 0, 0, rawTw, 48);
      const rPx = rCtx.getImageData(0, 0, tw, 48).data;
      const rSz = 48 * tw;
      const rArr = new Float32Array(3 * rSz);
      for (let i = 0; i < rSz; i++) {
        const o = i * 4;
        rArr[i] = (rPx[o + 2] / 255 - 0.5) / 0.5;
        rArr[rSz + i] = (rPx[o + 1] / 255 - 0.5) / 0.5;
        rArr[rSz * 2 + i] = (rPx[o] / 255 - 0.5) / 0.5;
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const provider = getSessionProvider("rec");
        let rIn = null;
        let rOut = null;
        const usedRecSess = core.recSess;
        try {
          rIn = new core.ort.Tensor("float32", rArr, [1, 3, 48, tw]);
          rOut = await usedRecSess.run({ [usedRecSess.inputNames[0]]: rIn });
          const recTensor = Object.values(rOut)[0];
          const recData = await readTensorData(recTensor);
          const dec = decodeCtc(recTensor, core.dict, recData);
          if (attempt === 0 && provider === "webgpu" && dec.hasNaN && core.modelBytes && core.modelBytes.rec) {
            const reason = "rec output chứa NaN trên WebGPU";
            recordLastError("rec", new Error(reason));
            await recreateSessionOnWasm(core, "rec", reason, usedRecSess);
            continue;
          }
          if (dec.text) {
            fullTxt += dec.text;
            sumScore += dec.score;
            validBands++;
          }
          break;
        } catch (err) {
          recordLastError("rec", err);
          const msg = err && err.message ? err.message : String(err || "unknown rec error");
          if (attempt === 0 && provider === "webgpu" && core.modelBytes && core.modelBytes.rec) {
            if (typeof console !== "undefined" && console.error) {
              console.error(`[VietLens][OCR] rec.run() lỗi trên WebGPU, thử lại bằng WASM:`, err);
            }
            await recreateSessionOnWasm(core, "rec", `rec.run() lỗi: ${msg}`, usedRecSess);
            continue;
          }
          if (typeof console !== "undefined" && console.error) {
            console.error(`[VietLens][OCR] rec.run() thất bại (provider=${provider}):`, err);
          }
          throw err;
        } finally {
          try { if (rIn && rIn.dispose) rIn.dispose(); } catch {}
          if (rOut) {
            const vals = Object.values(rOut);
            for (let i = 0; i < vals.length; i++) {
              try { if (vals[i] && vals[i].dispose) vals[i].dispose(); } catch {}
            }
          }
        }
      }
    }

    if (!fullTxt) return null;
    return {
      text: fullTxt,
      mean: validBands > 0 ? Math.round((sumScore / validBands) * 1000) / 1000 : 0,
      box: [
        [tb.x1, tb.y1],
        [tb.x2, tb.y1],
        [tb.x2, tb.y2],
        [tb.x1, tb.y2]
      ]
    };
  }

  /**
   * Runs PP-OCRv5 (det + vertical-aware rec) on a canvas, returning esearch-compatible
   * { src: [{ text, mean, box: [[x1,y1],...] }] } items in original pixel coordinates.
   */
  async function runPpocrV5OnCanvas(sourceCanvas, options) {
    const core = await ensureCoreSessions(options);
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const isTallStrip = h > 2600 && h / Math.max(1, w) > 2.0;

    if (!isTallStrip) {
      const detBoxes = await detectBoxesOnCanvas(core, sourceCanvas, w, h, (options && options.maxSide) || DETECTION_MAX_SIDE);
      const recStart = Date.now();
      const src = [];
      for (let i = 0; i < detBoxes.length; i++) {
        const res = await recognizeSingleBox(core, sourceCanvas, detBoxes[i]);
        if (res) src.push(res);
      }
      const recMs = Date.now() - recStart;
      lastRunStats.recProvider = getSessionProvider("rec");
      lastRunStats.recMs = recMs;
      lastRunStats.recCount = detBoxes.length;
      lastRunStats.readLines = src.length;
      lastRunStats.updatedAt = new Date().toISOString();
      if (typeof console !== "undefined" && console.info) {
        console.info(
          `[VietLens][OCR] rec done: provider=${getSessionProvider("rec")}, detBoxes=${detBoxes.length}, readLines=${src.length}, ${recMs}ms, sample=${JSON.stringify(src.slice(0, 2).map((x) => x.text))}`
        );
        console.info(
          `[VietLens][PERF] rec_total: ${recMs}ms, rec_count=${detBoxes.length}, read_lines=${src.length}, provider=${getSessionProvider("rec")}`
        );
      }
      return { src };
    }

    // 1D sliding-window vertical tiling for tall webtoon strips (1500px slice, 320px overlap)
    const sliceH = 1500;
    const overlap = 320;
    const step = sliceH - overlap;
    const allItems = [];
    let totalRecCount = 0;
    let totalRecMs = 0;

    for (let sy = 0; sy < h; sy += step) {
      const sh = Math.min(sliceH, h - sy);
      const tileCanvas = makeCanvas(w, sh);
      tileCanvas.getContext("2d", { willReadFrequently: true }).drawImage(sourceCanvas, 0, sy, w, sh, 0, 0, w, sh);
      const detBoxes = await detectBoxesOnCanvas(core, tileCanvas, w, sh, DETECTION_MAX_SIDE);
      const tileRecStart = Date.now();
      totalRecCount += detBoxes.length;
      for (let i = 0; i < detBoxes.length; i++) {
        const res = await recognizeSingleBox(core, tileCanvas, detBoxes[i]);
        if (!res) continue;
        // Remap Y coordinates back to full strip
        const fullBox = res.box.map((pt) => [pt[0], pt[1] + sy]);
        const ny1 = fullBox[0][1], nx1 = fullBox[0][0], ny2 = fullBox[2][1], nx2 = fullBox[2][0];
        let dup = false;
        for (let k = 0; k < allItems.length; k++) {
          const eb = allItems[k].box;
          const ix = Math.max(0, Math.min(nx2, eb[2][0]) - Math.max(nx1, eb[0][0]));
          const iy = Math.max(0, Math.min(ny2, eb[2][1]) - Math.max(ny1, eb[0][1]));
          const inter = ix * iy;
          const areaA = Math.max(1, (nx2 - nx1) * (ny2 - ny1));
          const areaB = Math.max(1, (eb[2][0] - eb[0][0]) * (eb[2][1] - eb[0][1]));
          if (inter / Math.max(1, areaA + areaB - inter) >= 0.45) {
            if (res.mean > allItems[k].mean) {
              allItems[k] = { text: res.text, mean: res.mean, box: fullBox };
            }
            dup = true;
            break;
          }
        }
        if (!dup) {
          allItems.push({ text: res.text, mean: res.mean, box: fullBox });
        }
      }
      totalRecMs += Date.now() - tileRecStart;
      if (sy + sh >= h) break;
    }

    lastRunStats.recProvider = getSessionProvider("rec");
    lastRunStats.recMs = totalRecMs;
    lastRunStats.recCount = totalRecCount;
    lastRunStats.readLines = allItems.length;
    lastRunStats.updatedAt = new Date().toISOString();
    if (typeof console !== "undefined" && console.info) {
      console.info(
        `[VietLens][OCR] rec done (tall-strip): provider=${getSessionProvider("rec")}, img=${w}x${h}, readLines=${allItems.length}, sample=${JSON.stringify(allItems.slice(0, 2).map((x) => x.text))}`
      );
      console.info(
        `[VietLens][PERF] rec_total: ${totalRecMs}ms, rec_count=${totalRecCount}, read_lines=${allItems.length}, provider=${getSessionProvider("rec")}`
      );
    }
    return { src: allItems };
  }

  /**
   * Runs detection-only via PP-OCRv5 DBNet (for English / Tesseract hybrid fallback).
   */
  async function runPpocrV5DetOnly(sourceCanvas, options) {
    const core = await ensureCoreSessions(options);
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const detBoxes = await detectBoxesOnCanvas(core, sourceCanvas, w, h, (options && options.maxSide) || DETECTION_MAX_SIDE);
    return detBoxes.map((tb) => ({
      box: [
        [tb.x1, tb.y1],
        [tb.x2, tb.y1],
        [tb.x2, tb.y2],
        [tb.x1, tb.y2]
      ]
    }));
  }

  /**
   * Merges YOLO11n manga bubble segmentations with heuristic detections
   * (preserving heuristic dark gradient cards and missed bubbles).
   */
  function mergeYoloAndHeuristicBubbles(yoloBubbles, heuristicBubbles) {
    const out = Array.isArray(yoloBubbles) ? yoloBubbles.slice() : [];
    const heur = Array.isArray(heuristicBubbles) ? heuristicBubbles : [];
    for (let i = 0; i < heur.length; i++) {
      const hb = heur[i];
      if (!hb || !Array.isArray(hb.bbox)) continue;
      if (hb.isDark) {
        out.push(hb);
        continue;
      }
      const ha = Math.max(1, (hb.bbox[2] - hb.bbox[0]) * (hb.bbox[3] - hb.bbox[1]));
      const hCy = (hb.bbox[0] + hb.bbox[2]) / 2;
      const hCx = (hb.bbox[1] + hb.bbox[3]) / 2;
      let covered = false;
      for (let j = 0; j < out.length; j++) {
        const yb = out[j].bbox;
        if (hCy >= yb[0] && hCy <= yb[2] && hCx >= yb[1] && hCx <= yb[3]) {
          covered = true;
          break;
        }
        const ix = Math.max(0, Math.min(hb.bbox[3], yb[3]) - Math.max(hb.bbox[1], yb[1]));
        const iy = Math.max(0, Math.min(hb.bbox[2], yb[2]) - Math.max(hb.bbox[0], yb[0]));
        const inter = ix * iy;
        if (inter > 0) {
          const ya = Math.max(1, (yb[2] - yb[0]) * (yb[3] - yb[1]));
          if (inter / Math.min(ha, ya) >= 0.30 || inter / Math.max(1, ha + ya - inter) >= 0.20) {
            covered = true;
            break;
          }
        }
      }
      if (!covered) out.push(hb);
    }
    return out;
  }

  async function recognizeDirectCrop(cropCanvas, isVert, options) {
    const core = await ensureCoreSessions(options);
    const cw = cropCanvas.width;
    const ch = cropCanvas.height;
    return await recognizeSingleBox(core, cropCanvas, {
      x1: 0,
      y1: 0,
      x2: cw,
      y2: ch,
      isVert: Boolean(isVert)
    });
  }

  function getBackendInfo() {
    return Object.assign({}, lastBackendInfo, {
      sessions: Object.assign({}, lastBackendInfo.sessions)
    });
  }

  function dumpDebugState() {
    const sessMap = {};
    const names = ["det", "rec", "yolo-bubble"];
    for (let i = 0; i < names.length; i++) {
      const k = names[i];
      const info = lastBackendInfo.sessions && lastBackendInfo.sessions[k];
      if (info) {
        sessMap[k === "yolo-bubble" ? "yolo" : k] = {
          provider: info.activeProvider || null,
          requested: info.requestedProviders || null,
          fallbackReason: info.fallbackReason || null,
          adapter: info.adapterLabel || null
        };
      }
    }
    return {
      ortVersion: lastBackendInfo.ortVersion,
      crossOriginIsolated: lastBackendInfo.crossOriginIsolated,
      numThreads: lastBackendInfo.numThreads,
      webgpuAvailable: lastBackendInfo.webgpuAvailable,
      webgpuReason: lastBackendInfo.webgpuReason,
      forceWasmFallback,
      fallbackReason: forceWasmReason || null,
      sessions: sessMap,
      lastError: lastError ? Object.assign({}, lastError) : null,
      lastRunStats: Object.assign({}, lastRunStats)
    };
  }

  function setForceWasm(enabled, reason) {
    forceWasmFallback = Boolean(enabled);
    forceWasmReason = forceWasmFallback
      ? reason || "tắt WebGPU thủ công qua setForceWasm(true)"
      : "";
    lastBackendInfo.forceWasmFallback = forceWasmFallback;
    lastBackendInfo.forceWasmReason = forceWasmReason;
    // Reset cached sessions so the next OCR call immediately initializes on the requested backend
    const oldCore = activeCoreRef;
    activeCoreRef = null;
    sessionsPromise = null;
    yoloPromise = null;
    if (oldCore) {
      for (const s of [oldCore.detSess, oldCore.recSess, oldCore.yoloSess]) {
        if (s && typeof s.release === "function") {
          Promise.resolve(s.release()).catch(() => {});
        }
      }
    }
    if (typeof console !== "undefined" && console.info) {
      console.info(`[VietLens][OCR] setForceWasm(${forceWasmFallback}) — ${forceWasmReason || "đã bật lại tự động WebGPU"}.`);
    }
    return dumpDebugState();
  }

  return {
    ensureCoreSessions,
    ensureYoloSession,
    detectYoloBubbles,
    runPpocrV5OnCanvas,
    runPpocrV5DetOnly,
    recognizeDirectCrop,
    mergeYoloAndHeuristicBubbles,
    probeWebGpuCapability,
    getBackendInfo,
    dumpDebugState,
    setForceWasm,
    runWithOrtInitLock,
    createOptimizedSession,
    readTensorData,
    computeProbMapStats
  };
});
