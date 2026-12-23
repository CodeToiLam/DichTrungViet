(function () {
  "use strict";
  if (window.__VIETLENS_EXT_LOADED__) return;
  window.__VIETLENS_EXT_LOADED__ = true;

  var SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT",
    "SELECT", "OPTION", "CODE", "PRE", "KBD", "SAMP", "VAR", "TIME",
    "SVG", "MATH", "IFRAME", "OBJECT", "CANVAS"
  ]);

  var BLOCK_TAGS = new Set([
    "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "DD", "DT",
    "BLOCKQUOTE", "FIGCAPTION", "ARTICLE", "SECTION", "MAIN", "HEADER", "FOOTER", "TD", "TH"
  ]);

  var INLINE_GROUP_TAGS = new Set([
    "SPAN", "B", "STRONG", "I", "EM", "U", "S", "MARK", "SMALL", "FONT", "RUBY", "ABBR", "CITE", "Q", "SUB", "SUP"
  ]);

  var TOOLTIP_ATTRS = ["title", "aria-label", "data-tooltip", "data-original-title", "data-title"];

  var VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;
  var HANZI_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
  var KANA_RE = /[\u3040-\u30ff]/;
  var CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
  var LATIN_WORD_RE = /[A-Za-z]{2,}/;
  var TOOLTIP_HINT_RE = /tooltip|popover|hovercard|tippy|popper|floating|title-?popup/i;

  var settings = {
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
    glossary: []
  };

  var pageActive = false;
  var originalTitle = document.title || "";
  var translatedTitle = "";
  var isApplyingTranslation = 0;

  // Smart Cache: Bounded Memory LRU + Async IndexedDB Persistence
  var LOCAL_CACHE_MAX = 4000;
  var localCache = new Map();
  var IDB_NAME = "VietLensTranslationCache";
  var IDB_STORE = "entries";
  var IDB_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var idbInstance = null;
  var idbUnavailable = false;

  function openCacheDb() {
    if (idbUnavailable || typeof indexedDB === "undefined") return Promise.resolve(null);
    if (idbInstance) return Promise.resolve(idbInstance);
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: "k" });
          }
        };
        req.onsuccess = function () {
          idbInstance = req.result;
          resolve(idbInstance);
        };
        req.onerror = function () {
          idbUnavailable = true;
          resolve(null);
        };
      } catch {
        idbUnavailable = true;
        resolve(null);
      }
    });
  }

  function cacheGetMemory(key) {
    if (!localCache.has(key)) return null;
    var val = localCache.get(key);
    localCache.delete(key);
    localCache.set(key, val);
    return val;
  }

  function cacheSetMemory(key, val) {
    if (localCache.has(key)) localCache.delete(key);
    if (localCache.size >= LOCAL_CACHE_MAX) {
      var oldest = localCache.keys().next().value;
      if (oldest !== undefined) localCache.delete(oldest);
    }
    localCache.set(key, val);
  }

  var idbWriteQueue = new Map();
  var idbFlushTimer = null;

  function flushIdbWriteQueue() {
    idbFlushTimer = null;
    if (idbWriteQueue.size === 0) return;
    var batch = Array.from(idbWriteQueue.entries());
    idbWriteQueue.clear();
    openCacheDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction(IDB_STORE, "readwrite");
        var store = tx.objectStore(IDB_STORE);
        var now = Date.now();
        for (var i = 0; i < batch.length; i++) {
          store.put({ k: batch[i][0], v: batch[i][1], ts: now });
        }
      } catch {
        // Ignore quota / incognito errors
      }
    });
  }

  function cachePersistIdb(key, val) {
    if (idbUnavailable || typeof indexedDB === "undefined") return;
    idbWriteQueue.set(key, val);
    if (!idbFlushTimer) {
      idbFlushTimer = setTimeout(flushIdbWriteQueue, 120);
    }
  }

  function hydrateMemoryCacheFromIdb() {
    openCacheDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction(IDB_STORE, "readonly");
        var store = tx.objectStore(IDB_STORE);
        var req = store.openCursor();
        var now = Date.now();
        var loaded = 0;
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor || loaded >= 1500) return;
          var rec = cursor.value;
          if (rec && rec.k && rec.v && now - (rec.ts || 0) < IDB_TTL_MS) {
            if (!localCache.has(rec.k)) {
              cacheSetMemory(rec.k, rec.v);
              loaded++;
            }
          }
          cursor.continue();
        };
      } catch {
        // Ignore
      }
    });
  }

  function clearAllCaches() {
    localCache.clear();
    idbWriteQueue.clear();
    if (idbFlushTimer) {
      clearTimeout(idbFlushTimer);
      idbFlushTimer = null;
    }
    openCacheDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
      } catch {
        // Ignore
      }
    });
  }

  // DOM Text & Tooltip Translation state
  var entriesByElement = new Map();
  var allEntries = [];
  var trackedNodes = new WeakSet();
  var trackedAttrEntries = new WeakMap(); // el -> Map<attrName, entry>
  var entryByTextNode = new WeakMap(); // textNode -> entry (for characterData updates)
  var observedShadowRoots = new WeakSet();
  var pendingBySource = new Map();
  var inFlightSources = new Set();
  var activeRequests = 0;
  var MAX_CONCURRENCY = 4;
  var MAX_CONCURRENCY_AI = 2;
  var pendingNarrowFixes = [];
  var narrowFixRafId = null;
  var flushTimer = null;
  var currentEpoch = 1;
  var mutationObserver = null;

  function scheduleNarrowInlineFix(el, text, origCore) {
    // Fast skip before queueing: matches applyNarrowInlineFix early-return guards (skips novel paragraphs completely)
    if (!el || !el.classList || !text || text.length > 28 || /\n/.test(text)) return;
    if (origCore && origCore.length > 12) return;
    pendingNarrowFixes.push([el, text, origCore]);
    if (narrowFixRafId !== null) return;
    var raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : function (cb) { return setTimeout(cb, 16); };
    narrowFixRafId = raf(function () {
      narrowFixRafId = null;
      var items = pendingNarrowFixes;
      pendingNarrowFixes = [];
      for (var i = 0; i < items.length; i++) {
        applyNarrowInlineFix(items[i][0], items[i][1], items[i][2]);
      }
    });
  }

  // Manga Image Overlay & Sequential Context Queue state
  var overlayPortal = null;
  var trackedImages = new Map();
  var imgIntersectionObserver = null;
  var imgResizeObserver = null;
  var imgScanTimer = null;
  var toastTimer = null;
  var mangaQueue = [];
  var mangaQueueRunning = false;
  var activePeekKey = false;
  var extensionContextDead = false;

  function isExtensionContextValid() {
    if (extensionContextDead) return false;
    try {
      return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    } catch (_e) {
      return false;
    }
  }

  function handleInvalidatedContext() {
    if (extensionContextDead) return;
    extensionContextDead = true;
    pageActive = false;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (imgScanTimer) {
      clearTimeout(imgScanTimer);
      imgScanTimer = null;
    }
    mangaQueue.length = 0;
    mangaQueueRunning = false;
    try {
      if (mutationObserver) mutationObserver.disconnect();
    } catch (_e) {}
    try {
      if (imgIntersectionObserver) imgIntersectionObserver.disconnect();
    } catch (_e) {}
    try {
      if (imgResizeObserver) imgResizeObserver.disconnect();
    } catch (_e) {}
    trackedImages.forEach(function (st) {
      if (st) {
        st.loading = false;
        st.queued = false;
        st.progressText = "";
        if (st.watchdogTimer) {
          clearTimeout(st.watchdogTimer);
          st.watchdogTimer = null;
        }
      }
    });
  }

  function showToast(msg, durationMs) {
    var toast = document.getElementById("vl-ext-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "vl-ext-toast";
      toast.setAttribute("data-vl-skip", "1");
      document.documentElement.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add("vl-show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove("vl-show");
    }, durationMs || 3200);
  }

  function shouldSkipText(raw) {
    var text = String(raw || "").replace(/\s+/g, " ").trim();
    if (!text) return true;
    var hasHanzi = HANZI_RE.test(text);
    var hasKana = KANA_RE.test(text);
    var hasCjk = CJK_RE.test(text);

    // Ignore URLs, emails, @usernames, pure symbols/numbers, and Latin-only hashtags
    if (/^(?:https?:\/\/|www\.)\S+$/i.test(text)) return true;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return true;
    if (/^@[\w.\-]+$/.test(text)) return true;
    if (/^#[\w.\-]+$/.test(text)) return true;
    if (/^[\d\s.,:/\-–—|+()[\]{}%$€£¥#@!?*~•·"'`<>_=\\]+$/.test(text)) return true;

    // Strict Chinese mode (e.g., Pixiv Chinese-to-Vietnamese):
    // Skip strings without Hanzi, and skip Japanese strings containing Hiragana/Katakana so Kanji isn't mistranslated!
    if (settings.sourceLang === "zh") {
      if (!hasHanzi) return true;
      if (hasKana) return true;
      return false;
    }

    if (!hasCjk && text.length < 2) return true;
    if (!hasCjk && VIETNAMESE_DIACRITIC_RE.test(text)) return true;
    if (!hasCjk && !LATIN_WORD_RE.test(text)) return true;
    return false;
  }

  function splitWhitespace(raw) {
    var m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m) return { lead: "", core: raw.trim(), trail: "" };
    return { lead: m[1], core: m[2].replace(/\s+/g, " ").trim(), trail: m[3] };
  }

  function makeCacheKey(text) {
    return settings.styleProfile + "|" + (settings.readingMode || "thuanviet") + "|" + (settings.offlineMtEngine || "moxhimt-30") + "|" + settings.sourceLang + "|" + text;
  }

  function isSkippedElement(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (SKIP_TAGS.has(cur.tagName)) return true;
      if (cur.isContentEditable || cur.getAttribute("contenteditable") === "true") return true;
      if (cur.hasAttribute("data-vl-skip")) return true;
      if (cur.id === "vl-ext-overlay-portal" || cur.id === "vl-ext-toast") return true;
      if (
        cur.classList &&
        (cur.classList.contains("vl-ext-bilingual-block") ||
          cur.classList.contains("vl-ext-bilingual-inline"))
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isFloatingTooltipElement(el) {
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      var role = cur.getAttribute("role");
      if (role === "tooltip" || role === "dialog" || role === "status") return true;
      if (
        cur.hasAttribute("data-popper-placement") ||
        cur.hasAttribute("data-floating-ui-portal") ||
        cur.hasAttribute("data-tippy-root")
      ) {
        return true;
      }
      var cls = typeof cur.className === "string" ? cur.className : "";
      if (TOOLTIP_HINT_RE.test(cls) || TOOLTIP_HINT_RE.test(cur.id || "")) return true;
      if (cur.parentElement === document.body) {
        try {
          var cs = window.getComputedStyle(cur);
          if ((cs.position === "fixed" || cs.position === "absolute") && Number(cs.zIndex || 0) >= 10) {
            return true;
          }
        } catch {
          // Ignore
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  function getOrigAttrStorageName(attrName) {
    if (attrName === "title") return "data-orig-title";
    return "data-orig-" + attrName;
  }

  function removeBilingualNode(entry) {
    if (entry.bilingualNode && entry.bilingualNode.parentNode) {
      entry.bilingualNode.parentNode.removeChild(entry.bilingualNode);
    }
    entry.bilingualNode = null;
  }

  function clearNarrowInlineFix(el) {
    if (!el || !el.classList) return;
    el.classList.remove("vl-ext-vn-nowrap-fix");
    var cur = el.parentElement;
    for (var depth = 0; cur && depth < 2; depth++) {
      if (cur.classList && cur.getAttribute("data-vl-nowrap-fix") === "1") {
        cur.classList.remove("vl-ext-vn-nowrap-fix");
        cur.removeAttribute("data-vl-nowrap-fix");
      }
      cur = cur.parentElement;
    }
  }

  function applyNarrowInlineFix(el, text, origCore) {
    if (!el || !el.classList || !text || text.length > 28 || /\n/.test(text)) return;
    if (origCore && origCore.length > 12) return;
    if (
      BLOCK_TAGS.has(el.tagName) &&
      el.querySelector &&
      el.querySelector("p,ul,ol,table,section,article,h1,h2,h3,h4,h5,h6")
    ) {
      return;
    }
    try {
      var rect = el.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.width >= 150) return;
      var cs = window.getComputedStyle(el);
      var fontSize = parseFloat(cs.fontSize) || 12;
      var lineH = parseFloat(cs.lineHeight);
      if (!Number.isFinite(lineH) || lineH <= 0) lineH = fontSize * 1.35;
      var inNavOrChrome = Boolean(
        el.closest &&
          el.closest(
            "nav, header, [role='navigation'], [role='menubar'], [role='tablist'], [role='menuitem'], [role='tab'], button, a, li"
          )
      );
      var heightThreshold = inNavOrChrome ? lineH * 1.65 : lineH * 1.95;
      var wrappedTall =
        rect.height > heightThreshold ||
        (rect.width < fontSize * 2.6 && text.length >= 4) ||
        (rect.width < 64 && rect.height > rect.width * 1.25);
      if (wrappedTall) {
        el.classList.add("vl-ext-vn-nowrap-fix");
        var anc = el.parentElement;
        for (var depth = 0; anc && depth < 2; depth++) {
          if (!anc.classList) break;
          var tag = anc.tagName;
          if (
            tag !== "A" &&
            tag !== "SPAN" &&
            tag !== "BUTTON" &&
            tag !== "LI" &&
            tag !== "DIV" &&
            tag !== "LABEL" &&
            tag !== "P"
          ) {
            break;
          }
          var ancText = (anc.textContent || "").trim();
          if (ancText.length > 36) break;
          if (anc.querySelector && anc.querySelector("table,section,article,ul,ol,h1,h2,h3")) break;
          var pRect = anc.getBoundingClientRect();
          if (
            pRect &&
            pRect.width > 0 &&
            pRect.width < 145 &&
            (pRect.height > heightThreshold || pRect.width < fontSize * 3.2)
          ) {
            anc.classList.add("vl-ext-vn-nowrap-fix");
            anc.setAttribute("data-vl-nowrap-fix", "1");
          }
          anc = anc.parentElement;
        }
      }
    } catch {
      // Ignore
    }
  }

  function applyEntryDisplay(entry) {
    isApplyingTranslation++;
    try {
      // Attribute tooltip entry (title, aria-label, data-tooltip, data-original-title, data-title)
      if (entry.kind === "attr") {
        if (!entry.el || !entry.el.isConnected) return;
        var nextAttrVal =
          !pageActive || settings.displayMode === "original" || !entry.translated
            ? entry.originalRaw
            : entry.translated;
        if (entry.el.getAttribute(entry.attrName) !== nextAttrVal) {
          entry.el.setAttribute(entry.attrName, nextAttrVal);
        }
        return;
      }

      // Grouped inline sentence entry (keeps LuatNhan & compound phrases intact across <span>/<b>/<i>)
      if (entry.kind === "group") {
        if (!entry.parentEl || !entry.parentEl.isConnected || !entry.nodes || entry.nodes.length === 0) {
          return;
        }
        if (!pageActive || settings.displayMode === "original" || !entry.translated) {
          removeBilingualNode(entry);
          entry.parentEl.classList.remove("vl-ext-vn-wrap");
          clearNarrowInlineFix(entry.parentEl);
          for (var g = 0; g < entry.nodes.length; g++) {
            var gn = entry.nodes[g];
            if (gn.node && gn.node.parentNode && gn.node.nodeValue !== gn.originalRaw) {
              gn.node.nodeValue = gn.originalRaw;
            }
          }
          return;
        }

        if (settings.displayMode === "replace") {
          removeBilingualNode(entry);
          entry.parentEl.classList.add("vl-ext-vn-wrap");
          var firstNode = entry.nodes[0];
          var replacedGroup = entry.lead + entry.translated + entry.trail;
          if (firstNode.node && firstNode.node.parentNode && firstNode.node.nodeValue !== replacedGroup) {
            firstNode.node.nodeValue = replacedGroup;
          }
          for (var g2 = 1; g2 < entry.nodes.length; g2++) {
            var trailNode = entry.nodes[g2];
            if (trailNode.node && trailNode.node.parentNode && trailNode.node.nodeValue !== "") {
              trailNode.node.nodeValue = "";
            }
          }
          scheduleNarrowInlineFix(entry.parentEl, entry.translated, entry.core);
          return;
        }

        if (settings.displayMode === "bilingual") {
          for (var g3 = 0; g3 < entry.nodes.length; g3++) {
            var bn = entry.nodes[g3];
            if (bn.node && bn.node.parentNode && bn.node.nodeValue !== bn.originalRaw) {
              bn.node.nodeValue = bn.originalRaw;
            }
          }
          var isInlineHost = entry.parentEl.tagName === "A" || !BLOCK_TAGS.has(entry.parentEl.tagName);
          var bText = isInlineHost && entry.core.length < 32 ? "(" + entry.translated + ")" : entry.translated;
          var bClass = isInlineHost && entry.core.length < 32 ? "vl-ext-bilingual-inline" : "vl-ext-bilingual-block";
          if (!entry.bilingualNode) {
            var gSpan = document.createElement("span");
            gSpan.className = bClass;
            gSpan.setAttribute("data-vl-skip", "1");
            gSpan.textContent = bText;
            entry.bilingualNode = gSpan;
            entry.parentEl.appendChild(gSpan);
          } else {
            entry.bilingualNode.className = bClass;
            entry.bilingualNode.textContent = bText;
          }
        }
        return;
      }

      // Standard single TextNode entry (proven original flow)
      if (!entry.node || !entry.node.parentNode) return;

      if (!pageActive || settings.displayMode === "original" || !entry.translated) {
        removeBilingualNode(entry);
        if (entry.parentEl && entry.parentEl.classList) {
          entry.parentEl.classList.remove("vl-ext-vn-wrap");
          clearNarrowInlineFix(entry.parentEl);
        }
        if (entry.node.nodeValue !== entry.originalRaw) {
          entry.node.nodeValue = entry.originalRaw;
        }
        return;
      }

      if (settings.displayMode === "replace") {
        removeBilingualNode(entry);
        if (entry.parentEl && entry.parentEl.classList) {
          entry.parentEl.classList.add("vl-ext-vn-wrap");
        }
        var replaced = entry.lead + entry.translated + entry.trail;
        if (entry.node.nodeValue !== replaced) {
          entry.node.nodeValue = replaced;
        }
        scheduleNarrowInlineFix(entry.parentEl, entry.translated, entry.core);
        return;
      }

      if (settings.displayMode === "bilingual") {
        if (entry.node.nodeValue !== entry.originalRaw) {
          entry.node.nodeValue = entry.originalRaw;
        }
        var parentTag = entry.parentEl ? entry.parentEl.tagName : "";
        var insideHeading = Boolean(
          entry.parentEl && entry.parentEl.closest && entry.parentEl.closest("h1,h2,h3,h4,h5,h6")
        );
        var isShortInline = entry.core.length < 32 && !BLOCK_TAGS.has(parentTag) && !insideHeading;
        var bilingualText = isShortInline ? "(" + entry.translated + ")" : entry.translated;
        var bilingualClass = isShortInline ? "vl-ext-bilingual-inline" : "vl-ext-bilingual-block";

        if (!entry.bilingualNode) {
          var span = document.createElement("span");
          span.className = bilingualClass;
          span.setAttribute("data-vl-skip", "1");
          span.textContent = bilingualText;
          entry.bilingualNode = span;
          if (entry.node.nextSibling) {
            entry.node.parentNode.insertBefore(span, entry.node.nextSibling);
          } else {
            entry.node.parentNode.appendChild(span);
          }
        } else {
          entry.bilingualNode.className = bilingualClass;
          entry.bilingualNode.textContent = bilingualText;
        }
      }
    } finally {
      isApplyingTranslation = Math.max(0, isApplyingTranslation - 1);
    }
  }

  function applyAllDisplayModes() {
    for (var i = 0; i < allEntries.length; i++) {
      applyEntryDisplay(allEntries[i]);
    }
    if (translatedTitle) {
      document.title =
        !pageActive || settings.displayMode === "original" ? originalTitle : translatedTitle;
    }
  }

  function enqueueEntry(entry, urgent) {
    if (!pageActive || !entry || !entry.core) return;
    var key = makeCacheKey(entry.core);
    var cached = cacheGetMemory(key);
    if (cached) {
      entry.translated = cached;
      applyEntryDisplay(entry);
      return;
    }

    var set = pendingBySource.get(entry.core);
    if (!set) {
      set = new Set();
      pendingBySource.set(entry.core, set);
    }
    set.add(entry);

    if (inFlightSources.has(entry.core)) return;

    if (entry.parentEl && entry.kind !== "attr") {
      entry.parentEl.classList.add("vl-ext-translating");
    }
    var isOfflineOnly = settings.styleProfile === "vietphrase";
    scheduleFlush(urgent ? 8 : (isOfflineOnly ? 20 : 50));
  }

  function scheduleFlush(delayMs) {
    var wait = typeof delayMs === "number" ? delayMs : 25;
    if (flushTimer) {
      if (wait <= 15) {
        clearTimeout(flushTimer);
        flushTimer = null;
      } else {
        return;
      }
    }
    flushTimer = setTimeout(function () {
      flushTimer = null;
      drainQueue();
    }, wait);
  }

  function drainQueue() {
    if (!isExtensionContextValid()) {
      handleInvalidatedContext();
      return;
    }
    if (!pageActive) return;
    var isOfflineOnly = settings.styleProfile === "vietphrase";
    var maxConc = isOfflineOnly ? MAX_CONCURRENCY : MAX_CONCURRENCY_AI;
    var maxItems = isOfflineOnly ? 48 : 22;
    var maxChars = isOfflineOnly ? 6000 : 2800;
    while (activeRequests < maxConc && pendingBySource.size > 0) {
      var batchTexts = [];
      var batchMap = new Map();
      var totalChars = 0;

      for (var item of pendingBySource.entries()) {
        var src = item[0];
        var set = item[1];
        if (inFlightSources.has(src)) continue;
        if (batchTexts.length >= maxItems || (batchTexts.length > 0 && totalChars + src.length > maxChars)) {
          break;
        }
        batchTexts.push(src);
        batchMap.set(src, set);
        totalChars += src.length;
      }

      if (batchTexts.length === 0) break;

      for (var i = 0; i < batchTexts.length; i++) {
        pendingBySource.delete(batchTexts[i]);
        inFlightSources.add(batchTexts[i]);
      }

      sendBatch(batchTexts, batchMap, currentEpoch);
    }
  }

  function sendBatch(batchTexts, batchMap, epoch) {
    if (!isExtensionContextValid()) {
      handleInvalidatedContext();
      return;
    }
    activeRequests++;
    try {
      chrome.runtime.sendMessage(
        {
          type: "vl:translate-texts",
          texts: batchTexts,
          styleProfile: settings.styleProfile,
          readingMode: settings.readingMode || "thuanviet",
          offlineMtEngine: settings.offlineMtEngine || "moxhimt-30",
          sourceLang: settings.sourceLang,
          glossary: settings.glossary
        },
        function (resp) {
          activeRequests = Math.max(0, activeRequests - 1);
          for (var k = 0; k < batchTexts.length; k++) {
            inFlightSources.delete(batchTexts[k]);
          }

          var runtimeErr = null;
          try {
            runtimeErr = chrome && chrome.runtime ? chrome.runtime.lastError : null;
          } catch (_e) {
            handleInvalidatedContext();
            return;
          }

          if (runtimeErr || !resp || !resp.ok) {
            var rtMsg = runtimeErr && runtimeErr.message ? runtimeErr.message : "";
            if (/Extension context invalidated/i.test(rtMsg)) {
              handleInvalidatedContext();
              return;
            }
            var errMsg = (resp && resp.error) || "Không thể dịch trang lúc này.";
            showToast(errMsg, 4000);
            batchMap.forEach(function (entries) {
              entries.forEach(function (entry) {
                entry.queued = false;
                if (entry.parentEl) entry.parentEl.classList.remove("vl-ext-translating");
              });
            });
            return;
          }

          if (epoch !== currentEpoch) return;
          var translations = Array.isArray(resp.translations) ? resp.translations : [];

          for (var i = 0; i < batchTexts.length; i++) {
            var src = batchTexts[i];
            var tr = typeof translations[i] === "string" ? translations[i].trim() : "";
            if (tr) {
              var ck = makeCacheKey(src);
              cacheSetMemory(ck, tr);
              cachePersistIdb(ck, tr);
              if (src === originalTitle.trim()) {
                translatedTitle = tr;
                if (pageActive && settings.displayMode !== "original") {
                  document.title = tr;
                }
              }
            }

            var entries = batchMap.get(src);
            if (entries) {
              entries.forEach(function (entry) {
                if (entry.parentEl) entry.parentEl.classList.remove("vl-ext-translating");
                if (tr) {
                  entry.translated = tr;
                  applyEntryDisplay(entry);
                }
              });
            }

            var waiting = pendingBySource.get(src);
            if (waiting) {
              pendingBySource.delete(src);
              waiting.forEach(function (entry) {
                if (entry.parentEl) entry.parentEl.classList.remove("vl-ext-translating");
                if (tr) {
                  entry.translated = tr;
                  applyEntryDisplay(entry);
                }
              });
            }
          }

          if (pendingBySource.size > 0) {
            drainQueue();
          }
        }
      );
    } catch (_sendErr) {
      activeRequests = Math.max(0, activeRequests - 1);
      for (var k = 0; k < batchTexts.length; k++) {
        inFlightSources.delete(batchTexts[k]);
      }
      handleInvalidatedContext();
    }
  }

  var textObserver = new IntersectionObserver(
    function (intersections) {
      if (!pageActive) return;
      for (var i = 0; i < intersections.length; i++) {
        var io = intersections[i];
        if (!io.isIntersecting) continue;
        var el = io.target;
        var list = entriesByElement.get(el);
        if (list) {
          for (var j = 0; j < list.length; j++) {
            var entry = list[j];
            if (!entry.queued) {
              entry.queued = true;
              enqueueEntry(entry, false);
            }
          }
        }
        textObserver.unobserve(el);
      }
    },
    { rootMargin: "600px 0px 900px 0px", threshold: 0.01 }
  );

  function registerTooltipAttributes(el, urgent) {
    if (!el || el.nodeType !== 1 || isSkippedElement(el)) return;
    var elMap = trackedAttrEntries.get(el);

    for (var i = 0; i < TOOLTIP_ATTRS.length; i++) {
      var attrName = TOOLTIP_ATTRS[i];
      if (!el.hasAttribute(attrName)) continue;
      var curVal = el.getAttribute(attrName) || "";
      var origStorageAttr = getOrigAttrStorageName(attrName);
      var savedOrig = el.getAttribute(origStorageAttr);

      // Determine the true untranslated source string
      var existingEntry = elMap ? elMap.get(attrName) : null;
      if (existingEntry) {
        // Already translated to current value -> skip
        if (curVal === existingEntry.translated || curVal === existingEntry.originalRaw) {
          if (urgent && pageActive && !existingEntry.translated) {
            existingEntry.queued = true;
            enqueueEntry(existingEntry, true);
          }
          continue;
        }
        // Host page dynamically changed the tooltip attribute to a new string -> re-translate!
        if (!shouldSkipText(curVal)) {
          el.setAttribute(origStorageAttr, curVal);
          existingEntry.originalRaw = curVal;
          existingEntry.core = curVal.replace(/\s+/g, " ").trim();
          existingEntry.translated = "";
          existingEntry.queued = false;
          if (pageActive) {
            existingEntry.queued = true;
            enqueueEntry(existingEntry, true);
          }
        }
        continue;
      }

      var rawSource = savedOrig || curVal;
      if (shouldSkipText(rawSource)) continue;
      var core = rawSource.replace(/\s+/g, " ").trim();
      if (!core || shouldSkipText(core)) continue;

      if (!savedOrig) {
        isApplyingTranslation++;
        try {
          el.setAttribute(origStorageAttr, rawSource);
        } finally {
          isApplyingTranslation = Math.max(0, isApplyingTranslation - 1);
        }
      }

      var entry = {
        kind: "attr",
        el: el,
        parentEl: el,
        attrName: attrName,
        originalRaw: rawSource,
        lead: "",
        core: core,
        trail: "",
        translated: "",
        bilingualNode: null,
        queued: false
      };

      if (!elMap) {
        elMap = new Map();
        trackedAttrEntries.set(el, elMap);
      }
      elMap.set(attrName, entry);
      allEntries.push(entry);

      var arr = entriesByElement.get(el);
      if (!arr) {
        arr = [];
        entriesByElement.set(el, arr);
        if (pageActive && !urgent) textObserver.observe(el);
      }
      arr.push(entry);

      if (pageActive) {
        if (urgent || isFloatingTooltipElement(el)) {
          entry.queued = true;
          enqueueEntry(entry, true);
        } else {
          var rect = el.getBoundingClientRect();
          if (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top < window.innerHeight + 350 &&
            rect.bottom > -250
          ) {
            entry.queued = true;
            enqueueEntry(entry, false);
          }
        }
      }
    }
  }

  /**
   * Attempts to group multiple adjacent inline Chinese TextNodes inside a single block/link
   * (e.g. <p>他对着<b>林风</b>说</p> or <a><span>第十二章</span><span> 新的开始</span></a>)
   * so LuatNhan & compound phrases match across inline tag boundaries cleanly.
   */
  function tryRegisterInlineBlockGroup(containerEl, urgent) {
    if (!containerEl || containerEl.nodeType !== 1 || isSkippedElement(containerEl)) return false;
    var tag = containerEl.tagName;
    if (!BLOCK_TAGS.has(tag) && tag !== "A") return false;
    if (containerEl.childNodes.length < 2 || containerEl.childNodes.length > 24) return false;

    var textNodes = [];
    var hasInlineChild = false;
    var stack = [];
    for (var c = containerEl.childNodes.length - 1; c >= 0; c--) {
      stack.push(containerEl.childNodes[c]);
    }

    while (stack.length > 0) {
      var cur = stack.pop();
      if (cur.nodeType === 3) {
        if (trackedNodes.has(cur)) return false;
        if ((cur.nodeValue || "").trim()) {
          textNodes.push(cur);
        }
      } else if (cur.nodeType === 1) {
        if (isSkippedElement(cur)) return false;
        // Never flatten across nested blocks, links (unless container itself is <a>), or media/controls
        if (!INLINE_GROUP_TAGS.has(cur.tagName)) return false;
        hasInlineChild = true;
        for (var k = cur.childNodes.length - 1; k >= 0; k--) {
          stack.push(cur.childNodes[k]);
        }
      }
    }

    if (!hasInlineChild || textNodes.length < 2) return false;

    var combinedRaw = "";
    for (var i = 0; i < textNodes.length; i++) {
      combinedRaw += textNodes[i].nodeValue || "";
    }
    // Only group inline sentences that actually contain Hanzi (prevents disrupting multi-span English/icon UI widgets)
    if (!HANZI_RE.test(combinedRaw)) return false;
    if (shouldSkipText(combinedRaw)) return false;

    var parts = splitWhitespace(combinedRaw);
    if (!parts.core || shouldSkipText(parts.core)) return false;

    var nodeSnapshots = [];
    for (var j = 0; j < textNodes.length; j++) {
      trackedNodes.add(textNodes[j]);
      nodeSnapshots.push({ node: textNodes[j], originalRaw: textNodes[j].nodeValue || "" });
    }

    var entry = {
      kind: "group",
      node: textNodes[0],
      nodes: nodeSnapshots,
      parentEl: containerEl,
      originalRaw: combinedRaw,
      lead: parts.lead,
      core: parts.core,
      trail: parts.trail,
      translated: "",
      bilingualNode: null,
      queued: false
    };

    for (var m = 0; m < textNodes.length; m++) {
      entryByTextNode.set(textNodes[m], entry);
    }
    allEntries.push(entry);

    var arr = entriesByElement.get(containerEl);
    if (!arr) {
      arr = [];
      entriesByElement.set(containerEl, arr);
      if (pageActive && !urgent) textObserver.observe(containerEl);
    }
    arr.push(entry);

    if (pageActive) {
      if (urgent || isFloatingTooltipElement(containerEl)) {
        entry.queued = true;
        enqueueEntry(entry, true);
      } else {
        var rect = containerEl.getBoundingClientRect();
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.top < window.innerHeight + 350 &&
          rect.bottom > -250
        ) {
          entry.queued = true;
          enqueueEntry(entry, false);
        }
      }
    }
    return true;
  }

  function registerTextNode(textNode, urgent) {
    if (trackedNodes.has(textNode)) return;
    var parentEl = textNode.parentElement;
    if (!parentEl || isSkippedElement(parentEl)) return;

    var raw = textNode.nodeValue || "";
    if (shouldSkipText(raw)) return;

    var parts = splitWhitespace(raw);
    if (!parts.core || shouldSkipText(parts.core)) return;

    trackedNodes.add(textNode);
    var entry = {
      kind: "text",
      node: textNode,
      parentEl: parentEl,
      originalRaw: raw,
      lead: parts.lead,
      core: parts.core,
      trail: parts.trail,
      translated: "",
      bilingualNode: null,
      queued: false
    };
    entryByTextNode.set(textNode, entry);
    allEntries.push(entry);

    var arr = entriesByElement.get(parentEl);
    if (!arr) {
      arr = [];
      entriesByElement.set(parentEl, arr);
      if (pageActive && !urgent) textObserver.observe(parentEl);
    }
    arr.push(entry);

    if (pageActive) {
      var isTooltip = Boolean(urgent || isFloatingTooltipElement(parentEl));
      if (isTooltip) {
        entry.queued = true;
        enqueueEntry(entry, true);
      } else {
        var rect = parentEl.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0 && parentEl.parentElement) {
          rect = parentEl.parentElement.getBoundingClientRect();
        }
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.top < window.innerHeight + 350 &&
          rect.bottom > -250
        ) {
          entry.queued = true;
          enqueueEntry(entry, false);
        }
      }
    }
  }

  function observeShadowRoot(shadowRoot) {
    if (!shadowRoot || observedShadowRoots.has(shadowRoot)) return;
    observedShadowRoots.add(shadowRoot);
    try {
      var obs = new MutationObserver(handleMutations);
      obs.observe(shadowRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "src", "srcset", "data-src",
          "title", "aria-label", "data-tooltip", "data-original-title", "data-title",
          "aria-hidden", "style", "class"
        ]
      });
    } catch {
      // Ignore closed/restricted shadow roots
    }
  }

  function scanTextRoot(root, urgent) {
    if (!root) return;
    var isUrgent = Boolean(urgent || (root.nodeType === 1 && isFloatingTooltipElement(root)));

    // 1. Scan element tooltip attributes, inline block groups, and open Shadow DOM roots
    if (root.nodeType === 1) {
      registerTooltipAttributes(root, isUrgent);
      tryRegisterInlineBlockGroup(root, isUrgent);
      if (root.shadowRoot) {
        observeShadowRoot(root.shadowRoot);
        scanTextRoot(root.shadowRoot, isUrgent);
      }
    }

    var elWalker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null);
    var el;
    while ((el = elWalker.nextNode())) {
      if (isSkippedElement(el)) continue;
      registerTooltipAttributes(el, isUrgent);
      if (BLOCK_TAGS.has(el.tagName) || el.tagName === "A") {
        tryRegisterInlineBlockGroup(el, isUrgent);
      }
      if (el.shadowRoot) {
        observeShadowRoot(el.shadowRoot);
        scanTextRoot(el.shadowRoot, isUrgent);
      }
    }

    // 2. Scan remaining standard TextNodes (skips nodes already claimed by inline groups)
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      registerTextNode(node, isUrgent);
    }
  }

  function scanFloatingPortalsUrgent() {
    if (!pageActive || !document.body) return;
    var tooltipNodes = document.querySelectorAll(
      '[role="tooltip"], [data-popper-placement], [data-floating-ui-portal], [data-tippy-root]'
    );
    for (var i = 0; i < tooltipNodes.length; i++) {
      if (!isSkippedElement(tooltipNodes[i])) {
        scanTextRoot(tooltipNodes[i], true);
      }
    }
    // Check trailing direct children of document.body (React Portal / Pixiv floating title popups)
    var children = document.body.children;
    var start = Math.max(0, children.length - 8);
    for (var j = start; j < children.length; j++) {
      var child = children[j];
      if (!isSkippedElement(child) && isFloatingTooltipElement(child)) {
        scanTextRoot(child, true);
      }
    }
  }

  var activeDomScanTask = null;

  function startPageTranslation() {
    pageActive = true;
    hydrateMemoryCacheFromIdb();
    if (activeDomScanTask && typeof activeDomScanTask.cancel === "function") {
      activeDomScanTask.cancel();
      activeDomScanTask = null;
    }
    if (originalTitle && !shouldSkipText(originalTitle)) {
      enqueueEntry(
        {
          kind: "title",
          node: null,
          parentEl: null,
          originalRaw: originalTitle,
          lead: "",
          core: originalTitle.trim(),
          trail: "",
          translated: "",
          bilingualNode: null,
          queued: true
        },
        false
      );
    }

    var chunker = typeof globalThis !== "undefined" ? globalThis.VietLensDOMChunker : null;
    if (chunker && typeof chunker.scanRootInChunks === "function" && document.body) {
      activeDomScanTask = chunker.scanRootInChunks(
        document.body,
        {
          isSkippedElement: isSkippedElement,
          onElement: function (el) {
            registerTooltipAttributes(el, false);
            if (BLOCK_TAGS.has(el.tagName) || el.tagName === "A") {
              tryRegisterInlineBlockGroup(el, false);
            }
            if (el.shadowRoot) {
              observeShadowRoot(el.shadowRoot);
              scanTextRoot(el.shadowRoot, false);
            }
          },
          onTextNode: function (node) {
            registerTextNode(node, false);
          }
        },
        {
          budgetMs: 12,
          maxPerSlice: 400,
          onComplete: function () {
            activeDomScanTask = null;
            if (!pageActive) return;
            for (var i = 0; i < allEntries.length; i++) {
              var entry = allEntries[i];
              if (entry.translated) {
                applyEntryDisplay(entry);
              } else if (!entry.queued && entry.parentEl) {
                textObserver.observe(entry.parentEl);
              }
            }
          }
        }
      );
      return allEntries.length;
    }

    scanTextRoot(document.body, false);

    for (var i = 0; i < allEntries.length; i++) {
      var entry = allEntries[i];
      if (entry.translated) {
        applyEntryDisplay(entry);
      } else if (!entry.queued && entry.parentEl) {
        textObserver.observe(entry.parentEl);
      }
    }
    return allEntries.length;
  }

  function stopPageTranslation() {
    pageActive = false;
    if (activeDomScanTask && typeof activeDomScanTask.cancel === "function") {
      activeDomScanTask.cancel();
      activeDomScanTask = null;
    }
    pendingBySource.clear();
    applyAllDisplayModes();
  }

  function retranslateTranslatedImages(reuseLayer1Layout) {
    trackedImages.forEach(function (st, img) {
      if (st && st.translated && !st.loading) {
        translateSingleImage(img, true, null, {
          reuseLayer1Layout: Boolean(reuseLayer1Layout)
        });
      }
    });
  }

  function retranslatePage() {
    currentEpoch++;
    pendingBySource.clear();
    inFlightSources.clear();
    clearAllCaches();
    for (var i = 0; i < allEntries.length; i++) {
      var entry = allEntries[i];
      entry.translated = "";
      entry.queued = false;
      applyEntryDisplay(entry);
      if (pageActive && entry.parentEl) {
        textObserver.observe(entry.parentEl);
      }
    }
    retranslateTranslatedImages();
  }

  // =========================================================================
  // MANGA / MANHUA IMAGE TRANSLATION OVERLAY 2.1
  // Adaptive colors + organic bubble shapes + auto-fit (zero overflow) + Hold-to-Peek
  // =========================================================================

  function ensurePortal() {
    if (overlayPortal && overlayPortal.isConnected) return overlayPortal;
    overlayPortal = document.createElement("div");
    overlayPortal.id = "vl-ext-overlay-portal";
    overlayPortal.setAttribute("data-vl-skip", "1");
    (document.documentElement || document.body).appendChild(overlayPortal);
    return overlayPortal;
  }

  function isEligibleMangaImage(img) {
    if (!img || img.tagName !== "IMG") return false;
    var src = img.currentSrc || img.src || "";
    if (!src || src.startsWith("data:image/svg")) return false;
    var rect = img.getBoundingClientRect();
    var w = Math.max(rect.width, img.naturalWidth || 0);
    var h = Math.max(rect.height, img.naturalHeight || 0);
    return w >= 240 && h >= 240 && rect.width >= 180 && rect.height >= 180;
  }

  function getRenderedImageBox(img) {
    var rect = img.getBoundingClientRect();
    var left = rect.left;
    var top = rect.top;
    var width = rect.width;
    var height = rect.height;
    try {
      var cs = window.getComputedStyle ? window.getComputedStyle(img) : null;
      if (cs) {
        var pl = parseFloat(cs.paddingLeft) || 0;
        var pr = parseFloat(cs.paddingRight) || 0;
        var pt = parseFloat(cs.paddingTop) || 0;
        var pb = parseFloat(cs.paddingBottom) || 0;
        var bl = parseFloat(cs.borderLeftWidth) || 0;
        var br = parseFloat(cs.borderRightWidth) || 0;
        var bt = parseFloat(cs.borderTopWidth) || 0;
        var bb = parseFloat(cs.borderBottomWidth) || 0;
        var cLeft = left + bl + pl;
        var cTop = top + bt + pt;
        var cW = Math.max(1, width - bl - br - pl - pr);
        var cH = Math.max(1, height - bt - bb - pt - pb);
        left = cLeft;
        top = cTop;
        width = cW;
        height = cH;

        var fit = cs.objectFit || "fill";
        var nw = img.naturalWidth || 0;
        var nh = img.naturalHeight || 0;
        if (nw > 0 && nh > 0 && (fit === "contain" || (fit === "scale-down" && (nw > cW || nh > cH)))) {
          var scale = Math.min(cW / nw, cH / nh);
          var drawW = nw * scale;
          var drawH = nh * scale;
          var pos = String(cs.objectPosition || "50% 50%").trim().split(/\s+/);
          var px = pos[0] && pos[0].endsWith("%") ? parseFloat(pos[0]) / 100 : 0.5;
          var py = pos[1] && pos[1].endsWith("%") ? parseFloat(pos[1]) / 100 : 0.5;
          if (!Number.isFinite(px)) px = 0.5;
          if (!Number.isFinite(py)) py = 0.5;
          left = cLeft + (cW - drawW) * px;
          top = cTop + (cH - drawH) * py;
          width = drawW;
          height = drawH;
        }
      }
    } catch (_e) {}
    return { left: left, top: top, width: width, height: height };
  }

  function syncImageLayerPosition(img, state) {
    if (!img.isConnected) {
      if (state.layer.parentNode) state.layer.parentNode.removeChild(state.layer);
      trackedImages.delete(img);
      return;
    }
    var box = getRenderedImageBox(img);
    if (box.width < 120 || box.height < 120) {
      state.layer.style.display = "none";
      return;
    }
    state.layer.style.display = "block";
    state.layer.style.left = box.left + window.scrollX + "px";
    state.layer.style.top = box.top + window.scrollY + "px";
    state.layer.style.width = box.width + "px";
    state.layer.style.height = box.height + "px";
  }

  function setLayerPeeking(state, peeking) {
    if (!state || !state.layer) return;
    state.peeking = Boolean(peeking);
    state.layer.classList.toggle("vl-peeking-original", state.peeking);
  }

  var cachedMeasureCtx = null;

  function getMeasureTextContext() {
    if (cachedMeasureCtx) return cachedMeasureCtx;
    try {
      var c = document.createElement("canvas");
      cachedMeasureCtx = c.getContext("2d");
    } catch (_e) {
      cachedMeasureCtx = null;
    }
    return cachedMeasureCtx;
  }

  /**
   * Word-based Vietnamese text wrapper with Kinsoku punctuation protection
   * and Balanced Line Envelope wrapping (eliminates trailing 1-word orphans).
   */
  function wrapTextByWords(ctx, text, maxWidth) {
    var raw = String(text || "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return [];
    var limit = Math.max(1, Number(maxWidth) || 1);
    var measure = function (s) {
      return ctx && typeof ctx.measureText === "function" ? ctx.measureText(s).width : s.length * 8;
    };
    var kinsokuRe = /^[.,!?:;…\-\u2014\u2013)\]}]+$/;
    var paragraphs = raw.split("\n");
    var outLines = [];

    for (var p = 0; p < paragraphs.length; p++) {
      var rawWords = paragraphs[p].trim().split(/\s+/).filter(Boolean);
      if (rawWords.length === 0) continue;
      // Merge trailing punctuation tokens onto previous word (Kinsoku)
      var words = [];
      for (var wIdx = 0; wIdx < rawWords.length; wIdx++) {
        if (words.length > 0 && kinsokuRe.test(rawWords[wIdx])) {
          words[words.length - 1] += rawWords[wIdx];
        } else {
          words.push(rawWords[wIdx]);
        }
      }

      // First compute greedy line count
      var greedy = [];
      var cur = "";
      for (var w = 0; w < words.length; w++) {
        var cand = cur ? cur + " " + words[w] : words[w];
        if (!cur || measure(cand) <= limit) {
          cur = cand;
        } else {
          greedy.push(cur);
          cur = words[w];
        }
      }
      if (cur) greedy.push(cur);

      // Balanced / Diamond envelope pass for multi-line comic bubbles (>= 2 lines, >= 3 words)
      if (greedy.length >= 2 && words.length >= 3) {
        var totalStr = words.join(" ");
        var totalW = measure(totalStr);
        var lineCount = greedy.length;
        var targetAvg = totalW / lineCount;
        // Try balanced greedy at slightly tighter effective target width that preserves exact lineCount
        var balanced = [];
        var bCur = "";
        for (var bw = 0; bw < words.length; bw++) {
          var word = words[bw];
          var bCand = bCur ? bCur + " " + word : word;
          var remLines = Math.max(1, lineCount - balanced.length);
          // Oval/diamond line factor: middle lines wider, top/bottom slightly more compact
          var lineIdx = balanced.length;
          var midDist = Math.abs(lineIdx - (lineCount - 1) / 2) / Math.max(0.5, (lineCount - 1) / 2);
          var envFactor = lineCount >= 3 ? (1.12 - midDist * 0.18) : 1.04;
          var softCap = Math.min(limit, Math.max(limit * 0.62, targetAvg * envFactor));
          var hardFits = measure(bCand) <= limit;
          var softFits = measure(bCand) <= softCap;
          var forceFitLast = remLines <= 1;
          if (!bCur || (hardFits && (softFits || forceFitLast))) {
            bCur = bCand;
          } else {
            balanced.push(bCur);
            bCur = word;
          }
        }
        if (bCur) balanced.push(bCur);
        if (balanced.length <= lineCount && balanced.every(function (ln) { return measure(ln) <= limit * 1.02; })) {
          for (var bi = 0; bi < balanced.length; bi++) outLines.push(balanced[bi]);
          continue;
        }
      }

      for (var gi = 0; gi < greedy.length; gi++) outLines.push(greedy[gi]);
    }
    return outLines;
  }

  /**
   * Auto-fit typography with 8% (6–10%) safe padding, word-based wrapText,
   * and bottom descender clearance so Vietnamese text never splits mid-word or clips.
   */
  function fitBubbleTypography(div, innerSpan, boxW, boxH, initialFontPx, rawText, fitOpts) {
    var opts = fitOpts || {};
    var text = String(rawText != null ? rawText : innerSpan.textContent || "").trim();
    if (!text) return text;
    if (opts.uppercase) {
      text = text.toUpperCase();
    }

    var isTinyBox = boxW < 42 || boxH < 34;
    var isSmallBox = boxW < 72 || boxH < 52;
    // Keep normal speech bubbles readable instead of collapsing to 4.5-5.5px tiny lettering
    var hardMinFont = isTinyBox ? 5.5 : 7.0;
    var minFont = isTinyBox ? 6.0 : isSmallBox ? 8.0 : 9.5;
    var wordCount = text.split(/\s+/).filter(Boolean).length;
    var isShortBubble = wordCount <= 3 || text.length <= 16;
    var maxCapScale = Number(opts.maxCapScale) > 0 ? Number(opts.maxCapScale) : 1;
    var maxCap = Math.max(
      isShortBubble ? 24 : 18,
      Math.min(isShortBubble ? 40 : 32, boxH * (isShortBubble ? 0.44 : 0.36) * maxCapScale)
    );
    var maxFont = Math.max(minFont, Math.min(maxCap, initialFontPx));
    var paddingRatio = opts.paddingRatio != null ? Number(opts.paddingRatio) : isSmallBox ? 0.07 : 0.055;
    var minPadPx = isTinyBox ? 1 : 2;
    var padX = Math.max(minPadPx, Math.round(boxW * paddingRatio));
    var padY = Math.max(minPadPx, Math.round(boxH * paddingRatio));
    div.style.padding = padY + "px " + padX + "px";

    var ctx = getMeasureTextContext();
    var cs = window.getComputedStyle ? window.getComputedStyle(div) : null;
    var fontFamily = (cs && cs.fontFamily) || '"VietLensComicNormal", "Be Vietnam Pro", "Nunito", "Comic Neue", "Segoe UI", system-ui, sans-serif';
    var fontWeight = (cs && cs.fontWeight) || "600";
    var fontStyle = (cs && cs.fontStyle) || "normal";

    var applyCandidate = function (fontPx) {
      var lh = fontPx <= 10.5 ? 1.2 : 1.24;
      div.style.fontSize = fontPx.toFixed(1) + "px";
      div.style.lineHeight = String(lh);
      var availW = Math.max(8, (div.clientWidth || boxW) - padX * 2);
      if (ctx) {
        ctx.font = fontStyle + " " + fontWeight + " " + fontPx.toFixed(1) + "px " + fontFamily;
      }
      var lines = wrapTextByWords(ctx, text, availW);
      var wrapped = lines.join("\n");
      innerSpan.textContent = wrapped;
      return wrapped;
    };

    var fitsBox = function (fontPx) {
      var descenderBuffer = Math.max(2, Math.ceil(fontPx * 0.16));
      var availH = Math.max(6, (div.clientHeight || boxH) - padY * 2 - descenderBuffer);
      var availW = Math.max(8, (div.clientWidth || boxW) - padX * 2);
      return innerSpan.scrollHeight <= availH + 0.5 && innerSpan.scrollWidth <= availW + 0.5;
    };

    var utils = globalThis.VietLensMangaUtils;
    var typesetterMod = globalThis.VietLensTypesetter;
    if (
      ctx &&
      ((typesetterMod && typeof typesetterMod.layoutContourAwareVietnamese === "function") ||
        (utils && typeof utils.layoutTextInBubbleContour === "function")) &&
      ((Array.isArray(opts.contourLocalPx) && opts.contourLocalPx.length >= 3) || opts.useOvalProfile)
    ) {
      var contourPoly =
        Array.isArray(opts.contourLocalPx) && opts.contourLocalPx.length >= 3
          ? opts.contourLocalPx
          : typesetterMod && typeof typesetterMod.generateShapeContour === "function"
          ? typesetterMod.generateShapeContour("ellipse", boxW, boxH)
          : utils && typeof utils.generateEllipseContour === "function"
          ? utils.generateEllipseContour(boxW, boxH)
          : null;
      if (contourPoly) {
        var measureContourFn = function (str, fs) {
          ctx.font = fontStyle + " " + fontWeight + " " + fs.toFixed(1) + "px " + fontFamily;
          return ctx.measureText(str).width;
        };
        var layoutOpts = {
          minFont: Math.max(6.5, minFont),
          maxFont: maxFont,
          linePitch: 1.2
        };
        var cRes =
          typesetterMod && typeof typesetterMod.layoutContourAwareVietnamese === "function"
            ? typesetterMod.layoutContourAwareVietnamese(contourPoly, text, measureContourFn, layoutOpts)
            : null;
        if ((!cRes || cRes.overflowed) && utils && typeof utils.layoutTextInBubbleContour === "function") {
          var legacyRes = utils.layoutTextInBubbleContour(contourPoly, text, measureContourFn, layoutOpts);
          if (legacyRes && Array.isArray(legacyRes.lines) && legacyRes.lines.length > 0 && (!cRes || legacyRes.fontSize >= cRes.fontSize)) {
            cRes = legacyRes;
          }
        }
        if (cRes && Array.isArray(cRes.lines) && cRes.lines.length > 0) {
          var chosenFs = Math.max(minFont, Math.min(maxFont, cRes.fontSize));
          div.style.padding = "0px";
          div.style.fontSize = chosenFs.toFixed(1) + "px";
          div.style.lineHeight = "1.2";
          var cWrapped = cRes.lines.map(function (ln) { return ln.text; }).join("\n");
          innerSpan.textContent = cWrapped;
          if (innerSpan.scrollHeight <= boxH - 2 && innerSpan.scrollWidth <= boxW - 2) {
            div.setAttribute("data-font-size", chosenFs.toFixed(1));
            return cWrapped;
          }
        }
      }
    }

    var best = minFont;
    if (ctx && utils && typeof utils.fitTextInBox === "function") {
      var prefit = utils.fitTextInBox(ctx, text, boxW, boxH, {
        paddingRatio: paddingRatio,
        minFont: minFont,
        maxFont: maxFont,
        fontFamily: fontFamily,
        fontWeight: fontWeight
      });
      best = prefit.fontSize;
    }

    // Verify & fine-tune against real DOM line metrics
    var lo = minFont;
    var hi = maxFont;
    var bestWrapped = applyCandidate(best);
    if (!fitsBox(best)) {
      hi = best;
      best = minFont;
      for (var step = 0; step < 9; step++) {
        var mid = (lo + hi) / 2;
        var candWrap = applyCandidate(mid);
        if (fitsBox(mid)) {
          best = mid;
          bestWrapped = candWrap;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      bestWrapped = applyCandidate(best);
    } else if (best < maxFont) {
      lo = best;
      for (var upStep = 0; upStep < 6; upStep++) {
        var upMid = (lo + hi) / 2;
        var upWrap = applyCandidate(upMid);
        if (fitsBox(upMid)) {
          best = upMid;
          bestWrapped = upWrap;
          lo = upMid;
        } else {
          hi = upMid;
        }
      }
      bestWrapped = applyCandidate(best);
    }

    // Never expand overlay box outside original text/bubble bounds; if dense at minFont, retry down to hardMinFont
    if (!fitsBox(best)) {
      var fallbackFont = minFont;
      bestWrapped = applyCandidate(minFont);
      if (!fitsBox(minFont) && hardMinFont < minFont) {
        fallbackFont = hardMinFont;
        bestWrapped = applyCandidate(hardMinFont);
      }
      best = fallbackFont;
      div.style.fontSize = fallbackFont.toFixed(1) + "px";
      div.style.lineHeight = "1.14";
    }

    div.setAttribute("data-font-size", best.toFixed(1));
    return bestWrapped;
  }

  function cssColorLuminance(cssStr) {
    if (!cssStr) return 1;
    var utils = globalThis.VietLensMangaUtils;
    if (utils && typeof utils.parseCssRgbColor === "function" && typeof utils.relativeLuminance === "function") {
      var parsed = utils.parseCssRgbColor(cssStr);
      if (parsed) return utils.relativeLuminance(parsed.r, parsed.g, parsed.b);
    }
    var m = String(cssStr).match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (m) {
      return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
    }
    var hex = String(cssStr).trim().match(/^#([0-9a-f]{6})$/i);
    if (hex) {
      var n = parseInt(hex[1], 16);
      return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
    }
    return 1;
  }

  function resolveRenderOverlayColors(block, opts) {
    var utils = globalThis.VietLensMangaUtils;
    var adaptive = Boolean(settings.adaptiveBubbleColors);
    var isSfx = Boolean(opts && opts.isSfx);
    var isWhisper = Boolean(opts && opts.isWhisper);
    var forcedMaskBg = opts && opts.forcedMaskBg ? opts.forcedMaskBg : "";
    var forcedMaskSource = opts && opts.forcedMaskSource ? opts.forcedMaskSource : "";
    if (utils && typeof utils.resolveAccessibleBubbleColors === "function") {
      return utils.resolveAccessibleBubbleColors({
        bgColor: block.bgColor,
        bgGradient: block.bgGradient,
        textColor: block.textColor,
        inBubble: Boolean(block.inBubble),
        isDarkBubble: Boolean(block.isDarkBubble),
        isSfx: isSfx,
        isWhisper: isWhisper,
        adaptiveBubbleColors: adaptive,
        boxType: block.boxType,
        imageSceneMode: block.imageSceneMode || (settings.imageMode === "ecommerce" || settings.imageMode === "comic" ? settings.imageMode : undefined),
        forcedMaskBg: forcedMaskBg,
        forcedMaskSource: forcedMaskSource
      });
    }
    var bg = forcedMaskBg || (adaptive && block.bgColor ? block.bgColor : "#ffffff");
    var isWhiteManga = Boolean(block.inBubble && !block.isDarkBubble && block.imageSceneMode !== "ecommerce");
    var lum = cssColorLuminance(bg);
    var src = forcedMaskBg ? "shared-bubble-mask" : "fallback-local";
    if (isWhiteManga || (!block.isDarkBubble && lum >= 0.7)) {
      bg = "#ffffff";
      lum = 1;
      src = isWhiteManga ? "clamped-white-bubble" : "clamped-bright-paper";
    }
    var isDark = lum < 0.25;
    var fg = isDark ? (isWhisper ? "#e2e8f0" : "#f8fafc") : (isWhisper ? "#374151" : "#111827");
    return {
      bgColor: bg,
      bgHex: bg,
      bgCss: bg,
      bgGradient: "",
      textColor: fg,
      strokeColor: isDark ? "#0b0f19" : "#ffffff",
      isDarkBg: isDark,
      maskSource: src
    };
  }

  var loadedComicFonts = { normal: false, scream: false };

  function ensureComicFontsLoaded(availableFonts) {
    if (!availableFonts || typeof FontFace === "undefined" || !document.fonts) return;
    if (!chrome || !chrome.runtime || typeof chrome.runtime.getURL !== "function") return;
    var defs = [
      {
        key: "normal",
        family: "VietLensComicNormal",
        file: typeof availableFonts.normal === "string" ? availableFonts.normal : "fonts/comic-normal.woff2",
        weight: "400 700",
        style: "normal"
      },
      {
        key: "scream",
        family: "VietLensComicScream",
        file: typeof availableFonts.scream === "string" ? availableFonts.scream : "fonts/comic-scream.woff2",
        weight: "700 900",
        style: "italic"
      }
    ];
    for (var i = 0; i < defs.length; i++) {
      var def = defs[i];
      if (!availableFonts[def.key] || loadedComicFonts[def.key]) continue;
      loadedComicFonts[def.key] = true;
      (function (fontDef) {
        try {
          var fontUrl = chrome.runtime.getURL(fontDef.file);
          var face = new FontFace(fontDef.family, 'url("' + fontUrl + '")', {
            weight: fontDef.weight,
            style: fontDef.style,
            display: "swap"
          });
          face.load().then(function (readyFace) {
            document.fonts.add(readyFace);
          }).catch(function () {});
        } catch (_e) {}
      })(def);
    }
  }

  function renderCleanOverlayCanvases(state) {
    var overlays = Array.isArray(state.cleanOverlays) ? state.cleanOverlays : [];
    if (!state.showOverlay || overlays.length === 0) return;
    if (!state._decodedCleanPatches) state._decodedCleanPatches = new Map();

    for (var i = 0; i < overlays.length; i++) {
      var ov = overlays[i];
      if (!ov || !ov.dataUrl) continue;
      var canvas = document.createElement("canvas");
      canvas.className = "vl-ext-clean-canvas";
      canvas.setAttribute("data-vl-skip", "1");
      canvas.setAttribute("data-darkreader-ignore", "1");
      canvas.style.left = Math.max(0, ov.x1 / 10).toFixed(2) + "%";
      canvas.style.top = Math.max(0, ov.y1 / 10).toFixed(2) + "%";
      canvas.style.width = Math.max(1, (ov.x2 - ov.x1) / 10).toFixed(2) + "%";
      canvas.style.height = Math.max(1, (ov.y2 - ov.y1) / 10).toFixed(2) + "%";
      state.layer.appendChild(canvas);

      var drawPatch = function (targetCanvas, patchImg) {
        if (!targetCanvas.isConnected || !patchImg.naturalWidth || !patchImg.naturalHeight) return;
        targetCanvas.width = patchImg.naturalWidth;
        targetCanvas.height = patchImg.naturalHeight;
        var ctx = targetCanvas.getContext("2d");
        if (ctx) ctx.drawImage(patchImg, 0, 0);
      };

      var cachedImg = state._decodedCleanPatches.get(ov.dataUrl);
      if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
        drawPatch(canvas, cachedImg);
      } else {
        var patchImg = cachedImg || new Image();
        state._decodedCleanPatches.set(ov.dataUrl, patchImg);
        (function (cEl, imEl) {
          imEl.addEventListener("load", function () {
            drawPatch(cEl, imEl);
          });
        })(canvas, patchImg);
        if (!patchImg.src) patchImg.src = ov.dataUrl;
      }
    }
  }

  function renderImageBubbles(img, state) {
    var oldCanvases = state.layer.querySelectorAll(".vl-ext-clean-canvas");
    for (var c = 0; c < oldCanvases.length; c++) {
      oldCanvases[c].remove();
    }
    var oldMasks = state.layer.querySelectorAll(".vl-ext-bubble-mask");
    for (var m = 0; m < oldMasks.length; m++) {
      oldMasks[m].remove();
    }
    var oldBubbles = state.layer.querySelectorAll(".vl-ext-img-bubble");
    for (var i = 0; i < oldBubbles.length; i++) {
      oldBubbles[i].remove();
    }

    if (!state.showOverlay || !Array.isArray(state.blocks) || state.blocks.length === 0) {
      return;
    }

    renderCleanOverlayCanvases(state);

    var rect = getRenderedImageBox(img);
    var imgW = rect.width || 600;
    var imgH = rect.height || 800;
    var utils = globalThis.VietLensMangaUtils;
    var drawnBubbleMasks = new Map();
    var targetComicFontPx = Math.max(15.5, Math.min(30, Math.round(imgW * 0.0235 * 10) / 10));
    var typesetterMod = globalThis.VietLensTypesetter;
    var renderPlans = [];

    // Track occupied bubble boxes so SFX callout labels never overlap speech bubbles
    var occupiedBboxes = [];
    for (var k = 0; k < state.blocks.length; k++) {
      var ob = state.blocks[k];
      if (!ob || !Array.isArray(ob.bbox) || ob.bbox.length < 4) continue;
      var obt = String(ob.boxType || "").toLowerCase();
      var oblk = String(ob.blockType || "").toLowerCase();
      if (obt === "skip" || oblk === "skip" || obt === "sfx" || oblk === "sfx") continue;
      occupiedBboxes.push(ob.bbox);
    }

    for (var j = 0; j < state.blocks.length; j++) {
      var b = state.blocks[j];
      if (!b || !Array.isArray(b.bbox) || b.bbox.length < 4) continue;
      var blockType = String(b.blockType || "dialogue").toLowerCase();
      var boxType = String(b.boxType || "").toLowerCase();
      if (boxType === "skip" || blockType === "skip") continue;
      var isSfx = boxType === "sfx" || blockType === "sfx";
      if (!settings.includeSfx && isSfx) continue;

      var text = String(b.translatedText || "").trim();
      if (!text) continue;

      var pageSceneAuto =
        utils && typeof utils.resolveImageSceneMode === "function"
          ? utils.resolveImageSceneMode(settings.imageMode || "auto", window.location.href, settings.sourceLang, settings.readingMode)
          : "ecommerce";
      var isEcommerceBlock =
        b.imageSceneMode === "ecommerce" ||
        settings.imageMode === "ecommerce" ||
        (b.imageSceneMode !== "comic" && settings.imageMode !== "comic" && pageSceneAuto === "ecommerce");
      var isScream = !isSfx && !isEcommerceBlock && boxType === "scream";
      var isWhisper = !isSfx && !isEcommerceBlock && boxType === "whisper";
      var isDialogueShape = !isSfx && !isEcommerceBlock && boxType !== "narration" && boxType !== "banner";
      var hasCleanCanvasOverlay = Array.isArray(state.cleanOverlays) && state.cleanOverlays.length > 0;
      var hasCanvasWipe = hasCleanCanvasOverlay && b.isSolidBubble === true;
      var hasTeleaWipe = hasCleanCanvasOverlay && b.isTeleaInpainted === true && !isSfx && !isEcommerceBlock;
      var isUnboxedArtworkText =
        !isSfx &&
        !isEcommerceBlock &&
        !hasTeleaWipe &&
        b.isSolidBubble === false &&
        boxType !== "narration" &&
        boxType !== "banner";
      var hasBubbleBounds =
        (b.inBubble && Array.isArray(b.bubbleBbox) && b.bubbleBbox.length >= 4) ||
        (Array.isArray(b.bubble_bbox) && b.bubble_bbox.length >= 4);
      var effectiveBubbleBbox =
        Array.isArray(b.bubble_bbox) && b.bubble_bbox.length >= 4
          ? b.bubble_bbox
          : Array.isArray(b.bubbleBbox) && b.bubbleBbox.length >= 4
          ? b.bubbleBbox
          : null;
      var bubbleAreaPct = hasBubbleBounds && effectiveBubbleBbox
        ? ((effectiveBubbleBbox[2] - effectiveBubbleBbox[0]) * (effectiveBubbleBbox[3] - effectiveBubbleBbox[1])) / 10000
        : 0;
      var textSrcBox = Array.isArray(b.text_bbox) && b.text_bbox.length >= 4 ? b.text_bbox : b.bbox;
      var textAreaPct = Math.max(
        0.5,
        ((textSrcBox[2] - textSrcBox[0]) * (textSrcBox[3] - textSrcBox[1])) / 10000
      );
      var isCompactEnclosedBubble =
        hasBubbleBounds &&
        bubbleAreaPct <= (b.isDarkBubble ? 14 : 26) &&
        bubbleAreaPct <= textAreaPct * (b.isDarkBubble ? 3.2 : 6.0);
      var isFlatPaperBubble = b.isSolidBubble === true || b.isFlatPaper === true || (!b.isDarkBubble && isCompactEnclosedBubble);
      var hasContourPoly = Array.isArray(b.bubbleContour) && b.bubbleContour.length >= 6;
      var bubbleTouchesEdge = Boolean(
        effectiveBubbleBbox &&
        (effectiveBubbleBbox[0] <= 12 ||
          effectiveBubbleBbox[1] <= 12 ||
          effectiveBubbleBbox[2] >= 988 ||
          effectiveBubbleBbox[3] >= 988)
      );
      // Never draw a blind CSS white rectangle/oval when no contour exists and bubble touches image/panel edge
      var hasFullBubbleMask =
        !hasCanvasWipe &&
        !isUnboxedArtworkText &&
        isDialogueShape &&
        isCompactEnclosedBubble &&
        (hasContourPoly || (!b.isDarkBubble && b.inBubble === true && !bubbleTouchesEdge));

      // Separate erase region (`text_bbox`) from layout/centering region (`bubble_bbox`):
      // for comic bubbles, always typeset inside the roomy bubble interior rather than a skinny vertical column!
      var isSingleUtteranceBubble = (Number(b.bubbleClusterCount) || 1) <= 1;
      var renderBbox =
        !isSfx && !isEcommerceBlock && isDialogueShape && effectiveBubbleBbox && isCompactEnclosedBubble && isSingleUtteranceBubble
          ? [
              effectiveBubbleBbox[0] + Math.max(2, (effectiveBubbleBbox[2] - effectiveBubbleBbox[0]) * 0.085),
              effectiveBubbleBbox[1] + Math.max(2, (effectiveBubbleBbox[3] - effectiveBubbleBbox[1]) * 0.11),
              effectiveBubbleBbox[2] - Math.max(2, (effectiveBubbleBbox[2] - effectiveBubbleBbox[0]) * 0.085),
              effectiveBubbleBbox[3] - Math.max(2, (effectiveBubbleBbox[3] - effectiveBubbleBbox[1]) * 0.11)
            ]
          : b.bbox;
      var sharedMaskEntry = null;
      if (isSfx && utils && typeof utils.computeSfxAnnotationPlacement === "function") {
        renderBbox = utils.computeSfxAnnotationPlacement(b.bbox, occupiedBboxes, text.length);
        occupiedBboxes.push(renderBbox);
      } else if (hasFullBubbleMask) {
        // Draw solid border-hugging mask covering the whole speech bubble interior ONCE
        var bb = effectiveBubbleBbox;
        var maskKey = bb.join(",");
        if (drawnBubbleMasks.has(maskKey)) {
          sharedMaskEntry = drawnBubbleMasks.get(maskKey);
        } else {
          var maskColors = resolveRenderOverlayColors(b, { isSfx: false, isWhisper: isWhisper });
          sharedMaskEntry = {
            bgColor: maskColors.bgColor,
            bgCss: maskColors.bgCss,
            maskSource: maskColors.maskSource
          };
          drawnBubbleMasks.set(maskKey, sharedMaskEntry);

          var mTopPct = Math.max(0, bb[0] / 10);
          var mLeftPct = Math.max(0, bb[1] / 10);
          var mHeightPct = Math.max(1.4, (bb[2] - bb[0]) / 10);
          var mWidthPct = Math.max(1.4, (bb[3] - bb[1]) / 10);
          var maskDiv = document.createElement("div");
          maskDiv.className = "vl-ext-bubble-mask";
          maskDiv.setAttribute("data-vl-skip", "1");
          maskDiv.setAttribute("data-darkreader-ignore", "1");
          maskDiv.setAttribute("data-bg", maskColors.bgHex || maskColors.bgColor);
          maskDiv.setAttribute("data-fg", maskColors.textColor);
          maskDiv.setAttribute("data-mask-source", maskColors.maskSource);
          maskDiv.style.left = mLeftPct.toFixed(2) + "%";
          maskDiv.style.top = mTopPct.toFixed(2) + "%";
          maskDiv.style.width = mWidthPct.toFixed(2) + "%";
          maskDiv.style.height = mHeightPct.toFixed(2) + "%";
          maskDiv.style.setProperty("background", maskColors.bgCss, "important");
          maskDiv.style.setProperty("color-scheme", "only light", "important");
          maskDiv.style.setProperty("forced-color-adjust", "none", "important");
          if (Array.isArray(b.bubbleContour) && b.bubbleContour.length >= 6 && bb[2] > bb[0] && bb[3] > bb[1]) {
            var polyPts = [];
            for (var pIdx = 0; pIdx < b.bubbleContour.length; pIdx++) {
              var pt = b.bubbleContour[pIdx];
              var pxPct = Math.max(0, Math.min(100, ((pt[1] - bb[1]) / (bb[3] - bb[1])) * 100));
              var pyPct = Math.max(0, Math.min(100, ((pt[0] - bb[0]) / (bb[2] - bb[0])) * 100));
              polyPts.push(pxPct.toFixed(1) + "% " + pyPct.toFixed(1) + "%");
            }
            maskDiv.style.clipPath = "polygon(" + polyPts.join(", ") + ")";
          } else {
            maskDiv.style.borderRadius = boxType === "narration" ? "8px" : "48% / 44%";
          }
          state.layer.appendChild(maskDiv);
        }

        // Center text cleanly around original text anchor while fitting safely inside the filled speech bubble
        var anchor = Array.isArray(b.sourceAnchorBbox) && b.sourceAnchorBbox.length >= 4 ? b.sourceAnchorBbox : b.bbox;
        var aCx = (anchor[1] + anchor[3]) / 2;
        var bw = Math.max(10, bb[3] - bb[1]);
        var bh = Math.max(10, bb[2] - bb[0]);
        if ((Number(b.bubbleClusterCount) || 1) <= 1) {
          var safeL = bb[1] + bw * 0.11;
          var safeR = bb[3] - bw * 0.11;
          var safeT = bb[0] + bh * 0.09;
          var safeB = bb[2] - bh * 0.09;
          var targetW = Math.max(b.bbox[3] - b.bbox[1], bw * 0.72);
          var tx1 = aCx - targetW / 2;
          var tx2 = aCx + targetW / 2;
          if (tx1 < safeL) {
            tx2 = Math.min(safeR, tx2 + (safeL - tx1));
            tx1 = safeL;
          }
          if (tx2 > safeR) {
            tx1 = Math.max(safeL, tx1 - (tx2 - safeR));
            tx2 = safeR;
          }
          renderBbox = [
            safeT < safeB - 12 ? safeT : Math.max(bb[0] + bh * 0.06, Math.min(b.bbox[0], anchor[0])),
            Math.min(b.bbox[1], tx1),
            safeB > safeT + 12 ? safeB : Math.min(bb[2] - bh * 0.06, Math.max(b.bbox[2], anchor[2])),
            Math.max(b.bbox[3], tx2)
          ];
        }
      } else if (!isSfx && !isEcommerceBlock && !hasCanvasWipe && Array.isArray(renderBbox) && renderBbox.length >= 4) {
        // Gentle tight cover padding on unmasked/artwork-backdrop comic boxes so handwritten strokes never peek out
        var coverPad = isUnboxedArtworkText ? 4.0 : 2.5;
        renderBbox = [
          Math.max(0, renderBbox[0] - coverPad),
          Math.max(0, renderBbox[1] - coverPad),
          Math.min(1000, renderBbox[2] + coverPad),
          Math.min(1000, renderBbox[3] + coverPad)
        ];
      }

      var activeVoronoi =
        !isSfx &&
        !isEcommerceBlock &&
        hasCanvasWipe &&
        Array.isArray(b.voronoiContour) &&
        b.voronoiContour.length >= 3
          ? b.voronoiContour
          : null;
      if (activeVoronoi) {
        var vMinY = Infinity, vMinX = Infinity, vMaxY = -Infinity, vMaxX = -Infinity;
        for (var vi = 0; vi < activeVoronoi.length; vi++) {
          var vp = activeVoronoi[vi];
          if (vp[0] < vMinY) vMinY = vp[0];
          if (vp[0] > vMaxY) vMaxY = vp[0];
          if (vp[1] < vMinX) vMinX = vp[1];
          if (vp[1] > vMaxX) vMaxX = vp[1];
        }
        if (vMaxX > vMinX + 8 && vMaxY > vMinY + 8) {
          renderBbox = [
            Math.max(0, vMinY),
            Math.max(0, vMinX),
            Math.min(1000, vMaxY),
            Math.min(1000, vMaxX)
          ];
        }
      }

      // Clamp strictly inside [pad, 1000 - pad] so bottom/side edge boxes shift inward instead of clipping
      var edgePadNorm = 8;
      if (typesetterMod && typeof typesetterMod.clampRenderBboxToImage === "function") {
        renderBbox = typesetterMod.clampRenderBboxToImage(renderBbox, edgePadNorm);
      } else {
        var rH = Math.max(14, renderBbox[2] - renderBbox[0]);
        var rW = Math.max(14, renderBbox[3] - renderBbox[1]);
        var ry1 = Math.max(edgePadNorm, renderBbox[0]);
        var ry2 = Math.min(1000 - edgePadNorm, Math.max(ry1 + rH, renderBbox[2]));
        if (ry2 >= 1000 - edgePadNorm) ry1 = Math.max(edgePadNorm, ry2 - rH);
        var rx1 = Math.max(edgePadNorm, renderBbox[1]);
        var rx2 = Math.min(1000 - edgePadNorm, Math.max(rx1 + rW, renderBbox[3]));
        if (rx2 >= 1000 - edgePadNorm) rx1 = Math.max(edgePadNorm, rx2 - rW);
        renderBbox = [ry1, rx1, ry2, rx2];
      }

      var anchorSrc = Array.isArray(b.sourceAnchorBbox) && b.sourceAnchorBbox.length >= 4 ? b.sourceAnchorBbox : (Array.isArray(b.text_bbox) && b.text_bbox.length >= 4 ? b.text_bbox : b.bbox);
      renderPlans.push({
        b: b,
        text: text,
        blockType: blockType,
        boxType: boxType,
        isSfx: isSfx,
        isEcommerceBlock: isEcommerceBlock,
        isScream: isScream,
        isWhisper: isWhisper,
        isDialogueShape: isDialogueShape,
        hasCanvasWipe: hasCanvasWipe,
        hasTeleaWipe: hasTeleaWipe,
        isUnboxedArtworkText: isUnboxedArtworkText,
        isFlatPaperBubble: isFlatPaperBubble,
        hasFullBubbleMask: hasFullBubbleMask,
        sharedMaskEntry: sharedMaskEntry,
        activeVoronoi: activeVoronoi,
        renderBbox: renderBbox,
        anchorCenter: [(anchorSrc[1] + anchorSrc[3]) * 0.5, (anchorSrc[0] + anchorSrc[2]) * 0.5]
      });
    }

    // Post-layout collision resolution across ALL non-SFX dialogue/narration boxes
    // so double/shared speech bubbles never render Vietnamese text on top of each other.
    var collidedFlags = new Array(renderPlans.length).fill(false);
    if (renderPlans.length >= 2 && typesetterMod && typeof typesetterMod.resolveBubbleBoxCollisions === "function") {
      var colRes = typesetterMod.resolveBubbleBoxCollisions(
        renderPlans.map(function (rp) {
          return {
            bbox: rp.renderBbox,
            isSfx: rp.isSfx,
            anchorCenter: rp.anchorCenter
          };
        }),
        { gapNorm: 6, padNorm: 8, minW: 34, minH: 24 }
      );
      for (var cIdx = 0; cIdx < renderPlans.length; cIdx++) {
        if (colRes.boxes[cIdx]) {
          renderPlans[cIdx].renderBbox = colRes.boxes[cIdx];
          collidedFlags[cIdx] = Boolean(colRes.collided[cIdx]);
        }
      }
    }

    var collidedCount = 0;
    for (var cc = 0; cc < collidedFlags.length; cc++) {
      if (collidedFlags[cc]) collidedCount++;
    }
    console.info("[VietLens][OCR] render:", {
      inputBlocks: Array.isArray(state.blocks) ? state.blocks.length : 0,
      planned: renderPlans.length,
      collided: collidedCount
    });

    for (var pLoop = 0; pLoop < renderPlans.length; pLoop++) {
      var plan = renderPlans[pLoop];
      var b = plan.b;
      var text = plan.text;
      var blockType = plan.blockType;
      var boxType = plan.boxType;
      var isSfx = plan.isSfx;
      var isEcommerceBlock = plan.isEcommerceBlock;
      var isScream = plan.isScream;
      var isWhisper = plan.isWhisper;
      var isDialogueShape = plan.isDialogueShape;
      var hasCanvasWipe = plan.hasCanvasWipe;
      var hasTeleaWipe = plan.hasTeleaWipe;
      var isUnboxedArtworkText = plan.isUnboxedArtworkText;
      var isFlatPaperBubble = plan.isFlatPaperBubble;
      var hasFullBubbleMask = plan.hasFullBubbleMask;
      var sharedMaskEntry = plan.sharedMaskEntry;
      var activeVoronoi = plan.activeVoronoi;
      var renderBbox = plan.renderBbox;
      var wasCollided = collidedFlags[pLoop];

      var y1 = renderBbox[0],
        x1 = renderBbox[1],
        y2 = renderBbox[2],
        x2 = renderBbox[3];
      var leftPct = Math.max(0, Math.min(98.6, x1 / 10));
      var topPct = Math.max(0, Math.min(98.6, y1 / 10));
      var widthPct = Math.max(1.4, Math.min(100 - leftPct, (x2 - x1) / 10));
      var heightPct = Math.max(1.4, Math.min(100 - topPct, (y2 - y1) / 10));

      var boxW = (widthPct / 100) * imgW;
      var boxH = (heightPct / 100) * imgH;
      var contourLocalPx = null;
      var contourSrc = activeVoronoi || (Array.isArray(b.bubbleContour) && b.bubbleContour.length >= 3 ? b.bubbleContour : null);
      if (!isSfx && !isEcommerceBlock && isDialogueShape && contourSrc) {
        contourLocalPx = [];
        for (var ci = 0; ci < contourSrc.length; ci++) {
          contourLocalPx.push({
            x: ((contourSrc[ci][1] - x1) / 1000) * imgW,
            y: ((contourSrc[ci][0] - y1) / 1000) * imgH
          });
        }
      }

      var div = document.createElement("div");
      var shapeClass = isSfx
        ? "vl-bubble-sfx vl-box-sfx"
        : boxType === "narration" || blockType === "narration"
        ? "vl-bubble-narration"
        : boxType === "banner" || isEcommerceBlock
        ? "vl-bubble-banner"
        : isScream
        ? "vl-bubble-dialogue vl-box-scream"
        : isWhisper
        ? "vl-bubble-dialogue vl-box-whisper"
        : "vl-bubble-dialogue vl-box-normal";

      // Unified render styling: only apply contrast outline stroke when background is genuinely dark/non-flat artwork
      var useOutlineStroke = isSfx || (!isFlatPaperBubble && (hasTeleaWipe || isUnboxedArtworkText));
      var renderBranch = isSfx
        ? "sfx"
        : isEcommerceBlock
        ? "ecommerce-banner"
        : hasCanvasWipe
        ? "canvas-wiped-flat"
        : hasTeleaWipe
        ? (useOutlineStroke ? "telea-wiped-stroke" : "telea-wiped-flat")
        : isUnboxedArtworkText
        ? (useOutlineStroke ? "artwork-stroke" : "flat-bubble")
        : hasFullBubbleMask
        ? "masked-flat"
        : "dialogue-flat";

      div.className =
        "vl-ext-img-bubble " +
        shapeClass +
        (hasCanvasWipe
          ? " vl-bubble-canvas-wiped"
          : hasTeleaWipe
          ? " vl-bubble-telea-wiped"
          : isUnboxedArtworkText
          ? " vl-bubble-artwork-backdrop"
          : hasFullBubbleMask
          ? " vl-bubble-masked-text"
          : "") +
        (useOutlineStroke ? " vl-bubble-outline-stroke" : " vl-bubble-no-stroke");
      div.setAttribute("data-vl-skip", "1");
      div.setAttribute("data-darkreader-ignore", "1");
      div.setAttribute("data-render-branch", renderBranch);
      if (b.id != null) div.setAttribute("data-block-id", String(b.id));
      div.style.left = leftPct.toFixed(2) + "%";
      div.style.top = topPct.toFixed(2) + "%";
      div.style.width = widthPct.toFixed(2) + "%";
      div.style.height = heightPct.toFixed(2) + "%";

      // Resolve final accessible colors synchronized with any shared maskDiv (WCAG >= 4.5:1 invariant)
      var finalColors = resolveRenderOverlayColors(b, {
        isSfx: isSfx,
        isWhisper: isWhisper,
        forcedMaskBg: sharedMaskEntry ? sharedMaskEntry.bgColor : "",
        forcedMaskSource: sharedMaskEntry ? sharedMaskEntry.maskSource : ""
      });
      var bgColor = finalColors.bgColor;
      var bgCss = finalColors.bgCss;
      var fgColor = finalColors.textColor;

      div.setAttribute("data-bg", finalColors.bgHex || bgColor);
      div.setAttribute("data-fg", fgColor);
      div.setAttribute("data-mask-source", finalColors.maskSource);
      div.style.setProperty("--vl-bubble-bg", bgColor);
      div.style.setProperty("--vl-bubble-bg-css", bgCss);
      div.style.setProperty("--vl-bubble-fg", fgColor);
      div.style.setProperty("color-scheme", "only light", "important");
      div.style.setProperty("forced-color-adjust", "none", "important");

      if (isSfx) {
        var sfxFg = finalColors.isDarkBg ? "#ffffff" : "#0f172a";
        var sfxStroke = b.strokeColor || finalColors.strokeColor || (finalColors.isDarkBg ? "#0b0f19" : "#ffffff");
        div.style.setProperty("--vl-sfx-fg", sfxFg);
        div.style.setProperty("--vl-sfx-stroke", sfxStroke);
        div.style.setProperty("color", sfxFg, "important");
        div.style.setProperty("-webkit-text-fill-color", sfxFg, "important");
      } else if (hasTeleaWipe) {
        var teleaStroke = b.strokeColor || finalColors.strokeColor || (finalColors.isDarkBg ? "#0b0f19" : "#ffffff");
        div.style.setProperty("--vl-art-stroke", teleaStroke);
        div.style.setProperty("color", fgColor, "important");
        div.style.setProperty("-webkit-text-fill-color", fgColor, "important");
      } else if (isUnboxedArtworkText) {
        var artStroke = b.strokeColor || finalColors.strokeColor || (finalColors.isDarkBg ? "#0b0f19" : "#ffffff");
        var artBackdrop = finalColors.isDarkBg ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.97)";
        div.style.setProperty("--vl-art-stroke", artStroke);
        div.style.setProperty("--vl-art-backdrop", artBackdrop);
        div.style.setProperty("color", fgColor, "important");
        div.style.setProperty("-webkit-text-fill-color", fgColor, "important");
      } else {
        div.style.setProperty("color", fgColor, "important");
        div.style.setProperty("-webkit-text-fill-color", fgColor, "important");
        if (!hasFullBubbleMask && !hasCanvasWipe && shapeClass.indexOf("vl-bubble-dialogue") === -1) {
          div.style.setProperty("background", bgCss, "important");
        }
        if (!hasCanvasWipe && shapeClass.indexOf("vl-bubble-dialogue") !== -1) {
          div.style.borderRadius = "48% / 42%";
        }
      }

      div.title = b.sourceText
        ? "Gốc: " + b.sourceText + " (bấm để đổi gốc/dịch · giữ Alt để xem ảnh gốc)"
        : "Giữ Alt để xem ảnh gốc";

      var inner = document.createElement("span");
      inner.className = "vl-ext-bubble-inner";
      inner.style.setProperty("color", isSfx ? (finalColors.isDarkBg ? "#ffffff" : "#0f172a") : fgColor, "important");
      inner.style.setProperty("-webkit-text-fill-color", isSfx ? (finalColors.isDarkBg ? "#ffffff" : "#0f172a") : fgColor, "important");
      inner.textContent = isScream ? text.toUpperCase() : text;
      div.appendChild(inner);
      state.layer.appendChild(div);

      if (wasCollided || topPct + heightPct >= 99.0) {
        div.style.overflow = "hidden";
      }

      var lineCount = Math.max(1, Number(b.lineCount) || 1);
      var sourceLineH = boxH / lineCount;
      var wordsLen = text.split(/\s+/).filter(Boolean).length;
      var isShortBubbleBox = wordsLen <= 3 || text.length <= 16;
      var areaEst = Math.sqrt((boxW * boxH) / Math.max(isShortBubbleBox ? 4.5 : 8, text.length * 0.85));
      var shortBubbleCap = isShortBubbleBox && isDialogueShape ? Math.min(38, Math.max(targetComicFontPx, boxH * 0.44)) : targetComicFontPx;
      var baseInitial = isDialogueShape
        ? Math.max(13, Math.min(shortBubbleCap, Math.max(areaEst, Math.min(sourceLineH * 0.85, shortBubbleCap))))
        : Math.max(10.5, Math.min(28, Math.max(sourceLineH * 0.72, areaEst)));
      var initialFont = isScream
        ? Math.min(isDialogueShape ? (isShortBubbleBox ? 38 : 28) : 32, baseInitial * 1.12)
        : isWhisper
        ? Math.max(9.5, baseInitial * 0.92)
        : isSfx
        ? Math.max(11, Math.min(18, baseInitial * 0.95))
        : baseInitial;
      var wrappedText = fitBubbleTypography(div, inner, boxW, boxH, initialFont, text, {
        uppercase: isScream,
        maxCapScale: isScream ? 1.15 : 1,
        contourLocalPx: wasCollided ? null : contourLocalPx,
        useOvalProfile: !isSfx && !isEcommerceBlock && isDialogueShape && !wasCollided && (hasCanvasWipe || hasFullBubbleMask),
        paddingRatio: isSfx || isUnboxedArtworkText ? 0.04 : hasCanvasWipe ? 0.03 : hasFullBubbleMask ? 0.04 : shapeClass.indexOf("vl-bubble-dialogue") !== -1 ? 0.08 : undefined
      });
      b.font_size = Number(div.getAttribute("data-font-size")) || Math.round(initialFont * 10) / 10;
      b.render_branch = renderBranch;
      if (b.sourceText) {
        (function (bubbleEl, spanEl, origTxt, trTxt) {
          var showingOrig = false;
          bubbleEl.addEventListener("click", function (ev) {
            ev.stopPropagation();
            showingOrig = !showingOrig;
            spanEl.textContent = showingOrig ? origTxt : trTxt;
          });
        })(div, inner, b.sourceText, wrappedText || (isScream ? text.toUpperCase() : text));
      }
    }

    // Update debug map with final rendered font_size and render_branch when debug mode is enabled
    if (state.debugArtifacts && typeof state.debugArtifacts === "object") {
      try {
        var existingMap = JSON.parse(state.debugArtifacts["02_debug_map.json"] || "[]");
        var byBlockId = new Map();
        for (var bi = 0; bi < state.blocks.length; bi++) {
          var sb = state.blocks[bi];
          if (sb) byBlockId.set(String(sb.id != null ? sb.id : bi), sb);
        }
        var updatedMap = existingMap.map(function (row) {
          var match = byBlockId.get(String(row.id));
          if (!match) return row;
          return Object.assign({}, row, {
            font_size: match.font_size != null ? match.font_size : row.font_size,
            render_branch: match.render_branch || row.render_branch
          });
        });
        state.debugArtifacts["02_debug_map.json"] = JSON.stringify(updatedMap, null, 2);
        globalThis.__VIETLENS_LAST_DEBUG__ = state.debugArtifacts;
      } catch (_dbgErr) {
        // Non-fatal debug serialization error
      }
    }
  }

  function updateImageToolbar(state) {
    state.toolbar.innerHTML = "";

    var mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "vl-ext-img-btn";

    if (state.loading) {
      mainBtn.textContent = state.progressText || "Đang dịch ảnh...";
      mainBtn.disabled = true;
      state.toolbar.classList.add("vl-visible");
    } else if (state.queued) {
      mainBtn.textContent = "Đang chờ dịch...";
      mainBtn.disabled = true;
      state.toolbar.classList.add("vl-visible");
    } else if (state.translated) {
      if (!state.hovering && !(state.ocrWarning && (!state.blocks || state.blocks.length === 0))) {
        state.toolbar.classList.remove("vl-visible");
      }
      mainBtn.textContent = state.showOverlay ? "Ẩn dịch" : "Hiện dịch";
      mainBtn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        state.showOverlay = !state.showOverlay;
        renderImageBubbles(state.img, state);
        updateImageToolbar(state);
      });

      // Press-and-hold button to peek at original raw image instantly
      var peekBtn = document.createElement("button");
      peekBtn.type = "button";
      peekBtn.className = "vl-ext-img-btn";
      peekBtn.textContent = "Giữ xem gốc";
      peekBtn.title = "Nhấn giữ chuột (hoặc giữ phím Alt) để đối chiếu ảnh gốc";
      var startPeek = function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        setLayerPeeking(state, true);
      };
      var endPeek = function (ev) {
        if (ev) ev.stopPropagation();
        setLayerPeeking(state, false);
      };
      peekBtn.addEventListener("pointerdown", startPeek);
      peekBtn.addEventListener("pointerup", endPeek);
      peekBtn.addEventListener("pointerleave", endPeek);
      peekBtn.addEventListener("pointercancel", endPeek);

      var retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "vl-ext-img-btn";
      retryBtn.textContent = "Dịch lại";
      retryBtn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        translateSingleImage(state.img, true);
      });
      if (state.layerTag) {
        var badge = document.createElement("span");
        badge.className = "vl-ext-img-btn";
        badge.style.cursor = "default";
        badge.style.opacity = "0.88";
        badge.textContent = state.layerTag;
        state.toolbar.appendChild(badge);
      }
      state.toolbar.appendChild(peekBtn);
      state.toolbar.appendChild(mainBtn);
      state.toolbar.appendChild(retryBtn);
      return;
    } else {
      if (!state.hovering) {
        state.toolbar.classList.remove("vl-visible");
      }
      mainBtn.textContent = "Dịch ảnh";
      mainBtn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        translateSingleImage(state.img, false);
      });
    }
    state.toolbar.appendChild(mainBtn);
  }

  function isImageNearViewport(img) {
    var rect = img.getBoundingClientRect();
    return (
      rect.width >= 180 &&
      rect.height >= 180 &&
      rect.top < window.innerHeight + 320 &&
      rect.bottom > -240
    );
  }

  function trackImage(img) {
    if (!img) return null;
    var curSrc = img.currentSrc || img.src || "";
    if (trackedImages.has(img)) {
      var existing = trackedImages.get(img);
      if (curSrc && existing.src !== curSrc) {
        if (existing.loading) {
          existing.pendingNextSrc = curSrc;
        } else {
          var hadSrc = Boolean(existing.src);
          existing.src = curSrc;
          if (hadSrc) {
            existing.translated = false;
            existing.blocks = [];
            existing.cleanOverlays = [];
            if (existing._decodedCleanPatches) existing._decodedCleanPatches.clear();
            existing.progressText = "";
            existing.queued = false;
            renderImageBubbles(img, existing);
            updateImageToolbar(existing);
          }
          if (settings.mangaAutoTranslate && !existing.translated && isEligibleMangaImage(img)) {
            if (isImageNearViewport(img)) enqueueMangaAutoImage(img);
            else if (imgIntersectionObserver) imgIntersectionObserver.observe(img);
          }
        }
      }
      return existing;
    }
    if (!isEligibleMangaImage(img)) return null;

    var portal = ensurePortal();
    var layer = document.createElement("div");
    layer.className = "vl-ext-img-layer";
    layer.setAttribute("data-vl-skip", "1");

    var toolbar = document.createElement("div");
    toolbar.className = "vl-ext-img-toolbar";
    layer.appendChild(toolbar);
    portal.appendChild(layer);

    var state = {
      img: img,
      src: curSrc,
      layer: layer,
      toolbar: toolbar,
      blocks: [],
      translated: false,
      showOverlay: true,
      peeking: false,
      loading: false,
      queued: false,
      progressText: "",
      hovering: false
    };

    trackedImages.set(img, state);
    syncImageLayerPosition(img, state);
    updateImageToolbar(state);

    var showHover = function () {
      if (!settings.showImageHoverButton && !state.translated && !state.loading && !state.queued) return;
      state.hovering = true;
      syncImageLayerPosition(img, state);
      toolbar.classList.add("vl-visible");
      if (activePeekKey && state.translated) {
        setLayerPeeking(state, true);
      }
    };
    var hideHover = function () {
      state.hovering = false;
      setLayerPeeking(state, false);
      if (!state.loading && !state.queued) {
        toolbar.classList.remove("vl-visible");
      }
    };

    img.addEventListener("mouseenter", showHover);
    img.addEventListener("mouseleave", function (ev) {
      if (layer.contains(ev.relatedTarget)) return;
      hideHover();
    });
    toolbar.addEventListener("mouseenter", showHover);
    toolbar.addEventListener("mouseleave", hideHover);

    if (imgResizeObserver) imgResizeObserver.observe(img);
    if (settings.mangaAutoTranslate) {
      if (isImageNearViewport(img)) {
        enqueueMangaAutoImage(img);
      } else if (imgIntersectionObserver) {
        imgIntersectionObserver.observe(img);
      }
    }

    return state;
  }

  function enqueueMangaAutoImage(img) {
    if (mangaQueue.indexOf(img) >= 0) return;
    var st = trackedImages.get(img);
    if (!st || st.translated || st.loading) return;
    st.queued = true;
    updateImageToolbar(st);
    mangaQueue.push(img);
    mangaQueue.sort(function (a, b) {
      var ra = a.getBoundingClientRect();
      var rb = b.getBoundingClientRect();
      var yDiff = ra.top - rb.top;
      if (Math.abs(yDiff) > 30) return yDiff;
      return settings.sourceLang === "ja" ? rb.left - ra.left : ra.left - rb.left;
    });
    drainMangaQueue();
  }

  function drainMangaQueue() {
    if (mangaQueueRunning || mangaQueue.length === 0) return;
    var nextImg = mangaQueue.shift();
    var st = trackedImages.get(nextImg);
    if (!st || st.translated || st.loading || !nextImg.isConnected) {
      if (st) {
        st.queued = false;
        updateImageToolbar(st);
      }
      drainMangaQueue();
      return;
    }
    st.queued = false;
    mangaQueueRunning = true;
    translateSingleImage(nextImg, false, function () {
      mangaQueueRunning = false;
      drainMangaQueue();
    });
  }

  function captureImageAsJpegBase64(img) {
    try {
      if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
      var maxSendWidth = 1280;
      var scale = img.naturalWidth > maxSendWidth ? maxSendWidth / img.naturalWidth : 1;
      var w = Math.max(1, Math.round(img.naturalWidth * scale));
      var h = Math.max(1, Math.round(img.naturalHeight * scale));
      if (h > 30000) {
        var hScale = 30000 / h;
        w = Math.max(1, Math.round(w * hScale));
        h = 30000;
      }
      if (w * h > 22000000) {
        var pScale = Math.sqrt(22000000 / (w * h));
        w = Math.max(1, Math.round(w * pScale));
        h = Math.max(1, Math.round(h * pScale));
      }
      var canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      var dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      if (dataUrl && dataUrl.length > 6000000) {
        dataUrl = canvas.toDataURL("image/jpeg", 0.68);
      }
      if (!dataUrl || dataUrl.length > 8000000) return null;
      return dataUrl;
    } catch {
      return null;
    }
  }

  function translateSingleImage(img, forceRefresh, onDone, extraOpts) {
    if (!isExtensionContextValid()) {
      handleInvalidatedContext();
      if (onDone) onDone();
      return;
    }
    var state = trackImage(img);
    if (!state || state.loading) {
      if (onDone) onDone();
      return;
    }
    if (state.translated && !forceRefresh) {
      state.showOverlay = true;
      renderImageBubbles(img, state);
      updateImageToolbar(state);
      if (onDone) onDone();
      return;
    }

    var _mangaUtils =
      (typeof globalThis !== "undefined" && globalThis.VietLensMangaUtils) ||
      (typeof MangaUtils !== "undefined" && MangaUtils ? MangaUtils : null);
    var imgUrl = "";
    try {
      if (_mangaUtils && typeof _mangaUtils.resolveImageSourceUrl === "function") {
        imgUrl = _mangaUtils.resolveImageSourceUrl(img, window.location.href);
      } else if (img) {
        var readFallbackAttr = function (name) {
          return typeof img.getAttribute === "function" ? img.getAttribute(name) || "" : "";
        };
        imgUrl =
          img.currentSrc ||
          img.src ||
          readFallbackAttr("data-src") ||
          readFallbackAttr("data-original") ||
          readFallbackAttr("data-lazy-src") ||
          readFallbackAttr("data-actualsrc") ||
          readFallbackAttr("data-url") ||
          "";
      }
    } catch (_urlErr) {
      imgUrl = (img && (img.currentSrc || img.src)) || "";
    }
    if (!imgUrl) {
      if (onDone) onDone();
      return;
    }

    var reuseLayer1Layout =
      Boolean(extraOpts && extraOpts.reuseLayer1Layout) &&
      Array.isArray(state.blocks) &&
      state.blocks.length > 0;
    var capturedBase64 = reuseLayer1Layout ? null : captureImageAsJpegBase64(img);
    var needsBackgroundFetch = false;
    try {
      needsBackgroundFetch =
        !reuseLayer1Layout &&
        !capturedBase64 &&
        (_mangaUtils && typeof _mangaUtils.isCrossOriginImageUrl === "function"
          ? _mangaUtils.isCrossOriginImageUrl(imgUrl, window.location.href)
          : /^https?:/i.test(imgUrl));
    } catch (_corsErr) {
      needsBackgroundFetch = !reuseLayer1Layout && !capturedBase64 && /^https?:/i.test(imgUrl);
    }

    state.src = imgUrl;
    state.queued = false;
    state.loading = true;
    state.progressText = reuseLayer1Layout
      ? "Đang tinh chỉnh AI..."
      : needsBackgroundFetch
        ? "Đang tải ảnh gốc qua nền..."
        : "Đang chuẩn bị ảnh...";
    try {
      syncImageLayerPosition(img, state);
      updateImageToolbar(state);
    } catch (_uiErr) {
      // Non-fatal UI sync error; keep request going
    }

    var settled = false;
    var startedAtMs = Date.now();
    var HARD_IMAGE_DEADLINE_MS = 95000;
    var IDLE_IMAGE_TIMEOUT_MS = 45000;
    var finishWithError = function (errMsg) {
      if (settled) return;
      settled = true;
      if (state.watchdogTimer) {
        clearTimeout(state.watchdogTimer);
        state.watchdogTimer = null;
      }
      state.resetWatchdog = null;
      state.loading = false;
      state.progressText = "";
      showToast(errMsg, 3800);
      updateImageToolbar(state);
      if (onDone) onDone();
    };

    var armWatchdog = function () {
      if (settled) return;
      if (state.watchdogTimer) clearTimeout(state.watchdogTimer);
      var remainingHardMs = HARD_IMAGE_DEADLINE_MS - (Date.now() - startedAtMs);
      if (remainingHardMs <= 0) {
        finishWithError("Dịch ảnh quá thời gian phản hồi (95s). Đã dừng để tránh treo hàng đợi — hãy thử lại.");
        return;
      }
      var waitMs = Math.min(IDLE_IMAGE_TIMEOUT_MS, remainingHardMs);
      state.watchdogTimer = setTimeout(function () {
        finishWithError("Dịch ảnh quá thời gian phản hồi. Hãy kiểm tra kết nối hoặc bấm thử lại.");
      }, waitMs);
    };
    state.resetWatchdog = armWatchdog;
    armWatchdog();

    try {
      chrome.runtime.sendMessage(
        {
          type: "vl:translate-image",
          imgUrl: imgUrl,
          imageBase64: capturedBase64 || undefined,
          mimeType: capturedBase64 ? "image/jpeg" : undefined,
          needsBackgroundFetch: needsBackgroundFetch,
          pageUrl: window.location.href,
          styleProfile: settings.styleProfile,
          readingMode: settings.readingMode || "thuanviet",
          offlineMtEngine: settings.offlineMtEngine || "moxhimt-30",
          imageMode: settings.imageMode || "auto",
          sourceLang: settings.sourceLang,
          glossary: settings.glossary,
          includeSfx: settings.includeSfx,
          forceRefresh: Boolean(forceRefresh),
          reuseLayer1Cache: reuseLayer1Layout,
          baseBlocks: reuseLayer1Layout ? state.blocks : undefined
        },
        function (resp) {
          if (settled) return;
          settled = true;
          if (state.watchdogTimer) {
            clearTimeout(state.watchdogTimer);
            state.watchdogTimer = null;
          }
          state.resetWatchdog = null;
          state.loading = false;
          state.progressText = "";
          var runtimeErr = null;
          try {
            runtimeErr = chrome && chrome.runtime ? chrome.runtime.lastError : null;
          } catch (_e) {
            handleInvalidatedContext();
            if (onDone) onDone();
            return;
          }
          if (runtimeErr || !resp || !resp.ok) {
            var rtMsg = runtimeErr && runtimeErr.message ? runtimeErr.message : "";
            if (/Extension context invalidated/i.test(rtMsg)) {
              handleInvalidatedContext();
              if (onDone) onDone();
              return;
            }
            console.error(
              "[VietLens][OCR][ResponseError]",
              JSON.stringify({
                runtimeErr: rtMsg || null,
                resp: resp
                  ? {
                      ok: resp.ok,
                      error: resp.error || null,
                      ocrWarning: resp.ocrWarning || null,
                      timeout: resp.timeout || false,
                      stack: resp.stack || null
                    }
                  : null
              })
            );
            var errMsg =
              (resp && resp.error) ||
              (runtimeErr
                ? "Kết nối dịch ảnh bị ngắt hoặc quá thời gian, hãy bấm thử lại."
                : "Không thể dịch ảnh lúc này.");
            showToast(errMsg, 4200);
            updateImageToolbar(state);
            if (onDone) onDone();
            return;
          }
          try {
            ensureComicFontsLoaded(resp.availableFonts);
            state.blocks = Array.isArray(resp.blocks) ? resp.blocks : [];
            state.cleanOverlays = Array.isArray(resp.cleanOverlays) ? resp.cleanOverlays : [];
            state.debugArtifacts = resp.debugArtifacts || null;
            if (state.debugArtifacts) {
              globalThis.__VIETLENS_LAST_DEBUG__ = state.debugArtifacts;
              console.info("[VietLens DebugArtifacts]", {
                files: Object.keys(state.debugArtifacts),
                hint: "window.__VIETLENS_LAST_DEBUG__"
              });
            }
            if (state._decodedCleanPatches) state._decodedCleanPatches.clear();
            state.layerTag = resp.fallbackFromLayer2
              ? "Lớp 1 · Fallback"
              : resp.layer === 2
              ? "Lớp 2 · AI"
              : "Lớp 1 · Offline";
            state.translated = true;
            state.showOverlay = true;
            syncImageLayerPosition(img, state);
            renderImageBubbles(img, state);
            updateImageToolbar(state);
            if (resp.debugStats) {
              console.info("[VietLens Image]", resp.debugStats);
            } else {
              console.info("[VietLens Image]", {
                fromCache: Boolean(resp.fromCache),
                layer: resp.layer,
                finalBlocks: state.blocks.length
              });
            }
            if (resp.visionFallbackError) {
              console.warn("[VietLens][VisionFallback]", resp.visionFallbackError);
            }
            state.ocrWarning = resp.ocrWarning || "";
            if (resp.fallbackFromLayer2) {
              showToast("AI Lớp 2 tạm lỗi/mất mạng — đã giữ bản dịch Lớp 1 Offline.", 3200);
            } else if (resp.missingZhPack && state.blocks.length === 0) {
              showToast(
                "Windows chưa cài gói OCR tiếng Trung (zh-CN). Hãy chạy Add-WindowsCapability Language.OCR~~~zh-CN~0.0.1.0.",
                4500
              );
            } else if (state.blocks.length === 0 && resp.ocrWarning) {
              console.error("[VietLens][OCR] 0 blocks with warning:", resp.ocrWarning);
              showToast("OCR gặp lỗi: " + resp.ocrWarning, 5000);
              updateImageToolbar(state);
            } else if (state.blocks.length === 0) {
              showToast("Không phát hiện thoại ngoại ngữ trong ảnh này.", 2500);
            } else if (resp.quota && typeof resp.quota.remaining === "number") {
              showToast(
                "Lớp 1 Offline · Còn " + resp.quota.remaining + "/" + resp.quota.limit + " lượt ảnh miễn phí hôm nay.",
                2600
              );
            }
            if (state.pendingNextSrc) {
              var nextLazySrc = state.pendingNextSrc;
              state.pendingNextSrc = "";
              if ((img.currentSrc || img.src || "") === nextLazySrc && nextLazySrc !== state.src) {
                state.src = nextLazySrc;
                state.translated = false;
                state.blocks = [];
                if (settings.mangaAutoTranslate && isEligibleMangaImage(img)) {
                  enqueueMangaAutoImage(img);
                }
              }
            }
          } catch (renderErr) {
            console.error("[VietLens][OCR][RenderImageError]", renderErr, renderErr && renderErr.stack);
            showToast("Không thể hiển thị lớp dịch lên ảnh này.", 3200);
            try {
              updateImageToolbar(state);
            } catch (_tbErr) {
              // Ignore secondary toolbar error
            }
          }
          if (onDone) onDone();
        }
      );
    } catch (sendErr) {
      var sendMsg = sendErr && sendErr.message ? String(sendErr.message) : "";
      if (/Extension context invalidated/i.test(sendMsg)) {
        handleInvalidatedContext();
        finishWithError("Extension vừa được cập nhật, hãy tải lại trang (F5) rồi thử lại.");
      } else {
        console.warn("[VietLens][SendImageError]", sendErr);
        finishWithError("Không thể gửi yêu cầu dịch ảnh lúc này. Hãy thử lại.");
      }
    }
  }

  function scanImages() {
    var imgs = document.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img) continue;
      if (img.dataset && !img.dataset.vlImgHooked) {
        img.dataset.vlImgHooked = "1";
        img.addEventListener("load", function () {
          trackImage(this);
        });
      }
      if (img.complete) {
        trackImage(img);
      }
    }
  }

  function syncAllLayerBoxes() {
    trackedImages.forEach(function (state, img) {
      syncImageLayerPosition(img, state);
    });
  }

  function syncAllImagePositions() {
    trackedImages.forEach(function (state, img) {
      syncImageLayerPosition(img, state);
      if (state.translated && state.showOverlay) {
        renderImageBubbles(img, state);
      }
    });
  }

  function handleMutations(mutations) {
    if (!isExtensionContextValid()) {
      handleInvalidatedContext();
      return;
    }
    if (isApplyingTranslation > 0) return;
    var foundImages = false;
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (m.type === "attributes") {
        var target = m.target;
        if (!target || target.nodeType !== 1) continue;
        if (target.tagName === "IMG") {
          foundImages = true;
          continue;
        }
        if (isSkippedElement(target)) continue;
        var attr = m.attributeName;
        if (TOOLTIP_ATTRS.indexOf(attr) >= 0) {
          registerTooltipAttributes(target, true);
        } else if (pageActive && (attr === "style" || attr === "class" || attr === "aria-hidden")) {
          if (isFloatingTooltipElement(target)) {
            scanTextRoot(target, true);
          }
        }
        continue;
      }

      if (m.type === "characterData") {
        var tNode = m.target;
        if (!tNode || tNode.nodeType !== 3) continue;
        var pEl = tNode.parentElement;
        if (!pEl || isSkippedElement(pEl)) continue;
        var existing = entryByTextNode.get(tNode);
        var curRaw = tNode.nodeValue || "";
        if (existing && existing.kind === "text") {
          var expected = existing.lead + existing.translated + existing.trail;
          if (curRaw !== expected && curRaw !== existing.originalRaw && !shouldSkipText(curRaw)) {
            var parts = splitWhitespace(curRaw);
            if (parts.core && !shouldSkipText(parts.core)) {
              existing.originalRaw = curRaw;
              existing.lead = parts.lead;
              existing.core = parts.core;
              existing.trail = parts.trail;
              existing.translated = "";
              existing.queued = true;
              if (pageActive) enqueueEntry(existing, isFloatingTooltipElement(pEl));
            }
          }
        } else if (!trackedNodes.has(tNode)) {
          registerTextNode(tNode, isFloatingTooltipElement(pEl));
        }
        continue;
      }

      var added = m.addedNodes;
      for (var j = 0; j < added.length; j++) {
        var n = added[j];
        if (n.nodeType === 3) {
          var urgentText = Boolean(n.parentElement && isFloatingTooltipElement(n.parentElement));
          registerTextNode(n, urgentText);
        } else if (n.nodeType === 1 && !isSkippedElement(n)) {
          if (n.tagName === "IMG") foundImages = true;
          else if (n.querySelector && n.querySelector("img")) foundImages = true;
          scanTextRoot(n, isFloatingTooltipElement(n));
        }
      }
    }
    if (foundImages) {
      if (imgScanTimer) clearTimeout(imgScanTimer);
      imgScanTimer = setTimeout(scanImages, 200);
    }
  }

  function setupObservers() {
    imgResizeObserver = new ResizeObserver(function () {
      syncAllImagePositions();
    });

    imgIntersectionObserver = new IntersectionObserver(
      function (entries) {
        if (!settings.mangaAutoTranslate) return;
        for (var i = 0; i < entries.length; i++) {
          var io = entries[i];
          if (!io.isIntersecting) continue;
          var img = io.target;
          var st = trackedImages.get(img);
          if (st && !st.translated && !st.loading) {
            enqueueMangaAutoImage(img);
          }
          imgIntersectionObserver.unobserve(img);
        }
      },
      { rootMargin: "240px 0px 320px 0px", threshold: 0.05 }
    );

    window.addEventListener("resize", syncAllImagePositions, { passive: true });

    var scrollSyncPending = false;
    window.addEventListener(
      "scroll",
      function () {
        if (scrollSyncPending) return;
        scrollSyncPending = true;
        window.requestAnimationFrame(function () {
          scrollSyncPending = false;
          syncAllLayerBoxes();
        });
      },
      { passive: true, capture: true }
    );

    // Debounced hover listener for native HTML tooltips & delayed JS/React Portal tooltips (e.g. Pixiv)
    var hoverTooltipTimer = null;
    var hoverPortalTimer1 = null;
    var hoverPortalTimer2 = null;
    document.addEventListener(
      "mouseover",
      function (ev) {
        if (!pageActive) return;
        var target = ev.target;
        if (!target || target.nodeType !== 1 || isSkippedElement(target)) return;
        if (hoverTooltipTimer) clearTimeout(hoverTooltipTimer);
        hoverTooltipTimer = setTimeout(function () {
          var cur = target;
          var steps = 0;
          while (cur && cur.nodeType === 1 && steps < 4) {
            registerTooltipAttributes(cur, true);
            cur = cur.parentElement;
            steps++;
          }
          if (hoverPortalTimer1) clearTimeout(hoverPortalTimer1);
          if (hoverPortalTimer2) clearTimeout(hoverPortalTimer2);
          hoverPortalTimer1 = setTimeout(scanFloatingPortalsUrgent, 90);
          hoverPortalTimer2 = setTimeout(scanFloatingPortalsUrgent, 240);
        }, 35);
      },
      { passive: true }
    );

    // Keyboard Hold-to-Peek original image: hold Alt while hovering any translated comic image
    window.addEventListener("keydown", function (ev) {
      if (ev.key === "Alt" && !activePeekKey) {
        activePeekKey = true;
        trackedImages.forEach(function (st) {
          if (st.translated && st.hovering) {
            setLayerPeeking(st, true);
          }
        });
      }
    });
    var releasePeekKey = function () {
      if (!activePeekKey) return;
      activePeekKey = false;
      trackedImages.forEach(function (st) {
        if (st.peeking) setLayerPeeking(st, false);
      });
    };
    window.addEventListener("keyup", function (ev) {
      if (ev.key === "Alt") releasePeekKey();
    });
    window.addEventListener("blur", releasePeekKey);

    // Fallback hover hit-test so manga sites placing transparent click overlays above <img> still trigger toolbar
    var lastHoverCheckAt = 0;
    document.addEventListener(
      "mousemove",
      function (ev) {
        var now = Date.now();
        if (now - lastHoverCheckAt < 90) return;
        lastHoverCheckAt = now;
        var cx = ev.clientX;
        var cy = ev.clientY;
        trackedImages.forEach(function (state, img) {
          if (!img.isConnected) return;
          var rect = img.getBoundingClientRect();
          var inside =
            rect.width >= 180 &&
            rect.height >= 180 &&
            cx >= rect.left &&
            cx <= rect.right &&
            cy >= rect.top &&
            cy <= rect.bottom;
          if (inside) {
            if (!settings.showImageHoverButton && !state.translated && !state.loading && !state.queued) return;
            if (!state.hovering) {
              state.hovering = true;
              syncImageLayerPosition(img, state);
              state.toolbar.classList.add("vl-visible");
              if (activePeekKey && state.translated) setLayerPeeking(state, true);
            }
          } else if (state.hovering && !state.layer.contains(ev.target)) {
            state.hovering = false;
            setLayerPeeking(state, false);
            if (!state.loading && !state.queued) {
              state.toolbar.classList.remove("vl-visible");
            }
          }
        });
      },
      { passive: true }
    );

    if (document.body) {
      mutationObserver = new MutationObserver(handleMutations);
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "src", "srcset", "data-src",
          "title", "aria-label", "data-tooltip", "data-original-title", "data-title",
          "aria-hidden", "style", "class"
        ]
      });
    }
  }

  function getStats() {
    var translatedTextCount = 0;
    for (var i = 0; i < allEntries.length; i++) {
      if (allEntries[i].translated) translatedTextCount++;
    }
    var translatedImgCount = 0;
    trackedImages.forEach(function (st) {
      if (st.translated) translatedImgCount++;
    });
    return {
      pageActive: pageActive,
      hostname: window.location.hostname,
      displayMode: settings.displayMode,
      styleProfile: settings.styleProfile,
      readingMode: settings.readingMode || "thuanviet",
      offlineMtEngine: settings.offlineMtEngine || "moxhimt-30",
      sourceLang: settings.sourceLang,
      mangaAutoTranslate: settings.mangaAutoTranslate,
      translatedTextCount: translatedTextCount,
      totalTextCount: allEntries.length,
      trackedImgCount: trackedImages.size,
      translatedImgCount: translatedImgCount
    };
  }

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "vl:image-progress" && msg.imgUrl) {
      trackedImages.forEach(function (st) {
        var matchesUrl =
          st.src === msg.imgUrl ||
          (st.img && (st.img.currentSrc === msg.imgUrl || st.img.src === msg.imgUrl));
        if (st.loading && matchesUrl) {
          if (typeof st.resetWatchdog === "function") {
            st.resetWatchdog();
          }
          if (msg.stage === "fetch") {
            st.progressText = "Đang tải ảnh...";
          } else {
            var prefix = msg.stage === "ocr" ? "Đang OCR" : "Đang dịch";
            if (msg.total > 1) {
              st.progressText =
                msg.done === 0
                  ? prefix + " (0/" + msg.total + " mảnh)..."
                  : prefix + " (" + msg.done + "/" + msg.total + " mảnh)...";
            } else {
              st.progressText = prefix + " ảnh...";
            }
          }
          updateImageToolbar(st);
        }
      });
      return false;
    }

    if (msg.type === "vl:get-status") {
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:toggle-page-translate") {
      if (pageActive) {
        stopPageTranslation();
        showToast("VietLens: Đã tắt dịch trang này", 2000);
      } else {
        var foundCount = startPageTranslation();
        showToast(
          foundCount > 0
            ? "VietLens: Đang dịch trang..."
            : "VietLens: Không tìm thấy chữ ngoại ngữ cần dịch trên trang này.",
          2400
        );
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:set-page-active") {
      if (msg.active) {
        startPageTranslation();
      } else {
        stopPageTranslation();
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:toggle-manga-mode") {
      settings.mangaAutoTranslate = !settings.mangaAutoTranslate;
      chrome.storage.local.get("vietlensSettings", function (res) {
        var next = Object.assign({}, res.vietlensSettings || {}, {
          mangaAutoTranslate: settings.mangaAutoTranslate
        });
        chrome.storage.local.set({ vietlensSettings: next });
      });
      if (settings.mangaAutoTranslate) {
        scanImages();
        trackedImages.forEach(function (st, img) {
          if (!st.translated && !st.loading && imgIntersectionObserver) {
            imgIntersectionObserver.observe(img);
          }
        });
        showToast("VietLens: Đã bật tự động dịch truyện tranh theo thứ tự trang", 2400);
      } else {
        mangaQueue.forEach(function (qImg) {
          var qSt = trackedImages.get(qImg);
          if (qSt) {
            qSt.queued = false;
            updateImageToolbar(qSt);
          }
        });
        mangaQueue = [];
        showToast("VietLens: Đã tắt tự động dịch ảnh (vẫn dịch tay khi rê chuột)", 2400);
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:apply-settings") {
      var prevStyle = settings.styleProfile;
      var prevReadingMode = settings.readingMode || "thuanviet";
      var prevOfflineMt = settings.offlineMtEngine || "moxhimt-30";
      var prevImageMode = settings.imageMode || "auto";
      var prevLang = settings.sourceLang;
      var prevGloss = JSON.stringify(settings.glossary || []);
      var prevSfx = Boolean(settings.includeSfx);
      var prevAdaptive = settings.adaptiveBubbleColors !== false;

      settings = Object.assign({}, settings, msg.settings || {});

      if (settings.mangaAutoTranslate) {
        scanImages();
        trackedImages.forEach(function (st, img) {
          if (!st.translated && !st.loading && imgIntersectionObserver) {
            imgIntersectionObserver.observe(img);
          }
        });
      }

      if (prevSfx !== Boolean(settings.includeSfx) || prevAdaptive !== (settings.adaptiveBubbleColors !== false)) {
        trackedImages.forEach(function (st, img) {
          if (st.translated && st.showOverlay) {
            renderImageBubbles(img, st);
          }
        });
      }

      var needRetranslate =
        prevStyle !== settings.styleProfile ||
        prevReadingMode !== (settings.readingMode || "thuanviet") ||
        prevOfflineMt !== (settings.offlineMtEngine || "moxhimt-30") ||
        prevImageMode !== (settings.imageMode || "auto") ||
        prevLang !== settings.sourceLang ||
        prevGloss !== JSON.stringify(settings.glossary || []);

      if (needRetranslate) {
        var canReuseImageOcr =
          prevLang === settings.sourceLang &&
          prevSfx === Boolean(settings.includeSfx) &&
          prevImageMode === (settings.imageMode || "auto") &&
          !(prevStyle === "vietphrase" && settings.styleProfile !== "vietphrase");
        if (pageActive) {
          retranslatePage();
        } else {
          retranslateTranslatedImages(canReuseImageOcr);
          applyAllDisplayModes();
        }
      } else {
        applyAllDisplayModes();
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:retranslate") {
      if (!pageActive) {
        startPageTranslation();
        retranslateTranslatedImages();
      } else {
        retranslatePage();
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:context-translate-image" && msg.srcUrl) {
      var imgs = document.querySelectorAll("img");
      for (var i = 0; i < imgs.length; i++) {
        if (imgs[i].currentSrc === msg.srcUrl || imgs[i].src === msg.srcUrl) {
          translateSingleImage(imgs[i], true);
          break;
        }
      }
      return false;
    }

    return false;
  });

  chrome.storage.local.get("vietlensSettings", function (res) {
    if (res && res.vietlensSettings) {
      settings = Object.assign({}, settings, res.vietlensSettings);
    }
    setupObservers();
    scanImages();

    var host = window.location.hostname;
    if (Array.isArray(settings.autoDomains) && settings.autoDomains.indexOf(host) >= 0) {
      startPageTranslation();
    }
  });
})();
