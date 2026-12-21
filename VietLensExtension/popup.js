"use strict";

const DEFAULT_WORKER_URL = "";

const DEFAULT_SETTINGS = {
  aiProvider: "gemini",
  aiQuality: "balanced",
  geminiApiKey: "",
  googleCloudVisionApiKey: "",
  openaiPreset: "openrouter",
  openaiBaseUrl: "https://openrouter.ai/api/v1",
  openaiApiKey: "",
  openaiModel: "google/gemini-2.5-flash",
  workerBaseUrl: DEFAULT_WORKER_URL,
  licenseKey: "",
  licenseState: null,
  themeMode: "dark",
  displayMode: "replace",
  styleProfile: "vietphrase",
  readingMode: "thuanviet",
  offlineMtEngine: "moxhimt-30",
  imageMode: "auto",
  sourceLang: "auto",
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

const OPENAI_PRESETS = {
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "google/gemini-2.5-flash"
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.2-90b-vision-preview"
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat"
  }
};

let currentTabId = null;
let currentHost = "";
let canTranslateTab = false;
let settings = Object.assign({}, DEFAULT_SETTINGS);
let pageActive = false;

const elHost = document.getElementById("hostname-label");
const elEngineStatus = document.getElementById("engine-status");
const btnTheme = document.getElementById("btn-theme");
const btnTogglePage = document.getElementById("btn-toggle-page");
const btnRetranslate = document.getElementById("btn-retranslate");
const chkAutoDomain = document.getElementById("chk-auto-domain");
const modeButtons = Array.from(document.querySelectorAll("#mode-group .seg-btn"));
const readingModeButtons = Array.from(document.querySelectorAll("#reading-mode-group .seg-btn"));
const elReadingModeHint = document.getElementById("reading-mode-hint");
const selectStyle = document.getElementById("select-style");
const selectOfflineMt = document.getElementById("select-offline-mt");
const elOfflineMtHint = document.getElementById("offline-mt-hint");
const selectLang = document.getElementById("select-lang");
const selectImageMode = document.getElementById("select-image-mode");
const selectQuality = document.getElementById("select-quality");
const chkMangaAuto = document.getElementById("chk-manga-auto");
const chkImgHover = document.getElementById("chk-img-hover");
const chkChapterContext = document.getElementById("chk-chapter-context");
const chkAdaptiveColors = document.getElementById("chk-adaptive-colors");
const chkIncludeSfx = document.getElementById("chk-include-sfx");
const btnClearContext = document.getElementById("btn-clear-context");

const selectProvider = document.getElementById("select-provider");
const panelGemini = document.getElementById("panel-gemini");
const panelOpenai = document.getElementById("panel-openai");

const inputGeminiKey = document.getElementById("input-gemini-key");
const btnSaveKey = document.getElementById("btn-save-key");
const btnClearKey = document.getElementById("btn-clear-key");
const inputCloudVisionKey = document.getElementById("input-cloud-vision-key");
const btnSaveVisionKey = document.getElementById("btn-save-vision-key");
const btnClearVisionKey = document.getElementById("btn-clear-vision-key");

const selectOpenaiPreset = document.getElementById("select-openai-preset");
const inputOpenaiUrl = document.getElementById("input-openai-url");
const inputOpenaiModel = document.getElementById("input-openai-model");
const inputOpenaiKey = document.getElementById("input-openai-key");
const btnSaveOpenai = document.getElementById("btn-save-openai");

const inputWorkerUrl = document.getElementById("input-worker-url");
const inputLicenseKey = document.getElementById("input-license-key");
const btnVerifyLicense = document.getElementById("btn-verify-license");
const btnResetDevices = document.getElementById("btn-reset-devices");
const elLicenseInfo = document.getElementById("license-info");
const elDeviceId = document.getElementById("device-id-label");
const elImageQuotaInfo = document.getElementById("image-quota-info");
const elLayer2WarningBanner = document.getElementById("layer2-warning-banner");
const elLayer2WarningText = document.getElementById("layer2-warning-text");
const btnEnableLayer2 = document.getElementById("btn-enable-layer2");
const elOfflineCapsInfo = document.getElementById("offline-caps-info");
let cachedCapabilities = null;

const glossCount = document.getElementById("glossary-count");
const glossSrc = document.getElementById("gloss-src");
const glossDst = document.getElementById("gloss-dst");
const btnAddGloss = document.getElementById("btn-add-gloss");
const glossList = document.getElementById("glossary-list");
const statsBar = document.getElementById("stats-bar");

function sendToCurrentTab(payload, callback) {
  if (!currentTabId || !canTranslateTab) return;
  chrome.runtime.sendMessage(
    { type: "vl:send-to-tab", tabId: currentTabId, payload },
    (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) {
        if (res && res.error) {
          statsBar.textContent = res.error;
        }
        return;
      }
      if (callback && res.resp) {
        callback(res.resp);
      }
    }
  );
}

function saveSettingsAndSync() {
  chrome.storage.local.set({ vietlensSettings: settings });
  sendToCurrentTab({ type: "vl:apply-settings", settings }, (resp) => {
    updateStats(resp);
  });
}

function applyThemeUi() {
  const mode = settings.themeMode || "dark";
  const prefersDark =
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
  document.documentElement.setAttribute("data-theme", resolved);
  const labels = { dark: "Tối", light: "Sáng", system: "Auto" };
  btnTheme.textContent = labels[mode] || "Tối";
}

function updateEngineBadge() {
  elEngineStatus.className = "status-text ok";
  const hasLicense = Boolean(settings.licenseState && settings.licenseState.valid);
  const hasAiKey =
    (settings.aiProvider === "openai-compatible" && settings.openaiApiKey && settings.openaiApiKey.trim()) ||
    (settings.geminiApiKey && settings.geminiApiKey.trim());

  if (hasLicense) {
    if (settings.aiProvider === "openai-compatible" && settings.openaiApiKey && settings.openaiApiKey.trim()) {
      elEngineStatus.textContent = "Pro · Lớp 2 OpenAI";
      return;
    }
    if (settings.geminiApiKey && settings.geminiApiKey.trim()) {
      const qLabel = settings.aiQuality === "pro" ? "Hydrogen" : "Flash-Lite";
      elEngineStatus.textContent = `Pro · Lớp 2 ${qLabel}`;
      return;
    }
    elEngineStatus.textContent = "Pro · Lớp 1 (Pass AI)";
    return;
  }

  if (hasAiKey) {
    elEngineStatus.textContent = "Free · Lớp 1 Offline";
    return;
  }
  elEngineStatus.textContent = "Lớp 1 Offline";
}

function renderQuotaAndCapabilities() {
  const hasLicense = Boolean(settings.licenseState && settings.licenseState.valid);
  const hasAiKey =
    (settings.aiProvider === "openai-compatible" && settings.openaiApiKey && settings.openaiApiKey.trim()) ||
    (settings.geminiApiKey && settings.geminiApiKey.trim());

  if (hasLicense) {
    if (hasAiKey) {
      elImageQuotaInfo.textContent =
        settings.styleProfile === "vietphrase"
          ? "Pro BYOK: Đủ điều kiện Lớp 2 AI nhưng đang chọn chế độ chỉ dùng Lớp 1 Offline."
          : "Pro BYOK: Không giới hạn ảnh · Đang bật Lớp 1 Offline + Lớp 2 AI (kèm Vision Fallback).";
    } else {
      elImageQuotaInfo.textContent = "Pro BYOK: Không giới hạn ảnh · Chưa có API Key (tự Pass sang Lớp 1 Offline).";
    }
  } else if (cachedCapabilities && cachedCapabilities.quota) {
    const q = cachedCapabilities.quota;
    elImageQuotaInfo.textContent = `Miễn phí: Còn ${q.remaining}/${q.limit} lượt ảnh hôm nay (dịch thô Lớp 1 Offline).`;
  } else {
    elImageQuotaInfo.textContent = "Miễn phí: 10 lượt ảnh/ngày (chỉ dịch thô Lớp 1 Offline).";
  }

  if (elLayer2WarningBanner) {
    const isOfflineOnlyStyle = settings.styleProfile === "vietphrase";
    elLayer2WarningBanner.classList.toggle("hidden", !isOfflineOnlyStyle);
    if (isOfflineOnlyStyle && elLayer2WarningText) {
      elLayer2WarningText.textContent =
        hasLicense && hasAiKey
          ? "Đang tắt Lớp 2 & Vision Fallback do đang chọn chế độ chỉ dùng VietPhrase offline."
          : "Đang chọn chỉ dùng VietPhrase offline (Lớp 2 & Vision Fallback đang tắt; cần Pro + API Key để bật).";
    }
    if (btnEnableLayer2) {
      btnEnableLayer2.classList.toggle("hidden", !(hasLicense && hasAiKey));
    }
  }

  if (!cachedCapabilities) return;
  const parts = [];
  const d = cachedCapabilities.dicts || {};
  if (d.zh && d.zh.loaded) {
    parts.push(d.zh.thuanVietCount > 0 ? "Trung+ThuầnViệt✓" : "Trung✓");
  }
  if (d.ja && d.ja.loaded) parts.push("Nhật✓");
  if (d.en && d.en.loaded) parts.push("Anh✓");

  const ocrParts = [];
  if (cachedCapabilities.winOcr && cachedCapabilities.winOcr.available) {
    const langs = cachedCapabilities.winOcr.languages || [];
    ocrParts.push(`WinOCR(${langs.length > 0 ? langs.join(",") : "OK"})`);
  }
  if (cachedCapabilities.browser && cachedCapabilities.browser.hasTextDetector) {
    ocrParts.push("TextDetector");
  }
  if (cachedCapabilities.browser && cachedCapabilities.browser.hasPpocr) {
    ocrParts.push("PP-OCRv5 + YOLO11n");
  } else if (cachedCapabilities.browser && cachedCapabilities.browser.hasWasmOcr) {
    ocrParts.push("WASM-OCR");
  }
  if (cachedCapabilities.browser && cachedCapabilities.browser.hasLocalNeuralMt) {
    ocrParts.push("ONNX-MT");
  }
  if (cachedCapabilities.browser && cachedCapabilities.browser.hasTranslator) {
    ocrParts.push("ChromeAI");
  }

  const ocrSummary =
    ocrParts.length > 0
      ? ocrParts.join(" + ")
      : "Chưa sẵn sàng";
  elOfflineCapsInfo.textContent = `Offline [${parts.join(" · ") || "..."}] · OCR: ${ocrSummary}`;
}

function updateProviderPanels() {
  const p = settings.aiProvider === "openai-compatible" ? "openai-compatible" : "gemini";
  panelGemini.classList.toggle("hidden", p !== "gemini");
  panelOpenai.classList.toggle("hidden", p !== "openai-compatible");
  if (DEFAULT_WORKER_URL) {
    inputWorkerUrl.classList.add("hidden");
  }
}

function renderLicenseUi() {
  const st = settings.licenseState;
  if (!st || !st.valid) {
    elLicenseInfo.textContent = "Chưa kích hoạt License Key (Free: web offline + 10 ảnh/ngày dịch thô Lớp 1; Pro 49k mở Lớp 2 AI).";
    return;
  }
  elLicenseInfo.textContent = `Đã kích hoạt ${st.plan} · ${st.devicesUsed}/${st.maxDevices} thiết bị`;
}

function updateToggleUi() {
  btnTogglePage.textContent = pageActive ? "Tắt dịch trang này" : "Dịch trang này";
  btnTogglePage.classList.toggle("active", pageActive);
}

function renderGlossary() {
  const list = Array.isArray(settings.glossary) ? settings.glossary : [];
  glossCount.textContent = String(list.length);
  glossList.innerHTML = "";
  list.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "gloss-item";
    const text = document.createElement("span");
    text.textContent = `${item.source} → ${item.target}`;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "gloss-del";
    del.textContent = "×";
    del.addEventListener("click", () => {
      settings.glossary = list.filter((_, i) => i !== idx);
      renderGlossary();
      saveSettingsAndSync();
    });
    row.appendChild(text);
    row.appendChild(del);
    glossList.appendChild(row);
  });
}

function renderSettingsUi() {
  modeButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === settings.displayMode);
  });
  const activeReadingMode = settings.readingMode === "novel" ? "novel" : "thuanviet";
  readingModeButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.readingMode === activeReadingMode);
  });
  if (elReadingModeHint) {
    elReadingModeHint.textContent =
      activeReadingMode === "novel"
        ? "Đọc truyện (VietPhrase): giữ văn phong kiếm hiệp, tiên hiệp, manhua cổ trang."
        : "Thuần Việt 100%: tối ưu web, mua sắm, Pixiv, game, đời thường.";
  }
  selectStyle.value = settings.styleProfile;
  if (selectOfflineMt) {
    const mtVal =
      settings.offlineMtEngine === "vp2vi" || settings.offlineMtEngine === "dict"
        ? settings.offlineMtEngine
        : "moxhimt-30";
    selectOfflineMt.value = mtVal;
    if (elOfflineMtHint) {
      elOfflineMtHint.textContent =
        mtVal === "vp2vi"
          ? "Khóa cứng Names Override/Glossary ở Lớp 1 rồi làm mượt bằng vp2vi (by DanVP · CC-BY-4.0)."
          : mtVal === "dict"
          ? "Chỉ dùng từ điển offline 1.1M+ mục (siêu nhanh, không nạp ONNX vào RAM)."
          : "Từ điển 0ms cho nhãn ngắn/TMĐT + MoxhiMT-30 (by DanVP · CC-BY-4.0) cho câu văn dài.";
    }
  }
  selectLang.value = settings.sourceLang;
  if (selectImageMode) {
    selectImageMode.value =
      settings.imageMode === "ecommerce" || settings.imageMode === "comic"
        ? settings.imageMode
        : "auto";
  }
  selectQuality.value = settings.aiQuality === "pro" ? "pro" : "balanced";
  chkMangaAuto.checked = Boolean(settings.mangaAutoTranslate);
  chkImgHover.checked = settings.showImageHoverButton !== false;
  chkChapterContext.checked = settings.chapterContextEnabled !== false;
  chkAdaptiveColors.checked = settings.adaptiveBubbleColors !== false;
  chkIncludeSfx.checked = Boolean(settings.includeSfx);

  selectProvider.value =
    settings.aiProvider === "openai-compatible" ? "openai-compatible" : "gemini";
  inputGeminiKey.value = settings.geminiApiKey || "";
  if (inputCloudVisionKey) inputCloudVisionKey.value = settings.googleCloudVisionApiKey || "";
  selectOpenaiPreset.value = settings.openaiPreset || "openrouter";
  inputOpenaiUrl.value = settings.openaiBaseUrl || "";
  inputOpenaiModel.value = settings.openaiModel || "";
  inputOpenaiKey.value = settings.openaiApiKey || "";
  inputWorkerUrl.value = settings.workerBaseUrl || DEFAULT_WORKER_URL || "";
  inputLicenseKey.value = settings.licenseKey || "";

  chkAutoDomain.checked = Boolean(
    currentHost &&
      Array.isArray(settings.autoDomains) &&
      settings.autoDomains.includes(currentHost)
  );
  applyThemeUi();
  updateProviderPanels();
  updateEngineBadge();
  renderQuotaAndCapabilities();
  renderLicenseUi();
  renderGlossary();
}

function updateStats(status) {
  if (!status) return;
  pageActive = Boolean(status.pageActive);
  updateToggleUi();
  if (status.totalTextCount > 0 || status.translatedImgCount > 0) {
    statsBar.textContent = `Đã dịch ${status.translatedTextCount}/${status.totalTextCount} đoạn · ${status.translatedImgCount} ảnh`;
  }
}

async function init() {
  const stored = await chrome.storage.local.get("vietlensSettings");
  settings = Object.assign({}, DEFAULT_SETTINGS, stored.vietlensSettings || {});

  chrome.runtime.sendMessage({ type: "vl:get-device-id" }, (res) => {
    if (res && res.deviceId) {
      elDeviceId.textContent = `ID: ${res.deviceId}`;
    }
  });

  chrome.runtime.sendMessage({ type: "vl:get-capabilities" }, (res) => {
    if (res && res.ok) {
      cachedCapabilities = res;
      renderQuotaAndCapabilities();
    }
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) {
    currentTabId = tab.id;
    const rawUrl = tab.url || "";
    canTranslateTab = /^https?:\/\//i.test(rawUrl);

    if (canTranslateTab) {
      try {
        const u = new URL(rawUrl);
        currentHost = u.hostname;
        elHost.textContent = currentHost || "Trang web";
      } catch {
        elHost.textContent = "Trang web";
      }
      sendToCurrentTab({ type: "vl:get-status" }, (resp) => {
        updateStats(resp);
      });
    } else {
      elHost.textContent = "Trang hệ thống trình duyệt";
      btnTogglePage.disabled = true;
      btnRetranslate.disabled = true;
      chkAutoDomain.disabled = true;
      statsBar.textContent = "Hãy mở một trang web (http/https) để dịch.";
    }
  }

  renderSettingsUi();
}

btnTogglePage.addEventListener("click", () => {
  sendToCurrentTab({ type: "vl:toggle-page-translate" }, (resp) => {
    updateStats(resp);
  });
});

btnRetranslate.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  sendToCurrentTab({ type: "vl:retranslate" }, (resp) => {
    updateStats(resp);
  });
});

chkAutoDomain.addEventListener("change", () => {
  if (!currentHost) return;
  const list = Array.isArray(settings.autoDomains) ? [...settings.autoDomains] : [];
  if (chkAutoDomain.checked) {
    if (!list.includes(currentHost)) list.push(currentHost);
    settings.autoDomains = list;
    saveSettingsAndSync();
    if (!pageActive) {
      sendToCurrentTab({ type: "vl:set-page-active", active: true }, (resp) => {
        updateStats(resp);
      });
    }
  } else {
    settings.autoDomains = list.filter((d) => d !== currentHost);
    saveSettingsAndSync();
  }
});

modeButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    settings.displayMode = btn.dataset.mode;
    renderSettingsUi();
    saveSettingsAndSync();
  });
});

readingModeButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    settings.readingMode = btn.dataset.readingMode === "novel" ? "novel" : "thuanviet";
    renderSettingsUi();
    saveSettingsAndSync();
  });
});

selectStyle.addEventListener("change", () => {
  settings.styleProfile = selectStyle.value;
  updateEngineBadge();
  renderQuotaAndCapabilities();
  saveSettingsAndSync();
});

if (selectOfflineMt) {
  selectOfflineMt.addEventListener("change", () => {
    const nextMt =
      selectOfflineMt.value === "vp2vi" || selectOfflineMt.value === "dict"
        ? selectOfflineMt.value
        : "moxhimt-30";
    settings.offlineMtEngine = nextMt;
    if (nextMt === "dict") {
      chrome.runtime.sendMessage({ type: "vl:dispose-mt" });
    }
    chrome.runtime.sendMessage({ type: "vl:clear-cache" });
    renderSettingsUi();
    saveSettingsAndSync();
  });
}

if (btnEnableLayer2) {
  btnEnableLayer2.addEventListener("click", () => {
    settings.styleProfile = "google-smooth";
    selectStyle.value = "google-smooth";
    chrome.runtime.sendMessage({ type: "vl:clear-cache" });
    updateEngineBadge();
    renderQuotaAndCapabilities();
    saveSettingsAndSync();
  });
}

selectLang.addEventListener("change", () => {
  settings.sourceLang = selectLang.value;
  saveSettingsAndSync();
});

if (selectImageMode) {
  selectImageMode.addEventListener("change", () => {
    settings.imageMode = selectImageMode.value;
    chrome.runtime.sendMessage({ type: "vl:clear-cache" });
    saveSettingsAndSync();
  });
}

selectQuality.addEventListener("change", () => {
  settings.aiQuality = selectQuality.value;
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  updateEngineBadge();
  saveSettingsAndSync();
});

chkMangaAuto.addEventListener("change", () => {
  settings.mangaAutoTranslate = chkMangaAuto.checked;
  saveSettingsAndSync();
});

chkImgHover.addEventListener("change", () => {
  settings.showImageHoverButton = chkImgHover.checked;
  saveSettingsAndSync();
});

chkChapterContext.addEventListener("change", () => {
  settings.chapterContextEnabled = chkChapterContext.checked;
  saveSettingsAndSync();
});

chkAdaptiveColors.addEventListener("change", () => {
  settings.adaptiveBubbleColors = chkAdaptiveColors.checked;
  saveSettingsAndSync();
});

chkIncludeSfx.addEventListener("change", () => {
  settings.includeSfx = chkIncludeSfx.checked;
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  saveSettingsAndSync();
});

btnClearContext.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "vl:clear-chapter-context", tabId: currentTabId }, () => {
    statsBar.textContent = "Đã xóa bộ nhớ ngữ cảnh của chap hiện tại.";
  });
});

selectProvider.addEventListener("change", () => {
  settings.aiProvider = selectProvider.value;
  updateProviderPanels();
  updateEngineBadge();
  saveSettingsAndSync();
});

selectOpenaiPreset.addEventListener("change", () => {
  const preset = selectOpenaiPreset.value;
  settings.openaiPreset = preset;
  if (OPENAI_PRESETS[preset]) {
    settings.openaiBaseUrl = OPENAI_PRESETS[preset].baseUrl;
    settings.openaiModel = OPENAI_PRESETS[preset].model;
    inputOpenaiUrl.value = settings.openaiBaseUrl;
    inputOpenaiModel.value = settings.openaiModel;
  }
  saveSettingsAndSync();
});

btnSaveOpenai.addEventListener("click", () => {
  settings.openaiBaseUrl = inputOpenaiUrl.value.trim();
  settings.openaiModel = inputOpenaiModel.value.trim();
  settings.openaiApiKey = inputOpenaiKey.value.trim();
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  updateEngineBadge();
  renderQuotaAndCapabilities();
  saveSettingsAndSync();
  statsBar.textContent = "Đã lưu cấu hình OpenAI-compatible provider.";
});

btnAddGloss.addEventListener("click", () => {
  const src = glossSrc.value.trim();
  const dst = glossDst.value.trim();
  if (!src || !dst) return;
  const list = Array.isArray(settings.glossary) ? [...settings.glossary] : [];
  list.unshift({ source: src, target: dst });
  settings.glossary = list.slice(0, 40);
  glossSrc.value = "";
  glossDst.value = "";
  renderGlossary();
  saveSettingsAndSync();
});

btnSaveKey.addEventListener("click", () => {
  settings.geminiApiKey = inputGeminiKey.value.trim();
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  updateEngineBadge();
  renderQuotaAndCapabilities();
  saveSettingsAndSync();
  statsBar.textContent = settings.geminiApiKey
    ? "Đã lưu Gemini Key — sẵn sàng cho Lớp 2 AI (khi có Pro)."
    : "Chưa có Key — hệ thống tự Pass Lớp 2 AI, dùng Lớp 1 Offline.";
});

btnClearKey.addEventListener("click", () => {
  inputGeminiKey.value = "";
  settings.geminiApiKey = "";
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  updateEngineBadge();
  renderQuotaAndCapabilities();
  saveSettingsAndSync();
  statsBar.textContent = "Đã xóa Key — chuyển về Lớp 1 Offline (Pass Lớp 2 AI).";
});

if (btnSaveVisionKey && inputCloudVisionKey) {
  btnSaveVisionKey.addEventListener("click", () => {
    settings.googleCloudVisionApiKey = inputCloudVisionKey.value.trim();
    chrome.runtime.sendMessage({ type: "vl:clear-cache" });
    saveSettingsAndSync();
    statsBar.textContent = settings.googleCloudVisionApiKey
      ? "Đã lưu Cloud Vision Key — dùng cắt ô Google Lens cho OCR."
      : "Chưa có Cloud Vision Key — dùng PP-OCRv5 + YOLO11n offline.";
  });
}

if (btnClearVisionKey && inputCloudVisionKey) {
  btnClearVisionKey.addEventListener("click", () => {
    inputCloudVisionKey.value = "";
    settings.googleCloudVisionApiKey = "";
    chrome.runtime.sendMessage({ type: "vl:clear-cache" });
    saveSettingsAndSync();
    statsBar.textContent = "Đã xóa Cloud Vision Key — quay về PP-OCRv5 + YOLO11n offline.";
  });
}

btnVerifyLicense.addEventListener("click", () => {
  const workerBaseUrl = inputWorkerUrl.value.trim();
  const licenseKey = inputLicenseKey.value.trim();
  btnVerifyLicense.disabled = true;
  elLicenseInfo.textContent = "Đang xác thực qua Cloudflare Worker...";
  chrome.runtime.sendMessage(
    { type: "vl:verify-license", workerBaseUrl, licenseKey },
    (res) => {
      btnVerifyLicense.disabled = false;
      if (!res || !res.ok) {
        elLicenseInfo.textContent = (res && res.error) || "Xác thực License thất bại.";
        return;
      }
      settings.workerBaseUrl = workerBaseUrl;
      settings.licenseKey = licenseKey;
      settings.licenseState = res.licenseState;
      renderLicenseUi();
      updateEngineBadge();
      renderQuotaAndCapabilities();
      statsBar.textContent = "Kích hoạt License Key thành công.";
    }
  );
});

btnResetDevices.addEventListener("click", () => {
  const workerBaseUrl = inputWorkerUrl.value.trim();
  const licenseKey = inputLicenseKey.value.trim();
  btnResetDevices.disabled = true;
  elLicenseInfo.textContent = "Đang gửi yêu cầu reset thiết bị...";
  chrome.runtime.sendMessage(
    { type: "vl:reset-devices", workerBaseUrl, licenseKey },
    (res) => {
      btnResetDevices.disabled = false;
      if (!res || !res.ok) {
        elLicenseInfo.textContent = (res && res.error) || "Không thể reset thiết bị lúc này.";
        return;
      }
      settings.licenseState = res.licenseState;
      renderLicenseUi();
      statsBar.textContent = "Đã reset danh sách thiết bị và gắn thiết bị hiện tại.";
    }
  );
});

btnTheme.addEventListener("click", () => {
  const order = ["dark", "light", "system"];
  const cur = order.indexOf(settings.themeMode || "dark");
  settings.themeMode = order[(cur + 1) % order.length];
  applyThemeUi();
  chrome.storage.local.set({ vietlensSettings: settings });
});

if (window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if ((settings.themeMode || "dark") === "system") {
      applyThemeUi();
    }
  });
}

init();
