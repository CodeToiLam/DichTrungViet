"use strict";

importScripts(
  "engine/trie.js",
  "engine/whitelist.js",
  "engine/name-detector.js",
  "engine/grammar-engine.js",
  "engine/dict-cache.js",
  "engine/sfx-normalizer.js",
  "manga/bubble-merger.js",
  "manga/inpainter.js",
  "manga/bubble-fitter.js",
  "manga/typesetter.js",
  "manga/translation-pipeline.js",
  "manga-utils.js",
  "vietphrase-engine.js",
  "multi-lang-engine.js",
  "mt-utils.js"
);

const MangaUtils = globalThis.VietLensMangaUtils;
const BubbleMergerMod = globalThis.VietLensBubbleMerger;
const InpainterMod = globalThis.VietLensInpainter;
const BubbleFitterMod = globalThis.VietLensBubbleFitter;
const TypesetterMod = globalThis.VietLensTypesetter;
const TranslationPipeline = globalThis.VietLensTranslationPipeline;
const MtUtils = globalThis.VietLensMtUtils;
const { isChineseText, containsHanzi, preprocessChineseOcrText, toSimplifiedChinese, postProcessVietnamese } = globalThis.VietLensVietPhrase;
const { MultiLangEngine, detectLanguage } = globalThis.VietLensMultiLang;
const multiLangEngine = new MultiLangEngine();
const FREE_DAILY_IMAGE_LIMIT = 10;

function vlTrace(stage, detail) {
  try {
    console.info(`[VietLens][${stage}]`, detail);
  } catch {
    // Ignore logging errors
  }
}

function vlTraceError(stage, detail) {
  try {
    console.warn(`[VietLens][${stage}]`, detail);
  } catch {
    // Ignore logging errors
  }
}

// Paste your deployed Cloudflare Worker URL here before publishing (e.g. "https://vietlens-api.workers.dev")
const DEFAULT_WORKER_URL = "";

const DEFAULT_SETTINGS = {
  // AI Engine & Multi-Provider BYOK (Zero server AI cost)
  aiProvider: "gemini", // "gemini" | "openai-compatible"
  aiQuality: "balanced", // "balanced" (gemini-3.5-flash-lite) | "pro" (gemini-4-hydrogen)
  geminiApiKey: "",
  googleCloudVisionApiKey: "",
  openaiPreset: "openrouter", // "openrouter" | "groq" | "deepseek" | "custom"
  openaiBaseUrl: "https://openrouter.ai/api/v1",
  openaiApiKey: "",
  openaiModel: "google/gemini-2.5-flash",
  claudeApiKey: "",
  claudeModel: "claude-3-5-sonnet-latest",
  localLlmBaseUrl: "",
  localLlmModel: "",
  customStylePrompt: "",
  storyGenre: "",
  enableGoogleFreeFallback: true,
  // License & Anti-Share Device Binding (Cloudflare Worker + D1)
  workerBaseUrl: DEFAULT_WORKER_URL,
  licenseKey: "",
  licenseState: null, // { valid, plan, devicesUsed, maxDevices, expiresAt, resetAvailable }
  // Page & Manga Translation Preferences
  themeMode: "dark",
  displayMode: "replace", // "replace" | "bilingual" | "original"
  styleProfile: "vietphrase", // "vietphrase" | "google-smooth"
  readingMode: "thuanviet", // "thuanviet" | "novel"
  offlineMtEngine: "moxhimt-30", // "moxhimt-30" | "vp2vi" | "dict"
  imageMode: "auto", // "auto" | "ecommerce" | "comic"
  sourceLang: "auto", // "auto" | "zh" | "ja" | "ko" | "en"
  autoDomains: [],
  mangaAutoTranslate: false,
  showImageHoverButton: true,
  includeSfx: false,
  adaptiveBubbleColors: true,
  chapterContextEnabled: true,
  debugMangaPipeline: false,
  glossary: [
    { source: "宗门", target: "Tông môn" },
    { source: "筑基", target: "Trúc Cơ" },
    { source: "剑意", target: "Kiếm Ý" }
  ]
};

// Short-term in-memory caches inside service worker (LRU + TTL + In-Flight Deduplication)
const TEXT_CACHE = new Map();
const TEXT_CACHE_MAX = 3000;
const IMAGE_CACHE_MAX = 150;
const IMAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h TTL
const IMAGE_CACHE = new TranslationPipeline.LruTtlCache({
  maxEntries: IMAGE_CACHE_MAX,
  ttlMs: IMAGE_CACHE_TTL_MS
});
const IMAGE_INFLIGHT = new TranslationPipeline.InFlightDeduplicator();
const IMAGE_LAYER1_CACHE = new Map(); // ocrbase|sourceLang|sfx|imgUrl -> finalized Layer 1 OCR blocks
const IMAGE_LAYER1_CACHE_MAX = 80;
const TAB_CHAPTER_CONTEXT = new Map(); // tabId -> ChapterContext
const ROLLING_CONTEXT = new TranslationPipeline.RollingContextMemory({ maxPairs: 10 });

const PERSIST_CACHE_STORAGE_KEY = "vlImageResultCacheV1";
const PERSIST_CONTEXT_STORAGE_KEY = "vlRollingContextV1";
const PERSIST_CACHE_MAX = 40;
let _translationStateHydrated = false;
let _persistTimer = null;

async function hydrateTranslationStateOnce() {
  if (_translationStateHydrated) return;
  _translationStateHydrated = true;
  try {
    const stored = await chrome.storage.local.get([
      PERSIST_CACHE_STORAGE_KEY,
      PERSIST_CONTEXT_STORAGE_KEY
    ]);
    if (stored && Array.isArray(stored[PERSIST_CACHE_STORAGE_KEY])) {
      IMAGE_CACHE.fromJSON(stored[PERSIST_CACHE_STORAGE_KEY]);
    }
    if (stored && Array.isArray(stored[PERSIST_CONTEXT_STORAGE_KEY])) {
      ROLLING_CONTEXT.fromJSON(stored[PERSIST_CONTEXT_STORAGE_KEY]);
    }
  } catch {
    // Non-fatal: continue with empty in-memory caches
  }
}

function schedulePersistTranslationState() {
  if (_persistTimer) return;
  _persistTimer = setTimeout(async () => {
    _persistTimer = null;
    try {
      // Persist only lightweight text blocks (strip heavy base64 cleanOverlays) to stay tiny in chrome.storage.local
      const lightEntries = IMAGE_CACHE.toJSON()
        .slice(-PERSIST_CACHE_MAX)
        .map((entry) => {
          const val = entry && entry.value;
          const rawBlocks = Array.isArray(val)
            ? val
            : val && Array.isArray(val.blocks)
            ? val.blocks
            : [];
          const blocks = rawBlocks.map((b) => {
            if (!b || typeof b !== "object") return b;
            const light = Object.assign({}, b);
            delete light._ocrLineBoxesFull;
            delete light._snap;
            if (light.mask && typeof light.mask === "object") {
              light.mask = {
                hasMask: Boolean(light.mask.hasMask),
                width: light.mask.width,
                height: light.mask.height,
                offsetX: light.mask.offsetX,
                offsetY: light.mask.offsetY
              };
            }
            return light;
          });
          return {
            key: entry.key,
            expiresAt: entry.expiresAt,
            value: { blocks, cleanOverlays: [] }
          };
        });
      await chrome.storage.local.set({
        [PERSIST_CACHE_STORAGE_KEY]: lightEntries,
        [PERSIST_CONTEXT_STORAGE_KEY]: ROLLING_CONTEXT.toJSON()
      });
    } catch {
      // Ignore quota errors gracefully
    }
  }, 1500);
}

function resolveComicReadingDirection(sourceLang, imageSceneMode) {
  if (imageSceneMode === "comic" && String(sourceLang || "").toLowerCase() === "ja") {
    return "rtl";
  }
  return "ttb";
}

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
    const { scopeKey, storyKey } = TranslationPipeline.deriveStoryScopeKey(tabId, changeInfo.url);
    ROLLING_CONTEXT.ensureScope(scopeKey, storyKey);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  TAB_CHAPTER_CONTEXT.delete(tabId);
  ROLLING_CONTEXT.reset(`tab:${tabId}`);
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
  if (!ready) return { ok: false, error: "Không thể khởi tạo Offscreen Document." };
  try {
    const resp = await Promise.race([
      chrome.runtime.sendMessage(Object.assign({}, msg, { target: "offscreen" })),
      new Promise((resolve) =>
        setTimeout(() => resolve({ ok: false, timeout: true, error: `Offscreen timeout (${timeoutMs}ms)` }), timeoutMs)
      )
    ]);
    return resp || { ok: false, error: "Offscreen không phản hồi." };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err || "Offscreen error") };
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
  if (!chrome.runtime) return { ok: false, error: "chrome.runtime không khả dụng." };
  const payload = {
    cmd: "ocr",
    imageBase64,
    sourceLang: sourceLang || "auto"
  };
  const pooled = await sendWinOcrPersistent(payload, 20000);
  if (pooled) return pooled;
  if (typeof chrome.runtime.sendNativeMessage !== "function") {
    return { ok: false, error: "Trình duyệt không hỗ trợ Native Messaging cho WinOCR." };
  }
  try {
    const resp = await chrome.runtime.sendNativeMessage("com.vietlens.ocr", payload);
    return resp || { ok: false, error: "WinOCR host không trả về dữ liệu." };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err || "Không kết nối được com.vietlens.ocr")
    };
  }
}

let cachedOfflineOcrProbe = { checkedAt: 0, available: false };
let winOcrHostMissing = false;

async function isOfflineOcrLikelyAvailable() {
  const now = Date.now();
  if (now - cachedOfflineOcrProbe.checkedAt < 90000) {
    return cachedOfflineOcrProbe.available;
  }
  const [winPing, offCaps] = await Promise.all([
    pingWinOcrHost().catch(() => ({ ok: false })),
    sendToOffscreen({ type: "vl:offscreen-capabilities" }, 2500).catch(() => ({ ok: false }))
  ]);
  if (winPing && winPing.ok) {
    winOcrHostMissing = false;
  }
  const available = Boolean(
    (winPing && winPing.ok) ||
      (offCaps &&
        offCaps.ok &&
        offCaps.caps &&
        (offCaps.caps.hasTextDetector || offCaps.caps.hasWasmOcr || offCaps.caps.hasPpocr))
  );
  cachedOfflineOcrProbe = { checkedAt: now, available };
  return available;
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

function normalizeOfflineMtEngine(engine, settings) {
  const raw = String(engine || (settings && settings.offlineMtEngine) || "moxhimt-30").toLowerCase();
  if (raw === "vp2vi") return "vp2vi";
  if (raw === "dict" || raw === "off" || raw === "none") return "dict";
  return "moxhimt-30";
}

function collectLockedAsciiNamesForDraft(sourceText, draftText, vpEngine, glossary) {
  const names = new Set();
  const draft = String(draftText || "");
  if (!draft) return [];
  const simp = toSimplifiedChinese(String(sourceText || ""));

  if (Array.isArray(glossary)) {
    for (let i = 0; i < glossary.length; i++) {
      const g = glossary[i];
      if (!g || !g.target) continue;
      const t = String(g.target).trim();
      if (t && draft.includes(t)) names.add(t);
    }
  }
  if (MtUtils && MtUtils.MT_LOCKED_BRANDS instanceof Map) {
    for (const [k, v] of MtUtils.MT_LOCKED_BRANDS.entries()) {
      if (simp.includes(k) && v && draft.includes(v)) names.add(v);
    }
  }
  const namesOverride =
    vpEngine && vpEngine._namesOverride && typeof vpEngine._namesOverride.has === "function"
      ? vpEngine._namesOverride
      : null;
  if (namesOverride && simp.length >= 2) {
    for (let i = 0; i < simp.length; i++) {
      const maxLen = Math.min(10, simp.length - i);
      for (let len = maxLen; len >= 2; len--) {
        const sub = simp.slice(i, i + len);
        if (!namesOverride.has(sub)) continue;
        const val = namesOverride.get(sub);
        if (val && /[A-Za-z]/.test(val) && draft.includes(val)) names.add(val);
      }
    }
  }
  return Array.from(names);
}

let neuralMtCooldownUntil = 0;
let yoloBubblesDisabled = false;
const browserTranslatorUnavailable = new Set();

async function applyLocalNeuralMtIfEnabled(texts, langs, fallbackOut, glossary, options) {
  const opts = options || {};
  const mtEngine = normalizeOfflineMtEngine(opts.offlineMtEngine || "dict");
  if (mtEngine === "dict" || !MtUtils) return fallbackOut;
  if (Date.now() < neuralMtCooldownUntil) return fallbackOut;

  const isThuanViet = normalizeReadingMode(opts.readingMode) === "thuanviet";
  const vpEngine = multiLangEngine && multiLangEngine.zh ? multiLangEngine.zh : null;
  if (!vpEngine) return fallbackOut;

  // Gather only Chinese lines that benefit from neural MT (bypassing short UI labels & Taobao keyword soups)
  const jobs = [];
  const flatChunks = [];

  for (let i = 0; i < texts.length; i++) {
    if (langs[i] !== "zh") continue;
    const rawSrc = String(texts[i] || "").trim();
    if (!rawSrc || !containsHanzi(rawSrc)) continue;
    if (isThuanViet && MtUtils.shouldBypassNeuralMtForThuanViet(rawSrc, vpEngine, glossary)) {
      continue;
    }

    if (mtEngine === "moxhimt-30") {
      const normalizedSrc = opts.isOcr ? preprocessChineseOcrText(rawSrc) : rawSrc;
      const chunks = MtUtils.splitTextIntoMtChunks(normalizedSrc, 190);
      if (chunks.length === 0) continue;
      const jobChunks = [];
      for (let c = 0; c < chunks.length; c++) {
        const chunkText = chunks[c].text;
        const { maskedText, placeholders } = MtUtils.protectTermsForNeuralMt(chunkText, vpEngine, glossary);
        const chunkFallback =
          chunks.length === 1 && chunkText === rawSrc && fallbackOut && fallbackOut[i]
            ? fallbackOut[i]
            : vpEngine.translate(chunkText, glossary, {
                readingMode: isThuanViet ? "thuanviet" : "novel",
                isOcr: Boolean(opts.isOcr)
              });
        jobChunks.push({
          flatIdx: flatChunks.length,
          lineIndex: chunks[c].lineIndex,
          maskedText,
          placeholders,
          fallback: chunkFallback
        });
        flatChunks.push(maskedText);
      }
      jobs.push({ index: i, mode: "moxhimt-30", jobChunks, wholeFallback: fallbackOut[i] });
    } else if (mtEngine === "vp2vi") {
      // Feed Layer 1 VietPhrase draft (novel register preserves proper terms best for vp2vi, then we convert register cleanly)
      const draftText = vpEngine.translate(rawSrc, glossary, {
        readingMode: "novel",
        isOcr: Boolean(opts.isOcr)
      });
      if (!draftText || draftText.length < 6) continue;
      const lockedNames = collectLockedAsciiNamesForDraft(rawSrc, draftText, vpEngine, glossary);
      const chunks = MtUtils.splitTextIntoMtChunks(draftText, 220);
      if (chunks.length === 0) continue;
      const jobChunks = [];
      for (let c = 0; c < chunks.length; c++) {
        jobChunks.push({
          flatIdx: flatChunks.length,
          lineIndex: chunks[c].lineIndex,
          draft: chunks[c].text,
          lockedNames
        });
        flatChunks.push(chunks[c].text);
      }
      jobs.push({ index: i, mode: "vp2vi", jobChunks, wholeFallback: fallbackOut[i] });
    }
  }

  if (jobs.length === 0 || flatChunks.length === 0) return fallbackOut;

  const t0 = Date.now();
  const mtTimeoutMs = opts.isOcr ? 12000 : 18000;
  const resp = await sendToOffscreen(
    {
      type: "vl:offscreen-mt-translate",
      modelKey: mtEngine,
      texts: flatChunks
    },
    mtTimeoutMs
  );

  if (!resp || !resp.ok || !Array.isArray(resp.translations) || resp.translations.length !== flatChunks.length) {
    neuralMtCooldownUntil = Date.now() + 5 * 60 * 1000;
    vlTrace("LAYER1:NEURAL-MT:FALLBACK", {
      model: mtEngine,
      reason: (resp && resp.error) || "unavailable"
    });
    return fallbackOut;
  }

  const out = fallbackOut.slice();
  let validChunks = 0;
  let totalChunks = 0;

  for (let j = 0; j < jobs.length; j++) {
    const job = jobs[j];
    const linesMap = new Map();
    for (let c = 0; c < job.jobChunks.length; c++) {
      const jc = job.jobChunks[c];
      const rawMt = resp.translations[jc.flatIdx];
      totalChunks++;
      let chunkResult = "";
      if (job.mode === "moxhimt-30") {
        const check = MtUtils.restoreAndValidateMtOutput(
          jc.maskedText,
          rawMt,
          jc.placeholders,
          jc.fallback,
          { thuanVietMode: isThuanViet }
        );
        if (check.valid) validChunks++;
        else vlTrace("LAYER1:MOXHI:GUARD-FALLBACK", { reason: check.reason });
        chunkResult = check.text;
      } else {
        const check = MtUtils.validatePolishOutput(jc.draft, rawMt, jc.lockedNames);
        if (check.valid) {
          validChunks++;
          chunkResult = isThuanViet ? postProcessVietnamese(check.text, { thuanVietMode: true }) : check.text;
        } else {
          vlTrace("LAYER1:VP2VI:GUARD-FALLBACK", { reason: check.reason });
          chunkResult = isThuanViet ? postProcessVietnamese(jc.draft, { thuanVietMode: true }) : jc.draft;
        }
      }
      if (!linesMap.has(jc.lineIndex)) linesMap.set(jc.lineIndex, []);
      if (chunkResult) linesMap.get(jc.lineIndex).push(chunkResult);
    }

    const joined = Array.from(linesMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, parts]) => parts.join(" ").replace(/\s{2,}/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    if (joined) {
      out[job.index] = joined;
    }
  }

  vlTrace("LAYER1:NEURAL-MT:OK", {
    model: mtEngine,
    device: resp.device || "unknown",
    jobs: jobs.length,
    validChunks,
    totalChunks,
    latencyMs: Date.now() - t0
  });
  return out;
}

/**
 * Layer 1 Offline Translation (Zero external servers, zero API key, single shared multiLangEngine):
 *   1. Chinese (zh): Primary VietPhrase + optional local ONNX Neural MT (MoxhiMT-30 or vp2vi-polish)
 *   2. Japanese (ja): Browser on-device Translator (if ready) OR JaVi Offline Engine + Shinjitai HanViet + Katakana
 *   3. English (en): Browser on-device Translator (if ready) OR EnVi Offline Engine + Lemmatizer + Syntax Rules
 */
async function translateLayer1Offline(texts, sourceLang, glossary, options) {
  await multiLangEngine.ensureLoaded();

  const { translations: engineOut, langs } = multiLangEngine.translateBatch(texts, sourceLang, glossary, options);
  let out = engineOut.slice();

  // Opportunistically leverage Chrome/Edge built-in on-device Translator for JA/EN (never replaces primary Chinese VietPhrase!)
  const jaIndices = [];
  const jaTexts = [];
  const enIndices = [];
  const enTexts = [];
  const KANA_CHAR_RE = /[\u3040-\u30FF]/;
  const isOcrMode = Boolean(options && options.isOcr);
  const pageHasKana = isOcrMode && texts.some((t) => KANA_CHAR_RE.test(String(t || "")));
  const forceJaPage =
    sourceLang === "ja" || (pageHasKana && options && options.imageSceneMode === "comic" && sourceLang !== "zh");

  for (let i = 0; i < texts.length; i++) {
    const hasKana = KANA_CHAR_RE.test(texts[i]);
    if ((langs[i] === "ja" || (forceJaPage && langs[i] === "zh")) && (sourceLang !== "zh" || isOcrMode || hasKana)) {
      langs[i] = "ja";
      jaIndices.push(i);
      jaTexts.push(texts[i]);
    } else if (langs[i] === "en" && sourceLang !== "zh") {
      enIndices.push(i);
      enTexts.push(texts[i]);
    }
  }

  // Local ONNX Neural MT for Chinese prose (MoxhiMT-30 direct or vp2vi polish; gracefully falls back to dictionary)
  if (options && options.offlineMtEngine && options.offlineMtEngine !== "dict") {
    out = await applyLocalNeuralMtIfEnabled(texts, langs, out, glossary, options);
  }

  if (jaTexts.length > 0 && !browserTranslatorUnavailable.has("ja")) {
    const brJa = await sendToOffscreen(
      { type: "vl:offscreen-translate", sourceLang: "ja", texts: jaTexts },
      5000
    );
    if (brJa && brJa.ok && Array.isArray(brJa.translations) && brJa.translations.length === jaTexts.length) {
      for (let k = 0; k < jaIndices.length; k++) {
        const candidate = applyGlossaryPostProcess(brJa.translations[k] || "", glossary);
        if (candidate.trim()) out[jaIndices[k]] = candidate.trim();
      }
      vlTrace("LAYER1:CHROME-TRANSLATOR:JA", { count: jaTexts.length, viaPivot: Boolean(brJa.viaPivot) });
    } else {
      if (!brJa || brJa.unsupported || /timeout|unavailable|not supported/i.test(String(brJa.error || ""))) {
        browserTranslatorUnavailable.add("ja");
      }
      vlTrace("LAYER1:CHROME-TRANSLATOR:JA-FALLBACK", {
        reason: (brJa && (brJa.error || (brJa.unsupported ? "unsupported" : "unknown"))) || "unavailable"
      });
    }
  }

  if (enTexts.length > 0 && !browserTranslatorUnavailable.has("en")) {
    const brEn = await sendToOffscreen(
      { type: "vl:offscreen-translate", sourceLang: "en", texts: enTexts },
      5000
    );
    if (brEn && brEn.ok && Array.isArray(brEn.translations) && brEn.translations.length === enTexts.length) {
      for (let k = 0; k < enIndices.length; k++) {
        const candidate = applyGlossaryPostProcess(brEn.translations[k] || "", glossary);
        if (candidate.trim()) out[enIndices[k]] = candidate.trim();
      }
    } else if (!brEn || brEn.unsupported || /timeout|unavailable|not supported/i.test(String(brEn.error || ""))) {
      browserTranslatorUnavailable.add("en");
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

const GEMINI_SAFETY_NONE = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" }
];

async function callGeminiJson(apiKey, bodyPayload, aiQuality) {
  const models = getGeminiModelOrder(aiQuality);
  let lastErr = "Lỗi gọi Gemini API.";
  let lastTransient = false;
  const retryDelays = [0, 750];
  const totalBudgetMs = 35000;
  const startedAt = Date.now();
  const finalPayload = Object.assign({}, bodyPayload, {
    safetySettings: Array.isArray(bodyPayload && bodyPayload.safetySettings)
      ? bodyPayload.safetySettings
      : GEMINI_SAFETY_NONE
  });

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    const remainingBeforeAttempt = totalBudgetMs - (Date.now() - startedAt);
    if (remainingBeforeAttempt < retryDelays[attempt] + 4000) {
      break;
    }
    if (retryDelays[attempt] > 0) {
      await sleepMs(retryDelays[attempt]);
    }
    let attemptTransient = false;

    for (const model of models) {
      const remaining = totalBudgetMs - (Date.now() - startedAt);
      if (remaining < 4000) {
        lastErr = lastErr || "Gemini API phản hồi quá lâu (timeout).";
        attemptTransient = false;
        break;
      }
      const reqTimeoutMs = Math.min(18000, remaining);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let resp;
      try {
        resp = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(finalPayload)
          },
          reqTimeoutMs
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
        const blockReason = data && data.promptFeedback && data.promptFeedback.blockReason;
        const finishReason =
          data && Array.isArray(data.candidates) && data.candidates[0] && data.candidates[0].finishReason;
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
            return { data: parseJsonSafe(text), rawText: text, model };
          } catch {
            lastErr = "Gemini trả về JSON không hợp lệ.";
            attemptTransient = true;
            continue;
          }
        }
        if (blockReason || finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT") {
          lastErr = `Gemini Safety Filter chặn nội dung (${blockReason || finishReason}).`;
          continue;
        }
      }

      const msg =
        (data && data.error && data.error.message) ||
        lastErr ||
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

async function callOpenAICompatibleJson(settings, systemPrompt, userContent, options) {
  const opts = options || {};
  const expectArray = Boolean(opts.expectArray);
  const baseUrl = String(settings.openaiBaseUrl || "").trim().replace(/\/+$/, "");
  const apiKey = String(settings.openaiApiKey || "").trim();
  const model = String(settings.openaiModel || "").trim();
  if (!baseUrl || !apiKey || !model) {
    throw new Error("Thiếu cấu hình Base URL, API Key hoặc Model cho OpenAI-compatible.");
  }

  const reqBody = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent }
    ]
  };
  // Never force response_format: json_object when expecting a top-level JSON array (e.g. JP->VI polish)
  if (!expectArray) {
    reqBody.response_format = { type: "json_object" };
  }

  const resp = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(reqBody)
    },
    25000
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
  if (expectArray) {
    return { rawText: content, data: null, model };
  }
  return { rawText: content, data: parseJsonSafe(content), model };
}

async function callAnthropicJson(settings, systemPrompt, userContent) {
  const apiKey = String(settings.claudeApiKey || "").trim();
  const model = String(settings.claudeModel || "claude-3-5-sonnet-latest").trim();
  if (!apiKey) {
    throw new Error("Thiếu Claude API Key.");
  }
  const resp = await fetchWithTimeout(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        system: systemPrompt,
        messages: [{ role: "user", content: userContent }]
      })
    },
    22000
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg =
      (data && data.error && data.error.message) ||
      `Claude trả về lỗi HTTP ${resp.status}`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  const text =
    data && Array.isArray(data.content)
      ? data.content.map((c) => (c && c.type === "text" ? c.text || "" : "")).join("")
      : "";
  if (!text.trim()) {
    throw new Error("Claude không trả về nội dung.");
  }
  return { rawText: text, model };
}

async function callLocalLlmJson(settings, systemPrompt, userContent) {
  const baseUrl = String(settings.localLlmBaseUrl || "").trim().replace(/\/+$/, "");
  const model = String(settings.localLlmModel || "llama3").trim();
  if (!baseUrl) {
    throw new Error("Thiếu Base URL cho Local LLM.");
  }
  const headers = { "Content-Type": "application/json" };
  if (settings.openaiApiKey && settings.openaiApiKey.trim()) {
    headers.Authorization = `Bearer ${settings.openaiApiKey.trim()}`;
  }
  const resp = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent }
        ]
      })
    },
    18000
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(`Local LLM lỗi HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const content =
    data &&
    Array.isArray(data.choices) &&
    data.choices[0] &&
    data.choices[0].message &&
    data.choices[0].message.content;
  if (!content) {
    throw new Error("Local LLM không trả về nội dung.");
  }
  return { rawText: content, model };
}

async function callGoogleFreeTranslateSingle(text, sourceLang) {
  const clean = String(text || "").trim();
  if (!clean) return "";
  const url = TranslationPipeline.buildGoogleFreeTranslateUrl(clean, sourceLang, "vi");
  const resp = await fetchWithTimeout(url, { method: "GET" }, 6000);
  if (!resp.ok) {
    const err = new Error(`Google Translate HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const data = await resp.json();
  return TranslationPipeline.parseGoogleFreeTranslateResponse(data);
}

async function callGoogleFreeTranslateBatch(texts, sourceLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const results = new Array(texts.length).fill("");
  const concurrency = Math.min(4, texts.length);
  let cursor = 0;
  async function worker() {
    while (cursor < texts.length) {
      const idx = cursor++;
      const t = String(texts[idx] || "").trim();
      if (!t) continue;
      try {
        results[idx] = await callGoogleFreeTranslateSingle(t, sourceLang);
      } catch {
        results[idx] = "";
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function buildLayer2WaterfallProviders(settings, systemInstruction, userPrompt, orderedBubbles, sourceLang, extraOpts) {
  const providers = [];
  const primary = String(settings.aiProvider || "gemini").toLowerCase();
  const activeSchema = (extraOpts && extraOpts.responseSchema) || IMAGE_BOX_REFINE_SCHEMA;
  const expectArray = Boolean(extraOpts && extraOpts.expectArray);

  const makeGemini = () => ({
    name: "gemini",
    timeoutMs: 22000,
    run: async () => {
      const res = await callGeminiJson(
        settings.geminiApiKey.trim(),
        {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: activeSchema
          }
        },
        settings.aiQuality
      );
      return {
        kind: "json",
        raw: res.rawText != null ? res.rawText : res.data,
        model: res.model || "gemini"
      };
    }
  });

  const makeOpenAI = () => ({
    name: "openai-compatible",
    timeoutMs: 20000,
    run: async () => {
      const res = await callOpenAICompatibleJson(settings, systemInstruction, userPrompt, { expectArray });
      return {
        kind: "json",
        raw: res.rawText || res.data,
        model: res.model || settings.openaiModel || "openai-compatible"
      };
    }
  });

  const makeClaude = () => ({
    name: "claude",
    timeoutMs: 20000,
    run: async () => {
      const res = await callAnthropicJson(settings, systemInstruction, userPrompt);
      return { kind: "json", raw: res.rawText, model: res.model || "claude" };
    }
  });

  const makeLocal = () => ({
    name: "local-llm",
    timeoutMs: 18000,
    run: async () => {
      const res = await callLocalLlmJson(settings, systemInstruction, userPrompt);
      return { kind: "json", raw: res.rawText, model: res.model || "local-llm" };
    }
  });

  const hasGemini = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
  const hasOpenAI = Boolean(
    settings.openaiBaseUrl &&
      settings.openaiBaseUrl.trim() &&
      settings.openaiApiKey &&
      settings.openaiApiKey.trim() &&
      settings.openaiModel &&
      settings.openaiModel.trim()
  );
  const hasClaude = Boolean(settings.claudeApiKey && settings.claudeApiKey.trim());
  const hasLocal = Boolean(settings.localLlmBaseUrl && settings.localLlmBaseUrl.trim());

  const candidateMap = {
    gemini: hasGemini ? makeGemini : null,
    "openai-compatible": hasOpenAI ? makeOpenAI : null,
    claude: hasClaude ? makeClaude : null,
    anthropic: hasClaude ? makeClaude : null,
    local: hasLocal ? makeLocal : null,
    "local-llm": hasLocal ? makeLocal : null
  };

  const added = new Set();
  const pushIfReady = (key) => {
    const canonical = key === "anthropic" ? "claude" : key === "local" ? "local-llm" : key;
    if (added.has(canonical)) return;
    const factory = candidateMap[key];
    if (factory) {
      providers.push(factory());
      added.add(canonical);
    }
  };

  pushIfReady(primary);
  pushIfReady("gemini");
  pushIfReady("openai-compatible");
  pushIfReady("claude");
  pushIfReady("local-llm");

  if (settings.enableGoogleFreeFallback !== false) {
    providers.push({
      name: "google-free",
      timeoutMs: 12000,
      run: async () => {
        const srcList = orderedBubbles.map((b) => b.sourceText);
        const translated = await callGoogleFreeTranslateBatch(srcList, sourceLang);
        const validCount = translated.filter((t) => t && t.trim()).length;
        if (validCount === 0) {
          throw new Error("Google Translate fallback returned empty.");
        }
        return {
          kind: "translations-array",
          translations: orderedBubbles.map((b, idx) => ({
            id: b.id,
            text: translated[idx] || ""
          })),
          model: "google-free"
        };
      }
    });
  }

  return providers;
}

// ============================================================================
// TEXT BATCH TRANSLATION (AI or Free)
// ============================================================================

function normalizeReadingMode(readingMode, settings) {
  const raw = String(readingMode || (settings && settings.readingMode) || "thuanviet").toLowerCase();
  if (raw === "hanviet" || raw === "hv" || raw === "han-viet") return "hanviet";
  return raw === "novel" ? "novel" : "thuanviet";
}

/**
 * Extract Glossary + Names_Override entries that actually match the current batch
 * so Layer 2 AI in ThuanViet mode keeps proper nouns & custom glossary accurate
 * WITHOUT needing contaminated Layer 1 Han-Viet drafts (`l1`).
 */
function extractMatchedTermsForAI(texts, glossary) {
  const rawJoined = Array.isArray(texts) ? texts.join("\n") : "";
  const simpJoined = toSimplifiedChinese(rawJoined);
  const seen = new Set();
  const matched = [];

  if (Array.isArray(glossary)) {
    for (let i = 0; i < glossary.length; i++) {
      const g = glossary[i];
      if (!g || !g.source || !g.target) continue;
      const src = String(g.source).trim();
      const dst = String(g.target).trim();
      if (!src || !dst) continue;
      const simp = toSimplifiedChinese(src);
      if (rawJoined.includes(src) || simpJoined.includes(simp)) {
        if (!seen.has(simp)) {
          seen.add(simp);
          matched.push({ source: src, target: dst });
        }
      }
      if (matched.length >= 40) return matched;
    }
  }

  const namesMap =
    multiLangEngine &&
    multiLangEngine.zh &&
    multiLangEngine.zh._namesOverride &&
    typeof multiLangEngine.zh._namesOverride.entries === "function"
      ? multiLangEngine.zh._namesOverride
      : null;
  if (namesMap && namesMap.size > 0 && simpJoined) {
    for (const [k, v] of namesMap.entries()) {
      if (!k || k.length < 2 || !v || seen.has(k)) continue;
      if (simpJoined.includes(k)) {
        seen.add(k);
        matched.push({ source: k, target: v });
        if (matched.length >= 40) break;
      }
    }
  }

  return matched;
}

function buildTextBatchAIPrompts(texts, styleProfile, sourceLang, glossary, layer1Drafts, readingMode) {
  const mode = normalizeReadingMode(readingMode);
  const isThuanViet = mode === "thuanviet";

  const langHint =
    sourceLang === "auto"
      ? "Thứ tự ưu tiên ngôn ngữ: 1) Tiếng Trung (chính) -> 2) Tiếng Nhật (phụ) -> 3) Tiếng Anh (cơ bản)."
      : `Ưu tiên ngôn ngữ gốc: ${String(sourceLang || "auto").toUpperCase()}.`;

  const matchedTerms = isThuanViet
    ? extractMatchedTermsForAI(texts, glossary)
    : Array.isArray(glossary)
    ? glossary.slice(0, 40).filter((g) => g && g.source && g.target)
    : [];

  const glossaryBlock =
    matchedTerms.length > 0
      ? `\nTừ điển & Tên riêng bắt buộc giữ nguyên (Glossary / Names Override):\n${matchedTerms
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  let systemInstruction;
  let payloadItems;
  let userPrompt;

  if (isThuanViet) {
    // Anti-contamination: DO NOT send Layer 1 Han-Viet drafts (`l1`) as anchors!
    payloadItems = texts.map((src, i) => ({ id: i, s: src }));
    systemInstruction = [
      "Bạn là LỚP DỊCH THỨ 2 (AI dịch Thuần Việt 100%) đọc trực tiếp văn bản gốc để dịch tự nhiên cho người Việt.",
      "YÊU CẦU BẮT BUỘC (CHẾ ĐỘ THUẦN VIỆT):",
      "1. Dịch sang tiếng Việt đời thường, tự nhiên, dễ hiểu như cách viết trên Shopee, Facebook, game hoặc báo mạng Việt Nam.",
      '2. Tuyệt đối hạn chế từ Hán-Việt khó hiểu; chuyển toàn bộ sang từ thuần Việt tự nhiên (ví dụ: "烘被" -> "sấy chăn", "孕婴可用" -> "an toàn cho mẹ & bé", "大号被夹" -> "kẹp chăn cỡ lớn", "声音/thanh âm" -> "giọng nói", "身影/thân ảnh" -> "bóng dáng").',
      "3. Dựa vào toàn bộ mảng text trong cùng batch để hiểu đúng ngữ cảnh (TMĐT / truyện tranh / game / web), dịch súc tích tự nhiên, không dịch word-by-word.",
      "4. Giữ nguyên thương hiệu tiếng Anh, mã sản phẩm, con số và các tên riêng trong Glossary / Names Override.",
      'Đầu vào là mảng JSON N phần tử {id, s} (chỉ gồm chữ gốc). Trả về JSON {"translations": [...]} có ĐÚNG N phần tử theo đúng thứ tự.',
      langHint,
      glossaryBlock
    ]
      .filter(Boolean)
      .join("\n");

    userPrompt = `Dịch đúng ${texts.length} đoạn gốc sau sang tiếng Việt thuần tự nhiên theo đúng thứ tự mảng:\n${JSON.stringify(payloadItems)}`;
  } else {
    const styleHint =
      styleProfile === "vietphrase"
        ? "Tiếng Trung dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn, văn phong truyện tự nhiên); Nhật ưu tiên thứ tự phụ tự nhiên; Anh trong sáng, gọn gàng."
        : "Dịch tự nhiên, trong sáng, sát nghĩa, giữ đúng xưng hô và thuật ngữ kiếm hiệp/tiên hiệp/truyện tranh từ bản Lớp 1.";

    payloadItems =
      Array.isArray(layer1Drafts) && layer1Drafts.length === texts.length
        ? texts.map((src, i) => ({ s: src, l1: layer1Drafts[i] }))
        : texts;

    systemInstruction = [
      "Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh Đọc truyện / VietPhrase) đứng sau LỚP 1 (Engine từ điển offline).",
      styleHint,
      langHint,
      'Đầu vào gồm mảng JSON N đoạn gốc (`s`) và bản dịch thô VietPhrase từ Lớp 1 (`l1`). Hãy biên tập lại thành tiếng Việt mượt mà, giữ đúng xưng hô & thuật ngữ kiếm hiệp/tiên hiệp/truyện của Lớp 1. Trả về JSON {"translations": [...]} có ĐÚNG N phần tử theo đúng thứ tự.',
      glossaryBlock
    ]
      .filter(Boolean)
      .join("\n");

    userPrompt = `Tinh chỉnh đúng ${texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(payloadItems)}`;
  }

  return { systemInstruction, userPrompt, payloadItems };
}

async function translateBatchWithAI(texts, styleProfile, sourceLang, glossary, settings, layer1Drafts, readingMode) {
  const mode = normalizeReadingMode(readingMode, settings);
  const { systemInstruction, userPrompt } = buildTextBatchAIPrompts(
    texts,
    styleProfile,
    sourceLang,
    glossary,
    layer1Drafts,
    mode
  );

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

function buildMangaPrompts(styleProfile, sourceLang, glossary, includeSfx, chapterContext, tileMeta, layer1Hints, readingMode, imageSceneMode, pixelHintBubbles) {
  const mode = normalizeReadingMode(readingMode);
  const isThuanViet = mode === "thuanviet";
  const isComicMode = imageSceneMode === "comic";

  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `Từ điển bắt buộc (Glossary):\n${glossary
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

  const sfxRule = isComicMode
    ? includeSfx
      ? [
          'Phân loại type & boxType CHÍNH XÁC theo từng vùng:',
          '- Thoại thường trong bóng thoại: type="dialogue", boxType="normal".',
          '- Thoại hét to / hoảng loạn / bóng thoại gai góc / chữ viết tay ngoáy nhiều nét / kéo dài có "!!", "!?" hoặc Katakana ngắn nằm TRONG bóng thoại trắng (như とめでぇ!!, おおおおおん!!, ヒュッ): type="dialogue", boxType="scream" (TUYỆT ĐỐI KHÔNG xếp vào sfx).',
          '- Thì thầm / suy nghĩ nhỏ: type="dialogue", boxType="whisper".',
          '- Hộp dẫn chuyện chữ nhật hoặc chữ nhãn cảnh báo/chú thích minh họa có ý nghĩa trên thẻ tối màu / khung tranh (như 素手厳禁, 超強力, 媚薬粘液): type="narration", boxType="narration" hoặc "banner" (BẮT BUỘC DỊCH, không bỏ qua).',
          '- Hiệu ứng âm thanh vẽ nghệ thuật tràn TRÊN NỀN TRANH (ngoài bóng thoại): type="sfx", boxType="sfx".',
          '- Logo, watermark, chữ ký họa sĩ, số trang thuần: BỎ QUA hoặc gắn boxType="skip".'
        ].join("\n")
      : [
          'Phân loại type & boxType CHÍNH XÁC theo từng vùng:',
          '- Thoại thường trong bóng thoại: type="dialogue", boxType="normal".',
          '- Thoại hét to / hoảng loạn / bóng thoại gai góc / chữ viết tay ngoáy nhiều nét / có "!!", "!?" hoặc Katakana ngắn nằm TRONG bóng thoại trắng (như とめでぇ!!, おおおおおん!!, ヒュッ, ぶ厚っっ!! nằm TRONG bóng thoại hay chạm mép khung): type="dialogue", boxType="scream" (BẮT BUỘC DỊCH, KHÔNG được bỏ qua hay xếp vào sfx).',
          '- Chữ viết tay ngắn trong bóng thoại nhỏ (dù chỉ 1–2 chữ như ほ, ま、おぁっ, っつ, ふう, ふー, あっやぁ, はいっ, 言わないっ): BẮT BUỘC trích xuất & dịch với type="dialogue", boxType="normal" hoặc "whisper" (TUYỆT ĐỐI KHÔNG xếp vào sfx hay bỏ sót).',
          '- Hộp dẫn chuyện chữ nhật hoặc chữ nhãn cảnh báo/chú thích minh họa không có khung bóng thoại trên thẻ tối màu / khung tranh (như 素手厳禁, かゆみ、感度上昇, 超強力 媚薬粘液, にゅる〜): type="narration", boxType="narration" hoặc "banner" (BẮT BUỘC DỊCH, không bỏ qua).',
          '- Hiệu ứng âm thanh vẽ nghệ thuật thuần túy tràn TRÊN NỀN TRANH (ngoài bóng thoại), chữ trang trí, logo, watermark, chữ ký họa sĩ: BỎ QUA HOÀN TOÀN.'
        ].join("\n")
    : includeSfx
    ? 'Chế độ Thương mại (Taobao/1688): Phân loại boxType: "normal" (thoại/mô tả), "narration" (hộp chữ nhật), "banner" (tiêu đề/nhãn tự do trên ảnh sản phẩm), "skip" (logo/watermark/mã số thuần).'
    : 'Chế độ Thương mại (Taobao/1688): Phân loại boxType: "normal", "narration", "banner". BỎ QUA HOÀN TOÀN logo thương hiệu, watermark, chữ ký, mã sản phẩm hoặc số thuần không có chữ Hán/Kana.';

  const tileHint =
    tileMeta && tileMeta.totalTiles > 1
      ? `Đây là mảnh cắt thứ ${tileMeta.index + 1}/${tileMeta.totalTiles} của một dải webtoon dài. Tọa độ y1,x1,y2,x2 tính theo tỷ lệ 0..1000 của RIÊNG mảnh ảnh này.`
      : "Tọa độ y1,x1,y2,x2 tính theo tỷ lệ 0..1000 của ảnh.";

  // In ThuanViet mode, NEVER pass Layer 1 Han-Viet draft translations as anchors
  const layer1HintBlock =
    !isThuanViet && Array.isArray(layer1Hints) && layer1Hints.length > 0
      ? `Gợi ý OCR + dịch thô từ Lớp 1 (dùng để tham chiếu tên riêng & vùng bóng thoại, nhưng ưu tiên đọc chính xác trực tiếp trên ảnh):\n${layer1Hints
          .slice(0, 20)
          .map((h) => `- [${h.bbox.join(",")}] ${h.sourceText} => ${h.translatedText}`)
          .join("\n")}`
      : "";

  const styleRules = isThuanViet
    ? [
        "YÊU CẦU VĂN PHONG THUẦN VIỆT 100%:",
        "1) Dịch sang tiếng Việt đời thường, tự nhiên, dễ hiểu như cách viết trên Shopee, Facebook, game hoặc báo mạng Việt Nam.",
        '2) Tuyệt đối hạn chế từ Hán-Việt khó hiểu; chuyển toàn bộ sang từ thuần Việt tự nhiên (ví dụ: "烘被" -> "sấy chăn", "孕婴可用" -> "an toàn cho mẹ & bé", "大号被夹" -> "kẹp chăn cỡ lớn", "声音/thanh âm" -> "giọng nói", "身影/thân ảnh" -> "bóng dáng").',
        "3) Dựa vào toàn bộ văn bản trong cùng bức ảnh để hiểu đúng ngữ cảnh (TMĐT / truyện tranh / game / web), dịch súc tích vừa khung ảnh, không dịch word-by-word.",
        "4) Giữ nguyên thương hiệu tiếng Anh, mã sản phẩm, con số và các tên riêng trong Glossary / Names Override. BỎ QUA HOÀN TOÀN các vùng chỉ chứa số, ký tự Latin, đơn vị tiền tệ hoặc dấu câu không có chữ Hán/Kana (như 1000, 3X3, 24, DOU) nếu ngôn ngữ nguồn không phải tiếng Anh."
      ]
    : [
        "QUY TRÌNH 2 NHỊP TRONG 1 LẦN TRẢ LỜI (CHẾ ĐỘ ĐỌC TRUYỆN / VIETPHRASE):",
        `1) Đọc toàn bộ ảnh, xác định đúng mạch truyện và thứ tự đọc (${readingDir}).`,
        "2) Dịch mượt kiểu VietPhrase/truyện tranh, giữ đúng tên riêng Hán-Việt chuẩn và thống nhất xưng hô (ta/ngươi, sư huynh/sư muội, anh/em...).",
        "3) Giữ nguyên các con số, kích thước, thương hiệu và tên tiếng Anh. BỎ QUA HOÀN TOÀN các vùng chỉ chứa số, ký tự Latin hoặc dấu câu không có chữ Hán/Kana nếu ngôn ngữ nguồn không phải tiếng Anh."
      ];

  const pixelBubbleHintBlock =
    isComicMode && Array.isArray(pixelHintBubbles) && pixelHintBubbles.length > 0
      ? `Gợi ý vùng bóng thoại đã tách sẵn bằng pixel (MỖI mã B là 1 bóng thoại riêng biệt — hãy giữ tách riêng, KHÔNG gộp 2 mã B vào chung 1 block; bỏ qua nếu là nền tranh không có chữ, và bổ sung thêm các chữ viết tay / chữ không khung còn thiếu): ${pixelHintBubbles
          .slice(0, 34)
          .map((pb, idx) => `B${idx + 1}:[${pb.bbox.join(",")}]`)
          .join(", ")}`
      : "";

  const systemInstruction = [
    isThuanViet
      ? "Bạn là LỚP DỊCH THỨ 2 (AI dịch ảnh Thuần Việt 100%) đọc trực tiếp chữ trên ảnh."
      : "Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh văn bản truyện tranh trên ảnh) bổ trợ cho Lớp 1 VietPhrase.",
    `Thứ tự đọc: ${readingDir}`,
    ...styleRules,
    sourceLang === "auto"
      ? "Ưu tiên phát hiện ngôn ngữ theo thứ tự: Tiếng Trung (chính) -> Tiếng Nhật (phụ) -> Tiếng Anh."
      : `Ưu tiên ngôn ngữ gốc: ${sourceLang.toUpperCase()}.`,
    sfxRule,
    "QUAN TRỌNG VỀ TỌA ĐỘ HỘP (BẮT BUỘC TÁCH BÓNG THOẠI ĐÔI / CHỐNG GỘP):",
    "- LUẬT TÁCH BÓNG THOẠI ĐÔI / DÍNH NHAU: Khi thấy 2 hoặc 3 bóng thoại dính liền nhau, chạm viền hoặc nối eo hình số 8 (kể cả cùng kích cỡ hay 1 bóng to kèm 1 bóng nhỏ 1–2 chữ như はいっ, 言わないっ, あっやぁ, ほ, ふう, シナ…え？), BẮT BUỘC tách thành 2–3 block riêng biệt tương ứng từng hình bầu dục/tròn; tọa độ [y1, x1, y2, x2] chỉ bao riêng từng bầu dục đó. TUYỆT ĐỐI KHÔNG gộp 2 bóng thoại dính nhau thành 1 block.",
    "- Chỉ gom các dòng chữ nằm trong CÙNG 1 hình bầu dục bóng thoại đơn lẻ thành 1 block.",
    "- Trả về tọa độ [y1, x1, y2, x2] (0..1000) bao trọn LÒNG BÓNG THOẠI (vùng nền trống bên trong bóng thoại/hộp dẫn chuyện), KHÔNG bó hẹp sát chữ dọc khiến hộp bị gầy và cao lênh khênh.",
    '- Gán boxType chuẩn: ' +
      (isComicMode
        ? '"normal" | "scream" | "whisper" | "narration" | "sfx" | "skip".'
        : '"normal" | "narration" | "banner" | "skip".'),
    "- Gán order là số thứ tự đọc 1, 2, 3...",
    "- Trả thêm sceneSummary (1 câu tiếng Việt ngắn gọn tóm tắt bối cảnh ảnh) và glossaryHints (tối đa 5 ghi chú tên nhân vật/xưng hô hoặc thuật ngữ mới phát hiện).",
    tileHint,
    pixelBubbleHintBlock,
    glossaryBlock,
    contextBlock,
    layer1HintBlock
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt =
    'Trả về JSON theo cấu trúc: {"sceneSummary":"...","glossaryHints":["..."],"blocks":[{"order":1,"type":"dialogue","boxType":"normal","s":"chữ gốc","t":"bản dịch tiếng Việt","l":"ZH","y1":100,"x1":200,"y2":260,"x2":450,"lc":2}]}. Chỉ dịch chữ ngoại ngữ có ý nghĩa trên ảnh.';

  return { systemInstruction, userPrompt };
}

const IMAGE_BOX_REFINE_SCHEMA = {
  type: "OBJECT",
  properties: {
    sceneSummary: { type: "STRING" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          t: { type: "STRING" },
          boxType: { type: "STRING" }
        },
        required: ["id", "t"]
      }
    }
  },
  required: ["items"]
};

const CROP_VISION_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          boxType: { type: "STRING" },
          l: { type: "STRING" },
          s: { type: "STRING" },
          t: { type: "STRING" }
        },
        required: ["id", "boxType", "s", "t"]
      }
    }
  },
  required: ["items"]
};

function buildImageLayer2RefinePrompts(blocks, options) {
  const opts = options || {};
  const sourceLang = opts.sourceLang || "auto";
  const glossary = opts.glossary;
  const chapterContext = opts.chapterContext;
  const readingMode = normalizeReadingMode(opts.readingMode, opts.settings);
  const imageSceneMode = opts.imageSceneMode === "comic" ? "comic" : "ecommerce";
  const isThuanViet = readingMode === "thuanviet";

  const sourceTexts = blocks.map((b) => String((b && b.sourceText) || ""));
  const matchedTerms = isThuanViet
    ? extractMatchedTermsForAI(sourceTexts, glossary)
    : Array.isArray(glossary)
    ? glossary.slice(0, 40).filter((g) => g && g.source && g.target)
    : [];

  const glossaryBlock =
    matchedTerms.length > 0
      ? `Từ điển & Tên riêng bắt buộc (Glossary / Names Override):\n${matchedTerms
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  const contextBlock = MangaUtils.formatChapterContextPrompt(chapterContext);
  const langHint =
    sourceLang === "auto"
      ? "Ưu tiên ngôn ngữ gốc: Tiếng Trung (chính) -> Tiếng Nhật (phụ) -> Tiếng Anh."
      : `Ưu tiên ngôn ngữ gốc: ${String(sourceLang).toUpperCase()}.`;

  let boxesPayload;
  let systemInstruction;
  let userPrompt;

  // Always pass BOTH original text (`s`) from Layer 1 OCR cache AND current engine draft (`l1`)
  // so Layer 2 AI inspects both together and overlays refined text strictly onto Layer 1 boxes.
  boxesPayload = blocks.map((b, idx) => ({
    id: b.id || `box-${idx + 1}`,
    order: Number.isFinite(Number(b.order)) ? Number(b.order) : idx + 1,
    boxType: b.boxType || "normal",
    s: b.sourceText,
    l1: b.translatedText
  }));

  const boxTypeRule =
    imageSceneMode === "comic"
      ? 'Mỗi item trả về `boxType` thuộc: "normal" (thoại thường), "scream" (hét to/hoảng loạn/câu có !!, !?), "whisper" (thì thầm/suy nghĩ nhỏ), "narration" (hộp dẫn chuyện), "sfx" (hiệu ứng âm thanh tràn nền tranh), hoặc "skip" (logo/watermark/chữ ký/số thuần).'
      : 'Mỗi item trả về `boxType` thuộc: "normal", "narration", "banner" (nhãn/tiêu đề trên ảnh sản phẩm), hoặc "skip" (logo/watermark/số thuần).';

  if (isThuanViet) {
    systemInstruction = [
      "Bạn là LỚP DỊCH THỨ 2 (AI biên tập Thuần Việt 100%) đứng sau LỚP 1 (OCR + Engine từ điển offline).",
      "Đầu vào là MẢNG JSON chứa toàn bộ các box chữ trích xuất từ CÙNG MỘT BỨC ẢNH theo đúng thứ tự đọc (mỗi phần tử gồm `id`, `order`, `boxType`, `s`: chữ gốc, `l1`: bản dịch từ engine offline).",
      "YÊU CẦU BẮT BUỘC (CHẾ ĐỘ THUẦN VIỆT):",
      "1. Soi trực tiếp chữ gốc (`s`) kết hợp đối chiếu bản dịch hiện tại (`l1`) để giữ chuẩn ngữ cảnh, tên riêng và thuật ngữ từ điển, rồi viết lại thành bản dịch hoàn chỉnh tự nhiên. Nếu `s` là tiếng Nhật (có Hiragana/Katakana), dịch trực tiếp Nhật->Việt.",
      '2. Loại bỏ hoàn toàn từ Hán-Việt khó hiểu hoặc ghép chữ máy móc còn sót trong `l1`, chuyển sang tiếng Việt đời thường dễ hiểu (ví dụ: "烘被" -> "sấy chăn", "孕婴可用" -> "an toàn cho mẹ & bé", "大号被夹" -> "kẹp chăn cỡ lớn", "声音/thanh âm" -> "giọng nói", "身影/thân ảnh" -> "bóng dáng").',
      "3. Dựa vào toàn bộ các box trong cùng bức ảnh để hiểu đúng mạch ngữ cảnh, dịch súc tích vừa khít đúng khung chữ của Lớp 1. TUYỆT ĐỐI không dùng markdown (**, *, - ) hay ký tự xuống dòng \\n thừa.",
      "4. Giữ nguyên thương hiệu tiếng Anh, mã sản phẩm, con số và các tên riêng trong Glossary / Names Override.",
      `5. ${boxTypeRule}`,
      '6. Trả về đúng cấu trúc mảng JSON theo từng ID box: {"sceneSummary":"...","items":[{"id":"...","t":"...","boxType":"..."}]}. TUYỆT ĐỐI giữ nguyên chính xác mọi `id` và thứ tự ban đầu, không gộp/tách/bỏ sót box.',
      langHint,
      glossaryBlock,
      contextBlock
    ]
      .filter(Boolean)
      .join("\n");

    userPrompt = `Dựa vào toàn bộ ${boxesPayload.length} box chữ gốc (s) và bản dịch thô (l1) trong cùng bức ảnh dưới đây để hiệu đính và gán \`boxType\` theo ĐÚNG từng ID box:\n${JSON.stringify(boxesPayload)}`;
  } else {
    systemInstruction = [
      "Bạn là LỚP DỊCH THỨ 2 (AI biên tập & làm mượt truyện tranh / VietPhrase) đứng sau LỚP 1 (OCR + Engine offline).",
      "Đầu vào là MẢNG JSON chứa toàn bộ các box chữ trích xuất từ CÙNG MỘT BỨC ẢNH theo đúng thứ tự đọc (mỗi phần tử gồm `id`, `order`, `boxType`, `s`: chữ gốc, `l1`: bản dịch hiện tại).",
      "YÊU CẦU BẮT BUỘC (CHẾ ĐỘ ĐỌC TRUYỆN / VIETPHRASE):",
      "1. Soi trực tiếp chữ gốc (`s`) kết hợp đối chiếu bản dịch (`l1`) và ngữ cảnh toàn bộ bức ảnh để biên tập thành lời thoại mượt mà. Nếu `s` là tiếng Nhật (có Hiragana/Katakana), dịch Nhật->Việt tự nhiên.",
      "2. Giữ đúng xưng hô (ta/ngươi, sư huynh/sư muội, tiền bối/vãn bối, anh/em...) và các thuật ngữ VietPhrase/tên riêng chuẩn từ `l1` và Glossary.",
      "3. Giữ nguyên các con số, kích thước, phần trăm, thương hiệu và tên tiếng Anh.",
      "4. Viết thật ngắn gọn, súc tích để hiển thị vừa khít đúng bóng thoại Lớp 1 trên ảnh. TUYỆT ĐỐI không dùng markdown (**, *, - ) hay ký tự xuống dòng \\n thừa.",
      `5. ${boxTypeRule}`,
      '6. Trả về đúng cấu trúc mảng JSON theo từng ID box: {"sceneSummary":"...","items":[{"id":"...","t":"...","boxType":"..."}]}. TUYỆT ĐỐI giữ nguyên chính xác mọi `id` và thứ tự ban đầu, không gộp/tách/bỏ sót box.',
      langHint,
      glossaryBlock,
      contextBlock
    ]
      .filter(Boolean)
      .join("\n");

    userPrompt = `Dựa vào toàn bộ ${boxesPayload.length} box chữ gốc (s) và bản dịch thô (l1) trong cùng bức ảnh dưới đây để hiệu đính và gán \`boxType\` theo ĐÚNG từng ID box:\n${JSON.stringify(boxesPayload)}`;
  }

  return { systemInstruction, userPrompt, boxesPayload };
}

function sanitizeLayer2BoxText(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  s = s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
    .filter(Boolean)
    .join(" ");
  s = s
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?;:])/g, "$1$2")
    .replace(/\s{2,}/g, " ")
    .trim();
  return s;
}

const MANGA_JP_VI_POLISH_SCHEMA = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      id: { type: "INTEGER" },
      polished_vi: { type: "STRING" }
    },
    required: ["id", "polished_vi"]
  }
};

async function refineImageBoxesWithLayer2AI(blocks, options) {
  const opts = options || {};
  const settings = opts.settings || DEFAULT_SETTINGS;
  const imageSceneMode = opts.imageSceneMode === "comic" ? "comic" : "ecommerce";
  const sourceLang = opts.sourceLang || "auto";
  const readingMode = normalizeReadingMode(opts.readingMode, settings);
  const readingDirection = resolveComicReadingDirection(sourceLang, imageSceneMode);
  const isComicScene = imageSceneMode === "comic";

  const hasJapaneseKana =
    sourceLang === "ja" ||
    blocks.some((b) => {
      if (!b) return false;
      const srcTxt = String(b.jp_text || b.sourceText || "");
      const draftTxt = String(b.raw_vi_text || b.translatedText || "");
      if (/[\u3040-\u30FF]/.test(srcTxt) || /[\u3040-\u30FF]/.test(draftTxt)) return true;
      if (typeof TranslationPipeline.detectDirtyOfflineTranslation === "function") {
        return TranslationPipeline.detectDirtyOfflineTranslation(draftTxt, srcTxt);
      }
      return false;
    });
  const useStrictJpViPolish =
    isComicScene &&
    hasJapaneseKana &&
    typeof TranslationPipeline.buildMangaPolishRequest === "function" &&
    typeof TranslationPipeline.parseMangaPolishResponse === "function";

  // Dedicated strict integer-ID JSON array polish mode for Japanese Manga -> Vietnamese
  if (useStrictJpViPolish) {
    const polishReq = TranslationPipeline.buildMangaPolishRequest(blocks);
    if (polishReq.payloadItems.length === 0) {
      return {
        blocks: blocks.slice(),
        model: "",
        sceneSummary: "",
        providerUsed: "",
        fellBack: false,
        polishDebugRaw: null
      };
    }

    const orderedForFallback = polishReq.payloadItems.map((it) => ({
      id: it.id,
      sourceText: it.jp_text,
      layer1Text: it.draft_vi
    }));
    const providers = buildLayer2WaterfallProviders(
      settings,
      polishReq.systemInstruction,
      polishReq.userPrompt,
      orderedForFallback,
      sourceLang,
      { responseSchema: MANGA_JP_VI_POLISH_SCHEMA, expectArray: true }
    ).filter((p) => p.name !== "google-free");

    if (providers.length === 0) {
      return {
        blocks: blocks.map((b) => Object.assign({}, b, { polished_from_api: false })),
        model: "",
        sceneSummary: "",
        providerUsed: "",
        fellBack: true,
        polishDebugRaw: {
          systemInstruction: polishReq.systemInstruction,
          sentPayload: polishReq.userPrompt,
          rawResponse: "",
          providerUsed: "none",
          errors: ["NO_POLISH_PROVIDER_CONFIGURED"]
        }
      };
    }

    let rawResponseStr = "";
    let waterfall;
    try {
      waterfall = await TranslationPipeline.runTranslationWaterfall(
        providers,
        { expectedIds: polishReq.expectedIds },
        { timeoutMs: 22000 }
      );
    } catch (wfErr) {
      waterfall = {
        ok: false,
        result: null,
        providerUsed: "",
        fellBack: true,
        attempts: [{ provider: "waterfall", error: wfErr instanceof Error ? wfErr.message : String(wfErr) }]
      };
    }

    if (!waterfall.ok || !waterfall.result) {
      const errSummary = (waterfall.attempts || []).map((a) => `${a.provider}:${a.error}`).join(" | ");
      return {
        blocks: blocks.map((b) => Object.assign({}, b, { polished_from_api: false })),
        model: "",
        sceneSummary: "",
        providerUsed: "",
        fellBack: true,
        polishDebugRaw: {
          systemInstruction: polishReq.systemInstruction,
          sentPayload: polishReq.userPrompt,
          rawResponse: errSummary,
          providerUsed: waterfall.providerUsed || "failed",
          errors: [errSummary || "POLISH_API_FAILED"]
        }
      };
    }

    rawResponseStr =
      typeof waterfall.result.raw === "string"
        ? waterfall.result.raw
        : (() => {
            try {
              return JSON.stringify(waterfall.result.raw);
            } catch {
              return String(waterfall.result.raw || "");
            }
          })();

    const parsedPolish = TranslationPipeline.parseMangaPolishResponse(
      waterfall.result.raw,
      polishReq.payloadItems,
      polishReq.fallbackById
    );
    const validSet = new Set(parsedPolish.validIds);
    const refinedBlocks = blocks.map((b) => Object.assign({}, b));

    for (const [intId, origIdx] of polishReq.idToBlockIndex.entries()) {
      const orig = blocks[origIdx];
      if (!orig) continue;
      const rawVi = String(orig.raw_vi_text != null ? orig.raw_vi_text : orig.translatedText || "").trim();
      const gotPolished = validSet.has(intId);
      const nextText = gotPolished
        ? sanitizeLayer2BoxText(parsedPolish.byId.get(intId))
        : rawVi;
      const finalVi = gotPolished ? nextText : rawVi;
      refinedBlocks[origIdx] = Object.assign({}, orig, {
        jp_text: orig.jp_text != null ? orig.jp_text : orig.sourceText || "",
        raw_vi_text: rawVi,
        final_vi_text: finalVi,
        translatedText: finalVi,
        polished_from_api: gotPolished,
        layer: gotPolished ? 2 : orig.layer || 1
      });
    }

    return {
      blocks: refinedBlocks,
      model: waterfall.result.model || waterfall.providerUsed,
      sceneSummary: "",
      providerUsed: waterfall.providerUsed,
      fellBack: !parsedPolish.exactMatch && parsedPolish.validIds.length === 0,
      fallbackIds: parsedPolish.missingIds,
      polishDebugRaw: {
        systemInstruction: polishReq.systemInstruction,
        sentPayload: polishReq.userPrompt,
        rawResponse: rawResponseStr,
        providerUsed: waterfall.providerUsed,
        errors: parsedPolish.errors,
        duplicateIds: parsedPolish.duplicateIds,
        extraIds: parsedPolish.extraIds,
        missingIds: parsedPolish.missingIds,
        validCount: parsedPolish.validIds.length,
        expectedCount: polishReq.expectedIds.length
      }
    };
  }

  // Pull rolling context window (8–12 recent pairs) ONLY for comic/manga/webtoon scenes.
  // E-commerce product images must never inherit character dialogue context or pronouns.
  const { scopeKey, storyKey } = TranslationPipeline.deriveStoryScopeKey(
    opts.tabId || 0,
    opts.pageUrl || ""
  );
  const rollingContextPairs =
    isComicScene && settings.chapterContextEnabled !== false
      ? ROLLING_CONTEXT.getPairs(scopeKey, storyKey)
      : [];

  const chapterContextPrompt =
    isComicScene && typeof MangaUtils.formatChapterContextPrompt === "function"
      ? MangaUtils.formatChapterContextPrompt(opts.chapterContext)
      : "";

  const twoTier = TranslationPipeline.buildTwoTierPrompt({
    bubbles: blocks,
    readingDirection,
    readingMode,
    sourceLang,
    imageSceneMode,
    customStylePrompt: isComicScene ? settings.customStylePrompt || "" : "",
    storyGenre: isComicScene ? settings.storyGenre || "" : "",
    glossary: opts.glossary,
    rollingContextPairs,
    chapterContextPrompt
  });

  const { systemInstruction, userPrompt, orderedBubbles, expectedIds } = twoTier;
  if (orderedBubbles.length === 0) {
    return { blocks: blocks.slice(), model: "", sceneSummary: "", providerUsed: "", fellBack: false, polishDebugRaw: null };
  }

  const providers = buildLayer2WaterfallProviders(
    settings,
    systemInstruction,
    userPrompt,
    orderedBubbles,
    sourceLang
  );

  // Fallback map keyed by strict 1-based numeric ID -> Layer 1 offline draft
  const layer1FallbackById = new Map();
  const origIdToNumericId = new Map();
  for (const item of orderedBubbles) {
    layer1FallbackById.set(item.id, item.layer1Text || item.sourceText || "");
    if (item.origId) {
      origIdToNumericId.set(String(item.origId).trim(), item.id);
    }
  }

  const waterfall = await TranslationPipeline.runTranslationWaterfall(
    providers,
    { expectedIds },
    { timeoutMs: 22000 }
  );

  if (!waterfall.ok || !waterfall.result) {
    const errSummary = waterfall.attempts.map((a) => `${a.provider}:${a.error}`).join(" | ");
    throw new Error(errSummary || "Tất cả provider dịch AI đều thất bại.");
  }

  const wfRes = waterfall.result;
  const rawPayload =
    wfRes.kind === "translations-array"
      ? { translations: wfRes.translations }
      : wfRes.raw;

  const parsed = TranslationPipeline.parseAndValidateTranslations(
    rawPayload,
    expectedIds,
    layer1FallbackById,
    origIdToNumericId
  );

  // If LLM returned JSON missing a few specific IDs, ONLY fallback those missing IDs
  // to Google Free (if not already using Google Free) without discarding valid AI translations.
  const finalTextByNumericId = new Map(parsed.translationsById);
  const perIdFallbackUsed = parsed.missingIds.slice();
  if (
    parsed.missingIds.length > 0 &&
    waterfall.providerUsed !== "google-free" &&
    settings.enableGoogleFreeFallback !== false
  ) {
    const missingBubbles = orderedBubbles.filter((b) => parsed.missingIds.includes(b.id));
    try {
      const recovered = await callGoogleFreeTranslateBatch(
        missingBubbles.map((b) => b.sourceText),
        sourceLang
      );
      missingBubbles.forEach((b, idx) => {
        const recText = String(recovered[idx] || "").trim();
        if (recText) {
          finalTextByNumericId.set(b.id, recText);
        }
      });
    } catch {
      // Keep Layer 1 fallback already stored in finalTextByNumericId
    }
  }

  if (parsed.validIds.length === 0 && waterfall.providerUsed !== "google-free") {
    throw new Error("AI Lớp 2 không trả về bản dịch hợp lệ nào.");
  }

  // Strictly lock Layer 1 layout/order: ONLY update text and boxType matching 1-1 via numeric ID -> origIndex.
  const refinedBlocks = blocks.map((b) => Object.assign({}, b));
  for (const item of orderedBubbles) {
    const origIdx = item.origIndex;
    const orig = blocks[origIdx];
    if (!orig) continue;
    const nextText = sanitizeLayer2BoxText(
      finalTextByNumericId.get(item.id) || orig.translatedText || orig.sourceText
    );
    const rawBoxType = parsed.boxTypesById.get(item.id) || "";
    const nextBoxType = rawBoxType
      ? MangaUtils.normalizeComicBoxType(rawBoxType, orig.blockType, imageSceneMode, {
          sourceText: orig.sourceText,
          translatedText: nextText || orig.translatedText,
          inBubble: Boolean(orig.inBubble)
        })
      : orig.boxType || "normal";
    const nextBlockType =
      nextBoxType === "sfx"
        ? "sfx"
        : nextBoxType === "narration"
        ? "narration"
        : nextBoxType === "skip"
        ? "skip"
        : "dialogue";

    const idSucceededOnPrimary = parsed.validIds.includes(item.id);
    const rawVi = orig.raw_vi_text != null ? orig.raw_vi_text : orig.translatedText || "";
    refinedBlocks[origIdx] = Object.assign({}, orig, {
      jp_text: orig.jp_text != null ? orig.jp_text : orig.sourceText || "",
      raw_vi_text: rawVi,
      final_vi_text: nextText || orig.translatedText,
      translatedText: nextText || orig.translatedText,
      polished_from_api: idSucceededOnPrimary,
      boxType: nextBoxType,
      blockType: nextBlockType,
      layer: idSucceededOnPrimary ? 2 : orig.layer || 1
    });
  }

  return {
    blocks: refinedBlocks,
    model: wfRes.model || waterfall.providerUsed,
    sceneSummary: parsed.sceneSummary || "",
    providerUsed: waterfall.providerUsed,
    fellBack: Boolean(waterfall.fellBack),
    fallbackIds: perIdFallbackUsed,
    polishDebugRaw: {
      systemInstruction,
      sentPayload: userPrompt,
      rawResponse: typeof rawPayload === "string" ? rawPayload : JSON.stringify(rawPayload),
      providerUsed: waterfall.providerUsed,
      errors: []
    }
  };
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

async function callVisionProviderForTile(cleanedBase64, mimeType, prompts, settings, schemaOverride) {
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
      safetySettings: GEMINI_SAFETY_NONE,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schemaOverride || MANGA_RESPONSE_SCHEMA
      }
    },
    settings.aiQuality
  );
}

function buildCropCollagePrompts(regionsMeta, styleProfile, sourceLang, glossary, chapterContext, readingMode) {
  const mode = normalizeReadingMode(readingMode);
  const isThuanViet = mode === "thuanviet";
  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `Từ điển (Glossary):\n${glossary
          .slice(0, 25)
          .filter((g) => g && g.source && g.target)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";
  const contextBlock = MangaUtils.formatChapterContextPrompt(chapterContext);

  const systemInstruction = [
    "Bạn là AI đọc & dịch chữ viết tay nguệch ngoạc / chữ dọc trong các ô bóng thoại truyện tranh được đánh số ID rõ ràng trên ảnh ghép (collage).",
    "Mỗi ô trên ảnh có nhãn tiêu đề `[ID: 1]`, `[ID: 2]`, ... ở phía trên. Hãy đọc CHÍNH XÁC chữ gốc (Hiragana, Katakana, Kanji, Hanzi) bên trong từng ô, kể cả chữ viết tay ngoáy nhiều nét chồng lên nhau (như とめでぇ!!).",
    isThuanViet
      ? "Dịch sang tiếng Việt thuần tự nhiên, súc tích đúng sắc thái truyện tranh (bỏ hoàn toàn từ Hán-Việt sượng)."
      : "Dịch mượt kiểu truyện tranh/VietPhrase tự nhiên theo ngữ cảnh.",
    sourceLang === "auto"
      ? "Tự nhận diện Nhật (Kana/Kanji) hoặc Trung (Hanzi). Nếu có Kana (Hiragana/Katakana) thì dịch Nhật->Việt, tuyệt đối không ghép âm Hán-Việt kiểu tiếng Trung."
      : `Ngôn ngữ ưu tiên: ${String(sourceLang).toUpperCase()}.`,
    'Phân loại `boxType` cho từng ô: "normal" (thoại thường), "scream" (hét to/hoảng loạn/ngoáy tay/có !!, !? như とめでぇ!!), "whisper" (thì thầm/nhỏ), "narration" (dẫn chuyện), "sfx" (tiếng động vẽ tay), "skip" (ô không có chữ/logo).',
    'Trả về JSON: {"items":[{"id":"1","boxType":"scream","l":"JA","s":"とめでぇ!!","t":"Dừng lại điii!!"}]}. Mỗi id khớp đúng số ID của ô.',
    glossaryBlock,
    contextBlock
  ]
    .filter(Boolean)
    .join("\n");

  const idsList = regionsMeta.map((r) => `ID=${r.cid}${r.ocrText ? ` (OCR mờ: "${r.ocrText}")` : ""}`).join(", ");
  const userPrompt = `Đọc và dịch ${regionsMeta.length} ô đã đánh số (${idsList}). Trả về JSON đúng từng id.`;
  return { systemInstruction, userPrompt };
}

async function cropRegionsAndRecognizeWithVision(bitmap, tile, regions, options) {
  if (!bitmap || !Array.isArray(regions) || regions.length === 0 || typeof OffscreenCanvas === "undefined") {
    return [];
  }
  const {
    styleProfile,
    sourceLang,
    glossary,
    chapterContext,
    readingMode,
    settings,
    fullHeight
  } = options || {};

  const sorted = regions
    .filter((r) => r && Array.isArray(r.bbox) && r.bbox.length >= 4)
    .slice()
    .sort((a, b) => {
      const areaA = Math.max(0, a.bbox[2] - a.bbox[0]) * Math.max(0, a.bbox[3] - a.bbox[1]);
      const areaB = Math.max(0, b.bbox[2] - b.bbox[0]) * Math.max(0, b.bbox[3] - b.bbox[1]);
      return areaB - areaA;
    });
  const capped = sorted.slice(0, 10);
  const preparedCrops = [];

  for (let i = 0; i < capped.length; i++) {
    const reg = capped[i];
    if (!reg || !Array.isArray(reg.bbox) || reg.bbox.length < 4) continue;
    const [ty1, tx1, ty2, tx2] = reg.bbox;
    const padY = (ty2 - ty1) * 0.06;
    const padX = (tx2 - tx1) * 0.06;
    const ny1 = Math.max(0, ty1 - padY);
    const nx1 = Math.max(0, tx1 - padX);
    const ny2 = Math.min(1000, ty2 + padY);
    const nx2 = Math.min(1000, tx2 + padX);

    const sx = Math.max(0, Math.floor(tile.x + (nx1 / 1000) * tile.width));
    const sy = Math.max(0, Math.floor(tile.y + (ny1 / 1000) * tile.height));
    const ex = Math.min(bitmap.width, Math.ceil(tile.x + (nx2 / 1000) * tile.width));
    const ey = Math.min(bitmap.height, Math.ceil(tile.y + (ny2 / 1000) * tile.height));
    const sw = Math.max(8, ex - sx);
    const sh = Math.max(8, ey - sy);

    const targetScale = sw < 220 ? Math.min(2.5, 220 / sw) : sw > 460 ? 460 / sw : 1;
    const dw = Math.max(48, Math.round(sw * targetScale));
    const dh = Math.max(48, Math.round(sh * targetScale));

    preparedCrops.push({
      cid: String(i + 1),
      region: reg,
      sx,
      sy,
      sw,
      sh,
      dw,
      dh
    });
  }

  if (preparedCrops.length === 0) return [];

  const headerH = 24;
  const cellPad = 10;
  const cols = preparedCrops.length === 1 ? 1 : 2;
  const colW = Math.max(240, Math.min(520, Math.max(...preparedCrops.map((c) => c.dw)) + cellPad * 2));
  const rowHeights = [];
  for (let r = 0; r < preparedCrops.length; r += cols) {
    const slice = preparedCrops.slice(r, r + cols);
    rowHeights.push(Math.max(...slice.map((c) => c.dh)) + headerH + cellPad * 2);
  }
  const canvasW = cols * colW + cellPad * (cols + 1);
  const canvasH = rowHeights.reduce((a, b) => a + b, 0) + cellPad * (rowHeights.length + 1);

  const collage = new OffscreenCanvas(canvasW, canvasH);
  const ctx = collage.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasW, canvasH);

  let curY = cellPad;
  for (let r = 0; r < preparedCrops.length; r += cols) {
    const rowIdx = Math.floor(r / cols);
    const rowH = rowHeights[rowIdx];
    for (let c = 0; c < cols && r + c < preparedCrops.length; c++) {
      const item = preparedCrops[r + c];
      const cellX = cellPad + c * (colW + cellPad);
      const cellY = curY;

      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 2;
      ctx.strokeRect(cellX, cellY, colW, rowH);

      ctx.fillStyle = "#0f172a";
      ctx.fillRect(cellX, cellY, colW, headerH);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 14px sans-serif";
      ctx.fillText(`[ID: ${item.cid}]`, cellX + 8, cellY + 17);

      const drawX = cellX + Math.round((colW - item.dw) / 2);
      const drawY = cellY + headerH + Math.round((rowH - headerH - item.dh) / 2);
      ctx.drawImage(bitmap, item.sx, item.sy, item.sw, item.sh, drawX, drawY, item.dw, item.dh);
    }
    curY += rowH + cellPad;
  }

  const blob = await collage.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  const collageBase64 = await blobToBase64(blob);
  const prompts = buildCropCollagePrompts(
    preparedCrops.map((c) => ({ cid: c.cid, ocrText: c.region.ocrText || "" })),
    styleProfile,
    sourceLang,
    glossary,
    chapterContext,
    readingMode
  );

  vlTrace("IMG:5-LAYER2-CROP-COLLAGE:START", {
    tile: tile.index + 1,
    regions: preparedCrops.length,
    collageSize: `${canvasW}x${canvasH}`
  });

  const { data: parsed, model } = await callVisionProviderForTile(
    collageBase64,
    "image/jpeg",
    prompts,
    settings,
    CROP_VISION_SCHEMA
  );

  const items = Array.isArray(parsed && parsed.items) ? parsed.items : [];
  const cropByCid = new Map(preparedCrops.map((c) => [c.cid, c]));
  const outBlocks = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it !== "object") continue;
    const rawId = String(it.id != null ? it.id : "").replace(/[^0-9]/g, "");
    const match = cropByCid.get(rawId) || cropByCid.get(String(it.id || "").trim());
    if (!match) continue;

    const sourceText = String(it.s || "").trim();
    const translatedText = sanitizeLayer2BoxText(it.t || "");
    if (!sourceText || !translatedText) continue;
    if (!MangaUtils.shouldTranslateOcrText(sourceText, sourceLang)) continue;

    const normBoxType = MangaUtils.normalizeComicBoxType(it.boxType, "dialogue", "comic", {
      sourceText,
      translatedText,
      inBubble: !match.region.isDark && Boolean(match.region.ocrText === "")
    });
    if (normBoxType === "skip") continue;

    const remapped = MangaUtils.remapTileBboxToFull(match.region.bbox, tile, fullHeight);
    outBlocks.push({
      id: `l2c-${Date.now()}-${tile.index}-${match.cid}`,
      order: tile.index * 100 + Number(match.cid),
      blockType: normBoxType === "sfx" ? "sfx" : normBoxType === "narration" ? "narration" : "dialogue",
      boxType: normBoxType,
      sourceText,
      translatedText,
      detectedLang: String(it.l || (/[\u3040-\u30FF]/.test(sourceText) ? "JA" : "AUTO")).toUpperCase().slice(0, 6),
      bbox: remapped.bbox,
      edgeMarginScore: remapped.edgeMarginScore,
      lineCount: Math.max(1, Math.round(sourceText.length / 6)),
      lockedRegion: true,
      imageSceneMode: "comic",
      layer: 2,
      fromCache: false,
      _model: model
    });
  }

  vlTrace("IMG:5-LAYER2-CROP-COLLAGE:OK", {
    tile: tile.index + 1,
    requested: preparedCrops.length,
    rescued: outBlocks.length,
    model
  });

  return outBlocks;
}

async function runGoogleCloudVisionOcrOnTile(tileBase64, apiKey, sourceLang) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey || !tileBase64) return null;
  const languageHints =
    sourceLang === "ja" ? ["ja"] : sourceLang === "zh" ? ["zh"] : sourceLang === "en" ? ["en"] : ["ja", "zh", "en"];

  const endpoint = `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(cleanKey)}`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [
        {
          image: { content: tileBase64 },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          imageContext: { languageHints }
        }
      ]
    })
  });
  if (!resp.ok) {
    const errTxt = await resp.text().catch(() => "");
    throw new Error(`Cloud Vision HTTP ${resp.status}: ${errTxt.slice(0, 140)}`);
  }
  const data = await resp.json();
  const r0 = data && Array.isArray(data.responses) ? data.responses[0] : null;
  if (r0 && r0.error && r0.error.message) {
    throw new Error(`Cloud Vision: ${r0.error.message}`);
  }
  const full = r0 && r0.fullTextAnnotation;
  const page = full && Array.isArray(full.pages) ? full.pages[0] : null;
  if (!page || !Array.isArray(page.blocks)) return { lines: [] };

  const pw = Math.max(1, Number(page.width) || 1000);
  const ph = Math.max(1, Number(page.height) || 1000);
  const lines = [];

  for (let b = 0; b < page.blocks.length; b++) {
    const blk = page.blocks[b];
    if (!blk || !Array.isArray(blk.paragraphs)) continue;
    for (let p = 0; p < blk.paragraphs.length; p++) {
      const para = blk.paragraphs[p];
      if (!para || !Array.isArray(para.words)) continue;
      let text = "";
      for (let w = 0; w < para.words.length; w++) {
        const word = para.words[w];
        if (!word || !Array.isArray(word.symbols)) continue;
        let wTxt = "";
        for (let s = 0; s < word.symbols.length; s++) {
          const sym = word.symbols[s];
          wTxt += sym.text || "";
          const br = sym.property && sym.property.detectedBreak && sym.property.detectedBreak.type;
          if (br === "SPACE" || br === "SURE_SPACE") wTxt += " ";
        }
        text += wTxt;
      }
      text = text.replace(/\s+/g, " ").trim();
      if (!text) continue;

      const boxVerts =
        (para.boundingBox && para.boundingBox.vertices) ||
        (blk.boundingBox && blk.boundingBox.vertices) ||
        [];
      if (boxVerts.length < 2) continue;
      let minX = pw, minY = ph, maxX = 0, maxY = 0;
      for (let v = 0; v < boxVerts.length; v++) {
        const vx = Number(boxVerts[v].x || 0);
        const vy = Number(boxVerts[v].y || 0);
        if (vx < minX) minX = vx;
        if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy;
        if (vy > maxY) maxY = vy;
      }
      const ny1 = Math.max(0, Math.min(1000, Math.round((minY / ph) * 10000) / 10));
      const nx1 = Math.max(0, Math.min(1000, Math.round((minX / pw) * 10000) / 10));
      const ny2 = Math.max(ny1 + 2, Math.min(1000, Math.round((maxY / ph) * 10000) / 10));
      const nx2 = Math.max(nx1 + 2, Math.min(1000, Math.round((maxX / pw) * 10000) / 10));
      const conf = Number.isFinite(para.confidence) ? Math.round(para.confidence * 100) : 95;
      lines.push({
        text,
        conf,
        score: Math.round((conf / 100) * 1000) / 1000,
        bbox: [ny1, nx1, ny2, nx2]
      });
    }
  }
  return { lines };
}

async function runOfflineOcrOnTile(
  tileBase64,
  tileMime,
  tileRgba,
  tileW,
  tileH,
  sourceLang,
  glossary,
  readingMode,
  imageSceneMode,
  useLayer2AI,
  cloudVisionApiKey,
  offlineMtEngine
) {
  let ocrLines = [];
  let lowConfRegionsFromWasm = [];
  let ocrEngine = "none";
  const ocrErrors = [];
  let missingZhPack = false;
  const isComicWithVision = imageSceneMode === "comic" && Boolean(useLayer2AI);

  vlTrace("IMG:2-OCR:START", { tileW, tileH, mime: tileMime, sourceLang, base64Len: tileBase64 ? tileBase64.length : 0 });

  // Detect speech bubble contours only for comic/manga scenes (in e-commerce images, partial pill shapes
  // clip/shrink wide headlines like 抗菌防霉 and trigger slow empty-patch Tesseract crops).
  let detectedBubbles =
    imageSceneMode === "comic" && tileRgba && tileW > 40 && tileH > 40
      ? MangaUtils.detectSpeechBubblesFromRgba(tileRgba, tileW, tileH)
      : [];

  // 0) Optional BYOK Google Cloud Vision API (Google Lens-grade paragraph segmentation & OCR)
  if (cloudVisionApiKey) {
    try {
      const cvRes = await runGoogleCloudVisionOcrOnTile(tileBase64, cloudVisionApiKey, sourceLang);
      if (cvRes && Array.isArray(cvRes.lines) && cvRes.lines.length > 0) {
        ocrLines = cvRes.lines;
        ocrEngine = "google-cloud-vision";
      }
    } catch (cvErr) {
      const cvMsg = cvErr instanceof Error ? cvErr.message : String(cvErr);
      ocrErrors.push(cvMsg);
      vlTraceError("IMG:2-OCR:CLOUD-VISION", { error: cvMsg });
    }
  }

  // 1) Browser built-in Shape Detection API (TextDetector via offscreen)
  // Note: Skip TextDetector on comic/manga pages unless explicit English, because on Windows
  // without vertical CJK support it hallucinates short Latin tokens like "YeS." on vertical Japanese bubbles.
  const allowBrowserTextDetector = ocrLines.length === 0 && (imageSceneMode !== "comic" || sourceLang === "en");
  const brOcr = allowBrowserTextDetector
    ? await sendToOffscreen({
        type: "vl:offscreen-ocr",
        imageBase64: tileBase64,
        mimeType: tileMime
      })
    : { ok: false, skipped: true };
  if (brOcr && brOcr.ok && Array.isArray(brOcr.lines) && brOcr.lines.length > 0) {
    const cleanTdLines = [];
    for (let i = 0; i < brOcr.lines.length; i++) {
      const ln = brOcr.lines[i];
      if (!ln || !ln.text) continue;
      if (MangaUtils.isRepetitiveOcrGarbage(ln.text, "")) {
        if (Array.isArray(ln.bbox)) {
          lowConfRegionsFromWasm.push({
            bbox: ln.bbox.slice(),
            isDark: false,
            confidence: 0,
            ocrText: String(ln.text || "").trim()
          });
        }
        continue;
      }
      cleanTdLines.push(ln);
    }
    if (cleanTdLines.length > 0) {
      ocrLines = cleanTdLines;
      ocrEngine = "browser-text-detector";
      vlTrace("IMG:2-OCR:TEXTDETECTOR", { lines: ocrLines.length, sample: ocrLines.slice(0, 3).map((l) => l.text) });
    } else {
      ocrErrors.push("TextDetector: chỉ trả về chuỗi lặp nhiễu");
    }
  } else {
    ocrErrors.push(`TextDetector: ${(brOcr && brOcr.error) || "không trả về dòng chữ"}`);
  }

  // 2) Windows Native OCR (if installed; skip immediately if host not registered)
  if (ocrLines.length === 0 && !winOcrHostMissing) {
    const winRes = await runWinOcrOnBase64(tileBase64, sourceLang);
    if (winRes && winRes.ok) {
      ocrEngine = winRes.language ? `win-ocr:${winRes.language}` : "win-ocr";
      if (winRes.hasChinesePack === false && (sourceLang === "zh" || sourceLang === "auto")) {
        missingZhPack = true;
        vlTraceError("IMG:2-OCR:WINOCR", {
          warning: "Windows chưa cài gói OCR tiếng Trung (zh-Hans/zh-Hant)",
          availableLanguages: winRes.availableLanguages
        });
      }
      if (Array.isArray(winRes.lines)) {
        ocrLines = winRes.lines;
      }
      vlTrace("IMG:2-OCR:WINOCR", {
        engine: ocrEngine,
        lines: ocrLines.length,
        availableLanguages: winRes.availableLanguages,
        sample: ocrLines.slice(0, 3).map((l) => l.text)
      });
    } else {
      const winErr = (winRes && winRes.error) || "không kết nối được host com.vietlens.ocr";
      if (/native messaging host not found/i.test(winErr)) {
        winOcrHostMissing = true;
      }
      ocrErrors.push(`WinOCR: ${winErr}`);
      vlTraceError("IMG:2-OCR:WINOCR-FAIL", { error: winErr });
    }
  }

  // If WinOCR / TextDetector returned horizontal cross-column slices inside vertical manga speech bubbles,
  // re-run via WASM vertical OCR (jpn_vert / chi_sim_vert) so columns read cleanly right-to-left.
  let forceWasmVerticalRetry = false;
  if (ocrLines.length > 0 && sourceLang !== "en") {
    const vertBubbles = detectedBubbles.filter((b) => {
      if (!b || !Array.isArray(b.bbox) || b.isDark) return false;
      const bwPx = ((b.bbox[3] - b.bbox[1]) / 1000) * tileW;
      const bhPx = ((b.bbox[2] - b.bbox[0]) / 1000) * tileH;
      return bhPx >= bwPx * 1.05;
    });
    const kanaLines = ocrLines.filter((l) => /[\u3040-\u30FF]/.test(String(l.text || ""))).length;
    let horizInVert = 0;
    let totalHorizLines = 0;
    for (let i = 0; i < ocrLines.length; i++) {
      const lb = ocrLines[i] && ocrLines[i].bbox;
      if (!Array.isArray(lb) || lb.length < 4) continue;
      const lwPx = ((lb[3] - lb[1]) / 1000) * tileW;
      const lhPx = ((lb[2] - lb[0]) / 1000) * tileH;
      if (lwPx <= lhPx * 1.15) continue;
      totalHorizLines++;
      const lcy = (lb[0] + lb[2]) / 2;
      const lcx = (lb[1] + lb[3]) / 2;
      const inVert = vertBubbles.some(
        (vb) => lcy >= vb.bbox[0] && lcy <= vb.bbox[2] && lcx >= vb.bbox[1] && lcx <= vb.bbox[3]
      );
      if (inVert) horizInVert++;
    }
    if (
      (vertBubbles.length >= 1 &&
        (ocrEngine.startsWith("win-ocr:ja") ||
          horizInVert >= 1 ||
          (kanaLines >= 1 && totalHorizLines >= 1))) ||
      (kanaLines >= 2 && totalHorizLines >= 2 && totalHorizLines >= ocrLines.length * 0.5) ||
      (ocrEngine === "browser-text-detector" &&
        imageSceneMode === "comic" &&
        (horizInVert >= 1 || lowConfRegionsFromWasm.length > 0 || (vertBubbles.length >= 1 && kanaLines === 0)))
    ) {
      forceWasmVerticalRetry = true;
    }
  }

  // 3) Zero-setup built-in Browser WASM OCR (PP-OCRv4 / Tesseract SIMD-LSTM, works offline on all OS without .bat)
  if (ocrLines.length === 0 || forceWasmVerticalRetry) {
    const wasmLang =
      forceWasmVerticalRetry &&
      (ocrEngine.startsWith("win-ocr:ja") ||
        ocrLines.some((l) => /[\u3040-\u30FF]/.test(String(l.text || ""))))
        ? "ja"
        : sourceLang || "auto";
    const wasmRes = await sendToOffscreen(
      {
        type: "vl:offscreen-ocr",
        mode: "wasm",
        imageBase64: tileBase64,
        mimeType: tileMime,
        sourceLang: wasmLang,
        bubbles: detectedBubbles,
        imageSceneMode
      },
      60000
    );
    if (wasmRes && wasmRes.ok) {
      if (!forceWasmVerticalRetry || (Array.isArray(wasmRes.lines) && wasmRes.lines.length > 0)) {
        ocrEngine = wasmRes.engine || "browser-wasm-ocr";
        if (Array.isArray(wasmRes.lines)) {
          ocrLines = wasmRes.lines;
        }
        if (Array.isArray(wasmRes.lowConfRegions)) {
          lowConfRegionsFromWasm = wasmRes.lowConfRegions;
        }
        if (Array.isArray(wasmRes.bubbles) && wasmRes.bubbles.length > 0) {
          detectedBubbles = wasmRes.bubbles;
        }
      }
      if (wasmRes.ppocrError) {
        const ppMsg = `PP-OCRv5: ${wasmRes.ppocrError}`;
        ocrErrors.push(ppMsg);
        console.error("[VietLens][OCR]", ppMsg);
      }
      vlTrace("IMG:2-OCR:WASM", {
        lines: ocrLines.length,
        bubbles: detectedBubbles.length,
        forcedVertical: forceWasmVerticalRetry,
        ppocrError: wasmRes.ppocrError || undefined,
        sample: ocrLines.slice(0, 3).map((l) => l.text)
      });
    } else if (!forceWasmVerticalRetry) {
      const wasmErr = (wasmRes && wasmRes.error) || "không khởi tạo được WASM OCR";
      ocrErrors.push(`WasmOCR: ${wasmErr}`);
      console.error("[VietLens][OCR] WasmOCR failed:", wasmErr);
      vlTraceError("IMG:2-OCR:WASM-FAIL", { error: wasmErr });
    }
  }

  const rawOcrLines = ocrLines.slice();
  ocrLines = MangaUtils.filterOcrLines(ocrLines, {
    minConfidence: MangaUtils.MIN_OCR_CONFIDENCE,
    sourceLang: sourceLang || "auto"
  });

  const clustered =
    ocrLines.length > 0
      ? MangaUtils.clusterOcrLinesToBubbles(ocrLines, detectedBubbles, sourceLang, {
          imageRgba: tileRgba,
          imgW: tileW,
          imgH: tileH,
          hasDarkDividerWallFn:
            BubbleMergerMod && typeof BubbleMergerMod.hasDarkDividerWall === "function"
              ? BubbleMergerMod.hasDarkDividerWall
              : null
        })
      : [];

  console.info("[VietLens][OCR] tile counts:", {
    engine: ocrEngine,
    rawLines: rawOcrLines.length,
    filteredLines: ocrLines.length,
    bubbles: detectedBubbles.length,
    clustered: clustered.length,
    ocrErrors: ocrErrors.length > 0 ? ocrErrors : undefined
  });

  // Constraint #1: Only in `comic` mode with Layer 2 AI, collect missed/low-conf bubbles
  // AND verify interior ink/edge density so blank white areas NEVER trigger Vision API.
  const collectVisionFallbackRegions = (acceptedBlocks) => {
    if (!isComicWithVision || !tileRgba || !tileW || !tileH) return [];
    const candidates = [];

    // 1) Low-confidence regions surfaced by WASM OCR or raw OCR (< 0.6)
    for (let i = 0; i < lowConfRegionsFromWasm.length; i++) {
      const lr = lowConfRegionsFromWasm[i];
      if (lr && Array.isArray(lr.bbox)) {
        candidates.push({
          bbox: lr.bbox,
          isDark: Boolean(lr.isDark),
          ocrText: lr.ocrText || "",
          confidence: Number(lr.confidence) || 0
        });
      }
    }
    for (let i = 0; i < rawOcrLines.length; i++) {
      const rl = rawOcrLines[i];
      const conf = Number.isFinite(rl.rawConf)
        ? rl.rawConf / 100
        : MangaUtils.normalizeOcrConfidence(rl);
      if (conf !== null && conf < 0.6 && Array.isArray(rl.bbox)) {
        candidates.push({
          bbox: rl.bbox,
          isDark: false,
          ocrText: String(rl.text || "").trim(),
          confidence: conf
        });
      }
    }

    // 2) Detected speech bubbles that produced ZERO accepted blocks
    for (let i = 0; i < detectedBubbles.length; i++) {
      const db = detectedBubbles[i];
      if (!db || !Array.isArray(db.bbox)) continue;
      let covered = false;
      for (let j = 0; j < acceptedBlocks.length; j++) {
        const ab = acceptedBlocks[j];
        if (!ab || !Array.isArray(ab.bbox)) continue;
        const ov = MangaUtils.computeBoxOverlapMetrics(db.bbox, ab.bbox);
        if (ov.iou > 0.14 || ov.containment >= 0.35) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        candidates.push({
          bbox: db.bbox,
          isDark: Boolean(db.isDark),
          ocrText: "",
          confidence: 0
        });
      }
    }

    const filtered = [];
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      // Skip if overlaps an accepted high-confidence block
      let overlapsAccepted = false;
      for (let j = 0; j < acceptedBlocks.length; j++) {
        const ov = MangaUtils.computeBoxOverlapMetrics(cand.bbox, acceptedBlocks[j].bbox);
        if (ov.iou > 0.25 || ov.containment >= 0.5) {
          overlapsAccepted = true;
          break;
        }
      }
      if (overlapsAccepted) continue;

      // Deduplicate against already chosen fallback regions
      let dup = false;
      for (let k = 0; k < filtered.length; k++) {
        const ov = MangaUtils.computeBoxOverlapMetrics(cand.bbox, filtered[k].bbox);
        if (ov.iou > 0.4 || ov.containment >= 0.65) {
          dup = true;
          break;
        }
      }
      if (dup) continue;

      // Mandatory ink/edge density check inside the bubble interior
      const ink = MangaUtils.measureBubbleInkDensity(tileRgba, tileW, tileH, cand.bbox, cand.isDark);
      if (!ink.hasTextLikeInk) continue;
      filtered.push(cand);
    }

    return filtered;
  };

  if (clustered.length === 0) {
    const visionFallbackRegions = collectVisionFallbackRegions([]);
    return {
      ok: ocrEngine !== "none",
      ocrEngine,
      blocks: [],
      visionFallbackRegions,
      detectedBubbles,
      detectedBubbleCount: detectedBubbles.length,
      rawOcrLineCount: rawOcrLines.length,
      skippedCount: 0,
      ocrErrors,
      missingZhPack
    };
  }

  // Step 3: Assign unique integer ID immediately after detect/group & carry unified block records
  const trackedItems = clustered.map((c, idx) => {
    const rawTxt = String(c.sourceText || "");
    const preparedTxt =
      containsHanzi(rawTxt) && !/[\u3040-\u30FF]/.test(rawTxt) ? preprocessChineseOcrText(rawTxt) : rawTxt;
    return {
      id: idx,
      cluster: c,
      text_bbox: Array.isArray(c.bbox) ? c.bbox.slice() : [0, 0, 0, 0],
      bubble_bbox: c.inBubble && Array.isArray(c.bubbleBbox) ? c.bubbleBbox.slice() : null,
      mask: null,
      jp_text: rawTxt,
      preparedText: preparedTxt,
      raw_vi_text: "",
      final_vi_text: "",
      detectedLang: "AUTO"
    };
  });

  vlTrace("IMG:3-PREPROCESS", {
    bubbleCount: trackedItems.length,
    pairs: trackedItems.slice(0, 5).map((it) => ({ id: it.id, raw: it.jp_text, prepared: it.preparedText }))
  });

  // Step 4: Layer 1 Offline Translation mapped back strictly by trackedItem.id (no fragile parallel zipping)
  const t0 = Date.now();
  const translatedById = new Map();
  const langById = new Map();
  try {
    const l1 = await translateLayer1Offline(
      trackedItems.map((it) => it.preparedText),
      sourceLang,
      glossary,
      {
        isOcr: true,
        readingMode: normalizeReadingMode(readingMode),
        imageSceneMode,
        offlineMtEngine
      }
    );
    trackedItems.forEach((it, pos) => {
      const trVal = l1.translations && l1.translations[pos] != null ? String(l1.translations[pos]) : it.preparedText;
      const lgVal = l1.langs && l1.langs[pos] != null ? String(l1.langs[pos]).toUpperCase() : "AUTO";
      translatedById.set(it.id, trVal);
      langById.set(it.id, lgVal);
      it.raw_vi_text = trVal;
      it.final_vi_text = trVal;
      it.detectedLang = lgVal;
    });
    vlTrace("IMG:4-LAYER1:OK", {
      latencyMs: Date.now() - t0,
      dictStats: multiLangEngine.stats.zh,
      samples: trackedItems.slice(0, 5).map((it) => ({
        id: it.id,
        in: it.preparedText,
        lang: langById.get(it.id),
        out: translatedById.get(it.id)
      }))
    });
  } catch (err) {
    vlTraceError("IMG:4-LAYER1:ERROR", {
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined
    });
    throw err;
  }

  const extraGarbageRegions = [];
  const isEcommerceMode = imageSceneMode === "ecommerce";
  const blocks = trackedItems.map((it) => {
    const c = it.cluster;
    const srcText = it.preparedText || c.sourceText;
    const trText = translatedById.get(it.id) || srcText;
    let inBubble = Boolean(c.inBubble);
    const isRepetitive = MangaUtils.isRepetitiveOcrGarbage(srcText, trText);
    const isGarbageNoise = MangaUtils.isOcrGarbageBlock(srcText, trText, inBubble);
    // Treat genuine repetitive Kana/CJK SFX walls as sfx, while discarding pure gibberish repeats (e.g. "「かかかか" -> "kakakaka")
    const isPureGibberishRepeat =
      isGarbageNoise &&
      isRepetitive &&
      (String(srcText || "").replace(/\s+/g, "").length <= 10 || /^[a-z"'«»\s]+$/i.test(String(trText || "").trim()));
    let isNonBubbleGarbage =
      isRepetitive &&
      !isPureGibberishRepeat &&
      (!inBubble || c.boxType === "banner" || (!isEcommerceMode && !/[!！?？]/.test(srcText)));

    let resolvedBoxType = MangaUtils.classifyBlockBoxType(
      {
        boxType: c.boxType || "bubble",
        blockType: c.blockType || "dialogue",
        sourceText: srcText,
        translatedText: trText
      },
      imageSceneMode
    );
    if (isEcommerceMode && !isGarbageNoise) {
      // On e-commerce product cards, never draw giant comic speech-bubble balloons over product photos:
      // keep tight rectangular banners hugging ONLY the actual text glyphs.
      inBubble = false;
      resolvedBoxType = resolvedBoxType === "narration" ? "narration" : "banner";
    }
    if (isGarbageNoise && !isNonBubbleGarbage) {
      resolvedBoxType = "skip";
      if (isComicWithVision && Array.isArray(c.bbox)) {
        extraGarbageRegions.push({
          bbox: c.bbox.slice(),
          isDark: Boolean(c.isDarkBubble),
          ocrText: srcText,
          confidence: 0.2
        });
      }
    } else if (isNonBubbleGarbage) {
      resolvedBoxType = "sfx";
      inBubble = false;
      if (isComicWithVision && Array.isArray(c.bbox)) {
        extraGarbageRegions.push({
          bbox: c.bbox.slice(),
          isDark: Boolean(c.isDarkBubble),
          ocrText: srcText,
          confidence: 0.25
        });
      }
    }
    const resolvedBlockType =
      resolvedBoxType === "sfx"
        ? "sfx"
        : resolvedBoxType === "narration"
        ? "narration"
        : resolvedBoxType === "skip"
        ? "skip"
        : "dialogue";

    return {
      id: it.id,
      order: it.id + 1,
      blockType: resolvedBlockType,
      boxType: resolvedBoxType,
      imageSceneMode,
      sourceText: srcText,
      translatedText: trText,
      jp_text: it.jp_text,
      raw_vi_text: trText,
      final_vi_text: trText,
      text_bbox: it.text_bbox,
      bubble_bbox: inBubble && Array.isArray(it.bubble_bbox) ? it.bubble_bbox.slice() : null,
      mask: it.mask,
      detectedLang: langById.get(it.id) || "AUTO",
      bbox: c.bbox,
      lineCount: c.lineCount || 1,
      lockedRegion: Boolean(c.lockedRegion),
      inBubble,
      bubbleBbox: inBubble && Array.isArray(c.bubbleBbox) ? c.bubbleBbox.slice() : undefined,
      bubbleContour: inBubble && Array.isArray(c.bubbleContour) ? c.bubbleContour.map((p) => p.slice()) : undefined,
      sourceAnchorBbox: Array.isArray(c.sourceAnchorBbox) ? c.sourceAnchorBbox.slice() : undefined,
      ocrLineBoxes: Array.isArray(c.ocrLineBoxes) ? c.ocrLineBoxes.map((lb) => lb.slice()) : [c.bbox.slice()],
      bubbleClusterCount: inBubble ? Number(c.bubbleClusterCount) || 0 : 0,
      isDarkBubble: Boolean(c.isDarkBubble),
      _isRepetitiveBg: isNonBubbleGarbage
    };
  });

  // Detect repeated short outside-bubble background text walls (e.g. 3+ standalone "かゆい" outside bubbles)
  const bgWallCounts = new Map();
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (!blk || blk.boxType === "skip" || blk._isRepetitiveBg) continue;
    const compact = String(blk.sourceText || "").replace(/[\s・…~～\-.,]+/g, "");
    if (compact.length >= 2 && compact.length <= 4 && !/[!！?？。]/.test(blk.sourceText || "") && /^[\u3040-\u30FF\u30FC]+$/.test(compact)) {
      bgWallCounts.set(compact, (bgWallCounts.get(compact) || 0) + 1);
    }
  }
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (!blk || blk.boxType === "skip") continue;
    const compact = String(blk.sourceText || "").replace(/[\s・…~～\-.,]+/g, "");
    if ((bgWallCounts.get(compact) || 0) >= 3) {
      blk._isRepetitiveBg = true;
      blk.boxType = "sfx";
      blk.blockType = "sfx";
      blk.inBubble = false;
      blk.bubbleBbox = undefined;
      blk.bubbleContour = undefined;
    }
  }

  const nonGarbageBlocks = blocks.filter((b) => !b._isRepetitiveBg && b.boxType !== "skip");
  const skippedCount = blocks.filter((b) => b.boxType === "skip").length;
  for (let g = 0; g < extraGarbageRegions.length; g++) {
    lowConfRegionsFromWasm.push(extraGarbageRegions[g]);
  }
  const visionFallbackRegions = collectVisionFallbackRegions(nonGarbageBlocks);
  return {
    ok: true,
    ocrEngine,
    blocks,
    visionFallbackRegions,
    detectedBubbles,
    detectedBubbleCount: detectedBubbles.length,
    rawOcrLineCount: rawOcrLines.length,
    skippedCount,
    ocrErrors,
    missingZhPack
  };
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

function cloneBlocksArray(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((b) =>
    Object.assign({}, b, {
      bbox: Array.isArray(b.bbox) ? b.bbox.slice(0, 4) : b.bbox,
      text_bbox: Array.isArray(b.text_bbox) ? b.text_bbox.slice(0, 4) : b.text_bbox,
      bubble_bbox: Array.isArray(b.bubble_bbox) ? b.bubble_bbox.slice(0, 4) : b.bubble_bbox,
      bubbleBbox: Array.isArray(b.bubbleBbox) ? b.bubbleBbox.slice(0, 4) : b.bubbleBbox,
      sourceAnchorBbox: Array.isArray(b.sourceAnchorBbox) ? b.sourceAnchorBbox.slice(0, 4) : b.sourceAnchorBbox,
      bubbleContour: Array.isArray(b.bubbleContour) ? b.bubbleContour.map((p) => p.slice(0, 2)) : b.bubbleContour,
      ocrLineBoxes: Array.isArray(b.ocrLineBoxes) ? b.ocrLineBoxes.map((lb) => lb.slice(0, 4)) : b.ocrLineBoxes,
      _ocrLineBoxesFull: Array.isArray(b._ocrLineBoxesFull) ? b._ocrLineBoxesFull.map((lb) => lb.slice(0, 4)) : b._ocrLineBoxesFull
    })
  );
}

function enforceBlocksContrastInvariant(blocks, adaptiveBubbleColors) {
  if (!Array.isArray(blocks) || blocks.length === 0) return blocks || [];
  if (typeof MangaUtils.resolveAccessibleBubbleColors !== "function") return blocks;
  return blocks.map((b) => {
    if (!b) return b;
    const isSfx = b.boxType === "sfx" || b.blockType === "sfx";
    const isWhisper = !isSfx && b.boxType === "whisper";
    const resolved = MangaUtils.resolveAccessibleBubbleColors({
      bgColor: b.bgColor,
      bgGradient: b.bgGradient,
      textColor: b.textColor,
      inBubble: Boolean(b.inBubble),
      isDarkBubble: Boolean(b.isDarkBubble),
      isSfx,
      isWhisper,
      adaptiveBubbleColors: adaptiveBubbleColors !== false,
      boxType: b.boxType,
      imageSceneMode: b.imageSceneMode
    });
    return Object.assign({}, b, {
      bgColor: resolved.bgColor,
      bgHex: resolved.bgHex,
      bgGradient: resolved.bgGradient,
      textColor: resolved.textColor,
      strokeColor: resolved.strokeColor,
      isDarkBg: resolved.isDarkBg,
      maskSource: resolved.maskSource
    });
  });
}

function finalizeBlocksGeometryAndColors(rawBlocks, bitmap, fullWidth, fullHeight, adaptiveBubbleColors) {
  let blocks = cloneBlocksArray(rawBlocks);
  if (blocks.length === 0) return blocks;

  // Expand narrow vertical CJK boxes and single-occupant oval bubbles to ~68% width + safe ink-cover padding
  // (Skip boxes already snapped to Distance Transform Safe Area via snapBoxToBubbleByCenter)
  const aspectRatio = fullHeight / Math.max(1, fullWidth);
  const allBboxes = blocks.map((b) => b.bbox);
  blocks = blocks.map((b, idx) => {
    const canExpand =
      !b._safeAreaLocked &&
      (!b.lockedRegion || (b.inBubble && Array.isArray(b.bubbleBbox) && !b.isDarkBubble));
    return Object.assign({}, b, {
      bbox: canExpand
        ? MangaUtils.expandVerticalBubbleBox(b.bbox, b.boxType, allBboxes, idx, aspectRatio, b)
        : b.bbox
    });
  });
  blocks = MangaUtils.resolveBubbleOverlaps(blocks);

  // Sample true bubble background & text colors directly from full image pixels (WCAG contrast verified)
  if (adaptiveBubbleColors && bitmap && blocks.length > 0 && typeof OffscreenCanvas !== "undefined") {
    const needSample = blocks.some((b) => !b._safeAreaLocked);
    if (needSample) {
      const sampleScale = Math.min(1, 900 / Math.max(1, fullWidth), 2400 / Math.max(1, fullHeight));
      const sampleW = Math.max(1, Math.round(fullWidth * sampleScale));
      const sampleH = Math.max(1, Math.round(fullHeight * sampleScale));
      const sampleCanvas = new OffscreenCanvas(sampleW, sampleH);
      const sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
      sctx.drawImage(bitmap, 0, 0, sampleW, sampleH);
      const imgData = sctx.getImageData(0, 0, sampleW, sampleH);

      blocks = blocks.map((b) => {
        if (b._safeAreaLocked) return b;
        const sampleTarget =
          b.inBubble && Array.isArray(b.bubbleBbox) && b.bubbleBbox.length >= 4 ? b.bubbleBbox : b.bbox;
        const sampled = MangaUtils.sampleBubbleColorsFromRgba(
          imgData.data,
          sampleW,
          sampleH,
          sampleTarget,
          {
            boxType: b.boxType,
            inBubble: Boolean(b.inBubble),
            isDarkBubble: Boolean(b.isDarkBubble)
          }
        );
        return Object.assign({}, b, sampled);
      });
    }
  }

  return enforceBlocksContrastInvariant(blocks, adaptiveBubbleColors);
}

/**
 * Selective Ink Wipe per tile (memory-safe for tall webtoons):
 * Draws ONLY the tile's surviving `isSolidBubble` blocks onto a transparent OffscreenCanvas,
 * wiping ink pixels whose RGB Manhattan distance from `medianBgColor` exceeds threshold
 * (+2px anti-aliasing dilation strictly guarded by `dist >= 2` so black borders & spikes stay 100% intact).
 */
async function buildCleanOverlaysForTiles(bitmap, tiles, blocks, fullWidth, fullHeight) {
  if (!bitmap || !Array.isArray(tiles) || tiles.length === 0 || !Array.isArray(blocks) || blocks.length === 0) {
    return [];
  }
  if (typeof OffscreenCanvas === "undefined") return [];

  const blocksByTile = new Map();
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.boxType === "sfx" || b.blockType === "sfx" || b.boxType === "skip") {
      if (b && b._snap) delete b._snap;
      if (b && b._tileIdx != null) delete b._tileIdx;
      continue;
    }
    const isSolid = Boolean(b.isSolidBubble && b._snap && b._snap.mask && b._snap.dist);
    const hasTelea =
      !isSolid &&
      Array.isArray(b.bbox) &&
      b.bbox.length >= 4 &&
      typeof MangaUtils.extractStrokeMaskOtsu === "function" &&
      typeof MangaUtils.inpaintTeleaFMMPatch === "function";

    if (!isSolid && !hasTelea) {
      if (b._snap) delete b._snap;
      if (b._tileIdx != null) delete b._tileIdx;
      continue;
    }

    let tIdx = Number.isFinite(b._tileIdx) ? b._tileIdx : -1;
    if (tIdx < 0 && Array.isArray(b.bbox)) {
      const cyPx = (((b.bbox[0] + b.bbox[2]) / 2) / 1000) * fullHeight;
      let bestDist = Infinity;
      for (let ti = 0; ti < tiles.length; ti++) {
        const tl = tiles[ti];
        if (!tl || tl.rawFallback) continue;
        const mid = tl.y + tl.height / 2;
        const d = Math.abs(cyPx - mid);
        if (d < bestDist) {
          bestDist = d;
          tIdx = ti;
        }
      }
      if (tIdx < 0) tIdx = 0;
    }
    if (!blocksByTile.has(tIdx)) blocksByTile.set(tIdx, []);
    blocksByTile.get(tIdx).push(b);
  }

  const cleanOverlays = [];
  const inkThreshold = 30;
  const minBorderDist = 1.0;

  for (const [tIdx, tileBlocks] of blocksByTile.entries()) {
    const tile = tiles[tIdx];
    if (!tile || tile.rawFallback) {
      for (const b of tileBlocks) {
        delete b._snap;
        delete b._tileIdx;
      }
      continue;
    }

    const maxSendWidth = 1280;
    const scale = tile.width > maxSendWidth ? maxSendWidth / tile.width : 1;
    const tileW = Math.max(1, Math.round(tile.width * scale));
    const tileH = Math.max(1, Math.round(tile.height * scale));

    const srcCanvas = new OffscreenCanvas(tileW, tileH);
    const sctx = srcCanvas.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(bitmap, tile.x, tile.y, tile.width, tile.height, 0, 0, tileW, tileH);
    const tileRgba = sctx.getImageData(0, 0, tileW, tileH).data;

    const wipeCanvas = new OffscreenCanvas(tileW, tileH);
    const wctx = wipeCanvas.getContext("2d");
    const outImgData = wctx.createImageData(tileW, tileH);
    const outData = outImgData.data;
    let paintedCount = 0;

    // Assign Voronoi-clipped chamber polygons ONLY when two solid bubbles share overlapping interior flood-fill masks
    const solidBlocks = tileBlocks.filter((tb) => tb && tb.isSolidBubble && tb._snap && tb._snap.tileW === tileW && tb._snap.tileH === tileH);
    const computeMaskOverlapRatio = (sA, sB) => {
      const ix1 = Math.max(sA.offsetX, sB.offsetX);
      const iy1 = Math.max(sA.offsetY, sB.offsetY);
      const ix2 = Math.min(sA.offsetX + sA.width, sB.offsetX + sB.width);
      const iy2 = Math.min(sA.offsetY + sA.height, sB.offsetY + sB.height);
      if (ix2 <= ix1 || iy2 <= iy1) return 0;
      let both = 0, areaA = 0, areaB = 0;
      for (let i = 0; i < sA.mask.length; i++) if (sA.mask[i]) areaA++;
      for (let i = 0; i < sB.mask.length; i++) if (sB.mask[i]) areaB++;
      for (let y = iy1; y < iy2; y++) {
        const ay = (y - sA.offsetY) * sA.width;
        const by = (y - sB.offsetY) * sB.width;
        for (let x = ix1; x < ix2; x++) {
          if (sA.mask[ay + x - sA.offsetX] && sB.mask[by + x - sB.offsetX]) both++;
        }
      }
      return both / Math.max(1, Math.min(areaA, areaB));
    };
    const resolveChamberContourPx = (snapObj) => {
      if (Array.isArray(snapObj.maskContourPx) && snapObj.maskContourPx.length >= 3) {
        return snapObj.maskContourPx;
      }
      if (BubbleFitterMod && typeof BubbleFitterMod.fitBubbleContourRayCast === "function" && tileRgba && tileW > 8 && tileH > 8) {
        const pxBox = [
          snapObj.offsetY,
          snapObj.offsetX,
          snapObj.offsetY + snapObj.height,
          snapObj.offsetX + snapObj.width
        ];
        try {
          const fitted = BubbleFitterMod.fitBubbleContourRayCast(tileRgba, tileW, tileH, pxBox, {
            numRays: 36,
            paddingRatio: 0.1,
            expandXRatio: 0.08
          });
          if (fitted && Array.isArray(fitted.contour) && fitted.contour.length >= 6) {
            return fitted.contour;
          }
        } catch {
          // Fall back to ellipse contour below
        }
      }
      return MangaUtils.generateEllipseContour(snapObj.width, snapObj.height).map((p) => ({
        x: snapObj.offsetX + p.x,
        y: snapObj.offsetY + p.y
      }));
    };

    if (solidBlocks.length >= 2 && typeof MangaUtils.partitionBubblePolygonsVoronoi === "function") {
      for (let i = 0; i < solidBlocks.length; i++) {
        const bi = solidBlocks[i];
        const snapI = bi._snap;
        const polyI = resolveChamberContourPx(snapI);
        const peers = [snapI.anchorCenter];
        for (let j = 0; j < solidBlocks.length; j++) {
          if (i === j) continue;
          const sj = solidBlocks[j]._snap;
          if (computeMaskOverlapRatio(snapI, sj) >= 0.25) {
            peers.push(sj.anchorCenter);
          }
        }
        if (peers.length >= 2) {
          const cells = MangaUtils.partitionBubblePolygonsVoronoi(polyI, peers, 6);
          const candidateCell = cells && cells[0] && cells[0].length >= 3 ? cells[0] : null;
          if (candidateCell && TypesetterMod && typeof TypesetterMod.evaluateSharedBubbleRollback === "function") {
            const check = TypesetterMod.evaluateSharedBubbleRollback(
              polyI,
              candidateCell,
              bi.translatedText || bi.sourceText || "",
              null,
              { minSharedFontRatio: 0.85, minReadableFont: 10.5 }
            );
            // NEVER roll back onto the full shared chamber when another peer block sits inside it —
            // otherwise both sub-blocks claim the same bubble and render directly on top of each other.
            if (check.rolledBack && peers.length >= 2) {
              snapI.voronoiPolyPx = candidateCell;
              bi._sharedCellRolledBack = false;
              bi._sharedCellRollbackBlocked = true;
            } else {
              snapI.voronoiPolyPx = check.poly;
              bi._sharedCellRolledBack = Boolean(check.rolledBack);
            }
          } else if (candidateCell) {
            snapI.voronoiPolyPx = candidateCell;
          } else {
            snapI.voronoiPolyPx = polyI;
          }
        } else {
          snapI.voronoiPolyPx = polyI;
        }
      }
    } else if (solidBlocks.length === 1) {
      solidBlocks[0]._snap.voronoiPolyPx = resolveChamberContourPx(solidBlocks[0]._snap);
    }

    for (let k = 0; k < tileBlocks.length; k++) {
      const b = tileBlocks[k];
      const snap = b._snap;
      const ocrLineBoxesFull = b._ocrLineBoxesFull;
      delete b._snap;
      delete b._tileIdx;
      delete b._ocrLineBoxesFull;

      if (b.isSolidBubble && snap && snap.tileW === tileW && snap.tileH === tileH) {
        const w = snap.width;
        const h = snap.height;
        const ox = snap.offsetX;
        const oy = snap.offsetY;
        const mask = snap.mask;
        const dist = snap.wipeDist || snap.dist;
        const bgR = snap.medianBgColor.r;
        const bgG = snap.medianBgColor.g;
        const bgB = snap.medianBgColor.b;
        const cellPoly = snap.voronoiPolyPx;
        if (Array.isArray(cellPoly) && cellPoly.length >= 3 && typeof MangaUtils.remapContourToFull === "function") {
          const normCell = cellPoly.map((p) => [(p.y / tileH) * 1000, (p.x / tileW) * 1000]);
          b.voronoiContour = MangaUtils.remapContourToFull(normCell, tile, fullHeight);
        }

        // Precompute Voronoi polygon membership once per pixel (avoids 25x pointInPolygonXY inside dilation)
        let cellMask = null;
        if (Array.isArray(cellPoly) && cellPoly.length >= 3) {
          cellMask = new Uint8Array(w * h);
          for (let ly = 0; ly < h; ly++) {
            const gy = oy + ly;
            if (gy < 0 || gy >= tileH) continue;
            const row = ly * w;
            for (let lx = 0; lx < w; lx++) {
              const idx = row + lx;
              if (!mask[idx] || dist[idx] < minBorderDist) continue;
              const gx = ox + lx;
              if (gx < 0 || gx >= tileW) continue;
              if (MangaUtils.pointInPolygonXY(gx + 0.5, gy + 0.5, cellPoly)) {
                cellMask[idx] = 1;
              }
            }
          }
        }

        const inkMask = new Uint8Array(w * h);
        let hasInk = false;
        for (let ly = 0; ly < h; ly++) {
          const gy = oy + ly;
          if (gy < 0 || gy >= tileH) continue;
          const row = ly * w;
          const tRow = gy * tileW;
          for (let lx = 0; lx < w; lx++) {
            const idx = row + lx;
            if (!mask[idx] || dist[idx] < minBorderDist) continue;
            if (cellMask && !cellMask[idx]) continue;
            const gx = ox + lx;
            if (gx < 0 || gx >= tileW) continue;
            const off = (tRow + gx) * 4;
            const diff =
              Math.abs(tileRgba[off] - bgR) +
              Math.abs(tileRgba[off + 1] - bgG) +
              Math.abs(tileRgba[off + 2] - bgB);
            if (diff > inkThreshold) {
              inkMask[idx] = 1;
              hasInk = true;
            }
          }
        }

        if (hasInk) {
          // Dilate inkMask by 3px (radius <= 3) strictly inside mask & dist >= minBorderDist & Voronoi territory
          // so tall vertical JP kanji/kana serifs and strokes never poke above/below the erased region.
          for (let ly = 0; ly < h; ly++) {
            const row = ly * w;
            for (let lx = 0; lx < w; lx++) {
              if (!inkMask[row + lx]) continue;
              const yMin = Math.max(0, ly - 3);
              const yMax = Math.min(h - 1, ly + 3);
              const xMin = Math.max(0, lx - 3);
              const xMax = Math.min(w - 1, lx + 3);
              for (let ny = yMin; ny <= yMax; ny++) {
                const dy = ny - ly;
                const nRow = ny * w;
                const gy = oy + ny;
                if (gy < 0 || gy >= tileH) continue;
                const gRow = gy * tileW;
                for (let nx = xMin; nx <= xMax; nx++) {
                  const dx = nx - lx;
                  if (dx * dx + dy * dy > 9) continue;
                  const nIdx = nRow + nx;
                  if (!mask[nIdx] || dist[nIdx] < minBorderDist) continue;
                  if (cellMask && !cellMask[nIdx]) continue;
                  const gx = ox + nx;
                  if (gx < 0 || gx >= tileW) continue;
                  const outOff = (gRow + gx) * 4;
                  if (outData[outOff + 3] === 0) paintedCount++;
                  outData[outOff] = bgR;
                  outData[outOff + 1] = bgG;
                  outData[outOff + 2] = bgB;
                  outData[outOff + 3] = 255;
                }
              }
            }
          }
          b.canvasWiped = true;
        }

        // Binarizer sweep on raw OCR line boxes & original text_bbox so tall vertical JP strokes outside pinched necks are fully erased
        const sweepBoxes = Array.isArray(ocrLineBoxesFull) ? ocrLineBoxesFull.slice() : [];
        if (Array.isArray(b.text_bbox) && b.text_bbox.length >= 4) {
          sweepBoxes.push(b.text_bbox);
        }
        if (sweepBoxes.length > 0 && typeof MangaUtils.extractStrokeMaskOtsu === "function") {
          for (let li = 0; li < sweepBoxes.length; li++) {
            const lb = sweepBoxes[li];
            const rawBoxW = Math.max(4, (((lb[3] - lb[1]) / 1000) * fullWidth) * scale);
            const rawBoxH = Math.max(4, (((lb[2] - lb[0]) / 1000) * fullHeight) * scale);
            const isTallVertBox = rawBoxH >= rawBoxW * 1.2;
            const padX = isTallVertBox ? Math.max(4, Math.round(rawBoxW * 0.14)) : 4;
            const padY = isTallVertBox ? Math.max(6, Math.min(20, Math.round(rawBoxW * 0.28))) : 4;
            const tx1 = Math.max(0, Math.floor((((lb[1] / 1000) * fullWidth) - tile.x) * scale) - padX);
            const ty1 = Math.max(0, Math.floor((((lb[0] / 1000) * fullHeight) - tile.y) * scale) - padY);
            const tx2 = Math.min(tileW, Math.ceil((((lb[3] / 1000) * fullWidth) - tile.x) * scale) + padX);
            const ty2 = Math.min(tileH, Math.ceil((((lb[2] / 1000) * fullHeight) - tile.y) * scale) + padY);
            const pw = tx2 - tx1;
            const ph = ty2 - ty1;
            if (pw < 4 || ph < 4 || pw * ph > 180000) continue;

            // Always sweep vertical tall boxes generously; skip non-vertical boxes only if 100% covered
            let missedPx = 0;
            for (let py = 0; py < ph; py++) {
              const gy = ty1 + py;
              const ly = gy - oy;
              for (let px = 0; px < pw; px++) {
                const gx = tx1 + px;
                const lx = gx - ox;
                const inSnap = lx >= 0 && lx < w && ly >= 0 && ly < h && mask[ly * w + lx];
                if (!inSnap) missedPx++;
              }
            }
            if (!isTallVertBox && missedPx < Math.max(8, pw * ph * 0.05)) continue;

            const patch = new Uint8ClampedArray(pw * ph * 4);
            for (let py = 0; py < ph; py++) {
              const srcRow = ((ty1 + py) * tileW + tx1) * 4;
              patch.set(tileRgba.subarray(srcRow, srcRow + pw * 4), py * pw * 4);
            }
            const otsu = MangaUtils.extractStrokeMaskOtsu(patch, pw, ph, { dilatePx: isTallVertBox ? 3 : 2 });
            if (!otsu || otsu.empty) continue;
            // Pre-identify dark border strokes connected to the outer rim of the patch (bubble/panel borders)
            // so pixels outside `snap.mask` never paint white over black outlines or panel gutters.
            const borderGuard = new Uint8Array(pw * ph);
            const rimLumThresh = 85;
            const queue = [];
            for (let py = 0; py < ph; py++) {
              const gy = ty1 + py;
              const isYEdge = py <= 1 || py >= ph - 2;
              for (let px = 0; px < pw; px++) {
                if (!isYEdge && px > 1 && px < pw - 2) continue;
                const gx = tx1 + px;
                const off = (gy * tileW + gx) * 4;
                const lum = 0.299 * tileRgba[off] + 0.587 * tileRgba[off + 1] + 0.114 * tileRgba[off + 2];
                if (lum <= rimLumThresh) {
                  const idxP = py * pw + px;
                  if (!borderGuard[idxP]) {
                    borderGuard[idxP] = 1;
                    queue.push(idxP);
                  }
                }
              }
            }
            for (let qHead = 0; qHead < queue.length; qHead++) {
              const cur = queue[qHead];
              const cy = Math.floor(cur / pw);
              const cx = cur - cy * pw;
              for (let dy = -1; dy <= 1; dy++) {
                const ny = cy + dy;
                if (ny < 0 || ny >= ph) continue;
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nx = cx + dx;
                  if (nx < 0 || nx >= pw) continue;
                  const nIdx = ny * pw + nx;
                  if (borderGuard[nIdx]) continue;
                  const nOff = ((ty1 + ny) * tileW + (tx1 + nx)) * 4;
                  const nLum = 0.299 * tileRgba[nOff] + 0.587 * tileRgba[nOff + 1] + 0.114 * tileRgba[nOff + 2];
                  if (nLum <= rimLumThresh) {
                    borderGuard[nIdx] = 1;
                    queue.push(nIdx);
                  }
                }
              }
            }
            // Dilate borderGuard by 2px so Otsu dilation never eats adjacent anti-aliased border edges
            const borderSafe = new Uint8Array(pw * ph);
            for (let py = 0; py < ph; py++) {
              for (let px = 0; px < pw; px++) {
                if (!borderGuard[py * pw + px]) continue;
                const yMin = Math.max(0, py - 2);
                const yMax = Math.min(ph - 1, py + 2);
                const xMin = Math.max(0, px - 2);
                const xMax = Math.min(pw - 1, px + 2);
                for (let ny = yMin; ny <= yMax; ny++) {
                  for (let nx = xMin; nx <= xMax; nx++) {
                    borderSafe[ny * pw + nx] = 1;
                  }
                }
              }
            }

            let sweptAny = false;
            for (let py = 0; py < ph; py++) {
              const gy = ty1 + py;
              const gRow = gy * tileW;
              for (let px = 0; px < pw; px++) {
                const pIdx = py * pw + px;
                if (!otsu.mask[pIdx]) continue;
                const gx = tx1 + px;
                const lx = gx - ox;
                const ly = gy - oy;
                const inSnapMask = lx >= 0 && lx < w && ly >= 0 && ly < h && mask[ly * w + lx];
                if (inSnapMask && dist[ly * w + lx] < minBorderDist) {
                  continue;
                }
                // Outside `snap.mask` (or near outline): strictly protect connected dark bubble/panel borders
                if (!inSnapMask && borderSafe[pIdx]) {
                  continue;
                }
                if (inSnapMask && cellMask && !cellMask[ly * w + lx]) {
                  continue;
                }
                const outOff = (gRow + gx) * 4;
                if (outData[outOff + 3] === 0) paintedCount++;
                outData[outOff] = bgR;
                outData[outOff + 1] = bgG;
                outData[outOff + 2] = bgB;
                outData[outOff + 3] = 255;
                sweptAny = true;
              }
            }
            if (sweptAny) b.canvasWiped = true;
          }
        }
      } else if (
        !b.isSolidBubble &&
        Array.isArray(b.bbox) &&
        typeof MangaUtils.extractStrokeMaskOtsu === "function" &&
        typeof MangaUtils.inpaintTeleaFMMPatch === "function"
      ) {
        // Non-solid / artwork / gradient / dark diagram blocks: Otsu stroke segmentation + Telea FMM Diffusion
        const fullY1 = (b.bbox[0] / 1000) * fullHeight;
        const fullX1 = (b.bbox[1] / 1000) * fullWidth;
        const fullY2 = (b.bbox[2] / 1000) * fullHeight;
        const fullX2 = (b.bbox[3] / 1000) * fullWidth;
        const pad = 8;
        const tx1 = Math.max(0, Math.floor((fullX1 - tile.x) * scale) - pad);
        const ty1 = Math.max(0, Math.floor((fullY1 - tile.y) * scale) - pad);
        const tx2 = Math.min(tileW, Math.ceil((fullX2 - tile.x) * scale) + pad);
        const ty2 = Math.min(tileH, Math.ceil((fullY2 - tile.y) * scale) + pad);
        const pw = tx2 - tx1;
        const ph = ty2 - ty1;
        if (pw < 12 || ph < 12 || pw * ph > 240000) continue;

        const patch = new Uint8ClampedArray(pw * ph * 4);
        for (let py = 0; py < ph; py++) {
          const srcRow = ((ty1 + py) * tileW + tx1) * 4;
          const dstRow = py * pw * 4;
          patch.set(tileRgba.subarray(srcRow, srcRow + pw * 4), dstRow);
        }

        let appliedMask = null;
        if (InpainterMod && typeof InpainterMod.smartInpaintRegion === "function") {
          const lineCountEst = Math.max(1, Number(b.lineCount) || 1);
          const estFontHeight = Math.max(12, Math.min(48, Math.round((ty2 - ty1) / lineCountEst)));
          const teleaRadius = pw * ph > 90000 ? 2 : 3;
          const res = InpainterMod.smartInpaintRegion(patch, pw, ph, {
            fontHeight: estFontHeight,
            radius: teleaRadius
          });
          if (!res || res.method === "none" || res.paintedCount <= 0) continue;
          appliedMask = res.mask;
          b.inpaintMethod = res.method;
        } else {
          const otsu = MangaUtils.extractStrokeMaskOtsu(patch, pw, ph, { dilatePx: 2 });
          if (!otsu || otsu.empty) continue;
          const inpainted = MangaUtils.inpaintTeleaFMMPatch(patch, pw, ph, otsu.mask, 3);
          if (inpainted <= 0) continue;
          appliedMask = otsu.mask;
          b.inpaintMethod = "telea";
        }

        for (let py = 0; py < ph; py++) {
          const pRow = py * pw;
          const gRow = (ty1 + py) * tileW;
          for (let px = 0; px < pw; px++) {
            const pIdx = pRow + px;
            if (!appliedMask[pIdx]) continue;
            const pOff = pIdx * 4;
            const gOff = (gRow + tx1 + px) * 4;
            if (outData[gOff + 3] === 0) paintedCount++;
            outData[gOff] = patch[pOff];
            outData[gOff + 1] = patch[pOff + 1];
            outData[gOff + 2] = patch[pOff + 2];
            outData[gOff + 3] = 255;
          }
        }
        b.isTeleaInpainted = true;
      }
    }

    if (paintedCount > 0) {
      wctx.putImageData(outImgData, 0, 0);
      const pngBlob = await wipeCanvas.convertToBlob({ type: "image/png" });
      const pngBase64 = await blobToBase64(pngBlob);
      cleanOverlays.push({
        y1: Math.round(((tile.y / Math.max(1, fullHeight)) * 1000) * 100) / 100,
        x1: Math.round(((tile.x / Math.max(1, fullWidth)) * 1000) * 100) / 100,
        y2: Math.round((((tile.y + tile.height) / Math.max(1, fullHeight)) * 1000) * 100) / 100,
        x2: Math.round((((tile.x + tile.width) / Math.max(1, fullWidth)) * 1000) * 100) / 100,
        dataUrl: `data:image/png;base64,${pngBase64}`
      });
    }
  }

  return cleanOverlays;
}

function sanitizeReusableBaseBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return [];
  const out = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    if (!b || !Array.isArray(b.bbox) || b.bbox.length < 4) continue;
    const sourceText = String(b.sourceText || "").trim();
    if (!sourceText) continue;
    out.push({
      id: b.id ? String(b.id) : `l1-${i + 1}`,
      order: Number.isFinite(Number(b.order)) ? Number(b.order) : i + 1,
      blockType: b.blockType || "dialogue",
      boxType: b.boxType || "bubble",
      imageSceneMode: b.imageSceneMode,
      sourceText,
      translatedText: String(b.translatedText || sourceText).trim(),
      detectedLang: String(b.detectedLang || "AUTO").toUpperCase(),
      bbox: b.bbox.slice(0, 4).map(Number),
      edgeMarginScore: Number(b.edgeMarginScore) || 0,
      lineCount: Math.max(1, Number(b.lineCount) || 1),
      lockedRegion: Boolean(b.lockedRegion),
      inBubble: Boolean(b.inBubble),
      bubbleBbox: Array.isArray(b.bubbleBbox) ? b.bubbleBbox.slice(0, 4).map(Number) : undefined,
      sourceAnchorBbox: Array.isArray(b.sourceAnchorBbox) ? b.sourceAnchorBbox.slice(0, 4).map(Number) : undefined,
      bubbleContour: Array.isArray(b.bubbleContour) ? b.bubbleContour.map((p) => p.slice(0, 2).map(Number)) : undefined,
      bubbleClusterCount: Number(b.bubbleClusterCount) || 0,
      isDarkBubble: Boolean(b.isDarkBubble),
      bgColor: b.bgColor,
      bgGradient: b.bgGradient,
      textColor: b.textColor,
      strokeColor: b.strokeColor,
      isDarkBg: Boolean(b.isDarkBg),
      layer: 1,
      fromCache: false
    });
  }
  return enforceBlocksContrastInvariant(out, true);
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
    readingMode,
    imageMode,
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
    useLayer2AI,
    offlineMtEngine
  } = options;
  const resolvedReadingMode = normalizeReadingMode(readingMode, settings);
  const resolvedOfflineMtEngine = normalizeOfflineMtEngine(offlineMtEngine, settings);
  const imageSceneMode = MangaUtils.resolveImageSceneMode(imageMode, pageUrl, sourceLang, resolvedReadingMode);
  const PIPELINE_DEADLINE_MS = 85000;
  const pipelineStartMs = Date.now();
  const isPipelineOverBudget = () => Date.now() - pipelineStartMs >= PIPELINE_DEADLINE_MS;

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
  let fallbackFromLayer2 = false;
  let ocrEngineUsed = "none";
  let anyOfflineOcrAvailable = false;
  let anyMissingZhPack = false;
  let collectedOcrErrors = [];
  let completedTiles = 0;

  const isComicVisionFirst =
    imageSceneMode === "comic" &&
    Boolean(useLayer2AI) &&
    sourceLang !== "ja" &&
    !(options && options.preferLayer1Polish);
  const offlineOcrReady = useLayer2AI && !isComicVisionFirst ? await isOfflineOcrLikelyAvailable() : true;
  vlTrace("IMG:PIPELINE:START", {
    imgUrl: imgUrl ? imgUrl.slice(0, 120) : "(base64)",
    fullWidth,
    fullHeight,
    tiles: tiles.length,
    useLayer2AI,
    imageSceneMode,
    visionFirst: isComicVisionFirst,
    offlineOcrReady,
    sourceLang
  });

  notifyImageProgress(tabId, imgUrl, 0, tiles.length, isComicVisionFirst ? "ai" : "ocr");

  const mapLayer1BlocksForTile = (layer1Res, tile, tIdx, encInfo) => {
    const rawList = Array.isArray(layer1Res && layer1Res.blocks) ? layer1Res.blocks : [];
    const allBboxes = rawList.map((rb) => (rb && Array.isArray(rb.bbox) ? rb.bbox : null));
    const hasTileRgba =
      imageSceneMode === "comic" &&
      encInfo &&
      encInfo.tileRgba &&
      encInfo.tileW > 16 &&
      encInfo.tileH > 16 &&
      typeof MangaUtils.snapBoxToBubbleByCenter === "function";

    const mappedTileBlocks = [];
    for (let i = 0; i < rawList.length; i++) {
      const b = rawList[i];
      let finalTileBbox = b.bbox;
      let snapRes = null;
      let isSolidBubble = false;
      let isDarkBubble = Boolean(b.isDarkBubble);
      let inBubble = Boolean(b.inBubble);
      let bubbleBboxTile = b.bubbleBbox;
      let bgColor = b.bgColor;
      let safeAreaLocked = Boolean(b.lockedRegion);

      if (hasTileRgba && b.boxType !== "sfx" && b.blockType !== "sfx" && b.boxType !== "skip") {
        const neighborBboxes = allBboxes.filter((nb, idx) => idx !== i && Array.isArray(nb));
        snapRes = MangaUtils.snapBoxToBubbleByCenter(encInfo.tileRgba, encInfo.tileW, encInfo.tileH, b.bbox, {
          neighborBboxes
        });
        if (snapRes) {
          isDarkBubble = Boolean(snapRes.isDarkBubble || isDarkBubble);
          if (snapRes.isSolidBubble) {
            isSolidBubble = true;
            inBubble = true;
            finalTileBbox = Array.isArray(snapRes.safeBbox) ? snapRes.safeBbox : b.bbox;
            bubbleBboxTile = snapRes.bubbleBbox || bubbleBboxTile;
            const mBg = snapRes.medianBgColor;
            bgColor = `rgb(${mBg.r}, ${mBg.g}, ${mBg.b})`;
            safeAreaLocked = true;
          }
        }
      }

      const remappedTextBbox = MangaUtils.remapTileBboxToFull(b.bbox, tile, fullHeight);
      const remapped = MangaUtils.remapTileBboxToFull(finalTileBbox, tile, fullHeight);
      const remappedBubble = Array.isArray(bubbleBboxTile)
        ? MangaUtils.remapTileBboxToFull(bubbleBboxTile, tile, fullHeight).bbox
        : undefined;
      const remappedAnchor = Array.isArray(b.sourceAnchorBbox)
        ? MangaUtils.remapTileBboxToFull(b.sourceAnchorBbox, tile, fullHeight).bbox
        : undefined;
      const remappedContour =
        Array.isArray(b.bubbleContour) && typeof MangaUtils.remapContourToFull === "function"
          ? MangaUtils.remapContourToFull(b.bubbleContour, tile, fullHeight)
          : undefined;
      const anchorSrc = Array.isArray(b.sourceAnchorBbox) ? b.sourceAnchorBbox : b.bbox;
      const anchorCenter = {
        x: (((anchorSrc[1] + anchorSrc[3]) * 0.5) / 1000) * encInfo.tileW,
        y: (((anchorSrc[0] + anchorSrc[2]) * 0.5) / 1000) * encInfo.tileH
      };
      const maskContourPx =
        isSolidBubble && snapRes && typeof MangaUtils.extractMaskContourPolygon === "function"
          ? MangaUtils.extractMaskContourPolygon(snapRes.mask, snapRes.width, snapRes.height, snapRes.offsetX, snapRes.offsetY)
          : null;
      const maskContourNorm =
        Array.isArray(maskContourPx) && maskContourPx.length >= 3 && encInfo.tileW > 0 && encInfo.tileH > 0
          ? maskContourPx.map((p) => [
              Math.round((((tile.y + (p.y / encInfo.tileH) * tile.height) / Math.max(1, fullHeight)) * 1000) * 10) / 10,
              Math.round((((tile.x + (p.x / encInfo.tileW) * tile.width) / Math.max(1, fullWidth)) * 1000) * 10) / 10
            ])
          : undefined;
      const remappedOcrBoxes = Array.isArray(b.ocrLineBoxes)
        ? b.ocrLineBoxes.map((lb) => MangaUtils.remapTileBboxToFull(lb, tile, fullHeight).bbox)
        : [remappedTextBbox.bbox];
      const blockObj = {
        id: typeof b.id === "number" && Number.isInteger(b.id) ? b.id : i,
        order: tIdx * 100 + (b.order || i + 1),
        blockType: b.blockType || "dialogue",
        boxType: b.boxType || "bubble",
        imageSceneMode: b.imageSceneMode || imageSceneMode,
        sourceText: b.sourceText,
        translatedText: b.translatedText,
        jp_text: b.jp_text != null ? b.jp_text : b.sourceText || "",
        raw_vi_text: b.raw_vi_text != null ? b.raw_vi_text : b.translatedText || "",
        final_vi_text: b.final_vi_text != null ? b.final_vi_text : b.translatedText || "",
        text_bbox: remappedTextBbox.bbox,
        bubble_bbox: remappedBubble || (isSolidBubble ? remapped.bbox : null),
        mask: isSolidBubble && snapRes ? {
          hasMask: true,
          width: snapRes.width,
          height: snapRes.height,
          offsetX: snapRes.offsetX,
          offsetY: snapRes.offsetY,
          contour: maskContourNorm
        } : null,
        detectedLang: b.detectedLang || "AUTO",
        // Keep `bbox` for backward compat with existing callers/tests; typesetter prefers `bubble_bbox` on comic bubbles
        bbox: remapped.bbox,
        edgeMarginScore: remapped.edgeMarginScore,
        lineCount: b.lineCount || 1,
        lockedRegion: safeAreaLocked,
        inBubble,
        bubbleBbox: remappedBubble,
        sourceAnchorBbox: remappedAnchor || remappedTextBbox.bbox,
        bubbleContour: remappedContour || maskContourNorm,
        bubbleClusterCount: Number(b.bubbleClusterCount) || 0,
        isSolidBubble,
        isDarkBubble,
        isFlatPaper: isSolidBubble,
        bgColor,
        _isRepetitiveBg: Boolean(b._isRepetitiveBg),
        _tileIdx: tIdx,
        _ocrLineBoxesFull: remappedOcrBoxes,
        _snap: isSolidBubble && snapRes ? {
          mask: snapRes.mask,
          dist: snapRes.wipeDist || snapRes.dist,
          width: snapRes.width,
          height: snapRes.height,
          offsetX: snapRes.offsetX,
          offsetY: snapRes.offsetY,
          medianBgColor: snapRes.medianBgColor,
          maskContourPx,
          anchorCenter,
          tileW: encInfo.tileW,
          tileH: encInfo.tileH
        } : undefined,
        layer: 1,
        fromCache: false
      };
      mappedTileBlocks.push(blockObj);
    }
    return mappedTileBlocks;
  };

  const snapVisionBlocksToBubbles = (vBlocks, tileBubbles, l1RefBlocks) => {
    if (!Array.isArray(vBlocks) || vBlocks.length === 0 || !Array.isArray(tileBubbles) || tileBubbles.length === 0) {
      return vBlocks;
    }
    const dbCounts = new Map();
    const matchedDbIdx = new Array(vBlocks.length).fill(-1);
    const claimedDbs = new Set();

    // Pass 1: overlap / containment / center match
    for (let i = 0; i < vBlocks.length; i++) {
      const vb = vBlocks[i];
      if (!vb || !Array.isArray(vb.bbox)) continue;
      if (vb.boxType === "sfx" || vb.blockType === "sfx" || vb.boxType === "skip" || vb.boxType === "narration") {
        continue;
      }
      const vcy = (vb.bbox[0] + vb.bbox[2]) / 2;
      const vcx = (vb.bbox[1] + vb.bbox[3]) / 2;
      let bestDb = -1;
      let bestScore = -1;
      for (let b = 0; b < tileBubbles.length; b++) {
        const db = tileBubbles[b];
        if (!db || !Array.isArray(db.bbox) || db.boxType === "narration") continue;
        const ov = MangaUtils.computeBoxOverlapMetrics(vb.bbox, db.bbox);
        const insideBox =
          vcy >= db.bbox[0] - 35 &&
          vcy <= db.bbox[2] + 35 &&
          vcx >= db.bbox[1] - 35 &&
          vcx <= db.bbox[3] + 35;
        if (ov.iou > 0.04 || ov.containment >= 0.2 || insideBox) {
          const score = ov.iou * 2 + ov.containment + (insideBox ? 0.4 : 0);
          if (score > bestScore) {
            bestScore = score;
            bestDb = b;
          }
        }
      }
      if (bestDb >= 0) {
        matchedDbIdx[i] = bestDb;
        claimedDbs.add(bestDb);
      }
    }

    // Pass 2: rescue Vision blocks that drifted slightly outside an unclaimed detected bubble
    for (let i = 0; i < vBlocks.length; i++) {
      if (matchedDbIdx[i] >= 0) continue;
      const vb = vBlocks[i];
      if (!vb || !Array.isArray(vb.bbox)) continue;
      if (vb.boxType === "sfx" || vb.blockType === "sfx" || vb.boxType === "skip" || vb.boxType === "narration") {
        continue;
      }
      const vcy = (vb.bbox[0] + vb.bbox[2]) / 2;
      const vcx = (vb.bbox[1] + vb.bbox[3]) / 2;
      let nearestDb = -1;
      let nearestDist = 220;
      for (let b = 0; b < tileBubbles.length; b++) {
        if (claimedDbs.has(b)) continue;
        const db = tileBubbles[b];
        if (!db || !Array.isArray(db.bbox) || db.boxType === "narration") continue;
        const dcy = (db.bbox[0] + db.bbox[2]) / 2;
        const dcx = (db.bbox[1] + db.bbox[3]) / 2;
        const dist = Math.hypot(vcy - dcy, vcx - dcx);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestDb = b;
        }
      }
      if (nearestDb >= 0) {
        matchedDbIdx[i] = nearestDb;
        claimedDbs.add(nearestDb);
      }
    }

    for (let i = 0; i < vBlocks.length; i++) {
      const idx = matchedDbIdx[i];
      if (idx >= 0) dbCounts.set(idx, (dbCounts.get(idx) || 0) + 1);
    }

    return vBlocks.map((vb, i) => {
      const idx = matchedDbIdx[i];
      if (idx < 0) return vb;
      const db = tileBubbles[idx];
      const bb = db.bbox;
      const bw = Math.max(10, bb[3] - bb[1]);
      const bh = Math.max(10, bb[2] - bb[0]);

      let anchor = null;
      if (Array.isArray(l1RefBlocks)) {
        for (let k = 0; k < l1RefBlocks.length; k++) {
          const lb = l1RefBlocks[k];
          if (!lb || !Array.isArray(lb.bbox)) continue;
          const ov = MangaUtils.computeBoxOverlapMetrics(lb.bbox, bb);
          if (ov.containment >= 0.45 || ov.iou >= 0.2) {
            anchor = Array.isArray(lb.sourceAnchorBbox) ? lb.sourceAnchorBbox.slice() : lb.bbox.slice();
            break;
          }
        }
      }
      const safeSpan = [
        Math.round((bb[0] + bh * 0.08) * 10) / 10,
        Math.round((bb[1] + bw * 0.14) * 10) / 10,
        Math.round((bb[2] - bh * 0.08) * 10) / 10,
        Math.round((bb[3] - bw * 0.14) * 10) / 10
      ];
      if (!anchor) anchor = safeSpan.slice();

      const countInDb = dbCounts.get(idx) || 1;
      const clampedBbox =
        countInDb === 1
          ? safeSpan.slice()
          : [
              Math.max(bb[0] + bh * 0.05, Math.min(vb.bbox[0], bb[2] - bh * 0.15)),
              Math.max(bb[1] + bw * 0.12, Math.min(vb.bbox[1], bb[3] - bw * 0.12)),
              Math.min(bb[2] - bh * 0.05, Math.max(vb.bbox[2], bb[0] + bh * 0.15)),
              Math.min(bb[3] - bw * 0.12, Math.max(vb.bbox[3], bb[1] + bw * 0.12))
            ];

      return Object.assign({}, vb, {
        bbox: clampedBbox,
        inBubble: true,
        bubbleBbox: bb.slice(),
        bubbleContour: Array.isArray(db.contour) ? db.contour.map((p) => p.slice()) : undefined,
        sourceAnchorBbox: anchor,
        bubbleClusterCount: countInDb,
        isDarkBubble: Boolean(db.isDark),
        lockedRegion: true
      });
    });
  };

  const runVisionFallbackForTile = async (tIdx, ctxSnapshot, layer1Hints, tileEnc, tileBubbles, l1RefBlocks, skipBubblePreDetect) => {
    const tile = tiles[tIdx];
    const needRgba = Boolean(isComicVisionFirst || !Array.isArray(tileBubbles));
    const enc =
      tileEnc || (await encodeTileForPipeline(bitmap, tile, fallbackBase64, mimeType, needRgba));
    const { tileBase64, tileMime } = enc;
    let resolvedBubbles = Array.isArray(tileBubbles) ? tileBubbles : [];
    if (!skipBubblePreDetect && imageSceneMode === "comic" && resolvedBubbles.length === 0 && enc.tileRgba && tile.width > 40 && tile.height > 40) {
      const rawDb = MangaUtils.detectSpeechBubblesFromRgba(enc.tileRgba, tile.width, tile.height);
      resolvedBubbles = rawDb.map((db) => ({
        bbox: MangaUtils.remapTileBboxToFull(db.bbox, tile, fullHeight).bbox,
        contour:
          Array.isArray(db.contour) && typeof MangaUtils.remapContourToFull === "function"
            ? MangaUtils.remapContourToFull(db.contour, tile, fullHeight)
            : undefined,
        boxType: db.boxType,
        isDark: Boolean(db.isDark)
      }));
    }

    let pixelHintBubbles = [];
    if (isComicVisionFirst && enc.tileRgba && enc.tileW > 40 && enc.tileH > 40) {
      const rawHints = MangaUtils.detectSpeechBubblesFromRgba(enc.tileRgba, enc.tileW, enc.tileH);
      let yoloHints = [];
      if (!yoloBubblesDisabled) {
        try {
          const yRes = await sendToOffscreen(
            { type: "vl:offscreen-yolo-bubbles", imageBase64: tileBase64, mimeType: tileMime },
            16000
          );
          if (yRes && yRes.ok && Array.isArray(yRes.bubbles)) {
            yoloHints = yRes.bubbles;
          } else if (!yRes || yRes.unavailable || !yRes.ok) {
            console.warn("[VietLens][OCR] YOLO bubbles disabled:", (yRes && yRes.error) || "unavailable");
            yoloBubblesDisabled = true;
          }
        } catch (yErr) {
          console.warn("[VietLens][OCR] YOLO bubbles failed:", yErr && yErr.message ? yErr.message : yErr);
          yoloBubblesDisabled = true;
        }
      }
      const combined = yoloHints.length > 0 ? yoloHints.concat(rawHints.filter((h) => h && h.isDark)) : rawHints;
      pixelHintBubbles = combined.filter((hb) => {
        if (!hb || !Array.isArray(hb.bbox)) return false;
        const ink = MangaUtils.measureBubbleInkDensity(enc.tileRgba, enc.tileW, enc.tileH, hb.bbox, Boolean(hb.isDark));
        return ink && ink.hasTextLikeInk;
      });
    }

    const prompts = buildMangaPrompts(
      styleProfile,
      sourceLang,
      glossary,
      includeSfx,
      ctxSnapshot,
      { index: tIdx, totalTiles: tiles.length },
      layer1Hints,
      resolvedReadingMode,
      imageSceneMode,
      pixelHintBubbles
    );

    vlTrace("IMG:5-LAYER2-VISION:START", {
      tile: tIdx + 1,
      totalTiles: tiles.length,
      visionFirst: Boolean(skipBubblePreDetect),
      hasLayer1Hints: Boolean(layer1Hints),
      layer1HintCount: layer1Hints ? layer1Hints.length : 0
    });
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

    const rawTileBlocks = Array.isArray(parsed && parsed.blocks) ? parsed.blocks : [];
    const tileBlocks = [];
    const splitSentencesForDoubleBubble = (txt, isSource) => {
      const s = String(txt || "").trim();
      if (!s) return [];
      const parts = s
        .split(isSource ? /(?<=[。！？!?])\s*|\n+/ : /(?<=[.!?。！？])\s+|\n+/)
        .map((p) => p.trim())
        .filter(Boolean);
      return parts;
    };

    for (let i = 0; i < rawTileBlocks.length; i++) {
      const item = rawTileBlocks[i];
      if (!item || typeof item !== "object") continue;
      const rawBbox = [Number(item.y1), Number(item.x1), Number(item.y2), Number(item.x2)];
      if (isComicVisionFirst && pixelHintBubbles.length >= 2 && rawBbox.every(Number.isFinite)) {
        const coveredHints = [];
        for (let h = 0; h < pixelHintBubbles.length; h++) {
          const hb = pixelHintBubbles[h];
          const ov = MangaUtils.computeBoxOverlapMetrics(hb.bbox, rawBbox);
          if (ov.containment >= 0.48 || ov.iou >= 0.28) {
            coveredHints.push(hb);
          }
        }
        // Keep only non-overlapping distinct bubble lobes
        const distinctHints = [];
        for (let h = 0; h < coveredHints.length; h++) {
          const cand = coveredHints[h];
          const clashes = distinctHints.some((prev) => MangaUtils.computeBoxOverlapMetrics(prev.bbox, cand.bbox).iou >= 0.2);
          if (!clashes) distinctHints.push(cand);
        }
        if (distinctHints.length >= 2) {
          const sParts = splitSentencesForDoubleBubble(item.s, true);
          const tParts = splitSentencesForDoubleBubble(item.t, false);
          if (tParts.length >= 2 && distinctHints.length <= 3) {
            // Order lobes in comic reading order
            distinctHints.sort((a, b) => {
              const ay = (a.bbox[0] + a.bbox[2]) / 2;
              const by = (b.bbox[0] + b.bbox[2]) / 2;
              if (Math.abs(ay - by) > 65) return ay - by;
              const ax = (a.bbox[1] + a.bbox[3]) / 2;
              const bx = (b.bbox[1] + b.bbox[3]) / 2;
              return sourceLang === "ja" ? bx - ax : ax - bx;
            });
            const kCount = Math.min(distinctHints.length, tParts.length);
            for (let k = 0; k < kCount; k++) {
              const sStart = Math.floor((k * sParts.length) / kCount);
              const sEnd = k === kCount - 1 ? sParts.length : Math.floor(((k + 1) * sParts.length) / kCount);
              const tStart = Math.floor((k * tParts.length) / kCount);
              const tEnd = k === kCount - 1 ? tParts.length : Math.floor(((k + 1) * tParts.length) / kCount);
              const hb = distinctHints[k].bbox;
              tileBlocks.push(
                Object.assign({}, item, {
                  s: (sParts.slice(sStart, Math.max(sStart + 1, sEnd)).join(" ") || item.s).trim(),
                  t: tParts.slice(tStart, Math.max(tStart + 1, tEnd)).join(" ").trim(),
                  y1: hb[0],
                  x1: hb[1],
                  y2: hb[2],
                  x2: hb[3]
                })
              );
            }
            continue;
          }
        }
      }
      tileBlocks.push(item);
    }

    const allRawTileBboxes = tileBlocks.map((tb) =>
      tb && tb.y1 != null ? [Number(tb.y1), Number(tb.x1), Number(tb.y2), Number(tb.x2)] : null
    );
    const mappedTileBlocks = [];

    for (let i = 0; i < tileBlocks.length; i++) {
      const item = tileBlocks[i];
      const sourceText = String(item.s || "").trim();
      const translatedText = String(item.t || "").trim();
      if (!sourceText || !translatedText) continue;
      if (!MangaUtils.shouldTranslateOcrText(sourceText, sourceLang)) continue;

      const rawBlockType = String(item.type || "dialogue").toLowerCase();
      const rawBoxType = String(item.boxType || "").toLowerCase();
      if (rawBoxType === "skip" || rawBlockType === "skip") continue;

      const rawTileBbox = [item.y1, item.x1, item.y2, item.x2];
      let finalTileBbox = rawTileBbox;
      let snapRes = null;
      let isSolidBubble = false;
      let isDarkBubble = false;
      let inBubble = rawBlockType === "dialogue";
      let bubbleBboxFull;
      let bgColor;
      let safeAreaLocked = false;

      if (
        isComicVisionFirst &&
        enc.tileRgba &&
        enc.tileW > 16 &&
        enc.tileH > 16 &&
        typeof MangaUtils.snapBoxToBubbleByCenter === "function"
      ) {
        const neighborBboxes = allRawTileBboxes.filter((nb, idx) => idx !== i && Array.isArray(nb));
        snapRes = MangaUtils.snapBoxToBubbleByCenter(enc.tileRgba, enc.tileW, enc.tileH, rawTileBbox, {
          neighborBboxes
        });
        isDarkBubble = Boolean(snapRes && snapRes.isDarkBubble);
        if (snapRes && snapRes.isSolidBubble) {
          isSolidBubble = true;
          inBubble = true;
          finalTileBbox = Array.isArray(snapRes.safeBbox) ? snapRes.safeBbox : rawTileBbox;
          bubbleBboxFull = MangaUtils.remapTileBboxToFull(snapRes.bubbleBbox, tile, fullHeight).bbox;
          const mBg = snapRes.medianBgColor;
          bgColor = `rgb(${mBg.r}, ${mBg.g}, ${mBg.b})`;
          safeAreaLocked = true;
        } else {
          // Complex artwork / unboxed text: never wipe artwork, lock bbox so it does not expand
          inBubble = false;
          safeAreaLocked = true;
        }
      }

      const boxType = MangaUtils.normalizeComicBoxType(item.boxType, rawBlockType, imageSceneMode, {
        sourceText,
        translatedText,
        inBubble,
        isDarkBubble
      });
      if (boxType === "skip") continue;
      if (boxType === "sfx" && !isSolidBubble) {
        // Unboxed pure SFX on artwork: do not wipe canvas
        inBubble = false;
      }
      const blockType =
        boxType === "sfx"
          ? "sfx"
          : boxType === "narration"
          ? "narration"
          : "dialogue";

      const remapped = MangaUtils.remapTileBboxToFull(
        finalTileBbox,
        tile,
        fullHeight
      );

      const l2AnchorCenter = {
        x: (((rawTileBbox[1] + rawTileBbox[3]) * 0.5) / 1000) * enc.tileW,
        y: (((rawTileBbox[0] + rawTileBbox[2]) * 0.5) / 1000) * enc.tileH
      };
      const l2MaskContourPx =
        isSolidBubble && snapRes && typeof MangaUtils.extractMaskContourPolygon === "function"
          ? MangaUtils.extractMaskContourPolygon(snapRes.mask, snapRes.width, snapRes.height, snapRes.offsetX, snapRes.offsetY)
          : null;
      const blockObj = {
        id: `l2-${Date.now()}-${tIdx}-${i}`,
        order: Number.isFinite(Number(item.order)) ? tIdx * 100 + Number(item.order) : tIdx * 100 + i + 1,
        blockType,
        boxType,
        imageSceneMode,
        sourceText,
        translatedText,
        detectedLang: String(item.l || "AUTO").toUpperCase().slice(0, 6),
        bbox: remapped.bbox,
        edgeMarginScore: remapped.edgeMarginScore,
        lineCount: Math.max(1, Math.min(20, Math.round(Number(item.lc) || 1))),
        inBubble,
        bubbleBbox: bubbleBboxFull,
        isSolidBubble,
        isDarkBubble,
        bgColor,
        lockedRegion: safeAreaLocked,
        _safeAreaLocked: safeAreaLocked,
        _tileIdx: tIdx,
        _ocrLineBoxesFull: [MangaUtils.remapTileBboxToFull(rawTileBbox, tile, fullHeight).bbox],
        _snap: isSolidBubble && snapRes ? {
          mask: snapRes.mask,
          dist: snapRes.wipeDist || snapRes.dist,
          width: snapRes.width,
          height: snapRes.height,
          offsetX: snapRes.offsetX,
          offsetY: snapRes.offsetY,
          medianBgColor: snapRes.medianBgColor,
          maskContourPx: l2MaskContourPx,
          anchorCenter: l2AnchorCenter,
          tileW: enc.tileW,
          tileH: enc.tileH
        } : undefined,
        layer: 2,
        fromCache: false
      };
      mappedTileBlocks.push(blockObj);
    }

    vlTrace("IMG:5-LAYER2-VISION:OK", { tile: tIdx + 1, model: usedModel, blocks: mappedTileBlocks.length });
    completedTiles++;
    notifyImageProgress(tabId, imgUrl, completedTiles, tiles.length, "ai");
    const snappedBlocks = skipBubblePreDetect
      ? mappedTileBlocks
      : snapVisionBlocksToBubbles(mappedTileBlocks, resolvedBubbles, l1RefBlocks);
    return { mappedTileBlocks: snappedBlocks, sceneSummary, glossaryHints };
  };

  const visionFallbackErrors = [];
  const debugStats = {
    imageSceneMode,
    useLayer2AI,
    tiles: tiles.length,
    detectedBubbles: 0,
    rawOcrLines: 0,
    l1Blocks: 0,
    skippedBlocks: 0,
    visionCollageRegions: 0,
    visionTileCalled: 0,
    finalBlocks: 0,
    layer2Error: ""
  };

  try {
    const tileFallbackBatches = new Map();
    const perTileInfo = tiles.map(() => ({
      visibleCount: 0,
      detectedBubbleCount: 0,
      lowConfCount: 0,
      bubbles: []
    }));
    const tilesNeedingFullVision = new Set();
    const rescuedAll = [];
    const rescuedPerTile = new Set();

    if (isComicVisionFirst) {
      // Vision-First architecture for comic + Layer 2 AI (1 Vision API call per tile, zero Offline OCR)
      for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
        if (isPipelineOverBudget()) {
          vlTrace("IMG:PIPELINE:DEADLINE", { phase: "vision-first", completed: tIdx, total: tiles.length });
          break;
        }
        const tile = tiles[tIdx];
        try {
          debugStats.visionTileCalled++;
          const res = await runVisionFallbackForTile(tIdx, runningContext, null, null, null, null, true);
          const vBlocks = res && Array.isArray(res.mappedTileBlocks) ? res.mappedTileBlocks : [];
          if (res && res.sceneSummary) lastSceneSummary = res.sceneSummary;
          if (res && Array.isArray(res.glossaryHints) && res.glossaryHints.length > 0) {
            allGlossaryHints = allGlossaryHints.concat(res.glossaryHints);
          }
          for (let k = 0; k < vBlocks.length; k++) {
            vBlocks[k]._tileIdx = tIdx;
            rawCollected.push(vBlocks[k]);
          }
          if (tiles.length > 1 && vBlocks.length > 0) {
            runningContext = MangaUtils.updateChapterContext(
              runningContext,
              pageUrl,
              vBlocks,
              lastSceneSummary,
              allGlossaryHints
            );
          }
        } catch (visionErr) {
          const errMsg = visionErr instanceof Error ? visionErr.message : String(visionErr);
          visionFallbackErrors.push(errMsg);
          if (!debugStats.layer2Error) debugStats.layer2Error = errMsg;
          vlTraceError("IMG:VISION-FIRST:FALLBACK-L1", { tile: tIdx + 1, error: errMsg });
          console.warn(`[VietLens][IMG:VISION-FIRST] Tile ${tIdx + 1} lỗi Vision API, fallback về Lớp 1 Offline:`, errMsg);
          fallbackFromLayer2 = true;

          // Automatic fallback to Layer 1 Offline OCR on this tile
          const { tileBase64, tileMime, tileRgba, tileW, tileH } = await encodeTileForPipeline(
            bitmap,
            tile,
            fallbackBase64,
            mimeType,
            true
          );
          const layer1Res = await runOfflineOcrOnTile(
            tileBase64,
            tileMime,
            tileRgba,
            tileW,
            tileH,
            sourceLang,
            glossary,
            resolvedReadingMode,
            imageSceneMode,
            false,
            settings && settings.googleCloudVisionApiKey,
            resolvedOfflineMtEngine
          );
          if (layer1Res.ocrEngine !== "none") {
            anyOfflineOcrAvailable = true;
            ocrEngineUsed = layer1Res.ocrEngine;
          }
          if (layer1Res.missingZhPack) anyMissingZhPack = true;
          if (Array.isArray(layer1Res.ocrErrors) && layer1Res.ocrErrors.length > 0) {
            collectedOcrErrors = collectedOcrErrors.concat(layer1Res.ocrErrors);
          }
          const mappedTileBlocks = mapLayer1BlocksForTile(layer1Res || { blocks: [] }, tile, tIdx, {
            tileRgba,
            tileW,
            tileH
          });
          for (let i = 0; i < mappedTileBlocks.length; i++) {
            rawCollected.push(mappedTileBlocks[i]);
          }
          debugStats.detectedBubbles += Number(layer1Res.detectedBubbleCount) || 0;
          debugStats.rawOcrLines += Number(layer1Res.rawOcrLineCount) || 0;
          debugStats.skippedBlocks += Number(layer1Res.skippedCount) || 0;
          debugStats.l1Blocks += mappedTileBlocks.filter((b) => b.boxType !== "skip" && b.boxType !== "sfx").length;
          completedTiles++;
          notifyImageProgress(tabId, imgUrl, completedTiles, tiles.length, "ocr");
        }
      }

      if (fallbackFromLayer2 && !anyOfflineOcrAvailable && rawCollected.length === 0) {
        const diag = collectedOcrErrors.length > 0 ? ` (${collectedOcrErrors.slice(0, 2).join(" | ")})` : "";
        const err = new Error(
          `Vision AI lỗi (${debugStats.layer2Error || "không phản hồi"}) và không có bộ OCR offline dự phòng${diag}.`
        );
        err.code = "VISION_AND_OFFLINE_FAILED";
        throw err;
      }
    } else {
      // Standard Offline OCR -> Layer 1 (and Layer 2 batch refine for ecommerce / Layer 1 fallback)
      for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
        if (isPipelineOverBudget()) {
          vlTrace("IMG:PIPELINE:DEADLINE", { phase: "offline-ocr", completed: tIdx, total: tiles.length });
          break;
        }
        const tile = tiles[tIdx];
        const { tileBase64, tileMime, tileRgba, tileW, tileH } = await encodeTileForPipeline(
          bitmap,
          tile,
          fallbackBase64,
          mimeType,
          true
        );
        const layer1Res = await runOfflineOcrOnTile(
          tileBase64,
          tileMime,
          tileRgba,
          tileW,
          tileH,
          sourceLang,
          glossary,
          resolvedReadingMode,
          imageSceneMode,
          useLayer2AI,
          settings && settings.googleCloudVisionApiKey,
          resolvedOfflineMtEngine
        );
        if (layer1Res.ocrEngine !== "none") {
          anyOfflineOcrAvailable = true;
          ocrEngineUsed = layer1Res.ocrEngine;
        }
        if (layer1Res.missingZhPack) anyMissingZhPack = true;
        if (Array.isArray(layer1Res.ocrErrors) && layer1Res.ocrErrors.length > 0) {
          collectedOcrErrors = collectedOcrErrors.concat(layer1Res.ocrErrors);
        }

        const mappedTileBlocks = mapLayer1BlocksForTile(layer1Res || { blocks: [] }, tile, tIdx, {
          tileRgba,
          tileW,
          tileH
        });
        let tileVisible = 0;
        for (let i = 0; i < mappedTileBlocks.length; i++) {
          rawCollected.push(mappedTileBlocks[i]);
          if (mappedTileBlocks[i].boxType !== "skip" && mappedTileBlocks[i].boxType !== "sfx") {
            tileVisible++;
          }
        }

        const dbCount = Number(layer1Res.detectedBubbleCount) || 0;
        const rawLineCount = Number(layer1Res.rawOcrLineCount) || 0;
        const skipCount = Number(layer1Res.skippedCount) || 0;
        const fallbackRegs = Array.isArray(layer1Res.visionFallbackRegions)
          ? layer1Res.visionFallbackRegions
          : [];

        debugStats.detectedBubbles += dbCount;
        debugStats.rawOcrLines += rawLineCount;
        debugStats.skippedBlocks += skipCount;
        debugStats.l1Blocks += tileVisible;

        const fullTileBubbles = Array.isArray(layer1Res.detectedBubbles)
          ? layer1Res.detectedBubbles.map((db) => ({
              bbox: MangaUtils.remapTileBboxToFull(db.bbox, tile, fullHeight).bbox,
              contour:
                Array.isArray(db.contour) && typeof MangaUtils.remapContourToFull === "function"
                  ? MangaUtils.remapContourToFull(db.contour, tile, fullHeight)
                  : undefined,
              boxType: db.boxType,
              isDark: Boolean(db.isDark)
            }))
          : [];

        perTileInfo[tIdx] = {
          visibleCount: tileVisible,
          detectedBubbleCount: dbCount,
          lowConfCount: fallbackRegs.length,
          bubbles: fullTileBubbles
        };

        if (useLayer2AI && imageSceneMode === "comic" && bitmap && fallbackRegs.length > 0) {
          tileFallbackBatches.set(tIdx, { tile, regions: fallbackRegs });
        }

        completedTiles++;
        notifyImageProgress(tabId, imgUrl, completedTiles, tiles.length, "ocr");
      }

      if (!useLayer2AI && !anyOfflineOcrAvailable) {
        const diag = collectedOcrErrors.length > 0 ? ` (${collectedOcrErrors.slice(0, 2).join(" | ")})` : "";
        const err = new Error(
          `Chưa phát hiện bộ OCR offline trên máy (WinOCR / TextDetector)${diag}. Hãy chạy VietLensExtension/win-ocr-host/install-win-ocr.bat để bật Windows OCR miễn phí, hoặc kích hoạt Pro + API Key để dùng AI Lớp 2.`
        );
        err.code = "NO_OFFLINE_OCR";
        throw err;
      }

      if (useLayer2AI && !anyOfflineOcrAvailable && rawCollected.length === 0) {
        for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
          tilesNeedingFullVision.add(tIdx);
        }
      }

      if (useLayer2AI && imageSceneMode === "comic" && tileFallbackBatches.size > 0 && tilesNeedingFullVision.size === 0) {
        for (const [tIdx, batch] of tileFallbackBatches.entries()) {
          if (isPipelineOverBudget()) {
            vlTrace("IMG:PIPELINE:DEADLINE", { phase: "collage", tile: tIdx + 1 });
            break;
          }
          try {
            debugStats.visionCollageRegions += batch.regions.length;
            notifyImageProgress(tabId, imgUrl, tIdx, tiles.length, "ai");
            const rescuedBlocks = await cropRegionsAndRecognizeWithVision(bitmap, batch.tile, batch.regions, {
              styleProfile,
              sourceLang,
              glossary,
              chapterContext: runningContext,
              readingMode: resolvedReadingMode,
              settings,
              fullHeight
            });
            const tileBubbles = (perTileInfo[tIdx] && perTileInfo[tIdx].bubbles) || [];
            const snappedRescued = snapVisionBlocksToBubbles(rescuedBlocks, tileBubbles, null);
            for (let r = 0; r < snappedRescued.length; r++) {
              if (snappedRescued[r]._model) usedModel = snappedRescued[r]._model;
              delete snappedRescued[r]._model;
              snappedRescued[r]._tileIdx = tIdx;
              rescuedAll.push(snappedRescued[r]);
              rescuedPerTile.add(tIdx);
            }
          } catch (cropErr) {
            const errMsg = cropErr instanceof Error ? cropErr.message : String(cropErr);
            console.warn("[VietLens][IMG:5-LAYER2-CROP-COLLAGE] Lỗi fallback vùng sót:", cropErr);
            visionFallbackErrors.push(errMsg);
            vlTraceError("IMG:5-LAYER2-CROP-COLLAGE:ERR", { error: errMsg });
          }
        }
      }

      if (useLayer2AI) {
        for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
          const info = perTileInfo[tIdx];
          if (info.visibleCount === 0 && !rescuedPerTile.has(tIdx)) {
            tilesNeedingFullVision.add(tIdx);
          }
        }
      }

      if (useLayer2AI && tilesNeedingFullVision.size > 0) {
        for (const tIdx of tilesNeedingFullVision) {
          if (isPipelineOverBudget()) {
            vlTrace("IMG:PIPELINE:DEADLINE", { phase: "vision-fallback", tile: tIdx + 1 });
            break;
          }
          const l1OnTile = rawCollected.filter((b) => b && b._tileIdx === tIdx && b.boxType !== "skip");
          try {
            debugStats.visionTileCalled++;
            const tileBubbles = (perTileInfo[tIdx] && perTileInfo[tIdx].bubbles) || [];
            const res = await runVisionFallbackForTile(tIdx, runningContext, null, null, tileBubbles, l1OnTile, false);
            const vBlocks = (res && Array.isArray(res.mappedTileBlocks) ? res.mappedTileBlocks : []).map((vb) =>
              Object.assign({}, vb, { _tileIdx: tIdx })
            );
            if (res && res.sceneSummary) lastSceneSummary = res.sceneSummary;
            if (res && Array.isArray(res.glossaryHints) && res.glossaryHints.length > 0) {
              allGlossaryHints = allGlossaryHints.concat(res.glossaryHints);
            }

            const tooFewBlocks =
              (l1OnTile.length > 0 && vBlocks.length === 0) ||
              (l1OnTile.length >= 2 && vBlocks.length < Math.ceil(l1OnTile.length * 0.5));
            if (tooFewBlocks) {
              const msg = `Tile ${tIdx + 1}: Vision trả ${vBlocks.length}/${l1OnTile.length} block (<50%), giữ nguyên Lớp 1.`;
              visionFallbackErrors.push(msg);
              if (!debugStats.layer2Error) debugStats.layer2Error = msg;
              fallbackFromLayer2 = true;
            } else if (vBlocks.length > 0) {
              for (let i = rawCollected.length - 1; i >= 0; i--) {
                if (rawCollected[i] && rawCollected[i]._tileIdx === tIdx) {
                  rawCollected.splice(i, 1);
                }
              }
              for (let k = 0; k < vBlocks.length; k++) {
                rawCollected.push(vBlocks[k]);
              }
              if (tiles.length > 1) {
                runningContext = MangaUtils.updateChapterContext(
                  runningContext,
                  pageUrl,
                  vBlocks,
                  lastSceneSummary,
                  allGlossaryHints
                );
              }
            }
          } catch (tileVisErr) {
            const errMsg = tileVisErr instanceof Error ? tileVisErr.message : String(tileVisErr);
            visionFallbackErrors.push(errMsg);
            if (!debugStats.layer2Error) debugStats.layer2Error = errMsg;
            vlTraceError("IMG:5-LAYER2-VISION:TILE-ERR", { tile: tIdx + 1, error: errMsg });
            if (l1OnTile.length > 0) {
              fallbackFromLayer2 = true;
            }
          }
        }
      }

      if (rescuedAll.length > 0) {
        for (let i = rawCollected.length - 1; i >= 0; i--) {
          const l1b = rawCollected[i];
          if (!l1b || !l1b._isRepetitiveBg) continue;
          const replaced = rescuedAll.some((rb) => {
            const ov = MangaUtils.computeBoxOverlapMetrics(l1b.bbox, rb.bbox);
            return ov.iou > 0.1 || ov.containment >= 0.25;
          });
          if (replaced) rawCollected.splice(i, 1);
        }
        for (let r = 0; r < rescuedAll.length; r++) {
          rawCollected.push(rescuedAll[r]);
        }
      }
    }

    if (isPipelineOverBudget() && rawCollected.length === 0) {
      const err = new Error(
        "Dịch ảnh quá thời gian cho phép (85 giây). Hãy thử lại, cài install-win-ocr.bat để tăng tốc OCR offline, hoặc chuyển bộ dịch offline sang Từ điển thuần (dict)."
      );
      err.code = "IMAGE_PIPELINE_TIMEOUT";
      throw err;
    }

    // Collapse repeated non-bubble background garbage blocks so we never draw multiple white boxes
    const collapsedRaw = [];
    const seenRepetitiveBg = [];
    for (let i = 0; i < rawCollected.length; i++) {
      const blk = rawCollected[i];
      if (!blk) continue;
      if (blk._isRepetitiveBg) {
        if (!includeSfx) continue;
        const normTr = MangaUtils.stripVietnameseDiacritics(blk.translatedText || "").toLowerCase().trim();
        const already = seenRepetitiveBg.some((prev) => {
          const prevNorm = MangaUtils.stripVietnameseDiacritics(prev.translatedText || "").toLowerCase().trim();
          const cyDiff = Math.abs((prev.bbox[0] + prev.bbox[2]) / 2 - (blk.bbox[0] + blk.bbox[2]) / 2);
          return prevNorm === normTr && cyDiff < 280;
        });
        if (already) continue;
        seenRepetitiveBg.push(blk);
      }
      delete blk._isRepetitiveBg;
      collapsedRaw.push(blk);
    }
    rawCollected.length = 0;
    for (let i = 0; i < collapsedRaw.length; i++) rawCollected.push(collapsedRaw[i]);

    // Deduplicate overlap blocks between adjacent tiles ONLY (never merge adjacent bubbles on the same tile in Vision-First)
    let blocks = MangaUtils.deduplicateTiledBlocks(rawCollected, { onlyCrossTile: isComicVisionFirst });
    if (!isComicVisionFirst) {
      blocks = MangaUtils.mergeOverlappingAndAdjacentBoxes(blocks, {
        iouThreshold: 0.3,
        containmentThreshold: 0.6,
        mergeAdjacentSameRow: true
      });
    } else if (blocks.some((b) => b && b.layer !== 2)) {
      const v2Blocks = blocks.filter((b) => b && b.layer === 2);
      const l1FallbackBlocks = MangaUtils.mergeOverlappingAndAdjacentBoxes(
        blocks.filter((b) => b && b.layer !== 2),
        { iouThreshold: 0.3, containmentThreshold: 0.6, mergeAdjacentSameRow: true }
      );
      blocks = v2Blocks.concat(l1FallbackBlocks);
    }
    // Filter SFX when user keeps SFX disabled
    blocks = MangaUtils.filterBlocksBySfx(blocks, includeSfx);
    // Sort in comic reading order
    blocks = MangaUtils.normalizeReadingOrder(blocks, sourceLang);

    // Assign page-wide unique integer IDs (0..N-1) immediately after merge/sort so Layer 1 & Layer 2 share 1:1 IDs
    if (imageSceneMode === "comic") {
      blocks = blocks.map((b, idx) =>
        Object.assign({}, b, {
          id: idx,
          order: idx + 1,
          jp_text: b.jp_text != null ? b.jp_text : b.sourceText || "",
          raw_vi_text: b.raw_vi_text != null ? b.raw_vi_text : b.translatedText || "",
          final_vi_text: b.final_vi_text != null ? b.final_vi_text : b.translatedText || "",
          text_bbox: Array.isArray(b.text_bbox) ? b.text_bbox.slice() : Array.isArray(b.bbox) ? b.bbox.slice() : [0, 0, 0, 0],
          bubble_bbox: Array.isArray(b.bubble_bbox)
            ? b.bubble_bbox.slice()
            : Array.isArray(b.bubbleBbox)
            ? b.bubbleBbox.slice()
            : null,
          polished_from_api: Boolean(b.polished_from_api)
        })
      );
    }

    // Finalize geometry + adaptive colors BEFORE Layer 2 text refinement so Layer 2 boxes align 100% with Layer 1
    let layer1FinalBlocks = [];
    if (blocks.length > 0) {
      blocks = finalizeBlocksGeometryAndColors(blocks, bitmap, fullWidth, fullHeight, adaptiveBubbleColors);
      layer1FinalBlocks = cloneBlocksArray(blocks.filter((b) => b.layer !== 2));
      for (let i = 0; i < layer1FinalBlocks.length; i++) {
        delete layer1FinalBlocks[i]._snap;
        delete layer1FinalBlocks[i]._tileIdx;
        delete layer1FinalBlocks[i]._safeAreaLocked;
      }
    }

    // Build per-tile Selective Ink Wipe + Telea FMM overlays for ALL comic pages
    // (both Layer 1 Offline AND Layer 2 Vision-First — fixes Layer 1 drawing hard white rectangles over panel borders!)
    const inpaintStart = Date.now();
    const cleanOverlays =
      imageSceneMode === "comic" && blocks.length > 0
        ? await buildCleanOverlaysForTiles(bitmap, tiles, blocks, fullWidth, fullHeight)
        : [];
    if (imageSceneMode === "comic" && blocks.length > 0) {
      console.info(
        `[VietLens][PERF] inpaint/mask: ${Date.now() - inpaintStart}ms, tiles=${tiles.length}, blocks=${blocks.length}, overlays=${cleanOverlays.length}`
      );
    }
    for (let i = 0; i < blocks.length; i++) {
      delete blocks[i]._snap;
      delete blocks[i]._tileIdx;
      delete blocks[i]._safeAreaLocked;
    }

    // 3) Layer 2 AI batch refinement / polish on remaining Layer 1 boxes
    let polishDebugRaw = null;
    if (useLayer2AI && !isComicVisionFirst) {
      if (blocks.length > 0) {
        const l1NeedRefine = blocks.filter((b) => b.layer !== 2);
        if (l1NeedRefine.length > 0) {
          const preRefineBlocks = cloneBlocksArray(blocks);
          const preValidCount = preRefineBlocks.filter((b) => b && b.boxType !== "skip").length;
          try {
            notifyImageProgress(tabId, imgUrl, tiles.length, tiles.length, "ai");
            vlTrace("IMG:5-LAYER2-BATCH:START", {
              totalBoxes: l1NeedRefine.length,
              sample: l1NeedRefine.slice(0, 3).map((b) => ({ id: b.id, s: b.sourceText, l1: b.translatedText }))
            });
            const refined = await refineImageBoxesWithLayer2AI(l1NeedRefine, {
              styleProfile,
              readingMode: resolvedReadingMode,
              imageSceneMode,
              sourceLang,
              glossary,
              chapterContext: runningContext,
              tabId,
              pageUrl,
              settings
            });
            if (refined.polishDebugRaw) {
              polishDebugRaw = refined.polishDebugRaw;
            }
            const refinedMap = new Map(refined.blocks.map((rb) => [rb.id, rb]));
            const candidateBlocks = MangaUtils.filterBlocksBySfx(
              blocks.map((b) => refinedMap.get(b.id) || b),
              includeSfx
            );
            const postValidCount = candidateBlocks.filter((b) => b && b.boxType !== "skip").length;

            if (preValidCount >= 2 && postValidCount < Math.ceil(preValidCount * 0.5)) {
              const msg = `Layer 2 refine giảm còn ${postValidCount}/${preValidCount} block (<50%), giữ nguyên Lớp 1.`;
              debugStats.layer2Error = debugStats.layer2Error || msg;
              blocks = preRefineBlocks;
              fallbackFromLayer2 = true;
              layerUsed = blocks.some((b) => b.layer === 2) ? 2 : 1;
            } else {
              blocks = candidateBlocks;
              if (refined.model) usedModel = refined.model;
              if (refined.sceneSummary) lastSceneSummary = refined.sceneSummary;
              layerUsed = blocks.some((b) => b.polished_from_api || b.layer === 2) ? 2 : 1;
              if (refined.fellBack) fallbackFromLayer2 = true;
              vlTrace("IMG:5-LAYER2-BATCH:OK", { model: usedModel, boxes: blocks.length });
            }
          } catch (batchErr) {
            const errMsg = batchErr instanceof Error ? batchErr.message : String(batchErr);
            if (!debugStats.layer2Error) debugStats.layer2Error = errMsg;
            polishDebugRaw = {
              sentPayload: "",
              rawResponse: errMsg,
              providerUsed: "error",
              errors: [errMsg]
            };
            vlTraceError("IMG:5-LAYER2-BATCH:FALLBACK-TO-L1", { error: errMsg });
            blocks = preRefineBlocks;
            fallbackFromLayer2 = true;
            layerUsed = blocks.some((b) => b.layer === 2) ? 2 : 1;
          }
        } else {
          layerUsed = 2;
        }
      } else if (visionFallbackErrors.length > 0 && !debugStats.layer2Error) {
        debugStats.layer2Error = visionFallbackErrors[0];
      }
    }

    if (isComicVisionFirst && fallbackFromLayer2 && !blocks.some((b) => b.layer === 2)) {
      layerUsed = 1;
    }

    debugStats.finalBlocks = blocks.length;
    if (visionFallbackErrors.length > 0 && !debugStats.layer2Error) {
      debugStats.layer2Error = visionFallbackErrors.join(" | ");
    }

    const debugArtifacts =
      settings && settings.debugMangaPipeline === true && imageSceneMode === "comic"
        ? await buildMangaDebugArtifacts(bitmap, blocks, fullWidth, fullHeight, polishDebugRaw)
        : null;

    const nextContext = MangaUtils.updateChapterContext(
      chapterContext,
      pageUrl,
      blocks,
      lastSceneSummary,
      allGlossaryHints
    );

    const ocrWarning = collectedOcrErrors.length > 0 ? collectedOcrErrors.join(" | ") : "";
    console.info("[VietLens][OCR] final blocks:", {
      finalBlocks: blocks.length,
      cleanOverlays: cleanOverlays.length,
      ocrEngine: ocrEngineUsed,
      layer: layerUsed,
      ocrWarning: ocrWarning || undefined
    });

    vlTrace("IMG:PIPELINE:DONE", Object.assign({
      layer: layerUsed,
      fallbackFromLayer2,
      cleanOverlays: cleanOverlays.length,
      ocrEngine: ocrEngineUsed,
      model: usedModel || ocrEngineUsed,
      ocrWarning: ocrWarning || undefined
    }, debugStats));

    return {
      blocks,
      cleanOverlays,
      layer1Blocks: layer1FinalBlocks,
      tileCount: tiles.length,
      model: usedModel || ocrEngineUsed,
      layer: layerUsed,
      fallbackFromLayer2,
      visionFallbackError: visionFallbackErrors.length > 0 ? visionFallbackErrors.join(" | ") : "",
      ocrWarning,
      debugStats,
      debugArtifacts,
      missingZhPack: anyMissingZhPack,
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
  const provider = String((settings && settings.aiProvider) || "gemini").toLowerCase();
  if (provider === "openai-compatible") {
    return Boolean(
      settings.openaiBaseUrl &&
        settings.openaiBaseUrl.trim() &&
        settings.openaiApiKey &&
        settings.openaiApiKey.trim() &&
        settings.openaiModel &&
        settings.openaiModel.trim()
    );
  }
  if (provider === "claude" || provider === "anthropic") {
    return Boolean(settings.claudeApiKey && settings.claudeApiKey.trim());
  }
  if (provider === "local" || provider === "local-llm") {
    return Boolean(settings.localLlmBaseUrl && settings.localLlmBaseUrl.trim());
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
  const readingMode = normalizeReadingMode(payload.readingMode, settings);
  const offlineMtEngine = normalizeOfflineMtEngine(payload.offlineMtEngine, settings);
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const texts = Array.isArray(payload.texts) ? payload.texts : [];

  const isPro = hasValidProLicense(settings);
  const hasAI = hasConfiguredAI(settings);
  const useLayer2AI = isPro && hasAI && styleProfile !== "vietphrase";
  const engineTag = useLayer2AI
    ? `layer2:${settings.aiProvider}:${settings.aiQuality}`
    : `layer1:${offlineMtEngine}`;

  if (texts.length === 0) {
    return { ok: true, translations: [], cacheHits: 0, engine: engineTag, layer: useLayer2AI ? 2 : 1 };
  }

  const glossSig = glossary.length > 0 ? glossary.map((g) => `${g.source}=${g.target}`).join(";") : "";
  const results = new Array(texts.length).fill("");
  const uncachedTexts = [];
  const uncachedIdx = [];
  let cacheHits = 0;

  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] || "").trim();
    const key = `${engineTag}|${styleProfile}|${readingMode}|${sourceLang}|${glossSig}|${t}`;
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
      const layer1 = await translateLayer1Offline(uncachedTexts, sourceLang, glossary, { readingMode, offlineMtEngine });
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
            layer1.translations,
            readingMode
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
        const key = `${engineTag}|${styleProfile}|${readingMode}|${sourceLang}|${glossSig}|${src}`;
        setLru(TEXT_CACHE, key, tr, TEXT_CACHE_MAX);
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Không dịch được trang lúc này."
      };
    }
  }

  return { ok: true, translations: results, cacheHits, engine: engineTag, layer: actualLayer, readingMode };
}

let cachedAvailableComicFonts = null;
async function getAvailableComicFonts() {
  if (cachedAvailableComicFonts) return cachedAvailableComicFonts;
  const pickFirstValid = async (paths) => {
    for (let i = 0; i < paths.length; i++) {
      try {
        const resp = await fetch(chrome.runtime.getURL(paths[i]));
        if (!resp || !resp.ok) continue;
        const buf = await resp.arrayBuffer();
        if (buf && buf.byteLength >= 64) return paths[i];
      } catch {
        // Ignore missing optional font
      }
    }
    return false;
  };
  const [normal, scream] = await Promise.all([
    pickFirstValid(["fonts/comic-normal.woff2", "fonts/comic-normal.woff"]),
    pickFirstValid(["fonts/comic-scream.woff2", "fonts/comic-scream.woff"])
  ]);
  cachedAvailableComicFonts = { normal, scream };
  return cachedAvailableComicFonts;
}

async function buildMangaDebugArtifacts(bitmap, blocks, fullWidth, fullHeight, polishDebugRaw) {
  const list = Array.isArray(blocks) ? blocks : [];
  const debugMap = list.map((b, idx) => ({
    id: b && b.id != null ? b.id : idx,
    text_bbox: Array.isArray(b && b.text_bbox) ? b.text_bbox : Array.isArray(b && b.bbox) ? b.bbox : null,
    bubble_bbox: Array.isArray(b && b.bubble_bbox) ? b.bubble_bbox : Array.isArray(b && b.bubbleBbox) ? b.bubbleBbox : null,
    jp_text: String((b && (b.jp_text != null ? b.jp_text : b.sourceText)) || ""),
    raw_vi_text: String((b && (b.raw_vi_text != null ? b.raw_vi_text : b.translatedText)) || ""),
    final_vi_text: String((b && (b.final_vi_text != null ? b.final_vi_text : b.translatedText)) || ""),
    font_size: b && b.font_size != null ? Number(b.font_size) : null,
    render_branch: (b && b.render_branch) || "",
    polished_from_api: Boolean(b && b.polished_from_api)
  }));

  const rawLines = [];
  if (polishDebugRaw) {
    rawLines.push("=== PROVIDER ===");
    rawLines.push(String(polishDebugRaw.providerUsed || "none"));
    if (Array.isArray(polishDebugRaw.errors) && polishDebugRaw.errors.length > 0) {
      rawLines.push("=== VALIDATION ERRORS ===");
      rawLines.push(polishDebugRaw.errors.join("\n"));
    }
    rawLines.push("=== SENT PAYLOAD ===");
    rawLines.push(String(polishDebugRaw.sentPayload || ""));
    rawLines.push("=== RAW RESPONSE ===");
    rawLines.push(String(polishDebugRaw.rawResponse || ""));
  } else {
    rawLines.push("(Layer 2 API polish was disabled for this page.)");
  }

  let overlayDataUrl = "";
  try {
    if (bitmap && typeof OffscreenCanvas !== "undefined" && fullWidth > 0 && fullHeight > 0) {
      const maxDim = 1400;
      const scale = Math.max(fullWidth, fullHeight) > maxDim ? maxDim / Math.max(fullWidth, fullHeight) : 1;
      const cw = Math.max(1, Math.round(fullWidth * scale));
      const ch = Math.max(1, Math.round(fullHeight * scale));
      const canvas = new OffscreenCanvas(cw, ch);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, cw, ch);
        const toPx = (bb) => ({
          y1: (bb[0] / 1000) * ch,
          x1: (bb[1] / 1000) * cw,
          y2: (bb[2] / 1000) * ch,
          x2: (bb[3] / 1000) * cw
        });
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (!b) continue;
          const idLabel = String(b.id != null ? b.id : i);
          const contour = (b.mask && Array.isArray(b.mask.contour) && b.mask.contour) || (Array.isArray(b.bubbleContour) ? b.bubbleContour : null);
          if (contour && contour.length >= 3) {
            ctx.beginPath();
            ctx.moveTo((contour[0][1] / 1000) * cw, (contour[0][0] / 1000) * ch);
            for (let p = 1; p < contour.length; p++) {
              ctx.lineTo((contour[p][1] / 1000) * cw, (contour[p][0] / 1000) * ch);
            }
            ctx.closePath();
            ctx.fillStyle = "rgba(6, 182, 212, 0.16)";
            ctx.fill();
            ctx.strokeStyle = "rgba(6, 182, 212, 0.9)";
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          const bubbleBb = Array.isArray(b.bubble_bbox) ? b.bubble_bbox : Array.isArray(b.bubbleBbox) ? b.bubbleBbox : null;
          if (bubbleBb && bubbleBb.length >= 4) {
            const p = toPx(bubbleBb);
            ctx.strokeStyle = "rgba(34, 197, 94, 0.95)";
            ctx.lineWidth = 2;
            ctx.strokeRect(p.x1, p.y1, p.x2 - p.x1, p.y2 - p.y1);
          }
          const textBb = Array.isArray(b.text_bbox) ? b.text_bbox : Array.isArray(b.bbox) ? b.bbox : null;
          if (textBb && textBb.length >= 4) {
            const p = toPx(textBb);
            ctx.strokeStyle = "rgba(59, 130, 246, 0.95)";
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(p.x1, p.y1, p.x2 - p.x1, p.y2 - p.y1);
            ctx.setLineDash([]);
            ctx.fillStyle = "rgba(220, 38, 38, 0.92)";
            ctx.fillRect(p.x1, Math.max(0, p.y1 - 18), Math.max(22, idLabel.length * 10 + 10), 18);
            ctx.fillStyle = "#ffffff";
            ctx.font = "bold 12px monospace";
            ctx.fillText(idLabel, p.x1 + 5, Math.max(13, p.y1 - 4));
          }
        }
        const blob = await canvas.convertToBlob({ type: "image/png" });
        const b64 = await blobToBase64(blob);
        overlayDataUrl = `data:image/png;base64,${b64}`;
      }
    }
  } catch {
    overlayDataUrl = "";
  }

  return {
    "01_detect_overlay.png": overlayDataUrl,
    "02_debug_map.json": JSON.stringify(debugMap, null, 2),
    "03_polish_raw.txt": rawLines.join("\n")
  };
}

async function handleTranslateImage(payload, sender) {
  await hydrateTranslationStateOnce();
  const settings = await getSettings();
  const isPro = hasValidProLicense(settings);
  const hasAI = hasConfiguredAI(settings);
  const styleProfile = payload.styleProfile || settings.styleProfile;
  const readingMode = normalizeReadingMode(payload.readingMode, settings);
  const offlineMtEngine = normalizeOfflineMtEngine(payload.offlineMtEngine, settings);
  const imageMode = payload.imageMode || settings.imageMode || "auto";
  const sourceLang = payload.sourceLang || settings.sourceLang;
  // Unified 2-layer toggle: respect styleProfile ("vietphrase" = Layer 1 Offline only) identically for text and images
  const useLayer2AI = isPro && hasAI && styleProfile !== "vietphrase";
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
  const imageSceneMode = MangaUtils.resolveImageSceneMode(imageMode, pageUrl, sourceLang, readingMode);
  const tabId = sender && sender.tab && sender.tab.id ? sender.tab.id : 0;
  const forceRefresh = Boolean(payload.forceRefresh);
  const { scopeKey: rcScopeKey, storyKey: rcStoryKey } =
    TranslationPipeline.deriveStoryScopeKey(tabId, pageUrl);

  if (!imgUrl && !payload.imageBase64) {
    return { ok: false, error: "Không tìm thấy đường dẫn ảnh." };
  }

  const glossSig = TranslationPipeline.normalizeGlossaryEntries(glossary)
    .map((g) => `${g.source}=${g.target}${g.note ? `:${g.note}` : ""}`)
    .join(";");
  const tierSig = useLayer2AI ? `l2:${settings.aiProvider}:${settings.aiQuality}` : `l1:${offlineMtEngine}`;
  const urlHash = imgUrl
    ? TranslationPipeline.hashStringFnv1a(imgUrl)
    : TranslationPipeline.hashStringFnv1a(String(payload.imageBase64 || "").slice(0, 2048));
  const cacheKey = `ai:${useLayer2AI ? 1 : 0}|${tierSig}|scene:${imageSceneMode}|mode:${readingMode}|style:${styleProfile}|lang:${sourceLang}|sfx:${includeSfx ? 1 : 0}|${TranslationPipeline.hashStringFnv1a(glossSig)}|${urlHash}`;
  const layer1BaseKey = `l1base|${imageSceneMode}|${sourceLang}|sfx:${includeSfx}|${urlHash}`;
  const reuseLayer1Cache = Boolean(payload.reuseLayer1Cache);

  const cachedRaw = !forceRefresh && imgUrl ? IMAGE_CACHE.get(cacheKey) : undefined;
  if (cachedRaw !== undefined) {
    const quota = isPro ? null : await getFreeImageQuotaState();
    const cachedList = Array.isArray(cachedRaw) ? cachedRaw : (cachedRaw && Array.isArray(cachedRaw.blocks) ? cachedRaw.blocks : []);
    const cachedOverlays = cachedRaw && !Array.isArray(cachedRaw) && Array.isArray(cachedRaw.cleanOverlays) ? cachedRaw.cleanOverlays : [];
    const cachedBlocks = enforceBlocksContrastInvariant(cachedList, adaptiveBubbleColors);
    const availableFonts = await getAvailableComicFonts();
    return { ok: true, blocks: cachedBlocks, cleanOverlays: cachedOverlays, availableFonts, fromCache: true, layer: useLayer2AI ? 2 : 1, quota };
  }

  if (!forceRefresh) {
    return IMAGE_INFLIGHT.run(cacheKey, () =>
      handleTranslateImageUncached(payload, sender, {
        settings,
        isPro,
        hasAI,
        styleProfile,
        readingMode,
        offlineMtEngine,
        imageMode,
        sourceLang,
        useLayer2AI,
        glossary,
        includeSfx,
        adaptiveBubbleColors,
        chapterContextEnabled,
        imgUrl,
        pageUrl,
        imageSceneMode,
        tabId,
        forceRefresh,
        cacheKey,
        layer1BaseKey,
        reuseLayer1Cache,
        rcScopeKey,
        rcStoryKey
      })
    );
  }

  return handleTranslateImageUncached(payload, sender, {
    settings,
    isPro,
    hasAI,
    styleProfile,
    readingMode,
    offlineMtEngine,
    imageMode,
    sourceLang,
    useLayer2AI,
    glossary,
    includeSfx,
    adaptiveBubbleColors,
    chapterContextEnabled,
    imgUrl,
    pageUrl,
    imageSceneMode,
    tabId,
    forceRefresh,
    cacheKey,
    layer1BaseKey,
    reuseLayer1Cache,
    rcScopeKey,
    rcStoryKey
  });
}

async function handleTranslateImageUncached(payload, sender, ctx) {
  const {
    settings,
    isPro,
    styleProfile,
    readingMode,
    offlineMtEngine,
    imageMode,
    sourceLang,
    useLayer2AI,
    glossary,
    includeSfx,
    adaptiveBubbleColors,
    chapterContextEnabled,
    imgUrl,
    pageUrl,
    imageSceneMode,
    tabId,
    forceRefresh,
    cacheKey,
    layer1BaseKey,
    reuseLayer1Cache,
    rcScopeKey,
    rcStoryKey
  } = ctx;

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

  const existingContext =
    chapterContextEnabled && tabId ? TAB_CHAPTER_CONTEXT.get(tabId) || null : null;

  // Reuse Layer 1 OCR layout + original text (`sourceText`) from memory cache or content state
  // ONLY for Layer 1 offline or ecommerce mode (comic + Layer 2 AI always uses Vision-First).
  const canReuseLayer1 = (!forceRefresh || reuseLayer1Cache) && !(imageSceneMode === "comic" && useLayer2AI);
  let cachedBase = null;
  if (canReuseLayer1) {
    if (imgUrl && IMAGE_LAYER1_CACHE.has(layer1BaseKey)) {
      cachedBase = IMAGE_LAYER1_CACHE.get(layer1BaseKey);
    } else if (reuseLayer1Cache && Array.isArray(payload.baseBlocks) && payload.baseBlocks.length > 0) {
      const sanitized = sanitizeReusableBaseBlocks(payload.baseBlocks);
      if (sanitized.length > 0) {
        cachedBase = { blocks: sanitized, tileCount: 1, ocrEngine: "cached-base", missingZhPack: false };
      }
    }
  }

  if (cachedBase && Array.isArray(cachedBase.blocks) && cachedBase.blocks.length > 0) {
    const startedAt = Date.now();
    try {
      let baseBlocks = cloneBlocksArray(cachedBase.blocks);
      const sources = baseBlocks.map((b) => String(b.sourceText || "").trim());
      const l1 = await translateLayer1Offline(sources, sourceLang, glossary, {
        isOcr: true,
        readingMode,
        offlineMtEngine
      });
      baseBlocks = baseBlocks.map((b, idx) => {
        const nextVi = (l1.translations && l1.translations[idx]) || b.translatedText || b.sourceText;
        return Object.assign({}, b, {
          translatedText: nextVi,
          jp_text: b.jp_text != null ? b.jp_text : b.sourceText || "",
          raw_vi_text: nextVi,
          final_vi_text: nextVi,
          detectedLang: String((l1.langs && l1.langs[idx]) || b.detectedLang || "AUTO").toUpperCase(),
          polished_from_api: false,
          layer: 1
        });
      });

      const cachedOverlays = Array.isArray(cachedBase.cleanOverlays) ? cachedBase.cleanOverlays : [];
      if (imgUrl) {
        setLru(
          IMAGE_LAYER1_CACHE,
          layer1BaseKey,
          {
            blocks: cloneBlocksArray(baseBlocks),
            cleanOverlays: cachedOverlays,
            tileCount: cachedBase.tileCount || 1,
            ocrEngine: cachedBase.ocrEngine || "cached-base",
            missingZhPack: Boolean(cachedBase.missingZhPack)
          },
          IMAGE_LAYER1_CACHE_MAX
        );
      }

      let finalBlocks = baseBlocks;
      let layerUsed = 1;
      let fallbackFromLayer2 = false;
      let usedModel = cachedBase.ocrEngine || "offline";
      let sceneSummary = "";
      let layer2Error = "";

      if (useLayer2AI) {
        const preValidCount = baseBlocks.filter((b) => b && b.boxType !== "skip").length;
        try {
          notifyImageProgress(tabId, imgUrl, cachedBase.tileCount || 1, cachedBase.tileCount || 1, "ai");
          const refined = await refineImageBoxesWithLayer2AI(baseBlocks, {
            styleProfile,
            readingMode,
            imageSceneMode,
            sourceLang,
            glossary,
            chapterContext: existingContext,
            tabId,
            pageUrl,
            settings
          });
          const candidateBlocks = MangaUtils.filterBlocksBySfx(refined.blocks, includeSfx);
          const postValidCount = candidateBlocks.filter((b) => b && b.boxType !== "skip").length;
          if (preValidCount >= 2 && postValidCount < Math.ceil(preValidCount * 0.5)) {
            layer2Error = `Layer 2 cached refine giảm còn ${postValidCount}/${preValidCount} block (<50%), giữ Lớp 1.`;
            fallbackFromLayer2 = true;
            layerUsed = 1;
          } else {
            finalBlocks = candidateBlocks;
            if (refined.model) usedModel = refined.model;
            if (refined.sceneSummary) sceneSummary = refined.sceneSummary;
            layerUsed = finalBlocks.some((b) => b.polished_from_api || b.layer === 2) ? 2 : 1;
            if (refined.fellBack) fallbackFromLayer2 = true;
          }
        } catch (batchErr) {
          layer2Error = batchErr instanceof Error ? batchErr.message : String(batchErr);
          vlTraceError("IMG:5-LAYER2-BATCH:CACHED-FALLBACK-TO-L1", { error: layer2Error });
          fallbackFromLayer2 = true;
          layerUsed = 1;
        }
      }

      const nextContext = MangaUtils.updateChapterContext(
        existingContext,
        pageUrl,
        finalBlocks,
        sceneSummary,
        []
      );
      if (chapterContextEnabled && tabId && nextContext) {
        TAB_CHAPTER_CONTEXT.set(tabId, nextContext);
      }
      if (chapterContextEnabled && imageSceneMode === "comic" && finalBlocks.length > 0) {
        ROLLING_CONTEXT.pushPairs(
          rcScopeKey,
          finalBlocks
            .filter((b) => b && b.boxType !== "skip" && b.boxType !== "sfx" && b.sourceText && b.translatedText)
            .map((b) => ({ source: b.sourceText, target: b.translatedText })),
          rcStoryKey
        );
      }
      if (imgUrl && !fallbackFromLayer2) {
        IMAGE_CACHE.set(cacheKey, { blocks: finalBlocks, cleanOverlays: cachedOverlays });
        schedulePersistTranslationState();
      }

      let quota = null;
      if (!isPro) {
        quota = await consumeFreeImageQuota();
      }

      return {
        ok: true,
        blocks: finalBlocks,
        cleanOverlays: cachedOverlays,
        tileCount: cachedBase.tileCount || 1,
        model: usedModel,
        layer: layerUsed,
        fallbackFromLayer2,
        debugStats: {
          imageSceneMode,
          useLayer2AI,
          tiles: cachedBase.tileCount || 1,
          detectedBubbles: 0,
          rawOcrLines: baseBlocks.length,
          l1Blocks: baseBlocks.length,
          skippedBlocks: 0,
          visionCollageRegions: 0,
          visionTileCalled: 0,
          finalBlocks: finalBlocks.length,
          layer2Error
        },
        missingZhPack: Boolean(cachedBase.missingZhPack),
        ocrEngine: cachedBase.ocrEngine || "cached-base",
        quota,
        sceneSummary,
        contextLines: nextContext ? nextContext.recentLines.length : 0,
        fromCache: !useLayer2AI,
        reusedLayer1: true,
        latencyMs: Date.now() - startedAt
      };
    } catch (reuseErr) {
      vlTraceError("IMG:LAYER1-CACHE-REUSE-ERR", {
        error: reuseErr instanceof Error ? reuseErr.message : String(reuseErr)
      });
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
      vlTrace("IMG:1-FETCH:START", { imgUrl: imgUrl.slice(0, 140), pageUrl: pageUrl.slice(0, 100) });
      let fetched = await fetchBufferWithTimeout(imgUrl, { credentials: "include" }, 12000);
      if (!fetched.ok && (fetched.status === 401 || fetched.status === 403)) {
        const refHeader = /pximg\.net/i.test(imgUrl)
          ? "https://www.pixiv.net/"
          : pageUrl || undefined;
        fetched = await fetchBufferWithTimeout(
          imgUrl,
          { credentials: "omit", referrer: refHeader, referrerPolicy: "strict-origin-when-cross-origin" },
          12000
        );
      }
      if (!fetched.ok) {
        vlTraceError("IMG:1-FETCH:HTTP-ERROR", { status: fetched.status, imgUrl: imgUrl.slice(0, 140) });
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
      vlTrace("IMG:1-FETCH:OK", { bytes: fetched.buf.byteLength, mimeType });
    } catch (err) {
      vlTraceError("IMG:1-FETCH:ERROR", { error: err instanceof Error ? err.message : String(err) });
      return {
        ok: false,
        error:
          err && err.name === "AbortError"
            ? "Tải ảnh gốc quá thời gian (timeout)."
            : "Không thể tải dữ liệu ảnh từ trang web này."
      };
    }
  }

  try {
    const startedAt = Date.now();
    const result = await translateMangaImagePipeline(blob, fallbackBase64, mimeType, {
      styleProfile,
      readingMode,
      imageMode,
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
      useLayer2AI,
      offlineMtEngine
    });

    if (chapterContextEnabled && tabId && result.nextContext) {
      TAB_CHAPTER_CONTEXT.set(tabId, result.nextContext);
    }
    if (chapterContextEnabled && imageSceneMode === "comic" && Array.isArray(result.blocks) && result.blocks.length > 0) {
      ROLLING_CONTEXT.pushPairs(
        rcScopeKey,
        result.blocks
          .filter((b) => b && b.boxType !== "skip" && b.boxType !== "sfx" && b.sourceText && b.translatedText)
          .map((b) => ({ source: b.sourceText, target: b.translatedText })),
        rcStoryKey
      );
    }

    if (imgUrl && Array.isArray(result.layer1Blocks) && result.layer1Blocks.length > 0) {
      setLru(
        IMAGE_LAYER1_CACHE,
        layer1BaseKey,
        {
          blocks: result.layer1Blocks,
          cleanOverlays: Array.isArray(result.cleanOverlays) ? result.cleanOverlays : [],
          tileCount: result.tileCount,
          ocrEngine: result.ocrEngine,
          missingZhPack: Boolean(result.missingZhPack)
        },
        IMAGE_LAYER1_CACHE_MAX
      );
    }

    if (imgUrl && !result.fallbackFromLayer2) {
      IMAGE_CACHE.set(cacheKey, {
        blocks: result.blocks,
        cleanOverlays: Array.isArray(result.cleanOverlays) ? result.cleanOverlays : []
      });
      schedulePersistTranslationState();
    }

    let quota = null;
    if (!isPro) {
      quota = await consumeFreeImageQuota();
    }

    const availableFonts = await getAvailableComicFonts();
    return {
      ok: true,
      blocks: result.blocks,
      cleanOverlays: Array.isArray(result.cleanOverlays) ? result.cleanOverlays : [],
      availableFonts,
      tileCount: result.tileCount,
      model: result.model,
      layer: result.layer,
      fallbackFromLayer2: Boolean(result.fallbackFromLayer2),
      visionFallbackError: result.visionFallbackError || "",
      debugStats: result.debugStats || null,
      debugArtifacts: result.debugArtifacts || undefined,
      missingZhPack: Boolean(result.missingZhPack),
      ocrEngine: result.ocrEngine,
      quota,
      sceneSummary: result.sceneSummary,
      contextLines: result.nextContext ? result.nextContext.recentLines.length : 0,
      fromCache: false,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    vlTraceError("IMG:PIPELINE:ERROR", {
      code: err && err.code,
      error: err instanceof Error ? err.message : String(err)
    });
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

function formatShortStack(err) {
  const raw = err && typeof err.stack === "string" ? err.stack : "";
  return raw ? raw.split("\n").slice(0, 6).join("\n") : "";
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  try {
    if (!message || typeof message !== "object") return false;

    if (message.type === "vl:translate-texts") {
      handleTranslateTexts(message)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Lỗi dịch văn bản.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:fetch-image-binary") {
      (async () => {
        const targetUrl = String(message.imgUrl || "").trim();
        const pageUrl = String(message.pageUrl || "").trim();
        if (!targetUrl || !/^https?:/i.test(targetUrl)) {
          return { ok: false, error: "URL ảnh không hợp lệ." };
        }
        let fetched = await fetchBufferWithTimeout(targetUrl, { credentials: "include" }, 12000);
        if (!fetched.ok && (fetched.status === 401 || fetched.status === 403)) {
          const refHeader = /pximg\.net/i.test(targetUrl) ? "https://www.pixiv.net/" : pageUrl || undefined;
          fetched = await fetchBufferWithTimeout(
            targetUrl,
            { credentials: "omit", referrer: refHeader, referrerPolicy: "strict-origin-when-cross-origin" },
            12000
          );
        }
        if (!fetched.ok) {
          return { ok: false, error: `HTTP ${fetched.status}` };
        }
        if (fetched.buf.byteLength > 15 * 1024 * 1024) {
          return { ok: false, error: "Ảnh quá lớn (> 15MB)." };
        }
        const mimeType =
          fetched.contentType && fetched.contentType.startsWith("image/")
            ? fetched.contentType.split(";")[0].trim()
            : "image/jpeg";
        const base64 = arrayBufferToBase64(fetched.buf);
        return { ok: true, mimeType, dataUrl: `data:${mimeType};base64,${base64}` };
      })()
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Không tải được dữ liệu ảnh.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:translate-image") {
      handleTranslateImage(message, sender)
        .then(sendResponse)
        .catch((err) => {
          console.error("[VietLens][OCR] vl:translate-image failed:", err, err && err.stack);
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Lỗi dịch ảnh.",
            stack: formatShortStack(err)
          });
        });
      return true;
    }

    if (message.type === "vl:verify-license") {
      verifyLicenseWithWorker(message.workerBaseUrl, message.licenseKey)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Lỗi xác thực License.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:reset-devices") {
      resetDevicesWithWorker(message.workerBaseUrl, message.licenseKey)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Không thể reset thiết bị.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:get-device-id") {
      getOrCreateDeviceId()
        .then((deviceId) => sendResponse({ ok: true, deviceId }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Không lấy được mã thiết bị.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:get-capabilities") {
      getOfflineCapabilities()
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err || "Capabilities error"),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:clear-chapter-context") {
      if (message.tabId) {
        TAB_CHAPTER_CONTEXT.delete(message.tabId);
        ROLLING_CONTEXT.reset(`tab:${message.tabId}`);
      } else {
        TAB_CHAPTER_CONTEXT.clear();
        ROLLING_CONTEXT.reset();
      }
      chrome.storage.local.remove(PERSIST_CONTEXT_STORAGE_KEY).catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "vl:send-to-tab" && message.tabId && message.payload) {
      ensureTabAndSend(message.tabId, message.payload)
        .then((resp) => sendResponse({ ok: true, resp }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Không thể thao tác trên trang này.",
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:dispose-mt") {
      sendToOffscreen({ type: "vl:offscreen-mt-dispose" }, 5000)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err || "MT dispose error"),
            stack: formatShortStack(err)
          })
        );
      return true;
    }

    if (message.type === "vl:clear-cache") {
      TEXT_CACHE.clear();
      IMAGE_CACHE.clear();
      IMAGE_LAYER1_CACHE.clear();
      IMAGE_INFLIGHT.clear();
      chrome.storage.local.remove(PERSIST_CACHE_STORAGE_KEY).catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    return false;
  } catch (syncErr) {
    const msg = syncErr instanceof Error ? syncErr.message : String(syncErr || "background onMessage error");
    const stack = formatShortStack(syncErr);
    console.error("[VietLens][OCR] background onMessage sync error:", msg, stack);
    try {
      sendResponse({ ok: false, error: msg, stack });
    } catch (_respErr) {
      // ignore closed message port
    }
    return false;
  }
});
