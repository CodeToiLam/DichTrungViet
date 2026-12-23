/* VietLens 3.0 — Non-Blocking Chunked DOM Scanner & Vietnamese Punctuation Normalizer
 * Prevents Main Thread freezes on 100,000+ word web novels by:
 *   1. Collecting and processing DOM TextNodes/Elements in bounded idle slices
 *      via `requestIdleCallback` (with safe `setTimeout` fallback).
 *   2. Yielding back to the browser frame whenever the time budget (default 8ms)
 *      or chunk size (default 200 nodes) is reached.
 *   3. Normalizing Chinese full-width punctuation (`，。！？“”‘’「」『』（）【】《》`)
 *      to clean Vietnamese spacing and punctuation in one linear pass.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensDOMChunker = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CJK_PUNCT_TABLE = [
    ["，", ", "],
    ["。", ". "],
    ["！", "! "],
    ["？", "? "],
    ["；", "; "],
    ["：", ": "],
    ["、", ", "],
    ["“", '"'],
    ["”", '"'],
    ["‘", "'"],
    ["’", "'"],
    ["「", '"'],
    ["」", '"'],
    ["『", '"'],
    ["』", '"'],
    ["（", " ("],
    ["）", ") "],
    ["【", " ["],
    ["】", "] "],
    ["《", '"'],
    ["》", '"'],
    ["…", "…"],
    ["—", " - "],
    ["～", "~"]
  ];

  const CJK_PUNCT_MAP = new Map(CJK_PUNCT_TABLE);

  /**
   * Convert Chinese full-width punctuation into standard Vietnamese punctuation and spacing.
   */
  function normalizeCjkPunctuation(raw) {
    const input = String(raw || "");
    if (!input) return "";
    let out = "";
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      const mapped = CJK_PUNCT_MAP.get(ch);
      out += mapped !== undefined ? mapped : ch;
    }
    return out
      .replace(/\s+([,.!?;:])/g, "$1")
      .replace(/([,!?;:])(?=\p{L})/gu, "$1 ")
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/\[\s+/g, "[")
      .replace(/\s+\]/g, "]")
      .replace(/"([^"]+)"/g, (_m, inner) => `"${inner.trim()}"`)
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function defaultScheduleIdle(cb) {
    if (typeof requestIdleCallback === "function") {
      return requestIdleCallback(cb, { timeout: 30 });
    }
    return setTimeout(() => {
      const start = Date.now();
      cb({
        didTimeout: false,
        timeRemaining: () => Math.max(0, 10 - (Date.now() - start))
      });
    }, 8);
  }

  function defaultCancelIdle(handle) {
    if (typeof cancelIdleCallback === "function") {
      cancelIdleCallback(handle);
    } else {
      clearTimeout(handle);
    }
  }

  /**
   * Run an array of items in non-blocking idle chunks.
   *
   * @param {Array} items
   * @param {Function} handler - (item, index) => void
   * @param {Object} [options]
   * @param {number} [options.budgetMs=8]
   * @param {number} [options.maxPerSlice=200]
   * @param {Function} [options.onProgress] - (done, total) => void
   * @param {Function} [options.onComplete] - (total) => void
   * @param {Function} [options.schedule] - custom scheduler (useful in unit tests)
   * @returns {{ cancel: Function }}
   */
  function processArrayInChunks(items, handler, options) {
    const opts = options || {};
    const budgetMs = opts.budgetMs || 8;
    const maxPerSlice = opts.maxPerSlice || 200;
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    const onComplete = typeof opts.onComplete === "function" ? opts.onComplete : null;
    const schedule = typeof opts.schedule === "function" ? opts.schedule : defaultScheduleIdle;
    const cancelFn = typeof opts.cancelSchedule === "function" ? opts.cancelSchedule : defaultCancelIdle;

    let idx = 0;
    let cancelled = false;
    let handle = null;
    const total = items ? items.length : 0;

    if (total === 0) {
      if (onComplete) onComplete(0);
      return { cancel: () => {} };
    }

    function step(deadline) {
      if (cancelled) return;
      const startMs = Date.now();
      let processed = 0;

      while (idx < total && processed < maxPerSlice) {
        if (processed > 0) {
          const remaining =
            deadline && typeof deadline.timeRemaining === "function"
              ? deadline.timeRemaining()
              : budgetMs - (Date.now() - startMs);
          if (remaining <= 0 || Date.now() - startMs >= budgetMs) {
            break;
          }
        }
        handler(items[idx], idx);
        idx++;
        processed++;
      }

      if (onProgress) onProgress(idx, total);

      if (idx < total && !cancelled) {
        handle = schedule(step);
      } else if (!cancelled && onComplete) {
        onComplete(total);
      }
    }

    handle = schedule(step);

    return {
      cancel() {
        cancelled = true;
        if (handle !== null) {
          cancelFn(handle);
          handle = null;
        }
      }
    };
  }

  /**
   * Non-blocking DOM TreeWalker scanner for huge pages (100k+ words).
   * Walks element & text nodes lazily across idle slices instead of locking
   * the main thread with one synchronous loop.
   */
  function scanRootInChunks(rootNode, callbacks, options) {
    if (!rootNode || typeof document === "undefined" || typeof document.createTreeWalker !== "function") {
      if (options && typeof options.onComplete === "function") options.onComplete(0);
      return { cancel: () => {} };
    }

    const opts = options || {};
    const budgetMs = opts.budgetMs || 12;
    const maxPerSlice = opts.maxPerSlice || 400;
    const isSkipped = callbacks && typeof callbacks.isSkippedElement === "function" ? callbacks.isSkippedElement : () => false;
    const onElement = callbacks && typeof callbacks.onElement === "function" ? callbacks.onElement : null;
    const onTextNode = callbacks && typeof callbacks.onTextNode === "function" ? callbacks.onTextNode : null;
    const onComplete = opts.onComplete;

    let cancelled = false;
    let handle = null;
    let phase = 0; // 0 = elements, 1 = text nodes
    let visited = 0;

    const elWalker = onElement ? document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT, null) : null;
    const textWalker = onTextNode ? document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, null) : null;

    if (onElement && rootNode.nodeType === 1 && !isSkipped(rootNode)) {
      onElement(rootNode);
      visited++;
    }

    function step(deadline) {
      if (cancelled) return;
      const startMs = Date.now();
      let processed = 0;

      while (!cancelled && processed < maxPerSlice) {
        if (processed > 0) {
          const remaining =
            deadline && typeof deadline.timeRemaining === "function"
              ? deadline.timeRemaining()
              : budgetMs - (Date.now() - startMs);
          if (remaining <= 0 || Date.now() - startMs >= budgetMs) break;
        }

        if (phase === 0 && elWalker) {
          const el = elWalker.nextNode();
          if (!el) {
            phase = 1;
            continue;
          }
          if (!isSkipped(el)) onElement(el);
          visited++;
          processed++;
        } else if (textWalker) {
          const txt = textWalker.nextNode();
          if (!txt) {
            phase = 2;
            break;
          }
          onTextNode(txt);
          visited++;
          processed++;
        } else {
          phase = 2;
          break;
        }
      }

      if (phase < 2 && !cancelled) {
        handle = defaultScheduleIdle(step);
      } else if (!cancelled && typeof onComplete === "function") {
        onComplete(visited);
      }
    }

    handle = defaultScheduleIdle(step);

    return {
      cancel() {
        cancelled = true;
        if (handle !== null) {
          defaultCancelIdle(handle);
          handle = null;
        }
      }
    };
  }

  return {
    CJK_PUNCT_MAP,
    normalizeCjkPunctuation,
    processArrayInChunks,
    scanRootInChunks
  };
});
