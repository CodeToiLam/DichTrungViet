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
    pairs: { en: enReady, ja: jaReady, zh: zhReady }
  };
}

async function getTranslator(sourceLanguage, targetLanguage = "vi") {
  const key = `${sourceLanguage}->${targetLanguage}`;
  if (translatorCache.has(key)) return translatorCache.get(key);

  if (typeof globalThis.Translator === "function") {
    if (typeof globalThis.Translator.availability === "function") {
      const av = await globalThis.Translator.availability({ sourceLanguage, targetLanguage }).catch(() => "unavailable");
      if (av === "unavailable") return null;
    }
    const tr = await globalThis.Translator.create({ sourceLanguage, targetLanguage });
    translatorCache.set(key, tr);
    return tr;
  }

  if (targetLanguage === "vi" && globalThis.translation && typeof globalThis.translation.createTranslator === "function") {
    const tr = await globalThis.translation.createTranslator({ sourceLanguage, targetLanguage: "vi" });
    translatorCache.set(key, tr);
    return tr;
  }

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

  // Cap active WASM workers to 2 to keep browser memory compact
  while (tessWorkerCache.size >= 2) {
    const oldestKey = tessWorkerCache.keys().next().value;
    const oldestPromise = tessWorkerCache.get(oldestKey);
    tessWorkerCache.delete(oldestKey);
    Promise.resolve(oldestPromise)
      .then((wk) => wk && typeof wk.terminate === "function" && wk.terminate())
      .catch(() => {});
  }

  const createPromise = globalThis.Tesseract.createWorker(langCode, 1, {
    workerPath: chrome.runtime.getURL("ocr/worker.min.js"),
    corePath: chrome.runtime.getURL("ocr/tesseract-core-simd-lstm.wasm.js"),
    langPath: chrome.runtime.getURL("ocr/lang"),
    workerBlobURL: false,
    cacheMethod: "none",
    gzip: true
  }).catch((err) => {
    tessWorkerCache.delete(langCode);
    throw err;
  });

  tessWorkerCache.set(langCode, createPromise);
  return createPromise;
}

const MIN_OCR_SCORE = 0.75;
const MIN_OCR_CONF = 75;
const MIN_OUTSIDE_BUBBLE_OCR_CONF = 72;
const MIN_BUBBLE_OCR_CONF = 55;
const HANZI_CHAR_RE = /[\u4E00-\u9FFF]/;
const KANA_CHAR_RE = /[\u3040-\u30FF]/;
const CJK_OR_KANA_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
const DIMENSION_ONLY_RE = /\b\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?(?:\s*[xX×*]\s*\d+(?:\.\d+)?)?\b/g;

function countCjkChars(text) {
  const m = String(text || "").match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g);
  return m ? m.length : 0;
}

function isPlausibleOcrLine(text, conf, inBubble, sourceLang, _hasCjkContext) {
  if (!text) return false;
  const cjkCount = countCjkChars(text);
  const compact = text.replace(/\s+/g, "");
  const noiseCount = (compact.match(/[?？ヽゝ々・_|~^\\/]/g) || []).length;
  const noiseRatio = noiseCount / Math.max(1, compact.length);

  let minRequiredConf;
  if (cjkCount >= 4 && noiseRatio < 0.25) {
    minRequiredConf = 45;
  } else if (inBubble) {
    minRequiredConf = cjkCount >= 2 ? MIN_BUBBLE_OCR_CONF : MIN_OCR_CONF;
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

function buildHighLumInvertedCanvas(srcImgData, fw, fh) {
  const outCanvas = document.createElement("canvas");
  outCanvas.width = fw;
  outCanvas.height = fh;
  const octx = outCanvas.getContext("2d");
  const outImg = octx.createImageData(fw, fh);
  const src = srcImgData.data;
  const dst = outImg.data;
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i], g = src[i + 1], b = src[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const sat = maxC - minC;
    let v = 255;
    if (lum >= 202 && sat <= 68) {
      v = 0;
    } else if (lum >= 172 && sat <= 82) {
      v = Math.max(0, Math.min(255, Math.round((255 - lum) * 1.5)));
    }
    dst[i] = v;
    dst[i + 1] = v;
    dst[i + 2] = v;
    dst[i + 3] = 255;
  }
  octx.putImageData(outImg, 0, 0);
  return outCanvas;
}

let ppocrEnginePromise = null;

function hasPpocrRuntime() {
  return (
    typeof globalThis.ort === "object" &&
    globalThis.ort !== null &&
    typeof globalThis["esearch-ocr"] === "object" &&
    globalThis["esearch-ocr"] !== null
  );
}

function canUsePpocr(sourceLang) {
  return sourceLang !== "ja" && hasPpocrRuntime();
}

async function getPpocrEngine() {
  if (ppocrEnginePromise) return ppocrEnginePromise;
  const ocrMod = globalThis["esearch-ocr"];
  const ort = globalThis.ort;
  if (!ocrMod || !ort) {
    throw new Error("Không tìm thấy PaddleOCR ONNX runtime.");
  }

  ppocrEnginePromise = (async () => {
    const baseUrl = chrome.runtime.getURL("ocr/ppocr/");
    if (ort.env && ort.env.wasm) {
      ort.env.wasm.wasmPaths = baseUrl;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
    }

    if (typeof ocrMod.setOCREnv === "function") {
      ocrMod.setOCREnv({
        canvas: (cw, ch) => {
          const c = document.createElement("canvas");
          c.width = cw;
          c.height = ch;
          return c;
        },
        imageData: (arr, cw, ch) => new ImageData(arr, cw, ch)
      });
    }

    const [detBuf, recBuf, dictTxt] = await Promise.all([
      fetch(`${baseUrl}ch_PP-OCRv4_det_infer.onnx`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading PP-OCRv4 det`);
        return r.arrayBuffer();
      }),
      fetch(`${baseUrl}ch_PP-OCRv4_rec_infer.onnx`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading PP-OCRv4 rec`);
        return r.arrayBuffer();
      }),
      fetch(`${baseUrl}ppocr_keys_v1.txt`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading ppocr keys`);
        return r.text();
      })
    ]);

    return await ocrMod.init({
      det: { input: new Uint8Array(detBuf) },
      rec: { input: new Uint8Array(recBuf), decodeDic: dictTxt },
      ort
    });
  })().catch((err) => {
    ppocrEnginePromise = null;
    throw err;
  });

  return ppocrEnginePromise;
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
  let extraCrops = 0;

  for (let i = 0; i < bubbleList.length && extraCrops < maxCrops; i++) {
    const bubble = bubbleList[i];
    if (!bubble || !Array.isArray(bubble.bbox) || bubble.bbox.length < 4) continue;
    const rawSx = Math.max(0, Math.floor((bubble.bbox[1] / 1000) * w));
    const rawSy = Math.max(0, Math.floor((bubble.bbox[0] / 1000) * h));
    const rawEx = Math.min(w, Math.ceil((bubble.bbox[3] / 1000) * w));
    const rawEy = Math.min(h, Math.ceil((bubble.bbox[2] / 1000) * h));
    const rawSw = rawEx - rawSx;
    const rawSh = rawEy - rawSy;
    if (rawSw < 22 || rawSh < 20) continue;

    const isVertical = rawSh >= rawSw * 1.05 && sourceLang !== "en";
    if (coveredBubbleIndices.has(i) && !(overrideVertical && isVertical)) continue;
    const isSolidBrightBubble =
      allowBrightHorizontal && !bubble.isDark && (bubble.fillRatio === undefined || bubble.fillRatio >= 0.48);
    if (!isVertical && !bubble.isDark && !isSolidBrightBubble) continue;

    // Inset bright bubbles by 8% to strip black outline border stroke that hurts Tesseract PSM 6
    const insetX = !bubble.isDark ? Math.min(12, Math.floor(rawSw * 0.08)) : 0;
    const insetY = !bubble.isDark ? Math.min(12, Math.floor(rawSh * 0.08)) : 0;
    const sx = rawSx + insetX;
    const sy = rawSy + insetY;
    const sw = Math.max(12, rawSw - insetX * 2);
    const sh = Math.max(12, rawSh - insetY * 2);

    extraCrops++;
    const scale = sw < 240 ? Math.min(2.4, 240 / sw) : 1;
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
        px[k] = 255 - px[k];
        px[k + 1] = 255 - px[k + 1];
        px[k + 2] = 255 - px[k + 2];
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
      langCode = isVertical ? "jpn_vert" : "jpn";
    } else if (sourceLang === "en") {
      langCode = "eng";
    } else if (isVertical) {
      langCode = "chi_sim_vert";
    }
    const psm = isVertical ? "5" : "6";

    const worker = await getTesseractWorker(langCode);
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const res = await worker.recognize(canvas, {}, { blocks: true });
    const minCropConf = bubble.isDark
      ? MIN_OCR_CONF
      : langCode.startsWith("jpn")
      ? 42
      : MIN_BUBBLE_OCR_CONF;
    const cropLines = extractLinesFromTesseractResult(res, minCropConf);

    const newCropResults = [];
    for (let j = 0; j < cropLines.length; j++) {
      const cl = cropLines[j];
      const cjkCount = countCjkChars(cl.text);
      if (bubble.isDark && cjkCount < 2 && cl.conf < 80) continue;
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
        bbox: [ny1, nx1, ny2, nx2]
      });
    }

    if (newCropResults.length > 0 && overrideVertical && isVertical && coveredBubbleIndices.has(i)) {
      // Replace broken horizontal-pass fragments inside this vertical bubble with vertical-pass lines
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
  const tagged = detBoxes.map((d) => {
    const bb = d.bbox;
    const cy = (bb[0] + bb[2]) / 2;
    const cx = (bb[1] + bb[3]) / 2;
    let bIdx = findContainingBubbleIndex(bb[0], bb[1], bb[2], bb[3], bubbleList);
    if (bIdx >= 0 && bubbleList[bIdx] && bubbleList[bIdx].isDark) {
      bIdx = -1;
    }
    const pxW = ((bb[3] - bb[1]) / 1000) * w;
    const pxH = ((bb[2] - bb[0]) / 1000) * h;
    return {
      bbox: bb.slice(),
      bubbleIdx: bIdx,
      isVert: pxH > pxW * 1.15,
      cy,
      cx
    };
  });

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
        if (seedBIdx >= 0 && cand.bubbleIdx >= 0 && cand.bubbleIdx !== seedBIdx) continue;

        let match = false;
        const nextH = Math.max(union[2], cand.bbox[2]) - Math.min(union[0], cand.bbox[0]);
        const nextW = Math.max(union[3], cand.bbox[3]) - Math.min(union[1], cand.bbox[1]);
        if (nextH <= 880 && nextW <= 760) {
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

async function recognizeSingleDetRegionWithTesseract(bitmap, w, h, region, langPrefix) {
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
  const targetMin = (region.colCount || 1) >= 2 ? 360 : 240;
  const scale = minSide < targetMin ? Math.min(2.6, targetMin / Math.max(12, minSide)) : 1;
  const pad = Math.min(sw, sh) < 55 ? 24 : 18;
  const cw = Math.max(1, Math.round(sw * scale) + pad * 2);
  const ch = Math.max(1, Math.round(sh * scale) + pad * 2);

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(bitmap, sx, sy, sw, sh, pad, pad, cw - pad * 2, ch - pad * 2);

  // Gentle contrast stretch preserving thin anti-aliased Kana strokes
  const imgData = ctx.getImageData(pad, pad, cw - pad * 2, ch - pad * 2);
  const px = imgData.data;
  let darkCount = 0;
  let totalSample = 0;
  for (let k = 0; k < px.length; k += 16) {
    const lum = 0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2];
    if (lum < 128) darkCount++;
    totalSample++;
  }
  const isDarkBg = totalSample > 0 && darkCount / totalSample > 0.55;
  for (let k = 0; k < px.length; k += 4) {
    const r = px[k], g = px[k + 1], b = px[k + 2];
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const sat = maxC - minC;
    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let v;
    if (!isDarkBg && sat > 52 && lum > 95 && r > g + 20 && r > b + 15) {
      // Strip red hearts, pink blush hatching, and reddish decorations without erasing dark/gray JPG text strokes
      v = 255;
    } else {
      if (isDarkBg) lum = 255 - lum;
      v = lum >= 220 ? 255 : lum <= 105 ? 0 : Math.round(((lum - 105) / 115) * 255);
    }
    px[k] = v;
    px[k + 1] = v;
    px[k + 2] = v;
  }
  ctx.putImageData(imgData, pad, pad);

  const useVert = region.isVert || sh >= sw * 0.95;
  const langCode = langPrefix === "ja" ? (useVert ? "jpn_vert" : "jpn") : (useVert ? "chi_sim_vert" : "chi_sim");
  const psm = useVert ? "5" : "6";

  const worker = await getTesseractWorker(langCode);
  await worker.setParameters({ tessedit_pageseg_mode: psm });
  const res = await worker.recognize(canvas, {}, { blocks: true });
  let rawLines = extractLinesFromTesseractResult(res, 42);
  if (rawLines.length === 0) {
    rawLines = extractLinesFromTesseractResult(res, 32);
  }
  // Single narrow 1-column Japanese strips often return empty under PSM 5; retry PSM 6 (uniform block)
  if (rawLines.length === 0 && useVert) {
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    const psm6Res = await worker.recognize(canvas, {}, { blocks: true });
    rawLines = extractLinesFromTesseractResult(psm6Res, 32);
  }
  if (rawLines.length === 0 && useVert && (region.colCount || 1) === 1 && sw >= sh * 0.65) {
    const horizLang = langPrefix === "ja" ? "jpn" : "chi_sim";
    const horizWorker = await getTesseractWorker(horizLang);
    await horizWorker.setParameters({ tessedit_pageseg_mode: "6" });
    const hRes = await horizWorker.recognize(canvas, {}, { blocks: true });
    rawLines = extractLinesFromTesseractResult(hRes, 35);
  }
  if (rawLines.length === 0) return null;

  // Order columns right-to-left for vertical Japanese/Chinese, top-to-bottom for horizontal
  const ordered = rawLines.slice().sort((a, b) => {
    if (useVert) {
      const ax = (a.bbox.x0 + a.bbox.x1) / 2;
      const bx = (b.bbox.x0 + b.bbox.x1) / 2;
      if (Math.abs(ax - bx) > 10) return bx - ax;
      return a.bbox.y0 - b.bbox.y0;
    }
    return a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0;
  });

  const joined = ordered.map((l) => l.text.trim()).filter(Boolean).join("");
  const cleaned = cleanOcrLineText(joined);
  if (!cleaned || !CJK_OR_KANA_RE.test(cleaned)) return null;

  const avgConf = Math.round(
    ordered.reduce((acc, l) => acc + l.conf, 0) / Math.max(1, ordered.length)
  );
  const regionInBubble = Boolean(region && region.bubbleIdx != null && region.bubbleIdx >= 0);
  const cjkCount = countCjkChars(cleaned);
  const compactLen = cleaned.replace(/\s+/g, "").length;
  const noiseCount = (cleaned.match(/[?？ヽゝ々・_|~^\\/]/g) || []).length;
  const noiseRatio = noiseCount / Math.max(1, compactLen);

  // If >= 4 valid CJK/Kana chars and < 25% noise, accept down to rawConf >= 45 regardless of inBubble.
  // Only apply >= 72 threshold to short (<= 3 char) outside-bubble snippets.
  if (cjkCount >= 4 && noiseRatio < 0.25) {
    if (avgConf < 45) return null;
  } else if (!regionInBubble) {
    if (compactLen <= 1) return null;
    if (compactLen <= 3 && avgConf < MIN_OUTSIDE_BUBBLE_OCR_CONF) return null;
    if (noiseRatio >= 0.35 && cjkCount < 4) return null;
  }

  // Reject 1-char artwork noise unless confident; allow 2+ Kana chars inside DBNet bubble regions
  const kanaMatches = cleaned.match(/[\u3040-\u30FF]/g);
  const kanaCount = kanaMatches ? kanaMatches.length : 0;
  if (cjkCount <= 1 && cleaned.length <= 2 && kanaCount < 2 && avgConf < 78) return null;

  return {
    text: cleaned,
    conf: regionInBubble ? Math.max(avgConf, 65) : avgConf,
    rawConf: avgConf,
    score: (regionInBubble ? Math.max(avgConf, 65) : avgConf) / 100,
    inBubble: regionInBubble,
    lockedRegion: true,
    bbox: [
      Math.round(region.bbox[0] * 10) / 10,
      Math.round(region.bbox[1] * 10) / 10,
      Math.round(region.bbox[2] * 10) / 10,
      Math.round(region.bbox[3] * 10) / 10
    ]
  };
}

async function recognizeDetRegionsDetailed(bitmap, w, h, regions, langPrefix) {
  if (
    typeof globalThis.Tesseract !== "object" ||
    globalThis.Tesseract === null ||
    typeof globalThis.Tesseract.createWorker !== "function"
  ) {
    return { lines: [], lowConfRegions: [] };
  }
  const lines = [];
  const lowConfRegions = [];
  const limit = Math.min(28, regions.length);
  for (let i = 0; i < limit; i++) {
    const reg = regions[i];
    const res = await recognizeSingleDetRegionWithTesseract(bitmap, w, h, reg, langPrefix);
    if (res) {
      lines.push(res);
      const trueConf = Number.isFinite(res.rawConf) ? res.rawConf : res.conf;
      if (trueConf < 50 && reg && Array.isArray(reg.bbox)) {
        lowConfRegions.push({
          bbox: reg.bbox.slice(),
          isDark: false,
          confidence: Math.max(0, Math.min(1, trueConf / 100)),
          ocrText: res.text || ""
        });
      }
    } else if (reg && Array.isArray(reg.bbox)) {
      lowConfRegions.push({
        bbox: reg.bbox.slice(),
        isDark: false,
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

async function detectImageTextWithPpocr(bitmap, w, h, sourceLang, bubbleList, imageSceneMode) {
  const engine = await getPpocrEngine();
  const maxDim = Math.max(w, h);
  const scale = maxDim > 1440 ? 1440 / maxDim : 1;
  const dw = Math.max(32, Math.round(w * scale));
  const dh = Math.max(32, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, dw, dh);
  const imgData = ctx.getImageData(0, 0, dw, dh);

  // Explicit Japanese mode: use DBNet det() ONLY + jpn_vert/jpn per clustered bubble,
  // then probe any uncovered speech bubbles (e.g. handwritten screams skipped by DBNet)
  if (sourceLang === "ja") {
    const detItems = await engine.det(imgData);
    const detBoxes = extractNormalizedDetBoxes(detItems, dw, dh);
    const regions = clusterDetBoxesIntoRegions(detBoxes, bubbleList, w, h, imgData, dw, dh);
    const jaDet = await recognizeDetRegionsDetailed(bitmap, w, h, regions, "ja");
    const jaCoveredBubbles = new Set();
    for (let k = 0; k < jaDet.lines.length; k++) {
      const lb = jaDet.lines[k].bbox;
      const bIdx = findContainingBubbleIndex(lb[0], lb[1], lb[2], lb[3], bubbleList);
      if (bIdx >= 0) jaCoveredBubbles.add(bIdx);
    }
    if (bubbleList.length > jaCoveredBubbles.size) {
      await collectMissedBubbleLinesWithTesseract(
        bitmap,
        w,
        h,
        bubbleList,
        jaCoveredBubbles,
        "ja",
        jaDet.lines.length > 0,
        jaDet.lines,
        { allowBrightHorizontal: true, maxCrops: 8, overrideVertical: true }
      );
    }
    return {
      ok: true,
      engine: "ppocr-det+jpn-vert",
      width: w,
      height: h,
      lines: jaDet.lines,
      lowConfRegions: jaDet.lowConfRegions
    };
  }

  const ocrRes = await engine.ocr(imgData);
  const srcList = (ocrRes && Array.isArray(ocrRes.src) && ocrRes.src) || [];
  const allDetBoxes = extractNormalizedDetBoxes(srcList, dw, dh);

  const coveredBubbleIndices = new Set();
  const mapped = [];
  const lowConfRegions = [];
  let cjkLineCount = 0;
  let vertDetCount = 0;
  let lowConfDetCount = 0;
  let repetitiveTrashCount = 0;

  for (let i = 0; i < allDetBoxes.length; i++) {
    const d = allDetBoxes[i];
    const [ny1, nx1, ny2, nx2] = d.bbox;
    if ((ny2 - ny1) * h > (nx2 - nx1) * w * 1.15) vertDetCount++;

    const mean = d.mean;
    const rawDetText = cleanOcrLineText(d.text || "");
    const bIdx = findContainingBubbleIndex(ny1, nx1, ny2, nx2, bubbleList);
    if (
      (Number.isFinite(mean) && mean < 0.8) ||
      (rawDetText && /^[啊阿唔呜哈呃哼呵呀哦喔一口日丨]+$/.test(rawDetText))
    ) {
      repetitiveTrashCount++;
    }
    if (!Number.isFinite(mean) || mean < MIN_OCR_SCORE) {
      lowConfDetCount++;
      if (Number.isFinite(mean) && mean < 0.6) {
        lowConfRegions.push({
          bbox: bIdx >= 0 ? bubbleList[bIdx].bbox.slice() : d.bbox.slice(),
          isDark: bIdx >= 0 ? Boolean(bubbleList[bIdx].isDark) : false,
          confidence: Math.max(0, Math.min(1, mean)),
          ocrText: rawDetText
        });
      }
      continue;
    }
    const text = rawDetText;
    if (!text) continue;

    const conf = Math.round(mean * 100);
    if (countCjkChars(text) > 0 && conf >= MIN_OCR_CONF) cjkLineCount++;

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

  // Auto-detect Japanese manga: PP-OCRv4's Chinese rec drops/scores low or hallucinates 啊/阿 on Japanese Kana;
  // in comic mode, probe jpn_vert even if sourceLang was left on "zh" when repetitive trash / low-mean is detected.
  const canProbeJa =
    !sourceLang ||
    sourceLang === "auto" ||
    (imageSceneMode === "comic" &&
      (repetitiveTrashCount >= 2 ||
        lowConfDetCount >= 2 ||
        (allDetBoxes.length > 0 && repetitiveTrashCount / allDetBoxes.length >= 0.4)));
  if (canProbeJa) {
    const shouldProbeJa =
      vertDetCount >= 1 ||
      lowConfDetCount >= 2 ||
      repetitiveTrashCount >= 2 ||
      (bubbleList.length >= 1 && collectedLines.length < bubbleList.length);
    if (shouldProbeJa && (allDetBoxes.length > 0 || bubbleList.length >= 1)) {
      const regions = clusterDetBoxesIntoRegions(allDetBoxes, bubbleList, w, h, imgData, dw, dh);
      const isJaManga = await detectJapaneseMangaInRegions(bitmap, w, h, regions, bubbleList).catch(() => false);
      if (isJaManga) {
        const jaDet = await recognizeDetRegionsDetailed(bitmap, w, h, regions, "ja");
        const jaCovered = new Set();
        for (let k = 0; k < jaDet.lines.length; k++) {
          const lb = jaDet.lines[k].bbox;
          const bIdx = findContainingBubbleIndex(lb[0], lb[1], lb[2], lb[3], bubbleList);
          if (bIdx >= 0) jaCovered.add(bIdx);
        }
        if (bubbleList.length > jaCovered.size) {
          await collectMissedBubbleLinesWithTesseract(
            bitmap,
            w,
            h,
            bubbleList,
            jaCovered,
            "ja",
            jaDet.lines.length > 0,
            jaDet.lines,
            { allowBrightHorizontal: true, maxCrops: 8, overrideVertical: true }
          );
        }
        if (jaDet.lines.length > 0) {
          return {
            ok: true,
            engine: "ppocr-det+jpn-vert",
            width: w,
            height: h,
            lines: jaDet.lines,
            lowConfRegions: jaDet.lowConfRegions
          };
        }
      }
    }
  }

  // Fallback ONLY for bright speech bubbles skipped by DBNet (e.g. faint single-char "啊……")
  await collectMissedBubbleLinesWithTesseract(
    bitmap,
    w,
    h,
    bubbleList,
    coveredBubbleIndices,
    sourceLang,
    hasCjkContext,
    collectedLines,
    { allowBrightHorizontal: true, maxCrops: 6 }
  );

  // Dark-background white-text fallback (catches white handwritten/caption labels on black gradient cards)
  if (collectedLines.length < 2 && sourceLang !== "en") {
    const px = imgData.data;
    let darkPx = 0;
    let totPx = 0;
    for (let k = 0; k < px.length; k += 16) {
      const lum = (0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2]) / 255;
      if (lum < 0.28) darkPx++;
      totPx++;
    }
    if (totPx > 0 && darkPx / totPx >= 0.22) {
      try {
        const invCanvas = buildHighLumInvertedCanvas(imgData, dw, dh);
        const invCtx = invCanvas.getContext("2d", { willReadFrequently: true });
        const invImgData = invCtx.getImageData(0, 0, dw, dh);
        const invDet = await engine.det(invImgData);
        const invBoxes = extractNormalizedDetBoxes(invDet, dw, dh);
        if (invBoxes.length > 0) {
          const invRegions = clusterDetBoxesIntoRegions(invBoxes, [], w, h, invImgData, dw, dh);
          const invLang = sourceLang === "zh" ? "zh" : "ja";
          const invRes = await recognizeDetRegionsDetailed(bitmap, w, h, invRegions, invLang);
          for (let il = 0; il < invRes.lines.length; il++) {
            const line = invRes.lines[il];
            const overlaps = collectedLines.some((ex) => {
              const ov = computeBboxOverlap(line.bbox, ex.bbox);
              return ov.iou >= 0.25 || ov.containment >= 0.45;
            });
            if (!overlaps) {
              collectedLines.push(Object.assign({}, line, { inBubble: false }));
            }
          }
          if (Array.isArray(invRes.lowConfRegions)) {
            for (let lr = 0; lr < invRes.lowConfRegions.length; lr++) {
              lowConfRegions.push(Object.assign({}, invRes.lowConfRegions[lr], { isDark: true }));
            }
          }
        }
      } catch {
        // Ignore inverted pass error
      }
    }
  }

  return {
    ok: true,
    engine: "ppocr-v4-onnx",
    width: w,
    height: h,
    lines: collectedLines,
    lowConfRegions
  };
}

async function detectImageTextWithWasm(imageBase64, mimeType, sourceLang, bubbles, imageSceneMode) {
  const bitmap = await base64ToBitmap(imageBase64, mimeType);
  const w = Math.max(1, bitmap.width);
  const h = Math.max(1, bitmap.height);
  const bubbleList = Array.isArray(bubbles) ? bubbles : [];

  let effectiveLang = sourceLang || "auto";

  try {
    // Primary neural detector/OCR (PaddleOCR v4 ONNX det + rec, or det + jpn_vert for Japanese)
    if (hasPpocrRuntime()) {
      try {
        return await detectImageTextWithPpocr(bitmap, w, h, effectiveLang, bubbleList, imageSceneMode);
      } catch (ppErr) {
        console.warn("[VietLens Offscreen] PP-OCRv4 fallback to Tesseract:", ppErr);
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
        { allowBrightHorizontal: true, maxCrops: 24, overrideVertical: true }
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
    const fullWorker = await getTesseractWorker(fullLang);
    await fullWorker.setParameters({ tessedit_pageseg_mode: "11" });
    const fullRes = await fullWorker.recognize(fullCanvas, {}, { blocks: true });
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

    // 2) White-on-color / dark-banner inversion pass (catches white pills, pink/blue/red/dark banners skipped by global Otsu)
    if (hasSignificantChromaticPixels(fullImgData) || collectedLines.length < 4) {
      const invCanvas = buildHighLumInvertedCanvas(fullImgData, fw, fh);
      const invRes = await fullWorker.recognize(invCanvas, {}, { blocks: true });
      const rawInvLines = extractLinesFromTesseractResult(invRes, MIN_BUBBLE_OCR_CONF);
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

    // 3) Vertical & missed bubble crop pass (up to 16 bubbles on manga pages)
    await collectMissedBubbleLinesWithTesseract(
      bitmap,
      w,
      h,
      bubbleList,
      coveredBubbleIndices,
      effectiveLang,
      hasCjkContext,
      collectedLines,
      { allowBrightHorizontal: true, maxCrops: 16, overrideVertical: effectiveLang === "ja" }
    );

    return {
      ok: true,
      engine: "browser-wasm-ocr",
      width: w,
      height: h,
      lines: collectedLines,
      lowConfRegions
    };
  } finally {
    bitmap.close();
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "vl:offscreen-capabilities") {
    detectBrowserCapabilities()
      .then((caps) => sendResponse({ ok: true, caps }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === "vl:offscreen-translate") {
    translateBatchWithBrowser(msg.texts || [], msg.sourceLang)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "vl:offscreen-detect-lang") {
    detectWithBrowser(msg.text || "")
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === "vl:offscreen-ocr") {
    if (msg.mode === "wasm") {
      detectImageTextWithWasm(msg.imageBase64, msg.mimeType, msg.sourceLang, msg.bubbles, msg.imageSceneMode)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      return true;
    }
    detectImageTextWithBrowser(msg.imageBase64, msg.mimeType)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
