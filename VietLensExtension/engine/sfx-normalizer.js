/* VietLens Engine — Expressive Interjection, Breath & SFX Normalizer (O(N) Regex)
 * Neutral technical module for Chrome Web Store compliance.
 *
 * Converts variable-length repeated Chinese & Japanese vocal/breath/SFX sequences
 * (e.g. `啊啊啊~`, `嗯……`, `哈啊哈啊`, `呜呜`, `嘶——`, `啪!`, `ああっ~`, `んんっ…`,
 * `ハァハァ`, `ドキドキ`, `パンッ!`) into natural Vietnamese interjections and comic
 * sound effects instead of falling back to disjointed Hán-Việt syllables or raw Kana.
 *
 * Expressive symbols (`~`, `♡`, `♥`, `♪`, `…`, `!`, `?`) are preserved 100%.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensSfxNormalizer = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Expressive trailing symbol normalization: preserves ~, ♡, ♥, ♪, … cleanly.
  function normalizeTrailingExpr(raw) {
    if (!raw) return "";
    return String(raw)
      .replace(/～/g, "~")
      .replace(/ー{2,}/g, "~")
      .replace(/—+/g, "…")
      .replace(/…+/g, "…")
      .replace(/\.{4,}/g, "...")
      .replace(/！/g, "!")
      .replace(/？/g, "?")
      .replace(/ッ|っ/g, "");
  }

  function scaleElongation(base, count, maxExtra) {
    const extra = Math.min(maxExtra == null ? 3 : maxExtra, Math.max(0, count - 1));
    if (extra === 0) return base;
    // Repeat final vowel softly for natural Vietnamese interjection cadence
    const m = base.match(/^(.*?)([aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ])$/i);
    if (!m) return base + "a".repeat(Math.min(extra, 2));
    return base + m[2].toLowerCase().repeat(extra);
  }

  // Exact/compound Chinese breath & vocal SFX sequences (runs BEFORE single-glyph repeat rules)
  const ZH_COMPOUND_RULES = [
    // Paired rhythmic breaths / gasps
    [/(?:哈[啊呀呼]?\s*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Hộc... hộc" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:呼[啊哈]?\s*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Phù... phù" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:嗯[啊哈哼呀]?\s*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ưm... ư hự" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:啊[嗯哈哼呀]?\s*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => {
      const t = normalizeTrailingExpr(tail);
      return "Aaa" + (t || "~");
    }],
    [/(?:呜[哇啊呀呃]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Hu hu" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:唔[嗯啊哼]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ư hự" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:哼[嗯哼]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Hừm" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:嘶[哈啊]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Xuýt" + (normalizeTrailingExpr(tail) || "...")],
    [/(?:噗[通嗤哈]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Phụt phụt" + normalizeTrailingExpr(tail)],
    [/(?:啪[嗒啦叽]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Bốp bốp" + normalizeTrailingExpr(tail)],
    [/(?:咕[嘟咚噜]*){2,}([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ực ực" + normalizeTrailingExpr(tail)],
    [/(?:咚[咚]{1,})([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Thình thịch" + normalizeTrailingExpr(tail)],
    // Distinct 2-char combos
    [/哈啊([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Hà a" + (normalizeTrailingExpr(tail) || "~")],
    [/嗯啊([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ưm a" + (normalizeTrailingExpr(tail) || "~")],
    [/嗯哼([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ư hự" + (normalizeTrailingExpr(tail) || "...")],
    [/唔嗯([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ưm" + (normalizeTrailingExpr(tail) || "...")],
    [/呼呼([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Hô hô" + normalizeTrailingExpr(tail)],
    [/呜哇([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Oa" + (normalizeTrailingExpr(tail) || "!")],
    [/噗嗤([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Phì" + normalizeTrailingExpr(tail)],
    [/噗通([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Bịch" + normalizeTrailingExpr(tail)],
    [/咔嚓([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Rắc" + normalizeTrailingExpr(tail)],
    [/轰隆([～~…—\-♡♥♪！？!?]*)/g, (_m, tail) => "Ầm ầm" + normalizeTrailingExpr(tail)]
  ];

  // Single-character repeated or expression-marked Chinese vocal/SFX sequences
  const ZH_CHAR_SOUND_MAP = [
    ["啊", "A", "a", 2],
    ["嗯", "Ưm", "m", 2],
    ["唔", "Ư hự", "", 0],
    ["呜", "Hu hu", "", 0],
    ["哼", "Hừ", "", 0],
    ["哈", "Ha", "a", 2],
    ["呼", "Phù", "", 0],
    ["嘶", "Xuýt", "", 0],
    ["呀", "Ya", "a", 2],
    ["哎", "Ái", "", 0],
    ["唉", "Ôi", "", 0],
    ["哦", "Ồ", "", 0],
    ["噢", "Ồ", "", 0],
    ["啪", "Bốp", "", 0],
    ["噗", "Phụt", "", 0],
    ["砰", "Rầm", "", 0],
    ["咚", "Cốp", "", 0],
    ["哗", "Ào", "", 0],
    ["嗖", "Vút", "", 0],
    ["轰", "Ầm", "", 0],
    ["咻", "Vèo", "", 0]
  ];

  // Build compiled single-char O(N) regexes once at load time
  const ZH_REPEAT_RULES = ZH_CHAR_SOUND_MAP.map(([ch, label, _ext, maxExtra]) => ({
    ch,
    // Match 2+ repeated chars OR 1 char explicitly followed by expressive punctuation (~, …, ♡, ♥, ♪, ー, —)
    re: new RegExp(`(${ch}{2,}|${ch}(?=[～~…—\\-ー♡♥♪]))([～~…—\\-ー♡♥♪！？!?]*)`, "g"),
    label,
    maxExtra
  }));

  // Standalone single-char interjection guard when surrounded by punctuation/boundaries/start/end
  const ZH_STANDALONE_MAP = new Map([
    ["啊", "A"],
    ["嗯", "Ưm"],
    ["唔", "Ư"],
    ["呜", "Hu"],
    ["哼", "Hừ"],
    ["哈", "Ha"],
    ["嘶", "Xuýt"],
    ["呀", "Á"],
    ["呼", "Phù"],
    ["啪", "Bốp"],
    ["噗", "Phụt"]
  ]);

  // Japanese Hiragana / Katakana repeated/expressive SFX & breath sequences (O(N) regex)
  const JA_SFX_RULES = [
    // Heartbeat, impact, fluid, friction, laughter, gasps
    [/(?:ドキ[ッー〜~]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Thình thịch" + normalizeTrailingExpr(t)],
    [/(?:バク[ッー〜~]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Đập thình thịch" + normalizeTrailingExpr(t)],
    [/(?:どき[っー〜~]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Thình thịch" + normalizeTrailingExpr(t)],
    [/(?:ハァ[ッー〜~\s]*){2,}|(?:はぁ[っー〜~\s]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Hộc... hộc" + (normalizeTrailingExpr(t) || "...")],
    [/(?:ゼェ[ッー〜~\s]*){2,}|(?:ぜぇ[っー〜~\s]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Thở hổn hển" + (normalizeTrailingExpr(t) || "...")],
    [/(?:あ[ぁあ]+[っー〜~]*|ア[ァア]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Aaa" + (normalizeTrailingExpr(t) || "~")],
    [/(?:ん[んー〜~]+[っ]*|ン[ンー〜~]+[ッ]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Ưm" + (normalizeTrailingExpr(t) || "...")],
    [/(?:ふ[ぅふ]+[っー〜~]*|フ[ゥフ]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Phù" + (normalizeTrailingExpr(t) || "...")],
    [/(?:は[ぁは]+[っー〜~]*|ハ[ァハ]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Hà" + (normalizeTrailingExpr(t) || "...")],
    [/(?:う[ぅう]+[っー〜~]*|ウ[ゥウ]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Ư hự" + (normalizeTrailingExpr(t) || "...")],
    [/(?:く[ぅく]+[っー〜~]*|ク[ゥク]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Khự" + (normalizeTrailingExpr(t) || "...")],
    [/(?:ひ[ぃひ]+[っー〜~]*|ヒ[ィヒ]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Hí" + (normalizeTrailingExpr(t) || "!")],
    [/(?:や[ぁや]+[っー〜~]*|ヤ[ァヤ]+[ッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Á" + (normalizeTrailingExpr(t) || "!")],
    [/(?:き[ゃぁ]+[っー〜~]*|キャ[ァッー〜~]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Kyaa" + (normalizeTrailingExpr(t) || "!")],
    [/(?:パン|ばん|バン)[ッっ]*([～~…♡♥♪！？!?]*)(?=$|[\s])/g, (_m, t) => "Bốp" + normalizeTrailingExpr(t)],
    [/(?:ドーン|ドン|どん)[ッっ]*([～~…♡♥♪！？!?]*)(?=$|[\s])/g, (_m, t) => "Rầm" + normalizeTrailingExpr(t)],
    [/(?:ズキューン|バキューン)[ッっ]*([～~…♡♥♪！？!?]*)/g, (_m, t) => "Đoàng" + normalizeTrailingExpr(t)],
    [/(?:チュ|ちゅ)[ッー〜~]+([～~…♡♥♪！？!?]*)/g, (_m, t) => "Chụt" + normalizeTrailingExpr(t)],
    [/(?:クスクス|くすくす)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Khúc khích" + normalizeTrailingExpr(t)],
    [/(?:フフ|ふふ)[ッー〜~]*([～~…♡♥♪！？!?]*)/g, (_m, t) => "Hì hì" + normalizeTrailingExpr(t)],
    [/(?:シクシク|しくしく)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Sụt sùi" + normalizeTrailingExpr(t)],
    [/(?:ゴク[ッンー]*|ごく[っんー]*)([～~…♡♥♪！？!?]*)/g, (_m, t) => "Ực" + normalizeTrailingExpr(t)],
    [/(?:ビク[ッンー]*|びく[っんー]*){1,2}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Giật mình" + normalizeTrailingExpr(t)],
    [/(?:ピク[ッー]*|ぴく[っー]*){2,}([～~…♡♥♪！？!?]*)/g, (_m, t) => "Run bần bật" + normalizeTrailingExpr(t)],
    [/(?:ビッ|ザッ|ダッ)[!！]+/g, "Vút!"]
  ];

  /**
   * Wrap replacement in sentinel markers (`\u0001...\u0002`) so downstream VietPhrase /
   * Han-Viet lookup never re-translates normalized interjections into Hán-Việt syllables.
   */
  function wrapSentinel(str, useSentinels) {
    return useSentinels ? `\u0001${str}\u0002` : str;
  }

  /**
   * Normalize variable-length Chinese expressive interjections & SFX sequences in O(N).
   * Preserves `~`, `♡`, `♥`, `♪`, `…`, `!`, `?`.
   *
   * @param {string} text
   * @param {object} [options] `{ useSentinels?: boolean }`
   * @returns {string}
   */
  function normalizeChineseSfx(text, options) {
    const raw = String(text || "");
    if (!raw) return "";
    const useSentinels = Boolean(options && options.useSentinels);
    let cur = raw;

    // 1. Compound rhythmic patterns first
    for (let i = 0; i < ZH_COMPOUND_RULES.length; i++) {
      const [re, repl] = ZH_COMPOUND_RULES[i];
      cur = cur.replace(re, (...args) => {
        const res = typeof repl === "function" ? repl(...args) : repl;
        return wrapSentinel(res, useSentinels);
      });
    }

    // 2. Variable-length repeated single-char sounds (e.g. 啊啊啊啊~, 嗯……, 哈~)
    for (let i = 0; i < ZH_REPEAT_RULES.length; i++) {
      const { re, label, maxExtra } = ZH_REPEAT_RULES[i];
      cur = cur.replace(re, (full, seq, tail) => {
        // Avoid double-wrapping inside already normalized sentinel
        const count = seq.length;
        const scaled = scaleElongation(label, count, maxExtra);
        const expr = normalizeTrailingExpr(tail);
        return wrapSentinel(scaled + expr, useSentinels);
      });
    }

    // 3. Entire-line standalone interjection (e.g. "嗯…" or "啊!" or "哼")
    if (!useSentinels) {
      const m = cur.match(/^\s*([啊嗯唔呜哼哈嘶呀呼啪噗])([～~…—\-ー♡♥♪！？!?]*)\s*$/);
      if (m && ZH_STANDALONE_MAP.has(m[1])) {
        return ZH_STANDALONE_MAP.get(m[1]) + normalizeTrailingExpr(m[2]);
      }
    }

    return cur;
  }

  /**
   * Normalize Japanese Hiragana/Katakana SFX & breath sequences in O(N).
   * Preserves `~`, `♡`, `♥`, `♪`, `…`, `!`, `?`.
   *
   * @param {string} text
   * @param {object} [options] `{ useSentinels?: boolean }`
   * @returns {string}
   */
  function normalizeJapaneseSfx(text, options) {
    const raw = String(text || "");
    if (!raw) return "";
    const useSentinels = Boolean(options && options.useSentinels);
    let cur = raw;

    for (let i = 0; i < JA_SFX_RULES.length; i++) {
      const [re, repl] = JA_SFX_RULES[i];
      cur = cur.replace(re, (...args) => {
        const res = typeof repl === "function" ? repl(...args) : repl;
        return wrapSentinel(res, useSentinels);
      });
    }

    return cur;
  }

  /**
   * Auto-detect and normalize expressive SFX/interjections across Chinese and Japanese.
   */
  function normalizeExpressiveSfx(text, options) {
    const raw = String(text || "");
    if (!raw) return "";
    const hasKana = /[\u3040-\u30ff]/.test(raw);
    if (hasKana) {
      return normalizeJapaneseSfx(raw, options);
    }
    return normalizeChineseSfx(raw, options);
  }

  /**
   * Normalize full-width wave dash (`～`) while strictly keeping `~`, `♡`, `♥`, `♪`, `…`.
   */
  function preserveExpressiveSymbols(text) {
    return String(text || "").replace(/～/g, "~");
  }

  return {
    normalizeChineseSfx,
    normalizeJapaneseSfx,
    normalizeExpressiveSfx,
    normalizeTrailingExpr,
    preserveExpressiveSymbols
  };
});
