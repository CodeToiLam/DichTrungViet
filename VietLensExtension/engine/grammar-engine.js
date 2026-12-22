/* VietLens 3.0 — Grammar Inversion Engine & QuickTranslator LuatNhan.txt Parser
 * Handles:
 *   1. Direct parsing of QuickTranslator `LuatNhan.txt` format (`prefix{0}suffix=template`)
 *      AND VietLens 3-column TSV format (`prefix\tsuffix\ttemplate`).
 *   2. Fast indexed LuatNhan matching (bucketed by prefix/suffix charCode, longest anchor first).
 *   3. Core Chinese -> Vietnamese word-order inversions (lightweight linear/bounded regex):
 *      - `除了 + [A] + 之外/以外` -> `ngoài [A] ra`
 *      - `在 + [A] + 中/里/内/上/下` -> `ở trong/bên trong/trên/dưới [A]`
 *      - `把/将 + [O] + [V]` -> disposal structure (`đem [O] [V]`)
 *      - `被 + [Agent] + [V]` -> passive structure (`bị/được [Agent] [V]`)
 *      - `[Định ngữ / Tính từ / Cụm ngắn] + 的 + [Danh từ]` -> `[Danh từ] + (của/mà) + [Định ngữ]`
 *      - Existing smooth patterns: `X里的Y`, `能不能别X`, `能不能X`, `连X都`, `...的话`, `一边A一边B`, `越来越X`, `X的时候`
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensGrammar = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PUNCT_BARRIER = "，。！？；：、,.!?;:\\n\\r\\t";
  const SENTINEL_BARRIER = "\\u0001\\u0002";

  // Positive verbs after 被 that translate more naturally as "được" instead of "bị"
  const POSITIVE_PASSIVE_VERBS =
    /^(?:爱|喜欢|夸|赞|赞赏|表扬|保护|救|拯救|帮助|认可|肯定|尊重|信任|选中|选拔|录取|封|赐|赏|宠|治愈|原谅|理解|看见|听到|欢迎|称赞|推崇|敬佩|仰慕)/;

  // Spatial suffix -> Vietnamese preposition
  const SPATIAL_SUFFIX_MAP = {
    "中": "trong",
    "里": "trong",
    "内": "bên trong",
    "上": "trên",
    "下": "dưới"
  };

  // Pronouns that always yield possessive "của [pronoun]" when used in `[Pronoun]的[Noun]`
  const PRONOUN_POSSESSIVE_TV = {
    "我": "tôi",
    "你": "bạn",
    "您": "ngài",
    "他": "anh ấy",
    "她": "cô ấy",
    "它": "nó",
    "咱": "mình",
    "我们": "chúng tôi",
    "咱们": "chúng ta",
    "你们": "các bạn",
    "他们": "họ",
    "她们": "họ",
    "它们": "chúng",
    "大家": "mọi người",
    "自己": "chính mình",
    "别人": "người khác"
  };

  const PRONOUN_POSSESSIVE_NOVEL = {
    "我": "ta",
    "你": "ngươi",
    "您": "ngài",
    "他": "hắn",
    "她": "nàng",
    "它": "nó",
    "咱": "ta",
    "我们": "chúng ta",
    "咱们": "chúng ta",
    "你们": "các ngươi",
    "他们": "bọn hắn",
    "她们": "các nàng",
    "它们": "chúng",
    "大家": "mọi người",
    "自己": "chính mình",
    "别人": "người khác"
  };

  // Short modifier cue: likely an adjective (drop 的 when inverting: 白色的云 -> mây trắng)
  const ADJECTIVE_CUE_RE =
    /(?:色|白|黑|红|黄|蓝|绿|紫|青|灰|金|银|亮|暗|冷|热|暖|凉|冰|火|大|小|高|低|长|短|宽|窄|厚|薄|深|浅|远|近|快|慢|早|晚|新|旧|老|年轻|美|丽|漂亮|丑|好|坏|强|弱|软|硬|轻|重|甜|苦|辣|酸|咸|香|臭|静|吵|乱|净|脏|贵|贱|穷|富|真|假|空|满|多|少|难|易|简|复|巨|奇|神|古|冰冷|温暖|巨大|渺小|美丽|可爱|可怕|恐怖|明亮|黑暗|锋利|坚硬|柔软|安静|疯狂|熟悉|陌生|重要|普通|特殊|神秘|强大|弱小|新鲜|干净|清晰|模糊|温柔|凶狠|淡|浓)$/;

  // Clause/verb cue: likely a relative clause (use "mà" when inverting: 他写的书 -> sách mà anh ấy viết)
  const VERB_CLAUSE_CUE_RE =
    /^(?:我|你|他|她|它|们|咱|谁|正在|已经|刚刚|曾经|刚才|昨天|今天|明天|一直|从未|总是|被|把|将|给|在|从)|(?:买|卖|写|读|看|听|说|做|打|杀|救|拿|放|送|收|带|穿|吃|喝|去|来|回|找|爱|恨|学|画|造|炼|建|修|破|伤|毁|偷|抢|借|留|提|举|穿戴|发现|制造|留下|带来|送给|说出|听到|看到|遇到|收到|拿到|买到)$/;

  // Words that must NOT be split as head nouns after 的
  const NOT_HEAD_NOUN_RE = /^(?:话|时候|样子|地方|方式|方法|结果|原因|目的|意思|感觉|问题|事情|东西|可能|时候|同时|并且|而且|但是|因为|所以|虽然|不过)$/;

  /**
   * Parse QuickTranslator `LuatNhan.txt` format (`prefix{0}suffix=template`)
   * OR VietLens 3-column TSV format (`prefix\tsuffix\ttemplate`).
   * Returns `{ byPrefixChar: Map<number, Rule[]>, bySuffixChar: Map<number, Rule[]>, count: number }`.
   */
  function parseLuatNhanRules(rawText, normalizeKey) {
    const byPrefixChar = new Map();
    const bySuffixChar = new Map();
    let count = 0;
    if (!rawText) return { byPrefixChar, bySuffixChar, count };

    const norm = typeof normalizeKey === "function" ? normalizeKey : (s) => s;
    const text = String(rawText);
    let pos = 0;

    const pushRule = (prefix, suffix, tpl) => {
      if (!tpl || (!prefix && !suffix)) return;
      const rule = {
        prefix: norm(prefix),
        suffix: norm(suffix),
        tpl: tpl.trim(),
        anchorLen: prefix.length + suffix.length
      };
      if (rule.prefix.length > 0) {
        const c = rule.prefix.charCodeAt(0);
        let bucket = byPrefixChar.get(c);
        if (!bucket) {
          bucket = [];
          byPrefixChar.set(c, bucket);
        }
        bucket.push(rule);
        count++;
      } else if (rule.suffix.length > 0) {
        const c = rule.suffix.charCodeAt(0);
        let bucket = bySuffixChar.get(c);
        if (!bucket) {
          bucket = [];
          bySuffixChar.set(c, bucket);
        }
        bucket.push(rule);
        count++;
      }
    };

    while (pos < text.length) {
      let nl = text.indexOf("\n", pos);
      if (nl === -1) nl = text.length;
      const rawLine = text.slice(pos, nl).replace(/\r$/, "");
      pos = nl + 1;

      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;

      // Format 1: VietLens 3-column TSV `prefix\tsuffix\ttemplate`
      const t1 = rawLine.indexOf("\t");
      if (t1 >= 0) {
        const t2 = rawLine.indexOf("\t", t1 + 1);
        if (t2 > t1) {
          pushRule(rawLine.slice(0, t1), rawLine.slice(t1 + 1, t2), rawLine.slice(t2 + 1));
          continue;
        }
      }

      // Format 2: QuickTranslator `LuatNhan.txt` syntax `prefix{0}suffix=template`
      const eq = rawLine.indexOf("=");
      if (eq > 0) {
        const pattern = rawLine.slice(0, eq).trim();
        const tpl = rawLine.slice(eq + 1).trim();
        const phIdx = pattern.indexOf("{0}");
        if (phIdx >= 0 && tpl) {
          const prefix = pattern.slice(0, phIdx);
          const suffix = pattern.slice(phIdx + 3);
          pushRule(prefix, suffix, tpl);
        }
      }
    }

    // Sort each bucket by longest anchor first for deterministic maximal priority
    const sortDesc = (a, b) => b.anchorLen - a.anchorLen;
    byPrefixChar.forEach((arr) => arr.sort(sortDesc));
    bySuffixChar.forEach((arr) => arr.sort(sortDesc));

    return { byPrefixChar, bySuffixChar, count };
  }

  /**
   * Apply indexed LuatNhan rules to a single Chinese line.
   * Uses sentinel markers `\u0001...\u0002` so translated clauses are never re-parsed.
   */
  function applyLuatNhan(line, index, translateArg, containsHanzi, maxPasses) {
    if (!line || line.length < 4 || !index) return line;
    const { byPrefixChar, bySuffixChar } = index;
    if ((!byPrefixChar || byPrefixChar.size === 0) && (!bySuffixChar || bySuffixChar.size === 0)) {
      return line;
    }

    const passes = maxPasses || 3;
    let cur = line;

    for (let pass = 0; pass < passes; pass++) {
      let bestMatch = null;
      const seenChars = new Set();

      for (let i = 0; i < cur.length; i++) {
        const code = cur.charCodeAt(i);
        if (code === 1 || code === 2) {
          const end = cur.indexOf("\u0002", i + 1);
          if (end > i) i = end;
          continue;
        }
        if (seenChars.has(code)) continue;
        seenChars.add(code);

        const pList = byPrefixChar.get(code);
        const sList = bySuffixChar.get(code);
        if (!pList && !sList) continue;

        const checkBucket = (bucket) => {
          if (!bucket) return;
          for (let r = 0; r < bucket.length; r++) {
            const rule = bucket[r];
            // Since bucket is sorted desc by anchorLen, we can early-exit once <= bestMatch
            if (bestMatch && rule.anchorLen <= bestMatch.anchorLen) break;
            if (rule.anchorLen >= cur.length) continue;

            const pIdx = rule.prefix.length > 0 ? cur.indexOf(rule.prefix) : 0;
            if (pIdx < 0) continue;

            const argStart = pIdx + rule.prefix.length;
            const sIdx = rule.suffix.length > 0 ? cur.indexOf(rule.suffix, argStart) : cur.length;
            if (sIdx <= argStart || sIdx - argStart > 18) continue;

            const argChinese = cur.slice(argStart, sIdx);
            if (
              argChinese.includes("\u0001") ||
              /[，。！？；：、,.!?;:\n\r\t]/.test(argChinese) ||
              (containsHanzi && !containsHanzi(argChinese))
            ) {
              continue;
            }

            bestMatch = { rule, pIdx, argStart, sIdx, argChinese, anchorLen: rule.anchorLen };
            break; // bucket is sorted desc, first valid match in bucket is its longest
          }
        };

        checkBucket(pList);
        checkBucket(sList);
      }

      if (!bestMatch) break;
      const argTranslated = translateArg(bestMatch.argChinese);
      const replaced = bestMatch.rule.tpl.replace(/\{0\}/g, argTranslated);
      cur = cur.slice(0, bestMatch.pIdx) + `\u0001${replaced}\u0002` + cur.slice(bestMatch.sIdx + bestMatch.rule.suffix.length);
    }

    return cur;
  }

  /**
   * Apply lightweight, deterministic Chinese -> Vietnamese grammar inversion rules.
   * Safe for 100k+ word pages (strict bounded quantifiers, zero catastrophic backtracking).
   */
  function applyGrammarInversions(line, ctx) {
    if (!line || line.length < 3 || !ctx.containsHanzi(line)) return line;
    const thuanVietMode = Boolean(ctx.thuanVietMode);
    const hanVietMode = Boolean(ctx.hanVietMode);
    if (hanVietMode) return line; // Hán-Việt mode preserves literal Hanzi order!

    const trTokens = ctx.translateTokensOnly;
    const trChunk = ctx.translateSmoothChunk;
    const isProtected = typeof ctx.isInsideDictPhrase === "function" ? ctx.isInsideDictPhrase : () => false;
    const pronounMap = thuanVietMode ? PRONOUN_POSSESSIVE_TV : PRONOUN_POSSESSIVE_NOVEL;
    let cur = line;

    // 1) "除了 + [A] + 之外/以外" -> "ngoài [A] ra"
    cur = cur.replace(
      new RegExp(`除了([^${SENTINEL_BARRIER}${PUNCT_BARRIER}]{1,20})(?:之外|以外)`, "g"),
      (_m, arg) => `\u0001ngoài ${trChunk(arg)} ra\u0002`
    );

    // 2) "X里的Y" -> "Y trong X" (must run before generic `在...里` and `的` inversion!)
    cur = cur.replace(
      new RegExp(`([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s和与及的连把将让被给从在]{1,6})里的([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的都也就却只还已未曾没不把将被给从]{1,5})`, "g"),
      (m, place, noun) => {
        if (/(?:公|千|百|万|海|华|英)$/.test(place)) return m;
        return `\u0001${trTokens(noun)} trong ${trTokens(place)}\u0002`;
      }
    );

    // 3) Spatial prepositions: "在 + [A] + 中/里/内/上/下" -> "ở trong/bên trong/trên/dưới [A]"
    //    (guard against trailing 的 which belongs to an attributive modifier like 在学校里的老师)
    cur = cur.replace(
      new RegExp(`在([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s在的了把将被]{1,10})(中|里|内|上|下)(?!的|午|面|边|游|学|课|班|线)`, "g"),
      (m, place, dir, offset) => {
        if (isProtected(cur, offset) || isProtected(cur, offset + 1 + place.length)) return m;
        const prep = SPATIAL_SUFFIX_MAP[dir] || "trong";
        return `\u0001ở ${prep} ${trChunk(place)}\u0002`;
      }
    );

    // 4) Modal/question & emphatic smooth rules
    cur = cur.replace(
      new RegExp(`能不能别([^${PUNCT_BARRIER}\\s]{1,18})`, "g"),
      (_m, arg) => `\u0001đừng ${trChunk(arg)} được không\u0002`
    );
    cur = cur.replace(
      new RegExp(`能不能([^${PUNCT_BARRIER}\\s]{1,18})`, "g"),
      (_m, arg) => `\u0001có thể ${trChunk(arg)} không\u0002`
    );
    cur = cur.replace(
      new RegExp(`连([^${PUNCT_BARRIER}]{1,42})都`, "g"),
      (m, arg) => {
        if (arg.length > 36 && !arg.includes("\u0001")) return m;
        return `\u0001ngay cả ${trChunk(arg)} cũng\u0002`;
      }
    );

    // 5) Conditional clause suffix "...的话" -> "... thì" (guard against "说话/听他的话")
    cur = cur.replace(
      new RegExp(`([^${PUNCT_BARRIER}]{2,32})的话(?=[,，。！？；;!?]|$)`, "g"),
      (m, clause, offset) => {
        if (/(?:说|讲|谈|聊|问|回|听|信|传|废|空|假|真|实|大|套|玩笑)$/.test(clause)) {
          return m;
        }
        if (/^听.{0,4}的$/.test(clause) || (/^(?:这|那|他|她|它|我|你|谁)的$/.test(clause) && /听/.test(cur.slice(0, offset)))) {
          return m;
        }
        return `\u0001${trChunk(clause)} thì\u0002`;
      }
    );

    // 6) Thuần Việt temporal / comparative smoothers
    if (thuanVietMode) {
      cur = cur.replace(
        new RegExp(`一边([^${SENTINEL_BARRIER}${PUNCT_BARRIER}]{1,14})一边([^${SENTINEL_BARRIER}${PUNCT_BARRIER}]{1,14})`, "g"),
        (_m, a, b) => `\u0001vừa ${trChunk(a)} vừa ${trChunk(b)}\u0002`
      );
      cur = cur.replace(
        new RegExp(`越来越([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的了着过]{1,4})`, "g"),
        (_m, adj) => `\u0001ngày càng ${trChunk(adj)}\u0002`
      );
      cur = cur.replace(
        new RegExp(`([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s]{1,8})的时候`, "g"),
        (_m, act) => `\u0001lúc ${trChunk(act)}\u0002`
      );

      // 7) Disposal construction: `把/将 + [O] + [V]` -> `đem [O] [V]`
      //    (keeps clean Vietnamese word order without breaking idiomatic phrases like 把柄/将军)
      cur = cur.replace(
        new RegExp(`(?:把|将)([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的了把将被让给]{1,6})([放拿打杀关开送扔递收带吃喝写看烧拆洗救藏拔推拉]{1,2}(?:出来|进来|上去|下去|回来|过去|过来|起来|上|下|掉|完|好|开|闭|走|破|碎)?)`, "g"),
        (m, obj, verb, offset) => {
          if (isProtected(cur, offset)) return m;
          if (/^(?:柄|握|关|戏|守|军|来|领|士|相|近)$/.test(obj)) return m;
          const vTr = trTokens(verb);
          const oTr = trChunk(obj);
          // Natural Vietnamese verb-object-result order for common short verbs (e.g. 把门关上 -> đóng cửa lại)
          const cleanVerb = verb.replace(/(出来|进来|上去|下去|回来|过去|过来|起来|上|下|掉|完|好|开|闭|走|破|碎)$/, "");
          if (cleanVerb && cleanVerb !== verb && /^[关开拿放拔带扔递送推拉洗]/.test(cleanVerb)) {
            const tailMap = {
              "出来": "ra",
              "进来": "vào",
              "上去": "lên",
              "下去": "xuống",
              "回来": "về",
              "过去": "qua",
              "过来": "lại",
              "起来": "lên",
              "上": cleanVerb === "关" ? "lại" : "lên",
              "下": "xuống",
              "掉": "đi",
              "完": "xong",
              "好": "xong",
              "开": "ra",
              "闭": "lại",
              "走": "đi",
              "破": "vỡ",
              "碎": "nát"
            };
            const suffix = verb.slice(cleanVerb.length);
            const tailVi = tailMap[suffix] || "";
            return `\u0001${trTokens(cleanVerb)} ${oTr}${tailVi ? " " + tailVi : ""}\u0002`;
          }
          return `\u0001đem ${oTr} ${vTr}\u0002`;
        }
      );

      // 8) Passive construction: `被 + [Agent] + [V]` -> `bị/được [Agent] [V]`
      cur = cur.replace(
        new RegExp(`被([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的了把将被]{1,6})([\\u4e00-\\u9fff]{1,3})`, "g"),
        (m, agent, verb, offset) => {
          if (isProtected(cur, offset)) return m;
          if (/^(?:子|褥|套|窝|单|面|告|动|迫)$/.test(agent)) return m;
          const aux = POSITIVE_PASSIVE_VERBS.test(verb) ? "được" : "bị";
          return `\u0001${aux} ${trChunk(agent)} ${trTokens(verb)}\u0002`;
        }
      );
    }

    // 9) Attributive inversion with `的`:
    //    `[Modifier / Pronoun / LockedName] + 的 + [HeadNoun]` -> `[HeadNoun] (của/mà) [Modifier]`
    //    Apply ONLY in thuanVietMode for adjectives/clauses, and for locked names/pronouns in both modes!
    const deRegex = new RegExp(
      `((?:\\u0001[^\\u0002]+\\u0002)|[^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的和与及把将被让给从在往向都也就却只还]{1,5})的([^${SENTINEL_BARRIER}${PUNCT_BARRIER}\\s的了着过吗呢吧啊呀都也就却只还已未曾没不很太真把将被让给从在往向]{1,3})`,
      "g"
    );

    cur = cur.replace(deRegex, (m, rawMod, rawNoun, offset) => {
      if (!rawMod || !rawNoun) return m;
      if (isProtected(cur, offset + rawMod.length)) return m;
      if (NOT_HEAD_NOUN_RE.test(rawNoun)) return m;
      // Do not invert if rawNoun starts with common verb/adjective predicate after 的 (e.g. "是真的吗")
      if (/^(?:是|有|不|没|很|太|真|会|能|要|说|道|问|笑|哭|走|来|去)/.test(rawNoun)) return m;

      // Case A: Pronoun possessive (`我的剑` -> `kiếm của tôi/ta`)
      if (Object.prototype.hasOwnProperty.call(pronounMap, rawMod)) {
        // In novel mode let VietPhrase smooth phrases like "我的" work naturally unless head noun is short
        if (!thuanVietMode) return m;
        const nounVi = trTokens(rawNoun);
        return `\u0001${nounVi} của ${pronounMap[rawMod]}\u0002`;
      }

      // Case B: Locked proper name possessive (`\u0001Lâm Phong\u0002的剑` -> `kiếm của Lâm Phong`)
      if (rawMod.startsWith("\u0001") && rawMod.endsWith("\u0002")) {
        const inner = rawMod.slice(1, -1);
        const nounVi = trTokens(rawNoun);
        return `\u0001${nounVi} của ${inner}\u0002`;
      }

      // Remaining inversions apply strictly in Thuần Việt mode so Novel mode retains classic VietPhrase style
      if (!thuanVietMode) return m;

      // Avoid mangling modifiers that are longer phrases ending in prepositions or numbers
      if (/[零一二两三四五六七八九十百千万0-9]$/.test(rawMod)) return m;

      const modVi = trTokens(rawMod);
      const nounVi = trTokens(rawNoun);
      if (!modVi || !nounVi) return m;

      // Case C: Adjective modifier (`白色的云` -> `mây trắng`, `冰冷的目光` -> `ánh mắt lạnh lẽo`)
      if (ADJECTIVE_CUE_RE.test(rawMod)) {
        return `\u0001${nounVi} ${modVi}\u0002`;
      }

      // Case D: Verb/clause modifier (`他写的书` -> `sách mà anh ấy viết`)
      if (VERB_CLAUSE_CUE_RE.test(rawMod)) {
        return `\u0001${nounVi} mà ${modVi}\u0002`;
      }

      // Case E: Short noun-noun possessive/attributive (`师兄的剑` -> `kiếm của sư huynh`, `宗门的长老` -> `trưởng lão của tông môn`)
      if (rawMod.length <= 3 && rawNoun.length <= 2) {
        return `\u0001${nounVi} của ${modVi}\u0002`;
      }

      return m;
    });

    return cur;
  }

  return {
    parseLuatNhanRules,
    applyLuatNhan,
    applyGrammarInversions,
    SPATIAL_SUFFIX_MAP,
    PRONOUN_POSSESSIVE_TV,
    PRONOUN_POSSESSIVE_NOVEL
  };
});
