/**
 * Lightweight, self-contained DOM translator runtime injected into proxied webpages.
 * Served via GET /api/web-translator-client.js on the same origin as the VietLens app.
 */
export const WEB_TRANSLATOR_CLIENT_JS = `(function () {
  "use strict";
  if (window.__VIETLENS_WEB_RUNTIME__) return;
  window.__VIETLENS_WEB_RUNTIME__ = true;

  var configEl = document.getElementById("vietlens-config");
  var config = {
    targetUrl: window.location.href,
    displayMode: "replace",
    styleProfile: "vietphrase",
    sourceLang: "auto",
    isSample: false,
    sampleSlug: "",
    glossary: []
  };

  if (configEl && configEl.textContent) {
    try {
      var parsed = JSON.parse(configEl.textContent);
      if (parsed && typeof parsed === "object") {
        config = Object.assign(config, parsed);
      }
    } catch (_) {}
  }

  var SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT",
    "SELECT", "OPTION", "CODE", "PRE", "SVG", "MATH", "IFRAME", "OBJECT", "CANVAS"
  ]);

  var BLOCK_TAGS = new Set([
    "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "DD", "DT",
    "BLOCKQUOTE", "FIGCAPTION", "ARTICLE", "SECTION", "MAIN", "HEADER", "FOOTER", "TD", "TH"
  ]);

  var VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;
  var CJK_RE = /[\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af]/;
  var LATIN_WORD_RE = /[A-Za-z]{2,}/;

  function shouldSkipText(raw) {
    var text = raw.replace(/\\s+/g, " ").trim();
    if (!text || text.length < 2) return true;
    if (/^https?:\\/\\/\\S+$/i.test(text)) return true;
    if (/^[\\d\\s.,:/\\-–—|+()[\\]{}%$€£¥#@!?*~•·"'\`<>_=\\\\]+$/.test(text)) return true;
    var hasCjk = CJK_RE.test(text);
    if (!hasCjk && VIETNAMESE_DIACRITIC_RE.test(text)) return true;
    if (!hasCjk && !LATIN_WORD_RE.test(text)) return true;
    return false;
  }

  function splitWhitespace(raw) {
    var m = raw.match(/^(\\s*)([\\s\\S]*?)(\\s*)$/);
    if (!m) return { lead: "", core: raw.trim(), trail: "" };
    return { lead: m[1], core: m[2].replace(/\\s+/g, " ").trim(), trail: m[3] };
  }

  // Short-term in-memory translation cache (0ms on scroll-back & repeated labels)
  var memoryCache = new Map();
  // Element -> array of tracked text-node entries
  var entriesByElement = new Map();
  // All tracked entries for instant displayMode switching
  var allEntries = [];
  var trackedNodes = new WeakSet();
  // Pending normalized source text -> Set<entry>
  var pendingBySource = new Map();
  var inFlightSources = new Set();

  var originalTitle = document.title || "";
  var translatedTitle = "";
  var stats = {
    translatedNodes: 0,
    cachedHits: 0,
    pendingTexts: 0,
    activeRequests: 0,
    lastError: ""
  };

  var MAX_CONCURRENCY = 2;
  var activeRequests = 0;
  var flushTimer = null;
  var statsTimer = null;
  var currentEpoch = 1;

  function makeCacheKey(text) {
    return config.styleProfile + "|" + config.sourceLang + "|" + text;
  }

  function postToParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, window.location.origin);
      }
    } catch (_) {}
  }

  function scheduleStatsPush() {
    if (statsTimer) return;
    statsTimer = setTimeout(function () {
      statsTimer = null;
      var translatedCount = 0;
      for (var i = 0; i < allEntries.length; i++) {
        if (allEntries[i].translated) translatedCount++;
      }
      stats.translatedNodes = translatedCount;
      stats.pendingTexts = pendingBySource.size + inFlightSources.size;
      stats.activeRequests = activeRequests;

      postToParent({
        type: "vietlens:stats",
        translatedCount: translatedCount,
        totalTrackable: allEntries.length,
        cachedCount: memoryCache.size,
        cacheHits: stats.cachedHits,
        pendingCount: stats.pendingTexts,
        isTranslating: activeRequests > 0 || pendingBySource.size > 0,
        pageTitle: translatedTitle || originalTitle,
        originalTitle: originalTitle,
        currentUrl: config.targetUrl,
        isSample: Boolean(config.isSample),
        sampleSlug: config.sampleSlug || "",
        lastError: stats.lastError
      });
    }, 80);
  }

  function removeBilingualNode(entry) {
    if (entry.bilingualNode && entry.bilingualNode.parentNode) {
      entry.bilingualNode.parentNode.removeChild(entry.bilingualNode);
    }
    entry.bilingualNode = null;
  }

  function applyEntryDisplay(entry) {
    if (!entry.node || !entry.node.parentNode) return;

    if (config.displayMode === "original" || !entry.translated) {
      removeBilingualNode(entry);
      if (entry.node.nodeValue !== entry.originalRaw) {
        entry.node.nodeValue = entry.originalRaw;
      }
      return;
    }

    if (config.displayMode === "replace") {
      removeBilingualNode(entry);
      var replaced = entry.lead + entry.translated + entry.trail;
      if (entry.node.nodeValue !== replaced) {
        entry.node.nodeValue = replaced;
      }
      return;
    }

    if (config.displayMode === "bilingual") {
      if (entry.node.nodeValue !== entry.originalRaw) {
        entry.node.nodeValue = entry.originalRaw;
      }
      var parentTag = entry.parentEl ? entry.parentEl.tagName : "";
      var insideHeading = Boolean(entry.parentEl && entry.parentEl.closest && entry.parentEl.closest("h1,h2,h3,h4,h5,h6"));
      var isShortInline = entry.core.length < 32 && !BLOCK_TAGS.has(parentTag) && !insideHeading;
      var bilingualText = isShortInline ? "(" + entry.translated + ")" : entry.translated;
      var bilingualClass = isShortInline ? "vl-bilingual-inline" : "vl-bilingual-vi";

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
      document.title = config.displayMode === "original" ? originalTitle : translatedTitle;
    }
    scheduleStatsPush();
  }

  function enqueueEntry(entry) {
    if (!entry || !entry.core) return;
    var key = makeCacheKey(entry.core);
    if (memoryCache.has(key)) {
      entry.translated = memoryCache.get(key);
      stats.cachedHits++;
      applyEntryDisplay(entry);
      scheduleStatsPush();
      return;
    }

    if (inFlightSources.has(entry.core)) {
      var waiting = pendingBySource.get(entry.core);
      if (!waiting) {
        waiting = new Set();
        pendingBySource.set(entry.core, waiting);
      }
      waiting.add(entry);
      return;
    }

    var set = pendingBySource.get(entry.core);
    if (!set) {
      set = new Set();
      pendingBySource.set(entry.core, set);
    }
    set.add(entry);

    if (entry.parentEl) {
      entry.parentEl.classList.add("vl-translating");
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
    while (activeRequests < MAX_CONCURRENCY && pendingBySource.size > 0) {
      var batchTexts = [];
      var batchMap = new Map();
      var totalChars = 0;

      for (var item of pendingBySource.entries()) {
        var sourceText = item[0];
        var entrySet = item[1];
        if (inFlightSources.has(sourceText)) continue;
        if (batchTexts.length >= 22 || (batchTexts.length > 0 && totalChars + sourceText.length > 2800)) {
          break;
        }
        batchTexts.push(sourceText);
        batchMap.set(sourceText, entrySet);
        totalChars += sourceText.length;
      }

      if (batchTexts.length === 0) break;

      for (var i = 0; i < batchTexts.length; i++) {
        pendingBySource.delete(batchTexts[i]);
        inFlightSources.add(batchTexts[i]);
      }

      sendBatch(batchTexts, batchMap, currentEpoch);
    }
    scheduleStatsPush();
  }

  function sendBatch(batchTexts, batchMap, epoch) {
    activeRequests++;
    scheduleStatsPush();

    fetch("/api/translate-texts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        texts: batchTexts,
        styleProfile: config.styleProfile,
        sourceLang: config.sourceLang,
        glossary: Array.isArray(config.glossary) ? config.glossary : []
      })
    })
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) {
            throw new Error(data && data.error ? data.error : "Lỗi dịch văn bản (" + res.status + ")");
          }
          return data;
        });
      })
      .then(function (data) {
        if (epoch !== currentEpoch) return;
        stats.lastError = "";
        var translations = Array.isArray(data.translations) ? data.translations : [];
        var recorded = [];

        for (var i = 0; i < batchTexts.length; i++) {
          var src = batchTexts[i];
          var tr = typeof translations[i] === "string" ? translations[i].trim() : "";
          if (tr) {
            memoryCache.set(makeCacheKey(src), tr);
            recorded.push({ sourceText: src, translatedText: tr });
            if (src === originalTitle.trim()) {
              translatedTitle = tr;
              if (config.displayMode !== "original") {
                document.title = tr;
              }
            }
          }

          var entries = batchMap.get(src);
          if (entries) {
            entries.forEach(function (entry) {
              if (entry.parentEl) entry.parentEl.classList.remove("vl-translating");
              if (tr) {
                entry.translated = tr;
                applyEntryDisplay(entry);
              }
            });
          }

          // Also resolve any duplicate nodes queued while this text was in-flight
          var extra = pendingBySource.get(src);
          if (extra) {
            pendingBySource.delete(src);
            extra.forEach(function (entry) {
              if (entry.parentEl) entry.parentEl.classList.remove("vl-translating");
              if (tr) {
                entry.translated = tr;
                applyEntryDisplay(entry);
              }
            });
          }
        }

        if (recorded.length > 0) {
          postToParent({
            type: "vietlens:translations",
            items: recorded.slice(0, 30)
          });
        }
      })
      .catch(function (err) {
        stats.lastError = err && err.message ? err.message : "Không thể dịch một số đoạn văn bản.";
        for (var i = 0; i < batchTexts.length; i++) {
          var entries = batchMap.get(batchTexts[i]);
          if (entries) {
            entries.forEach(function (entry) {
              if (entry.parentEl) entry.parentEl.classList.remove("vl-translating");
            });
          }
        }
      })
      .finally(function () {
        for (var i = 0; i < batchTexts.length; i++) {
          inFlightSources.delete(batchTexts[i]);
        }
        activeRequests = Math.max(0, activeRequests - 1);
        scheduleStatsPush();
        if (pendingBySource.size > 0) {
          drainQueue();
        }
      });
  }

  var observer = new IntersectionObserver(
    function (intersections) {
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
        observer.unobserve(el);
      }
    },
    { rootMargin: "320px 0px 420px 0px", threshold: 0.01 }
  );

  function isSkippedElement(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (SKIP_TAGS.has(cur.tagName)) return true;
      if (cur.hasAttribute("data-vl-skip")) return true;
      if (cur.classList && (cur.classList.contains("vl-bilingual-vi") || cur.classList.contains("vl-bilingual-inline"))) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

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
      observer.observe(parentEl);
    }
    arr.push(entry);

    // If element is already inside or very close to the current viewport, queue immediately
    var rect = parentEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight + 350 && rect.bottom > -250) {
      entry.queued = true;
      enqueueEntry(entry);
    }
  }

  function scanRoot(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      registerTextNode(node);
    }
    scheduleStatsPush();
  }

  function buildProxyHref(resolvedUrl) {
    // Keep built-in local sample links routed through /api/web-sample/
    try {
      var parsed = new URL(resolvedUrl, window.location.origin);
      if (parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/web-sample/")) {
        parsed.searchParams.set("displayMode", config.displayMode);
        parsed.searchParams.set("styleProfile", config.styleProfile);
        parsed.searchParams.set("sourceLang", config.sourceLang);
        return { proxyHref: parsed.pathname + parsed.search, displayUrl: parsed.pathname + parsed.search, isSample: true };
      }
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        var qs = new URLSearchParams();
        qs.set("url", parsed.href);
        qs.set("displayMode", config.displayMode);
        qs.set("styleProfile", config.styleProfile);
        qs.set("sourceLang", config.sourceLang);
        return { proxyHref: "/api/web-proxy?" + qs.toString(), displayUrl: parsed.href, isSample: false };
      }
    } catch (_) {}
    return null;
  }

  // Intercept link clicks so navigating to chapters or pagination stays inside the live translator
  document.addEventListener("click", function (ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
      return;
    }
    var target = ev.target;
    var anchor = target && target.closest ? target.closest("a[href]") : null;
    if (!anchor) return;

    var rawHref = anchor.getAttribute("href") || "";
    if (!rawHref || rawHref.startsWith("#") || /^javascript:/i.test(rawHref) || /^mailto:/i.test(rawHref) || /^tel:/i.test(rawHref)) {
      return;
    }

    var baseForResolve = rawHref.startsWith("/api/web-sample/") ? window.location.origin : config.targetUrl;
    var resolved = "";
    try {
      resolved = new URL(rawHref, baseForResolve).href;
    } catch (_) {
      return;
    }

    var routed = buildProxyHref(resolved);
    if (!routed) return;

    ev.preventDefault();
    postToParent({
      type: "vietlens:navigating",
      url: routed.displayUrl,
      proxyHref: routed.proxyHref,
      isSample: routed.isSample
    });
    window.location.assign(routed.proxyHref);
  }, true);

  // Intercept GET search forms so site search stays proxied too
  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (!form || form.tagName !== "FORM") return;
    var method = (form.getAttribute("method") || "get").toLowerCase();
    if (method !== "get") return;
    var action = form.getAttribute("action") || config.targetUrl;
    try {
      var targetUrl = new URL(action, config.targetUrl);
      var fd = new FormData(form);
      fd.forEach(function (val, key) {
        if (typeof val === "string") targetUrl.searchParams.set(key, val);
      });
      var routed = buildProxyHref(targetUrl.href);
      if (!routed) return;
      ev.preventDefault();
      postToParent({
        type: "vietlens:navigating",
        url: routed.displayUrl,
        proxyHref: routed.proxyHref,
        isSample: routed.isSample
      });
      window.location.assign(routed.proxyHref);
    } catch (_) {}
  }, true);

  // Listen to live configuration changes from the VietLens parent toolbar
  window.addEventListener("message", function (ev) {
    if (ev.origin !== window.location.origin) return;
    var msg = ev.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "vietlens:set-config") {
      var needRetranslate = false;
      if (msg.styleProfile && msg.styleProfile !== config.styleProfile) {
        config.styleProfile = msg.styleProfile;
        needRetranslate = true;
      }
      if (msg.sourceLang && msg.sourceLang !== config.sourceLang) {
        config.sourceLang = msg.sourceLang;
        needRetranslate = true;
      }
      if (Array.isArray(msg.glossary)) {
        var prevGloss = JSON.stringify(config.glossary || []);
        var nextGloss = JSON.stringify(msg.glossary);
        if (prevGloss !== nextGloss) {
          config.glossary = msg.glossary;
          needRetranslate = true;
        }
      }
      if (msg.displayMode && msg.displayMode !== config.displayMode) {
        config.displayMode = msg.displayMode;
        applyAllDisplayModes();
      }
      if (needRetranslate) {
        retranslateVisible();
      }
    } else if (msg.type === "vietlens:retranslate") {
      memoryCache.clear();
      retranslateVisible();
    }
  });

  function retranslateVisible() {
    currentEpoch++;
    pendingBySource.clear();
    inFlightSources.clear();
    for (var i = 0; i < allEntries.length; i++) {
      var entry = allEntries[i];
      entry.translated = "";
      entry.queued = false;
      applyEntryDisplay(entry);
      if (entry.parentEl) {
        observer.observe(entry.parentEl);
      }
    }
    scheduleStatsPush();
  }

  function start() {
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

    scanRoot(document.body);

    if (document.body && typeof MutationObserver !== "undefined") {
      var mo = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n.nodeType === 3) {
              registerTextNode(n);
            } else if (n.nodeType === 1 && !isSkippedElement(n)) {
              scanRoot(n);
            }
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }

    postToParent({
      type: "vietlens:ready",
      url: config.targetUrl,
      title: originalTitle,
      isSample: Boolean(config.isSample),
      sampleSlug: config.sampleSlug || ""
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
`;
