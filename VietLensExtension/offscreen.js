"use strict";

// Offscreen document bridging Chrome/Edge built-in offline Web APIs
// (Translator, LanguageDetector, TextDetector) to the MV3 Service Worker.

const translatorCache = new Map();
let languageDetectorInstance = null;

async function detectBrowserCapabilities() {
  const hasTranslator =
    typeof globalThis.Translator === "function" ||
    (globalThis.translation && typeof globalThis.translation.createTranslator === "function");
  const hasLanguageDetector =
    typeof globalThis.LanguageDetector === "function" ||
    (globalThis.translation && typeof globalThis.translation.createDetector === "function");
  const hasTextDetector = typeof globalThis.TextDetector === "function";
  const hasPpocr =
    !ppocrUnavailable &&
    typeof globalThis.ort === "object" &&
    globalThis.ort !== null &&
    typeof globalThis["esearch-ocr"] === "object" &&
    globalThis["esearch-ocr"] !== null;
  const hasTesseract =
    typeof globalThis.Tesseract === "object" &&
    globalThis.Tesseract !== null &&
    typeof globalThis.Tesseract.createWorker === "function";
  const hasWasmOcr = hasPpocr || hasTesseract;

  let enReady = false;
  let jaReady = false;
  let zhReady = false;

  if (typeof globalThis.Translator === "function" && typeof globalThis.Translator.availability === "function") {
    try {
      const [enAv, jaAv, zhAv] = await Promise.all([
        globalThis.Translator.availability({ sourceLanguage: "en", targetLanguage: "vi" }).catch(() => "unavailable"),
        globalThis.Translator.availability({ sourceLanguage: "ja", targetLanguage: "vi" }).catch(() => "unavailable"),
        globalThis.Translator.availability({ sourceLanguage: "zh", targetLanguage: "vi" }).catch(() => "unavailable")
      ]);
      enReady = enAv === "available" || enAv === "readily";
      jaReady = jaAv === "available" || jaAv === "readily";
      zhReady = zhAv === "available" || zhAv === "readily";
    } catch {
      // Ignore
    }
  }

  return {
    hasTranslator,
    hasLanguageDetector,
    hasTextDetector,
    hasWasmOcr,
    hasPpocr,
    hasLocalNeuralMt: !mtRunnerUnavailable,
    localMtStatus: globalThis.VietLensMtRunner ? globalThis.VietLensMtRunner.getStatus() : { ready: false, activeModelId: null, activeDevice: null, availableModels: ["moxhimt-30", "vp2vi"] },
    pairs: { en: enReady, ja: jaReady, zh: zhReady }
  };
}

let mtRunnerLoadPromise = null;
let mtRunnerUnavailable = false;
async function ensureMtRunnerLoaded() {
  if (globalThis.VietLensMtRunner) return globalThis.VietLensMtRunner;
  if (mtRunnerUnavailable) {
    throw new Error("Local Neural MT runner không khả dụng.");
  }
  if (!mtRunnerLoadPromise) {
    mtRunnerLoadPromise = import("./mt/mt-runner.js")
      .then(() => {
        if (!globalThis.VietLensMtRunner) {
          mtRunnerUnavailable = true;
          throw new Error("Không khởi tạo được VietLensMtRunner.");
        }
        return globalThis.VietLensMtRunner;
      })
      .catch((err) => {
        mtRunnerLoadPromise = null;
        const msg = err && err.message ? err.message : String(err || "");
        if (/failed to fetch|dynamically imported module|not found|ERR_FILE_NOT_FOUND|404/i.test(msg)) {
          mtRunnerUnavailable = true;
        }
        throw err;
      });
  }
  return await mtRunnerLoadPromise;
}

async function getTranslator(sourceLanguage, targetLanguage = "vi") {
  const key = `${sourceLanguage}->${targetLanguage}`;
  if (translatorCache.has(key)) return translatorCache.get(key);

  if (typeof globalThis.Translator === "function") {
    try {
      if (typeof globalThis.Translator.availability === "function") {
        const av = await globalThis.Translator.availability({ sourceLanguage, targetLanguage }).catch(() => "unavailable");
        // In an Offscreen Document (no user gesture), only immediately ready packs can be created without throwing NotAllowedError or stalling.
        if (av !== "available" && av !== "readily") {
          translatorCache.set(key, null);
          return null;
        }
      }
      const tr = await globalThis.Translator.create({ sourceLanguage, targetLanguage });
      translatorCache.set(key, tr);
      return tr;
    } catch {
      translatorCache.set(key, null);
      return null;
    }
  }

  if (targetLanguage === "vi" && globalThis.translation && typeof globalThis.translation.createTranslator === "function") {
    try {
      const tr = await globalThis.translation.createTranslator({ sourceLanguage, targetLanguage: "vi" });
      translatorCache.set(key, tr);
      return tr;
    } catch {
      translatorCache.set(key, null);
      return null;
    }
  }

  translatorCache.set(key, null);
  return null;
}

async function translateBatchWithBrowser(texts, sourceLanguage) {
  let directTr = await getTranslator(sourceLanguage, "vi").catch(() => null);
  let pivotSrcToEn = null;
  let pivotEnToVi = null;

  if (!directTr && sourceLanguage !== "en") {
    pivotSrcToEn = await getTranslator(sourceLanguage, "en").catch(() => null);
    if (pivotSrcToEn) {
      pivotEnToVi = await getTranslator("en", "vi").catch(() => null);
    }
  }

  if (!directTr && !(pivotSrcToEn && pivotEnToVi)) {
    return { ok: false, unsupported: true };
  }

  const out = [];
  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] || "").trim();
    if (!t) {
      out.push("");
      continue;
    }
    if (directTr) {
      const res = await directTr.translate(t);
      out.push(typeof res === "string" && res.trim() ? res.trim() : t);
    } else {
      const enRes = await pivotSrcToEn.translate(t);
      const enText = typeof enRes === "string" && enRes.trim() ? enRes.trim() : t;
      const viRes = await pivotEnToVi.translate(enText);
      out.push(typeof viRes === "string" && viRes.trim() ? viRes.trim() : enText);
    }
  }
  return { ok: true, translations: out, viaPivot: !directTr };
}

async function detectWithBrowser(text) {
  if (typeof globalThis.LanguageDetector === "function") {
    if (!languageDetectorInstance) {
      languageDetectorInstance = await globalThis.LanguageDetector.create();
    }
    const res = await languageDetectorInstance.detect(text);
    if (Array.isArray(res) && res[0]) {
      return { ok: true, lang: res[0].detectedLanguage, confidence: res[0].confidence };
    }
  }
  return { ok: false };
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const CJK_SPACE_RE = /([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff])[\s\u3000]+([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff])/g;

function cleanOcrLineText(raw) {
  let text = String(raw || "").replace(/[\u200b-\u200d\ufeff]/g, "").trim();
  if (!text) return "";
  // Normalize PP-OCRv4 spaced dots ("吃···", "我说..…") into standard Chinese ellipsis
  if (CJK_CHAR_RE.test(text)) {
    text = text.replace(/[|_~`^=+*<>\\/\[\]{}]+/g, " ");
    text = text.replace(/[·•・]{2,}|(?:\.\.…|\.\.\.|……)/g, "……");
    text = text.replace(CJK_SPACE_RE, "$1$2").replace(CJK_SPACE_RE, "$1$2");
    text = text.replace(/\s*([，。！？；：、,.!?;:])\s*/g, "$1");
    text = text.replace(/^[|_~`^=+*<>\\/\-\[\]{}()]+|[|_~`^=+*<>\\/\[\]{}]+$/g, "").trim();
  } else {
    text = text.replace(/\s{2,}/g, " ").trim();
  }
  if (!CJK_CHAR_RE.test(text) && !/[A-Za-z0-9]{2,}/.test(text)) {
    return "";
  }
  return text;
}

async function base64ToBitmap(imageBase64, mimeType) {
  const clean = String(imageBase64 || "").replace(/^data:image\/[^;]+;base64,/, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType || "image/jpeg" });
  return await createImageBitmap(blob);
}

async function detectImageTextWithBrowser(imageBase64, mimeType) {
  if (typeof globalThis.TextDetector !== "function") {
    return {
      ok: false,
      unsupported: true,
      error: "Trình duyệt không bật Shape Detection API (TextDetector)."
    };
  }
  const bitmap = await base64ToBitmap(imageBase64, mimeType);
  try {
    const detector = new globalThis.TextDetector();
    const detected = await detector.detect(bitmap);
    const w = Math.max(1, bitmap.width);
    const h = Math.max(1, bitmap.height);
    const lines = (detected || [])
      .filter((d) => d && d.rawValue && d.rawValue.trim() && d.boundingBox)
      .map((d) => {
        const b = d.boundingBox;
        const text = cleanOcrLineText(d.rawValue) || d.rawValue.trim();
        return {
          text,
          bbox: [
            Math.round(Math.max(0, Math.min(1000, (b.y / h) * 1000)) * 10) / 10,
            Math.round(Math.max(0, Math.min(1000, (b.x / w) * 1000)) * 10) / 10,
            Math.round(Math.max(0, Math.min(1000, ((b.y + b.height) / h) * 1000)) * 10) / 10,
            Math.round(Math.max(0, Math.min(1000, ((b.x + b.width) / w) * 1000)) * 10) / 10
          ]
        };
      });
    return { ok: true, width: w, height: h, lines };
  } finally {
    bitmap.close();
  }
}

const tessWorkerCache = new Map(); // langCode -> Promise<Worker>
let tesseractLockChain = Promise.resolve();

function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label || "Operation"} timeout (${ms}ms)`)), ms);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function runWithTesseractLock(fn) {
  const next = tesseractLockChain.then(() => fn(), () => fn());
  tesseractLockChain = next.catch(() => {});
  return next;
}

async function getTesseractWorker(langCode) {
  if (
    typeof globalThis.Tesseract !== "object" ||
    globalThis.Tesseract === null ||
    typeof globalThis.Tesseract.createWorker !== "function"
  ) {
    throw new Error("Không tìm thấy Tesseract WASM runtime.");
  }

  if (tessWorkerCache.has(langCode)) {
    const p = tessWorkerCache.get(langCode);
    // Refresh LRU position
    tessWorkerCache.delete(langCode);
    tessWorkerCache.set(langCode, p);
    return p;
  }

  // Cap active WASM workers to 2 to avoid MV3 offscreen RAM thrashing & CPU stalls
  while (tessWorkerCache.size >= 2) {
    const oldestKey = tessWorkerCache.keys().next().value;
    const oldestPromise = tessWorkerCache.get(oldestKey);
    tessWorkerCache.delete(oldestKey);
    try {
      const wk = await Promise.resolve(oldestPromise).catch(() => null);
      if (wk && typeof wk.terminate === "function") {
        await wk.terminate().catch(() => {});
      }
    } catch {
      // Ignore cleanup failure
    }
  }

  const createPromise = withTimeout(
    globalThis.Tesseract.createWorker(langCode, 1, {
      workerPath: chrome.runtime.getURL("ocr/worker.min.js"),
      corePath: chrome.runtime.getURL("ocr/tesseract-core-simd-lstm.wasm.js"),
      langPath: chrome.runtime.getURL("ocr/lang"),
      workerBlobURL: false,
      cacheMethod: "none",
      gzip: true
    }),
    15000,
    `Tesseract init (${langCode})`
  ).catch((err) => {
    tessWorkerCache.delete(langCode);
    throw err;
  });

  tessWorkerCache.set(langCode, createPromise);
  return createPromise;
}

function runTesseractRecognize(langCode, psmMode, canvas, timeoutMs = 14000) {
  return runWithTesseractLock(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let wk = null;
      try {
        wk = await getTesseractWorker(langCode);
        await withTimeout(wk.setParameters({ tessedit_pageseg_mode: String(psmMode) }), 5000, "Tesseract setParameters");
        return await withTimeout(wk.recognize(canvas, {}, { blocks: true }), timeoutMs, `Tesseract recognize (${langCode})`);
      } catch (err) {
        tessWorkerCache.delete(langCode);
        if (wk && typeof wk.terminate === "function") {
          wk.terminate().catch(() => {});
        }
        const msg = err && err.message ? err.message : String(err || "");
        if (/timeout/i.test(msg)) {
          throw err;
        }
        if (attempt === 0 && /postMessage|null|terminated|worker/i.test(msg)) {
          continue;
        }
        throw err;
      }
    }
    return null;
  });
}

const MIN_OCR_SCORE = 0.75;
const MIN_OCR_CONF = 75;
const MIN_OUTSIDE_BUBBLE_OCR_CONF = 72;
const MIN_BUBBLE_OCR_CONF = 28;
const HANZI_CHAR_RE = /[\u4E00-\u9FFF]/;
const KANA_CHAR_RE = /[\u3040-\u30FF]/;
const CJK_OR_KANA_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
const ORPHAN_PUNCT_LINE_RE = /^[！!？?…‥・。、〜~ー]+$/;
const DIMENSION_ONLY_RE = /\b\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?(?:\s*[xX×*]\s*\d+(?:\.\d+)?)?\b/g;

function countCjkChars(text) {
  const m = String(text || "").match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g);
  return m ? m.length : 0;
}

function isPlausibleOcrLine(text, conf, inBubble, sourceLang, _hasCjkContext) {
  if (!text) return false;
  const trimmed = String(text).trim();
  if (inBubble && ORPHAN_PUNCT_LINE_RE.test(trimmed) && trimmed.length <= 4) {
    return Number.isFinite(conf) && conf >= 30;
  }
  const cjkCount = countCjkChars(text);
  const compact = text.replace(/\s+/g, "");
  const noiseCount = (compact.match(/[?？ヽゝ々・_|~^\\/]/g) || []).length;
  const noiseRatio = noiseCount / Math.max(1, compact.length);

  let minRequiredConf;
  if (cjkCount >= 4 && noiseRatio < 0.25) {
    minRequiredConf = 25;
  } else if (inBubble) {
    minRequiredConf = cjkCount >= 2 ? MIN_BUBBLE_OCR_CONF : MIN_OCR_CONF;
  } else if (cjkCount >= 2 && KANA_CHAR_RE.test(text) && noiseRatio < 0.2) {
    minRequiredConf = 38;
  } else {
    minRequiredConf = compact.length <= 3 ? MIN_OUTSIDE_BUBBLE_OCR_CONF : MIN_OCR_CONF;
  }
  if (!Number.isFinite(conf) || conf < minRequiredConf) return false;

  if (!inBubble && compact.length <= 1) {
    return false;
  }

  const lang = String(sourceLang || "auto").toLowerCase();
  if (lang === "zh") {
    if (!HANZI_CHAR_RE.test(text) && !KANA_CHAR_RE.test(text)) return false;
  } else if (lang === "ja") {
    if (!CJK_OR_KANA_RE.test(text)) return false;
  } else if (lang === "en") {
    const alnum = text.replace(/[^A-Za-z0-9]/g, "");
    if (alnum.length < 2) return false;
    if (/^([A-Za-z])\1+$/i.test(alnum)) return false;
    if (/^[\[\]{}()<>|_~`]/.test(text) && !/^[(\[]\d/.test(text)) return false;
    const withoutDims = text.replace(DIMENSION_ONLY_RE, "").trim();
    return /[A-Za-z]{2,}/.test(withoutDims);
  } else {
    // Auto / product / CJK default: preserve pure numbers, Latin codes, currency & punctuation (1000, 3X3, 24, DOU)
    if (!CJK_OR_KANA_RE.test(text)) return false;
  }

  if (cjkCount === 1 && text.length <= 2) {
    if (/\d\s*[\u4E00-\u9FFF]/.test(compact)) return conf >= 65;
    return conf >= 82;
  }
  return true;
}

function extractLinesFromTesseractResult(res, minConf) {
  const out = [];
  const blocks = (res && res.data && Array.isArray(res.data.blocks) && res.data.blocks) || [];
  for (let b = 0; b < blocks.length; b++) {
    const paras = Array.isArray(blocks[b].paragraphs) ? blocks[b].paragraphs : [];
    for (let p = 0; p < paras.length; p++) {
      const lines = Array.isArray(paras[p].lines) ? paras[p].lines : [];
      for (let l = 0; l < lines.length; l++) {
        const ln = lines[l];
        if (!ln || !ln.bbox) continue;
        const conf = Number(ln.confidence || 0);
        if (conf < minConf) continue;
        const text = cleanOcrLineText(ln.text);
        if (!text) continue;
        out.push({
          text,
          conf,
          bbox: ln.bbox
        });
      }
    }
  }
  return out;
}

function isPointInContour(cy, cx, contour, pad) {
  if (!Array.isArray(contour) || contour.length < 3) return true;
  let inside = false;
  for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
    const yi = contour[i][0], xi = contour[i][1];
    const yj = contour[j][0], xj = contour[j][1];
    const intersect = (yi > cy) !== (yj > cy) && cx < ((xj - xi) * (cy - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  if (inside || !pad) return inside;
  for (let i = 0; i < contour.length; i++) {
    if (Math.abs(contour[i][0] - cy) <= pad && Math.abs(contour[i][1] - cx) <= pad) return true;
  }
  return false;
}

function findContainingBubbleIndex(ny1, nx1, ny2, nx2, bubbles) {
  if (!Array.isArray(bubbles) || bubbles.length === 0) return -1;
  const cy = (ny1 + ny2) / 2;
  const cx = (nx1 + nx2) / 2;
  let bestIdx = -1;
  let bestArea = Infinity;
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    if (!b || !Array.isArray(b.bbox) || b.bbox.length < 4) continue;
    const bb = b.bbox;
    if (cy >= bb[0] - 6 && cy <= bb[2] + 6 && cx >= bb[1] - 6 && cx <= bb[3] + 6) {
      if (Array.isArray(b.contour) && b.contour.length >= 6 && !isPointInContour(cy, cx, b.contour, 4)) {
        continue;
      }
      const area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
      if (area < bestArea) {
        bestArea = area;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

function computeBboxOverlap(a, b) {
  const iy1 = Math.max(a[0], b[0]);
  const ix1 = Math.max(a[1], b[1]);
  const iy2 = Math.min(a[2], b[2]);
  const ix2 = Math.min(a[3], b[3]);
  if (iy2 <= iy1 || ix2 <= ix1) return { iou: 0, containment: 0 };
  const inter = (iy2 - iy1) * (ix2 - ix1);
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return {
    iou: inter / Math.max(1, areaA + areaB - inter),
    containment: inter / Math.min(areaA, areaB)
  };
}

function hasSignificantChromaticPixels(imgData) {
  if (!imgData || !imgData.data) return false;
  const px = imgData.data;
  let colored = 0;
  let sampled = 0;
  for (let i = 0; i < px.length; i += 16) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (maxC - minC > 42 && lum < 215) colored++;
    sampled++;
  }
  return sampled > 0 && colored / sampled > 0.06;
}

function analyzeLocalDarkCardBlocks(srcImgData, fw, fh) {
  const blockSize = 16;
  const cols = Math.max(1, Math.ceil(fw / blockSize));
  const rows = Math.max(1, Math.ceil(fh / blockSize));
  const totalBlocks = cols * rows;
  const darkRatioGrid = new Float32Array(totalBlocks);
  const brightStrokeGrid = new Uint8Array(totalBlocks);
  const src = srcImgData.data;

  for (let by = 0; by < rows; by++) {
    const y0 = by * blockSize;
    const y1 = Math.min(fh, y0 + blockSize);
    for (let bx = 0; bx < cols; bx++) {
      const x0 = bx * blockSize;
      const x1 = Math.min(fw, x0 + blockSize);
      let darkCnt = 0;
      let brightCnt = 0;
      let totalCnt = 0;
      for (let y = y0; y < y1; y += 2) {
        let rowOff = y * fw * 4;
        for (let x = x0; x < x1; x += 2) {
          const off = rowOff + x * 4;
          const r = src[off], g = src[off + 1], b = src[off + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const brightness = lum > maxC * 0.88 ? lum : maxC * 0.88;
          if (lum < 124) darkCnt++;
          if (brightness >= 146) brightCnt++;
          totalCnt++;
        }
      }
      const bIdx = by * cols + bx;
      darkRatioGrid[bIdx] = totalCnt > 0 ? darkCnt / totalCnt : 0;
      if (brightCnt >= 2 && darkCnt >= 3) {
        brightStrokeGrid[bIdx] = 1;
      }
    }
  }

  // Mark blocks inside a local dark neighborhood (3x3 average >= 36% dark)
  const inDarkRegion = new Uint8Array(totalBlocks);
  let darkCardBlocks = 0;
  let darkCardStrokeBlocks = 0;
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = by + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = bx + dx;
          if (nx < 0 || nx >= cols) continue;
          sum += darkRatioGrid[ny * cols + nx];
          cnt++;
        }
      }
      const bIdx = by * cols + bx;
      if (cnt > 0 && sum / cnt >= 0.36) {
        inDarkRegion[bIdx] = 1;
        darkCardBlocks++;
        if (brightStrokeGrid[bIdx]) darkCardStrokeBlocks++;
      }
    }
  }

  return {
    blockSize,
    cols,
    rows,
    inDarkRegion,
    darkBlockRatio: darkCardBlocks / Math.max(1, totalBlocks),
    darkCardStrokeBlocks
  };
}

function buildHighLumInvertedCanvas(srcImgData, fw, fh, darkCards, gridInfo) {
  const info = gridInfo || analyzeLocalDarkCardBlocks(srcImgData, fw, fh);
  const outCanvas = document.createElement("canvas");
  outCanvas.width = fw;
  outCanvas.height = fh;
  const octx = outCanvas.getContext("2d");
  const outImg = octx.createImageData(fw, fh);
  const src = srcImgData.data;
  const dst = outImg.data;
  const cards = Array.isArray(darkCards)
    ? darkCards.map((c) => [
        Math.floor((c.bbox[0] / 1000) * fh),
        Math.floor((c.bbox[1] / 1000) * fw),
        Math.ceil((c.bbox[2] / 1000) * fh),
        Math.ceil((c.bbox[3] / 1000) * fw)
      ])
    : [];

  for (let y = 0; y < fh; y++) {
    const by = Math.min(info.rows - 1, (y / info.blockSize) | 0);
    const rowBlockOff = by * info.cols;
    for (let x = 0; x < fw; x++) {
      const i = (y * fw + x) * 4;
      const bx = Math.min(info.cols - 1, (x / info.blockSize) | 0);
      let isLocalDark = info.inDarkRegion[rowBlockOff + bx] === 1;
      if (!isLocalDark && cards.length > 0) {
        for (let c = 0; c < cards.length; c++) {
          const cb = cards[c];
          if (y >= cb[0] && y <= cb[2] && x >= cb[1] && x <= cb[3]) {
            isLocalDark = true;
            break;
          }
        }
      }

      let v = 255;
      if (isLocalDark) {
        const r = src[i], g = src[i + 1], b = src[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        // Capture both pure white text and glowing colored/off-white Japanese strokes
        const brightness = lum > maxC * 0.88 ? lum : maxC * 0.88;
        if (brightness >= 158) {
          v = 0;
        } else if (brightness > 88) {
          v = Math.max(0, Math.min(255, Math.round(((158 - brightness) / 70) * 255)));
        }
      }
      dst[i] = v;
      dst[i + 1] = v;
      dst[i + 2] = v;
      dst[i + 3] = 255;
    }
  }
  octx.putImageData(outImg, 0, 0);
  return outCanvas;
}

let ppocrEnginePromise = null;
let ppocrUnavailable = false;
let yoloBubblesUnavailable = false;

function hasPpocrRuntime() {
  return (
    !ppocrUnavailable &&
    typeof globalThis.ort === "object" &&
    globalThis.ort !== null &&
    (typeof globalThis.VietLensPpocrV5 === "object" && globalThis.VietLensPpocrV5 !== null)
  );
}

function canUsePpocr(_sourceLang) {
  return hasPpocrRuntime();
}

function imageDataOrCanvasToCanvas(input) {
  if (input && typeof input.getContext === "function" && typeof input.width === "number") {
    return input;
  }
  const c = document.createElement("canvas");
  c.width = Math.max(1, input.width || 1);
  c.height = Math.max(1, input.height || 1);
  c.getContext("2d", { willReadFrequently: true }).putImageData(input, 0, 0);
  return c;
}

async function getPpocrEngine() {
  if (ppocrUnavailable) {
    throw new Error("PP-OCRv5 model không có sẵn trên máy.");
  }
  if (ppocrEnginePromise) return ppocrEnginePromise;
  const v5 = globalThis.VietLensPpocrV5;
  if (!v5) {
    ppocrUnavailable = true;
    throw new Error("Không tìm thấy PP-OCRv5 ONNX runtime.");
  }

  ppocrEnginePromise = (async () => {
    await withTimeout(v5.ensureCoreSessions({}), 30000, "PP-OCRv5 load");
    return {
      ocr: (imgInput, opts) => v5.runPpocrV5OnCanvas(imageDataOrCanvasToCanvas(imgInput), opts),
      det: (imgInput, opts) => v5.runPpocrV5DetOnly(imageDataOrCanvasToCanvas(imgInput), opts),
      recognizeDirectCrop: (cropCanvas, isVert, opts) =>
        typeof v5.recognizeDirectCrop === "function"
          ? v5.recognizeDirectCrop(imageDataOrCanvasToCanvas(cropCanvas), isVert, opts)
          : null,
      detectYoloBubbles: (canvas, w, h, opts) => v5.detectYoloBubbles(canvas, w, h, opts),
      mergeYoloAndHeuristicBubbles: (yolo, heur) => v5.mergeYoloAndHeuristicBubbles(yolo, heur)
    };
  })().catch((err) => {
    ppocrEnginePromise = null;
    const msg = err && err.message ? err.message : String(err || "");
    if (/HTTP 404|Failed to fetch|ERR_FILE_NOT_FOUND|loading PP-OCRv5|not found/i.test(msg)) {
      ppocrUnavailable = true;
    }
    throw err;
  });

  return ppocrEnginePromise;
}

async function runBatchedTesseractOnGroup(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const out = new Array(items.length).fill(null);
  const langCode = items[0].langCode;
  const psm = items[0].psm;
  const isVertStrip = Boolean(items[0].useVert);
  const chunkSize = 5;

  for (let start = 0; start < items.length; start += chunkSize) {
    const chunk = items.slice(start, start + chunkSize);
    if (chunk.length === 1) {
      const r = await runTesseractRecognize(langCode, psm, chunk[0].canvas);
      out[start] = extractLinesFromTesseractResult(r, 32);
      continue;
    }

    const margin = 44;
    const gap = 80;
    const slots = [];
    let totalW = margin * 2;
    let totalH = margin * 2;

    if (isVertStrip) {
      // Arrange vertical text regions side-by-side in ONE single horizontal row so PSM 5 never merges vertical blocks
      let curX = margin;
      let maxH = 0;
      for (let k = 0; k < chunk.length; k++) {
        const it = chunk[k];
        slots.push({ cx: curX, cy: margin, cw: it.cw, ch: it.ch, localIdx: start + k, rawLines: [] });
        curX += it.cw + gap;
        if (it.ch > maxH) maxH = it.ch;
      }
      totalW = curX - gap + margin;
      totalH = maxH + margin * 2;
    } else {
      // Arrange horizontal text regions stacked vertically in ONE column so PSM 6 reads each cleanly
      let curY = margin;
      let maxW = 0;
      for (let k = 0; k < chunk.length; k++) {
        const it = chunk[k];
        slots.push({ cx: margin, cy: curY, cw: it.cw, ch: it.ch, localIdx: start + k, rawLines: [] });
        curY += it.ch + gap;
        if (it.cw > maxW) maxW = it.cw;
      }
      totalW = maxW + margin * 2;
      totalH = curY - gap + margin;
    }

    const batchCanvas = document.createElement("canvas");
    batchCanvas.width = Math.max(1, totalW);
    batchCanvas.height = Math.max(1, totalH);
    const bctx = batchCanvas.getContext("2d", { willReadFrequently: true });
    bctx.fillStyle = "#ffffff";
    bctx.fillRect(0, 0, batchCanvas.width, batchCanvas.height);
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k];
      bctx.drawImage(chunk[k].canvas, s.cx, s.cy);
    }

    const batchRes = await runTesseractRecognize(langCode, psm, batchCanvas);
    const allLines = extractLinesFromTesseractResult(batchRes, 32);
    for (let l = 0; l < allLines.length; l++) {
      const ln = allLines[l];
      const mx = (ln.bbox.x0 + ln.bbox.x1) / 2;
      const my = (ln.bbox.y0 + ln.bbox.y1) / 2;
      for (let sIdx = 0; sIdx < slots.length; sIdx++) {
        const s = slots[sIdx];
        if (mx >= s.cx - 18 && mx <= s.cx + s.cw + 18 && my >= s.cy - 18 && my <= s.cy + s.ch + 18) {
          // Translate line bbox back to cell-local coordinates for missed-bubble mapping
          s.rawLines.push({
            text: ln.text,
            conf: ln.conf,
            bbox: {
              x0: ln.bbox.x0 - s.cx,
              y0: ln.bbox.y0 - s.cy,
              x1: ln.bbox.x1 - s.cx,
              y1: ln.bbox.y1 - s.cy
            }
          });
          break;
        }
      }
    }
    for (let sIdx = 0; sIdx < slots.length; sIdx++) {
      out[slots[sIdx].localIdx] = slots[sIdx].rawLines;
    }
  }
  return out;
}

async function collectMissedBubbleLinesWithTesseract(
  bitmap,
  w,
  h,
  bubbleList,
  coveredBubbleIndices,
  sourceLang,
  hasCjkContext,
  collectedLines,
  options
) {
  if (
    typeof globalThis.Tesseract !== "object" ||
    globalThis.Tesseract === null ||
    typeof globalThis.Tesseract.createWorker !== "function"
  ) {
    return;
  }
  const allowBrightHorizontal = Boolean(options && options.allowBrightHorizontal);
  const overrideVertical = Boolean(options && options.overrideVertical);
  const maxCrops = Number((options && options.maxCrops) || 12);

  const candidates = [];
  for (let i = 0; i < bubbleList.length && candidates.length < maxCrops; i++) {
    const bubble = bubbleList[i];
    if (!bubble || !Array.isArray(bubble.bbox) || bubble.bbox.length < 4) continue;
    const rawSx = Math.max(0, Math.floor((bubble.bbox[1] / 1000) * w));
    const rawSy = Math.max(0, Math.floor((bubble.bbox[0] / 1000) * h));
    const rawEx = Math.min(w, Math.ceil((bubble.bbox[3] / 1000) * w));
    const rawEy = Math.min(h, Math.ceil((bubble.bbox[2] / 1000) * h));
    const rawSw = rawEx - rawSx;
    const rawSh = rawEy - rawSy;
    if (rawSw < 22 || rawSh < 20) continue;

    const rawAreaRatio = (rawSw * rawSh) / Math.max(1, w * h);
    const isVertical = rawSh >= rawSw * 1.05 && sourceLang !== "en";
    if (rawAreaRatio < 0.0075 && !isVertical && !bubble.isDark) continue;
    if (coveredBubbleIndices.has(i)) continue;
    const isSolidBrightBubble =
      allowBrightHorizontal && !bubble.isDark && (bubble.fillRatio === undefined || bubble.fillRatio >= 0.24);
    if (!isVertical && !bubble.isDark && !isSolidBrightBubble) continue;

    const insetRatio = Math.min(rawSw, rawSh) < 55 ? 0.05 : 0.08;
    const insetX = !bubble.isDark ? Math.min(12, Math.floor(rawSw * insetRatio)) : 0;
    const insetY = !bubble.isDark ? Math.min(12, Math.floor(rawSh * insetRatio)) : 0;
    const sx = rawSx + insetX;
    const sy = rawSy + insetY;
    const sw = Math.max(12, rawSw - insetX * 2);
    const sh = Math.max(12, rawSh - insetY * 2);

    const scale = sw < 150 ? Math.min(2.0, 150 / sw) : 1;
    const pad = 16;
    const cw = Math.max(1, Math.round(sw * scale) + pad * 2);
    const ch = Math.max(1, Math.round(sh * scale) + pad * 2);

    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(bitmap, sx, sy, sw, sh, pad, pad, cw - pad * 2, ch - pad * 2);

    if (bubble.isDark) {
      const imgData = ctx.getImageData(pad, pad, cw - pad * 2, ch - pad * 2);
      const px = imgData.data;
      for (let k = 0; k < px.length; k += 4) {
        const r = px[k], g = px[k + 1], b = px[k + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const brightness = lum > maxC * 0.88 ? lum : maxC * 0.88;
        const v = brightness >= 158 ? 0 : brightness <= 88 ? 255 : Math.round(((158 - brightness) / 70) * 255);
        px[k] = v;
        px[k + 1] = v;
        px[k + 2] = v;
      }
      ctx.putImageData(imgData, pad, pad);
    } else {
      const imgData = ctx.getImageData(pad, pad, cw - pad * 2, ch - pad * 2);
      const px = imgData.data;
      for (let k = 0; k < px.length; k += 4) {
        const lum = 0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2];
        const v = lum >= 205 ? 255 : lum <= 135 ? 0 : Math.round(((lum - 135) / 70) * 255);
        px[k] = v;
        px[k + 1] = v;
        px[k + 2] = v;
      }
      ctx.putImageData(imgData, pad, pad);
    }

    let langCode = "chi_sim";
    if (sourceLang === "ja") {
      langCode = isVertical && !bubble.isDark ? "jpn_vert" : "jpn";
    } else if (sourceLang === "en") {
      langCode = "eng";
    } else if (isVertical && !bubble.isDark) {
      langCode = "chi_sim_vert";
    }
    const psm = langCode.endsWith("_vert") ? "5" : "6";
    const minCropConf = bubble.isDark ? 38 : langCode.startsWith("jpn") ? 38 : MIN_BUBBLE_OCR_CONF;
    candidates.push({
      i,
      bubble,
      isVertical,
      rawSw,
      rawSh,
      rawAreaRatio,
      sx,
      sy,
      sw,
      sh,
      scale,
      pad,
      cw,
      ch,
      canvas,
      langCode,
      psm,
      useVert: langCode.endsWith("_vert"),
      minCropConf
    });
  }
  if (candidates.length === 0) return;

  // Group missed bubbles by orientation/language and run ONE batched Tesseract strip per group
  const groups = new Map();
  for (let c = 0; c < candidates.length; c++) {
    const key = `${candidates[c].langCode}|${candidates[c].psm}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidates[c]);
  }
  const candResults = new Map();
  for (const [, items] of groups.entries()) {
    const rawPerItem = await runBatchedTesseractOnGroup(items);
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      const filtered = (rawPerItem[k] || []).filter((l) => l && l.conf >= it.minCropConf);
      candResults.set(it, filtered);
    }
  }

  for (let c = 0; c < candidates.length; c++) {
    const it = candidates[c];
    const { i, bubble, isVertical, rawSw, rawSh, rawAreaRatio, sx, sy, sw, sh, scale, pad, canvas, langCode, minCropConf } = it;
    let cropLines = candResults.get(it) || [];
    if (cropLines.length === 0 && candidates.length > 1) {
      const rSingle = await runTesseractRecognize(langCode, it.psm, canvas);
      cropLines = extractLinesFromTesseractResult(rSingle, Math.max(32, minCropConf - 4));
    }
    if (cropLines.length === 0 && langCode.endsWith("_vert")) {
      const r6 = await runTesseractRecognize(langCode, "6", canvas);
      cropLines = extractLinesFromTesseractResult(r6, Math.max(32, minCropConf - 6));
    }
    if (cropLines.length === 0 && sourceLang !== "en" && (bubble.isDark || !isVertical || rawSh < rawSw * 1.45)) {
      const altLang =
        langCode === "jpn_vert"
          ? "jpn"
          : langCode === "jpn"
          ? "jpn_vert"
          : langCode === "chi_sim_vert"
          ? "chi_sim"
          : "chi_sim_vert";
      const altPsm = altLang.endsWith("_vert") ? "5" : "6";
      const rAlt = await runTesseractRecognize(altLang, altPsm, canvas);
      cropLines = extractLinesFromTesseractResult(rAlt, Math.max(34, minCropConf - 4));
    }

    const newCropResults = [];
    for (let j = 0; j < cropLines.length; j++) {
      const cl = cropLines[j];
      const cjkCount = countCjkChars(cl.text);
      if (bubble.isDark && sourceLang !== "en" && cjkCount < 2 && cl.conf < 72) continue;
      if (!bubble.isDark && rawAreaRatio < 0.014 && cjkCount <= 3 && /^[「『"'()]/.test(cl.text) && cl.conf < 72) {
        continue;
      }
      if (!isPlausibleOcrLine(cl.text, cl.conf, true, sourceLang, hasCjkContext)) {
        continue;
      }
      const origX1 = sx + Math.max(0, (cl.bbox.x0 - pad) / scale);
      const origY1 = sy + Math.max(0, (cl.bbox.y0 - pad) / scale);
      const origX2 = sx + Math.min(sw, Math.max(2, (cl.bbox.x1 - pad) / scale));
      const origY2 = sy + Math.min(sh, Math.max(2, (cl.bbox.y1 - pad) / scale));

      const ny1 = Math.round(Math.max(0, Math.min(1000, (origY1 / h) * 1000)) * 10) / 10;
      const nx1 = Math.round(Math.max(0, Math.min(1000, (origX1 / w) * 1000)) * 10) / 10;
      const ny2 = Math.round(Math.max(ny1 + 2, Math.min(1000, (origY2 / h) * 1000)) * 10) / 10;
      const nx2 = Math.round(Math.max(nx1 + 2, Math.min(1000, (origX2 / w) * 1000)) * 10) / 10;
      const boostedConf = Math.max(cl.conf, 65);
      newCropResults.push({
        text: cl.text,
        conf: boostedConf,
        rawConf: cl.conf,
        score: Math.round(boostedConf) / 100,
        inBubble: true,
        isDarkBubble: Boolean(bubble.isDark),
        bbox: [ny1, nx1, ny2, nx2]
      });
    }

    if (
      (newCropResults.length === 0 || (newCropResults.length === 1 && newCropResults[0].rawConf < 56 && newCropResults[0].text.length <= 3)) &&
      options &&
      Array.isArray(options.lowConfRegions)
    ) {
      options.lowConfRegions.push({
        bbox: bubble.bbox.slice(),
        isDark: Boolean(bubble.isDark),
        confidence: 0,
        ocrText: ""
      });
    }

    if (newCropResults.length > 0 && overrideVertical && isVertical && coveredBubbleIndices.has(i)) {
      for (let e = collectedLines.length - 1; e >= 0; e--) {
        const eb = collectedLines[e].bbox;
        const ecy = (eb[0] + eb[2]) / 2;
        const ecx = (eb[1] + eb[3]) / 2;
        if (
          ecy >= bubble.bbox[0] - 3 &&
          ecy <= bubble.bbox[2] + 3 &&
          ecx >= bubble.bbox[1] - 3 &&
          ecx <= bubble.bbox[3] + 3
        ) {
          collectedLines.splice(e, 1);
        }
      }
    }

    for (let j = 0; j < newCropResults.length; j++) {
      const cr = newCropResults[j];
      let overlapsExisting = false;
      for (let e = 0; e < collectedLines.length; e++) {
        const ov = computeBboxOverlap(cr.bbox, collectedLines[e].bbox);
        if (ov.iou > 0.3 || ov.containment >= 0.6) {
          overlapsExisting = true;
          break;
        }
      }
      if (!overlapsExisting) {
        collectedLines.push(cr);
        coveredBubbleIndices.add(i);
      }
    }
  }
}

function extractNormalizedDetBoxes(rawItems, dw, dh) {
  const out = [];
  if (!Array.isArray(rawItems)) return out;
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!item || !Array.isArray(item.box) || item.box.length < 4) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k < item.box.length; k++) {
      const pt = item.box[k];
      if (!pt) continue;
      if (pt[0] < minX) minX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] > maxY) maxY = pt[1];
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue;

    const ny1 = Math.round(Math.max(0, Math.min(1000, (minY / dh) * 1000)) * 10) / 10;
    const nx1 = Math.round(Math.max(0, Math.min(1000, (minX / dw) * 1000)) * 10) / 10;
    const ny2 = Math.round(Math.max(ny1 + 2, Math.min(1000, (maxY / dh) * 1000)) * 10) / 10;
    const nx2 = Math.round(Math.max(nx1 + 2, Math.min(1000, (maxX / dw) * 1000)) * 10) / 10;

    out.push({
      bbox: [ny1, nx1, ny2, nx2],
      text: typeof item.text === "string" ? item.text : "",
      mean: item.mean != null ? Number(item.mean) : null
    });
  }
  return out;
}

function hasDarkDividerBetween(imgData, dw, dh, boxA, boxB) {
  if (!imgData || !imgData.data || !dw || !dh) return false;
  const px = imgData.data;
  const lumAt = (x, y) => {
    const cx = Math.max(0, Math.min(dw - 1, x | 0));
    const cy = Math.max(0, Math.min(dh - 1, y | 0));
    const off = (cy * dw + cx) * 4;
    return 0.299 * px[off] + 0.587 * px[off + 1] + 0.114 * px[off + 2];
  };
  const isDarkPx = (x, y) => lumAt(x, y) < 138;

  // Horizontal gap between two side-by-side columns/blocks
  const leftEnd = Math.min(boxA[3], boxB[3]);
  const rightStart = Math.max(boxA[1], boxB[1]);
  const vStart = Math.max(boxA[0], boxB[0]);
  const vEnd = Math.min(boxA[2], boxB[2]);
  if (rightStart > leftEnd && vEnd > vStart + 4) {
    const gx1 = Math.floor((leftEnd / 1000) * dw);
    const gx2 = Math.ceil((rightStart / 1000) * dw);
    const gy1 = Math.floor((vStart / 1000) * dh);
    const gy2 = Math.ceil((vEnd / 1000) * dh);
    const spanY = Math.max(1, gy2 - gy1);
    const scanX1 = gx2 - gx1 >= 4 ? gx1 + 1 : gx1;
    const scanX2 = gx2 - gx1 >= 4 ? gx2 - 1 : gx2;

    // 1) Straight vertical outline check
    for (let x = scanX1; x <= scanX2; x++) {
      let dark = 0;
      let total = 0;
      for (let y = gy1; y <= gy2; y += 2) {
        if (isDarkPx(x, y)) dark++;
        total++;
      }
      if (total >= 4 && dark / total >= 0.42 && spanY >= 8) return true;
    }

    // 2) Curved/diagonal bubble outline check across the horizontal gap
    if (spanY >= 8) {
      let rowsWithDark = 0;
      let totalRows = 0;
      let curRun = 0;
      let maxRun = 0;
      for (let y = gy1; y <= gy2; y += 2) {
        let rowHasDark = false;
        for (let x = scanX1; x <= scanX2; x++) {
          if (isDarkPx(x, y)) {
            rowHasDark = true;
            break;
          }
        }
        totalRows++;
        if (rowHasDark) {
          rowsWithDark++;
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
      }
      if (totalRows >= 5 && rowsWithDark / totalRows >= 0.65 && maxRun / totalRows >= 0.45) {
        return true;
      }
    }

    // 3) Concave hourglass pinch check between two touching open-throat ovals
    const bothTop = Math.max(boxA[0], boxB[0]);
    const bothBot = Math.min(boxA[2], boxB[2]);
    if (gx2 - gx1 >= 6 && bothBot > bothTop + 20) {
      const midX = Math.round((gx1 + gx2) / 2);
      const topGapY = Math.floor((bothTop / 1000) * dh);
      const topProbeEnd = Math.min(dh - 1, topGapY + Math.max(6, Math.round(spanY * 0.25)));
      let topPinchDark = 0;
      for (let y = topGapY; y <= topProbeEnd; y++) {
        if (isDarkPx(midX, y)) topPinchDark++;
        else break;
      }
      const botGapY = Math.ceil((bothBot / 1000) * dh);
      const botProbeStart = Math.max(0, botGapY - Math.max(6, Math.round(spanY * 0.25)));
      let botPinchDark = 0;
      for (let y = botGapY; y >= botProbeStart; y--) {
        if (isDarkPx(midX, y)) botPinchDark++;
        else break;
      }
      if (topPinchDark >= 4 || botPinchDark >= 4) return true;
    }
  }

  // Vertical gap between two stacked blocks
  const topEnd = Math.min(boxA[2], boxB[2]);
  const botStart = Math.max(boxA[0], boxB[0]);
  const hStart = Math.max(boxA[1], boxB[1]);
  const hEnd = Math.min(boxA[3], boxB[3]);
  if (botStart > topEnd && hEnd > hStart + 4) {
    const gy1 = Math.floor((topEnd / 1000) * dh);
    const gy2 = Math.ceil((botStart / 1000) * dh);
    const gx1 = Math.floor((hStart / 1000) * dw);
    const gx2 = Math.ceil((hEnd / 1000) * dw);
    const spanX = Math.max(1, gx2 - gx1);
    const scanY1 = gy2 - gy1 >= 4 ? gy1 + 1 : gy1;
    const scanY2 = gy2 - gy1 >= 4 ? gy2 - 1 : gy2;

    for (let y = scanY1; y <= scanY2; y++) {
      let dark = 0;
      let total = 0;
      for (let x = gx1; x <= gx2; x += 2) {
        if (isDarkPx(x, y)) dark++;
        total++;
      }
      if (total >= 4 && dark / total >= 0.42 && spanX >= 8) return true;
    }

    if (spanX >= 8) {
      let colsWithDark = 0;
      let totalCols = 0;
      let curRun = 0;
      let maxRun = 0;
      for (let x = gx1; x <= gx2; x += 2) {
        let colHasDark = false;
        for (let y = scanY1; y <= scanY2; y++) {
          if (isDarkPx(x, y)) {
            colHasDark = true;
            break;
          }
        }
        totalCols++;
        if (colHasDark) {
          colsWithDark++;
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
      }
      if (totalCols >= 5 && colsWithDark / totalCols >= 0.65 && maxRun / totalCols >= 0.45) {
        return true;
      }
    }
  }

  return false;
}

function clusterDetBoxesIntoRegions(detBoxes, bubbleList, w, h, imgData, dw, dh) {
  if (!Array.isArray(detBoxes) || detBoxes.length === 0) return [];
  const tagged = [];
  for (let i = 0; i < detBoxes.length; i++) {
    const d = detBoxes[i];
    const bb = d && d.bbox;
    if (!Array.isArray(bb) || bb.length < 4) continue;
    const pxW = ((bb[3] - bb[1]) / 1000) * w;
    const pxH = ((bb[2] - bb[0]) / 1000) * h;
    // Skip tiny edge/border speckles (< 8px) before Tesseract clustering
    if (pxW < 8 || pxH < 8) continue;
    const cy = (bb[0] + bb[2]) / 2;
    const cx = (bb[1] + bb[3]) / 2;
    let bIdx = findContainingBubbleIndex(bb[0], bb[1], bb[2], bb[3], bubbleList);
    if (bIdx >= 0 && bubbleList[bIdx] && bubbleList[bIdx].isDark) {
      bIdx = -1;
    }
    tagged.push({
      bbox: bb.slice(),
      bubbleIdx: bIdx,
      isVert: pxH > pxW * 1.15,
      cy,
      cx
    });
  }
  if (tagged.length === 0) return [];

  const used = new Array(tagged.length).fill(false);
  const regions = [];

  for (let i = 0; i < tagged.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const group = [tagged[i]];
    let union = tagged[i].bbox.slice();
    const seedBIdx = tagged[i].bubbleIdx;

    let added = true;
    while (added) {
      added = false;
      for (let j = 0; j < tagged.length; j++) {
        if (used[j]) continue;
        const cand = tagged[j];
        if (seedBIdx !== cand.bubbleIdx) continue;

        let match = false;
        const maxGroupH = 880;
        const maxGroupW = seedBIdx >= 0 ? 760 : 520;
        const nextH = Math.max(union[2], cand.bbox[2]) - Math.min(union[0], cand.bbox[0]);
        const nextW = Math.max(union[3], cand.bbox[3]) - Math.min(union[1], cand.bbox[1]);
        if (nextH <= maxGroupH && nextW <= maxGroupW) {
          for (let g = 0; g < group.length; g++) {
            const gb = group[g].bbox;
            const gh = Math.max(4, gb[2] - gb[0]);
            const gw = Math.max(4, gb[3] - gb[1]);
            const ch = Math.max(4, cand.bbox[2] - cand.bbox[0]);
            const cw = Math.max(4, cand.bbox[3] - cand.bbox[1]);
            const vOv = Math.min(gb[2], cand.bbox[2]) - Math.max(gb[0], cand.bbox[0]);
            const hOv = Math.min(gb[3], cand.bbox[3]) - Math.max(gb[1], cand.bbox[1]);
            const vGap = Math.max(0, Math.max(cand.bbox[0] - gb[2], gb[0] - cand.bbox[2]));
            const hGap = Math.max(0, Math.max(cand.bbox[1] - gb[3], gb[1] - cand.bbox[3]));

            if (group[g].isVert && cand.isVert) {
              const sameBubble = seedBIdx >= 0 && cand.bubbleIdx === seedBIdx;
              const maxColGap = sameBubble
                ? Math.max(36, Math.min(84, Math.max(gw, cw) * 1.65))
                : Math.max(24, Math.min(64, Math.max(gw, cw) * 1.35));
              const cyA = (gb[0] + gb[2]) / 2;
              const cyB = (cand.bbox[0] + cand.bbox[2]) / 2;
              const minH = Math.min(gh, ch);
              const tallY1 = Math.min(gb[0], cand.bbox[0]);
              const tallY2 = Math.max(gb[2], cand.bbox[2]);
              const shortCy = gh <= ch ? cyA : cyB;
              const alignedBand =
                vOv >= minH * (sameBubble ? 0.25 : 0.42) &&
                shortCy >= tallY1 - 24 &&
                shortCy <= tallY2 + 24;
              if (
                ((alignedBand && hGap <= maxColGap) ||
                  (hOv > Math.min(gw, cw) * 0.45 && vGap <= (sameBubble ? 30 : 18))) &&
                !hasDarkDividerBetween(imgData, dw, dh, gb, cand.bbox)
              ) {
                match = true;
                break;
              }
            } else {
              const maxVGap = Math.max(12, Math.min(20, Math.max(gh, ch) * 0.6));
              if (
                ((hOv > Math.min(gw, cw) * 0.35 && vGap <= maxVGap) ||
                  (vOv > Math.min(gh, ch) * 0.5 && hGap <= 12)) &&
                !hasDarkDividerBetween(imgData, dw, dh, gb, cand.bbox)
              ) {
                match = true;
                break;
              }
            }
          }
        }

        if (match) {
          used[j] = true;
          group.push(cand);
          union = [
            Math.min(union[0], cand.bbox[0]),
            Math.min(union[1], cand.bbox[1]),
            Math.max(union[2], cand.bbox[2]),
            Math.max(union[3], cand.bbox[3])
          ];
          added = true;
        }
      }
    }

    const vertCount = group.filter((x) => x.isVert).length;
    regions.push({
      bbox: union,
      bubbleIdx: seedBIdx,
      isVert: vertCount * 2 >= group.length,
      colCount: group.length
    });
  }

  // Sort manga reading order (top-to-bottom, right-to-left)
  regions.sort((a, b) => {
    const yDiff = a.bbox[0] - b.bbox[0];
    if (Math.abs(yDiff) > 45) return yDiff;
    return b.bbox[1] - a.bbox[1];
  });

  return regions;
}

function prepareTesseractRegionCrop(bitmap, w, h, region, langPrefix) {
  const padNormY = 2;
  const padNormX = 2;
  const ry1 = Math.max(0, region.bbox[0] - padNormY);
  const rx1 = Math.max(0, region.bbox[1] - padNormX);
  const ry2 = Math.min(1000, region.bbox[2] + padNormY);
  const rx2 = Math.min(1000, region.bbox[3] + padNormX);

  const sx = Math.max(0, Math.floor((rx1 / 1000) * w));
  const sy = Math.max(0, Math.floor((ry1 / 1000) * h));
  const ex = Math.min(w, Math.ceil((rx2 / 1000) * w));
  const ey = Math.min(h, Math.ceil((ry2 / 1000) * h));
  const sw = Math.max(12, ex - sx);
  const sh = Math.max(12, ey - sy);

  const minSide = Math.min(sw, sh);
  const targetMin = (region.colCount || 1) >= 2 ? 220 : 150;
  const scale = minSide < targetMin ? Math.min(2.0, targetMin / Math.max(12, minSide)) : 1;
  const pad = Math.min(sw, sh) < 55 ? 20 : 14;
  const cw = Math.max(1, Math.round(sw * scale) + pad * 2);
  const ch = Math.max(1, Math.round(sh * scale) + pad * 2);

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(bitmap, sx, sy, sw, sh, pad, pad, cw - pad * 2, ch - pad * 2);

  const imgData = ctx.getImageData(pad, pad, cw - pad * 2, ch - pad * 2);
  const px = imgData.data;
  let darkCount = 0;
  let totalSample = 0;
  for (let k = 0; k < px.length; k += 16) {
    const lum = 0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2];
    if (lum < 128) darkCount++;
    totalSample++;
  }
  const isDarkBg = Boolean(region && region.isDark) || (totalSample > 0 && darkCount / totalSample > 0.52);
  for (let k = 0; k < px.length; k += 4) {
    const r = px[k], g = px[k + 1], b = px[k + 2];
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const sat = maxC - minC;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let v;
    if (isDarkBg) {
      const brightness = lum > maxC * 0.88 ? lum : maxC * 0.88;
      v = brightness >= 154 ? 0 : brightness <= 84 ? 255 : Math.round(((154 - brightness) / 70) * 255);
    } else if (sat > 52 && lum > 95 && r > g + 20 && r > b + 15) {
      v = 255;
    } else {
      v = lum >= 220 ? 255 : lum <= 105 ? 0 : Math.round(((lum - 105) / 115) * 255);
    }
    px[k] = v;
    px[k + 1] = v;
    px[k + 2] = v;
  }
  ctx.putImageData(imgData, pad, pad);

  const isEn = langPrefix === "en";
  const useVert = !isEn && (isDarkBg ? (region.isVert && sh >= sw * 1.15) : (region.isVert || sh >= sw * 0.95));
  const langCode = isEn
    ? "eng"
    : langPrefix === "ja"
    ? (useVert ? "jpn_vert" : "jpn")
    : (useVert ? "chi_sim_vert" : "chi_sim");
  const psm = useVert ? "5" : "6";
  return { canvas, cw, ch, sw, sh, isDarkBg, isEn, useVert, langCode, psm, region };
}

function finalizeTesseractRegionLines(rawLines, prep, minAcceptConf) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return null;
  const { isEn, useVert, isDarkBg, region } = prep;
  const floorConf = Number.isFinite(minAcceptConf) ? minAcceptConf : 32;
  const kept = rawLines.filter((l) => l && l.conf >= floorConf);
  if (kept.length === 0) return null;

  const ordered = kept.slice().sort((a, b) => {
    if (useVert) {
      const ax = (a.bbox.x0 + a.bbox.x1) / 2;
      const bx = (b.bbox.x0 + b.bbox.x1) / 2;
      if (Math.abs(ax - bx) > 10) return bx - ax;
      return a.bbox.y0 - b.bbox.y0;
    }
    return a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0;
  });

  const joined = ordered.map((l) => l.text.trim()).filter(Boolean).join(isEn ? " " : "");
  const cleaned = cleanOcrLineText(joined);
  if (!cleaned) return null;
  if (isEn) {
    if (!/[A-Za-z]{2,}/.test(cleaned)) return null;
  } else if (!CJK_OR_KANA_RE.test(cleaned)) {
    return null;
  }

  const avgConf = Math.round(
    ordered.reduce((acc, l) => acc + l.conf, 0) / Math.max(1, ordered.length)
  );
  const regionInBubble = Boolean(region && region.bubbleIdx != null && region.bubbleIdx >= 0);
  const cjkCount = countCjkChars(cleaned);
  const compactLen = cleaned.replace(/\s+/g, "").length;
  const noiseCount = (cleaned.match(/[?？ヽゝ々・_|~^\\/]/g) || []).length;
  const noiseRatio = noiseCount / Math.max(1, compactLen);
  const kanaMatches = cleaned.match(/[\u3040-\u30FF]/g);
  const kanaCount = kanaMatches ? kanaMatches.length : 0;

  if (isEn) {
    if (avgConf < (regionInBubble ? 42 : 52)) return null;
  } else if (isDarkBg && !regionInBubble) {
    // Unenclosed dark highlights (e.g. black hair/collar glare) require higher confidence,
    // while clean zero-noise Kanji labels (e.g. 超強力) pass at >= 50
    const pureCleanKanji = /^[\u4E00-\u9FFF]{3,}$/.test(cleaned);
    const minDarkUnenclosedConf = pureCleanKanji ? 48 : 64;
    if (avgConf < minDarkUnenclosedConf || cjkCount < 3 || noiseRatio >= 0.2) return null;
  } else if (cjkCount >= 4 && noiseRatio < 0.25) {
    if (avgConf < 42) return null;
  } else if (!regionInBubble) {
    if (compactLen <= 1) return null;
    const hasExpressiveKana = kanaCount >= 2 && /[!！ッっー〜♡♥]/.test(cleaned);
    const shortMinConf = hasExpressiveKana || isDarkBg ? 46 : MIN_OUTSIDE_BUBBLE_OCR_CONF;
    if (compactLen <= 3 && avgConf < shortMinConf) return null;
    if (noiseRatio >= 0.35 && cjkCount < 4) return null;
  }

  if (!isEn && cjkCount <= 1 && cleaned.length <= 2 && kanaCount < 2 && avgConf < 78) return null;

  return {
    text: cleaned,
    conf: regionInBubble ? Math.max(avgConf, 65) : avgConf,
    rawConf: avgConf,
    score: (regionInBubble ? Math.max(avgConf, 65) : avgConf) / 100,
    inBubble: regionInBubble,
    isDarkBubble: isDarkBg,
    lockedRegion: true,
    bbox: [
      Math.round(region.bbox[0] * 10) / 10,
      Math.round(region.bbox[1] * 10) / 10,
      Math.round(region.bbox[2] * 10) / 10,
      Math.round(region.bbox[3] * 10) / 10
    ]
  };
}

async function recognizeSingleDetRegionWithTesseract(bitmap, w, h, region, langPrefix, precomputedPrep) {
  const prep = precomputedPrep || prepareTesseractRegionCrop(bitmap, w, h, region, langPrefix);
  const { canvas, sw, sh, isEn, useVert, isDarkBg, langCode, psm } = prep;

  const res = await runTesseractRecognize(langCode, psm, canvas);
  let rawLines = extractLinesFromTesseractResult(res, 42);
  if (rawLines.length === 0) {
    rawLines = extractLinesFromTesseractResult(res, 32);
  }
  if (rawLines.length === 0 && useVert && (region.colCount || 1) === 1 && sh <= sw * 2.4) {
    const psm6Res = await runTesseractRecognize(langCode, "6", canvas);
    rawLines = extractLinesFromTesseractResult(psm6Res, 32);
  }
  if (rawLines.length === 0 && useVert && !isEn && sh <= sw * 1.45) {
    const horizLang = langPrefix === "ja" ? "jpn" : "chi_sim";
    const hRes = await runTesseractRecognize(horizLang, "6", canvas);
    rawLines = extractLinesFromTesseractResult(hRes, 35);
  }
  if (rawLines.length === 0 && !useVert && !isEn && isDarkBg && sh >= sw * 0.95) {
    const vertLang = langPrefix === "ja" ? "jpn_vert" : "chi_sim_vert";
    const vRes = await runTesseractRecognize(vertLang, "5", canvas);
    rawLines = extractLinesFromTesseractResult(vRes, 34);
  }
  return finalizeTesseractRegionLines(rawLines, prep, 32);
}

async function recognizeDetRegionsDetailed(bitmap, w, h, regions, langPrefix) {
  if (
    typeof globalThis.Tesseract !== "object" ||
    globalThis.Tesseract === null ||
    typeof globalThis.Tesseract.createWorker !== "function"
  ) {
    return { lines: [], lowConfRegions: [] };
  }
  const limit = Math.min(22, regions.length);
  const preps = [];
  const results = new Array(limit).fill(null);
  const groups = new Map();

  for (let i = 0; i < limit; i++) {
    const prep = prepareTesseractRegionCrop(bitmap, w, h, regions[i], langPrefix);
    prep.index = i;
    preps.push(prep);
    const key = `${prep.langCode}|${prep.psm}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(prep);
  }

  let singleRetriesUsed = 0;
  for (const [, items] of groups.entries()) {
    if (items.length === 1) {
      results[items[0].index] = await recognizeSingleDetRegionWithTesseract(
        bitmap,
        w,
        h,
        items[0].region,
        langPrefix,
        items[0]
      );
      continue;
    }

    const rawPerItem = await runBatchedTesseractOnGroup(items);
    for (let sIdx = 0; sIdx < items.length; sIdx++) {
      const it = items[sIdx];
      const slotLines = rawPerItem[sIdx] || [];
      let out = finalizeTesseractRegionLines(slotLines, it, 40);
      if (!out && slotLines.length > 0) {
        out = finalizeTesseractRegionLines(slotLines, it, 32);
      }
      const weakBubbleRead =
        out && it.region.bubbleIdx >= 0 && out.rawConf < 54 && it.sh > 80 && countCjkChars(out.text) <= 3;
      if ((!out || weakBubbleRead) && singleRetriesUsed < 12 && (it.region.bubbleIdx >= 0 || it.isDarkBg)) {
        singleRetriesUsed++;
        const retried = await recognizeSingleDetRegionWithTesseract(bitmap, w, h, it.region, langPrefix, it);
        if (retried) out = retried;
      }
      results[it.index] = out;
    }
  }

  const lines = [];
  const lowConfRegions = [];
  for (let i = 0; i < limit; i++) {
    const reg = regions[i];
    const res = results[i];
    if (res) {
      lines.push(res);
      const trueConf = Number.isFinite(res.rawConf) ? res.rawConf : res.conf;
      if (trueConf < 60 && reg && Array.isArray(reg.bbox)) {
        lowConfRegions.push({
          bbox: reg.bbox.slice(),
          isDark: Boolean(reg.isDark || res.isDarkBubble),
          confidence: Math.max(0, Math.min(1, trueConf / 100)),
          ocrText: res.text || ""
        });
      }
    } else if (reg && Array.isArray(reg.bbox)) {
      lowConfRegions.push({
        bbox: reg.bbox.slice(),
        isDark: Boolean(reg.isDark),
        confidence: 0,
        ocrText: ""
      });
    }
  }
  return { lines, lowConfRegions };
}

async function recognizeDetRegionsWithTesseract(bitmap, w, h, regions, langPrefix) {
  const res = await recognizeDetRegionsDetailed(bitmap, w, h, regions, langPrefix);
  return res.lines;
}

async function detectJapaneseMangaInRegions(bitmap, w, h, regions, bubbleList) {
  if (
    typeof globalThis.Tesseract !== "object" ||
    globalThis.Tesseract === null ||
    typeof globalThis.Tesseract.createWorker !== "function"
  ) {
    return false;
  }

  let probeRegions = regions.filter((r) => r.isVert).slice(0, 3);
  if (probeRegions.length === 0 && regions.length > 0) {
    probeRegions = regions.slice(0, 3);
  }
  if (probeRegions.length === 0 && Array.isArray(bubbleList) && bubbleList.length > 0) {
    for (let i = 0; i < Math.min(3, bubbleList.length); i++) {
      if (bubbleList[i] && !bubbleList[i].isDark) {
        probeRegions.push({ bbox: bubbleList[i].bbox, isVert: true });
      }
    }
  }
  if (probeRegions.length === 0) return false;

  let kanaTotal = 0;
  for (let i = 0; i < probeRegions.length; i++) {
    const res = await recognizeSingleDetRegionWithTesseract(bitmap, w, h, probeRegions[i], "ja");
    if (res && res.text) {
      const m = res.text.match(/[\u3040-\u30FF]/g);
      if (m) kanaTotal += m.length;
    }
    if (kanaTotal >= 3) return true;
  }
  return kanaTotal >= 3;
}

async function runDarkCardInvertedPass(
  engine,
  bitmap,
  w,
  h,
  imgData,
  dw,
  dh,
  bubbleList,
  invLang,
  collectedLines,
  lowConfRegions,
  imageSceneMode
) {
  const isEcommerce = imageSceneMode === "ecommerce";
  const darkCards = Array.isArray(bubbleList) ? bubbleList.filter((b) => b && b.isDark) : [];
  const gridInfo = analyzeLocalDarkCardBlocks(imgData, dw, dh);
  const minStrokeBlocks = isEcommerce ? 6 : 4;
  const minDarkRatio = isEcommerce ? 0.12 : 0.025;
  const hasLocalDarkText =
    darkCards.length > 0 || (gridInfo.darkBlockRatio >= minDarkRatio && gridInfo.darkCardStrokeBlocks >= minStrokeBlocks);
  if (!hasLocalDarkText) return;

  try {
    const invCanvas = buildHighLumInvertedCanvas(imgData, dw, dh, darkCards, gridInfo);
    const invCtx = invCanvas.getContext("2d", { willReadFrequently: true });
    const invImgData = invCtx.getImageData(0, 0, dw, dh);
    let invBoxes = [];
    // First run high-res 2x inverted OCR directly on enclosed dark inset cards (e.g. a3's chalk card)
    if (!isEcommerce && darkCards.length > 0 && invLang !== "en" && typeof engine.ocr === "function") {
      const targetCards = darkCards
        .filter((dc) => {
          const a = ((dc.bbox[2] - dc.bbox[0]) * (dc.bbox[3] - dc.bbox[1])) / 1000000;
          return a >= 0.015;
        })
        .slice(0, 2);
      for (let c = 0; c < targetCards.length; c++) {
        const dc = targetCards[c];
        const sx = Math.max(0, Math.floor((dc.bbox[1] / 1000) * w));
        const sy = Math.max(0, Math.floor((dc.bbox[0] / 1000) * h));
        const ex = Math.min(w, Math.ceil((dc.bbox[3] / 1000) * w));
        const ey = Math.min(h, Math.ceil((dc.bbox[2] / 1000) * h));
        const sw = ex - sx;
        const sh = ey - sy;
        if (sw < 40 || sh < 40) continue;
        const scale = Math.min(2.2, Math.max(1.5, 420 / Math.min(sw, sh)));
        const cw = Math.max(32, Math.round(sw * scale));
        const ch = Math.max(32, Math.round(sh * scale));
        const cardCanvas = document.createElement("canvas");
        cardCanvas.width = cw;
        cardCanvas.height = ch;
        const cctx = cardCanvas.getContext("2d", { willReadFrequently: true });
        cctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, cw, ch);
        const cardData = cctx.getImageData(0, 0, cw, ch);
        const px = cardData.data;
        for (let k = 0; k < px.length; k += 4) {
          const r = px[k], g = px[k + 1], b = px[k + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const brightness = lum > maxC * 0.88 ? lum : maxC * 0.88;
          const v = brightness >= 152 ? 0 : brightness <= 82 ? 255 : Math.round(((152 - brightness) / 70) * 255);
          px[k] = v;
          px[k + 1] = v;
          px[k + 2] = v;
          px[k + 3] = 255;
        }
        cctx.putImageData(cardData, 0, 0);
        const cardOcr = await engine.ocr(cardCanvas).catch((err) => {
          console.warn("[VietLens][OCR] dark-card crop OCR failed:", err && err.message ? err.message : err);
          return null;
        });
        const cardSrc = (cardOcr && Array.isArray(cardOcr.src) && cardOcr.src) || [];
        const localDet = extractNormalizedDetBoxes(cardSrc, cw, ch);
        for (let li = 0; li < localDet.length; li++) {
          const ld = localDet[li];
          const fb = [
            dc.bbox[0] + ((ld.bbox[0] / 1000) * (dc.bbox[2] - dc.bbox[0])),
            dc.bbox[1] + ((ld.bbox[1] / 1000) * (dc.bbox[3] - dc.bbox[1])),
            dc.bbox[0] + ((ld.bbox[2] / 1000) * (dc.bbox[2] - dc.bbox[0])),
            dc.bbox[1] + ((ld.bbox[3] / 1000) * (dc.bbox[3] - dc.bbox[1]))
          ];
          invBoxes.push(Object.assign({}, ld, { bbox: fb }));
        }
      }
    }
    if (invLang !== "en" && typeof engine.ocr === "function" && invBoxes.length === 0) {
      const invOcr = await engine.ocr(invCanvas);
      const invSrcList = (invOcr && Array.isArray(invOcr.src) && invOcr.src) || [];
      invBoxes = extractNormalizedDetBoxes(invSrcList, dw, dh);
    }
    if (invBoxes.length > 0 && invLang !== "en") {
      // Capture neural hits on inverted dark-card Kanji (e.g. 素手厳禁, 超強力, 媚薬粘液)
      for (let i = 0; i < invBoxes.length; i++) {
        const d = invBoxes[i];
        const rawTxt = cleanOcrLineText(d.text || "");
        const mean = d.mean;
        if (!rawTxt || !Number.isFinite(mean) || mean < 0.45) continue;
        const conf = Math.round(mean * 100);
        if (!isPlausibleOcrLine(rawTxt, conf, false, invLang, true)) continue;
        const overlaps = collectedLines.some((ex) => {
          const ov = computeBboxOverlap(d.bbox, ex.bbox);
          return ov.iou >= 0.25 || ov.containment >= 0.45;
        });
        if (!overlaps) {
          collectedLines.push({
            text: rawTxt,
            conf,
            score: Math.round(mean * 1000) / 1000,
            inBubble: false,
            isDarkBubble: true,
            bbox: d.bbox.slice()
          });
        }
      }
    } else if (invLang === "en" || typeof engine.ocr !== "function") {
      const invDet = await engine.det(invCanvas);
      invBoxes = extractNormalizedDetBoxes(invDet, dw, dh);
    }

    if (invBoxes.length > 0) {
      // Skip regions already well-covered by collectedLines so we don't duplicate expensive Tesseract passes
      const rawInvRegions = clusterDetBoxesIntoRegions(invBoxes, darkCards, w, h, invImgData, dw, dh).map((r) =>
        Object.assign({}, r, { isDark: true })
      );
      const invRegions = rawInvRegions.filter((reg) =>
        !collectedLines.some((ex) => {
          const ov = computeBboxOverlap(reg.bbox, ex.bbox);
          return ov.containment >= 0.7 || ov.iou >= 0.35;
        })
      );
      invRegions.sort((a, b) => {
        const aInDark = findContainingBubbleIndex(a.bbox[0], a.bbox[1], a.bbox[2], a.bbox[3], darkCards) >= 0 ? 1 : 0;
        const bInDark = findContainingBubbleIndex(b.bbox[0], b.bbox[1], b.bbox[2], b.bbox[3], darkCards) >= 0 ? 1 : 0;
        return bInDark - aInDark;
      });
      const maxInv = isEcommerce ? 4 : collectedLines.length >= 2 ? 6 : 10;
      if (invRegions.length > 0) {
        const invRes = await recognizeDetRegionsDetailed(bitmap, w, h, invRegions.slice(0, maxInv), invLang);
        for (let il = 0; il < invRes.lines.length; il++) {
          const line = invRes.lines[il];
          const overlaps = collectedLines.some((ex) => {
            const ov = computeBboxOverlap(line.bbox, ex.bbox);
            return ov.iou >= 0.25 || ov.containment >= 0.45;
          });
          if (!overlaps) {
            collectedLines.push(Object.assign({}, line, { isDarkBubble: true }));
          }
        }
        if (Array.isArray(invRes.lowConfRegions)) {
          for (let lr = 0; lr < invRes.lowConfRegions.length; lr++) {
            lowConfRegions.push(Object.assign({}, invRes.lowConfRegions[lr], { isDark: true }));
          }
        }
      }
    }

    // Ensure any detected dark card still missing OCR gets a direct Tesseract crop attempt + lowConfRegion fallback
    if (darkCards.length > 0) {
      const darkLineCounts = new Map();
      for (let k = 0; k < collectedLines.length; k++) {
        const lb = collectedLines[k].bbox;
        const dIdx = findContainingBubbleIndex(lb[0], lb[1], lb[2], lb[3], darkCards);
        if (dIdx >= 0) {
          darkLineCounts.set(dIdx, (darkLineCounts.get(dIdx) || 0) + 1);
        }
      }
      const coveredDark = new Set();
      for (let di = 0; di < darkCards.length; di++) {
        const dc = darkCards[di];
        const dcArea = ((dc.bbox[2] - dc.bbox[0]) * (dc.bbox[3] - dc.bbox[1])) / 1000000;
        const needed = dcArea >= 0.025 ? 2 : 1;
        if ((darkLineCounts.get(di) || 0) >= needed) {
          coveredDark.add(di);
        }
      }
      if (darkCards.length > coveredDark.size) {
        await collectMissedBubbleLinesWithTesseract(
          bitmap,
          w,
          h,
          darkCards,
          coveredDark,
          invLang,
          collectedLines.length > 0,
          collectedLines,
          { allowBrightHorizontal: true, maxCrops: isEcommerce ? 3 : 6, lowConfRegions }
        );
      }
    }
  } catch (invErr) {
    console.error("[VietLens][OCR] runDarkCardInvertedPass failed:", invErr, invErr && invErr.stack);
  }
}

async function detectImageTextWithPpocr(bitmap, w, h, sourceLang, bubbleList, imageSceneMode) {
  const engine = await getPpocrEngine();
  const maxDim = Math.max(w, h);
  const scale = maxDim > 1600 ? 1600 / maxDim : 1;
  const dw = Math.max(32, Math.round(w * scale));
  const dh = Math.max(32, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, dw, dh);
  const imgData = ctx.getImageData(0, 0, dw, dh);

  const isComicScene = imageSceneMode === "comic";
  let activeBubbles = Array.isArray(bubbleList) ? bubbleList.slice() : [];
  console.info("[VietLens][OCR] offscreen input:", {
    orig: `${w}x${h}`,
    scaled: `${dw}x${dh}`,
    scene: imageSceneMode,
    lang: sourceLang,
    bubbles: activeBubbles.length
  });
  if (isComicScene && typeof engine.detectYoloBubbles === "function") {
    try {
      const yoloBubbles = await engine.detectYoloBubbles(canvas, dw, dh, { scoreThreshold: 0.30, iouThreshold: 0.45 });
      if (Array.isArray(yoloBubbles) && yoloBubbles.length > 0) {
        activeBubbles = engine.mergeYoloAndHeuristicBubbles(yoloBubbles, activeBubbles);
      }
    } catch (yoloErr) {
      console.warn("[VietLens Offscreen] YOLO11n bubble fallback to heuristic:", yoloErr);
    }
  }

  // Explicit English mode: use DBNet det() + Tesseract eng so spaces between English words are preserved cleanly
  if (sourceLang === "en") {
    const detItems = await engine.det(canvas);
    const detBoxes = extractNormalizedDetBoxes(detItems, dw, dh);
    const regions = clusterDetBoxesIntoRegions(detBoxes, activeBubbles, w, h, imgData, dw, dh).map((r) =>
      Object.assign({}, r, { isVert: false })
    );
    const enDet = await recognizeDetRegionsDetailed(bitmap, w, h, regions, "en");
    const enCoveredBubbles = new Set();
    for (let k = 0; k < enDet.lines.length; k++) {
      const lb = enDet.lines[k].bbox;
      const bIdx = findContainingBubbleIndex(lb[0], lb[1], lb[2], lb[3], activeBubbles);
      if (bIdx >= 0) enCoveredBubbles.add(bIdx);
    }
    if (activeBubbles.length > enCoveredBubbles.size) {
      await collectMissedBubbleLinesWithTesseract(
        bitmap,
        w,
        h,
        activeBubbles,
        enCoveredBubbles,
        "en",
        false,
        enDet.lines,
        { allowBrightHorizontal: true, maxCrops: 8, lowConfRegions: enDet.lowConfRegions }
      );
    }
    await runDarkCardInvertedPass(
      engine,
      bitmap,
      w,
      h,
      imgData,
      dw,
      dh,
      activeBubbles,
      "en",
      enDet.lines,
      enDet.lowConfRegions
    );
    return {
      ok: true,
      engine: "ppocrv5-det+eng",
      width: w,
      height: h,
      lines: enDet.lines,
      lowConfRegions: enDet.lowConfRegions,
      bubbles: activeBubbles
    };
  }

  // Unified PP-OCRv5 path for Chinese (Simplified/Traditional), Japanese (vertical/horizontal/handwriting), & Auto
  const ocrRes = await engine.ocr(canvas);
  const srcList = (ocrRes && Array.isArray(ocrRes.src) && ocrRes.src) || [];
  const allDetBoxes = extractNormalizedDetBoxes(srcList, dw, dh);

  const coveredBubbleIndices = new Set();
  const mapped = [];
  const lowConfRegions = [];
  let cjkLineCount = 0;

  for (let i = 0; i < allDetBoxes.length; i++) {
    const d = allDetBoxes[i];
    const [ny1, nx1, ny2, nx2] = d.bbox;
    const mean = d.mean;
    const rawDetText = cleanOcrLineText(d.text || "");
    const cjkLen = countCjkChars(rawDetText);
    const bIdx = findContainingBubbleIndex(ny1, nx1, ny2, nx2, activeBubbles);
    const hasKana = KANA_CHAR_RE.test(rawDetText);
    const isOrphanPunct = bIdx >= 0 && ORPHAN_PUNCT_LINE_RE.test(rawDetText.trim());
    const minScore = isOrphanPunct
      ? 0.30
      : bIdx >= 0
      ? (cjkLen >= 2 ? 0.24 : 0.42)
      : (hasKana && cjkLen >= 2 ? 0.38 : cjkLen >= 3 ? 0.48 : 0.65);

    if (!Number.isFinite(mean) || mean < minScore) {
      if (Number.isFinite(mean) && mean < 0.6 && bIdx >= 0) {
        lowConfRegions.push({
          bbox: activeBubbles[bIdx].bbox.slice(),
          isDark: Boolean(activeBubbles[bIdx].isDark),
          confidence: Math.max(0, Math.min(1, mean)),
          ocrText: rawDetText
        });
      }
      continue;
    }
    const text = rawDetText;
    if (!text) continue;

    const conf = Math.round(mean * 100);
    if (countCjkChars(text) > 0 && conf >= MIN_BUBBLE_OCR_CONF) cjkLineCount++;

    mapped.push({
      text,
      conf,
      score: Math.round(mean * 1000) / 1000,
      inBubble: bIdx >= 0,
      bubbleIdx: bIdx,
      bbox: [ny1, nx1, ny2, nx2]
    });
  }

  const hasCjkContext = cjkLineCount >= 1;
  const collectedLines = [];
  for (let i = 0; i < mapped.length; i++) {
    const m = mapped[i];
    if (!isPlausibleOcrLine(m.text, m.conf, m.inBubble, sourceLang, hasCjkContext)) continue;
    if (m.bubbleIdx >= 0) coveredBubbleIndices.add(m.bubbleIdx);
    collectedLines.push({
      text: m.text,
      conf: m.conf,
      score: m.score,
      inBubble: m.inBubble,
      bbox: m.bbox
    });
  }

  // For any bubble missed by full-page PP-OCRv5, zoom 2x on the crop and run PP-OCRv5 locally first before Tesseract
  if ((isComicScene || collectedLines.length === 0) && activeBubbles.length > coveredBubbleIndices.size) {
    let cropProbes = 0;
    for (let bi = 0; bi < activeBubbles.length && cropProbes < 8; bi++) {
      if (coveredBubbleIndices.has(bi)) continue;
      const bb = activeBubbles[bi];
      if (!bb || !Array.isArray(bb.bbox)) continue;
      const sx = Math.max(0, Math.floor((bb.bbox[1] / 1000) * w));
      const sy = Math.max(0, Math.floor((bb.bbox[0] / 1000) * h));
      const ex = Math.min(w, Math.ceil((bb.bbox[3] / 1000) * w));
      const ey = Math.min(h, Math.ceil((bb.bbox[2] / 1000) * h));
      const bw = ex - sx;
      const bh = ey - sy;
      if (bw < 20 || bh < 20) continue;
      cropProbes++;
      const zoom = Math.min(2.2, Math.max(1.5, 360 / Math.min(bw, bh)));
      const cw = Math.max(32, Math.round(bw * zoom));
      const ch = Math.max(32, Math.round(bh * zoom));
      const cCanv = document.createElement("canvas");
      cCanv.width = cw;
      cCanv.height = ch;
      cCanv.getContext("2d", { willReadFrequently: true }).drawImage(bitmap, sx, sy, bw, bh, 0, 0, cw, ch);
      const localRes = await engine.ocr(cCanv).catch((err) => {
        console.warn("[VietLens][OCR] missed-bubble crop OCR failed:", err && err.message ? err.message : err);
        return null;
      });
      const localDet = extractNormalizedDetBoxes((localRes && localRes.src) || [], cw, ch);
      for (let li = 0; li < localDet.length; li++) {
        const ld = localDet[li];
        const lConf = Math.round((ld.mean || 0) * 100);
        const lTxt = cleanOcrLineText(ld.text || "");
        const lMinConf = countCjkChars(lTxt) >= 2 ? 25 : 48;
        if (!lTxt || lConf < lMinConf || !isPlausibleOcrLine(lTxt, lConf, true, sourceLang, true)) continue;
        const fullBox = [
          bb.bbox[0] + (ld.bbox[0] / 1000) * (bb.bbox[2] - bb.bbox[0]),
          bb.bbox[1] + (ld.bbox[1] / 1000) * (bb.bbox[3] - bb.bbox[1]),
          bb.bbox[0] + (ld.bbox[2] / 1000) * (bb.bbox[2] - bb.bbox[0]),
          bb.bbox[1] + (ld.bbox[3] / 1000) * (bb.bbox[3] - bb.bbox[1])
        ];
        const overlaps = collectedLines.some((exLine) => {
          const ov = computeBboxOverlap(fullBox, exLine.bbox);
          return ov.iou >= 0.25 || ov.containment >= 0.5;
        });
        if (!overlaps) {
          coveredBubbleIndices.add(bi);
          collectedLines.push({
            text: lTxt,
            conf: lConf,
            score: Math.round((ld.mean || 0) * 1000) / 1000,
            inBubble: true,
            bbox: fullBox
          });
        }
      }
      if (!coveredBubbleIndices.has(bi) && typeof engine.recognizeDirectCrop === "function") {
        // Direct interior crop recognition bypassing DBNet when handwritten brushstrokes break apart
        const inX = Math.max(2, Math.round(cw * 0.1));
        const inY = Math.max(2, Math.round(ch * 0.1));
        const icw = cw - inX * 2;
        const ich = ch - inY * 2;
        if (icw >= 16 && ich >= 16) {
          const dCanv = document.createElement("canvas");
          dCanv.width = icw;
          dCanv.height = ich;
          const dCtx = dCanv.getContext("2d", { willReadFrequently: true });
          dCtx.drawImage(cCanv, inX, inY, icw, ich, 0, 0, icw, ich);
          const dRes = await engine.recognizeDirectCrop(dCanv, bh >= bw * 1.15).catch((err) => {
            console.warn("[VietLens][OCR] direct-crop rec failed:", err && err.message ? err.message : err);
            return null;
          });
          const dTxt = cleanOcrLineText((dRes && dRes.text) || "");
          const dConf = Math.round(((dRes && dRes.mean) || 0) * 100);
          const dHasKana = KANA_CHAR_RE.test(dTxt);
          const dMinConf = dHasKana ? 34 : 68;
          if (dTxt && dConf >= dMinConf && isPlausibleOcrLine(dTxt, dConf, true, sourceLang, true)) {
            coveredBubbleIndices.add(bi);
            const padPctY = (bb.bbox[2] - bb.bbox[0]) * 0.1;
            const padPctX = (bb.bbox[3] - bb.bbox[1]) * 0.1;
            collectedLines.push({
              text: dTxt,
              conf: dConf,
              score: Math.round(((dRes && dRes.mean) || 0) * 1000) / 1000,
              inBubble: true,
              bbox: [
                bb.bbox[0] + padPctY,
                bb.bbox[1] + padPctX,
                bb.bbox[2] - padPctY,
                bb.bbox[3] - padPctX
              ]
            });
          }
        }
      }
    }
  }

  // Fallback for bright/dark speech bubbles still missed by PP-OCRv5
  if (isComicScene && activeBubbles.length > coveredBubbleIndices.size) {
    await collectMissedBubbleLinesWithTesseract(
      bitmap,
      w,
      h,
      activeBubbles,
      coveredBubbleIndices,
      sourceLang,
      hasCjkContext,
      collectedLines,
      {
        allowBrightHorizontal: true,
        maxCrops: 4,
        lowConfRegions
      }
    );
  }

  // Dark-background white/glowing-text fallback powered by PP-OCRv5
  const invLang = sourceLang === "zh" ? "zh" : isComicScene ? "ja" : "zh";
  await runDarkCardInvertedPass(
    engine,
    bitmap,
    w,
    h,
    imgData,
    dw,
    dh,
    activeBubbles,
    invLang,
    collectedLines,
    lowConfRegions,
    imageSceneMode
  );

  return {
    ok: true,
    engine: "ppocr-v5-onnx",
    width: w,
    height: h,
    lines: collectedLines,
    lowConfRegions,
    bubbles: activeBubbles
  };
}

async function detectImageTextWithWasm(imageBase64, mimeType, sourceLang, bubbles, imageSceneMode) {
  const wasmStartMs = Date.now();
  const bitmap = await base64ToBitmap(imageBase64, mimeType);
  const w = Math.max(1, bitmap.width);
  const h = Math.max(1, bitmap.height);
  const bubbleList = Array.isArray(bubbles) ? bubbles : [];

  let effectiveLang = sourceLang || "auto";

  let ppocrError = "";
  try {
    // Primary neural detector/OCR (PaddleOCR v4 ONNX det + rec, or det + jpn_vert for Japanese)
    if (hasPpocrRuntime()) {
      try {
        const ppRes = await detectImageTextWithPpocr(bitmap, w, h, effectiveLang, bubbleList, imageSceneMode);
        console.info("[VietLens][OCR] offscreen done:", {
          engine: ppRes && ppRes.engine,
          lines: ppRes && Array.isArray(ppRes.lines) ? ppRes.lines.length : 0,
          bubbles: ppRes && Array.isArray(ppRes.bubbles) ? ppRes.bubbles.length : 0
        });
        return ppRes;
      } catch (ppErr) {
        ppocrError = ppErr && ppErr.message ? String(ppErr.message) : String(ppErr || "PP-OCRv5 error");
        console.error(
          "[VietLens][OCR] PP-OCRv5 failed, falling back to Tesseract:",
          ppErr,
          ppErr && ppErr.stack
        );
      }
    }

    const coveredBubbleIndices = new Set();
    const collectedLines = [];
    let hasCjkContext = false;

    if (effectiveLang === "ja" && bubbleList.length > 0) {
      await collectMissedBubbleLinesWithTesseract(
        bitmap,
        w,
        h,
        bubbleList,
        coveredBubbleIndices,
        "ja",
        true,
        collectedLines,
        { allowBrightHorizontal: true, maxCrops: 6, overrideVertical: true }
      );
      if (collectedLines.length > 0) hasCjkContext = true;
    }

    // Fallback whole-page pass using horizontal language model (PSM 11 works reliably with jpn/chi_sim, not jpn_vert)
    const fullScale = w < 750 ? Math.min(1.5, 750 / w) : 1;
    const fw = Math.max(1, Math.round(w * fullScale));
    const fh = Math.max(1, Math.round(h * fullScale));
    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = fw;
    fullCanvas.height = fh;
    const fctx = fullCanvas.getContext("2d", { willReadFrequently: true });
    fctx.drawImage(bitmap, 0, 0, fw, fh);
    const fullImgData = fctx.getImageData(0, 0, fw, fh);

    const fullLang = effectiveLang === "ja" ? "jpn" : effectiveLang === "en" ? "eng" : "chi_sim";
    const fullRes = await runTesseractRecognize(fullLang, "11", fullCanvas, 12000);
    const rawFullLines = extractLinesFromTesseractResult(fullRes, 20);
    const lowConfRegions = [];

    const fullMapped = [];
    let cjkLineCount = collectedLines.length;
    for (let j = 0; j < rawFullLines.length; j++) {
      const fl = rawFullLines[j];
      const ny1 = Math.round(Math.max(0, Math.min(1000, (fl.bbox.y0 / fh) * 1000)) * 10) / 10;
      const nx1 = Math.round(Math.max(0, Math.min(1000, (fl.bbox.x0 / fw) * 1000)) * 10) / 10;
      const ny2 = Math.round(Math.max(ny1 + 2, Math.min(1000, (fl.bbox.y1 / fh) * 1000)) * 10) / 10;
      const nx2 = Math.round(Math.max(nx1 + 2, Math.min(1000, (fl.bbox.x1 / fw) * 1000)) * 10) / 10;
      const bIdx = findContainingBubbleIndex(ny1, nx1, ny2, nx2, bubbleList);
      if (fl.conf < MIN_BUBBLE_OCR_CONF) {
        if (bIdx >= 0) {
          lowConfRegions.push({
            bbox: bubbleList[bIdx].bbox.slice(),
            isDark: Boolean(bubbleList[bIdx].isDark),
            confidence: Math.round(fl.conf) / 100,
            ocrText: fl.text
          });
        }
        continue;
      }
      if (countCjkChars(fl.text) > 0 && fl.conf >= MIN_BUBBLE_OCR_CONF) cjkLineCount++;
      fullMapped.push({
        text: fl.text,
        conf: fl.conf,
        score: Math.round(fl.conf) / 100,
        inBubble: bIdx >= 0,
        bubbleIdx: bIdx,
        bbox: [ny1, nx1, ny2, nx2]
      });
    }

    hasCjkContext = cjkLineCount >= 1;
    for (let j = 0; j < fullMapped.length; j++) {
      const item = fullMapped[j];
      if (!isPlausibleOcrLine(item.text, item.conf, item.inBubble, effectiveLang, hasCjkContext)) continue;
      if (item.bubbleIdx >= 0 && coveredBubbleIndices.has(item.bubbleIdx)) continue;

      let overlapsExisting = false;
      for (let e = 0; e < collectedLines.length; e++) {
        const ov = computeBboxOverlap(item.bbox, collectedLines[e].bbox);
        if (ov.iou > 0.25 || ov.containment >= 0.45) {
          overlapsExisting = true;
          break;
        }
      }
      if (overlapsExisting) continue;

      if (item.bubbleIdx >= 0) coveredBubbleIndices.add(item.bubbleIdx);
      collectedLines.push({
        text: item.text,
        conf: item.conf,
        score: item.score,
        inBubble: item.inBubble,
        bbox: item.bbox
      });
    }

    // 2) White-on-color / dark-banner inversion pass (skip when full pass already consumed >10s)
    if (Date.now() - wasmStartMs < 10000 && (hasSignificantChromaticPixels(fullImgData) || collectedLines.length < 4)) {
      const invCanvas = buildHighLumInvertedCanvas(fullImgData, fw, fh);
      const invRes = await runTesseractRecognize(fullLang, "11", invCanvas, 9000).catch(() => null);
      const rawInvLines = invRes ? extractLinesFromTesseractResult(invRes, MIN_BUBBLE_OCR_CONF) : [];
      const hasCjkOrInv = hasCjkContext || rawInvLines.some((r) => countCjkChars(r.text) > 0 && r.conf >= MIN_BUBBLE_OCR_CONF);

      for (let j = 0; j < rawInvLines.length; j++) {
        const il = rawInvLines[j];
        const ny1 = Math.round(Math.max(0, Math.min(1000, (il.bbox.y0 / fh) * 1000)) * 10) / 10;
        const nx1 = Math.round(Math.max(0, Math.min(1000, (il.bbox.x0 / fw) * 1000)) * 10) / 10;
        const ny2 = Math.round(Math.max(ny1 + 2, Math.min(1000, (il.bbox.y1 / fh) * 1000)) * 10) / 10;
        const nx2 = Math.round(Math.max(nx1 + 2, Math.min(1000, (il.bbox.x1 / fw) * 1000)) * 10) / 10;
        const invBox = [ny1, nx1, ny2, nx2];

        const bIdx = findContainingBubbleIndex(ny1, nx1, ny2, nx2, bubbleList);
        if (!isPlausibleOcrLine(il.text, il.conf, bIdx >= 0, effectiveLang, hasCjkOrInv)) continue;

        let overlapsExisting = false;
        for (let e = 0; e < collectedLines.length; e++) {
          const ov = computeBboxOverlap(invBox, collectedLines[e].bbox);
          if (ov.iou >= 0.25 || ov.containment >= 0.45) {
            overlapsExisting = true;
            break;
          }
        }
        if (overlapsExisting) continue;
        if (bIdx >= 0) coveredBubbleIndices.add(bIdx);
        collectedLines.push({
          text: il.text,
          conf: il.conf,
          score: Math.round(il.conf) / 100,
          inBubble: bIdx >= 0,
          bbox: invBox
        });
      }
    }

    // 3) Vertical & missed bubble crop pass (bounded to 6 crops and remaining 22s tile budget)
    if (Date.now() - wasmStartMs < 18000 && bubbleList.length > coveredBubbleIndices.size) {
      await collectMissedBubbleLinesWithTesseract(
        bitmap,
        w,
        h,
        bubbleList,
        coveredBubbleIndices,
        effectiveLang,
        hasCjkContext,
        collectedLines,
        { allowBrightHorizontal: true, maxCrops: 6, overrideVertical: effectiveLang === "ja" }
      ).catch(() => {});
    }

    console.info("[VietLens][OCR] offscreen done:", {
      engine: "browser-wasm-ocr",
      lines: collectedLines.length,
      ppocrError: ppocrError || undefined
    });
    return {
      ok: true,
      engine: "browser-wasm-ocr",
      width: w,
      height: h,
      lines: collectedLines,
      lowConfRegions,
      ppocrError: ppocrError || undefined
    };
  } finally {
    bitmap.close();
  }
}

function formatShortStack(err) {
  const raw = err && typeof err.stack === "string" ? err.stack : "";
  return raw ? raw.split("\n").slice(0, 6).join("\n") : "";
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  try {
    if (!msg || msg.target !== "offscreen") return false;

    if (msg.type === "vl:offscreen-capabilities") {
      detectBrowserCapabilities()
        .then((caps) => sendResponse({ ok: true, caps }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err || "capabilities error"),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (msg.type === "vl:offscreen-translate") {
      translateBatchWithBrowser(msg.texts || [], msg.sourceLang)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (msg.type === "vl:offscreen-mt-translate") {
      ensureMtRunnerLoaded()
        .then((runner) => runner.translateBatch(msg.modelKey || "moxhimt-30", msg.texts || []))
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (msg.type === "vl:offscreen-mt-dispose") {
      if (globalThis.VietLensMtRunner && typeof globalThis.VietLensMtRunner.disposeActiveModel === "function") {
        globalThis.VietLensMtRunner.disposeActiveModel()
          .then(() => sendResponse({ ok: true }))
          .catch((err) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              stack: formatShortStack(err)
            })
          );
        return true;
      }
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "vl:offscreen-mt-status") {
      sendResponse({
        ok: true,
        status: globalThis.VietLensMtRunner
          ? globalThis.VietLensMtRunner.getStatus()
          : { ready: false, activeModelId: null, activeDevice: null, availableModels: ["moxhimt-30", "vp2vi"] }
      });
      return false;
    }

    if (msg.type === "vl:offscreen-detect-lang") {
      detectWithBrowser(msg.text || "")
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err || "detect-lang error"),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (msg.type === "vl:offscreen-ocr") {
      if (msg.mode === "wasm") {
        detectImageTextWithWasm(msg.imageBase64, msg.mimeType, msg.sourceLang, msg.bubbles, msg.imageSceneMode)
          .then(sendResponse)
          .catch((err) => {
            console.error("[VietLens][OCR] vl:offscreen-ocr (wasm) failed:", err, err && err.stack);
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              stack: formatShortStack(err)
            });
          });
        return true;
      }
      detectImageTextWithBrowser(msg.imageBase64, msg.mimeType)
        .then(sendResponse)
        .catch((err) => {
          console.error("[VietLens][OCR] vl:offscreen-ocr (browser) failed:", err, err && err.stack);
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            stack: formatShortStack(err)
          });
        });
      return true;
    }

    if (msg.type === "vl:offscreen-yolo-bubbles") {
      if (yoloBubblesUnavailable || ppocrUnavailable) {
        sendResponse({ ok: false, error: "YOLO bubble model unavailable" });
        return false;
      }
      (async () => {
        const bitmap = await base64ToBitmap(msg.imageBase64, msg.mimeType);
        try {
          const w = Math.max(1, bitmap.width);
          const h = Math.max(1, bitmap.height);
          const maxDim = Math.max(w, h);
          const scale = maxDim > 1600 ? 1600 / maxDim : 1;
          const dw = Math.max(32, Math.round(w * scale));
          const dh = Math.max(32, Math.round(h * scale));
          const canvas = document.createElement("canvas");
          canvas.width = dw;
          canvas.height = dh;
          canvas.getContext("2d", { willReadFrequently: true }).drawImage(bitmap, 0, 0, dw, dh);
          const engine = await getPpocrEngine();
          const yoloBubbles = await withTimeout(
            engine.detectYoloBubbles(canvas, dw, dh, { scoreThreshold: 0.30, iouThreshold: 0.45 }),
            15000,
            "YOLO bubble detect"
          );
          return { ok: true, bubbles: yoloBubbles };
        } catch (err) {
          const m = err && err.message ? err.message : String(err || "");
          console.error("[VietLens][OCR] vl:offscreen-yolo-bubbles failed:", err, err && err.stack);
          if (/HTTP 404|Failed to fetch|ERR_FILE_NOT_FOUND|unavailable|not found/i.test(m)) {
            yoloBubblesUnavailable = true;
          }
          throw err;
        } finally {
          bitmap.close();
        }
      })()
        .then(sendResponse)
        .catch((err) => {
          console.error("[VietLens][OCR] vl:offscreen-yolo-bubbles response error:", err, err && err.stack);
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            stack: formatShortStack(err)
          });
        });
      return true;
    }

    return false;
  } catch (syncErr) {
    const msgErr = syncErr instanceof Error ? syncErr.message : String(syncErr || "offscreen onMessage error");
    const stack = formatShortStack(syncErr);
    console.error("[VietLens][OCR] offscreen onMessage sync error:", msgErr, stack);
    try {
      sendResponse({ ok: false, error: msgErr, stack });
    } catch (_respErr) {
      // ignore closed message port
    }
    return false;
  }
});
