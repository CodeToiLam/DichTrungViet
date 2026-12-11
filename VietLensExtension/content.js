(function () {
  "use strict";
  if (window.__VIETLENS_EXT_LOADED__) return;
  window.__VIETLENS_EXT_LOADED__ = true;

  var SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT",
    "SELECT", "OPTION", "CODE", "PRE", "SVG", "MATH", "IFRAME", "OBJECT", "CANVAS"
  ]);

  var BLOCK_TAGS = new Set([
    "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "DD", "DT",
    "BLOCKQUOTE", "FIGCAPTION", "ARTICLE", "SECTION", "MAIN", "HEADER", "FOOTER", "TD", "TH"
  ]);

  var VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;
  var CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
  var LATIN_WORD_RE = /[A-Za-z]{2,}/;

  var settings = {
    displayMode: "replace",
    styleProfile: "vietphrase",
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

  // DOM Text Translation state
  var localCache = new Map();
  var entriesByElement = new Map();
  var allEntries = [];
  var trackedNodes = new WeakSet();
  var pendingBySource = new Map();
  var inFlightSources = new Set();
  var activeRequests = 0;
  var MAX_CONCURRENCY = 2;
  var flushTimer = null;
  var currentEpoch = 1;
  var mutationObserver = null;

  // Manga Image Overlay & Sequential Context Queue state
  var overlayPortal = null;
  var trackedImages = new Map();
  var imgIntersectionObserver = null;
  var imgResizeObserver = null;
  var imgScanTimer = null;
  var toastTimer = null;
  var mangaQueue = [];
  var mangaQueueRunning = false;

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
    var text = raw.replace(/\s+/g, " ").trim();
    if (!text) return true;
    var hasCjk = CJK_RE.test(text);
    if (!hasCjk && text.length < 2) return true;
    if (/^https?:\/\/\S+$/i.test(text)) return true;
    if (/^[\d\s.,:/\-–—|+()[\]{}%$€£¥#@!?*~•·"'`<>_=\\]+$/.test(text)) return true;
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
    return settings.styleProfile + "|" + settings.sourceLang + "|" + text;
  }

  function isSkippedElement(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (SKIP_TAGS.has(cur.tagName)) return true;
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

  function removeBilingualNode(entry) {
    if (entry.bilingualNode && entry.bilingualNode.parentNode) {
      entry.bilingualNode.parentNode.removeChild(entry.bilingualNode);
    }
    entry.bilingualNode = null;
  }

  function applyEntryDisplay(entry) {
    if (!entry.node || !entry.node.parentNode) return;

    if (!pageActive || settings.displayMode === "original" || !entry.translated) {
      removeBilingualNode(entry);
      if (entry.node.nodeValue !== entry.originalRaw) {
        entry.node.nodeValue = entry.originalRaw;
      }
      return;
    }

    if (settings.displayMode === "replace") {
      removeBilingualNode(entry);
      var replaced = entry.lead + entry.translated + entry.trail;
      if (entry.node.nodeValue !== replaced) {
        entry.node.nodeValue = replaced;
      }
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

  function enqueueEntry(entry) {
    if (!pageActive || !entry || !entry.core) return;
    var key = makeCacheKey(entry.core);
    if (localCache.has(key)) {
      entry.translated = localCache.get(key);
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

    if (entry.parentEl) {
      entry.parentEl.classList.add("vl-ext-translating");
    }
    scheduleFlush();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(function () {
      flushTimer = null;
      drainQueue();
    }, 65);
  }

  function drainQueue() {
    if (!pageActive) return;
    while (activeRequests < MAX_CONCURRENCY && pendingBySource.size > 0) {
      var batchTexts = [];
      var batchMap = new Map();
      var totalChars = 0;

      for (var item of pendingBySource.entries()) {
        var src = item[0];
        var set = item[1];
        if (inFlightSources.has(src)) continue;
        if (batchTexts.length >= 22 || (batchTexts.length > 0 && totalChars + src.length > 2800)) {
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
    activeRequests++;
    chrome.runtime.sendMessage(
      {
        type: "vl:translate-texts",
        texts: batchTexts,
        styleProfile: settings.styleProfile,
        sourceLang: settings.sourceLang,
        glossary: settings.glossary
      },
      function (resp) {
        activeRequests = Math.max(0, activeRequests - 1);
        for (var k = 0; k < batchTexts.length; k++) {
          inFlightSources.delete(batchTexts[k]);
        }

        if (chrome.runtime.lastError || !resp || !resp.ok) {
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
            localCache.set(makeCacheKey(src), tr);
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
              enqueueEntry(entry);
            }
          }
        }
        textObserver.unobserve(el);
      }
    },
    { rootMargin: "320px 0px 420px 0px", threshold: 0.01 }
  );

  function registerTextNode(textNode) {
    if (trackedNodes.has(textNode)) return;
    var parentEl = textNode.parentElement;
    if (!parentEl || isSkippedElement(parentEl)) return;

    var raw = textNode.nodeValue || "";
    if (shouldSkipText(raw)) return;

    var parts = splitWhitespace(raw);
    if (!parts.core || shouldSkipText(parts.core)) return;

    trackedNodes.add(textNode);
    var entry = {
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
    allEntries.push(entry);

    var arr = entriesByElement.get(parentEl);
    if (!arr) {
      arr = [];
      entriesByElement.set(parentEl, arr);
      if (pageActive) textObserver.observe(parentEl);
    }
    arr.push(entry);

    if (pageActive) {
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
        enqueueEntry(entry);
      }
    }
  }

  function scanTextRoot(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      registerTextNode(node);
    }
  }

  function startPageTranslation() {
    pageActive = true;
    if (originalTitle && !shouldSkipText(originalTitle)) {
      enqueueEntry({
        node: null,
        parentEl: null,
        originalRaw: originalTitle,
        lead: "",
        core: originalTitle.trim(),
        trail: "",
        translated: "",
        bilingualNode: null,
        queued: true
      });
    }

    scanTextRoot(document.body);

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
    pendingBySource.clear();
    applyAllDisplayModes();
  }

  function retranslatePage() {
    currentEpoch++;
    pendingBySource.clear();
    inFlightSources.clear();
    localCache.clear();
    for (var i = 0; i < allEntries.length; i++) {
      var entry = allEntries[i];
      entry.translated = "";
      entry.queued = false;
      applyEntryDisplay(entry);
      if (pageActive && entry.parentEl) {
        textObserver.observe(entry.parentEl);
      }
    }
  }

  // =========================================================================
  // MANGA / MANHUA IMAGE TRANSLATION OVERLAY 2.0
  // Adaptive colors + organic bubble shapes + real DOM auto-fit (zero clipping)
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

  function syncImageLayerPosition(img, state) {
    if (!img.isConnected) {
      if (state.layer.parentNode) state.layer.parentNode.removeChild(state.layer);
      trackedImages.delete(img);
      return;
    }
    var rect = img.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) {
      state.layer.style.display = "none";
      return;
    }
    state.layer.style.display = "block";
    state.layer.style.left = rect.left + window.scrollX + "px";
    state.layer.style.top = rect.top + window.scrollY + "px";
    state.layer.style.width = rect.width + "px";
    state.layer.style.height = rect.height + "px";
  }

  /**
   * Real DOM auto-fit typography loop: ensures 100% of Vietnamese text fits inside
   * the bubble without clipping. Gently expands height/width slightly if needed at min font size.
   */
  function fitBubbleTypography(div, innerSpan, boxW, boxH, initialFontPx) {
    var minFont = 9.5;
    var maxFont = Math.max(minFont, Math.min(22, initialFontPx));
    var lo = minFont;
    var hi = maxFont;
    var best = minFont;

    // Binary search for largest font size that fits cleanly inside inner padded area
    // (.vl-ext-img-bubble has padding: 4px 6px with border-box sizing => 8px V, 12px H)
    for (var step = 0; step < 8; step++) {
      var mid = (lo + hi) / 2;
      div.style.fontSize = mid.toFixed(1) + "px";
      var availH = Math.max(8, div.clientHeight - 8);
      var availW = Math.max(12, div.clientWidth - 12);
      var fitsH = innerSpan.scrollHeight <= availH;
      var fitsW = innerSpan.scrollWidth <= availW;
      if (fitsH && fitsW) {
        best = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    div.style.fontSize = best.toFixed(1) + "px";

    // If text is still taller than the box at minimum readable size, gently expand width (+14%)
    // and height (+35%) centered so zero words are ever truncated
    if (innerSpan.scrollHeight > Math.max(8, div.clientHeight - 8) && boxH > 0) {
      var parentW = div.parentElement ? div.parentElement.clientWidth || 1 : 1;
      var parentH = div.parentElement ? div.parentElement.clientHeight || 1 : 1;
      if (boxW > 0) {
        var neededW = Math.min(boxW * 1.14, boxW + 26);
        var deltaW = neededW - boxW;
        if (deltaW > 1) {
          var curLeftPct = parseFloat(div.style.left) || 0;
          var deltaWPct = (deltaW / parentW) * 100;
          div.style.left = Math.max(0.5, curLeftPct - deltaWPct / 2).toFixed(2) + "%";
          div.style.width = ((neededW / parentW) * 100).toFixed(2) + "%";
        }
      }
      if (innerSpan.scrollHeight > Math.max(8, div.clientHeight - 8)) {
        var neededH = Math.min(boxH * 1.35, innerSpan.scrollHeight + 12);
        var deltaH = neededH - boxH;
        if (deltaH > 1) {
          var curTopPct = parseFloat(div.style.top) || 0;
          var deltaHPct = (deltaH / parentH) * 100;
          div.style.top = Math.max(0.5, curTopPct - deltaHPct / 2).toFixed(2) + "%";
          div.style.height = ((neededH / parentH) * 100).toFixed(2) + "%";
        }
      }
    }
  }

  function renderImageBubbles(img, state) {
    var oldBubbles = state.layer.querySelectorAll(".vl-ext-img-bubble");
    for (var i = 0; i < oldBubbles.length; i++) {
      oldBubbles[i].remove();
    }

    if (!state.showOverlay || !Array.isArray(state.blocks) || state.blocks.length === 0) {
      return;
    }

    var rect = img.getBoundingClientRect();
    var imgW = rect.width || 600;
    var imgH = rect.height || 800;

    for (var j = 0; j < state.blocks.length; j++) {
      var b = state.blocks[j];
      if (!b || !Array.isArray(b.bbox) || b.bbox.length < 4) continue;
      var blockType = String(b.blockType || "dialogue").toLowerCase();
      if (!settings.includeSfx && blockType === "sfx") continue;

      var y1 = b.bbox[0],
        x1 = b.bbox[1],
        y2 = b.bbox[2],
        x2 = b.bbox[3];
      var leftPct = Math.max(0, x1 / 10);
      var topPct = Math.max(0, y1 / 10);
      var widthPct = Math.max(5.5, (x2 - x1) / 10);
      var heightPct = Math.max(2.6, (y2 - y1) / 10);

      var boxW = (widthPct / 100) * imgW;
      var boxH = (heightPct / 100) * imgH;
      var text = String(b.translatedText || "").trim();
      if (!text) continue;

      var div = document.createElement("div");
      var shapeClass =
        blockType === "sfx"
          ? "vl-bubble-sfx"
          : b.boxType === "narration" || blockType === "narration"
          ? "vl-bubble-narration"
          : "vl-bubble-dialogue";
      div.className = "vl-ext-img-bubble " + shapeClass;
      div.setAttribute("data-vl-skip", "1");
      div.style.left = leftPct.toFixed(2) + "%";
      div.style.top = topPct.toFixed(2) + "%";
      div.style.width = widthPct.toFixed(2) + "%";
      div.style.height = heightPct.toFixed(2) + "%";

      // Adaptive sampled background & ink colors (falls back to clean paper white)
      var bgColor =
        settings.adaptiveBubbleColors && b.bgColor ? b.bgColor : "rgb(255, 255, 255)";
      var fgColor =
        settings.adaptiveBubbleColors && b.textColor ? b.textColor : "#111827";
      div.style.setProperty("--vl-bubble-bg", bgColor);
      div.style.setProperty("--vl-bubble-fg", fgColor);

      // Soft organic corner radius proportional to bubble height for dialogue bubbles
      if (shapeClass === "vl-bubble-dialogue") {
        var radiusPx = Math.max(12, Math.min(22, Math.round(Math.min(boxW, boxH) * 0.24)));
        div.style.borderRadius = radiusPx + "px";
      }

      div.title = b.sourceText
        ? "Gốc: " + b.sourceText + " (bấm để đổi gốc/dịch)"
        : "";

      var inner = document.createElement("span");
      inner.className = "vl-ext-bubble-inner";
      inner.textContent = text;
      div.appendChild(inner);
      if (b.sourceText) {
        (function (bubbleEl, spanEl, origTxt, trTxt) {
          var showingOrig = false;
          bubbleEl.addEventListener("click", function (ev) {
            ev.stopPropagation();
            showingOrig = !showingOrig;
            spanEl.textContent = showingOrig ? origTxt : trTxt;
          });
        })(div, inner, b.sourceText, text);
      }
      state.layer.appendChild(div);

      var lineCount = Math.max(1, Number(b.lineCount) || 1);
      var sourceLineH = boxH / lineCount;
      var areaEst = Math.sqrt((boxW * boxH) / Math.max(10, text.length * 0.95));
      var initialFont = Math.max(11, Math.min(21, Math.max(sourceLineH * 0.72, areaEst)));
      fitBubbleTypography(div, inner, boxW, boxH, initialFont);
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
      if (!state.hovering) {
        state.toolbar.classList.remove("vl-visible");
      }
      mainBtn.textContent = state.showOverlay ? "Xem ảnh gốc" : "Hiện bản dịch";
      mainBtn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        state.showOverlay = !state.showOverlay;
        renderImageBubbles(state.img, state);
        updateImageToolbar(state);
      });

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
    var curSrc = img.currentSrc || img.src || "";
    if (trackedImages.has(img)) {
      var existing = trackedImages.get(img);
      if (curSrc && existing.src !== curSrc && !existing.loading) {
        var hadSrc = Boolean(existing.src);
        existing.src = curSrc;
        if (hadSrc) {
          existing.translated = false;
          existing.blocks = [];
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
    };
    var hideHover = function () {
      state.hovering = false;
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
    // Keep queue ordered top-to-bottom (and LTR/RTL tie-breaker) so Page 1 feeds Chapter Context into Page 2!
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

  /**
   * Captures the already-loaded <img> pixels to a clean JPEG base64 string via <canvas>.
   * Defeats hotlink Referer blocks, handles blob: URLs, and normalizes WebP/AVIF.
   * Returns null silently if canvas is tainted by cross-origin CORS restrictions.
   */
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

  function translateSingleImage(img, forceRefresh, onDone) {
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

    var imgUrl = img.currentSrc || img.src || "";
    if (!imgUrl) {
      if (onDone) onDone();
      return;
    }

    var capturedBase64 = captureImageAsJpegBase64(img);

    state.src = imgUrl;
    state.queued = false;
    state.loading = true;
    state.progressText = "Đang chuẩn bị ảnh...";
    syncImageLayerPosition(img, state);
    updateImageToolbar(state);

    var settled = false;
    var finishWithError = function (errMsg) {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      state.loading = false;
      state.progressText = "";
      showToast(errMsg, 3800);
      updateImageToolbar(state);
      if (onDone) onDone();
    };

    var watchdog = setTimeout(function () {
      finishWithError("Dịch ảnh quá thời gian phản hồi (60s). Hãy kiểm tra kết nối hoặc bấm thử lại.");
    }, 60000);

    try {
      chrome.runtime.sendMessage(
        {
          type: "vl:translate-image",
          imgUrl: imgUrl,
          imageBase64: capturedBase64 || undefined,
          mimeType: capturedBase64 ? "image/jpeg" : undefined,
          pageUrl: window.location.href,
          styleProfile: settings.styleProfile,
          sourceLang: settings.sourceLang,
          glossary: settings.glossary,
          includeSfx: settings.includeSfx,
          forceRefresh: Boolean(forceRefresh)
        },
        function (resp) {
          if (settled) return;
          settled = true;
          clearTimeout(watchdog);
          state.loading = false;
          state.progressText = "";
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            var errMsg =
              (resp && resp.error) ||
              (chrome.runtime.lastError
                ? "Kết nối dịch ảnh bị ngắt hoặc quá thời gian, hãy bấm thử lại."
                : "Không thể dịch ảnh lúc này.");
            showToast(errMsg, 3800);
            updateImageToolbar(state);
            if (onDone) onDone();
            return;
          }
          state.blocks = Array.isArray(resp.blocks) ? resp.blocks : [];
          state.layerTag = resp.layer === 2 ? "Lớp 2 · AI" : "Lớp 1 · Offline";
          state.translated = true;
          state.showOverlay = true;
          syncImageLayerPosition(img, state);
          renderImageBubbles(img, state);
          updateImageToolbar(state);
          if (state.blocks.length === 0) {
            showToast("Không phát hiện thoại ngoại ngữ trong ảnh này.", 2500);
          } else if (resp.quota && typeof resp.quota.remaining === "number") {
            showToast(
              "Lớp 1 Offline · Còn " + resp.quota.remaining + "/" + resp.quota.limit + " lượt ảnh miễn phí hôm nay.",
              2600
            );
          }
          if (onDone) onDone();
        }
      );
    } catch {
      finishWithError("Extension vừa được cập nhật, hãy tải lại trang (F5) rồi thử lại.");
    }
  }

  function scanImages() {
    var imgs = document.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img.dataset.vlImgHooked) {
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
            }
          } else if (state.hovering && !state.layer.contains(ev.target)) {
            state.hovering = false;
            if (!state.loading && !state.queued) {
              state.toolbar.classList.remove("vl-visible");
            }
          }
        });
      },
      { passive: true }
    );

    if (document.body) {
      mutationObserver = new MutationObserver(function (mutations) {
        var foundImages = false;
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.type === "attributes" && m.target && m.target.tagName === "IMG") {
            foundImages = true;
            continue;
          }
          var added = m.addedNodes;
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n.nodeType === 3) {
              registerTextNode(n);
            } else if (n.nodeType === 1 && !isSkippedElement(n)) {
              if (n.tagName === "IMG") foundImages = true;
              else if (n.querySelector && n.querySelector("img")) foundImages = true;
              scanTextRoot(n);
            }
          }
        }
        if (foundImages) {
          if (imgScanTimer) clearTimeout(imgScanTimer);
          imgScanTimer = setTimeout(scanImages, 200);
        }
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src", "srcset", "data-src"]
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
        prevLang !== settings.sourceLang ||
        prevGloss !== JSON.stringify(settings.glossary || []);

      if (needRetranslate && pageActive) {
        retranslatePage();
      } else {
        applyAllDisplayModes();
      }
      sendResponse(getStats());
      return false;
    }

    if (msg.type === "vl:retranslate") {
      if (!pageActive) {
        startPageTranslation();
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
