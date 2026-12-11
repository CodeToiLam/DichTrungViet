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
    pairs: { en: enReady, ja: jaReady, zh: zhReady }
  };
}

async function getTranslator(sourceLanguage) {
  const key = `${sourceLanguage}->vi`;
  if (translatorCache.has(key)) return translatorCache.get(key);

  if (typeof globalThis.Translator === "function") {
    if (typeof globalThis.Translator.availability === "function") {
      const av = await globalThis.Translator.availability({ sourceLanguage, targetLanguage: "vi" });
      if (av === "unavailable") return null;
    }
    const tr = await globalThis.Translator.create({ sourceLanguage, targetLanguage: "vi" });
    translatorCache.set(key, tr);
    return tr;
  }

  if (globalThis.translation && typeof globalThis.translation.createTranslator === "function") {
    const tr = await globalThis.translation.createTranslator({ sourceLanguage, targetLanguage: "vi" });
    translatorCache.set(key, tr);
    return tr;
  }

  return null;
}

async function translateBatchWithBrowser(texts, sourceLanguage) {
  const tr = await getTranslator(sourceLanguage);
  if (!tr) return { ok: false, unsupported: true };
  const out = [];
  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] || "").trim();
    if (!t) {
      out.push("");
      continue;
    }
    const res = await tr.translate(t);
    out.push(typeof res === "string" && res.trim() ? res.trim() : t);
  }
  return { ok: true, translations: out };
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

async function detectImageTextWithBrowser(imageBase64, mimeType) {
  if (typeof globalThis.TextDetector !== "function") {
    return { ok: false, unsupported: true };
  }
  const clean = String(imageBase64 || "").replace(/^data:image\/[^;]+;base64,/, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType || "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    const detector = new globalThis.TextDetector();
    const detected = await detector.detect(bitmap);
    const w = Math.max(1, bitmap.width);
    const h = Math.max(1, bitmap.height);
    const lines = (detected || [])
      .filter((d) => d && d.rawValue && d.rawValue.trim() && d.boundingBox)
      .map((d) => {
        const b = d.boundingBox;
        return {
          text: d.rawValue.trim(),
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
    detectImageTextWithBrowser(msg.imageBase64, msg.mimeType)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
