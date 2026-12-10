"use strict";

const DEFAULT_SETTINGS = {
  geminiApiKey: "",
  themeMode: "dark", // "dark" | "light" | "system"
  displayMode: "replace",
  styleProfile: "vietphrase",
  sourceLang: "auto",
  autoDomains: [],
  mangaAutoTranslate: false,
  showImageHoverButton: true,
  glossary: [
    { source: "宗门", target: "Tông môn" },
    { source: "筑基", target: "Trúc Cơ" },
    { source: "剑意", target: "Kiếm Ý" }
  ]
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
const selectStyle = document.getElementById("select-style");
const selectLang = document.getElementById("select-lang");
const chkMangaAuto = document.getElementById("chk-manga-auto");
const chkImgHover = document.getElementById("chk-img-hover");
const inputGeminiKey = document.getElementById("input-gemini-key");
const btnSaveKey = document.getElementById("btn-save-key");
const btnClearKey = document.getElementById("btn-clear-key");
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
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
  document.documentElement.setAttribute("data-theme", resolved);
  const labels = { dark: "Tối", light: "Sáng", system: "Auto" };
  btnTheme.textContent = labels[mode] || "Tối";
}

function updateEngineBadge() {
  const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
  elEngineStatus.className = "status-text ok";
  elEngineStatus.textContent = hasKey ? "Gemini AI sẵn sàng" : "Dịch nhanh (Miễn phí)";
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
  selectStyle.value = settings.styleProfile;
  selectLang.value = settings.sourceLang;
  chkMangaAuto.checked = Boolean(settings.mangaAutoTranslate);
  chkImgHover.checked = settings.showImageHoverButton !== false;
  inputGeminiKey.value = settings.geminiApiKey || "";
  chkAutoDomain.checked = Boolean(
    currentHost && Array.isArray(settings.autoDomains) && settings.autoDomains.includes(currentHost)
  );
  updateThemeUi();
  updateEngineBadge();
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

selectStyle.addEventListener("change", () => {
  settings.styleProfile = selectStyle.value;
  saveSettingsAndSync();
});

selectLang.addEventListener("change", () => {
  settings.sourceLang = selectLang.value;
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
  saveSettingsAndSync();
  statsBar.textContent = settings.geminiApiKey
    ? "Đã lưu Gemini Key — sẵn sàng dịch AI & ảnh truyện."
    : "Đang dùng chế độ dịch nhanh miễn phí (không cần Key).";
});

btnClearKey.addEventListener("click", () => {
  inputGeminiKey.value = "";
  settings.geminiApiKey = "";
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  updateEngineBadge();
  saveSettingsAndSync();
  statsBar.textContent = "Đã xóa Key — chuyển về dịch nhanh miễn phí.";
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
