/* VietLens 2.3 — Offline Neural MT Helpers (Hybrid Routing, Placeholder Lock, Chunking & Guardrails)
 * Shared between Chrome Extension (background.js / offscreen.js) and Node.js unit tests.
 */
(function (root, factory) {
  const exportsObj = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensMtUtils = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const vpMod =
    (root && root.VietLensVietPhrase) ||
    (typeof require === "function" ? require("./vietphrase-engine.js") : null);

  const toSimplifiedChinese =
    vpMod && typeof vpMod.toSimplifiedChinese === "function"
      ? vpMod.toSimplifiedChinese
      : (s) => String(s || "");
  const containsHanzi =
    vpMod && typeof vpMod.containsHanzi === "function"
      ? vpMod.containsHanzi
      : (s) => /[\u3400-\u9fff\uf900-\ufaff]/.test(String(s || ""));
  const isHanziCode =
    vpMod && typeof vpMod.isHanziCode === "function"
      ? vpMod.isHanziCode
      : (c) => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff);
  const hasJapaneseKana =
    vpMod && typeof vpMod.hasJapaneseKana === "function"
      ? vpMod.hasJapaneseKana
      : (s) => /[\u3040-\u30ff]/.test(String(s || ""));
  const postProcessVietnamese =
    vpMod && typeof vpMod.postProcessVietnamese === "function"
      ? vpMod.postProcessVietnamese
      : (s) => String(s || "").trim();

  const SENTENCE_PUNCT_RE = /[，。！？；：,.!?;:\n]/;
  const CLAUSE_PROSE_CUE_RE =
    /[我你您他她它咱谁吗呢吧啊呀嘛啦哦嗯把将被给从向跟对在的了着过没很太真更最却就也还都又再先已经正在虽然但是不过因为所以如果只要不仅而且]/;

  // Unambiguous brands & loanwords that MT models often transliterate oddly without placeholder locking
  const MT_LOCKED_BRANDS = new Map([
    ["淘宝", "Taobao"],
    ["天猫", "Tmall"],
    ["拼多多", "Pinduoduo"],
    ["抖音", "Douyin"],
    ["抖币", "xu Douyin"],
    ["DOU音币", "xu Douyin"],
    ["快手", "Kuaishou"],
    ["小红书", "Xiaohongshu"],
    ["哔哩哔哩", "Bilibili"],
    ["B站", "Bilibili"],
    ["微信", "WeChat"],
    ["支付宝", "Alipay"],
    ["京东", "JD.com"],
    ["闲鱼", "Xianyu"],
    ["寿司", "sushi"],
    ["天妇罗", "tempura"],
    ["刺身", "sashimi"],
    ["维达", "Vinda"],
    ["清风", "Breeze"],
    ["心相印", "Mind Act Upon Mind"],
    ["洁柔", "C&S"]
  ]);

  function countHanziChars(str) {
    let n = 0;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      if (isHanziCode(s.charCodeAt(i))) n++;
    }
    return n;
  }

  /**
   * Decides whether a Chinese string in Thuần Việt mode should bypass neural MT
   * and use our instant 0ms Layer 1 dictionary (exact UI labels, single terms,
   * or Taobao/e-commerce keyword soups where neural MT tends to hallucinate).
   */
  function shouldBypassNeuralMtForThuanViet(text, vpEngine, glossary) {
    const raw = String(text || "").trim();
    if (!raw || !containsHanzi(raw) || hasJapaneseKana(raw)) return true;
    if (!vpEngine) return false;

    const simp = toSimplifiedChinese(raw);
    const hanziCount = countHanziChars(simp);
    if (hanziCount === 0) return true;

    // 1. Exact full-string hit in Glossary, Names Override, ThuanViet, or VP Smooth
    if (Array.isArray(glossary)) {
      for (let i = 0; i < glossary.length; i++) {
        const g = glossary[i];
        if (g && g.source && (g.source === raw || toSimplifiedChinese(g.source) === simp)) {
          return true;
        }
      }
    }
    if (
      (vpEngine._namesOverride && vpEngine._namesOverride.has(simp)) ||
      (vpEngine._thuanViet && vpEngine._thuanViet.has(simp)) ||
      (vpEngine._vpSmooth && vpEngine._vpSmooth.has(simp))
    ) {
      return true;
    }

    // 2. Short single-word / 2-3 char UI labels without sentence punctuation
    if (hanziCount <= 3 && !SENTENCE_PUNCT_RE.test(simp)) {
      return true;
    }

    // 3. E-commerce / Taobao keyword soup detection:
    // No sentence punctuation, high multi-char ThuanViet/Smooth coverage,
    // and NO unmatched conversational/grammar cue chars (so "大号被夹" isn't confused with passive "被他").
    if (!SENTENCE_PUNCT_RE.test(simp) && hanziCount <= 28) {
      let i = 0;
      let coveredHanzi = 0;
      let hasUnmatchedProseCue = false;
      while (i < simp.length) {
        const ch = simp[i];
        if (!isHanziCode(ch.charCodeAt(0))) {
          i++;
          continue;
        }
        let matchedLen = 1;
        let isHighConfidenceTerm = false;
        const maxRemain = Math.min(12, simp.length - i);
        for (let len = maxRemain; len >= 2; len--) {
          const sub = simp.slice(i, i + len);
          if (
            (vpEngine._thuanViet && vpEngine._thuanViet.has(sub)) ||
            (vpEngine._namesOverride && vpEngine._namesOverride.has(sub)) ||
            (vpEngine._vpSmooth && vpEngine._vpSmooth.has(sub))
          ) {
            matchedLen = len;
            isHighConfidenceTerm = true;
            break;
          }
        }
        if (isHighConfidenceTerm) {
          coveredHanzi += matchedLen;
        } else if (CLAUSE_PROSE_CUE_RE.test(ch)) {
          hasUnmatchedProseCue = true;
          break;
        }
        i += matchedLen;
      }
      if (!hasUnmatchedProseCue && coveredHanzi / hanziCount >= 0.72) {
        return true;
      }
    }

    return false;
  }

  /**
   * Locks Glossary, Names Override (proper names/brands), and curated loanwords
   * into numeric bracket placeholders `【0】`, `【1】`, ... before neural MT so
   * names like Alice, Medusa, Taobao, Tông môn are never mangled by BPE/MarianMT.
   */
  function protectTermsForNeuralMt(text, vpEngine, glossary, options) {
    const opts = options || {};
    const maxPlaceholders = Number.isFinite(opts.maxPlaceholders) ? opts.maxPlaceholders : 8;
    const simp = toSimplifiedChinese(String(text || ""));
    if (!simp) {
      return { maskedText: "", placeholders: [] };
    }

    const glossMap = new Map();
    let glossMaxLen = 0;
    if (Array.isArray(glossary)) {
      for (let i = 0; i < glossary.length; i++) {
        const g = glossary[i];
        if (!g || !g.source || !g.target) continue;
        const k = toSimplifiedChinese(String(g.source).trim());
        const v = String(g.target).trim();
        if (!k || !v) continue;
        glossMap.set(k, v);
        if (k.length > glossMaxLen) glossMaxLen = k.length;
      }
    }

    const thuanViet =
      vpEngine && vpEngine._thuanViet && typeof vpEngine._thuanViet.has === "function"
        ? vpEngine._thuanViet
        : null;
    const namesOverride =
      vpEngine && vpEngine._namesOverride && typeof vpEngine._namesOverride.has === "function"
        ? vpEngine._namesOverride
        : null;
    const namesMaxByChar =
      vpEngine && vpEngine._namesOverrideMaxLenByFirstChar instanceof Map
        ? vpEngine._namesOverrideMaxLenByFirstChar
        : null;

    const placeholders = [];
    const targetToIndex = new Map();
    let out = "";
    let i = 0;

    const addPlaceholder = (target) => {
      let idx = targetToIndex.get(target);
      if (idx === undefined) {
        if (placeholders.length >= maxPlaceholders) return null;
        idx = placeholders.length;
        targetToIndex.set(target, idx);
        placeholders.push({ index: idx, token: `【${idx}】`, target });
      }
      return `【${idx}】`;
    };

    while (i < simp.length) {
      const code = simp.charCodeAt(i);
      const maxRemain = simp.length - i;
      let hit = null;

      // 1. User Glossary (highest priority)
      if (glossMap.size > 0) {
        const cap = Math.min(glossMaxLen, maxRemain);
        for (let len = cap; len >= 1; len--) {
          const sub = simp.slice(i, i + len);
          if (glossMap.has(sub)) {
            hit = { len, target: glossMap.get(sub) };
            break;
          }
        }
      }

      // 2. Curated brands & food loanwords (unless overridden by ThuanViet non-brand)
      if (!hit && isHanziCode(code)) {
        const cap = Math.min(6, maxRemain);
        for (let len = cap; len >= 2; len--) {
          const sub = simp.slice(i, i + len);
          if (MT_LOCKED_BRANDS.has(sub)) {
            hit = { len, target: MT_LOCKED_BRANDS.get(sub) };
            break;
          }
        }
      }

      // 3. Names Override (only proper nouns / ASCII-containing names >= 2 chars, respecting ThuanViet overrides)
      if (!hit && namesOverride && isHanziCode(code)) {
        const maxNo = namesMaxByChar ? namesMaxByChar.get(code) || 0 : 12;
        const cap = Math.min(maxNo, maxRemain);
        for (let len = cap; len >= 2; len--) {
          const sub = simp.slice(i, i + len);
          if (!namesOverride.has(sub)) continue;
          // If ThuanViet has an everyday non-ASCII category translation (like 女装 -> thời trang nữ), do not lock as a name
          if (thuanViet && thuanViet.has(sub)) {
            const tvVal = thuanViet.get(sub);
            if (!/[A-Za-z]/.test(tvVal)) continue;
            hit = { len, target: tvVal };
            break;
          }
          const nameVal = namesOverride.get(sub);
          if (nameVal && /[A-Za-z]/.test(nameVal)) {
            hit = { len, target: nameVal };
            break;
          }
        }
      }

      if (hit) {
        const token = addPlaceholder(hit.target);
        if (token) {
          out += token;
          i += hit.len;
          continue;
        }
      }

      out += simp[i];
      i++;
    }

    return { maskedText: out, placeholders };
  }

  /**
   * Splits long Chinese or Vietnamese text into sentence/clause chunks <= maxChars
   * so MarianMT models (~256 token ceiling) never truncate long paragraphs.
   */
  function splitTextIntoMtChunks(text, maxChars = 220) {
    const raw = String(text || "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return [];
    const lines = raw.split("\n");
    const chunks = [];
    const sentRe = /[^。．！？!?…；;]+[。．！？!?…；;]*/g;
    const clauseRe = /[^，、,：:—]+[，、,：:—]*/g;

    const pushSplitHard = (str, outList) => {
      if (str.length <= maxChars) {
        outList.push(str);
        return;
      }
      // Prefer splitting on spaces if Vietnamese/Latin text
      if (/\s/.test(str)) {
        const words = str.split(/(\s+)/);
        let buf = "";
        for (let w = 0; w < words.length; w++) {
          if (buf && buf.length + words[w].length > maxChars) {
            outList.push(buf.trim());
            buf = words[w];
          } else {
            buf += words[w];
          }
        }
        if (buf.trim()) outList.push(buf.trim());
        return;
      }
      for (let idx = 0; idx < str.length; idx += maxChars) {
        outList.push(str.slice(idx, idx + maxChars));
      }
    };

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line) continue;
      const sentences = line.match(sentRe) || [line];
      const lineUnits = [];
      for (let si = 0; si < sentences.length; si++) {
        const sent = sentences[si];
        if (sent.length <= maxChars) {
          lineUnits.push(sent);
        } else {
          const clauses = sent.match(clauseRe) || [sent];
          for (let ci = 0; ci < clauses.length; ci++) {
            pushSplitHard(clauses[ci], lineUnits);
          }
        }
      }

      let cur = "";
      for (let ui = 0; ui < lineUnits.length; ui++) {
        const unit = lineUnits[ui];
        if (cur && cur.length + unit.length > maxChars) {
          chunks.push({ lineIndex: li, text: cur.trim() });
          cur = unit;
        } else {
          cur += (cur && !/^\s/.test(unit) && /[A-Za-zÀ-ỹ0-9]$/.test(cur) && /^[A-Za-zÀ-ỹ0-9]/.test(unit) ? " " : "") + unit;
        }
      }
      if (cur.trim()) {
        chunks.push({ lineIndex: li, text: cur.trim() });
      }
    }
    return chunks;
  }

  function extractDigitRuns(str) {
    const matches = String(str || "").match(/\d+/g);
    if (!matches) return [];
    return matches.slice().sort();
  }

  function hasExcessiveRepetition(text) {
    const words = String(text || "")
      .toLowerCase()
      .replace(/[.,!?;:()[\]"'“”]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (words.length < 6) return false;
    // 3+ identical adjacent words
    for (let i = 0; i <= words.length - 3; i++) {
      if (words[i] === words[i + 1] && words[i] === words[i + 2]) return true;
    }
    // 3x consecutive 2-word or 3-word phrase loop (like "đồ ăn và đồ ăn và đồ ăn")
    for (let size = 2; size <= 4; size++) {
      for (let i = 0; i + size * 3 <= words.length; i++) {
        let same = true;
        for (let j = 0; j < size; j++) {
          if (words[i + j] !== words[i + size + j] || words[i + j] !== words[i + size * 2 + j]) {
            same = false;
            break;
          }
        }
        if (same) return true;
      }
    }
    return false;
  }

  /**
   * Restores `【k】` placeholders and runs DanVP-inspired integrity checks:
   * - Every placeholder must appear exactly once (otherwise fallback).
   * - Arabic digits in masked input must match digits in output (modulo placeholder indices).
   * - No leaked Hanzi or neural repetition loops.
   */
  function restoreAndValidateMtOutput(maskedInput, rawMtOutput, placeholders, fallbackText, options) {
    const fallback = String(fallbackText || "").trim();
    const rawOut = String(rawMtOutput || "").normalize("NFC").trim();
    if (!rawOut) return { text: fallback, valid: false, reason: "empty" };

    let restored = rawOut;
    const list = Array.isArray(placeholders) ? placeholders : [];

    // Check placeholders strictly before substituting so digit check ignores placeholder indices
    let strippedOutForDigits = rawOut;
    let strippedInForDigits = String(maskedInput || "");

    for (let i = 0; i < list.length; i++) {
      const ph = list[i];
      const idx = ph.index;
      const fuzzyRe = new RegExp(`【\\s*${idx}\\s*】`, "g");
      const matches = restored.match(fuzzyRe);
      if (!matches || matches.length !== 1) {
        return { text: fallback, valid: false, reason: `placeholder_${idx}_count_${matches ? matches.length : 0}` };
      }
      strippedOutForDigits = strippedOutForDigits.replace(fuzzyRe, " ");
      strippedInForDigits = strippedInForDigits.replace(new RegExp(`【\\s*${idx}\\s*】`, "g"), " ");
    }

    // Verify digits outside placeholders weren't dropped or hallucinated
    const inDigits = extractDigitRuns(strippedInForDigits);
    const outDigits = extractDigitRuns(strippedOutForDigits);
    if (inDigits.length !== outDigits.length || inDigits.some((d, k) => d !== outDigits[k])) {
      return { text: fallback, valid: false, reason: "digit_mismatch" };
    }

    // Substitute placeholders back with clean surrounding spacing
    for (let i = 0; i < list.length; i++) {
      const ph = list[i];
      const fuzzyRe = new RegExp(`【\\s*${ph.index}\\s*】`, "g");
      restored = restored.replace(fuzzyRe, ph.target);
    }

    if (containsHanzi(restored) && (!fallback || !containsHanzi(fallback))) {
      return { text: fallback, valid: false, reason: "leaked_hanzi" };
    }

    if (hasExcessiveRepetition(restored)) {
      return { text: fallback, valid: false, reason: "repetition_loop" };
    }

    const cleaned = postProcessVietnamese(restored, options);
    return { text: cleaned || fallback, valid: true, reason: "ok" };
  }

  /**
   * Validates vp2vi-polish output against the Layer 1 VietPhrase draft:
   * ensures Arabic digits and ASCII proper names from Glossary / Names Override weren't corrupted.
   */
  function validatePolishOutput(draftText, polishedText, preservedNames) {
    const draft = String(draftText || "").trim();
    const out = String(polishedText || "").normalize("NFC").trim();
    if (!out) return { text: draft, valid: false, reason: "empty" };

    const inDigits = extractDigitRuns(draft);
    const outDigits = extractDigitRuns(out);
    if (inDigits.length !== outDigits.length || inDigits.some((d, k) => d !== outDigits[k])) {
      return { text: draft, valid: false, reason: "digit_mismatch" };
    }

    if (hasExcessiveRepetition(out)) {
      return { text: draft, valid: false, reason: "repetition_loop" };
    }

    if (Array.isArray(preservedNames)) {
      for (let i = 0; i < preservedNames.length; i++) {
        const name = String(preservedNames[i] || "").trim();
        if (!name || !draft.includes(name)) continue;
        if (!out.includes(name)) {
          return { text: draft, valid: false, reason: `lost_name:${name}` };
        }
      }
    }

    return { text: postProcessVietnamese(out), valid: true, reason: "ok" };
  }

  return {
    MT_LOCKED_BRANDS,
    shouldBypassNeuralMtForThuanViet,
    protectTermsForNeuralMt,
    splitTextIntoMtChunks,
    restoreAndValidateMtOutput,
    validatePolishOutput,
    hasExcessiveRepetition
  };
});
