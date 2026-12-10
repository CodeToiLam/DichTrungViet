"use strict";

const DEFAULT_SETTINGS = {
  geminiApiKey: "",
  displayMode: "replace", // "replace" | "bilingual" | "original"
  styleProfile: "vietphrase", // "vietphrase" | "google-smooth"
  sourceLang: "auto", // "auto" | "zh" | "ja" | "ko" | "en"
  autoDomains: [],
  mangaAutoTranslate: false,
  showImageHoverButton: true,
  glossary: [
    { source: "宗门", target: "Tông môn" },
    { source: "筑基", target: "Trúc Cơ" },
    { source: "剑意", target: "Kiếm Ý" }
  ]
};

// Short-term in-memory caches inside service worker (0ms when revisiting or scrolling back)
const TEXT_CACHE = new Map();
const TEXT_CACHE_MAX = 3000;
const IMAGE_CACHE = new Map();
const IMAGE_CACHE_MAX = 120;

async function getSettings() {
  const stored = await chrome.storage.local.get("vietlensSettings");
  return Object.assign({}, DEFAULT_SETTINGS, stored.vietlensSettings || {});
}

function setLru(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

async function ensureTabAndSend(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab && tab.url ? tab.url : "";
    if (!/^https?:\/\//i.test(url)) {
      throw new Error("Trang hệ thống trình duyệt không hỗ trợ dịch.");
    }
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["content.css"]
    }).catch(() => {});
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get("vietlensSettings");
  if (!existing.vietlensSettings) {
    await chrome.storage.local.set({ vietlensSettings: DEFAULT_SETTINGS });
  }

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "vl-translate-image",
      title: "VietLens: Dịch chữ trong ảnh này",
      contexts: ["image"]
    });
    chrome.contextMenus.create({
      id: "vl-toggle-page",
      title: "VietLens: Bật/Tắt dịch trang này",
      contexts: ["page"]
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === "vl-translate-image" && info.srcUrl) {
    ensureTabAndSend(tab.id, {
      type: "vl:context-translate-image",
      srcUrl: info.srcUrl
    }).catch(() => {});
  } else if (info.menuItemId === "vl-toggle-page") {
    ensureTabAndSend(tab.id, {
      type: "vl:toggle-page-translate"
    }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (command === "toggle-page-translate") {
    ensureTabAndSend(tab.id, { type: "vl:toggle-page-translate" }).catch(() => {});
  } else if (command === "toggle-manga-mode") {
    ensureTabAndSend(tab.id, { type: "vl:toggle-manga-mode" }).catch(() => {});
  }
});

// ============================================================================
// FREE STANDALONE TRANSLATOR (No Server & No API Key Required)
// ============================================================================

function mapGoogleSourceLang(sourceLang) {
  if (sourceLang === "zh") return "zh-CN";
  if (sourceLang === "ja" || sourceLang === "ko" || sourceLang === "en") return sourceLang;
  return "auto";
}

function applyGlossaryPostProcess(text, glossary) {
  let out = text;
  if (!Array.isArray(glossary) || glossary.length === 0) return out;
  for (let i = 0; i < glossary.length; i++) {
    const g = glossary[i];
    if (!g || !g.source || !g.target) continue;
    if (out.includes(g.source)) {
      out = out.split(g.source).join(g.target);
    }
  }
  return out;
}

async function callGoogleTranslateSingle(text, sl) {
  const params = new URLSearchParams();
  params.set("q", text);

  try {
    const resp = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=vi&dt=t`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: params.toString()
      }
    );
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const joined = data[0].map((seg) => (Array.isArray(seg) ? seg[0] || "" : "")).join("");
        if (joined.trim()) return joined.trim();
      }
    }
  } catch {
    // Fall through to secondary endpoint
  }

  try {
    const fallbackResp = await fetch(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=vi&q=${encodeURIComponent(text)}`
    );
    if (fallbackResp.ok) {
      const data = await fallbackResp.json();
      if (Array.isArray(data) && Array.isArray(data[0]) && typeof data[0][0] === "string") {
        return data[0][0].trim();
      }
      if (Array.isArray(data) && typeof data[0] === "string") {
        return data[0].trim();
      }
    }
  } catch {
    // Ignore
  }

  throw new Error("Không kết nối được dịch vụ dịch miễn phí (kiểm tra mạng).");
}

async function translateChunkFree(chunk, sl) {
  const cleaned = chunk.map((t) => String(t || "").replace(/[\r\n]+/g, " ").trim());
  if (cleaned.length === 1) {
    return [await callGoogleTranslateSingle(cleaned[0], sl)];
  }

  const joined = cleaned.join("\n");
  try {
    const result = await callGoogleTranslateSingle(joined, sl);
    const lines = result.split(/\r?\n/);
    if (lines.length === cleaned.length) {
      return lines.map((line, i) => line.trim() || cleaned[i]);
    }
  } catch {
    // Fall through to per-item fallback
  }

  // Safe per-item fallback with bounded concurrency (4)
  const out = new Array(cleaned.length);
  let cursor = 0;
  async function worker() {
    while (cursor < cleaned.length) {
      const idx = cursor++;
      out[idx] = await callGoogleTranslateSingle(cleaned[idx], sl);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

async function translateBatchFree(texts, sourceLang, glossary) {
  const sl = mapGoogleSourceLang(sourceLang);
  const exactMap = new Map();
  if (Array.isArray(glossary)) {
    for (const g of glossary) {
      if (g && g.source && g.target) {
        exactMap.set(String(g.source).trim(), String(g.target).trim());
      }
    }
  }

  const out = new Array(texts.length);
  const toTranslate = [];
  const toTranslateIdx = [];

  for (let i = 0; i < texts.length; i++) {
    const src = String(texts[i] || "").trim();
    if (exactMap.has(src)) {
      out[i] = exactMap.get(src);
    } else {
      toTranslate.push(src);
      toTranslateIdx.push(i);
    }
  }

  // Sub-chunk so each POST body stays compact and reliable
  let offset = 0;
  while (offset < toTranslate.length) {
    const chunk = [];
    let charCount = 0;
    while (offset < toTranslate.length && chunk.length < 14) {
      const item = toTranslate[offset];
      if (chunk.length > 0 && charCount + item.length > 1400) break;
      chunk.push(item);
      charCount += item.length;
      offset++;
    }
    const translatedChunk = await translateChunkFree(chunk, sl);
    const base = offset - chunk.length;
    for (let j = 0; j < chunk.length; j++) {
      const origIdx = toTranslateIdx[base + j];
      out[origIdx] = applyGlossaryPostProcess(translatedChunk[j] || chunk[j], glossary);
    }
  }

  return out;
}

// ============================================================================
// OPTIONAL DIRECT GEMINI AI TRANSLATOR (Uses API Key Saved In Popup)
// ============================================================================

const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-4-hydrogen"];

function parseJsonSafe(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

async function callGeminiJson(apiKey, bodyPayload) {
  let lastErr = "Lỗi gọi Gemini API.";
  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyPayload)
    });

    const data = await resp.json().catch(() => ({}));
    if (resp.ok) {
      const text =
        data &&
        Array.isArray(data.candidates) &&
        data.candidates[0] &&
        data.candidates[0].content &&
        Array.isArray(data.candidates[0].content.parts)
          ? data.candidates[0].content.parts.map((p) => p.text || "").join("")
          : "";
      if (text.trim()) {
        try {
          return parseJsonSafe(text);
        } catch {
          lastErr = "Gemini trả về JSON không hợp lệ.";
          continue;
        }
      }
    }

    const msg =
      (data && data.error && data.error.message) ||
      `Gemini trả về mã lỗi ${resp.status}`;
    lastErr = msg;
    if (resp.status === 401 || resp.status === 403 || /API[_ ]?KEY[_ ]?INVALID/i.test(msg)) {
      break;
    }
  }
  throw new Error(lastErr);
}

async function translateBatchGemini(texts, styleProfile, sourceLang, glossary, apiKey) {
  const styleHint =
    styleProfile === "vietphrase"
      ? "Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn, văn phong truyện tự nhiên); Nhật/Hàn/Anh dịch tự nhiên, gọn gàng."
      : "Dịch tự nhiên, trong sáng, sát nghĩa kiểu Google Dịch hiện đại.";

  const langHint =
    sourceLang === "auto"
      ? "Tự nhận diện ngôn ngữ gốc."
      : `Ưu tiên ngôn ngữ gốc: ${sourceLang.toUpperCase()}.`;

  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `\nTừ điển bắt buộc:\n${glossary
          .slice(0, 40)
          .filter((g) => g && g.source && g.target)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  const systemInstruction = [
    "Bạn là bộ máy dịch nội dung trang web và truyện sang tiếng Việt.",
    styleHint,
    langHint,
    "Đầu vào là mảng JSON gồm N đoạn chữ. Trả về đúng mảng `translations` có ĐÚNG N phần tử theo đúng thứ tự. Nếu đoạn nào đã là tiếng Việt hoặc ký hiệu, giữ nguyên.",
    glossaryBlock
  ]
    .filter(Boolean)
    .join("\n");

  const parsed = await callGeminiJson(apiKey, {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `Dịch đúng ${texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(texts)}`
          }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          translations: {
            type: "ARRAY",
            items: { type: "STRING" }
          }
        },
        required: ["translations"]
      }
    }
  });

  const arr = Array.isArray(parsed.translations) ? parsed.translations : [];
  if (arr.length !== texts.length) {
    throw new Error("Gemini trả về sai số lượng đoạn dịch.");
  }
  return arr.map((item, i) => (typeof item === "string" && item.trim() ? item.trim() : texts[i]));
}

async function translateImageGemini(cleanedBase64, mimeType, styleProfile, sourceLang, glossary, apiKey) {
  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `\nTừ điển bắt buộc:\n${glossary
          .slice(0, 35)
          .filter((g) => g && g.source && g.target)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  const systemInstruction = [
    "Bạn là bộ máy OCR + dịch ảnh truyện tranh sang tiếng Việt.",
    styleProfile === "vietphrase"
      ? "Tiếng Trung dịch kiểu VietPhrase tinh chỉnh mượt mà; Nhật/Hàn/Anh dịch tự nhiên, đúng ngữ khí bóng thoại."
      : "Dịch tự nhiên, ngắn gọn vừa bóng thoại.",
    sourceLang === "auto" ? "Tự phát hiện ngôn ngữ gốc." : `Ưu tiên ngôn ngữ: ${sourceLang.toUpperCase()}.`,
    "Gom các dòng liền nhau trong cùng 1 bóng thoại thành 1 khối duy nhất. Tọa độ y1,x1,y2,x2 chuẩn hóa 0..1000 bám sát chữ gốc; lc là số dòng.",
    glossaryBlock
  ]
    .filter(Boolean)
    .join("\n");

  const parsed = await callGeminiJson(apiKey, {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [
      {
        role: "user",
        parts: [
          {
            inlineData: {
              mimeType,
              data: cleanedBase64
            }
          },
          {
            text: "OCR mọi khối chữ ngoại ngữ kèm tọa độ 0..1000 và dịch sang tiếng Việt."
          }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          blocks: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                s: { type: "STRING" },
                t: { type: "STRING" },
                l: { type: "STRING" },
                y1: { type: "NUMBER" },
                x1: { type: "NUMBER" },
                y2: { type: "NUMBER" },
                x2: { type: "NUMBER" },
                lc: { type: "NUMBER" }
              },
              required: ["s", "t", "y1", "x1", "y2", "x2"]
            }
          }
        },
        required: ["blocks"]
      }
    }
  });

  const rawBlocks = Array.isArray(parsed.blocks) ? parsed.blocks : [];
  return rawBlocks
    .map((item, idx) => {
      const ymin = Math.max(0, Math.min(1000, Number(item.y1) || 0));
      const xmin = Math.max(0, Math.min(1000, Number(item.x1) || 0));
      const ymax = Math.max(ymin + 8, Math.min(1000, Number(item.y2) || ymin + 40));
      const xmax = Math.max(xmin + 8, Math.min(1000, Number(item.x2) || xmin + 80));
      const lc = Math.max(1, Math.min(20, Math.round(Number(item.lc) || 1)));
      return {
        id: `ocr-${Date.now()}-${idx}`,
        sourceText: String(item.s || "").trim(),
        translatedText: String(item.t || "").trim(),
        detectedLang: String(item.l || "AUTO").toUpperCase().slice(0, 6),
        bbox: [ymin, xmin, ymax, xmax],
        lineCount: lc,
        fromCache: false
      };
    })
    .filter((b) => b.sourceText.length > 0 && b.translatedText.length > 0);
}

// ============================================================================
// MESSAGE HANDLERS
// ============================================================================

async function handleTranslateTexts(payload) {
  const settings = await getSettings();
  const apiKey = typeof settings.geminiApiKey === "string" ? settings.geminiApiKey.trim() : "";
  const engineTag = apiKey ? "gemini" : "free";
  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const texts = Array.isArray(payload.texts) ? payload.texts : [];

  if (texts.length === 0) {
    return { ok: true, translations: [], cacheHits: 0, engine: engineTag };
  }

  const glossSig = glossary.map((g) => `${g.source}=${g.target}`).join(";");
  const results = new Array(texts.length).fill("");
  const uncachedTexts = [];
  const uncachedIdx = [];
  let cacheHits = 0;

  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] || "").trim();
    const key = `${engineTag}|${styleProfile}|${sourceLang}|${glossSig}|${t}`;
    if (TEXT_CACHE.has(key)) {
      results[i] = TEXT_CACHE.get(key);
      cacheHits++;
    } else {
      uncachedTexts.push(t);
      uncachedIdx.push(i);
    }
  }

  if (uncachedTexts.length > 0) {
    let translated;
    try {
      if (apiKey) {
        try {
          translated = await translateBatchGemini(uncachedTexts, styleProfile, sourceLang, glossary, apiKey);
        } catch {
          // Graceful fallback to free translation if Gemini quota/key fails temporarily
          translated = await translateBatchFree(uncachedTexts, sourceLang, glossary);
        }
      } else {
        translated = await translateBatchFree(uncachedTexts, sourceLang, glossary);
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Không dịch được trang lúc này."
      };
    }

    for (let k = 0; k < uncachedIdx.length; k++) {
      const idx = uncachedIdx[k];
      const src = uncachedTexts[k];
      const tr = typeof translated[k] === "string" && translated[k].trim() ? translated[k].trim() : src;
      results[idx] = tr;
      const key = `${engineTag}|${styleProfile}|${sourceLang}|${glossSig}|${src}`;
      setLru(TEXT_CACHE, key, tr, TEXT_CACHE_MAX);
    }
  }

  return { ok: true, translations: results, cacheHits, engine: engineTag };
}

async function handleTranslateImage(payload) {
  const settings = await getSettings();
  const apiKey = typeof settings.geminiApiKey === "string" ? settings.geminiApiKey.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      error: "Dịch chữ trong ảnh cần Gemini API Key. Hãy bấm icon VietLens → mục Gemini AI để dán Key miễn phí."
    };
  }

  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const imgUrl = typeof payload.imgUrl === "string" ? payload.imgUrl : "";
  const forceRefresh = Boolean(payload.forceRefresh);

  if (!imgUrl && !payload.imageBase64) {
    return { ok: false, error: "Không tìm thấy đường dẫn ảnh." };
  }

  const cacheKey = `${styleProfile}|${sourceLang}|${imgUrl}`;
  if (!forceRefresh && imgUrl && IMAGE_CACHE.has(cacheKey)) {
    return { ok: true, blocks: IMAGE_CACHE.get(cacheKey), fromCache: true };
  }

  let imageBase64 = payload.imageBase64 || "";
  let mimeType = payload.mimeType || "image/jpeg";

  if (!imageBase64 && imgUrl) {
    if (imgUrl.startsWith("data:image/")) {
      const semi = imgUrl.indexOf(";");
      mimeType = semi > 5 ? imgUrl.slice(5, semi) : "image/jpeg";
      imageBase64 = imgUrl;
    } else {
      try {
        const imgResp = await fetch(imgUrl, { credentials: "include" });
        if (!imgResp.ok) {
          return { ok: false, error: `Không tải được ảnh gốc (HTTP ${imgResp.status}).` };
        }
        const ct = imgResp.headers.get("content-type") || "";
        if (ct.startsWith("image/")) {
          mimeType = ct.split(";")[0].trim();
        }
        const buf = await imgResp.arrayBuffer();
        if (buf.byteLength > 8 * 1024 * 1024) {
          return { ok: false, error: "Ảnh quá lớn (> 8MB)." };
        }
        imageBase64 = arrayBufferToBase64(buf);
      } catch {
        return { ok: false, error: "Không thể tải dữ liệu ảnh từ trang web này." };
      }
    }
  }

  const cleanedBase64 = imageBase64.includes(",") ? imageBase64.split(",")[1] : imageBase64;

  try {
    const startedAt = Date.now();
    const blocks = await translateImageGemini(cleanedBase64, mimeType, styleProfile, sourceLang, glossary, apiKey);
    if (imgUrl) {
      setLru(IMAGE_CACHE, cacheKey, blocks, IMAGE_CACHE_MAX);
    }
    return { ok: true, blocks, fromCache: false, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Lỗi gọi Gemini OCR ảnh."
    };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "vl:translate-texts") {
    handleTranslateTexts(message).then(sendResponse);
    return true;
  }

  if (message.type === "vl:translate-image") {
    handleTranslateImage(message).then(sendResponse);
    return true;
  }

  if (message.type === "vl:send-to-tab" && message.tabId && message.payload) {
    ensureTabAndSend(message.tabId, message.payload)
      .then((resp) => sendResponse({ ok: true, resp }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : "Không thể thao tác trên trang này." }));
    return true;
  }

  if (message.type === "vl:clear-cache") {
    TEXT_CACHE.clear();
    IMAGE_CACHE.clear();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
