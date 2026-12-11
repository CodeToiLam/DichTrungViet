/* VietLens 2.0 — Offline Chinese -> Vietnamese VietPhrase Engine
 * Combines: Glossary + Names (139k) + Pronouns + Chinese Numbers/Chapters +
 * LuatNhan (7k) + VietPhrase (1.15M) with QuickTranslator lookahead + Han-Viet (13.8k).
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

  // High-priority Pronouns, Natural Particles & Web/Novel Core Overrides
  const CORE_WORD_OVERRIDES = [
    // Pronouns & Possessives
    ["我", "ta"],
    ["咱", "ta"],
    ["你", "ngươi"],
    ["您", "ngài"],
    ["他", "hắn"],
    ["她", "nàng"],
    ["它", "nó"],
    ["我们", "chúng ta"],
    ["咱们", "chúng ta"],
    ["你们", "các ngươi"],
    ["您们", "các ngài"],
    ["他们", "bọn hắn"],
    ["她们", "các nàng"],
    ["它们", "chúng"],
    ["大家", "mọi người"],
    ["大伙儿", "mọi người"],
    ["自己", "chính mình"],
    ["我自己", "chính ta"],
    ["你自己", "chính ngươi"],
    ["他自己", "chính hắn"],
    ["她自己", "chính nàng"],
    ["别人", "người khác"],
    ["人家", "người ta"],
    ["旁人", "người ngoài"],
    ["诸位", "chư vị"],
    ["各位", "các vị"],
    ["我的", "của ta"],
    ["你的", "của ngươi"],
    ["您的", "của ngài"],
    ["他的", "của hắn"],
    ["她的", "của nàng"],
    ["我们的", "của chúng ta"],
    ["你们的", "của các ngươi"],
    ["他们的", "của bọn hắn"],
    ["她们的", "của các nàng"],
    // Structural particles -> suppress noisy Han-Viet ("đích", "liễu", "trứ")
    ["的", ""],
    ["了", ""],
    ["着", ""],
    ["嘛", ""],
    ["啦", ""],
    ["呗", ""],
    ["呢", "đây"],
    ["吗", "sao"],
    ["吧", "đi"],
    ["啊", "a"],
    ["呀", "nha"],
    ["哦", "ồ"],
    // High-frequency grammar & novel vocabulary
    ["什么", "cái gì"],
    ["为什么", "tại sao"],
    ["怎么", "sao"],
    ["怎么样", "thế nào"],
    ["哪里", "nơi nào"],
    ["这里", "nơi này"],
    ["那里", "nơi kia"],
    ["这个", "cái này"],
    ["那个", "cái kia"],
    ["这些", "những thứ này"],
    ["那些", "những thứ kia"],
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
    ["虽然", "mặc dù"],
    ["但是", "nhưng"],
    ["不过", "nhưng mà"],
    ["因为", "bởi vì"],
    ["所以", "cho nên"],
    ["第二天", "ngày hôm sau"],
    ["面无表情", "mặt không cảm xúc"],
    ["恍惚", "mơ màng"],
    ["我爱你", "ta yêu ngươi"],
    ["爱你", "yêu ngươi"],
    ["对不起", "xin lỗi"],
    ["谢谢", "cảm ơn"],
    ["再见", "tạm biệt"],
    ["卧槽", "chết tiệt"],
    ["牛逼", "đỉnh thật"],
    ["啪", "bốp"],
    ["砰", "rầm"],
    ["知道", "biết"],
    ["看见", "nhìn thấy"],
    ["看到", "thấy"],
    ["觉得", "cảm thấy"],
    ["非常", "vô cùng"],
    ["十分", "vô cùng"],
    ["一点", "một chút"],
    ["一下", "một chút"],
    // Web UI / Reader controls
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
    ["分类", "phân loại"],
    // Manga / Manhua colloquial dialogue & system-panel terms
    ["混蛋", "khốn kiếp"],
    ["可恶", "đáng ghét"],
    ["该死", "chết tiệt"],
    ["住手", "dừng tay"],
    ["放开", "buông ra"],
    ["放开我", "buông ta ra"],
    ["救命", "cứu mạng"],
    ["快跑", "chạy mau"],
    ["小心", "cẩn thận"],
    ["闭嘴", "câm miệng"],
    ["废话", "nói nhảm"],
    ["怎么回事", "chuyện gì thế này"],
    ["怎么可能", "sao có thể"],
    ["不可能", "không thể nào"],
    ["难道", "chẳng lẽ"],
    ["难道说", "chẳng lẽ nào"],
    ["果然", "quả nhiên"],
    ["难怪", "thảo nào"],
    ["居然", "lại dám"],
    ["竟然", "không ngờ lại"],
    ["师兄", "sư huynh"],
    ["师姐", "sư tỷ"],
    ["师弟", "sư đệ"],
    ["师妹", "sư muội"],
    ["前辈", "tiền bối"],
    ["晚辈", "vãn bối"],
    ["少爷", "thiếu gia"],
    ["小姐", "tiểu thư"],
    ["宿主", "ký chủ"],
    ["系统", "hệ thống"],
    ["面板", "bảng thuộc tính"],
    ["属性", "thuộc tính"],
    ["境界", "cảnh giới"],
    ["突破", "đột phá"],
    ["灵气", "linh khí"]
  ];

  // Common Traditional -> Simplified character fallback for manhua/raw sites
  const TRAD_TO_SIMP = {
    "們": "们", "這": "这", "個": "个", "說": "说", "話": "话", "嗎": "吗", "師": "师",
    "劍": "剑", "門": "门", "龍": "龙", "風": "风", "雲": "云", "靈": "灵", "氣": "气",
    "殺": "杀", "開": "开", "關": "关", "來": "来", "見": "见", "聽": "听", "問": "问",
    "進": "进", "戰": "战", "國": "国", "學": "学", "時": "时", "間": "间", "對": "对",
    "錯": "错", "裡": "里", "後": "后", "長": "长", "頭": "头", "臉": "脸", "聲": "声",
    "夢": "梦", "給": "给", "讓": "让", "從": "从", "為": "为", "還": "还", "沒": "没",
    "別": "别", "壞": "坏", "強": "强", "萬": "万", "億": "亿", "兩": "两", "點": "点",
    "樣": "样", "東": "东", "邊": "边", "動": "动", "靜": "静", "發": "发", "現": "现",
    "變": "变", "覺": "觉", "會": "会", "該": "该", "當": "当", "應": "应", "難": "难",
    "誰": "谁", "麼": "么", "體": "体", "術": "术", "寶": "宝", "貝": "贝", "陣": "阵",
    "閣": "阁", "樓": "楼", "鎮": "镇", "無": "无", "與": "与", "義": "义", "書": "书",
    "畫": "画", "實": "实", "寫": "写", "讀": "读", "賣": "卖", "買": "买", "點": "点",
    "號": "号", "歲": "岁", "節": "节", "層": "层", "階": "阶", "級": "级", "惡": "恶",
    "係": "系", "統": "统", "屬": "属", "破": "破", "閉": "闭", "廢": "废", "救": "救"
  };

  function toSimplifiedFallback(str) {
    let out = "";
    let changed = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      const mapped = TRAD_TO_SIMP[ch];
      if (mapped) {
        out += mapped;
        changed = true;
      } else {
        out += ch;
      }
    }
    return changed ? out : null;
  }

  const KANA_OR_HANGUL_RE = /[\u3040-\u30ff\uac00-\ud7af]/;
  const CN_DIGITS = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "兩": 2,
    "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9
  };
  const CN_UNITS = { "十": 10, "百": 100, "千": 1000, "万": 10000, "萬": 10000, "亿": 100000000, "億": 100000000 };

  function parseChineseNumber(raw) {
    const str = String(raw || "").trim();
    if (!str) return null;
    if (/^\d+$/.test(str)) return str;

    // Pure positional digits (e.g. year 二零二六 -> 2026)
    let hasUnit = false;
    for (let i = 0; i < str.length; i++) {
      if (CN_UNITS[str[i]]) {
        hasUnit = true;
        break;
      }
    }
    if (!hasUnit) {
      let digits = "";
      for (let i = 0; i < str.length; i++) {
        if (CN_DIGITS[str[i]] !== undefined) digits += String(CN_DIGITS[str[i]]);
        else return null;
      }
      return digits;
    }

    let total = 0;
    let section = 0;
    let current = 0;
    let hasCurrent = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (CN_DIGITS[ch] !== undefined) {
        current = CN_DIGITS[ch];
        hasCurrent = true;
      } else if (ch >= "0" && ch <= "9") {
        let numStr = "";
        while (i < str.length && str[i] >= "0" && str[i] <= "9") {
          numStr += str[i++];
        }
        i--;
        current = Number(numStr);
        hasCurrent = true;
      } else if (CN_UNITS[ch]) {
        const unit = CN_UNITS[ch];
        if (unit >= 10000) {
          section = (section + (hasCurrent ? current : 0)) * unit;
          total += section;
          section = 0;
          current = 0;
          hasCurrent = false;
        } else {
          const val = hasCurrent ? current : unit === 10 ? 1 : 0;
          section += val * unit;
          current = 0;
          hasCurrent = false;
        }
      } else {
        return null;
      }
    }
    return String(total + section + (hasCurrent ? current : 0));
  }

  const CHAPTER_UNIT_RE =
    /第([零〇一二两兩三四五六七八九十百千万萬亿億0-9]{1,10})(章|节|節|回|卷|话|話|集|层|層|重|阶|階|级|級|次|名)/g;
  const DATE_YMD_RE =
    /([零〇一二三四五六七八九0-9]{3,4})年([零一二两三四五六七八九十0-9]{1,3})月([零一二两三四五六七八九十0-9]{1,3})[日号號]/g;
  const AGE_RE = /([零一二两三四五六七八九十百0-9]{1,4})(多?)[岁歲]/g;

  const CHAPTER_LABEL_MAP = {
    "章": "Chương",
    "节": "Tiết",
    "節": "Tiết",
    "回": "Hồi",
    "卷": "Quyển",
    "话": "Chap",
    "話": "Chap",
    "集": "Tập",
    "层": "tầng",
    "層": "tầng",
    "重": "tầng",
    "阶": "bậc",
    "階": "bậc",
    "级": "cấp",
    "級": "cấp",
    "次": "lần thứ",
    "名": "hạng"
  };

  function preprocessNumbersAndChapters(line) {
    if (!line || line.length < 2) return line;
    let out = line.replace(DATE_YMD_RE, (_m, y, mo, d) => {
      const yn = parseChineseNumber(y);
      const mn = parseChineseNumber(mo);
      const dn = parseChineseNumber(d);
      if (!yn || !mn || !dn) return _m;
      return `\u0001ngày ${dn} tháng ${mn} năm ${yn}\u0002`;
    });

    out = out.replace(CHAPTER_UNIT_RE, (_m, numRaw, unit) => {
      const num = parseChineseNumber(numRaw);
      const label = CHAPTER_LABEL_MAP[unit];
      if (!num || !label) return _m;
      const sep = unit === "章" || unit === "回" || unit === "卷" || unit === "话" || unit === "話" ? ":" : "";
      return `\u0001${label} ${num}${sep}\u0002`;
    });

    out = out.replace(AGE_RE, (_m, numRaw, more) => {
      const num = parseChineseNumber(numRaw);
      if (!num) return _m;
      return `\u0001${more ? "hơn " : ""}${num} tuổi\u0002`;
    });

    return out;
  }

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
      this._names = new Map();
      this._namesMaxLenByFirstChar = new Map();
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
        namesCount: this._names.size,
        vietPhraseCount: this._vietPhrase.size,
        hanVietCount: this._hanViet.size
      };
    }

    _registerLen(lenMap, key) {
      if (!key) return;
      const c = key.charCodeAt(0);
      const prev = lenMap.get(c) || 0;
      if (key.length > prev) {
        lenMap.set(c, key.length);
      }
    }

    loadFromTexts(vpTsv, lnTsv, hvTsv, namesTsv) {
      this._names.clear();
      this._namesMaxLenByFirstChar.clear();
      this._vietPhrase.clear();
      this._maxLenByFirstChar.clear();
      this._hanViet.clear();
      this._lnByPrefixChar.clear();
      this._lnBySuffixChar.clear();

      for (let i = 0; i < CORE_WORD_OVERRIDES.length; i++) {
        const [k, v] = CORE_WORD_OVERRIDES[i];
        this._vietPhrase.set(k, v);
        this._registerLen(this._maxLenByFirstChar, k);
      }

      if (namesTsv) {
        let pos = 0;
        while (pos < namesTsv.length) {
          let nl = namesTsv.indexOf("\n", pos);
          if (nl === -1) nl = namesTsv.length;
          const tab = namesTsv.indexOf("\t", pos);
          if (tab > pos && tab < nl) {
            const k = namesTsv.slice(pos, tab);
            if (!this._names.has(k)) {
              const v = namesTsv.slice(tab + 1, nl);
              if (v) {
                this._names.set(k, v);
                this._registerLen(this._namesMaxLenByFirstChar, k);
              }
            }
          }
          pos = nl + 1;
        }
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
              this._registerLen(this._maxLenByFirstChar, k);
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
          readGzipText("dict/hanviet.tsv.gz"),
          readGzipText("dict/names.tsv.gz").catch(() => "")
        ])
          .then(([vp, ln, hv, names]) => {
            this.loadFromTexts(vp, ln, hv, names);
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
        this._registerLen(maxByChar, src);
      }
      return { map: map.size > 0 ? map : null, maxByChar };
    }

    /**
     * QuickTranslator-style lookahead: if matching `len` at `startIndex` would slice through
     * a strictly longer phrase starting at `startIndex + 1 .. startIndex + len - 1`, yield.
     */
    _isLongestAtPosition(str, startIndex, phraseLen) {
      if (phraseLen < 2) return true;
      const threshold = Math.max(phraseLen, 2);
      const end = startIndex + phraseLen - 1;
      for (let pos = startIndex + 1; pos <= end; pos++) {
        const c = str.charCodeAt(pos);
        if (c === 1 || c === 2) break;
        const maxAtPos = Math.min(
          Math.max(this._maxLenByFirstChar.get(c) || 0, this._namesMaxLenByFirstChar.get(c) || 0),
          str.length - pos
        );
        for (let probeLen = maxAtPos; probeLen > threshold; probeLen--) {
          const sub = str.slice(pos, pos + probeLen);
          if (sub.includes("\u0001")) continue;
          if (this._names.has(sub) || this._vietPhrase.has(sub)) {
            return false;
          }
        }
      }
      return true;
    }

    _matchBestAt(str, i, glossMap, glossMaxByChar) {
      const code = str.charCodeAt(i);
      const maxGl = glossMaxByChar ? glossMaxByChar.get(code) || 0 : 0;
      const maxNm = this._namesMaxLenByFirstChar.get(code) || 0;
      const maxVp = this._maxLenByFirstChar.get(code) || 1;
      const maxPossible = Math.min(Math.max(maxGl, maxNm, maxVp), str.length - i);

      for (let len = maxPossible; len >= 1; len--) {
        const sub = str.slice(i, i + len);
        if (sub.includes("\u0001")) continue;

        if (glossMap && glossMap.has(sub)) {
          return { val: glossMap.get(sub), len };
        }
        if (this._names.has(sub)) {
          if (len >= 2 || !this._vietPhrase.has(sub)) {
            return { val: this._names.get(sub), len };
          }
        }
        if (this._vietPhrase.has(sub)) {
          if (len === 1 || this._isLongestAtPosition(str, i, len)) {
            return { val: this._vietPhrase.get(sub), len };
          }
        }
        if (len >= 2) {
          const simp = toSimplifiedFallback(sub);
          if (simp) {
            if (glossMap && glossMap.has(simp)) {
              return { val: glossMap.get(simp), len };
            }
            if (this._names.has(simp)) {
              return { val: this._names.get(simp), len };
            }
            if (this._vietPhrase.has(simp) && this._isLongestAtPosition(str, i, len)) {
              return { val: this._vietPhrase.get(simp), len };
            }
          }
        }
      }
      return null;
    }

    getHanVietChar(ch) {
      if (this._hanViet.has(ch)) return this._hanViet.get(ch);
      const simp = TRAD_TO_SIMP[ch];
      if (simp && this._hanViet.has(simp)) return this._hanViet.get(simp);
      return null;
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

        const hit = this._matchBestAt(segment, i, glossMap, glossMaxByChar);
        if (hit !== null) {
          if (hit.val && hit.val !== "()" && hit.val !== "[]") {
            out.push(hit.val);
          }
          i += hit.len;
        } else {
          const hv = this.getHanVietChar(ch);
          out.push(hv || ch);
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
      const withNumbers = preprocessNumbersAndChapters(line);
      const preprocessed = this._applyLuatNhan(withNumbers, glossMap, glossMaxByChar);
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

        const hit = this._matchBestAt(preprocessed, i, glossMap, glossMaxByChar);
        if (hit !== null) {
          appendWord(hit.val);
          i += hit.len;
        } else {
          const hv = this.getHanVietChar(ch);
          appendWord(hv || ch);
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
    isHanziCode,
    parseChineseNumber,
    readGzipText
  };
});
