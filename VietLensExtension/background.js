"use strict";

importScripts("manga-utils.js", "vietphrase-engine.js", "multi-lang-engine.js");

const MangaUtils = globalThis.VietLensMangaUtils;
const { isChineseText } = globalThis.VietLensVietPhrase;
const { MultiLangEngine, detectLanguage } = globalThis.VietLensMultiLang;
const multiLangEngine = new MultiLangEngine();
const FREE_DAILY_IMAGE_LIMIT = 10;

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

const OWNER_VIP_SALT = "vietlens-owner-v2-9f3a";
const OWNER_VIP_KEY_HASH = "e07fa8f29ccc660a26360cd5f8db6d00a435e6720a25bd8bb60f13a5b5b1a12c";

async function sha256Hex(text) {
  if (!crypto || !crypto.subtle) return "";
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeHexEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function isOwnerVipKey(rawKey) {
  const normalized = String(rawKey || "").trim().toUpperCase();
  if (!normalized || normalized.length < 16) return false;
  const h = await sha256Hex(`${OWNER_VIP_SALT}:${normalized}`);
  return timingSafeHexEqual(h, OWNER_VIP_KEY_HASH);
}

function normalizeWorkerUrl(url) {
  return String(url || DEFAULT_WORKER_URL || "").trim().replace(/\/+$/, "");
}

async function verifyLicenseWithWorker(workerBaseUrl, licenseKey) {
  const settings = await getSettings();
  const base = normalizeWorkerUrl(workerBaseUrl || settings.workerBaseUrl);
  const key = String(licenseKey || "").trim();
  if (!key) {
    throw new Error("Vui lòng nhập License Key.");
  }

  const deviceId = await getOrCreateDeviceId();

  // Private owner VIP key check via salted SHA-256 (works offline without Worker/payment)
  if (await isOwnerVipKey(key)) {
    const updated = Object.assign({}, settings, {
      workerBaseUrl: base,
      licenseKey: key.toUpperCase(),
      licenseState: {
        valid: true,
        plan: "VIP Owner",
        devicesUsed: 1,
        maxDevices: 99,
        expiresAt: null,
        resetAvailable: true,
        verifiedAt: Date.now()
      }
    });
    await chrome.storage.local.set({ vietlensSettings: updated });
    return { ok: true, licenseState: updated.licenseState, deviceId };
  }

  if (!base || !/^https?:\/\//i.test(base)) {
    throw new Error("Vui lòng nhập địa chỉ Cloudflare Worker hợp lệ (https://...).");
  }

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
  if (key && (await isOwnerVipKey(key))) {
    return verifyLicenseWithWorker(base, key);
  }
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
// OFFLINE CAPABILITIES: BROWSER BUILT-IN (Offscreen) + WINDOWS NATIVE OCR + FREE QUOTA
// ============================================================================

function getLocalDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function getFreeImageQuotaState() {
  const today = getLocalDateKey();
  const stored = await chrome.storage.local.get("vietlensFreeQuota");
  const raw = stored && stored.vietlensFreeQuota;
  const used = raw && raw.date === today ? Math.max(0, Number(raw.used) || 0) : 0;
  return {
    date: today,
    used,
    limit: FREE_DAILY_IMAGE_LIMIT,
    remaining: Math.max(0, FREE_DAILY_IMAGE_LIMIT - used)
  };
}

async function consumeFreeImageQuota() {
  const state = await getFreeImageQuotaState();
  const next = { date: state.date, used: state.used + 1 };
  await chrome.storage.local.set({ vietlensFreeQuota: next });
  return {
    date: next.date,
    used: next.used,
    limit: FREE_DAILY_IMAGE_LIMIT,
    remaining: Math.max(0, FREE_DAILY_IMAGE_LIMIT - next.used)
  };
}

let offscreenCreating = null;

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== "function") {
    return false;
  }
  try {
    if (typeof chrome.runtime.getContexts === "function") {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [chrome.runtime.getURL("offscreen.html")]
      });
      if (contexts.length > 0) return true;
    }
  } catch {
    // Fallback to createDocument
  }
  if (!offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["DOM_PARSER"],
        justification: "Sử dụng Translator, LanguageDetector và TextDetector offline tích hợp sẵn của trình duyệt."
      })
      .catch(() => false)
      .finally(() => {
        offscreenCreating = null;
      });
  }
  const created = await offscreenCreating;
  return created !== false;
}

async function sendToOffscreen(msg, timeoutMs = 6000) {
  const ready = await Promise.race([
    ensureOffscreenDocument(),
    new Promise((resolve) => setTimeout(() => resolve(false), 4000))
  ]);
  if (!ready) return { ok: false };
  try {
    const resp = await Promise.race([
      chrome.runtime.sendMessage(Object.assign({}, msg, { target: "offscreen" })),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, timeout: true }), timeoutMs))
    ]);
    return resp || { ok: false };
  } catch {
    return { ok: false };
  }
}

let winOcrPort = null;
let winOcrIdleTimer = null;
let winOcrReqSeq = 1;
const winOcrPending = new Map();

function closeWinOcrPort(errMsg) {
  if (winOcrIdleTimer) {
    clearTimeout(winOcrIdleTimer);
    winOcrIdleTimer = null;
  }
  const port = winOcrPort;
  winOcrPort = null;
  if (winOcrPending.size > 0) {
    for (const entry of winOcrPending.values()) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: errMsg || "WinOCR host disconnected" });
    }
    winOcrPending.clear();
  }
  if (port) {
    try {
      port.disconnect();
    } catch {
      // Ignore
    }
  }
}

function scheduleWinOcrIdleClose() {
  if (winOcrIdleTimer) clearTimeout(winOcrIdleTimer);
  winOcrIdleTimer = setTimeout(() => {
    if (winOcrPending.size === 0) {
      closeWinOcrPort();
    }
  }, 45000);
}

function getWinOcrPort() {
  if (winOcrPort) return winOcrPort;
  if (!chrome.runtime || typeof chrome.runtime.connectNative !== "function") return null;
  try {
    const port = chrome.runtime.connectNative("com.vietlens.ocr");
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      const entry = msg.id != null ? winOcrPending.get(msg.id) : null;
      if (entry) {
        winOcrPending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else if (winOcrPending.size === 1) {
        const firstKey = winOcrPending.keys().next().value;
        const first = winOcrPending.get(firstKey);
        winOcrPending.delete(firstKey);
        clearTimeout(first.timer);
        first.resolve(msg);
      }
      scheduleWinOcrIdleClose();
    });
    port.onDisconnect.addListener(() => {
      const errMsg = chrome.runtime.lastError ? chrome.runtime.lastError.message : "WinOCR disconnected";
      closeWinOcrPort(errMsg);
    });
    winOcrPort = port;
    scheduleWinOcrIdleClose();
    return port;
  } catch {
    return null;
  }
}

function sendWinOcrPersistent(payload, timeoutMs = 20000) {
  const port = getWinOcrPort();
  if (!port) return Promise.resolve(null);

  return new Promise((resolve) => {
    const id = winOcrReqSeq++;
    const timer = setTimeout(() => {
      winOcrPending.delete(id);
      closeWinOcrPort("WinOCR timeout");
      resolve({ ok: false, timeout: true });
    }, timeoutMs);

    winOcrPending.set(id, { resolve, timer });
    try {
      port.postMessage(Object.assign({}, payload, { id, keepAlive: true }));
      scheduleWinOcrIdleClose();
    } catch {
      winOcrPending.delete(id);
      clearTimeout(timer);
      closeWinOcrPort("WinOCR postMessage failed");
      resolve(null);
    }
  });
}

async function pingWinOcrHost() {
  if (!chrome.runtime) return { ok: false };
  const pooled = await sendWinOcrPersistent({ cmd: "ping" }, 8000);
  if (pooled && pooled.ok) return pooled;
  if (typeof chrome.runtime.sendNativeMessage !== "function") return { ok: false };
  try {
    const resp = await chrome.runtime.sendNativeMessage("com.vietlens.ocr", { cmd: "ping" });
    return resp && resp.ok ? resp : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function runWinOcrOnBase64(imageBase64, sourceLang) {
  if (!chrome.runtime) return { ok: false };
  const payload = {
    cmd: "ocr",
    imageBase64,
    sourceLang: sourceLang || "auto"
  };
  const pooled = await sendWinOcrPersistent(payload, 20000);
  if (pooled) return pooled;
  if (typeof chrome.runtime.sendNativeMessage !== "function") return { ok: false };
  try {
    const resp = await chrome.runtime.sendNativeMessage("com.vietlens.ocr", payload);
    return resp || { ok: false };
  } catch {
    return { ok: false };
  }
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

/**
 * Layer 1 Offline Translation (Zero external servers, zero API key):
 *   1. Chinese (zh): Primary VietPhrase + LuatNhan + Names + HanViet + T2S
 *   2. Japanese (ja): Browser on-device Translator (if ready) OR JaVi Offline Engine + Shinjitai HanViet + Katakana
 *   3. English (en): Browser on-device Translator (if ready) OR EnVi Offline Engine + Lemmatizer + Syntax Rules
 */
async function translateLayer1Offline(texts, sourceLang, glossary) {
  await multiLangEngine.ensureLoaded();

  const { translations: engineOut, langs } = multiLangEngine.translateBatch(texts, sourceLang, glossary);
  const out = engineOut.slice();

  // Opportunistically leverage Chrome/Edge built-in on-device Translator for JA/EN (never replaces primary Chinese VietPhrase!)
  const jaIndices = [];
  const jaTexts = [];
  const enIndices = [];
  const enTexts = [];
  for (let i = 0; i < texts.length; i++) {
    if (langs[i] === "ja") {
      jaIndices.push(i);
      jaTexts.push(texts[i]);
    } else if (langs[i] === "en") {
      enIndices.push(i);
      enTexts.push(texts[i]);
    }
  }

  if (jaTexts.length > 0) {
    const brJa = await sendToOffscreen({ type: "vl:offscreen-translate", sourceLang: "ja", texts: jaTexts });
    if (brJa && brJa.ok && Array.isArray(brJa.translations) && brJa.translations.length === jaTexts.length) {
      for (let k = 0; k < jaIndices.length; k++) {
        const candidate = applyGlossaryPostProcess(brJa.translations[k] || "", glossary);
        if (candidate.trim()) out[jaIndices[k]] = candidate.trim();
      }
    }
  }

  if (enTexts.length > 0) {
    const brEn = await sendToOffscreen({ type: "vl:offscreen-translate", sourceLang: "en", texts: enTexts });
    if (brEn && brEn.ok && Array.isArray(brEn.translations) && brEn.translations.length === enTexts.length) {
      for (let k = 0; k < enIndices.length; k++) {
        const candidate = applyGlossaryPostProcess(brEn.translations[k] || "", glossary);
        if (candidate.trim()) out[enIndices[k]] = candidate.trim();
      }
    }
  }

  return { translations: out, langs };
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

async function fetchWithTimeout(url, options, timeoutMs = 35000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBufferWithTimeout(url, options, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
    if (!resp.ok) {
      return { ok: false, status: resp.status };
    }
    const ct = resp.headers.get("content-type") || "";
    const buf = await resp.arrayBuffer();
    return { ok: true, status: resp.status, contentType: ct, buf };
  } finally {
    clearTimeout(timer);
  }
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
  const retryDelays = [0, 750];

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    if (retryDelays[attempt] > 0) {
      await sleepMs(retryDelays[attempt]);
    }
    let attemptTransient = false;

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let resp;
      try {
        resp = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(bodyPayload)
          },
          25000
        );
      } catch (err) {
        lastErr = err && err.name === "AbortError"
          ? "Gemini API phản hồi quá lâu (timeout)."
          : "Mất kết nối mạng khi gọi Gemini API.";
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

  const resp = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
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
    },
    35000
  );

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

async function translateBatchWithAI(texts, styleProfile, sourceLang, glossary, settings, layer1Drafts) {
  const styleHint =
    styleProfile === "vietphrase"
      ? "Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn, văn phong truyện tự nhiên); Nhật ưu tiên thứ tự phụ tự nhiên; Anh trong sáng, gọn gàng."
      : "Dịch tự nhiên, trong sáng, sát nghĩa, đúng văn phong truyện/web.";

  const langHint =
    sourceLang === "auto"
      ? "Thứ tự ưu tiên ngôn ngữ: 1) Tiếng Trung (chính) -> 2) Tiếng Nhật (phụ) -> 3) Tiếng Anh (cơ bản)."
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
    "Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh) đứng sau LỚP 1 (Engine từ điển offline).",
    styleHint,
    langHint,
    "Đầu vào gồm mảng JSON N đoạn gốc và bản dịch thô từ Lớp 1 (nếu có). Hãy biên tập lại thành tiếng Việt tự nhiên nhất nhưng vẫn giữ đúng tên riêng/từ điển của Lớp 1. Trả về JSON {\"translations\": [...]} có ĐÚNG N phần tử theo đúng thứ tự.",
    glossaryBlock
  ]
    .filter(Boolean)
    .join("\n");

  const payloadItems = Array.isArray(layer1Drafts) && layer1Drafts.length === texts.length
    ? texts.map((src, i) => ({ s: src, l1: layer1Drafts[i] }))
    : texts;
  const userPrompt = `Tinh chỉnh đúng ${texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(payloadItems)}`;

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

function buildMangaPrompts(styleProfile, sourceLang, glossary, includeSfx, chapterContext, tileMeta, layer1Hints) {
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

  const layer1HintBlock =
    Array.isArray(layer1Hints) && layer1Hints.length > 0
      ? `Gợi ý OCR + dịch thô từ Lớp 1 (dùng để tham chiếu tên riêng & vùng bóng thoại, nhưng ưu tiên đọc chính xác trực tiếp trên ảnh):\n${layer1Hints
          .slice(0, 20)
          .map((h) => `- [${h.bbox.join(",")}] ${h.sourceText} => ${h.translatedText}`)
          .join("\n")}`
      : "";

  const systemInstruction = [
    "Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh truyện tranh) bổ trợ cho Lớp 1 Engine Offline (OCR + dịch mượt sang tiếng Việt).",
    "QUY TRÌNH 2 NHỊP TRONG 1 LẦN TRẢ LỜI:",
    `1) Đọc toàn bộ ảnh, xác định đúng thứ tự đọc truyện (${readingDir}), hiểu ai đang nói chuyện với ai, bối cảnh trang truyện.`,
    "2) Dịch toàn bộ lời thoại thống nhất xưng hô (ta/ngươi, sư huynh/sư muội, anh/em...), tự nhiên, gọn gàng vừa khít bóng thoại.",
    styleProfile === "vietphrase"
      ? "Văn phong: Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn); Nhật dịch tự nhiên đúng sắc thái; Anh gọn gàng."
      : "Văn phong: Tiếng Việt hiện đại, tự nhiên, trong sáng.",
    sourceLang === "auto"
      ? "Ưu tiên phát hiện ngôn ngữ theo thứ tự: Tiếng Trung (chính) -> Tiếng Nhật (phụ) -> Tiếng Anh."
      : `Ưu tiên ngôn ngữ gốc: ${sourceLang.toUpperCase()}.`,
    sfxRule,
    "QUAN TRỌNG VỀ TỌA ĐỘ HỘP (CHỐNG LỆCH BÓNG THOẠI):",
    "- Gom toàn bộ các dòng chữ nằm trong CÙNG 1 bóng thoại thành 1 block duy nhất.",
    "- Trả về tọa độ [y1, x1, y2, x2] (0..1000) bao trọn LÒNG BÓNG THOẠI (vùng nền trống bên trong bóng thoại/hộp dẫn chuyện), KHÔNG bó hẹp sát chữ dọc khiến hộp bị gầy và cao lênh khênh.",
    '- Gán boxType: "bubble" cho bóng thoại bầu dục/tròn, "narration" cho hộp chữ nhật dẫn chuyện/suy nghĩ.',
    "- Gán order là số thứ tự đọc 1, 2, 3...",
    "- Trả thêm sceneSummary (1 câu tiếng Việt ngắn gọn tóm tắt diễn biến trang này) và glossaryHints (tối đa 5 ghi chú tên nhân vật/xưng hô mới phát hiện, ví dụ 'Lâm Phong — xưng ta/ngươi').",
    tileHint,
    glossaryBlock,
    contextBlock,
    layer1HintBlock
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

async function runOfflineOcrOnTile(tileBase64, tileMime, tileRgba, tileW, tileH, sourceLang, glossary) {
  let ocrLines = [];
  let ocrEngine = "none";

  // 1) Browser built-in Shape Detection API (TextDetector via offscreen)
  const brOcr = await sendToOffscreen({
    type: "vl:offscreen-ocr",
    imageBase64: tileBase64,
    mimeType: tileMime
  });
  if (brOcr && brOcr.ok && Array.isArray(brOcr.lines) && brOcr.lines.length > 0) {
    ocrLines = brOcr.lines;
    ocrEngine = "browser-text-detector";
  }

  // 2) Windows Native OCR (Windows.Media.Ocr via Native Messaging com.vietlens.ocr)
  if (ocrLines.length === 0) {
    const winRes = await runWinOcrOnBase64(tileBase64, sourceLang);
    if (winRes && winRes.ok) {
      ocrEngine = winRes.language ? `win-ocr:${winRes.language}` : "win-ocr";
      if (Array.isArray(winRes.lines)) {
        ocrLines = winRes.lines;
      }
    }
  }

  if (ocrLines.length === 0) {
    return { ok: false, ocrEngine, blocks: [] };
  }

  // Detect speech bubble contours on tile pixels so OCR text snaps cleanly inside bubbles
  const detectedBubbles =
    tileRgba && tileW > 40 && tileH > 40
      ? MangaUtils.detectSpeechBubblesFromRgba(tileRgba, tileW, tileH)
      : [];

  const clustered = MangaUtils.clusterOcrLinesToBubbles(ocrLines, detectedBubbles, sourceLang);
  if (clustered.length === 0) {
    return { ok: true, ocrEngine, blocks: [] };
  }

  // Layer 1 Offline Translation of clustered bubble texts
  const srcTexts = clustered.map((c) => c.sourceText);
  const { translations, langs } = await translateLayer1Offline(srcTexts, sourceLang, glossary);

  const blocks = clustered.map((c, idx) => ({
    order: idx + 1,
    blockType: c.blockType || "dialogue",
    boxType: c.boxType || "bubble",
    sourceText: c.sourceText,
    translatedText: translations[idx] || c.sourceText,
    detectedLang: String(langs[idx] || "AUTO").toUpperCase(),
    bbox: c.bbox,
    lineCount: c.lineCount || 1
  }));

  return { ok: true, ocrEngine, blocks };
}

function notifyImageProgress(tabId, imgUrl, done, total, stage) {
  if (!tabId || !imgUrl) return;
  try {
    Promise.resolve(
      chrome.tabs.sendMessage(tabId, {
        type: "vl:image-progress",
        imgUrl,
        done,
        total,
        stage
      })
    ).catch(() => {});
  } catch {
    // Ignore
  }
}

async function encodeTileForPipeline(bitmap, tile, fallbackBase64, mimeType, needRgba) {
  let tileBase64 = fallbackBase64;
  let tileMime = mimeType;
  let tileRgba = null;
  let tileW = tile.width;
  let tileH = tile.height;

  if (bitmap && !tile.rawFallback) {
    const maxSendWidth = 1280;
    const scale = tile.width > maxSendWidth ? maxSendWidth / tile.width : 1;
    const outW = Math.max(1, Math.round(tile.width * scale));
    const outH = Math.max(1, Math.round(tile.height * scale));
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext("2d", { willReadFrequently: needRgba });
    ctx.drawImage(bitmap, tile.x, tile.y, tile.width, tile.height, 0, 0, outW, outH);
    if (needRgba) {
      tileRgba = ctx.getImageData(0, 0, outW, outH).data;
    }
    tileW = outW;
    tileH = outH;
    const encodedBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    tileBase64 = await blobToBase64(encodedBlob);
    tileMime = "image/jpeg";
  }

  return { tileBase64, tileMime, tileRgba, tileW, tileH };
}

/**
 * 2-Layer Manga Image Pipeline:
 *   Layer 1 (Offline): Tile Slicing (>1600px, 140px overlap) + Pixel Bubble Detection +
 *                      Offline OCR (TextDetector / WinOCR) + Offline Multi-Lang Engine.
 *   Layer 2 (Pro + AI Key only; PASS if no API key or Free): Vision AI refinement
 *                      using Glossary and Chapter Context Memory.
 */
async function translateMangaImagePipeline(blob, fallbackBase64, mimeType, options) {
  const {
    styleProfile,
    sourceLang,
    glossary,
    includeSfx,
    adaptiveBubbleColors,
    chapterContext,
    chapterContextEnabled,
    pageUrl,
    imgUrl,
    tabId,
    settings,
    useLayer2AI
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
      triggerHeight: MangaUtils.DEFAULT_TILE_TRIGGER_HEIGHT,
      maxTileHeight: MangaUtils.DEFAULT_TILE_HEIGHT,
      overlap: MangaUtils.DEFAULT_TILE_OVERLAP
    });
  } else {
    tiles = [{ index: 0, x: 0, y: 0, width: fullWidth, height: fullHeight, rawFallback: true }];
  }

  let runningContext = chapterContext || null;
  const rawCollected = [];
  let lastSceneSummary = "";
  let allGlossaryHints = [];
  let usedModel = "";
  let layerUsed = useLayer2AI ? 2 : 1;
  let ocrEngineUsed = "none";
  let anyOfflineOcrAvailable = false;
  let completedTiles = 0;

  notifyImageProgress(tabId, imgUrl, 0, tiles.length, useLayer2AI ? "ai" : "ocr");

  const processSingleTile = async (tIdx, ctxSnapshot) => {
    const tile = tiles[tIdx];
    const { tileBase64, tileMime, tileRgba, tileW, tileH } = await encodeTileForPipeline(
      bitmap,
      tile,
      fallbackBase64,
      mimeType,
      !useLayer2AI
    );

    if (!useLayer2AI) {
      // Layer 1 ONLY (Free tier OR Pro without AI API key -> PASS Layer 2)
      const layer1Res = await runOfflineOcrOnTile(
        tileBase64,
        tileMime,
        tileRgba,
        tileW,
        tileH,
        sourceLang,
        glossary
      );
      if (layer1Res.ocrEngine !== "none") {
        anyOfflineOcrAvailable = true;
        ocrEngineUsed = layer1Res.ocrEngine;
      }

      const mappedTileBlocks = [];
      for (let i = 0; i < layer1Res.blocks.length; i++) {
        const b = layer1Res.blocks[i];
        const remapped = MangaUtils.remapTileBboxToFull(b.bbox, tile, fullHeight);
        const blockObj = {
          id: `l1-${Date.now()}-${tIdx}-${i}`,
          order: tIdx * 100 + (b.order || i + 1),
          blockType: b.blockType || "dialogue",
          boxType: b.boxType || "bubble",
          sourceText: b.sourceText,
          translatedText: b.translatedText,
          detectedLang: b.detectedLang || "AUTO",
          bbox: remapped.bbox,
          edgeMarginScore: remapped.edgeMarginScore,
          lineCount: b.lineCount || 1,
          layer: 1,
          fromCache: false
        };
        mappedTileBlocks.push(blockObj);
        rawCollected.push(blockObj);
      }
      completedTiles++;
      notifyImageProgress(tabId, imgUrl, completedTiles, tiles.length, "ocr");
      return { mappedTileBlocks, sceneSummary: "", glossaryHints: [] };
    }

    // Layer 2: Pro + API Key AI Vision (skips slow WinOCR spawning)
    const prompts = buildMangaPrompts(
      styleProfile,
      sourceLang,
      glossary,
      includeSfx,
      ctxSnapshot,
      { index: tIdx, totalTiles: tiles.length },
      null
    );

    const { data: parsed, model } = await callVisionProviderForTile(
      tileBase64,
      tileMime,
      prompts,
      settings
    );
    if (model) usedModel = model;

    const sceneSummary =
      parsed && typeof parsed.sceneSummary === "string" ? parsed.sceneSummary.trim() : "";
    const glossaryHints =
      parsed && Array.isArray(parsed.glossaryHints) ? parsed.glossaryHints : [];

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
        id: `l2-${Date.now()}-${tIdx}-${i}`,
        order: Number.isFinite(Number(item.order)) ? tIdx * 100 + Number(item.order) : tIdx * 100 + i + 1,
        blockType,
        boxType,
        sourceText,
        translatedText,
        detectedLang: String(item.l || "AUTO").toUpperCase().slice(0, 6),
        bbox: remapped.bbox,
        edgeMarginScore: remapped.edgeMarginScore,
        lineCount: Math.max(1, Math.min(20, Math.round(Number(item.lc) || 1))),
        layer: 2,
        fromCache: false
      };
      mappedTileBlocks.push(blockObj);
      rawCollected.push(blockObj);
    }

    completedTiles++;
    notifyImageProgress(tabId, imgUrl, completedTiles, tiles.length, "ai");
    return { mappedTileBlocks, sceneSummary, glossaryHints };
  };

  try {
    const canParallelAiTiles = useLayer2AI && !chapterContextEnabled && tiles.length > 1;
    if (canParallelAiTiles) {
      const concurrency = 2;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < tiles.length) {
          const idx = cursor++;
          const res = await processSingleTile(idx, runningContext);
          if (res.sceneSummary) lastSceneSummary = res.sceneSummary;
          if (res.glossaryHints.length > 0) allGlossaryHints = allGlossaryHints.concat(res.glossaryHints);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, tiles.length) }, runWorker));
    } else {
      for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
        const res = await processSingleTile(tIdx, runningContext);
        if (res.sceneSummary) lastSceneSummary = res.sceneSummary;
        if (res.glossaryHints.length > 0) allGlossaryHints = allGlossaryHints.concat(res.glossaryHints);
        if (useLayer2AI && tiles.length > 1 && res.mappedTileBlocks.length > 0) {
          runningContext = MangaUtils.updateChapterContext(
            runningContext,
            pageUrl,
            res.mappedTileBlocks,
            lastSceneSummary,
            allGlossaryHints
          );
        }
      }
    }

    if (!useLayer2AI && !anyOfflineOcrAvailable) {
      const err = new Error(
        "Chưa phát hiện bộ OCR offline trên máy (WinOCR / TextDetector). Hãy chạy VietLensExtension/win-ocr-host/install-win-ocr.bat để bật Windows OCR miễn phí, hoặc kích hoạt Pro + API Key để dùng AI Lớp 2."
      );
      err.code = "NO_OFFLINE_OCR";
      throw err;
    }

    // Deduplicate overlap blocks between adjacent tiles
    let blocks = MangaUtils.deduplicateTiledBlocks(rawCollected);
    // Filter SFX when user keeps SFX disabled
    blocks = MangaUtils.filterBlocksBySfx(blocks, includeSfx);
    // Sort in comic reading order
    blocks = MangaUtils.normalizeReadingOrder(blocks, sourceLang);

    // Expand narrow vertical CJK boxes gently + resolve post-expansion overlaps
    const aspectRatio = fullHeight / Math.max(1, fullWidth);
    const allBboxes = blocks.map((b) => b.bbox);
    blocks = blocks.map((b, idx) =>
      Object.assign({}, b, {
        bbox: MangaUtils.expandVerticalBubbleBox(b.bbox, b.boxType, allBboxes, idx, aspectRatio)
      })
    );
    blocks = MangaUtils.resolveBubbleOverlaps(blocks);

    // Sample true bubble background & text colors directly from full image pixels (WCAG contrast verified)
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
      model: usedModel || ocrEngineUsed,
      layer: layerUsed,
      ocrEngine: ocrEngineUsed,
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

  const isPro = hasValidProLicense(settings);
  const hasAI = hasConfiguredAI(settings);
  const useLayer2AI = isPro && hasAI && styleProfile !== "vietphrase";
  const engineTag = useLayer2AI
    ? `layer2:${settings.aiProvider}:${settings.aiQuality}`
    : "layer1:offline";

  if (texts.length === 0) {
    return { ok: true, translations: [], cacheHits: 0, engine: engineTag, layer: useLayer2AI ? 2 : 1 };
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

  let actualLayer = 1;
  if (uncachedTexts.length > 0) {
    try {
      // Layer 1 ALWAYS runs offline first (Chinese primary -> Japanese secondary -> English basic)
      const layer1 = await translateLayer1Offline(uncachedTexts, sourceLang, glossary);
      let translated = layer1.translations;

      // Layer 2 AI refinement (Pro + API Key only; otherwise PASS!)
      if (useLayer2AI) {
        try {
          translated = await translateBatchWithAI(
            uncachedTexts,
            styleProfile,
            sourceLang,
            glossary,
            settings,
            layer1.translations
          );
          actualLayer = 2;
        } catch {
          // If Layer 2 AI fails, gracefully pass and keep Layer 1 offline output
          actualLayer = 1;
        }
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
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Không dịch được trang lúc này."
      };
    }
  }

  return { ok: true, translations: results, cacheHits, engine: engineTag, layer: actualLayer };
}

async function handleTranslateImage(payload, sender) {
  const settings = await getSettings();
  const isPro = hasValidProLicense(settings);
  const hasAI = hasConfiguredAI(settings);
  // Layer 2 AI requires Pro + API Key; Free or Pro-without-key uses Layer 1 offline engine ("nếu không có api ai thì pass")
  const useLayer2AI = isPro && hasAI;

  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary)
    ? payload.glossary
    : Array.isArray(settings.glossary)
    ? settings.glossary
    : [];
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
  const tierSig = useLayer2AI ? `l2:${settings.aiProvider}:${settings.aiQuality}` : "l1:offline";
  const cacheKey = `${tierSig}|${styleProfile}|${sourceLang}|sfx:${includeSfx}|${glossSig}|${imgUrl}`;
  if (!forceRefresh && imgUrl && IMAGE_CACHE.has(cacheKey)) {
    const quota = isPro ? null : await getFreeImageQuotaState();
    return { ok: true, blocks: IMAGE_CACHE.get(cacheKey), fromCache: true, layer: useLayer2AI ? 2 : 1, quota };
  }

  if (!isPro) {
    const quota = await getFreeImageQuotaState();
    if (quota.remaining <= 0) {
      return {
        ok: false,
        quotaExhausted: true,
        quota,
        error: `Bạn đã dùng hết ${quota.limit}/${quota.limit} lượt dịch ảnh miễn phí hôm nay (dịch thô Lớp 1). Quay lại ngày mai hoặc nâng cấp Pro BYOK (49k) để mở khóa không giới hạn & AI Lớp 2.`
      };
    }
  }

  let blob = null;
  let fallbackBase64 = "";
  let mimeType = payload.mimeType || "image/jpeg";

  if (payload.imageBase64) {
    try {
      fallbackBase64 = payload.imageBase64.includes(",")
        ? payload.imageBase64.split(",")[1]
        : payload.imageBase64;
      blob = base64ToBlob(fallbackBase64, mimeType);
    } catch {
      return { ok: false, error: "Dữ liệu ảnh gửi lên không hợp lệ." };
    }
  } else if (imgUrl.startsWith("data:image/")) {
    try {
      const semi = imgUrl.indexOf(";");
      mimeType = semi > 5 ? imgUrl.slice(5, semi) : "image/jpeg";
      fallbackBase64 = imgUrl.includes(",") ? imgUrl.split(",")[1] : imgUrl;
      blob = base64ToBlob(fallbackBase64, mimeType);
    } catch {
      return { ok: false, error: "Dữ liệu ảnh data-URL không hợp lệ." };
    }
  } else {
    notifyImageProgress(tabId, imgUrl, 0, 1, "fetch");
    try {
      let fetched = await fetchBufferWithTimeout(imgUrl, { credentials: "include" }, 12000);
      if (!fetched.ok && (fetched.status === 401 || fetched.status === 403)) {
        fetched = await fetchBufferWithTimeout(imgUrl, { credentials: "omit" }, 12000);
      }
      if (!fetched.ok) {
        return { ok: false, error: `Không tải được ảnh gốc (HTTP ${fetched.status}).` };
      }
      if (fetched.contentType && fetched.contentType.startsWith("image/")) {
        mimeType = fetched.contentType.split(";")[0].trim();
      }
      if (fetched.buf.byteLength > 15 * 1024 * 1024) {
        return { ok: false, error: "Ảnh quá lớn (> 15MB)." };
      }
      blob = new Blob([fetched.buf], { type: mimeType });
      fallbackBase64 = arrayBufferToBase64(fetched.buf);
    } catch (err) {
      return {
        ok: false,
        error:
          err && err.name === "AbortError"
            ? "Tải ảnh gốc quá thời gian (timeout)."
            : "Không thể tải dữ liệu ảnh từ trang web này."
      };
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
      chapterContextEnabled,
      pageUrl,
      imgUrl,
      tabId,
      settings,
      useLayer2AI
    });

    if (chapterContextEnabled && tabId && result.nextContext) {
      TAB_CHAPTER_CONTEXT.set(tabId, result.nextContext);
    }

    if (imgUrl) {
      setLru(IMAGE_CACHE, cacheKey, result.blocks, IMAGE_CACHE_MAX);
    }

    let quota = null;
    if (!isPro) {
      quota = await consumeFreeImageQuota();
    }

    return {
      ok: true,
      blocks: result.blocks,
      tileCount: result.tileCount,
      model: result.model,
      layer: result.layer,
      ocrEngine: result.ocrEngine,
      quota,
      sceneSummary: result.sceneSummary,
      contextLines: result.nextContext ? result.nextContext.recentLines.length : 0,
      fromCache: false,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      code: err && err.code ? err.code : undefined,
      error: err instanceof Error ? err.message : "Lỗi dịch ảnh truyện."
    };
  }
}

async function getOfflineCapabilities() {
  await multiLangEngine.ensureLoaded().catch(() => {});
  const [winOcr, offscreenResp, quota] = await Promise.all([
    pingWinOcrHost(),
    sendToOffscreen({ type: "vl:offscreen-capabilities" }),
    getFreeImageQuotaState()
  ]);
  return {
    ok: true,
    dicts: multiLangEngine.stats,
    winOcr: winOcr && winOcr.ok ? { available: true, languages: winOcr.availableLanguages || [] } : { available: false, languages: [] },
    browser: (offscreenResp && offscreenResp.ok && offscreenResp.caps) || {
      hasTranslator: false,
      hasLanguageDetector: false,
      hasTextDetector: false,
      pairs: {}
    },
    quota
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "vl:translate-texts") {
    handleTranslateTexts(message)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Lỗi dịch văn bản." })
      );
    return true;
  }

  if (message.type === "vl:translate-image") {
    handleTranslateImage(message, sender)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Lỗi dịch ảnh." })
      );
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

  if (message.type === "vl:get-capabilities") {
    getOfflineCapabilities()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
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
