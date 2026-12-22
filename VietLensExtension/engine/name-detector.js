/* VietLens 3.0 — Heuristic Proper Name Detection (Bách Gia Tính + Titles/Sect/Place Suffixes)
 * Automatically detects unseen Chinese personal names, sects, pavilions, cities, and clans
 * BEFORE VietPhrase lookup runs, locking them to Title-Cased Hán-Việt so names like
 * "白云宗", "叶尘长老", "林风公子" are NEVER mangled into literal meanings ("mây trắng tông").
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensNameDetector = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Top ~175 single-character Chinese surnames (Bách Gia Tính + common xianxia/wuxia/modern surnames)
  const SINGLE_SURNAMES = new Set(
    (
      "王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤萧柳申祝柯季聂温庄晏舒宁戚洪樊童凌裴詹甄蓝苗解阮司纪辛屈尤柴池车齐冉苗穆霍耿康鲍华常戚"
    ).split("")
  );

  // Common 2-character compound surnames (Phức tính)
  const COMPOUND_SURNAMES = new Set([
    "欧阳", "上官", "司马", "东方", "南宫", "诸葛", "皇甫", "独孤",
    "令狐", "慕容", "司徒", "司空", "长孙", "宇文", "轩辕", "端木",
    "百里", "公孙", "西门", "夏侯", "尉迟", "公羊", "澹台", "申屠",
    "太史", "闻人", "呼延", "钟离", "宗政", "濮阳"
  ]);

  // Honorific / Role suffixes that strongly signal a preceding personal name
  const PERSON_SUFFIXES_2 = [
    "师兄", "师姐", "师弟", "师妹", "师尊", "师父", "师傅", "师叔", "师伯",
    "长老", "宗主", "掌门", "峰主", "殿主", "阁主", "城主", "谷主", "门主",
    "帮主", "教主", "庄主", "家主", "族长", "公子", "小姐", "少爷", "夫人",
    "先生", "女士", "老祖", "真人", "仙子", "神女", "帝君", "大帝", "剑神",
    "大人", "前辈", "晚辈", "姑娘", "大侠", "道友", "道长", "少侠", "元老"
  ];

  // Sect / Organization / Place suffixes (matched with 2-char modifier stems, e.g. 白云宗, 青云阁, 星辰城)
  const PLACE_SECT_SUFFIXES = new Set([
    "宗", "派", "教", "阁", "殿", "宫", "谷", "峰", "城", "府",
    "镇", "村", "岛", "湖", "庄", "堂", "院", "盟", "坊"
  ]);

  // Chars that must NEVER appear inside a heuristically guessed person/place stem
  const NON_NAME_CHARS = new Set(
    (
      "的了着过地得吗呢吧啊呀哦嗯嘛啦呗我你他她它们咱俺这那此彼谁哪什怎在是有不没无未非别莫勿很太真最更越才就都也还又再已正刚跟和与及并把将被让给为因由向往从到至对按离" +
      "说看听想走去来回进出上下里外中前后左右大小多少高低新旧好坏买卖吃喝睡死活" +
      "第章回卷话集节层重阶个些件种次年月日时点分秒钱水" +
      "，。！？；：、（）【】《》“”‘’…—～,.!?;:()[]\"' \t\r\n\u0001\u0002"
    ).split("")
  );

  // Ambiguous common 2-char stems before sect/place suffixes that are NOT proper names
  const COMMON_NON_PROPER_STEMS = new Set([
    "那个", "这个", "一个", "几个", "整个", "每个", "所有", "其他", "什么", "哪个",
    "自己", "别人", "人家", "我们", "你们", "他们", "她们", "大家", "这里", "那里",
    "普通", "强大", "神秘", "古老", "巨大", "小小", "真正", "所谓", "唯一", "第一",
    "第二", "第三", "最后", "最大", "最强", "全部", "一切", "任何", "某些", "不同",
    "可以", "能够", "已经", "正在", "突然", "忽然", "竟然", "居然", "果然", "可能",
    "知道", "看到", "看见", "觉得", "认为", "因为", "所以", "虽然", "但是", "不过",
    "如果", "只要", "只有", "无论", "不管", "而且", "并且", "或者", "还是", "以及",
    "此时", "此刻", "当时", "如今", "现在", "以后", "以前", "之后", "之前", "里面",
    "外面", "上面", "下面", "前面", "后面", "旁边", "附近", "远处", "脚下", "头顶",
    "整个", "一座", "一间", "一片", "一道", "一名", "一位", "一些", "各种", "很多",
    "非常", "十分", "极其", "相当", "无比", "格外", "特别", "如此", "这么", "那么"
  ]);

  // Common 2-char words that look like `[Surname][Char]` before a title but are NOT names (e.g. 大师兄, 亲师姐, 本小姐)
  const NON_NAME_PREFIXES_BEFORE_TITLE = new Set([
    "大小", "大", "小", "老", "亲", "本", "某", "该", "此", "这", "那", "哪",
    "白", "黑", "好", "坏", "新", "旧", "高", "低", "多", "少", "冷", "热",
    "真", "假", "空", "满", "全", "众", "诸", "各", "每", "一", "二", "三",
    "位", "名", "个", "女", "男", "美", "丑", "坏", "强", "弱", "远", "近",
    "内", "外", "上", "下", "前", "后", "左", "右", "东", "西", "南", "北",
    "内门", "外门", "核心", "真传", "首席", "亲传", "记名", "执事", "太上",
    "护法", "供奉", "客卿", "二", "三", "四", "五", "大"
  ]);

  // Pre-build suffix Trie/Map by first char for O(1) lookup at any position
  const PERSON_SUFFIX_SET = new Set(PERSON_SUFFIXES_2);
  const PERSON_SUFFIX_FIRST_CHARS = new Set(PERSON_SUFFIXES_2.map((s) => s[0]));

  function isValidNameChar(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    const isHanzi =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff);
    if (!isHanzi) return false;
    return !NON_NAME_CHARS.has(ch);
  }

  function isValidStem(stem) {
    if (!stem || stem.length < 2 || stem.length > 3) return false;
    if (COMMON_NON_PROPER_STEMS.has(stem)) return false;
    for (let i = 0; i < stem.length; i++) {
      if (!isValidNameChar(stem[i])) return false;
    }
    return true;
  }

  /**
   * Convert a short Hanzi span into Title-Cased Hán-Việt using provided lookup function.
   * Returns null if any char lacks a Hán-Việt reading.
   */
  function toHanVietTitle(span, getHanVietChar) {
    const syllables = [];
    for (let i = 0; i < span.length; i++) {
      const reading = getHanVietChar(span[i]);
      if (!reading) return null;
      const trimmed = reading.trim();
      if (!trimmed) return null;
      // Handle rare multi-syllable/variant entries separated by / or ;
      const clean = trimmed.split(/[\/;]/)[0].trim();
      syllables.push(clean[0].toLocaleUpperCase("vi-VN") + clean.slice(1).toLowerCase());
    }
    return syllables.join(" ");
  }

  /**
   * Check whether a candidate span already matches a known dictionary entry.
   * If `knownNameTrie` contains it, return that exact curated/Title-Cased entry.
   */
  function resolveNameText(span, knownNameTrie, getHanVietChar) {
    if (knownNameTrie && knownNameTrie.size > 0) {
      const hit = knownNameTrie.get(span);
      if (hit !== undefined && hit !== "") return hit;
    }
    return toHanVietTitle(span, getHanVietChar);
  }

  /**
   * Pre-scan a Simplified Chinese line and lock heuristically detected proper names
   * inside `\u0001...\u0002` sentinel markers so VietPhrase never translates them literally.
   *
   * @param {string} line - Simplified Chinese line (may already contain \u0001...\u0002)
   * @param {Object} ctx
   * @param {Function} ctx.getHanVietChar - (ch) => string|null
   * @param {Object} [ctx.knownNameTrie] - optional Names Trie to reuse known proper readings
   * @param {Object} [ctx.vpTrie] - optional VietPhrase Trie; skips locking if a 2-char stem is a pure common verb/UI term unless followed by title/sect suffix
   * @param {boolean} [ctx.hanVietMode] - if true, title suffix also converted to Title-Cased Hán-Việt
   * @param {boolean} [ctx.allowKnownCheck] - callback `(span) => boolean` for Glossary/NamesOverride collision check
   * @returns {string} line with locked `\u0001Name\u0002` spans
   */
  function lockHeuristicNames(line, ctx) {
    if (!line || line.length < 3 || !ctx || typeof ctx.getHanVietChar !== "function") {
      return line;
    }

    const getHV = ctx.getHanVietChar;
    const knownNameTrie = ctx.knownNameTrie || null;
    const hasGlossaryKey = typeof ctx.hasGlossaryKey === "function" ? ctx.hasGlossaryKey : null;
    const vpHasKey = ctx.vpTrie && typeof ctx.vpTrie.has === "function" ? (k) => ctx.vpTrie.has(k) : null;

    let out = "";
    let i = 0;
    const n = line.length;

    while (i < n) {
      const ch = line[i];

      // Preserve existing locked sentinel spans untouched
      if (ch === "\u0001") {
        const end = line.indexOf("\u0002", i + 1);
        if (end > i) {
          out += line.slice(i, end + 1);
          i = end + 1;
          continue;
        }
      }

      // --- Pattern A: Known 2-char Compound Surname + 1-2 given name chars (+ optional title suffix) ---
      if (i + 3 <= n && COMPOUND_SURNAMES.has(line.slice(i, i + 2))) {
        let nameLen = 0;
        const c2 = line[i + 2];
        const c3 = i + 3 < n ? line[i + 3] : "";
        const nextTwoAfter3 = i + 5 <= n ? line.slice(i + 3, i + 5) : "";
        const nextTwoAfter4 = i + 6 <= n ? line.slice(i + 4, i + 6) : "";

        if (isValidNameChar(c2) && isValidNameChar(c3) && PERSON_SUFFIX_SET.has(nextTwoAfter4)) {
          nameLen = 4;
        } else if (isValidNameChar(c2) && PERSON_SUFFIX_SET.has(nextTwoAfter3)) {
          nameLen = 3;
        } else if (isValidNameChar(c2) && isValidNameChar(c3) && (!vpHasKey || !vpHasKey(line.slice(i + 2, i + 4)))) {
          nameLen = 4;
        } else if (isValidNameChar(c2) && (!vpHasKey || !vpHasKey(line.slice(i, i + 3)))) {
          nameLen = 3;
        }

        if (nameLen >= 3) {
          const span = line.slice(i, i + nameLen);
          if (!hasGlossaryKey || !hasGlossaryKey(span)) {
            const locked = resolveNameText(span, knownNameTrie, getHV);
            if (locked) {
              out += `\u0001${locked}\u0002`;
              i += nameLen;
              continue;
            }
          }
        }
      }

      // --- Pattern B: Single Surname (Bách Gia Tính) + 1-2 given name chars + 2-char Honorific Title ---
      // Example: 林风师兄 -> [林风] + 师兄, 叶尘长老 -> [叶尘] + 长老, 苏清小姐 -> [苏清] + 小姐
      if (i + 4 <= n && SINGLE_SURNAMES.has(ch)) {
        // Try 3-char name (surname + 2 given chars) followed by 2-char title suffix
        if (i + 5 <= n && PERSON_SUFFIX_FIRST_CHARS.has(line[i + 3])) {
          const suffix = line.slice(i + 3, i + 5);
          const name3 = line.slice(i, i + 3);
          if (
            PERSON_SUFFIX_SET.has(suffix) &&
            isValidStem(name3) &&
            !NON_NAME_PREFIXES_BEFORE_TITLE.has(name3.slice(0, 2)) &&
            (!hasGlossaryKey || (!hasGlossaryKey(name3) && !hasGlossaryKey(name3 + suffix)))
          ) {
            const locked = resolveNameText(name3, knownNameTrie, getHV);
            if (locked) {
              out += `\u0001${locked}\u0002`;
              i += 3; // leave suffix to translate naturally (or HV in hanViet mode)
              continue;
            }
          }
        }

        // Try 2-char name (surname + 1 given char) followed by 2-char title suffix
        if (PERSON_SUFFIX_FIRST_CHARS.has(line[i + 2])) {
          const suffix = line.slice(i + 2, i + 4);
          const name2 = line.slice(i, i + 2);
          if (
            PERSON_SUFFIX_SET.has(suffix) &&
            isValidStem(name2) &&
            !NON_NAME_PREFIXES_BEFORE_TITLE.has(name2) &&
            !NON_NAME_PREFIXES_BEFORE_TITLE.has(ch) &&
            (!hasGlossaryKey || (!hasGlossaryKey(name2) && !hasGlossaryKey(name2 + suffix)))
          ) {
            const locked = resolveNameText(name2, knownNameTrie, getHV);
            if (locked) {
              out += `\u0001${locked}\u0002`;
              i += 2;
              continue;
            }
          }
        }
      }

      // --- Pattern C: Unseen Sect / Pavilion / Palace / City name: 2-char stem + Sect/Place suffix ---
      // Example: 白云宗 -> Bạch Vân Tông, 星辰阁 -> Tinh Thần Các, 天玄城 -> Thiên Huyền Thành
      if (i + 3 <= n && PLACE_SECT_SUFFIXES.has(line[i + 2])) {
        const stem = line.slice(i, i + 2);
        const full3 = line.slice(i, i + 3);
        // Only lock if NOT a common non-proper phrase and NOT overridden by Glossary
        if (
          isValidStem(stem) &&
          !COMMON_NON_PROPER_STEMS.has(stem) &&
          (!hasGlossaryKey || (!hasGlossaryKey(full3) && !hasGlossaryKey(stem))) &&
          !(knownNameTrie && knownNameTrie.has(full3))
        ) {
          // If stem has a preceding valid char forming a 3-char stem (e.g. 九幽冥宗), allow up to 3 only if prev isn't boundary;
          // here we safely lock exact 2-char stem + suffix -> avoids swallowing verbs like "离开" before "青云宗".
          const locked = toHanVietTitle(full3, getHV);
          if (locked) {
            out += `\u0001${locked}\u0002`;
            i += 3;
            continue;
          }
        }
      }

      out += ch;
      i++;
    }

    return out;
  }

  return {
    SINGLE_SURNAMES,
    COMPOUND_SURNAMES,
    PERSON_SUFFIXES_2,
    PLACE_SECT_SUFFIXES,
    lockHeuristicNames,
    toHanVietTitle,
    isValidNameChar
  };
});
