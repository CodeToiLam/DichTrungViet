"use strict";

importScripts("manga-utils.js", "vietphrase-engine.js");

const MangaUtils = globalThis.VietLensMangaUtils;
const { VietPhraseEngine, isChineseText } = globalThis.VietLensVietPhrase;
const vietPhraseEngine = new VietPhraseEngine();

// Paste your deployed Cloudflare Worker URL here before publishing (e.g. "https://vietlens-api.workers.dev")
const DEFAULT_WORKER_URL = "";

const DEFAULT_SETTINGS = {
  // AI Engine & Multi-Provider BYOK (Zero server AI cost)
  aiProvider: "gemini", // "gemini" | "openai-compatible"
  aiQuality: "balanced", // "balanced" (gemini-3.5-flash-lite) | "pro" (gemini-4-hydrogen)
  geminiApiKey: "",
  openaiPreset: "openrouter", // "openrouter" | "groq" | "deepseek" | "custom"
  openaiBaseUrl: "https://openrouter.ai/api/v1",
  openaiApiKey: "",
  openaiModel: "google/gemini-2.5-flash",
  // License & Anti-Share Device Binding (Cloudflare Worker + D1)
  workerBaseUrl: DEFAULT_WORKER_URL,
  licenseKey: "",
  licenseState: null, // { valid, plan, devicesUsed, maxDevices, expiresAt, resetAvailable }
  // Page & Manga Translation Preferences
  themeMode: "dark",
  displayMode: "replace", // "replace" | "bilingual" | "original"
  styleProfile: "vietphrase", // "vietphrase" | "google-smooth"
  sourceLang: "auto", // "auto" | "zh" | "ja" | "ko" | "en"
  autoDomains: [],
  mangaAutoTranslate: false,
  showImageHoverButton: true,
  includeSfx: false,
  adaptiveBubbleColors: true,
  chapterContextEnabled: true,
  glossary: [
    { source: "宗门", target: "Tông môn" },
    { source: "筑基", target: "Trúc Cơ" },
    { source: "剑意", target: "Kiếm Ý" }
  ]
};

// Short-term in-memory caches inside service worker
const TEXT_CACHE = new Map();
const TEXT_CACHE_MAX = 3000;
const IMAGE_CACHE = new Map();
const IMAGE_CACHE_MAX = 100;
const TAB_CHAPTER_CONTEXT = new Map(); // tabId -> ChapterContext

async function getSettings() {
  const stored = await chrome.storage.local.get("vietlensSettings");
  return Object.assign({}, DEFAULT_SETTINGS, stored.vietlensSettings || {});
}

async function getOrCreateDeviceId() {
  const stored = await chrome.storage.local.get("vietlensDeviceId");
  if (stored.vietlensDeviceId && typeof stored.vietlensDeviceId === "string") {
    return stored.vietlensDeviceId;
  }
  const newId = MangaUtils.generateDeviceId();
  await chrome.storage.local.set({ vietlensDeviceId: newId });
  return newId;
}

function getDeviceLabel() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Edg\//i.test(ua)) return "Edge Browser";
  if (/CocCoc/i.test(ua)) return "CocCoc Browser";
  if (/Brave/i.test(ua)) return "Brave Browser";
  return "Chrome Browser";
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

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  return arrayBufferToBase64(buf);
}

function base64ToBlob(cleanedBase64, mimeType) {
  const binary = atob(cleanedBase64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "image/jpeg" });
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
    await chrome.scripting
      .insertCSS({ target: { tabId }, files: ["content.css"] })
      .catch(() => {});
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
  await getOrCreateDeviceId();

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

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const existing = TAB_CHAPTER_CONTEXT.get(tabId);
    const nextKey = MangaUtils.normalizeChapterKey(changeInfo.url);
    if (existing && existing.chapterKey !== nextKey) {
      TAB_CHAPTER_CONTEXT.delete(tabId);
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  TAB_CHAPTER_CONTEXT.delete(tabId);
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
// LICENSE VERIFICATION & ANTI-SHARE DEVICE BINDING (Cloudflare Worker + D1)
// ============================================================================

function normalizeWorkerUrl(url) {
  return String(url || DEFAULT_WORKER_URL || "").trim().replace(/\/+$/, "");
}

async function verifyLicenseWithWorker(workerBaseUrl, licenseKey) {
  const settings = await getSettings();
  const base = normalizeWorkerUrl(workerBaseUrl || settings.workerBaseUrl);
  const key = String(licenseKey || "").trim();
  if (!base || !/^https?:\/\//i.test(base)) {
    throw new Error("Vui lòng nhập địa chỉ Cloudflare Worker hợp lệ (https://...).");
  }
  if (!key) {
    throw new Error("Vui lòng nhập License Key.");
  }

  const deviceId = await getOrCreateDeviceId();
  const resp = await fetch(`${base}/api/verify-license`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      licenseKey: key,
      deviceId,
      deviceLabel: getDeviceLabel()
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Không xác thực được License (HTTP ${resp.status}).`);
  }

  const updated = Object.assign({}, settings, {
    workerBaseUrl: base,
    licenseKey: key,
    licenseState: {
      valid: true,
      plan: data.plan,
      devicesUsed: data.devicesUsed,
      maxDevices: data.maxDevices,
      expiresAt: data.expiresAt || null,
      resetAvailable: Boolean(data.resetAvailable),
      verifiedAt: Date.now()
    }
  });
  await chrome.storage.local.set({ vietlensSettings: updated });
  return { ok: true, licenseState: updated.licenseState, deviceId };
}

async function resetDevicesWithWorker(workerBaseUrl, licenseKey) {
  const settings = await getSettings();
  const base = normalizeWorkerUrl(workerBaseUrl || settings.workerBaseUrl);
  const key = String(licenseKey || "").trim();
  if (!base || !key) {
    throw new Error("Thiếu Worker URL hoặc License Key để reset thiết bị.");
  }
  const deviceId = await getOrCreateDeviceId();
  const resp = await fetch(`${base}/api/reset-devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      licenseKey: key,
      deviceId,
      deviceLabel: getDeviceLabel()
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Không thể reset thiết bị (HTTP ${resp.status}).`);
  }
  return verifyLicenseWithWorker(base, key);
}

// ============================================================================
// FREE STANDALONE TEXT TRANSLATOR (No Server & No API Key Required)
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
  let rateLimited = false;

  try {
    const resp = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=vi&dt=t`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: params.toString()
      }
    );
    if (resp.status === 429) rateLimited = true;
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const joined = data[0].map((seg) => (Array.isArray(seg) ? seg[0] || "" : "")).join("");
        if (joined.trim()) return joined.trim();
      }
    }
  } catch {
    // Fall through
  }

  try {
    const fallbackResp = await fetch(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=vi&q=${encodeURIComponent(text)}`
    );
    if (fallbackResp.status === 429) rateLimited = true;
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

  try {
    const gtxResp = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=vi&dt=t&q=${encodeURIComponent(text)}`
    );
    if (gtxResp.status === 429) rateLimited = true;
    if (gtxResp.ok) {
      const data = await gtxResp.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const joined = data[0].map((seg) => (Array.isArray(seg) ? seg[0] || "" : "")).join("");
        if (joined.trim()) return joined.trim();
      }
    }
  } catch {
    // Ignore
  }

  if (rateLimited) {
    throw new Error(
      "Google Translate đang chặn tạm IP (HTTP 429 — thường do bật WARP/VPN hoặc gửi quá nhanh). Hãy tắt WARP/VPN hoặc dán Gemini API Key vào popup để dịch ngay."
    );
  }
  throw new Error("Không kết nối được dịch vụ dịch miễn phí (kiểm tra mạng).");
}

async function translateChunkFree(chunk, sl) {
  const cleaned = chunk.map((t) => String(t || "").replace(/[\r\n]+/g, " ").trim());
  if (cleaned.length === 1) {
    return [await callGoogleTranslateSingle(cleaned[0], sl)];
  }

  const joined = cleaned.join("\n");
  const result = await callGoogleTranslateSingle(joined, sl);
  const lines = result.split(/\r?\n/);
  if (lines.length === cleaned.length) {
    return lines.map((line, i) => line.trim() || cleaned[i]);
  }

  const out = new Array(cleaned.length);
  let cursor = 0;
  async function worker() {
    while (cursor < cleaned.length) {
      const idx = cursor++;
      out[idx] = await callGoogleTranslateSingle(cleaned[idx], sl);
    }
  }
  await Promise.all([worker(), worker()]);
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
// MULTI-PROVIDER BYOK AI ADAPTERS (Gemini / OpenAI-Compatible)
// ============================================================================

function getGeminiModelOrder(aiQuality) {
  if (aiQuality === "pro") {
    return ["gemini-4-hydrogen", "gemini-3.5-flash-lite"];
  }
  // Default ("balanced" / "fast"): gemini-3.5-flash-lite is the primary model
  return ["gemini-3.5-flash-lite", "gemini-4-hydrogen"];
}

function parseJsonSafe(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientGeminiError(status, msg) {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  return /high demand|overloaded|temporarily unavailable|try again later|rate limit/i.test(msg || "");
}

async function callGeminiJson(apiKey, bodyPayload, aiQuality) {
  const models = getGeminiModelOrder(aiQuality);
  let lastErr = "Lỗi gọi Gemini API.";
  let lastTransient = false;
  const retryDelays = [0, 750, 1600];

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    if (retryDelays[attempt] > 0) {
      await sleepMs(retryDelays[attempt]);
    }
    let attemptTransient = false;

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let resp;
      try {
        resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bodyPayload)
        });
      } catch {
        lastErr = "Mất kết nối mạng khi gọi Gemini API.";
        attemptTransient = true;
        continue;
      }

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
            return { data: parseJsonSafe(text), model };
          } catch {
            lastErr = "Gemini trả về JSON không hợp lệ.";
            attemptTransient = true;
            continue;
          }
        }
      }

      const msg =
        (data && data.error && data.error.message) ||
        `Gemini trả về mã lỗi ${resp.status}`;
      lastErr = msg;

      if (resp.status === 401 || resp.status === 403 || /API[_ ]?KEY[_ ]?INVALID/i.test(msg)) {
        throw new Error("Gemini API Key không hợp lệ hoặc đã bị thu hồi.");
      }

      if (isTransientGeminiError(resp.status, msg)) {
        attemptTransient = true;
      }
    }

    lastTransient = attemptTransient;
    if (!attemptTransient) break;
  }

  if (lastTransient && /high demand|overloaded|503|429/i.test(lastErr)) {
    throw new Error(
      "Máy chủ Gemini đang quá tải tạm thời (high demand). Hãy bấm 'Dịch lại' sau vài giây hoặc đổi Chất lượng AI trong popup."
    );
  }
  throw new Error(lastErr);
}

async function callOpenAICompatibleJson(settings, systemPrompt, userContent) {
  const baseUrl = String(settings.openaiBaseUrl || "").trim().replace(/\/+$/, "");
  const apiKey = String(settings.openaiApiKey || "").trim();
  const model = String(settings.openaiModel || "").trim();
  if (!baseUrl || !apiKey || !model) {
    throw new Error("Thiếu cấu hình Base URL, API Key hoặc Model cho OpenAI-compatible.");
  }

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent }
      ]
    })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg =
      (data && data.error && data.error.message) ||
      `Provider trả về lỗi HTTP ${resp.status}`;
    throw new Error(msg);
  }
  const content =
    data &&
    Array.isArray(data.choices) &&
    data.choices[0] &&
    data.choices[0].message &&
    data.choices[0].message.content;

  if (!content) {
    throw new Error("AI Provider không trả về nội dung.");
  }
  return { data: parseJsonSafe(content), model };
}

// ============================================================================
// TEXT BATCH TRANSLATION (AI or Free)
// ============================================================================

async function translateBatchWithAI(texts, styleProfile, sourceLang, glossary, settings) {
  const styleHint =
    styleProfile === "vietphrase"
      ? "Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn, văn phong truyện tự nhiên); Nhật/Hàn/Anh dịch tự nhiên, gọn gàng."
      : "Dịch tự nhiên, trong sáng, sát nghĩa.";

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
    "Đầu vào là mảng JSON gồm N đoạn chữ. Trả về JSON dạng {\"translations\": [...]} có ĐÚNG N phần tử theo đúng thứ tự. Nếu đoạn nào đã là tiếng Việt hoặc ký hiệu, giữ nguyên.",
    glossaryBlock
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = `Dịch đúng ${texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(texts)}`;

  let parsed;
  if (settings.aiProvider === "openai-compatible") {
    const res = await callOpenAICompatibleJson(settings, systemInstruction, userPrompt);
    parsed = res.data;
  } else {
    const res = await callGeminiJson(
      settings.geminiApiKey.trim(),
      {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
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
      },
      settings.aiQuality
    );
    parsed = res.data;
  }

  const arr = Array.isArray(parsed && parsed.translations) ? parsed.translations : [];
  if (arr.length !== texts.length) {
    throw new Error("AI trả về sai số lượng đoạn dịch.");
  }
  return arr.map((item, i) => (typeof item === "string" && item.trim() ? item.trim() : texts[i]));
}

// ============================================================================
// MANGA IMAGE TRANSLATION 2.0
// Fix #1: OffscreenCanvas Tile Slicing (>1600px, 140px overlap) + Inner-Bubble Coords
// Fix #2: Structured type (dialogue | narration | sfx) + default SFX filtering
// Fix #3: True background & text color pixel sampling inside Service Worker
// Fix #4: 2-Beat Read-Order + Story Coherence + Chapter Context Memory
// ============================================================================

function buildMangaPrompts(styleProfile, sourceLang, glossary, includeSfx, chapterContext, tileMeta) {
  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `Từ điển bắt buộc:\n${glossary
          .slice(0, 35)
          .filter((g) => g && g.source && g.target)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  const contextBlock = MangaUtils.formatChapterContextPrompt(chapterContext);
  const readingDir =
    sourceLang === "ja"
      ? "Thứ tự đọc Manga Nhật: Từ PHẢI sang TRÁI, từ TRÊN xuống DƯỚI."
      : "Thứ tự đọc Manhua/Webtoon: Từ TRÊN xuống DƯỚI, từ TRÁI sang PHẢI theo khung tranh.";

  const sfxRule = includeSfx
    ? 'Phân loại type: "dialogue" (thoại nhân vật), "narration" (hộp dẫn chuyện/suy nghĩ), "sfx" (tiếng động vẽ tay, chữ rên la kéo dài).'
    : 'Phân loại type: "dialogue" (thoại nhân vật), "narration" (hộp dẫn chuyện/suy nghĩ), "sfx" (tiếng động vẽ tay như uỳnh/rầm/vút, chữ rên la kéo dài ahhhh, chữ trang trí trên áo/biển hiệu). BỎ QUA HOÀN TOÀN mọi tiếng động/SFX, KHÔNG đưa SFX vào mảng blocks.';

  const tileHint =
    tileMeta && tileMeta.totalTiles > 1
      ? `Đây là mảnh cắt thứ ${tileMeta.index + 1}/${tileMeta.totalTiles} của một dải webtoon dài. Tọa độ y1,x1,y2,x2 tính theo tỷ lệ 0..1000 của RIÊNG mảnh ảnh này.`
      : "Tọa độ y1,x1,y2,x2 tính theo tỷ lệ 0..1000 của ảnh.";

  const systemInstruction = [
    "Bạn là biên dịch viên truyện tranh chuyên nghiệp (OCR + dịch mượt sang tiếng Việt).",
    "QUY TRÌNH 2 NHỊP TRONG 1 LẦN TRẢ LỜI:",
    `1) Đọc toàn bộ ảnh, xác định đúng thứ tự đọc truyện (${readingDir}), hiểu ai đang nói chuyện với ai, bối cảnh trang truyện.`,
    "2) Dịch toàn bộ lời thoại thống nhất xưng hô (ta/ngươi, sư huynh/sư muội, anh/em...), tự nhiên, gọn gàng vừa khít bóng thoại.",
    styleProfile === "vietphrase"
      ? "Văn phong: Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn); Nhật/Hàn/Anh dịch tự nhiên đúng cảm xúc nhân vật."
      : "Văn phong: Tiếng Việt hiện đại, tự nhiên, trong sáng.",
    sourceLang === "auto" ? "Tự phát hiện ngôn ngữ gốc." : `Ưu tiên ngôn ngữ gốc: ${sourceLang.toUpperCase()}.`,
    sfxRule,
    "QUAN TRỌNG VỀ TỌA ĐỘ HỘP (CHỐNG LỆCH BÓNG THOẠI):",
    "- Gom toàn bộ các dòng chữ nằm trong CÙNG 1 bóng thoại thành 1 block duy nhất.",
    "- Trả về tọa độ [y1, x1, y2, x2] (0..1000) bao trọn LÒNG BÓNG THOẠI (vùng nền trống bên trong bóng thoại/hộp dẫn chuyện), KHÔNG bó hẹp sát chữ dọc khiến hộp bị gầy và cao lênh khênh.",
    '- Gán boxType: "bubble" cho bóng thoại bầu dục/tròn, "narration" cho hộp chữ nhật dẫn chuyện/suy nghĩ.',
    "- Gán order là số thứ tự đọc 1, 2, 3...",
    "- Trả thêm sceneSummary (1 câu tiếng Việt ngắn gọn tóm tắt diễn biến trang này) và glossaryHints (tối đa 5 ghi chú tên nhân vật/xưng hô mới phát hiện, ví dụ 'Lâm Phong — xưng ta/ngươi').",
    tileHint,
    glossaryBlock,
    contextBlock
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt =
    'Trả về JSON theo cấu trúc: {"sceneSummary":"...","glossaryHints":["..."],"blocks":[{"order":1,"type":"dialogue","boxType":"bubble","s":"chữ gốc","t":"bản dịch tiếng Việt","l":"ZH","y1":100,"x1":200,"y2":260,"x2":450,"lc":2}]}. Chỉ dịch chữ ngoại ngữ trong truyện.';

  return { systemInstruction, userPrompt };
}

const MANGA_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    sceneSummary: { type: "STRING" },
    glossaryHints: {
      type: "ARRAY",
      items: { type: "STRING" }
    },
    blocks: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          order: { type: "INTEGER" },
          type: { type: "STRING" },
          boxType: { type: "STRING" },
          s: { type: "STRING" },
          t: { type: "STRING" },
          l: { type: "STRING" },
          y1: { type: "NUMBER" },
          x1: { type: "NUMBER" },
          y2: { type: "NUMBER" },
          x2: { type: "NUMBER" },
          lc: { type: "NUMBER" }
        },
        required: ["order", "type", "boxType", "s", "t", "y1", "x1", "y2", "x2", "lc"]
      }
    }
  },
  required: ["blocks"]
};

async function callVisionProviderForTile(cleanedBase64, mimeType, prompts, settings) {
  if (settings.aiProvider === "openai-compatible") {
    return callOpenAICompatibleJson(settings, prompts.systemInstruction, [
      { type: "text", text: prompts.userPrompt },
      {
        type: "image_url",
        image_url: { url: `data:${mimeType};base64,${cleanedBase64}` }
      }
    ]);
  }

  return callGeminiJson(
    settings.geminiApiKey.trim(),
    {
      systemInstruction: { parts: [{ text: prompts.systemInstruction }] },
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType, data: cleanedBase64 } },
            { text: prompts.userPrompt }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: MANGA_RESPONSE_SCHEMA
      }
    },
    settings.aiQuality
  );
}

/**
 * Decodes an image Blob with createImageBitmap, slices tall strips into overlapping
 * tiles on OffscreenCanvas, translates each tile sequentially with rolling context,
 * remaps + deduplicates coordinates, expands narrow vertical CJK boxes, filters SFX,
 * and samples true bubble background/text colors from the real image pixels.
 */
async function translateMangaImagePipeline(blob, fallbackBase64, mimeType, options) {
  const {
    styleProfile,
    sourceLang,
    glossary,
    includeSfx,
    adaptiveBubbleColors,
    chapterContext,
    pageUrl,
    settings
  } = options;

  let bitmap = null;
  if (blob && typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      bitmap = null;
    }
  }

  let tiles;
  let fullWidth = 1000;
  let fullHeight = 1400;

  if (bitmap) {
    fullWidth = bitmap.width;
    fullHeight = bitmap.height;
    tiles = MangaUtils.computeVerticalTiles(fullWidth, fullHeight, {
      triggerHeight: 2000,
      maxTileHeight: 1560,
      overlap: 150
    });
  } else {
    tiles = [{ index: 0, x: 0, y: 0, width: fullWidth, height: fullHeight, rawFallback: true }];
  }

  let runningContext = chapterContext || null;
  const rawCollected = [];
  let lastSceneSummary = "";
  let allGlossaryHints = [];
  let usedModel = "";

  try {
    for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
      const tile = tiles[tIdx];
      let tileBase64 = fallbackBase64;
      let tileMime = mimeType;

      if (bitmap && !tile.rawFallback) {
        const maxSendWidth = 1280;
        const scale = tile.width > maxSendWidth ? maxSendWidth / tile.width : 1;
        const outW = Math.max(1, Math.round(tile.width * scale));
        const outH = Math.max(1, Math.round(tile.height * scale));
        const canvas = new OffscreenCanvas(outW, outH);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, tile.x, tile.y, tile.width, tile.height, 0, 0, outW, outH);
        const encodedBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
        tileBase64 = await blobToBase64(encodedBlob);
        tileMime = "image/jpeg";
      }

      const prompts = buildMangaPrompts(
        styleProfile,
        sourceLang,
        glossary,
        includeSfx,
        runningContext,
        { index: tIdx, totalTiles: tiles.length }
      );

      const { data: parsed, model } = await callVisionProviderForTile(
        tileBase64,
        tileMime,
        prompts,
        settings
      );
      if (model) usedModel = model;

      if (parsed && typeof parsed.sceneSummary === "string" && parsed.sceneSummary.trim()) {
        lastSceneSummary = parsed.sceneSummary.trim();
      }
      if (parsed && Array.isArray(parsed.glossaryHints)) {
        allGlossaryHints = allGlossaryHints.concat(parsed.glossaryHints);
      }

      const tileBlocks = Array.isArray(parsed && parsed.blocks) ? parsed.blocks : [];
      const mappedTileBlocks = [];

      for (let i = 0; i < tileBlocks.length; i++) {
        const item = tileBlocks[i];
        const sourceText = String(item.s || "").trim();
        const translatedText = String(item.t || "").trim();
        if (!sourceText || !translatedText) continue;

        const blockType = String(item.type || "dialogue").toLowerCase();
        const boxType =
          item.boxType === "narration" || blockType === "narration"
            ? "narration"
            : blockType === "sfx"
            ? "sfx"
            : "bubble";

        const remapped = MangaUtils.remapTileBboxToFull(
          [item.y1, item.x1, item.y2, item.x2],
          tile,
          fullHeight
        );

        const blockObj = {
          id: `ocr-${Date.now()}-${tIdx}-${i}`,
          order: Number.isFinite(Number(item.order)) ? tIdx * 100 + Number(item.order) : tIdx * 100 + i + 1,
          blockType,
          boxType,
          sourceText,
          translatedText,
          detectedLang: String(item.l || "AUTO").toUpperCase().slice(0, 6),
          bbox: remapped.bbox,
          edgeMarginScore: remapped.edgeMarginScore,
          lineCount: Math.max(1, Math.min(20, Math.round(Number(item.lc) || 1))),
          fromCache: false
        };
        mappedTileBlocks.push(blockObj);
        rawCollected.push(blockObj);
      }

      // Feed tile i's dialogue into tile i+1's context on tall strips
      if (tiles.length > 1 && mappedTileBlocks.length > 0) {
        runningContext = MangaUtils.updateChapterContext(
          runningContext,
          pageUrl,
          mappedTileBlocks,
          lastSceneSummary,
          allGlossaryHints
        );
      }
    }

    // Deduplicate overlap blocks between adjacent tiles
    let blocks = MangaUtils.deduplicateTiledBlocks(rawCollected);
    // Filter SFX when user keeps SFX disabled
    blocks = MangaUtils.filterBlocksBySfx(blocks, includeSfx);
    // Sort in comic reading order
    blocks = MangaUtils.normalizeReadingOrder(blocks, sourceLang);

    // Expand narrow vertical CJK boxes gently so Vietnamese horizontal text fits naturally
    const aspectRatio = fullHeight / Math.max(1, fullWidth);
    const allBboxes = blocks.map((b) => b.bbox);
    blocks = blocks.map((b, idx) =>
      Object.assign({}, b, {
        bbox: MangaUtils.expandVerticalBubbleBox(b.bbox, b.boxType, allBboxes, idx, aspectRatio)
      })
    );

    // Sample true bubble background & text colors directly from full image pixels (no CORS taint!)
    if (adaptiveBubbleColors && bitmap && blocks.length > 0) {
      const sampleScale = Math.min(1, 900 / Math.max(1, fullWidth), 2400 / Math.max(1, fullHeight));
      const sampleW = Math.max(1, Math.round(fullWidth * sampleScale));
      const sampleH = Math.max(1, Math.round(fullHeight * sampleScale));
      const sampleCanvas = new OffscreenCanvas(sampleW, sampleH);
      const sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
      sctx.drawImage(bitmap, 0, 0, sampleW, sampleH);
      const imgData = sctx.getImageData(0, 0, sampleW, sampleH);

      blocks = blocks.map((b) => {
        const sampled = MangaUtils.sampleBubbleColorsFromRgba(
          imgData.data,
          sampleW,
          sampleH,
          b.bbox
        );
        return Object.assign({}, b, sampled);
      });
    }

    const nextContext = MangaUtils.updateChapterContext(
      chapterContext,
      pageUrl,
      blocks,
      lastSceneSummary,
      allGlossaryHints
    );

    return {
      blocks,
      tileCount: tiles.length,
      model: usedModel,
      nextContext,
      sceneSummary: lastSceneSummary
    };
  } finally {
    if (bitmap && typeof bitmap.close === "function") {
      bitmap.close();
    }
  }
}

// ============================================================================
// MESSAGE HANDLERS
// ============================================================================

function hasConfiguredAI(settings) {
  if (settings.aiProvider === "openai-compatible") {
    return Boolean(
      settings.openaiBaseUrl &&
        settings.openaiBaseUrl.trim() &&
        settings.openaiApiKey &&
        settings.openaiApiKey.trim() &&
        settings.openaiModel &&
        settings.openaiModel.trim()
    );
  }
  return Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
}

function hasValidProLicense(settings) {
  return Boolean(
    settings.licenseKey &&
      String(settings.licenseKey).trim() &&
      settings.licenseState &&
      settings.licenseState.valid === true
  );
}

async function handleTranslateTexts(payload) {
  const settings = await getSettings();
  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const texts = Array.isArray(payload.texts) ? payload.texts : [];

  const hasAI = hasConfiguredAI(settings);
  const useLocalVietPhrase =
    styleProfile === "vietphrase" && (sourceLang === "auto" || sourceLang === "zh");
  const useAI = hasAI && (styleProfile !== "vietphrase" || (sourceLang !== "auto" && sourceLang !== "zh"));
  const engineTag = useAI
    ? `${settings.aiProvider}:${settings.aiQuality}`
    : useLocalVietPhrase
    ? "vietphrase-offline"
    : "free";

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
    let translated = new Array(uncachedTexts.length);
    try {
      if (useAI) {
        try {
          translated = await translateBatchWithAI(
            uncachedTexts,
            styleProfile,
            sourceLang,
            glossary,
            settings
          );
        } catch {
          // If AI call fails temporarily, fall back to offline VietPhrase for Chinese or free translator
          await vietPhraseEngine.ensureLoaded();
          const nonChinese = [];
          const nonChineseIdx = [];
          for (let j = 0; j < uncachedTexts.length; j++) {
            if (isChineseText(uncachedTexts[j])) {
              translated[j] = vietPhraseEngine.translate(uncachedTexts[j], glossary);
            } else {
              nonChinese.push(uncachedTexts[j]);
              nonChineseIdx.push(j);
            }
          }
          if (nonChinese.length > 0) {
            const fallbackOut = await translateBatchFree(nonChinese, sourceLang, glossary);
            for (let k = 0; k < nonChineseIdx.length; k++) {
              translated[nonChineseIdx[k]] = fallbackOut[k];
            }
          }
        }
      } else if (useLocalVietPhrase) {
        // Primary Offline VietPhrase Engine for Chinese text (0ms, zero external requests, zero 429)
        const chineseTexts = [];
        const chineseIdx = [];
        const otherTexts = [];
        const otherIdx = [];
        for (let j = 0; j < uncachedTexts.length; j++) {
          if (isChineseText(uncachedTexts[j])) {
            chineseTexts.push(uncachedTexts[j]);
            chineseIdx.push(j);
          } else {
            otherTexts.push(uncachedTexts[j]);
            otherIdx.push(j);
          }
        }

        if (chineseTexts.length > 0) {
          await vietPhraseEngine.ensureLoaded();
          const vpOut = vietPhraseEngine.translateBatch(chineseTexts, glossary);
          for (let k = 0; k < chineseIdx.length; k++) {
            translated[chineseIdx[k]] = vpOut[k];
          }
        }

        if (otherTexts.length > 0) {
          try {
            const otherOut = await translateBatchFree(otherTexts, sourceLang, glossary);
            for (let k = 0; k < otherIdx.length; k++) {
              translated[otherIdx[k]] = otherOut[k];
            }
          } catch {
            // Keep original English/numbers/symbols intact rather than failing Chinese page translation!
            for (let k = 0; k < otherIdx.length; k++) {
              translated[otherIdx[k]] = otherTexts[k];
            }
          }
        }
      } else {
        try {
          translated = await translateBatchFree(uncachedTexts, sourceLang, glossary);
        } catch (freeErr) {
          // If external free translator is rate-limited (429), still translate Chinese chunks offline!
          const hasAnyChinese = uncachedTexts.some((t) => isChineseText(t));
          if (!hasAnyChinese) throw freeErr;
          await vietPhraseEngine.ensureLoaded();
          for (let j = 0; j < uncachedTexts.length; j++) {
            translated[j] = isChineseText(uncachedTexts[j])
              ? vietPhraseEngine.translate(uncachedTexts[j], glossary)
              : uncachedTexts[j];
          }
        }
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
      const tr =
        typeof translated[k] === "string" && translated[k].trim() ? translated[k].trim() : src;
      results[idx] = tr;
      const key = `${engineTag}|${styleProfile}|${sourceLang}|${glossSig}|${src}`;
      setLru(TEXT_CACHE, key, tr, TEXT_CACHE_MAX);
    }
  }

  return { ok: true, translations: results, cacheHits, engine: engineTag };
}

async function handleTranslateImage(payload, sender) {
  const settings = await getSettings();
  if (!hasValidProLicense(settings)) {
    return {
      ok: false,
      error:
        "Dịch ảnh truyện 2.0 thuộc gói Pro BYOK (49k trọn đời). Mở popup VietLens → Bản quyền để kích hoạt License Key (test local với http://localhost:3000 và mã VL-DEMO-2026-BYOK-FREE)."
    };
  }
  if (!hasConfiguredAI(settings)) {
    return {
      ok: false,
      error:
        "Bạn chưa dán API Key. Mở popup VietLens → API Key của bạn để dán Gemini Key hoặc OpenRouter/Groq Key."
    };
  }

  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const includeSfx = payload.includeSfx != null ? Boolean(payload.includeSfx) : Boolean(settings.includeSfx);
  const adaptiveBubbleColors = settings.adaptiveBubbleColors !== false;
  const chapterContextEnabled = settings.chapterContextEnabled !== false;
  const imgUrl = typeof payload.imgUrl === "string" ? payload.imgUrl : "";
  const pageUrl =
    payload.pageUrl || (sender && sender.tab && sender.tab.url) || "";
  const tabId = sender && sender.tab && sender.tab.id ? sender.tab.id : 0;
  const forceRefresh = Boolean(payload.forceRefresh);

  if (!imgUrl && !payload.imageBase64) {
    return { ok: false, error: "Không tìm thấy đường dẫn ảnh." };
  }

  const glossSig = glossary.map((g) => `${g.source}=${g.target}`).join(";");
  const cacheKey = `${settings.aiProvider}|${settings.aiQuality}|${styleProfile}|${sourceLang}|sfx:${includeSfx}|${glossSig}|${imgUrl}`;
  if (!forceRefresh && imgUrl && IMAGE_CACHE.has(cacheKey)) {
    return { ok: true, blocks: IMAGE_CACHE.get(cacheKey), fromCache: true };
  }

  let blob = null;
  let fallbackBase64 = "";
  let mimeType = payload.mimeType || "image/jpeg";

  if (payload.imageBase64) {
    fallbackBase64 = payload.imageBase64.includes(",")
      ? payload.imageBase64.split(",")[1]
      : payload.imageBase64;
    blob = base64ToBlob(fallbackBase64, mimeType);
  } else if (imgUrl.startsWith("data:image/")) {
    const semi = imgUrl.indexOf(";");
    mimeType = semi > 5 ? imgUrl.slice(5, semi) : "image/jpeg";
    fallbackBase64 = imgUrl.includes(",") ? imgUrl.split(",")[1] : imgUrl;
    blob = base64ToBlob(fallbackBase64, mimeType);
  } else {
    try {
      let imgResp = await fetch(imgUrl, { credentials: "include" });
      if (!imgResp.ok && (imgResp.status === 401 || imgResp.status === 403)) {
        imgResp = await fetch(imgUrl, { credentials: "omit" });
      }
      if (!imgResp.ok) {
        return { ok: false, error: `Không tải được ảnh gốc (HTTP ${imgResp.status}).` };
      }
      const ct = imgResp.headers.get("content-type") || "";
      if (ct.startsWith("image/")) {
        mimeType = ct.split(";")[0].trim();
      }
      const buf = await imgResp.arrayBuffer();
      if (buf.byteLength > 15 * 1024 * 1024) {
        return { ok: false, error: "Ảnh quá lớn (> 15MB)." };
      }
      blob = new Blob([buf], { type: mimeType });
      fallbackBase64 = arrayBufferToBase64(buf);
    } catch {
      return { ok: false, error: "Không thể tải dữ liệu ảnh từ trang web này." };
    }
  }

  const existingContext =
    chapterContextEnabled && tabId ? TAB_CHAPTER_CONTEXT.get(tabId) || null : null;

  try {
    const startedAt = Date.now();
    const result = await translateMangaImagePipeline(blob, fallbackBase64, mimeType, {
      styleProfile,
      sourceLang,
      glossary,
      includeSfx,
      adaptiveBubbleColors,
      chapterContext: existingContext,
      pageUrl,
      settings
    });

    if (chapterContextEnabled && tabId && result.nextContext) {
      TAB_CHAPTER_CONTEXT.set(tabId, result.nextContext);
    }

    if (imgUrl) {
      setLru(IMAGE_CACHE, cacheKey, result.blocks, IMAGE_CACHE_MAX);
    }

    return {
      ok: true,
      blocks: result.blocks,
      tileCount: result.tileCount,
      model: result.model,
      sceneSummary: result.sceneSummary,
      contextLines: result.nextContext ? result.nextContext.recentLines.length : 0,
      fromCache: false,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Lỗi gọi AI dịch ảnh truyện."
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "vl:translate-texts") {
    handleTranslateTexts(message).then(sendResponse);
    return true;
  }

  if (message.type === "vl:translate-image") {
    handleTranslateImage(message, sender).then(sendResponse);
    return true;
  }

  if (message.type === "vl:verify-license") {
    verifyLicenseWithWorker(message.workerBaseUrl, message.licenseKey)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Lỗi xác thực License." })
      );
    return true;
  }

  if (message.type === "vl:reset-devices") {
    resetDevicesWithWorker(message.workerBaseUrl, message.licenseKey)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Không thể reset thiết bị." })
      );
    return true;
  }

  if (message.type === "vl:get-device-id") {
    getOrCreateDeviceId().then((deviceId) => sendResponse({ ok: true, deviceId }));
    return true;
  }

  if (message.type === "vl:clear-chapter-context") {
    if (message.tabId) {
      TAB_CHAPTER_CONTEXT.delete(message.tabId);
    } else {
      TAB_CHAPTER_CONTEXT.clear();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "vl:send-to-tab" && message.tabId && message.payload) {
    ensureTabAndSend(message.tabId, message.payload)
      .then((resp) => sendResponse({ ok: true, resp }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Không thể thao tác trên trang này."
        })
      );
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
