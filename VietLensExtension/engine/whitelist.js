/* VietLens 3.0 — Thuần Việt Single-Character Whitelist & Normalization Helpers
 * Fixes the classic offline translation disaster where every standalone 1-char Hanzi
 * gets forced into a noisy polysemous literal meaning.
 *
 * Rules:
 *   - Only ~190 core function words, pronouns, prepositions, numbers, and basic verbs
 *     are allowed to translate directly to Thuần Việt when standing alone (length === 1).
 *   - All other standalone 1-char Hanzi fall back cleanly to Hán-Việt pronunciation.
 *   - Multi-meaning dictionary entries separated by `/` or `;` always keep the FIRST meaning only.
 *   - Proper names (Names tier / heuristic detection) are normalized to Title Case per syllable.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensWhitelist = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ~190 essential standalone single-character Chinese -> natural Thuần Việt words
  // Organized by grammatical role: particles, pronouns, prepositions, conjunctions,
  // auxiliaries/negations, core verbs, core adjectives, space/time/quantifiers, numbers.
  const SINGLE_CHAR_THUAN_VIET = Object.assign(Object.create(null), {
    // --- 1. Structural & Modal Particles (Hư từ / Trợ từ) ---
    "的": "",
    "地": "",
    "得": "được",
    "了": "",
    "着": "",
    "过": "qua",
    "吗": "sao",
    "呢": "đây",
    "吧": "đi",
    "啊": "a",
    "呀": "nha",
    "哦": "ồ",
    "嗯": "ừ",
    "咦": "ủa",
    "喂": "này",
    "呃": "ờ",
    "唉": "ôi",
    "嘛": "",
    "啦": "",
    "呗": "",
    "之": "của",
    "却": "lại",

    // --- 2. Pronouns & Demonstratives (Đại từ) ---
    "我": "tôi",
    "你": "bạn",
    "您": "ngài",
    "他": "anh ấy",
    "她": "cô ấy",
    "它": "nó",
    "咱": "mình",
    "谁": "ai",
    "这": "này",
    "那": "kia",
    "各": "mỗi",
    "每": "mỗi",
    "其": "đó",
    "此": "này",

    // --- 3. Prepositions & Coverbs (Giới từ) ---
    "在": "ở",
    "于": "ở",
    "从": "từ",
    "自": "từ",
    "向": "về phía",
    "往": "đi về",
    "到": "đến",
    "对": "với",
    "跟": "cùng",
    "与": "và",
    "和": "và",
    "及": "và",
    "给": "cho",
    "为": "vì",
    "因": "vì",
    "由": "do",
    "被": "bị",
    "把": "đem",
    "将": "đem",
    "让": "để",
    "叫": "gọi",
    "比": "hơn",
    "按": "theo",
    "离": "cách",
    "替": "thay",
    "连": "cả",
    "除": "trừ",

    // --- 4. Conjunctions & Adverbs (Liên từ / Phó từ) ---
    "不": "không",
    "没": "không có",
    "无": "không có",
    "未": "chưa",
    "非": "không phải",
    "别": "đừng",
    "很": "rất",
    "太": "quá",
    "真": "thật",
    "最": "nhất",
    "更": "càng",
    "越": "càng",
    "才": "mới",
    "就": "liền",
    "都": "đều",
    "也": "cũng",
    "还": "vẫn",
    "又": "lại",
    "再": "lại",
    "已": "đã",
    "正": "đang",
    "刚": "vừa",
    "快": "mau",
    "慢": "chậm",
    "早": "sớm",
    "晚": "muộn",
    "先": "trước",
    "后": "sau",
    "只": "chỉ",
    "但": "nhưng",
    "可": "nhưng",
    "而": "mà",
    "或": "hoặc",
    "若": "nếu",
    "如": "như",
    "虽": "tuy",
    "则": "thì",
    "常": "thường",
    "全": "toàn bộ",

    // --- 5. Core Verbs & Modals (Động từ đơn cơ bản) ---
    "是": "là",
    "有": "có",
    "能": "có thể",
    "会": "sẽ",
    "要": "muốn",
    "想": "muốn",
    "应": "nên",
    "该": "nên",
    "敢": "dám",
    "看": "nhìn",
    "见": "thấy",
    "听": "nghe",
    "说": "nói",
    "问": "hỏi",
    "答": "đáp",
    "哭": "khóc",
    "笑": "cười",
    "吃": "ăn",
    "喝": "uống",
    "睡": "ngủ",
    "走": "đi",
    "去": "đi",
    "来": "đến",
    "回": "về",
    "进": "vào",
    "出": "ra",
    "上": "lên",
    "下": "xuống",
    "跑": "chạy",
    "跳": "nhảy",
    "站": "đứng",
    "坐": "ngồi",
    "停": "dừng",
    "等": "chờ",
    "找": "tìm",
    "拿": "cầm",
    "放": "đặt",
    "买": "mua",
    "卖": "bán",
    "送": "tặng",
    "收": "nhận",
    "带": "mang",
    "拉": "kéo",
    "推": "đẩy",
    "打": "đánh",
    "杀": "giết",
    "救": "cứu",
    "帮": "giúp",
    "爱": "yêu",
    "恨": "hận",
    "怕": "sợ",
    "知": "biết",
    "懂": "hiểu",
    "学": "học",
    "写": "viết",
    "读": "đọc",
    "做": "làm",
    "开": "mở",
    "关": "đóng",
    "用": "dùng",
    "穿": "mặc",
    "死": "chết",
    "变": "đổi",
    "成": "thành",

    // --- 6. Minimal Core Adjectives, Spatials & Classifiers ---
    "好": "tốt",
    "坏": "xấu",
    "大": "lớn",
    "小": "nhỏ",
    "多": "nhiều",
    "少": "ít",
    "高": "cao",
    "低": "thấp",
    "新": "mới",
    "旧": "cũ",
    "冷": "lạnh",
    "热": "nóng",
    "里": "trong",
    "外": "ngoài",
    "前": "trước",
    "中": "trong",
    "内": "bên trong",
    "人": "người",
    "个": "cái",
    "些": "vài",
    "次": "lần",
    "天": "ngày",
    "年": "năm",
    "月": "tháng",
    "门": "cửa",
    "一": "một",
    "二": "hai",
    "两": "hai",
    "三": "ba",
    "百": "trăm",
    "千": "nghìn"
  });

  // Novel-mode pronouns/particles that preserve classic VietPhrase style when readingMode === "novel"
  const SINGLE_CHAR_NOVEL = Object.assign(Object.create(null), {
    "我": "ta",
    "咱": "ta",
    "你": "ngươi",
    "您": "ngài",
    "他": "hắn",
    "她": "nàng",
    "它": "nó",
    "的": "",
    "了": "",
    "着": "",
    "嘛": "",
    "啦": "",
    "呗": "",
    "呢": "đây",
    "吗": "sao",
    "吧": "đi",
    "啊": "a",
    "呀": "nha",
    "哦": "ồ",
    "嗯": "ừ",
    "咦": "ủa",
    "喂": "này",
    "呃": "ờ",
    "唉": "ôi"
  });

  const WHITELIST_SIZE = Object.keys(SINGLE_CHAR_THUAN_VIET).length;

  /**
   * Check whether a single Hanzi is allowed to translate directly to Thuần Việt when standalone.
   */
  function isWhitelistedSingleChar(ch) {
    return Object.prototype.hasOwnProperty.call(SINGLE_CHAR_THUAN_VIET, ch);
  }

  function getWhitelistedSingleMeaning(ch, thuanVietMode) {
    if (thuanVietMode) {
      return Object.prototype.hasOwnProperty.call(SINGLE_CHAR_THUAN_VIET, ch)
        ? SINGLE_CHAR_THUAN_VIET[ch]
        : null;
    }
    return Object.prototype.hasOwnProperty.call(SINGLE_CHAR_NOVEL, ch)
      ? SINGLE_CHAR_NOVEL[ch]
      : null;
  }

  /**
   * Normalize multi-meaning dictionary values separated by `/` or `;`:
   * Always keeps ONLY the first non-empty meaning (QuickTranslator convention).
   * Preserves URLs (`http://`, `https://`) and clean values without separators.
   */
  function takeFirstMeaning(rawValue) {
    if (rawValue === null || rawValue === undefined) return "";
    const s = String(rawValue).trim();
    if (!s) return "";
    if (s.indexOf("/") === -1 && s.indexOf(";") === -1) return s;

    // Split on `/` or `;` (ignore `://` inside URLs)
    const idxSlash = s.indexOf("/");
    const idxSemi = s.indexOf(";");
    let cut = -1;
    if (idxSlash > 0 && s[idxSlash - 1] !== ":" && s[idxSlash + 1] !== "/") {
      cut = idxSlash;
    }
    if (idxSemi > 0 && (cut === -1 || idxSemi < cut)) {
      cut = idxSemi;
    }
    if (cut === -1) return s;
    const first = s.slice(0, cut).trim();
    return first || s;
  }

  // Words inside Western/brand proper names that can remain lowercase unless first word
  const LOWER_PARTICLES = new Set(["of", "the", "and", "de", "von", "van", "la", "le"]);

  /**
   * Convert a Vietnamese / Hán-Việt proper name string into proper Title Case per syllable:
   *   "bạch vân tông" -> "Bạch Vân Tông"
   *   "iPhone" -> "iPhone" (preserve intentional camelCase brands like iPhone, eSports, YouTube)
   *   "zeus" -> "Zeus"
   */
  function toProperTitleCase(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";

    const parts = s.split(/\s+/);
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i];
      if (!token) continue;
      // Preserve intentional mixed-case brand names (e.g. iPhone, eBook, McDonalds)
      if (/^[a-z][A-Z]/.test(token) || /^[A-Z0-9-]{2,}$/.test(token)) continue;
      // Preserve hyphenated compounds like "Spider-Man"
      if (token.includes("-")) {
        parts[i] = token
          .split("-")
          .map((seg) => (seg ? seg[0].toLocaleUpperCase("vi-VN") + seg.slice(1) : ""))
          .join("-");
        continue;
      }
      if (i > 0 && LOWER_PARTICLES.has(token.toLowerCase())) {
        parts[i] = token.toLowerCase();
        continue;
      }
      const first = token[0];
      if (/\p{L}/u.test(first)) {
        parts[i] = first.toLocaleUpperCase("vi-VN") + token.slice(1);
      }
    }
    return parts.join(" ");
  }

  return {
    SINGLE_CHAR_THUAN_VIET,
    SINGLE_CHAR_NOVEL,
    WHITELIST_SIZE,
    isWhitelistedSingleChar,
    getWhitelistedSingleMeaning,
    takeFirstMeaning,
    toProperTitleCase
  };
});
