"use strict";

const DEFAULT_SETTINGS = {
  serverUrl: "http://localhost:3000",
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

function normalizeServerUrl(url) {
  const raw = typeof url === "string" ? url.trim() : "";
  if (!raw) return DEFAULT_SETTINGS.serverUrl;
  return raw.replace(/\/+$/, "");
}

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
    chrome.tabs.sendMessage(tab.id, {
      type: "vl:context-translate-image",
      srcUrl: info.srcUrl
    }).catch(() => {});
  } else if (info.menuItemId === "vl-toggle-page") {
    chrome.tabs.sendMessage(tab.id, {
      type: "vl:toggle-page-translate"
    }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (command === "toggle-page-translate") {
    chrome.tabs.sendMessage(tab.id, { type: "vl:toggle-page-translate" }).catch(() => {});
  } else if (command === "toggle-manga-mode") {
    chrome.tabs.sendMessage(tab.id, { type: "vl:toggle-manga-mode" }).catch(() => {});
  }
});

async function handleTranslateTexts(payload) {
  const settings = await getSettings();
  const serverUrl = normalizeServerUrl(payload.serverUrl || settings.serverUrl);
  const styleProfile = payload.styleProfile || settings.styleProfile;
  const sourceLang = payload.sourceLang || settings.sourceLang;
  const glossary = Array.isArray(payload.glossary) ? payload.glossary : settings.glossary;
  const texts = Array.isArray(payload.texts) ? payload.texts : [];

  if (texts.length === 0) {
    return { ok: true, translations: [], cacheHits: 0 };
  }

  const glossSig = glossary.map((g) => `${g.source}=${g.target}`).join(";");
  const results = new Array(texts.length).fill("");
  const uncachedTexts = [];
  const uncachedIdx = [];
  let cacheHits = 0;

  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] || "").trim();
    const key = `${styleProfile}|${sourceLang}|${glossSig}|${t}`;
    if (TEXT_CACHE.has(key)) {
      results[i] = TEXT_CACHE.get(key);
      cacheHits++;
    } else {
      uncachedTexts.push(t);
      uncachedIdx.push(i);
    }
  }

  if (uncachedTexts.length > 0) {
    let resp;
    try {
      resp = await fetch(`${serverUrl}/api/translate-texts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          texts: uncachedTexts,
          styleProfile,
          sourceLang,
          glossary
        })
      });
    } catch {
      return {
        ok: false,
        error: `Không kết nối được máy chủ VietLens tại ${serverUrl}. Hãy chạy file Start-VietLens-Web.bat trước.`
      };
    }

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        error: data.error || `Máy chủ trả về lỗi (${resp.status}).`
      };
    }

    const translated = Array.isArray(data.translations) ? data.translations : [];
    for (let k = 0; k < uncachedIdx.length; k++) {
      const idx = uncachedIdx[k];
      const src = uncachedTexts[k];
      const tr = typeof translated[k] === "string" && translated[k].trim() ? translated[k].trim() : src;
      results[idx] = tr;
      const key = `${styleProfile}|${sourceLang}|${glossSig}|${src}`;
      setLru(TEXT_CACHE, key, tr, TEXT_CACHE_MAX);
    }
  }

  return { ok: true, translations: results, cacheHits };
}

async function handleTranslateImage(payload) {
  const settings = await getSettings();
  const serverUrl = normalizeServerUrl(payload.serverUrl || settings.serverUrl);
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
        // Fetch directly from extension service worker (bypasses page canvas CORS taint!)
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

  let resp;
  try {
    resp = await fetch(`${serverUrl}/api/translate-frame`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageBase64,
        mimeType,
        mode: "manga",
        sourceLang,
        styleProfile,
        glossary
      })
    });
  } catch {
    return {
      ok: false,
      error: `Không kết nối được máy chủ VietLens tại ${serverUrl}. Hãy chạy Start-VietLens-Web.bat trước.`
    };
  }

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    return { ok: false, error: data.error || `Lỗi dịch ảnh (${resp.status}).` };
  }

  const blocks = Array.isArray(data.blocks) ? data.blocks : [];
  if (imgUrl) {
    setLru(IMAGE_CACHE, cacheKey, blocks, IMAGE_CACHE_MAX);
  }
  return { ok: true, blocks, fromCache: false, latencyMs: data.latencyMs || 0 };
}

async function handleCheckServer(serverUrlInput) {
  const settings = await getSettings();
  const serverUrl = normalizeServerUrl(serverUrlInput || settings.serverUrl);
  try {
    const resp = await fetch(`${serverUrl}/api/health`);
    const data = await resp.json().catch(() => ({}));
    return { ok: resp.ok && Boolean(data.ok), hasApiKey: Boolean(data.hasApiKey), serverUrl };
  } catch {
    return { ok: false, hasApiKey: false, serverUrl };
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

  if (message.type === "vl:check-server") {
    handleCheckServer(message.serverUrl).then(sendResponse);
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
