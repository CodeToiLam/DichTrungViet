/* VietLens 2.0 — Offline Multi-Language Translation Engine
 * Priority order:
 *   1. Chinese (zh) — Primary: Full VietPhrase + Names + LuatNhan + HanViet + T2S
 *   2. Japanese (ja) — Secondary: JaVi Dict + Deconjugator + Intl.Segmenter + Shinjitai HanViet + Katakana + Grammar Rules
 *   3. English (en) — Tertiary/Basic: EnVi Dict + Contractions + Lemmatizer + Phrasal/Syntax Rules
 *
 * Works 100% offline in Chrome Extension Service Worker and Node.js tests.
 */
(function (root, factory) {
  const exportsObj = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensMultiLang = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const vpMod =
    (root && root.VietLensVietPhrase) ||
    (typeof require === "function" ? require("./vietphrase-engine.js") : null);

  if (!vpMod) {
    throw new Error("VietPhraseEngine must be loaded before multi-lang-engine.js");
  }

  const sfxMod =
    (root && root.VietLensSfxNormalizer) ||
    (typeof require === "function"
      ? (() => {
          try {
            return require("./engine/sfx-normalizer.js");
          } catch {
            return null;
          }
        })()
      : null);

  const {
    VietPhraseEngine,
    containsHanzi,
    isChineseText,
    isHanziCode,
    isLikelyJapaneseText,
    preprocessChineseOcrText,
    postProcessVietnamese,
    parseChineseNumber,
    resolveThuanVietMode,
    readGzipText
  } = vpMod;

  const THUAN_VIET_JA_PRONOUNS = new Map([
    ["私", "tôi"],
    ["わたし", "tôi"],
    ["あたし", "mình"],
    ["僕", "tớ"],
    ["ぼく", "tớ"],
    ["俺", "tôi"],
    ["おれ", "tôi"],
    ["あなた", "bạn"],
    ["あんた", "cậu"],
    ["君", "cậu"],
    ["きみ", "cậu"],
    ["お前", "cậu"],
    ["彼", "anh ấy"],
    ["彼女", "cô ấy"],
    ["我々", "chúng tôi"]
  ]);

  const KANA_RE = /[\u3040-\u30ff]/;
  const HIRAGANA_RE = /[\u3040-\u309f]/;
  const KATAKANA_RE = /[\u30a0-\u30ff]/;
  const HANGUL_RE = /[\uac00-\ud7af]/;
  const LATIN_WORD_RE = /[A-Za-z]{2,}/;
  const VIETNAMESE_CHAR_RE = /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;

  // Japanese Shinjitai -> Traditional/Simplified Hanzi mapping for accurate Hán-Việt fallback
  const SHINJITAI_MAP = {
    "戦": "战", "桜": "樱", "壊": "坏", "駅": "驿", "売": "卖", "読": "读",
    "剣": "剑", "気": "气", "悪": "恶", "黒": "黑", "転": "转", "竜": "龙",
    "国": "国", "学": "学", "関": "关", "観": "观", "帰": "归", "広": "广",
    "鉄": "铁", "変": "变", "経": "经", "応": "应", "価": "价", "円": "圆",
    "図": "图", "声": "声", "静": "静", "続": "续", "対": "对", "伝": "传",
    "点": "点", "灯": "灯", "当": "当", "闘": "斗", "独": "独", "届": "届",
    "脳": "脑", "悩": "恼", "廃": "废", "拝": "拜", "麦": "麦", "発": "发",
    "髪": "发", "抜": "拔", "秘": "秘", "払": "拂", "並": "并", "辺": "边",
    "宝": "宝", "豊": "丰", "万": "万", "満": "满", "黙": "默", "薬": "药",
    "訳": "译", "揺": "摇", "様": "样", "来": "来", "頼": "赖", "乱": "乱",
    "覧": "览", "両": "两", "猟": "猎", "緑": "绿", "隣": "邻", "涙": "泪",
    "励": "励", "礼": "礼", "霊": "灵", "齢": "龄", "歴": "历", "恋": "恋",
    "錬": "炼", "炉": "炉", "労": "劳", "楼": "楼", "湾": "湾", "写": "写",
    "釈": "释", "従": "从", "獣": "兽", "処": "处", "称": "称", "乗": "乘",
    "剰": "剩", "壌": "壤", "嬢": "娘", "条": "条", "浄": "净", "状": "状",
    "畳": "叠", "触": "触", "寝": "寝", "尽": "尽", "粋": "粹", "酔": "醉",
    "随": "随", "髄": "髓", "数": "数", "枢": "枢", "瀬": "濑", "斉": "齐",
    "窃": "窃", "摂": "摄", "専": "专", "浅": "浅", "潜": "潜", "繊": "纤",
    "践": "践", "銭": "钱", "禅": "禅", "総": "总", "騒": "骚", "増": "增",
    "臓": "脏", "蔵": "藏", "属": "属", "堕": "堕", "体": "体", "帯": "带",
    "滞": "滞", "滝": "泷", "択": "择", "沢": "泽", "単": "单", "担": "担",
    "胆": "胆", "団": "团", "弾": "弹", "断": "断", "遅": "迟", "昼": "昼",
    "虫": "虫", "鋳": "铸", "庁": "厅", "聴": "听", "鎮": "镇", "党": "党",
    "盗": "盗", "顔": "颜", "県": "县", "検": "检", "権": "权", "献": "献",
    "厳": "严", "号": "号", "済": "济", "歳": "岁", "斎": "斋", "雑": "杂",
    "参": "参", "惨": "惨", "賛": "赞", "辞": "辞", "実": "实", "画": "画",
    "会": "会", "楽": "乐", "偽": "伪", "犠": "牺", "旧": "旧", "拠": "据",
    "挙": "举", "駆": "驱", "医": "医", "塩": "盐", "奥": "奥", "穏": "稳",
    "圧": "压", "囲": "围", "仏": "佛", "仮": "假", "栄": "荣", "営": "营",
    "衛": "卫", "絵": "绘", "拡": "扩", "覚": "觉", "歓": "欢", "勧": "劝",
    "漢": "汉", "陥": "陷", "気": "气", "偽": "伪", "戯": "戏", "義": "义",
    "芸": "艺", "撃": "击", "欠": "欠", "研": "研", "皇": "皇", "紅": "红",
    "荒": "荒", "講": "讲", "鉱": "矿", "砕": "碎", "残": "残", "糸": "丝",
    "歯": "齿", "児": "儿", "湿": "湿", "捨": "舍", "寿": "寿", "渋": "涩",
    "宿": "宿", "緒": "绪", "証": "证", "奨": "奖", "焼": "烧", "乗": "乘",
    "譲": "让", "醸": "酿", "嘱": "嘱", "慎": "慎", "真": "真", "図": "图",
    "粋": "粹", "裾": "裾", "声": "声", "晴": "晴", "精": "精", "聖": "圣",
    "斉": "齐", "節": "节", "専": "专", "戦": "战", "繊": "纤", "禅": "禅",
    "双": "双", "壮": "壮", "荘": "庄", "捜": "搜", "挿": "插", "装": "装",
    "争": "争", "即": "即", "台": "台", "滝": "泷", "択": "择", "沢": "泽",
    "達": "达", "単": "单", "嘆": "叹", "団": "团", "弾": "弹", "断": "断",
    "痴": "痴", "遅": "迟", "昼": "昼", "鋳": "铸", "著": "著", "庁": "厅",
    "聴": "听", "鎮": "镇", "転": "转", "点": "点", "伝": "传", "都": "都",
    "党": "党", "盗": "盗", "灯": "灯", "当": "当", "闘": "斗", "徳": "德",
    "独": "独", "読": "读", "届": "届", "難": "难", "弐": "贰", "脳": "脑",
    "悩": "恼", "覇": "霸", "廃": "废", "拝": "拜", "売": "卖", "梅": "梅",
    "麦": "麦", "発": "发", "髪": "发", "抜": "拔", "繁": "繁", "晩": "晚",
    "蛮": "蛮", "秘": "秘", "浜": "滨", "瓶": "瓶", "付": "付", "浮": "浮",
    "仏": "佛", "払": "拂", "並": "并", "変": "变", "辺": "边", "弁": "辩",
    "舗": "铺", "歩": "步", "穂": "穗", "宝": "宝", "褒": "褒", "豊": "丰",
    "没": "没", "翻": "翻", "毎": "每", "万": "万", "満": "满", "黙": "默",
    "薬": "药", "訳": "译", "予": "予", "余": "余", "与": "与", "揺": "摇",
    "様": "样", "謡": "谣", "来": "来", "頼": "赖", "乱": "乱", "覧": "览",
    "略": "略", "竜": "龙", "両": "两", "猟": "猎", "緑": "绿", "隣": "邻",
    "涙": "泪", "励": "励", "礼": "礼", "霊": "灵", "齢": "龄", "歴": "历",
    "恋": "恋", "練": "练", "錬": "炼", "炉": "炉", "労": "劳", "楼": "楼",
    "禄": "禄", "湾": "湾"
  };

  // Katakana -> Romaji mapping table for readable loanword/SFX fallback
  const KATAKANA_DIGRAPHS = {
    "キャ": "kya", "キュ": "kyu", "キョ": "kyo",
    "シャ": "sha", "シュ": "shu", "ショ": "sho",
    "チャ": "cha", "チュ": "chu", "チョ": "cho",
    "ニャ": "nya", "ニュ": "nyu", "ニョ": "nyo",
    "ヒャ": "hya", "ヒュ": "hyu", "ヒョ": "hyo",
    "ミャ": "mya", "ミュ": "myu", "ミョ": "myo",
    "リャ": "rya", "リュ": "ryu", "リョ": "ryo",
    "ギャ": "gya", "ギュ": "gyu", "ギョ": "gyo",
    "ジャ": "ja", "ジュ": "ju", "ジョ": "jo",
    "ビャ": "bya", "ビュ": "byu", "ビョ": "byo",
    "ピャ": "pya", "ピュ": "pyu", "ピョ": "pyo",
    "ファ": "fa", "フィ": "fi", "フェ": "fe", "フォ": "fo",
    "ティ": "ti", "ディ": "di", "デュ": "dyu",
    "ウィ": "wi", "ウェ": "we", "ウォ": "wo",
    "ヴァ": "va", "ヴィ": "vi", "ヴ": "vu", "ヴェ": "ve", "ヴォ": "vo",
    "シェ": "she", "ジェ": "je", "チェ": "che", "ツァ": "tsa"
  };

  const KATAKANA_MONO = {
    "ア": "a", "イ": "i", "ウ": "u", "エ": "e", "オ": "o",
    "ァ": "a", "ィ": "i", "ゥ": "u", "ェ": "e", "ォ": "o",
    "カ": "ka", "キ": "ki", "ク": "ku", "ケ": "ke", "コ": "ko",
    "サ": "sa", "シ": "shi", "ス": "su", "セ": "se", "ソ": "so",
    "タ": "ta", "チ": "chi", "ツ": "tsu", "テ": "te", "ト": "to",
    "ナ": "na", "ニ": "ni", "ヌ": "nu", "ネ": "ne", "ノ": "no",
    "ハ": "ha", "ヒ": "hi", "フ": "fu", "ヘ": "he", "ホ": "ho",
    "マ": "ma", "ミ": "mi", "ム": "mu", "メ": "me", "モ": "mo",
    "ヤ": "ya", "ユ": "yu", "ヨ": "yo",
    "ャ": "ya", "ュ": "yu", "ョ": "yo",
    "ラ": "ra", "リ": "ri", "ル": "ru", "レ": "re", "ロ": "ro",
    "ワ": "wa", "ヲ": "wo", "ン": "n",
    "ガ": "ga", "ギ": "gi", "グ": "gu", "ゲ": "ge", "ゴ": "go",
    "ザ": "za", "ジ": "ji", "ズ": "zu", "ゼ": "ze", "ゾ": "zo",
    "ダ": "da", "ヂ": "ji", "ヅ": "zu", "デ": "de", "ド": "do",
    "バ": "ba", "ビ": "bi", "ブ": "bu", "ベ": "be", "ボ": "bo",
    "パ": "pa", "ピ": "pi", "プ": "pu", "ペ": "pe", "ポ": "po",
    "・": " "
  };

  function katakanaToRomaji(str) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === "ッ" && i + 1 < str.length) {
        const nextTwo = str.slice(i + 1, i + 3);
        const nextRom = KATAKANA_DIGRAPHS[nextTwo] || KATAKANA_MONO[str[i + 1]] || "";
        if (nextRom) {
          out += nextRom[0];
          continue;
        }
      }
      if (ch === "ー") {
        if (out.length > 0 && /[aeiou]/.test(out[out.length - 1])) {
          out += out[out.length - 1];
        }
        continue;
      }
      if (i + 1 < str.length) {
        const pair = str[i] + str[i + 1];
        if (KATAKANA_DIGRAPHS[pair]) {
          out += KATAKANA_DIGRAPHS[pair];
          i++;
          continue;
        }
      }
      if (KATAKANA_MONO[ch] !== undefined) {
        out += KATAKANA_MONO[ch];
      } else {
        out += ch;
      }
    }
    return out;
  }

  /**
   * Priority language detection:
   *   1. Chinese (zh) — Hanzi without Kana/Hangul
   *   2. Japanese (ja) — Contains Hiragana/Katakana
   *   3. English (en) — Latin words without Vietnamese diacritics
   */
  function detectLanguage(text, preferredLang, options) {
    const s = String(text || "").trim();
    if (!s) return "other";

    if (isLikelyJapaneseText(s, options)) return "ja";
    if (HANGUL_RE.test(s)) return "other";
    if (isChineseText(s, options)) {
      // If user explicitly forced Japanese on an all-Kanji Japanese title/heading, respect "ja"
      if (preferredLang === "ja") return "ja";
      return "zh";
    }
    if (LATIN_WORD_RE.test(s) && !VIETNAMESE_CHAR_RE.test(s)) {
      return "en";
    }
    if (preferredLang && preferredLang !== "auto") {
      return preferredLang;
    }
    return "other";
  }

  // =========================================================================
  // JAPANESE OFFLINE ENGINE (Priority 2: Secondary Language)
  // =========================================================================

  const JA_PARTICLES = new Map([
    ["は", ""],
    ["が", ""],
    ["を", ""],
    ["に", "vào"],
    ["へ", "tới"],
    ["で", "bằng"],
    ["と", "và"],
    ["や", "và"],
    ["も", "cũng"],
    ["から", "từ"],
    ["まで", "đến"],
    ["より", "hơn"],
    ["の", "của"],
    ["ね", "nhỉ"],
    ["よ", "đấy"],
    ["な", "nhỉ"],
    ["ぞ", "đấy"],
    ["ぜ", "nào"],
    ["わ", "đấy"],
    ["か", "?"],
    ["かな", "không biết chừng?"],
    ["のか", "sao?"],
    ["けど", "nhưng"],
    ["けれど", "nhưng"],
    ["のに", "thế mà"],
    ["ので", "vì"],
    ["ため", "nên"],
    ["って", "rằng"],
    ["だけ", "chỉ"],
    ["しか", "chỉ"],
    ["ばかり", "toàn là"],
    ["ほど", "đến mức"],
    ["くらい", "khoảng"],
    ["ぐらい", "khoảng"],
    ["って", "là"],
    ["やしなぁ", "mà nhỉ"],
    ["やし", "mà"],
    ["こと", "chuyện"],
    ["はず", "chắc chắn"],
    ["らしい", "hình như"],
    ["もん", "mà"],
    ["やん", "đấy thôi"],
    ["やろ", "chắc vậy"],
    ["へん", "không"]
  ]);

  const JA_DEMONSTRATIVES = new Map([
    ["この", "này"],
    ["その", "đó"],
    ["あの", "kia"],
    ["どの", "nào"]
  ]);

  const JA_MANGA_CORE_MAP = new Map([
    ["こいつ", "tên này"],
    ["そいつ", "tên đó"],
    ["あいつ", "tên kia"],
    ["どいつ", "tên nào"],
    ["お前", "ngươi"],
    ["おまえ", "ngươi"],
    ["貴様", "ngươi"],
    ["てめえ", "mày"],
    ["俺", "ta"],
    ["おれ", "ta"],
    ["僕", "tôi"],
    ["ぼく", "tôi"],
    ["あたし", "tôi"],
    ["わし", "ta"],
    ["みんな", "mọi người"],
    ["皆", "mọi người"],
    ["まず", "trước hết"],
    ["まずは", "trước tiên"],
    ["なら", "nếu vậy"],
    ["ならば", "nếu thế thì"],
    ["しかし", "nhưng"],
    ["だが", "nhưng mà"],
    ["でも", "nhưng"],
    ["だって", "tại vì"],
    ["それに", "hơn nữa"],
    ["しかも", "lại còn"],
    ["つまり", "nghĩa là"],
    ["さえ", "thậm chí"],
    ["すら", "ngay cả"],
    ["まだ", "vẫn"],
    ["もう", "đã"],
    ["ずっと", "suốt"],
    ["もっと", "hơn nữa"],
    ["少し", "một chút"],
    ["ちょっと", "chút"],
    ["ちゃんと", "đàng hoàng"],
    ["しっかり", "thật kỹ"],
    ["わざと", "cố tình"],
    ["どうせ", "đằng nào cũng"],
    ["せめて", "ít nhất"],
    ["せっかく", "cất công"],
    ["とにかく", "dù sao thì"],
    ["とりあえず", "tạm thời"],
    ["まさか", "không lẽ"],
    ["やはり", "quả nhiên"],
    ["やっぱり", "quả nhiên"],
    ["本当", "thật"],
    ["ほんと", "thật"],
    ["嘘", "nói dối"],
    ["うそ", "không đời nào"],
    ["そうか", "vậy sao"],
    ["なるほど", "ra vậy"],
    ["残念", "tiếc thật"],
    ["大変", "nguy rồi"],
    ["無理", "không thể"],
    ["絶対", "tuyệt đối"],
    ["今", "bây giờ"],
    ["いま", "bây giờ"],
    ["さっき", "lúc nãy"],
    ["踏む", "giẫm"],
    ["離す", "buông ra"],
    ["吐く", "khai ra"],
    ["見ろ", "xem đi"],
    ["見て", "nhìn đi"],
    ["待て", "đứng lại"],
    ["待って", "đợi đã"],
    ["やめろ", "dừng lại"],
    ["やめて", "dừng lại"],
    ["動くな", "đứng yên"],
    ["黙れ", "im đi"],
    ["馬鹿", "đồ ngốc"],
    ["バカ", "đồ ngốc"],
    ["アホ", "đồ ngốc"],
    ["くそ", "chết tiệt"],
    ["ちくしょう", "khốn kiếp"],
    ["おい", "này"],
    ["ねえ", "này"],
    ["あっ", "á"],
    ["あぁ", "a..."],
    ["んっ", "ư..."],
    ["っっ", "hự!"],
    ["くっ", "hừ"],
    ["ぐっ", "khự"],
    ["まあ", "chà"],
    ["まぁ", "chà"],
    ["なぁ", "nhỉ"],
    ["なあ", "nhỉ"],
    ["わぁ", "đấy"],
    ["わあ", "đấy"],
    ["ウチ", "tiệm tôi"],
    ["サービス", "khuyến mãi"],
    ["アドバイス", "lời khuyên"],
    ["お客さん", "quý khách"],
    ["お得意さん", "khách quen"],
    ["お代", "tiền công"],
    ["代わり", "đổi lại"],
    ["ほんま", "thật sự"],
    ["さき", "lúc nãy"],
    ["オイル", "dầu"],
    ["塗りこむ", "bôi thấm"],
    ["塗り込む", "bôi thấm"],
    ["こむ", "vào"],
    ["込む", "vào"],
    ["全裸", "khỏa thân"],
    ["拘束台", "giường trói"],
    ["拘束", "trói chặt"],
    ["固定する", "cố định"],
    ["固定", "cố định"],
    ["足の裏", "lòng bàn chân"],
    ["痒み剤", "thuốc gây ngứa"],
    ["自白する", "thú nhận"],
    ["自白", "thú nhận"],
    ["放置", "bỏ mặc"],
    ["徹底的", "triệt để"],
    ["甘々", "ngọt ngào"],
    ["時折", "thỉnh thoảng"],
    ["混ぜる", "trộn lẫn"],
    ["錯乱", "rối loạn"],
    ["思考", "tư duy"],
    ["促す", "thúc giục"],
    ["あし", "tôi"],
    ["どーぞ", "xin mời"],
    ["どうぞ", "xin mời"],
    ["好きに", "tùy thích"],
    ["ふふ", "hì hì"],
    ["ふふっ", "hì hì"],
    ["フフ", "hì hì"],
    ["フフッ", "hì hì"],
    ["使用", "sử dụng"],
    ["完全", "hoàn toàn"],
    ["完璧", "hoàn hảo"],
    ["素手厳禁", "cấm chạm tay trần"],
    ["素手", "tay trần"],
    ["厳禁", "nghiêm cấm"],
    ["かゆみ", "ngứa ngáy"],
    ["感度上昇", "tăng độ nhạy cảm"],
    ["感度", "độ nhạy"],
    ["上昇", "tăng cao"],
    ["超強力", "siêu mạnh"],
    ["強力", "cực mạnh"],
    ["媚薬粘液", "chất nhờn kích dục"],
    ["粘液", "chất nhờn"],
    ["にゅる", "nhầy nhụa"],
    ["ヒュッ", "Vút!"]
  ]);

  const JA_PUNCT_MAP = new Map([
    ["、", ", "], ["。", ". "], ["！", "! "], ["？", "? "],
    ["「", '"'], ["」", '"'], ["『", '"'], ["』", '"'],
    ["（", " ("], ["）", ") "], ["【", "["], ["】", "] "],
    ["…", "…"], ["・", " · "], ["〜", "~"], ["～", "~"]
  ]);

  const JA_HONORIFIC_SUFFIXES = [
    ["さん", ""],
    ["くん", ""],
    ["君", ""],
    ["ちゃん", "-chan"],
    ["さま", "đại nhân"],
    ["様", "đại nhân"],
    ["せんせい", "tiên sinh"],
    ["先生", "tiên sinh"],
    ["せんぱい", "tiền bối"],
    ["先輩", "tiền bối"],
    ["どの", "các hạ"],
    ["殿", "các hạ"]
  ];

  // Godan verb stem ending map for deconjugation
  const GODAN_I_TO_U = {
    "い": "う", "き": "く", "ぎ": "ぐ", "し": "す",
    "ち": "つ", "に": "ぬ", "び": "ぶ", "み": "む", "り": "る"
  };
  const GODAN_A_TO_U = {
    "わ": "う", "か": "く", "が": "ぐ", "さ": "す",
    "た": "つ", "な": "ぬ", "ば": "ぶ", "ま": "む", "ら": "る"
  };
  const GODAN_E_TO_U = {
    "え": "う", "け": "く", "げ": "ぐ", "せ": "す",
    "て": "つ", "ね": "ぬ", "べ": "ぶ", "め": "む", "れ": "る"
  };

  class JapaneseOfflineEngine {
    constructor(vpEngine) {
      this._vpEngine = vpEngine;
      this._dict = new Map();
      this._maxLen = 1;
      this._loaded = false;
      this._segmenter =
        typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
          ? new Intl.Segmenter("ja", { granularity: "word" })
          : null;
    }

    get stats() {
      return { loaded: this._loaded, count: this._dict.size };
    }

    loadFromText(tsvText, extTsvText) {
      this._dict.clear();
      this._maxLen = 1;
      const loadOne = (raw) => {
        if (!raw) return;
        const lines = raw.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const tab = line.indexOf("\t");
          if (tab <= 0) continue;
          const k = line.slice(0, tab).trim();
          const v = line.slice(tab + 1).trim();
          if (!k || !v) continue;
          if (!this._dict.has(k)) {
            this._dict.set(k, v);
            if (k.length > this._maxLen) this._maxLen = k.length;
          }
        }
      };
      loadOne(extTsvText);
      loadOne(tsvText);
      this._loaded = this._dict.size > 0;
    }

    _lookupDict(term, glossMap) {
      if (!term) return null;
      if (glossMap && glossMap.has(term)) return glossMap.get(term);
      // Never map isolated single Hiragana chars (e.g. "ち", "め", "て") to random Kanji nouns ("máu", "mắt")
      if (term.length === 1 && HIRAGANA_RE.test(term)) {
        return JA_MANGA_CORE_MAP.has(term) ? JA_MANGA_CORE_MAP.get(term) : null;
      }
      if (this._dict.has(term)) return this._dict.get(term);
      if (JA_MANGA_CORE_MAP.has(term)) return JA_MANGA_CORE_MAP.get(term);
      return null;
    }

    _kanjiCompoundToHanViet(str) {
      if (!str || !containsHanzi(str)) return null;
      // First check if Chinese VietPhrase knows the compound (via Shinjitai normalization)
      let mapped = "";
      for (let i = 0; i < str.length; i++) {
        mapped += SHINJITAI_MAP[str[i]] || str[i];
      }
      if (this._vpEngine && this._vpEngine._loaded) {
        if (this._vpEngine._namesOverride && this._vpEngine._namesOverride.has(mapped)) {
          return this._vpEngine._namesOverride.get(mapped);
        }
        if (this._vpEngine._names.has(mapped)) return this._vpEngine._names.get(mapped);
        if (this._vpEngine._vpSmooth && this._vpEngine._vpSmooth.has(mapped)) {
          return this._vpEngine._vpSmooth.get(mapped);
        }
        if (this._vpEngine._vietPhrase.has(mapped)) return this._vpEngine._vietPhrase.get(mapped);
      }

      const hvParts = [];
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const norm = SHINJITAI_MAP[ch] || ch;
        const hv =
          (this._vpEngine &&
            (this._vpEngine.getHanVietChar(ch) || this._vpEngine.getHanVietChar(norm))) ||
          null;
        if (hv) {
          hvParts.push(hv);
        } else if (isHanziCode(ch.charCodeAt(0))) {
          return null;
        } else {
          hvParts.push(ch);
        }
      }
      return hvParts.length > 0 ? hvParts.join(" ") : null;
    }

    _deconjugateAndLookup(word, glossMap) {
      const direct = this._lookupDict(word, glossMap);
      if (direct) return { meaning: direct, prefix: "", suffix: "" };

      // Suffix transformation rules: [regex, replacementSuffixes, prefixHint, suffixHint]
      const rules = [
        [/ませんでした$/, ["", "る"], "đã không ", ""],
        [/ました$/, ["", "る"], "đã ", ""],
        [/ません$/, ["", "る"], "không ", ""],
        [/ます$/, ["", "る"], "", ""],
        [/たくない$/, ["", "る"], "không muốn ", ""],
        [/たい$/, ["", "る"], "muốn ", ""],
        [/てしまう$/, ["", "る"], "", " mất"],
        [/てしまった$/, ["", "る"], "đã ", " mất rồi"],
        [/ちゃう$/, ["", "る"], "", " mất"],
        [/ちゃった$/, ["", "る"], "đã ", " mất rồi"],
        [/っている$/, ["う", "つ", "る"], "đang ", ""],
        [/ってる$/, ["う", "つ", "る"], "đang ", ""],
        [/いてる$/, ["く"], "đang ", ""],
        [/いでる$/, ["ぐ"], "đang ", ""],
        [/んでる$/, ["む", "ぶ", "ぬ"], "đang ", ""],
        [/してる$/, ["す"], "đang ", ""],
        [/ている$/, ["", "る"], "đang ", ""],
        [/てる$/, ["", "る"], "đang ", ""],
        [/ていた$/, ["", "る"], "đã đang ", ""],
        [/てた$/, ["", "る"], "đã đang ", ""],
        [/って$/, ["う", "つ", "る"], "", ""],
        [/て$/, ["", "る"], "", ""],
        [/で$/, ["", "る"], "", ""],
        [/なかった$/, ["", "る"], "đã không ", ""],
        [/ない$/, ["", "る"], "không ", ""],
        [/た$/, ["", "る"], "đã ", ""],
        [/だ$/, ["", "る"], "đã ", ""],
        [/られる$/, ["", "る"], "có thể ", ""],
        [/れる$/, ["", "る"], "bị ", ""],
        [/ろ$/, ["る"], "", " đi"],
        [/め$/, ["む"], "", " đi"],
        [/け$/, ["く"], "", " đi"],
        [/せ$/, ["す"], "", " đi"],
        [/すりゃ$/, ["する"], "nếu ", ""],
        [/すれば$/, ["する"], "nếu ", ""],
        [/くない$/, ["い"], "không ", ""],
        [/かった$/, ["い"], "đã ", ""],
        [/く$/, ["い"], "", ""]
      ];

      for (let r = 0; r < rules.length; r++) {
        const [re, replacements, prefixHint, suffixHint] = rules[r];
        if (!re.test(word)) continue;
        const stem = word.replace(re, "");
        if (!stem) continue;

        // Try direct stem + replacements
        for (const rep of replacements) {
          const cand = stem + rep;
          const hit = this._lookupDict(cand, glossMap);
          if (hit) return { meaning: hit, prefix: prefixHint, suffix: suffixHint };
        }

        // Try Godan stem mappings (e.g. 書き -> 書く, 書か -> 書く, 書け -> 書く)
        const last = stem[stem.length - 1];
        const baseHead = stem.slice(0, -1);
        for (const table of [GODAN_I_TO_U, GODAN_A_TO_U, GODAN_E_TO_U]) {
          if (table[last]) {
            const cand = baseHead + table[last];
            const hit = this._lookupDict(cand, glossMap);
            if (hit) return { meaning: hit, prefix: prefixHint, suffix: suffixHint };
          }
        }

        // Handle -tte / -tta / -nde / -nda / -ite / -ita stems
        if (/て$|た$/.test(word)) {
          for (const ending of ["う", "つ", "る", "く", "す"]) {
            const cand = stem + ending;
            const hit = this._lookupDict(cand, glossMap);
            if (hit) return { meaning: hit, prefix: prefixHint, suffix: suffixHint };
          }
        }
        if (/んで$|んだ$/.test(word)) {
          for (const ending of ["む", "ぶ", "ぬ"]) {
            const cand = stem + ending;
            const hit = this._lookupDict(cand, glossMap);
            if (hit) return { meaning: hit, prefix: prefixHint, suffix: suffixHint };
          }
        }
      }

      // Check honorific suffixes attached to Kanji/Kana names (e.g. 田中さん, 佐藤先生)
      for (const [suf, sufVi] of JA_HONORIFIC_SUFFIXES) {
        if (word.length > suf.length && word.endsWith(suf)) {
          const base = word.slice(0, -suf.length);
          const baseTr =
            this._lookupDict(base, glossMap) ||
            this._kanjiCompoundToHanViet(base) ||
            (KATAKANA_RE.test(base) ? katakanaToRomaji(base) : base);
          return { meaning: sufVi ? `${sufVi} ${baseTr}` : baseTr, prefix: "", suffix: "" };
        }
      }

      return null;
    }

    _preprocessPatterns(line) {
      let s = line;
      s = s.replace(/第([0-9一二三四五六七八九十百千万〇零]{1,10})(話|章|巻|回)/g, (_m, nRaw, unit) => {
        const n = parseChineseNumber(nRaw) || nRaw;
        const label = unit === "章" ? "Chương" : unit === "巻" ? "Tập" : unit === "回" ? "Hồi" : "Chap";
        return `\u0001${label} ${n}:\u0002`;
      });
      s = s.replace(/([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日/g, "\u0001ngày $3 tháng $2 năm $1\u0002");
      s = s.replace(/([0-9]{1,3})歳/g, "\u0001$1 tuổi\u0002");

      // Common manga conversational expressions, idioms & loanwords
      const mangaPhrases = [
        [/おおおお+ん[!！?？]*/g, "Ô ô ô!!"],
        [/ウチの商品/g, "hàng của tiệm tôi"],
        [/そういうの/g, "chuyện kiểu đó"],
        [/その代わり/g, "đổi lại"],
        [/やってません/g, "không làm đâu"],
        [/困ります(?:わぁ|わ)?/g, "khó xử quá"],
        [/試したい/g, "muốn thử"],
        [/っちゅーことで/g, "coi như thế đi"],
        [/はずんでもらいます/g, "phải trả hậu hĩnh đấy"],
        [/もらいます(?:よ|わ)?/g, "sẽ nhận lấy"],
        [/お得意さんやしなぁ/g, "vì là khách quen mà nhỉ"],
        [/甘々な責め/g, "sự trêu chọc ngọt ngào"],
        [/思考の錯乱/g, "rối loạn tư duy"],
        [/好きに(?:して|どうぞ|どーぞ)?/g, "tùy thích đi"],
        [/[ふフ]{2,}[っッ]?/g, "hì hì"],
        [/fufu[っッ]?/gi, "hì hì"],
        [/っちゅ[ーう]/g, "gọi là"],
        [/そう(?:よ|だよ)/g, "ừ đấy"],
        [/あっ+やあ+…*/g, "Á á..."],
        [/^(?:あ|あっ)[、,\s…]*$/g, "Á!"],
        [/^っっ+$/g, "Hự!"],
        [/どもっす/g, "chào ạ"],
        [/^(?:お|おお)[、,\s]+/g, "Ồ, "],
        [/せ[、,\s]+先生/g, "Th-thầy"],
        [/これを見ろ/g, "Nhìn cái này xem"],
        [/お前の足で踏め/g, "giẫm lên bằng chân của ngươi đi"],
        [/手を離して/g, "buông tay ra"],
        [/そうか[、,\s]*残念/g, "Vậy sao, tiếc thật"],
        [/ならまずは/g, "Nếu vậy trước tiên là"],
        [/くすぐり拷問/g, "tra tấn cù lét"],
        [/くすぐり/g, "cù lét"],
        [/拷問/g, "tra tấn"],
        [/実践/g, "thực chiến"],
        [/侮るな/g, "đừng coi thường"],
        [/れっきとした/g, "chính hiệu"],
        [/本来であれば/g, "Bình thường thì"],
        [/媚薬ローション/g, "lotion kích dục"],
        [/媚薬/g, "thuốc kích dục"],
        [/ローション/g, "lotion"],
        [/マニュアル/g, "sổ tay hướng dẫn"],
        [/シナリオ/g, "kịch bản"],
        [/スパイ役/g, "vai gián điệp"],
        [/スパイ/g, "gián điệp"],
        [/ちなみに/g, "nhân tiện"],
        [/手を抜くような真似はするなよ/g, "đừng có giả vờ nương tay đấy"],
        [/手を抜く/g, "nương tay"],
        [/フェザータッチ/g, "chạm lướt nhẹ"],
        [/ねちっこく/g, "dai dẳng"],
        [/しとんねん/g, "đang làm gì vậy"],
        [/あかんわ?/g, "không ổn rồi"],
        [/ほんまに?/g, "thật tình"],
        [/いけず/g, "xấu tính"],
        [/ふんっ+/g, "hừm"],
        [/ぶ厚っ+/g, "dày cộm"],
        [/どれどれ/g, "xem nào"],
        [/入っているからな/g, "có trong đó đấy"],
        [/しっかり(?:と)?/g, "thật kỹ"],
        [/頭に叩き込んでおけ/g, "hãy ghi nhớ thật kỹ vào đầu"],
        [/書いてある/g, "đã ghi sẵn"],
        [/用いるが/g, "sẽ dùng nhưng"],
        [/用いる/g, "dùng"],
        [/がゆえに/g, "vì quá mạnh"],
        [/ゆえに/g, "vì"],
        [/強力(?:が)?ゆえに/g, "vì quá mạnh"],
        [/扱い(?:が)?難しいため/g, "khó kiểm soát nên"],
        [/今回は?/g, "lần này"],
        [/未使用とする/g, "không dùng"],
        [/あるんすか/g, "có tác dụng không"],
        [/んすか/g, "phải không"],
        [/詳しくはこのマニュアルに/g, "Chi tiết đã ghi trong sổ tay hướng dẫn này"],
        [/詳しくは/g, "Chi tiết thì"],
        [/相手だからと言って/g, "vì đối thủ là tôi mà"],
        [/いいか[、,\s]*/g, "Nghe đây, "],
        [/せ[、,\s]+先生/g, "Th-thầy"],
        [/もちろん|当然だ/g, "Đương nhiên rồi"],
        [/どうだ/g, "thế nào"],
        [/素手厳禁/g, "Cấm chạm tay trần"],
        [/かゆみ・感度上昇/g, "Ngứa ngáy · Tăng độ nhạy cảm"],
        [/感度上昇/g, "tăng độ nhạy cảm"],
        [/かゆみ/g, "ngứa ngáy"],
        [/超強力/g, "Siêu mạnh"],
        [/媚薬粘液/g, "dịch nhầy kích dục"],
        [/粘液/g, "dịch nhầy"],
        [/厳禁/g, "nghiêm cấm"],
        [/上昇/g, "tăng cao"],
        [/感度/g, "độ nhạy cảm"],
        [/対象を全裸で拘束台に固定する/g, "Cố định đối tượng trong trạng thái khỏa thân lên bàn trói"],
        [/拘束台/g, "bàn trói"],
        [/全裸で/g, "trong trạng thái khỏa thân"],
        [/全裸/g, "khỏa thân"],
        [/対象/g, "đối tượng"],
        [/固定する/g, "cố định"],
        [/にゅる[〜~ー]*/g, "nhớp nháp"],
        [/ヒュッ+/g, "Vút"],
        [/おお{3,}ん/g, "Ô ô ô"],
        [/一時間経過/g, "một tiếng trôi qua"],
        [/経過/g, "trôi qua"],
        [/ゲロってもらえると(?:うれしい|嬉しい)(?:んだが|んですが|んだけど)?/g, "chịu nôn ra chút thông tin thì tôi vui lắm đấy"],
        [/ゲロ(?:っ)?/g, "nôn ra"],
        [/てもらえる|ってもらえる|もらえる/g, "được"],
        [/うれしい|嬉しい/g, "vui mừng"],
        [/情報/g, "thông tin"],
        [/かゆい/g, "ngứa ngáy"],
        [/こしょこしょ/g, "cù lét"],
        [/許してください/g, "tha cho đi"],
        [/見てください/g, "nhìn đi"],
        [/あご/g, "cằm"],
        [/だけど|だが/g, "nhưng mà"]
      ];
      for (let i = 0; i < mangaPhrases.length; i++) {
        s = s.replace(mangaPhrases[i][0], ` \u0001${mangaPhrases[i][1]}\u0002 `);
      }

      // Copula predicate pattern: "A は B だ" -> "A là B"
      s = s.replace(
        /([^。！？!?\n]+?)は([^。！？!?\n]+?)(?:なんだ|のだ|んだ|だ)(?=[。！？!?\s…,.]|$)/g,
        "$1 \u0001là\u0002 $2"
      );

      // Common Japanese grammar endings & auxiliaries
      s = s.replace(/ことができる/g, " \u0001có thể\u0002 ");
      s = s.replace(/かもしれない/g, " \u0001có lẽ\u0002 ");
      s = s.replace(/なければならない|なきゃ/g, " \u0001phải\u0002 ");
      s = s.replace(/じゃないか|ではないか/g, " \u0001chẳng phải sao?\u0002");
      s = s.replace(/じゃない|ではない/g, " \u0001không phải\u0002 ");
      s = s.replace(/(?:てしまった|ちゃった|じゃった)/g, " \u0001đã lỡ mất\u0002 ");
      s = s.replace(/(?:てしまう|ちゃう|じゃう)/g, " \u0001mất thôi\u0002 ");
      s = s.replace(/([ぁ-んァ-ヶ一-龠]{1,8}[てで])ください/g, "$1 \u0001giùm đi\u0002 ");
      s = s.replace(/ください/g, " \u0001xin hãy\u0002 ");
      s = s.replace(/てくれ(?=[。！？!?\s…,.]|$)/g, " \u0001đi\u0002 ");
      s = s.replace(/(?:ていた|てた)(?=[。！？!?\s…,.]|$)/g, " \u0001đã đang\u0002 ");
      s = s.replace(/(?:ている|てる)(?=[。！？!?\s…,.]|$)/g, " \u0001đang\u0002 ");
      s = s.replace(/ながら/g, " \u0001vừa\u0002 ");
      s = s.replace(/(?:すぎる|すぎた|すぎ)(?=[。！？!?\s…,.]|$)/g, " \u0001quá mức\u0002 ");
      s = s.replace(/(?:でしょう|でしょ|だろう|だろ)(?=[。！？!?\s…,.]|$)/g, " \u0001chắc là\u0002 ");
      s = s.replace(/(?:みたいだ|みたい|らしい|っぽい)(?=[。！？!?\s…,.]|$)/g, " \u0001trông như\u0002 ");
      s = s.replace(/っすか/g, " \u0001phải không?\u0002");
      s = s.replace(/っす/g, " \u0001ạ\u0002");
      s = s.replace(/ですか/g, " \u0001phải không?\u0002");
      s = s.replace(/ですね/g, " \u0001nhỉ\u0002");
      s = s.replace(/ですよ/g, " \u0001đấy\u0002");
      s = s.replace(/ますわぁ|ますよ/g, " \u0001đấy\u0002");
      s = s.replace(/ません(?:よ|ね)?/g, " \u0001không đâu\u0002");
      s = s.replace(/ます(?=[。！？!?\s…,.]|$)/g, "");
      s = s.replace(/です/g, "");
      s = s.replace(/(?:なんだ|のだ|んだ|だ)(?=[。！？!?\s…,.]|$)/g, "");
      s = s.replace(/(?:っ\s*て|って)/g, " ");
      s = s.replace(/(?:…|\.\.\.)\s*て(?=\s|$|[このそのあの])/g, "… ý là ");
      s = s.replace(/え(?=[？?])/g, " \u0001hả\u0002");
      s = s.replace(/([A-Za-z])[っッ]+(?=[。！？!?\s…,.]|$)/g, "$1");
      s = s.replace(/[っ]+(?=[。！？!?\s…,.]|$)/g, "");
      return s;
    }

    _tokenizeJapanese(text, glossMap) {
      const tokens = [];
      // First split around \u0001...\u0002 markers
      let i = 0;
      while (i < text.length) {
        if (text[i] === "\u0001") {
          const end = text.indexOf("\u0002", i + 1);
          if (end > i) {
            tokens.push({ raw: text.slice(i + 1, end), preTranslated: true });
            i = end + 1;
            continue;
          }
        }
        const nextMarker = text.indexOf("\u0001", i);
        const chunk = nextMarker >= 0 ? text.slice(i, nextMarker) : text.slice(i);
        i = nextMarker >= 0 ? nextMarker : text.length;

        // Greedy longest dictionary match first, using Intl.Segmenter boundaries for unknown runs
        let pos = 0;
        while (pos < chunk.length) {
          const ch = chunk[pos];
          if (JA_PUNCT_MAP.has(ch) || /\s/.test(ch)) {
            tokens.push({ raw: ch, isPunct: JA_PUNCT_MAP.has(ch), isSpace: /\s/.test(ch) });
            pos++;
            continue;
          }

          let matchedLen = 0;
          const maxProbe = Math.min(this._maxLen + 6, chunk.length - pos);
          for (let len = maxProbe; len >= 2; len--) {
            const sub = chunk.slice(pos, pos + len);
            if (this._lookupDict(sub, glossMap)) {
              matchedLen = len;
              break;
            }
          }
          if (matchedLen > 0) {
            tokens.push({ raw: chunk.slice(pos, pos + matchedLen) });
            pos += matchedLen;
            continue;
          }

          // Probe conjugated verb / adjective / honorific spans before Intl.Segmenter splits suffixes
          let runEnd = pos + 1;
          while (runEnd < chunk.length && !JA_PUNCT_MAP.has(chunk[runEnd]) && !/\s/.test(chunk[runEnd])) {
            runEnd++;
          }
          const run = chunk.slice(pos, runEnd);
          let deconjMatched = "";
          const maxDeconj = Math.min(14, run.length);
          for (let len = maxDeconj; len >= 2; len--) {
            const sub = run.slice(0, len);
            if (this._deconjugateAndLookup(sub, glossMap)) {
              deconjMatched = sub;
              break;
            }
          }
          if (deconjMatched) {
            tokens.push({ raw: deconjMatched });
            pos += deconjMatched.length;
            continue;
          }

          // Advance by a single Intl.Segmenter word so greedy lookup runs again on the next position
          if (this._segmenter) {
            const iter = this._segmenter.segment(run)[Symbol.iterator]();
            const first = iter.next();
            const segStr = first && !first.done && first.value && first.value.segment ? first.value.segment : run[0];
            tokens.push({ raw: segStr });
            pos += segStr.length;
          } else {
            tokens.push({ raw: run[0] });
            pos += 1;
          }
        }
      }
      return tokens;
    }

    _translateLine(line, glossMap, options) {
      const isThuanViet = resolveThuanVietMode(options);
      const sfxPre =
        sfxMod && typeof sfxMod.normalizeJapaneseSfx === "function"
          ? sfxMod.normalizeJapaneseSfx(line, { useSentinels: true })
          : line;
      const pre = this._preprocessPatterns(sfxPre);
      const rawTokens = this._tokenizeJapanese(pre, glossMap);

      // Translate each token
      const items = [];
      for (let i = 0; i < rawTokens.length; i++) {
        const tok = rawTokens[i];
        if (tok.preTranslated) {
          items.push({ kind: "word", text: tok.raw });
          continue;
        }
        if (tok.isSpace) {
          items.push({ kind: "space", text: " " });
          continue;
        }
        if (tok.isPunct) {
          items.push({ kind: "punct", text: JA_PUNCT_MAP.get(tok.raw) });
          continue;
        }

        const raw = tok.raw;
        if (raw === "の") {
          items.push({ kind: "no", text: "của" });
          continue;
        }
        if (isThuanViet && THUAN_VIET_JA_PRONOUNS.has(raw) && (!glossMap || !glossMap.has(raw))) {
          items.push({ kind: "word", text: THUAN_VIET_JA_PRONOUNS.get(raw) });
          continue;
        }
        if (JA_DEMONSTRATIVES.has(raw)) {
          items.push({ kind: "dem", text: JA_DEMONSTRATIVES.get(raw) });
          continue;
        }
        if (JA_PARTICLES.has(raw)) {
          const p = JA_PARTICLES.get(raw);
          if (p) items.push({ kind: "particle", text: p });
          continue;
        }

        const deconj = this._deconjugateAndLookup(raw, glossMap);
        if (deconj) {
          const combined = `${deconj.prefix}${deconj.meaning}${deconj.suffix}`.trim();
          if (combined) items.push({ kind: "word", text: combined });
          continue;
        }

        // Kanji compound fallback -> Hán-Việt
        if (containsHanzi(raw) && !HIRAGANA_RE.test(raw) && !KATAKANA_RE.test(raw)) {
          const hv = this._kanjiCompoundToHanViet(raw);
          items.push({ kind: "word", text: hv || raw });
          continue;
        }

        // Katakana loanword/SFX fallback -> Romaji
        if (KATAKANA_RE.test(raw) && !containsHanzi(raw) && !HIRAGANA_RE.test(raw)) {
          items.push({ kind: "word", text: katakanaToRomaji(raw) });
          continue;
        }

        // Mixed Kanji+Okurigana fallback: translate Kanji prefix via Hán-Việt and keep clean
        if (containsHanzi(raw)) {
          let buf = "";
          for (let c = 0; c < raw.length; c++) {
            const ch = raw[c];
            if (isHanziCode(ch.charCodeAt(0))) {
              const hv = this._kanjiCompoundToHanViet(ch);
              buf += (hv ? hv + " " : ch);
            } else if (KATAKANA_RE.test(ch)) {
              buf += katakanaToRomaji(ch);
            }
          }
          items.push({ kind: "word", text: buf.trim() || raw });
          continue;
        }

        // Drop isolated 1-char Hiragana noise that has no dictionary or particle meaning
        if (/^[ぁ-ん]$/.test(raw)) {
          continue;
        }
        items.push({ kind: "word", text: raw });
      }

      // 1) Swap "A の B" -> "B của A" when A and B are adjacent words
      const noSwapped = [];
      for (let i = 0; i < items.length; i++) {
        if (
          i + 2 < items.length &&
          items[i].kind === "word" &&
          items[i + 1].kind === "no" &&
          items[i + 2].kind === "word"
        ) {
          const leftTxt = items[i].text;
          const rightTxt = items[i + 2].text;
          if (/^của\s/i.test(rightTxt) || /\bcủa$/i.test(leftTxt)) {
            noSwapped.push({ kind: "word", text: `${rightTxt} ${leftTxt}` });
          } else {
            noSwapped.push({ kind: "word", text: `${rightTxt} của ${leftTxt}` });
          }
          i += 2;
        } else {
          noSwapped.push(items[i]);
        }
      }

      // 2) Swap Japanese demonstratives ("この/その/あの/どの + Noun" -> "Noun + này/đó/kia/nào")
      const reordered = [];
      for (let i = 0; i < noSwapped.length; i++) {
        const cur = noSwapped[i];
        if (cur.kind === "dem") {
          let nextIdx = i + 1;
          while (nextIdx < noSwapped.length && noSwapped[nextIdx].kind === "space") nextIdx++;
          if (nextIdx < noSwapped.length && noSwapped[nextIdx].kind === "word") {
            reordered.push({ kind: "word", text: `${noSwapped[nextIdx].text} ${cur.text}` });
            i = nextIdx;
            continue;
          }
        }
        reordered.push(cur);
      }

      let out = "";
      for (let i = 0; i < reordered.length; i++) {
        const it = reordered[i];
        if (!it.text) continue;
        if (it.kind === "punct") {
          out = out.replace(/\s+$/, "") + it.text;
        } else if (it.kind === "space") {
          if (out && !out.endsWith(" ")) out += " ";
        } else {
          if (out && !out.endsWith(" ") && !out.endsWith('"') && !out.endsWith("(") && !out.endsWith("[")) {
            out += " ";
          }
          out += it.text;
        }
      }

      out = out
        .replace(/\bcủa\s+của\b/gi, "của")
        .replace(/(^|[^\p{L}])([\p{L}]+)\s+\2(?=$|[^\p{L}])/giu, "$1$2")
        .replace(/\s{2,}/g, " ")
        .replace(/\s+([,.!?;:])/g, "$1")
        .replace(/([?!.])\s*([?!.])/g, "$1")
        .trim();
      if (resolveThuanVietMode(options)) {
        out = postProcessVietnamese(out, options);
      }
      out = out.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_m, prefix, ch) => prefix + ch.toUpperCase());
      return out || line;
    }

    translate(text, glossary, options) {
      const s = String(text || "");
      if (!s.trim()) return "";
      const glossMap = new Map();
      if (Array.isArray(glossary)) {
        for (const g of glossary) {
          if (g && g.source && g.target) {
            glossMap.set(String(g.source).trim(), String(g.target).trim());
          }
        }
      }
      const lines = s.replace(/\r\n/g, "\n").split("\n");
      return lines
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => this._translateLine(l, glossMap, options))
        .join("\n");
    }
  }

  // =========================================================================
  // ENGLISH OFFLINE ENGINE (Priority 3: Basic Offline Engine)
  // =========================================================================

  const EN_CONTRACTIONS = [
    [/\bwhat's\b/gi, "what is"],
    [/\bthat's\b/gi, "that is"],
    [/\bthere's\b/gi, "there is"],
    [/\bhere's\b/gi, "here is"],
    [/\bwhere's\b/gi, "where is"],
    [/\bhow's\b/gi, "how is"],
    [/\bwho's\b/gi, "who is"],
    [/\bit's\b/gi, "it is"],
    [/\bhe's\b/gi, "he is"],
    [/\bshe's\b/gi, "she is"],
    [/\bi'm\b/gi, "i am"],
    [/\byou're\b/gi, "you are"],
    [/\bwe're\b/gi, "we are"],
    [/\bthey're\b/gi, "they are"],
    [/\bi've\b/gi, "i have"],
    [/\byou've\b/gi, "you have"],
    [/\bwe've\b/gi, "we have"],
    [/\bthey've\b/gi, "they have"],
    [/\bi'll\b/gi, "i will"],
    [/\byou'll\b/gi, "you will"],
    [/\bwe'll\b/gi, "we will"],
    [/\bthey'll\b/gi, "they will"],
    [/\bhe'll\b/gi, "he will"],
    [/\bshe'll\b/gi, "she will"],
    [/\bit'll\b/gi, "it will"],
    [/\bi'd\b/gi, "i would"],
    [/\byou'd\b/gi, "you would"],
    [/\bhe'd\b/gi, "he would"],
    [/\bshe'd\b/gi, "she would"],
    [/\bwe'd\b/gi, "we would"],
    [/\bthey'd\b/gi, "they would"],
    [/\bdon't\b/gi, "do not"],
    [/\bdoesn't\b/gi, "does not"],
    [/\bdidn't\b/gi, "did not"],
    [/\bwon't\b/gi, "will not"],
    [/\bcan't\b/gi, "cannot"],
    [/\bcouldn't\b/gi, "could not"],
    [/\bshouldn't\b/gi, "should not"],
    [/\bwouldn't\b/gi, "would not"],
    [/\bmustn't\b/gi, "must not"],
    [/\bneedn't\b/gi, "need not"],
    [/\bisn't\b/gi, "is not"],
    [/\baren't\b/gi, "are not"],
    [/\bwasn't\b/gi, "was not"],
    [/\bweren't\b/gi, "were not"],
    [/\bhaven't\b/gi, "have not"],
    [/\bhasn't\b/gi, "has not"],
    [/\bhadn't\b/gi, "had not"],
    [/\bain't\b/gi, "is not"],
    [/\blet's\b/gi, "let us"]
  ];

  const EN_IRREGULAR_MAP = new Map([
    ["was", "đã là"], ["were", "đã là"], ["been", "đã là"],
    ["had", "đã có"], ["has", "có"], ["did", "đã làm"], ["does", "làm"], ["done", "đã làm"],
    ["went", "đã đi"], ["gone", "đã đi"],
    ["saw", "đã thấy"], ["seen", "đã thấy"],
    ["took", "đã lấy"], ["taken", "đã lấy"],
    ["gave", "đã đưa"], ["given", "đã đưa"],
    ["came", "đã đến"], ["knew", "đã biết"], ["known", "đã biết"],
    ["made", "đã làm"], ["said", "đã nói"], ["told", "đã kể"],
    ["found", "đã tìm thấy"], ["got", "đã nhận được"], ["gotten", "đã nhận được"],
    ["thought", "đã nghĩ"], ["bought", "đã mua"], ["brought", "đã mang"],
    ["fought", "đã chiến đấu"], ["broke", "đã vỡ"], ["broken", "đã bị vỡ"],
    ["spoke", "đã nói"], ["spoken", "đã nói"],
    ["wrote", "đã viết"], ["written", "đã viết"],
    ["won", "đã thắng"], ["lost", "đã mất"],
    ["kept", "đã giữ"], ["held", "đã cầm"], ["felt", "đã cảm thấy"],
    ["left", "đã rời đi"], ["met", "đã gặp"], ["sent", "đã gửi"], ["spent", "đã dành"],
    ["ran", "đã chạy"], ["fell", "đã ngã"], ["fallen", "đã ngã"],
    ["began", "đã bắt đầu"], ["begun", "đã bắt đầu"], ["became", "đã trở thành"],
    ["heard", "đã nghe"], ["ate", "đã ăn"], ["eaten", "đã ăn"],
    ["drank", "đã uống"], ["drunk", "đã uống"], ["drove", "đã lái"], ["driven", "đã lái"],
    ["slept", "đã ngủ"], ["stood", "đã đứng"], ["understood", "đã hiểu"],
    ["built", "đã xây"], ["caught", "đã bắt"], ["taught", "đã dạy"],
    ["men", "đàn ông"], ["women", "phụ nữ"], ["children", "trẻ em"],
    ["people", "mọi người"], ["teeth", "răng"], ["feet", "bàn chân"], ["mice", "chuột"]
  ]);

  const EN_CORE_FALLBACK = new Map([
    ["the", ""], ["a", "một"], ["an", "một"],
    ["and", "và"], ["or", "hoặc"], ["but", "nhưng"],
    ["in", "trong"], ["on", "trên"], ["at", "tại"], ["to", "tới"], ["for", "cho"],
    ["of", "của"], ["with", "với"], ["from", "từ"], ["by", "bởi"], ["about", "về"],
    ["is", "là"], ["are", "là"], ["am", "là"], ["be", "là"],
    ["have", "có"], ["do", "làm"], ["will", "sẽ"], ["would", "sẽ"],
    ["can", "có thể"], ["could", "có thể"], ["should", "nên"], ["must", "phải"],
    ["not", "không"], ["cannot", "không thể"],
    ["this", "này"], ["that", "đó"], ["these", "những thứ này"], ["those", "những thứ đó"],
    ["i", "tôi"], ["you", "bạn"], ["we", "chúng ta"], ["they", "họ"], ["he", "anh ấy"], ["she", "cô ấy"], ["it", "nó"],
    ["my", "của tôi"], ["your", "của bạn"], ["our", "của chúng ta"], ["their", "của họ"], ["his", "của anh ấy"], ["her", "của cô ấy"],
    ["home", "trang chủ"], ["search", "tìm kiếm"], ["settings", "cài đặt"], ["profile", "hồ sơ"],
    ["login", "đăng nhập"], ["sign in", "đăng nhập"], ["sign up", "đăng ký"], ["logout", "đăng xuất"],
    ["cart", "giỏ hàng"], ["shopping cart", "giỏ hàng"], ["add to cart", "thêm vào giỏ"],
    ["buy now", "mua ngay"], ["favorites", "yêu thích"], ["wishlist", "yêu thích"],
    ["download", "tải xuống"], ["upload", "tải lên"], ["cancel", "hủy"], ["confirm", "xác nhận"],
    ["save", "lưu"], ["delete", "xóa"], ["edit", "chỉnh sửa"], ["next", "tiếp theo"],
    ["back", "quay lại"], ["close", "đóng"], ["open", "mở"], ["loading", "đang tải"],
    ["error", "lỗi"], ["success", "thành công"], ["more", "thêm"], ["all", "tất cả"],
    ["free", "miễn phí"], ["new", "mới"], ["worry", "lo lắng"], ["please", "làm ơn"],
    ["sorry", "xin lỗi"], ["thanks", "cảm ơn"], ["thank you", "cảm ơn"],
    ["hello", "xin chào"], ["welcome", "chào mừng"], ["goodbye", "tạm biệt"],
    ["do_not_token worry", "đừng lo"], ["do_not_token move", "đừng cử động"],
    ["do_not_token touch", "đừng chạm vào"], ["do_not_token forget", "đừng quên"],
    ["do_not_token give up", "đừng bỏ cuộc"], ["do_not_token cry", "đừng khóc"],
    ["do_not_token stop", "đừng dừng lại"], ["do_not_token go", "đừng đi"]
  ]);

  const EN_ADJECTIVE_HINTS = new Set([
    "new", "old", "young", "big", "large", "small", "little", "long", "short",
    "high", "low", "strong", "weak", "fast", "quick", "slow", "hard", "easy",
    "good", "bad", "great", "best", "better", "dark", "light", "bright",
    "black", "white", "red", "blue", "green", "gold", "secret", "ancient",
    "final", "next", "previous", "first", "last", "dangerous", "safe", "strange",
    "weird", "powerful", "special", "true", "real", "fake", "free", "daily"
  ]);

  const EN_NOUN_HINTS = new Set([
    "world", "time", "day", "night", "person", "people", "man", "woman", "boy", "girl",
    "friend", "family", "king", "queen", "princess", "prince", "hero", "villain",
    "enemy", "ally", "monster", "demon", "dragon", "knight", "mage", "sword", "blade",
    "shield", "magic", "power", "energy", "skill", "level", "status", "system",
    "quest", "mission", "dungeon", "guild", "boss", "item", "story", "chapter", "page",
    "book", "novel", "comic", "manga", "city", "town", "village", "castle", "forest",
    "mountain", "way", "road", "secret", "plan", "problem", "question", "answer",
    "game", "user", "account", "file", "server", "browser", "window", "screen"
  ]);

  class EnglishOfflineEngine {
    constructor() {
      this._dict = new Map();
      this._maxPhraseWords = 3;
      this._loaded = false;
    }

    get stats() {
      return { loaded: this._loaded, count: this._dict.size };
    }

    loadFromText(tsvText) {
      this._dict.clear();
      this._maxPhraseWords = 3;
      if (!tsvText) return;
      const lines = tsvText.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const tab = line.indexOf("\t");
        if (tab <= 0) continue;
        const k = line.slice(0, tab).trim().toLowerCase();
        const v = line.slice(tab + 1).trim();
        if (!k) continue;
        if (!this._dict.has(k)) {
          this._dict.set(k, v);
          const wc = k.split(/\s+/).length;
          if (wc > this._maxPhraseWords) this._maxPhraseWords = wc;
        }
      }
      this._loaded = this._dict.size > 0;
    }

    _lookupDictDirect(lower) {
      if (this._dict.has(lower)) return this._dict.get(lower);
      if (EN_IRREGULAR_MAP.has(lower)) return EN_IRREGULAR_MAP.get(lower);
      if (EN_CORE_FALLBACK.has(lower)) return EN_CORE_FALLBACK.get(lower);
      return null;
    }

    _lookupWord(lower, glossLowerMap) {
      if (glossLowerMap && glossLowerMap.has(lower)) return { val: glossLowerMap.get(lower), isAdj: false, isNoun: false };
      if (this._dict.has(lower)) {
        return {
          val: this._dict.get(lower),
          isAdj: EN_ADJECTIVE_HINTS.has(lower),
          isNoun: EN_NOUN_HINTS.has(lower)
        };
      }
      if (EN_IRREGULAR_MAP.has(lower)) {
        return { val: EN_IRREGULAR_MAP.get(lower), isAdj: false, isNoun: EN_NOUN_HINTS.has(lower) };
      }
      if (EN_CORE_FALLBACK.has(lower)) {
        return {
          val: EN_CORE_FALLBACK.get(lower),
          isAdj: EN_ADJECTIVE_HINTS.has(lower),
          isNoun: EN_NOUN_HINTS.has(lower)
        };
      }

      // Morphological lemmatization / suffix stripping (including doubled-consonant stems like running, stopped, bigger)
      const tries = [];
      if (lower.endsWith("ies") && lower.length > 4) tries.push([lower.slice(0, -3) + "y", "", ""]);
      if (lower.endsWith("es") && lower.length > 3) tries.push([lower.slice(0, -2), "", ""]);
      if (lower.endsWith("s") && lower.length > 3 && !lower.endsWith("ss")) tries.push([lower.slice(0, -1), "", ""]);
      if (lower.endsWith("ied") && lower.length > 4) tries.push([lower.slice(0, -3) + "y", "đã ", ""]);
      if (lower.endsWith("ed") && lower.length > 4) {
        const stem2 = lower.slice(0, -2);
        tries.push([stem2, "đã ", ""]);
        if (stem2.length >= 3 && stem2[stem2.length - 1] === stem2[stem2.length - 2]) {
          tries.push([stem2.slice(0, -1), "đã ", ""]);
        }
        tries.push([lower.slice(0, -1), "đã ", ""]);
      }
      if (lower.endsWith("ing") && lower.length > 5) {
        const stem3 = lower.slice(0, -3);
        tries.push([stem3, "đang ", ""]);
        if (stem3.length >= 3 && stem3[stem3.length - 1] === stem3[stem3.length - 2]) {
          tries.push([stem3.slice(0, -1), "đang ", ""]);
        }
        tries.push([stem3 + "e", "đang ", ""]);
      }
      if (lower.endsWith("ly") && lower.length > 4) {
        tries.push([lower.slice(0, -2), "", ""]);
      }
      if (lower.endsWith("er") && lower.length > 4) {
        const stem2 = lower.slice(0, -2);
        tries.push([stem2, "", " hơn"]);
        if (stem2.length >= 3 && stem2[stem2.length - 1] === stem2[stem2.length - 2]) {
          tries.push([stem2.slice(0, -1), "", " hơn"]);
        }
        tries.push([lower.slice(0, -1), "", " hơn"]);
      }
      if (lower.endsWith("est") && lower.length > 5) {
        const stem3 = lower.slice(0, -3);
        tries.push([stem3, "", " nhất"]);
        if (stem3.length >= 3 && stem3[stem3.length - 1] === stem3[stem3.length - 2]) {
          tries.push([stem3.slice(0, -1), "", " nhất"]);
        }
        tries.push([lower.slice(0, -2), "", " nhất"]);
      }
      if (lower.startsWith("un") && lower.length > 5) {
        tries.push([lower.slice(2), "không ", ""]);
      }

      for (const [stem, pref, suf] of tries) {
        const base = this._lookupDictDirect(stem);
        if (base) {
          return {
            val: `${pref}${base}${suf}`.trim(),
            isAdj: EN_ADJECTIVE_HINTS.has(stem),
            isNoun: EN_NOUN_HINTS.has(stem)
          };
        }
      }

      // Hyphenated compound fallback (e.g., "sign-in", "real-time")
      if (lower.includes("-") && lower.length > 3) {
        const spaced = lower.replace(/-/g, " ");
        const spacedHit = this._lookupDictDirect(spaced);
        if (spacedHit) return { val: spacedHit, isAdj: false, isNoun: false };
        const parts = lower.split("-").filter(Boolean);
        if (parts.length >= 2) {
          const trParts = [];
          let anyHit = false;
          for (let i = 0; i < parts.length; i++) {
            const ph = this._lookupWord(parts[i], glossLowerMap);
            if (ph && ph.val) {
              trParts.push(ph.val);
              anyHit = true;
            } else {
              trParts.push(parts[i]);
            }
          }
          if (anyHit) return { val: trParts.join(" "), isAdj: false, isNoun: false };
        }
      }

      return null;
    }

    _translateLine(line, glossLowerMap) {
      // Normalize curly apostrophes (’ / ‘) to straight apostrophe before contraction & possessive matching
      let s = String(line || "").replace(/[\u2018\u2019\u02bc]/g, "'");
      for (const [re, rep] of EN_CONTRACTIONS) {
        s = s.replace(re, rep);
      }
      // Basic English clause helpers
      s = s.replace(/\bthere (?:is|are)\b/gi, "there_is_token");
      s = s.replace(/\b(?:do|does) not\b/gi, "do_not_token");
      s = s.replace(/\bdid not\b/gi, "did_not_token");
      s = s.replace(/\b(?:is|am|are) not\b/gi, "is_not_token");
      // English possessive "'s": e.g., "king's sword" -> mark possessive token for post-swap "sword của king"
      s = s.replace(/\b([A-Za-z]{2,})'s\b/g, "$1 possessive_of_token");

      const rawTokens = s.match(/[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*|[.,!?;:"'()[\]-]+|\s+/g) || [s];
      const wordPositions = [];
      for (let i = 0; i < rawTokens.length; i++) {
        if (/^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*$/.test(rawTokens[i])) {
          wordPositions.push(i);
        }
      }

      // Token-stream phrase + word matching
      const rendered = [];
      let wp = 0;
      let tokIdx = 0;
      while (tokIdx < rawTokens.length) {
        if (wp < wordPositions.length && wordPositions[wp] === tokIdx) {
          // Try multi-word phrase up to maxPhraseWords
          let matchedWords = 0;
          let matchedVal = null;

          const maxLook = Math.min(this._maxPhraseWords, wordPositions.length - wp);
          for (let wCount = maxLook; wCount >= 2; wCount--) {
            const phraseWords = [];
            let contiguous = true;
            for (let k = 0; k < wCount; k++) {
              const curIdx = wordPositions[wp + k];
              if (k > 0) {
                const between = rawTokens.slice(wordPositions[wp + k - 1] + 1, curIdx).join("");
                if (/[^\s]/.test(between)) {
                  contiguous = false;
                  break;
                }
              }
              phraseWords.push(rawTokens[curIdx].toLowerCase());
            }
            if (!contiguous) continue;
            const phrase = phraseWords.join(" ");
            if (glossLowerMap && glossLowerMap.has(phrase)) {
              matchedWords = wCount;
              matchedVal = glossLowerMap.get(phrase);
              break;
            }
            if (this._dict.has(phrase)) {
              matchedWords = wCount;
              matchedVal = this._dict.get(phrase);
              break;
            }
            if (EN_CORE_FALLBACK.has(phrase)) {
              matchedWords = wCount;
              matchedVal = EN_CORE_FALLBACK.get(phrase);
              break;
            }
          }

          if (matchedWords >= 2) {
            if (matchedVal) rendered.push({ kind: "word", text: matchedVal, isAdj: false, isNoun: false });
            const endTok = wordPositions[wp + matchedWords - 1];
            wp += matchedWords;
            tokIdx = endTok + 1;
            continue;
          }

          const origWord = rawTokens[tokIdx];
          const lower = origWord.toLowerCase();
          if (lower === "there_is_token") {
            rendered.push({ kind: "word", text: "có" });
          } else if (lower === "do_not_token" || lower === "is_not_token") {
            rendered.push({ kind: "word", text: "không" });
          } else if (lower === "did_not_token") {
            rendered.push({ kind: "word", text: "đã không" });
          } else if (lower === "possessive_of_token") {
            rendered.push({ kind: "poss", text: "của" });
          } else {
            const hit = this._lookupWord(lower, glossLowerMap);
            if (hit) {
              if (hit.val) {
                rendered.push({ kind: "word", text: hit.val, isAdj: hit.isAdj, isNoun: hit.isNoun });
              }
            } else {
              rendered.push({ kind: "word", text: origWord, isAdj: false, isNoun: false });
            }
          }
          wp++;
          tokIdx++;
          continue;
        }

        const raw = rawTokens[tokIdx];
        if (/^\s+$/.test(raw)) {
          rendered.push({ kind: "space", text: " " });
        } else {
          rendered.push({ kind: "punct", text: raw });
        }
        tokIdx++;
      }

      // Swap "[Owner] [poss] [Owned]" -> "[Owned] của [Owner]"
      const possSwapped = [];
      for (let i = 0; i < rendered.length; i++) {
        if (rendered[i].kind === "word") {
          let pIdx = i + 1;
          while (pIdx < rendered.length && rendered[pIdx].kind === "space") pIdx++;
          if (pIdx < rendered.length && rendered[pIdx].kind === "poss") {
            let nIdx = pIdx + 1;
            while (nIdx < rendered.length && rendered[nIdx].kind === "space") nIdx++;
            if (nIdx < rendered.length && rendered[nIdx].kind === "word") {
              possSwapped.push({ kind: "word", text: `${rendered[nIdx].text} của ${rendered[i].text}`, isAdj: false, isNoun: true });
              i = nIdx;
              continue;
            }
          }
        }
        if (rendered[i].kind === "poss") {
          possSwapped.push({ kind: "word", text: "của" });
        } else {
          possSwapped.push(rendered[i]);
        }
      }

      // Swap simple "[Adj] [Noun]" pairs (ignoring intermediate spaces) -> "[Noun] [Adj]"
      for (let i = 0; i < possSwapped.length; i++) {
        if (possSwapped[i].kind === "word" && possSwapped[i].isAdj) {
          let nextWordIdx = i + 1;
          while (nextWordIdx < possSwapped.length && possSwapped[nextWordIdx].kind === "space") {
            nextWordIdx++;
          }
          if (
            nextWordIdx < possSwapped.length &&
            possSwapped[nextWordIdx].kind === "word" &&
            possSwapped[nextWordIdx].isNoun
          ) {
            const tmp = possSwapped[i];
            possSwapped[i] = possSwapped[nextWordIdx];
            possSwapped[nextWordIdx] = tmp;
            i = nextWordIdx;
          }
        }
      }

      let out = "";
      for (let i = 0; i < possSwapped.length; i++) {
        const it = possSwapped[i];
        if (it.kind === "space") {
          if (out && !out.endsWith(" ")) out += " ";
        } else if (it.kind === "punct") {
          if (/^[.,!?;:\])]$/.test(it.text)) {
            out = out.replace(/\s+$/, "");
          }
          out += it.text;
        } else {
          if (out && !out.endsWith(" ") && !out.endsWith('"') && !out.endsWith("(") && !out.endsWith("[")) {
            out += " ";
          }
          out += it.text;
        }
      }

      out = out.replace(/\s{2,}/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();
      if (out.length > 0 && /\p{L}/u.test(out[0])) {
        out = out[0].toUpperCase() + out.slice(1);
      }
      return out || line;
    }

    translate(text, glossary) {
      const s = String(text || "");
      if (!s.trim()) return "";
      const glossLower = new Map();
      if (Array.isArray(glossary)) {
        for (const g of glossary) {
          if (g && g.source && g.target) {
            glossLower.set(String(g.source).trim().toLowerCase(), String(g.target).trim());
          }
        }
      }
      const lines = s.replace(/\r\n/g, "\n").split("\n");
      return lines
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => this._translateLine(l, glossLower))
        .join("\n");
    }
  }

  // =========================================================================
  // UNIFIED OFFLINE MULTI-LANGUAGE ENGINE (Layer 1)
  // =========================================================================

  class MultiLangEngine {
    constructor() {
      this.zh = new VietPhraseEngine();
      this.ja = new JapaneseOfflineEngine(this.zh);
      this.en = new EnglishOfflineEngine();
      this._loaded = false;
      this._loadPromise = null;
    }

    get stats() {
      return {
        loaded: this._loaded,
        zh: this.zh.stats,
        ja: this.ja.stats,
        en: this.en.stats
      };
    }

    loadFromTexts({ vpTsv, lnTsv, hvTsv, namesTsv, namesOverrideTsv, vpSmoothTsv, thuanVietTsv, thuanVietText, colloquialExtTsv, javiTsv, javiSfxExtTsv, enviTsv }) {
      this.zh.loadFromTexts(vpTsv, lnTsv, hvTsv, namesTsv, {
        namesOverrideTsv,
        vpSmoothTsv,
        thuanVietTsv,
        thuanVietText,
        colloquialExtTsv
      });
      if (javiTsv || javiSfxExtTsv) this.ja.loadFromText(javiTsv || "", javiSfxExtTsv || "");
      if (enviTsv) this.en.loadFromText(enviTsv);
      this._loaded = this.zh.stats.loaded || this.ja.stats.loaded || this.en.stats.loaded;
    }

    async ensureLoaded() {
      if (this._loaded) return;
      if (!this._loadPromise) {
        this._loadPromise = Promise.all([
          readGzipText("dict/vietphrase.tsv.gz").catch((err) => {
            console.warn(
              "[VietLens][MultiLang] Không tìm thấy dict/vietphrase.tsv.gz, dùng Smooth + Names + LuatNhan + HanViet:",
              err && err.message
            );
            return "";
          }),
          readGzipText("dict/luatnhan.tsv.gz").catch(() => ""),
          readGzipText("dict/hanviet.tsv.gz").catch(() => ""),
          readGzipText("dict/names.tsv.gz").catch(() => ""),
          readGzipText("dict/names_override.tsv.gz").catch(() => ""),
          readGzipText("dict/vietphrase_smooth.tsv.gz").catch(() => ""),
          readGzipText("dict/thuanviet_override.tsv.gz").catch(() => ""),
          readGzipText("dict/colloquial_ext.tsv.gz").catch(() => ""),
          readGzipText("dict/javi.tsv.gz").catch(() => ""),
          readGzipText("dict/javi_sfx_ext.tsv.gz").catch(() => ""),
          readGzipText("dict/envi.tsv.gz").catch(() => "")
        ])
          .then(([vpTsv, lnTsv, hvTsv, namesTsv, namesOverrideTsv, vpSmoothTsv, thuanVietTsv, colloquialExtTsv, javiTsv, javiSfxExtTsv, enviTsv]) => {
            this.loadFromTexts({
              vpTsv,
              lnTsv,
              hvTsv,
              namesTsv,
              namesOverrideTsv,
              vpSmoothTsv,
              thuanVietTsv,
              colloquialExtTsv,
              javiTsv,
              javiSfxExtTsv,
              enviTsv
            });
          })
          .catch((err) => {
            this._loadPromise = null;
            throw err;
          });
      }
      await this._loadPromise;
    }

    translate(text, preferredLang, glossary, options) {
      const raw = String(text || "").trim();
      if (!raw) return { text: "", lang: "other" };
      const isOcr = Boolean(options && options.isOcr);
      const lang = detectLanguage(raw, preferredLang || "auto", options);

      // Pixiv Japanese protection: on web text when user explicitly chose Chinese ("zh"), skip pure Kana;
      // for image/OCR mode (`isOcr`), always route Japanese Kana directly to Japanese->Vietnamese (never Chinese VietPhrase).
      if (preferredLang === "zh" && lang === "ja" && !isOcr) {
        return { text: raw, lang: "ja", skipped: true };
      }

      if (lang === "zh") {
        let prepared = isOcr ? preprocessChineseOcrText(raw) : raw;
        if (isOcr) {
          prepared = prepared.replace(/生[曰\s]?快乐/g, "生日快乐");
        }
        return { text: this.zh.translate(prepared, glossary, options) || raw, lang: "zh", normalizedSource: prepared };
      }
      if (lang === "ja") {
        let preparedJa = raw;
        if (isOcr) {
          const jaGapRe = /([\u3040-\u30ff\u3400-\u9fff、。！？「」…・])[\s\u3000]+([\u3040-\u30ff\u3400-\u9fff、。！？「」…・])/g;
          preparedJa = preparedJa
            .replace(/([\u3040-\u30ff\u3400-\u9fff、,])\r?\n+([\u3040-\u30ff\u3400-\u9fff])/g, "$1$2")
            .replace(/[\s\u3000]+([。！？!?,、])/g, "$1");
          for (let pass = 0; pass < 4; pass++) {
            const nextJa = preparedJa.replace(jaGapRe, "$1$2");
            if (nextJa === preparedJa) break;
            preparedJa = nextJa;
          }
        }
        return { text: this.ja.translate(preparedJa, glossary, options) || raw, lang: "ja" };
      }
      if (lang === "en") {
        return { text: this.en.translate(raw, glossary) || raw, lang: "en" };
      }
      return { text: raw, lang };
    }

    translateBatch(texts, preferredLang, glossary, options) {
      const out = new Array(texts.length);
      const langs = new Array(texts.length);
      for (let i = 0; i < texts.length; i++) {
        const res = this.translate(texts[i], preferredLang, glossary, options);
        out[i] = res.text;
        langs[i] = res.lang;
      }
      return { translations: out, langs };
    }
  }

  return {
    MultiLangEngine,
    JapaneseOfflineEngine,
    EnglishOfflineEngine,
    detectLanguage,
    katakanaToRomaji,
    SHINJITAI_MAP
  };
});
