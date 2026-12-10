"use strict";

const DEFAULT_SETTINGS = {
  serverUrl: "http://localhost:3000",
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
let settings = Object.assign({}, DEFAULT_SETTINGS);
let pageActive = false;

const elHost = document.getElementById("hostname-label");
const elServerStatus = document.getElementById("server-status");
const btnTogglePage = document.getElementById("btn-toggle-page");
const btnRetranslate = document.getElementById("btn-retranslate");
const chkAutoDomain = document.getElementById("chk-auto-domain");
const modeButtons = Array.from(document.querySelectorAll("#mode-group .seg-btn"));
const selectStyle = document.getElementById("select-style");
const selectLang = document.getElementById("select-lang");
const chkMangaAuto = document.getElementById("chk-manga-auto");
const chkImgHover = document.getElementById("chk-img-hover");
const inputServerUrl = document.getElementById("input-server-url");
const btnSaveServer = document.getElementById("btn-save-server");
const glossCount = document.getElementById("glossary-count");
const glossSrc = document.getElementById("gloss-src");
const glossDst = document.getElementById("gloss-dst");
const btnAddGloss = document.getElementById("btn-add-gloss");
const glossList = document.getElementById("glossary-list");
const statsBar = document.getElementById("stats-bar");

function saveSettingsAndSync() {
  chrome.storage.local.set({ vietlensSettings: settings });
  if (currentTabId) {
    chrome.tabs.sendMessage(currentTabId, {
      type: "vl:apply-settings",
      settings
    }).catch(() => {});
  }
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
  inputServerUrl.value = settings.serverUrl || DEFAULT_SETTINGS.serverUrl;
  chkAutoDomain.checked = Boolean(
    currentHost && Array.isArray(settings.autoDomains) && settings.autoDomains.includes(currentHost)
  );
  renderGlossary();
}

function checkServerConnection() {
  elServerStatus.className = "status-text";
  elServerStatus.textContent = "Đang kiểm tra...";
  chrome.runtime.sendMessage(
    { type: "vl:check-server", serverUrl: settings.serverUrl },
    (resp) => {
      if (resp && resp.ok) {
        elServerStatus.className = "status-text ok";
        elServerStatus.textContent = resp.hasApiKey ? "Máy chủ sẵn sàng" : "Thiếu khóa API";
      } else {
        elServerStatus.className = "status-text err";
        elServerStatus.textContent = "Chưa bật máy chủ";
      }
    }
  );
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
    try {
      const u = new URL(tab.url || "");
      currentHost = u.hostname;
      elHost.textContent = currentHost || "Trang cục bộ";
    } catch {
      elHost.textContent = "Không hỗ trợ trang hệ thống";
    }

    chrome.tabs.sendMessage(currentTabId, { type: "vl:get-status" }, (resp) => {
      if (!chrome.runtime.lastError && resp) {
        updateStats(resp);
      }
    });
  }

  renderSettingsUi();
  checkServerConnection();
}

btnTogglePage.addEventListener("click", () => {
  if (!currentTabId) return;
  chrome.tabs.sendMessage(currentTabId, { type: "vl:toggle-page-translate" }, (resp) => {
    if (!chrome.runtime.lastError && resp) {
      updateStats(resp);
    }
  });
});

btnRetranslate.addEventListener("click", () => {
  if (!currentTabId) return;
  chrome.runtime.sendMessage({ type: "vl:clear-cache" });
  chrome.tabs.sendMessage(currentTabId, { type: "vl:retranslate" }, (resp) => {
    if (!chrome.runtime.lastError && resp) {
      updateStats(resp);
    }
  });
});

chkAutoDomain.addEventListener("change", () => {
  if (!currentHost) return;
  const list = Array.isArray(settings.autoDomains) ? [...settings.autoDomains] : [];
  if (chkAutoDomain.checked) {
    if (!list.includes(currentHost)) list.push(currentHost);
    settings.autoDomains = list;
    saveSettingsAndSync();
    if (currentTabId && !pageActive) {
      chrome.tabs.sendMessage(currentTabId, { type: "vl:set-page-active", active: true }, (resp) => {
        if (!chrome.runtime.lastError && resp) updateStats(resp);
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

btnSaveServer.addEventListener("click", () => {
  const url = inputServerUrl.value.trim().replace(/\/+$/, "");
  if (!url) return;
  settings.serverUrl = url;
  saveSettingsAndSync();
  checkServerConnection();
});

init();
