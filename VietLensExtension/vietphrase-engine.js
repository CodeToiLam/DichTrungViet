/* VietLens 2.0 — Offline Chinese -> Vietnamese VietPhrase Engine
 * Ports VietPhraseEngine.cs (CoreOverrides + Glossary + LuatNhan + 679k VietPhrase + 10k Han-Viet)
 * to Chrome Service Worker (DecompressionStream gzip) and Node.js tests.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensVietPhrase = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PUNCTUATION_MAP = new Map([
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
    ["【", "["],
    ["】", "] "],
    ["《", '"'],
    ["》", '"'],
    ["…", "..."],
    ["—", " - "]
  ]);

  const CORE_WORD_OVERRIDES = [
    ["我们", "chúng ta"],
    ["咱们", "chúng ta"],
    ["你们", "các ngươi"],
    ["他们", "bọn họ"],
    ["她们", "các nàng"],
    ["它们", "chúng"],
    ["大家", "mọi người"],
    ["什么", "cái gì"],
    ["为什么", "tại sao"],
    ["怎么", "sao"],
    ["怎么样", "thế nào"],
    ["哪里", "nơi nào"],
    ["这里", "nơi này"],
    ["那里", "nơi kia"],
    ["现在", "hiện tại"],
    ["已经", "đã"],
    ["正在", "đang"],
    ["没有", "không có"],
    ["不是", "không phải"],
    ["不要", "đừng"],
    ["不能", "không thể"],
    ["可以", "có thể"],
    ["应该", "nên"],
    ["必须", "phải"],
    ["如果", "nếu"],
    ["虽然", "tuy"],
    ["但是", "nhưng"],
    ["因为", "bởi vì"],
    ["所以", "cho nên"],
    ["知道", "biết"],
    ["看见", "nhìn thấy"],
    ["看到", "thấy"],
    ["觉得", "cảm thấy"],
    ["非常", "vô cùng"],
    ["十分", "vô cùng"],
    ["一点", "một chút"],
    ["一下", "một chút"],
    ["确定", "xác nhận"],
    ["取消", "hủy"],
    ["设置", "cài đặt"],
    ["保存", "lưu"],
    ["开始", "bắt đầu"],
    ["继续", "tiếp tục"],
    ["返回", "quay lại"],
    ["退出", "thoát"],
    ["攻击", "tấn công"],
    ["防御", "phòng thủ"],
    ["生命", "sinh mệnh"],
    ["体力", "thể lực"],
    ["内力", "nội lực"],
    ["灵力", "linh lực"],
    ["经验", "kinh nghiệm"],
    ["等级", "cấp độ"],
    ["任务", "nhiệm vụ"],
    ["背包", "túi đồ"],
    ["装备", "trang bị"],
    ["技能", "kỹ năng"],
    ["冷却", "hồi chiêu"],
    ["冷却中", "đang hồi chiêu"],
    ["加载中", "đang tải"],
    ["连接中", "đang kết nối"],
    ["准备中", "đang chuẩn bị"],
    ["攻击力", "lực công"],
    ["防御力", "lực thủ"],
    ["暴击", "bạo kích"],
    ["伤害", "sát thương"],
    ["经验值", "điểm kinh nghiệm"],
    ["目录", "mục lục"],
    ["最新章节", "chương mới nhất"],
    ["加入书架", "thêm vào giá sách"],
    ["开始阅读", "bắt đầu đọc"],
    ["立即阅读", "đọc ngay"],
    ["上一章", "chương trước"],
    ["下一章", "chương sau"],
    ["首页", "trang chủ"],
    ["书架", "giá sách"],
    ["排行", "xếp hạng"],
    ["排行榜", "bảng xếp hạng"],
    ["完本", "hoàn thành"],
    ["连载", "đang ra"],
    ["作者", "tác giả"],
    ["简介", "giới thiệu"],
    ["全部", "tất cả"],
    ["搜索", "tìm kiếm"],
    ["登录", "đăng nhập"],
    ["注册", "đăng ký"],
    ["分类", "phân loại"]
  ];

  const KANA_OR_HANGUL_RE = /[\u3040-\u30ff\uac00-\ud7af]/;

  function isHanziCode(code) {
    return (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff)
    );
  }

  function containsHanzi(text) {
    const s = String(text || "");
    for (let i = 0; i < s.length; i++) {
      if (isHanziCode(s.charCodeAt(i))) return true;
    }
    return false;
  }

  function isChineseText(text) {
    const s = String(text || "");
    return containsHanzi(s) && !KANA_OR_HANGUL_RE.test(s);
  }

  async function readGzipText(relPath) {
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
      const url = chrome.runtime.getURL(relPath);
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`Không tải được từ điển ${relPath} (HTTP ${resp.status})`);
      }
      if (typeof DecompressionStream === "function" && resp.body) {
        const decompressed = resp.body.pipeThrough(new DecompressionStream("gzip"));
        return await new Response(decompressed).text();
      }
      return await resp.text();
    }
    throw new Error("Cần cung cấp dữ liệu từ điển trong môi trường non-extension.");
  }

  class VietPhraseEngine {
    constructor() {
      this._vietPhrase = new Map();
      this._maxLenByFirstChar = new Map();
      this._hanViet = new Map();
      this._lnByPrefixChar = new Map();
      this._lnBySuffixChar = new Map();
      this._loaded = false;
      this._loadPromise = null;
    }

    get stats() {
      return {
        loaded: this._loaded,
        vietPhraseCount: this._vietPhrase.size,
        hanVietCount: this._hanViet.size
      };
    }

    _registerFirstCharLen(key) {
      if (!key) return;
      const c = key.charCodeAt(0);
      const prev = this._maxLenByFirstChar.get(c) || 0;
      if (key.length > prev) {
        this._maxLenByFirstChar.set(c, key.length);
      }
    }

    loadFromTexts(vpTsv, lnTsv, hvTsv) {
      this._vietPhrase.clear();
      this._maxLenByFirstChar.clear();
      this._hanViet.clear();
      this._lnByPrefixChar.clear();
      this._lnBySuffixChar.clear();

      for (let i = 0; i < CORE_WORD_OVERRIDES.length; i++) {
        const [k, v] = CORE_WORD_OVERRIDES[i];
        this._vietPhrase.set(k, v);
        this._registerFirstCharLen(k);
      }

      if (vpTsv) {
        let pos = 0;
        while (pos < vpTsv.length) {
          let nl = vpTsv.indexOf("\n", pos);
          if (nl === -1) nl = vpTsv.length;
          const tab = vpTsv.indexOf("\t", pos);
          if (tab > pos && tab < nl) {
            const k = vpTsv.slice(pos, tab);
            if (!this._vietPhrase.has(k)) {
              const v = vpTsv.slice(tab + 1, nl);
              this._vietPhrase.set(k, v);
              this._registerFirstCharLen(k);
            }
          }
          pos = nl + 1;
        }
      }

      if (hvTsv) {
        let pos = 0;
        while (pos < hvTsv.length) {
          let nl = hvTsv.indexOf("\n", pos);
          if (nl === -1) nl = hvTsv.length;
          const tab = hvTsv.indexOf("\t", pos);
          if (tab > pos && tab < nl) {
            const ch = hvTsv.slice(pos, tab);
            const reading = hvTsv.slice(tab + 1, nl);
            if (ch && reading && !this._hanViet.has(ch)) {
              this._hanViet.set(ch, reading);
            }
          }
          pos = nl + 1;
        }
      }

      if (lnTsv) {
        let pos = 0;
        while (pos < lnTsv.length) {
          let nl = lnTsv.indexOf("\n", pos);
          if (nl === -1) nl = lnTsv.length;
          const t1 = lnTsv.indexOf("\t", pos);
          const t2 = t1 >= 0 ? lnTsv.indexOf("\t", t1 + 1) : -1;
          if (t1 >= pos && t2 > t1 && t2 < nl) {
            const prefix = lnTsv.slice(pos, t1);
            const suffix = lnTsv.slice(t1 + 1, t2);
            const tpl = lnTsv.slice(t2 + 1, nl);
            const rule = { prefix, suffix, tpl };
            if (prefix.length > 0) {
              const c = prefix.charCodeAt(0);
              let bucket = this._lnByPrefixChar.get(c);
              if (!bucket) {
                bucket = [];
                this._lnByPrefixChar.set(c, bucket);
              }
              bucket.push(rule);
            } else if (suffix.length > 0) {
              const c = suffix.charCodeAt(0);
              let bucket = this._lnBySuffixChar.get(c);
              if (!bucket) {
                bucket = [];
                this._lnBySuffixChar.set(c, bucket);
              }
              bucket.push(rule);
            }
          }
          pos = nl + 1;
        }
      }

      this._loaded = this._vietPhrase.size > 0 || this._hanViet.size > 0;
    }

    async ensureLoaded() {
      if (this._loaded) return;
      if (!this._loadPromise) {
        this._loadPromise = Promise.all([
          readGzipText("dict/vietphrase.tsv.gz"),
          readGzipText("dict/luatnhan.tsv.gz"),
          readGzipText("dict/hanviet.tsv.gz")
        ])
          .then(([vp, ln, hv]) => {
            this.loadFromTexts(vp, ln, hv);
          })
          .catch((err) => {
            this._loadPromise = null;
            throw err;
          });
      }
      await this._loadPromise;
    }

    _buildGlossaryLookup(glossary) {
      if (!Array.isArray(glossary) || glossary.length === 0) {
        return { map: null, maxByChar: null };
      }
      const map = new Map();
      const maxByChar = new Map();
      for (let i = 0; i < glossary.length; i++) {
        const g = glossary[i];
        if (!g || !g.source || !g.target) continue;
        const src = String(g.source).trim();
        const dst = String(g.target).trim();
        if (!src || !dst) continue;
        map.set(src, dst);
        const c = src.charCodeAt(0);
        const prev = maxByChar.get(c) || 0;
        if (src.length > prev) maxByChar.set(c, src.length);
      }
      return { map: map.size > 0 ? map : null, maxByChar };
    }

    _translateTokensOnly(segment, glossMap, glossMaxByChar) {
      const out = [];
      let i = 0;

      while (i < segment.length) {
        const ch = segment[i];
        const code = ch.charCodeAt(0);
        if (!isHanziCode(code)) {
          out.push(ch);
          i++;
          continue;
        }

        let matched = null;
        let matchedLen = 0;
        const maxVp = this._maxLenByFirstChar.get(code) || 1;
        const maxGl = glossMaxByChar ? glossMaxByChar.get(code) || 0 : 0;
        const maxPossible = Math.min(Math.max(maxVp, maxGl), segment.length - i);

        for (let len = maxPossible; len >= 1; len--) {
          const sub = segment.slice(i, i + len);
          if (glossMap && glossMap.has(sub)) {
            matched = glossMap.get(sub);
            matchedLen = len;
            break;
          }
          if (this._vietPhrase.has(sub)) {
            matched = this._vietPhrase.get(sub);
            matchedLen = len;
            break;
          }
        }

        if (matched !== null) {
          if (matched !== "()" && matched !== "[]") out.push(matched);
          i += matchedLen;
        } else if (this._hanViet.has(ch)) {
          out.push(this._hanViet.get(ch));
          i++;
        } else {
          out.push(ch);
          i++;
        }
      }
      return out.join(" ").replace(/\s{2,}/g, " ").trim();
    }

    _applyLuatNhan(line, glossMap, glossMaxByChar) {
      if (line.length < 4 || (this._lnByPrefixChar.size === 0 && this._lnBySuffixChar.size === 0)) {
        return line;
      }

      let cur = line;
      for (let pass = 0; pass < 3; pass++) {
        let bestMatch = null;
        const seenChars = new Set();

        for (let i = 0; i < cur.length; i++) {
          const code = cur.charCodeAt(i);
          if (code === 1 || code === 2 || seenChars.has(code)) continue;
          seenChars.add(code);

          const candidates = [];
          const pList = this._lnByPrefixChar.get(code);
          if (pList) candidates.push(...pList);
          const sList = this._lnBySuffixChar.get(code);
          if (sList) candidates.push(...sList);

          for (let r = 0; r < candidates.length; r++) {
            const rule = candidates[r];
            const anchorLen = rule.prefix.length + rule.suffix.length;
            if (anchorLen >= cur.length) continue;
            if (bestMatch && anchorLen <= bestMatch.anchorLen) continue;

            const pIdx = rule.prefix.length > 0 ? cur.indexOf(rule.prefix) : 0;
            if (pIdx < 0) continue;

            const argStart = pIdx + rule.prefix.length;
            const sIdx =
              rule.suffix.length > 0 ? cur.indexOf(rule.suffix, argStart) : cur.length;
            if (sIdx <= argStart || sIdx - argStart > 16) continue;

            const argChinese = cur.slice(argStart, sIdx);
            if (argChinese.includes("\u0001") || !containsHanzi(argChinese)) continue;

            bestMatch = {
              rule,
              pIdx,
              argStart,
              sIdx,
              argChinese,
              anchorLen
            };
          }
        }

        if (!bestMatch) break;
        const argTranslated = this._translateTokensOnly(
          bestMatch.argChinese,
          glossMap,
          glossMaxByChar
        );
        const replaced = bestMatch.rule.tpl.replace("{0}", argTranslated);
        const before = cur.slice(0, bestMatch.pIdx);
        const after = cur.slice(bestMatch.sIdx + bestMatch.rule.suffix.length);
        cur = `${before}\u0001${replaced}\u0002${after}`;
      }

      return cur;
    }

    _translateSingleLine(line, glossMap, glossMaxByChar) {
      const preprocessed = this._applyLuatNhan(line, glossMap, glossMaxByChar);
      const out = [];
      let i = 0;
      let needSpace = false;

      const appendWord = (word) => {
        if (!word) return;
        const clean = word.trim();
        if (!clean || clean === "()" || clean === "[]") return;
        if (
          needSpace &&
          out.length > 0 &&
          out[out.length - 1] !== " " &&
          out[out.length - 1] !== '"' &&
          out[out.length - 1] !== "(" &&
          out[out.length - 1] !== "["
        ) {
          out.push(" ");
        }
        out.push(clean);
        needSpace = true;
      };

      const trimTrailingSpace = () => {
        while (out.length > 0 && out[out.length - 1] === " ") {
          out.pop();
        }
      };

      while (i < preprocessed.length) {
        const ch = preprocessed[i];

        if (ch === "\u0001") {
          const endMarker = preprocessed.indexOf("\u0002", i + 1);
          if (endMarker > i) {
            appendWord(preprocessed.slice(i + 1, endMarker));
            i = endMarker + 1;
            continue;
          }
        }

        if (PUNCTUATION_MAP.has(ch)) {
          const punct = PUNCTUATION_MAP.get(ch);
          if (/^[,.\!?;:]/.test(punct)) {
            trimTrailingSpace();
          }
          out.push(punct);
          needSpace = false;
          i++;
          continue;
        }

        if (/\s/.test(ch)) {
          if (out.length > 0 && out[out.length - 1] !== " ") {
            out.push(" ");
          }
          needSpace = false;
          i++;
          continue;
        }

        const code = ch.charCodeAt(0);
        if (!isHanziCode(code)) {
          const start = i;
          while (
            i < preprocessed.length &&
            !isHanziCode(preprocessed.charCodeAt(i)) &&
            !PUNCTUATION_MAP.has(preprocessed[i]) &&
            preprocessed[i] !== "\u0001" &&
            !/\s/.test(preprocessed[i])
          ) {
            i++;
          }
          appendWord(preprocessed.slice(start, i));
          continue;
        }

        let matched = null;
        let matchedLen = 0;
        const maxVp = this._maxLenByFirstChar.get(code) || 1;
        const maxGl = glossMaxByChar ? glossMaxByChar.get(code) || 0 : 0;
        const maxPossible = Math.min(Math.max(maxVp, maxGl), preprocessed.length - i);

        for (let len = maxPossible; len >= 1; len--) {
          const sub = preprocessed.slice(i, i + len);
          if (sub.includes("\u0001")) continue;
          if (glossMap && glossMap.has(sub)) {
            matched = glossMap.get(sub);
            matchedLen = len;
            break;
          }
          if (this._vietPhrase.has(sub)) {
            matched = this._vietPhrase.get(sub);
            matchedLen = len;
            break;
          }
        }

        if (matched !== null) {
          appendWord(matched);
          i += matchedLen;
        } else if (this._hanViet.has(ch)) {
          appendWord(this._hanViet.get(ch));
          i++;
        } else {
          appendWord(ch);
          i++;
        }
      }

      let s = out.join("").replace(/\s{2,}/g, " ").trim();
      s = s.replace(/\s+([,.!?;:])/g, "$1");
      s = s.replace(/ \( /g, " (").replace(/ \) /g, ") ");
      if (s.length > 0 && /\p{L}/u.test(s[0])) {
        s = s[0].toUpperCase() + s.slice(1);
      }
      return s;
    }

    translate(input, glossary) {
      const text = String(input || "");
      if (!text.trim()) return "";
      if (!containsHanzi(text)) return text.trim();

      const { map: glossMap, maxByChar: glossMaxByChar } = this._buildGlossaryLookup(glossary);
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      const outLines = [];
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        outLines.push(this._translateSingleLine(trimmed, glossMap, glossMaxByChar));
      }
      return outLines.join("\n");
    }

    translateBatch(texts, glossary) {
      const { map: glossMap, maxByChar: glossMaxByChar } = this._buildGlossaryLookup(glossary);
      const out = new Array(texts.length);
      for (let i = 0; i < texts.length; i++) {
        const raw = String(texts[i] || "").trim();
        if (!raw) {
          out[i] = "";
          continue;
        }
        if (!containsHanzi(raw)) {
          out[i] = raw;
          continue;
        }
        const lines = raw.replace(/\r\n/g, "\n").split("\n");
        const translatedLines = [];
        for (let l = 0; l < lines.length; l++) {
          const trimmed = lines[l].trim();
          if (!trimmed) continue;
          translatedLines.push(this._translateSingleLine(trimmed, glossMap, glossMaxByChar));
        }
        out[i] = translatedLines.join("\n") || raw;
      }
      return out;
    }
  }

  return {
    VietPhraseEngine,
    containsHanzi,
    isChineseText,
    isHanziCode
  };
});
