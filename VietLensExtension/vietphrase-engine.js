/* VietLens 3.0 — Offline Chinese -> Vietnamese VietPhrase Engine (Trie Architecture)
 * Strict Priority Tiering (Longest Prefix Match / Maximal Matching):
 *   0. User Glossary (Trie)
 *   1. Names Override (Western/Mythology/ACGN standard names — Title Cased)
 *   1.5. Heuristic Proper Name Detection (Bách Gia Tính + titles/sect/place suffixes -> Title-Cased Hán-Việt)
 *   2. Base Names (>= 2 chars only, Title Cased; lowercase misfiled slang routed to VietPhrase)
 *   3. LuatNhan & Grammar Inversion (QuickTranslator `prefix{0}suffix=template` + `的`, `在...中/里/上/下`, `把/将`, `被`, `除了...之外`)
 *   4. VietPhrase (`thuanviet_override` / `vpSmooth` / `vietphrase`, >= 2 chars, first meaning only after `/` or `;`)
 *   5. Single-Char Whitelist (~190 essential function words/pronouns/prepositions/verbs allowed in Thuần Việt mode)
 *   6. Han-Viet / Phien Am (fallback for all remaining standalone Hanzi)
 *
 * Performance:
 *   - O(L) PrefixTrie matching (zero substring slice probing)
 *   - IndexedDB binary snapshot caching (`engine/dict-cache.js`) for instant reloads
 *   - Non-blocking DOM scanning (`engine/dom-chunker.js`) for 100k+ word pages
 */
(function (root, factory) {
  const exportsObj = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensVietPhrase = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  function loadSubmodule(globalKey, relPath) {
    if (root && root[globalKey]) return root[globalKey];
    if (typeof require === "function") {
      try {
        return require(relPath);
      } catch (_e) {
        return null;
      }
    }
    return null;
  }

  const TrieMod = loadSubmodule("VietLensTrie", "./engine/trie.js");
  const WhitelistMod = loadSubmodule("VietLensWhitelist", "./engine/whitelist.js");
  const NameDetectorMod = loadSubmodule("VietLensNameDetector", "./engine/name-detector.js");
  const GrammarMod = loadSubmodule("VietLensGrammar", "./engine/grammar-engine.js");
  const DictCacheMod = loadSubmodule("VietLensDictCache", "./engine/dict-cache.js");
  const SfxNormalizerMod = loadSubmodule("VietLensSfxNormalizer", "./engine/sfx-normalizer.js");

  const { PrefixTrie, CompactTrie } = TrieMod;
  const {
    WHITELIST_SIZE,
    isWhitelistedSingleChar,
    getWhitelistedSingleMeaning,
    takeFirstMeaning,
    toProperTitleCase
  } = WhitelistMod;
  const { lockHeuristicNames, toHanVietTitle } = NameDetectorMod;
  const { parseLuatNhanRules, applyLuatNhan, applyGrammarInversions } = GrammarMod;
  const DICT_CACHE_VERSION = "vl-dict-v3.3";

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
    ["…", "…"],
    ["—", " - "],
    ["～", "~"]
  ]);

  // Tier 1: Built-in Names Override (also extended by dict/names_override.tsv.gz at runtime)
  const CORE_NAMES_OVERRIDE = [
    ["宙斯", "Zeus"],
    ["赫拉", "Hera"],
    ["波塞冬", "Poseidon"],
    ["哈迪斯", "Hades"],
    ["雅典娜", "Athena"],
    ["阿波罗", "Apollo"],
    ["阿尔忒弥斯", "Artemis"],
    ["阿瑞斯", "Ares"],
    ["阿佛洛狄忒", "Aphrodite"],
    ["赫菲斯托斯", "Hephaestus"],
    ["赫尔墨斯", "Hermes"],
    ["普罗米修斯", "Prometheus"],
    ["潘多拉", "Pandora"],
    ["美杜莎", "Medusa"],
    ["珀尔修斯", "Perseus"],
    ["赫拉克勒斯", "Heracles"],
    ["阿喀琉斯", "Achilles"],
    ["奥德修斯", "Odysseus"],
    ["奥林匹斯", "Olympus"],
    ["奥丁", "Odin"],
    ["托尔", "Thor"],
    ["索尔", "Thor"],
    ["洛基", "Loki"],
    ["芙蕾雅", "Freya"],
    ["瓦尔基里", "Valkyrie"],
    ["阿斯加德", "Asgard"],
    ["路西法", "Lucifer"],
    ["撒旦", "Satan"],
    ["米迦勒", "Michael"],
    ["加百列", "Gabriel"],
    ["拉斐尔", "Raphael"],
    ["莉莉丝", "Lilith"],
    ["阿努比斯", "Anubis"],
    ["奥西里斯", "Osiris"],
    ["伊西斯", "Isis"],
    ["荷鲁斯", "Horus"],
    ["亚瑟", "Arthur"],
    ["梅林", "Merlin"],
    ["德古拉", "Dracula"],
    ["克苏鲁", "Cthulhu"],
    ["阿撒托斯", "Azathoth"],
    ["奈亚拉托提普", "Nyarlathotep"],
    ["犹格索托斯", "Yog-Sothoth"],
    ["哈斯塔", "Hastur"],
    ["拉莱耶", "R'lyeh"],
    ["史莱姆", "Slime"],
    ["哥布林", "Goblin"],
    ["泰坦", "Titan"],
    ["德鲁伊", "Druid"],
    ["萨满", "Shaman"],
    ["巴哈姆特", "Bahamut"],
    ["爱丽丝", "Alice"],
    ["亚历山大", "Alexander"],
    ["伊丽莎白", "Elizabeth"],
    ["维多利亚", "Victoria"],
    ["星巴克", "Starbucks"],
    ["霍格沃茨", "Hogwarts"],
    ["福尔摩斯", "Holmes"],
    ["蜘蛛侠", "Spider-Man"],
    ["钢铁侠", "Iron Man"],
    ["蝙蝠侠", "Batman"],
    ["漫威", "Marvel"],
    ["迪士尼", "Disney"],
    ["谷歌", "Google"],
    ["微软", "Microsoft"],
    ["任天堂", "Nintendo"],
    ["索尼", "Sony"]
  ];

  // Tier 3: VietPhrase Smooth — High-priority natural Vietnamese phrasing, pronouns, web/Pixiv/manhua vocabulary
  const CORE_VP_SMOOTH = [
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
    ["嗯", "ừ"],
    ["咦", "ủa"],
    ["喂", "này"],
    ["呃", "ờ"],
    ["唉", "ôi"],
    // Smooth high-frequency grammar & conversational connectors
    ["什么", "cái gì"],
    ["为什么", "tại sao"],
    ["怎么", "sao"],
    ["怎么样", "thế nào"],
    ["哪里", "nơi nào"],
    ["这里", "nơi này"],
    ["那里", "nơi kia"],
    ["这个人", "người này"],
    ["那个人", "người kia"],
    ["这个", "cái này"],
    ["那个", "cái kia"],
    ["这些", "những thứ này"],
    ["那些", "những thứ kia"],
    ["太强了", "quá mạnh rồi"],
    ["太好了", "tuyệt quá"],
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
    ["只是想", "chỉ muốn"],
    ["想要", "muốn"],
    ["笑了起来", "bật cười"],
    ["哭了起来", "bật khóc"],
    ["往下面", "xuống dưới"],
    ["往上面", "lên trên"],
    ["往里面", "vào trong"],
    ["往外面", "ra ngoài"],
    ["没办法", "không còn cách nào"],
    ["没有办法", "không còn cách nào"],
    ["一瞬间", "trong chớp mắt"],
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
    ["准备", "chuẩn bị"],
    ["修炼", "tu luyện"],
    ["回到", "trở về"],
    ["凡人", "phàm nhân"],
    ["修仙", "tu tiên"],
    ["凡人修仙传", "Phàm Nhân Tu Tiên Truyện"],
    ["很晚", "rất muộn"],
    ["再说", "nói sau"],
    ["白当", "làm uổng công"],
    ["岂不是", "chẳng phải là"],
    ["第一", "thứ nhất"],
    // Smooth daily dialogue, manhua & e-commerce terms
    ["我说", "ta nói này"],
    ["打扰", "làm phiền"],
    ["打扰我", "làm phiền ta"],
    ["力量", "sức mạnh"],
    ["倒是", "lại rất"],
    ["自知之明", "tự biết mình"],
    ["电脑", "máy tính"],
    ["平板", "máy tính bảng"],
    ["手机版", "bản điện thoại"],
    ["柔感", "siêu mềm"],
    ["医用棉签", "tăm bông y tế"],
    ["支持", "hỗ trợ"],
    ["优惠券", "phiếu giảm giá"],
    ["电子券", "phiếu điện tử"],
    ["回购券", "phiếu mua lại"],
    ["卡密", "mã thẻ"],
    ["官方", "chính hãng"],
    ["代下", "đặt hộ"],
    ["抢购", "săn mua"],
    ["全国通用", "dùng toàn quốc"],
    ["自动发", "giao tự động"],
    ["谨防诈骗", "đề phòng lừa đảo"],
    ["线上点单", "đặt món online"],
    ["到店直取", "nhận tại quán"],
    ["免去排队", "không cần xếp hàng"],
    ["充值", "nạp tiền"],
    ["充值你自己号", "nạp tài khoản của bạn"],
    ["自动发货", "giao tự động"],
    ["自己号", "tài khoản của bạn"],
    ["大会员", "VIP hội viên"],
    ["超级会员", "siêu hội viên"],
    ["会员", "hội viên"],
    ["功能一致", "tính năng như nhau"],
    ["与官网", "so với trang chủ"],
    ["一天", "một ngày"],
    ["两天", "hai ngày"],
    ["三天", "ba ngày"],
    ["五天", "năm ngày"],
    ["七天", "bảy ngày"],
    ["十天", "mười ngày"],
    ["小时", "giờ"],
    // Web UI / Reader / Pixiv controls & tags
    ["确定", "xác nhận"],
    ["取消", "hủy"],
    ["设置", "cài đặt"],
    ["保存", "lưu"],
    ["保存设置", "lưu cài đặt"],
    ["退出登录", "đăng xuất"],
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
    // Pixiv / Artwork / Comic / Novel tags (Traditional converted to Simplified first)
    ["插画", "minh họa"],
    ["漫画", "truyện tranh"],
    ["小说", "tiểu thuyết"],
    ["动图", "ảnh động"],
    ["作品", "tác phẩm"],
    ["收藏", "yêu thích"],
    ["关注", "theo dõi"],
    ["粉丝", "người theo dõi"],
    ["点赞", "thích"],
    ["评论", "bình luận"],
    ["标签", "thẻ tag"],
    ["推荐", "đề xuất"],
    ["热门", "nổi bật"],
    ["最新", "mới nhất"],
    ["原创", "nguyên tác"],
    ["同人", "đồng nhân"],
    ["二次创作", "tác phẩm phái sinh"],
    ["转载", "đăng lại"],
    ["禁止转载", "cấm đăng lại"],
    ["翻译", "dịch"],
    ["汉化", "Việt hóa"],
    ["画师", "họa sĩ"],
    ["绘师", "họa sĩ"],
    ["角色", "nhân vật"],
    ["主角", "nhân vật chính"],
    ["女主", "nữ chính"],
    ["男主", "nam chính"],
    ["设定", "thiết lập"],
    ["世界观", "thế giới quan"],
    ["异世界", "dị giới"],
    ["校园", "học đường"],
    ["恋爱", "lãng mạn"],
    ["奇幻", "kỳ huyễn"],
    ["冒险", "phiêu lưu"],
    ["魔法", "ma pháp"],
    ["骑士", "kỵ sĩ"],
    ["圣女", "thánh nữ"],
    ["魔王", "ma vương"],
    ["勇者", "dũng sĩ"],
    ["恶役", "phản diện"],
    ["后宫", "hậu cung"],
    ["日常", "đời thường"],
    ["治愈", "chữa lành"],
    ["搞笑", "hài hước"],
    ["热血", "nhiệt huyết"],
    ["悬疑", "trinh thám"],
    ["恐怖", "kinh dị"],
    ["科幻", "khoa học viễn tưởng"],
    ["机甲", "cơ giáp"],
    ["古风", "cổ phong"],
    ["仙侠", "tiên hiệp"],
    ["玄幻", "huyền huyễn"],
    ["武侠", "võ hiệp"],
    ["都市", "đô thị"],
    ["末世", "mạt thế"],
    ["重生", "trọng sinh"],
    ["穿越", "xuyên không"],
    ["无敌", "vô địch"],
    ["更新", "cập nhật"],
    ["完结", "hoàn thành"],
    ["预告", "giới thiệu trước"],
    ["番外", "ngoại truyện"],
    ["合集", "tổng hợp"],
    ["系列", "dòng"],
    ["封面", "ảnh bìa"],
    ["草稿", "bản phác thảo"],
    ["线稿", "bản nét"],
    ["练习", "luyện tập"],
    ["涂鸦", "vẽ nguệch ngoạc"],
    ["摸鱼", "vẽ chơi"],
    ["约稿", "đặt vẽ"],
    ["私稿", "tranh đặt riêng"],
    ["壁纸", "hình nền"],
    ["头像", "ảnh đại diện"],
    ["表情包", "bộ biểu cảm"],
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

  // Comprehensive verified Traditional -> Simplified character table (~950+ entries)
  // Explicit key->value map prevents off-by-one shifts and guarantees zero simplified char corruption.
  const TRAD_TO_SIMP = Object.assign(Object.create(null), {
    // High-frequency everyday, web, Pixiv, novel & manhua characters
    "萬": "万", "與": "与", "醜": "丑", "專": "专", "業": "业", "叢": "丛", "東": "东", "絲": "丝",
    "丟": "丢", "兩": "两", "嚴": "严", "喪": "丧", "個": "个", "丬": "丬", "豐": "丰", "臨": "临",
    "為": "为", "爲": "为", "麗": "丽", "舉": "举", "麼": "么", "義": "义", "烏": "乌", "樂": "乐",
    "喬": "乔", "習": "习", "鄉": "乡", "書": "书", "買": "买", "亂": "乱", "爭": "争", "於": "于",
    "虧": "亏", "雲": "云", "亞": "亚", "產": "产", "畝": "亩", "親": "亲", "褻": "亵", "億": "亿",
    "僅": "仅", "僕": "仆", "從": "从", "侖": "仑", "倉": "仓", "儀": "仪", "們": "们", "價": "价",
    "眾": "众", "優": "优", "夥": "伙", "會": "会", "傘": "伞", "偉": "伟", "傳": "传", "傷": "伤",
    "倫": "伦", "偽": "伪", "僞": "伪", "佇": "伫", "佈": "布", "佔": "占", "體": "体", "餘": "余",
    "傭": "佣", "僉": "佥", "俠": "侠", "侶": "侣", "僥": "侥", "偵": "侦", "側": "侧", "僑": "侨",
    "儈": "侩", "儕": "侪", "儂": "侬", "儘": "尽", "償": "偿", "儲": "储", "兒": "儿", "兌": "兑",
    "黨": "党", "蘭": "兰", "關": "关", "興": "兴", "茲": "兹", "養": "养", "獸": "兽", "內": "内",
    "冊": "册", "軍": "军", "農": "农", "沖": "冲", "決": "决", "況": "况", "凍": "冻", "淨": "净",
    "凈": "净", "準": "准", "涼": "凉", "減": "减", "湊": "凑", "凜": "凛", "幾": "几", "鳳": "凤",
    "憑": "凭", "凱": "凯", "擊": "击", "鑿": "凿", "劃": "划", "劉": "刘", "則": "则", "剛": "刚",
    "創": "创", "刪": "删", "別": "别", "剄": "刭", "制": "制", "製": "制", "剎": "刹", "劑": "剂",
    "勁": "劲", "動": "动", "務": "务", "勛": "勋", "勳": "勋", "勝": "胜", "勞": "劳", "勢": "势",
    "勸": "劝", "勻": "匀", "匯": "汇", "彙": "汇", "匱": "匮", "區": "区", "醫": "医", "華": "华",
    "協": "协", "單": "单", "賣": "卖", "盧": "卢", "衛": "卫", "卻": "却", "廠": "厂", "廳": "厅",
    "歷": "历", "曆": "历", "厲": "厉", "壓": "压", "厭": "厌", "廁": "厕", "廂": "厢", "廈": "厦",
    "廚": "厨", "廝": "厮", "縣": "县", "參": "参", "雙": "双", "發": "发", "髮": "发", "變": "变",
    "敘": "叙", "疊": "叠", "葉": "叶", "號": "号", "嘆": "叹", "歎": "叹", "籲": "吁", "後": "后",
    "嚇": "吓", "呂": "吕", "嗎": "吗", "噸": "吨", "聽": "听", "啟": "启", "啓": "启", "吳": "吴",
    "吶": "呐", "嘔": "呕", "員": "员", "嗚": "呜", "詠": "咏", "響": "响", "啞": "哑", "噠": "哒",
    "嗶": "哔", "噦": "哕", "嘩": "哗", "喲": "哟", "喚": "唤", "噴": "喷", "嗆": "呛", "嗜": "嗜",
    "嘍": "喽", "嘖": "啧", "嘗": "尝", "嚐": "尝", "嘸": "呒", "噁": "恶", "惡": "恶", "噹": "当",
    "當": "当", "嚶": "嘤", "囉": "啰", "囑": "嘱", "齧": "啮", "團": "团", "糰": "团", "園": "园",
    "囪": "囱", "圍": "围", "圖": "图", "國": "国", "圓": "圆", "聖": "圣", "場": "场", "壞": "坏",
    "塊": "块", "堅": "坚", "壇": "坛", "壩": "坝", "塢": "坞", "墳": "坟", "墜": "坠", "坰": "垧",
    "壘": "垒", "墾": "垦", "墊": "垫", "壠": "垄", "壟": "垄", "執": "执", "墮": "堕", "堯": "尧",
    "報": "报", "塗": "涂", "塵": "尘", "塹": "堑", "壙": "圹", "壯": "壮", "壺": "壶", "壽": "寿",
    "夠": "够", "夢": "梦", "頭": "头", "誇": "夸", "夾": "夹", "奪": "夺", "奮": "奋", "獎": "奖",
    "奧": "奥", "妝": "妆", "婦": "妇", "媽": "妈", "姦": "奸", "姪": "侄", "婁": "娄", "婭": "娅",
    "嬌": "娇", "娛": "娱", "嬰": "婴", "嬸": "婶", "孃": "娘", "孫": "孙", "學": "学", "寶": "宝",
    "實": "实", "寵": "宠", "審": "审", "憲": "宪", "寬": "宽", "賓": "宾", "寢": "寝", "寧": "宁",
    "寫": "写", "對": "对", "尋": "寻", "導": "导", "將": "将", "爾": "尔", "尷": "尴", "屍": "尸",
    "盡": "尽", "層": "层", "屆": "届", "屬": "属", "屢": "屡", "歲": "岁", "豈": "岂", "岡": "冈",
    "崗": "岗", "嶺": "岭", "嶽": "岳", "峽": "峡", "島": "岛", "崑": "昆", "崙": "仑", "嵐": "岚",
    "嶁": "嵝", "嶄": "崭", "嶇": "岖", "嶼": "屿", "巒": "峦", "巔": "巅", "巖": "岩", "幣": "币",
    "帥": "帅", "師": "师", "帳": "帐", "簾": "帘", "幫": "帮", "帶": "带", "幀": "帧", "幟": "帜",
    "幹": "干", "乾": "干", "廣": "广", "莊": "庄", "慶": "庆", "龐": "庞", "廢": "废", "庫": "库",
    "廄": "厩", "廟": "庙", "廡": "庑", "廬": "庐", "開": "开", "異": "异", "棄": "弃", "弒": "弑",
    "張": "张", "彌": "弥", "彎": "弯", "強": "强", "彊": "强", "彈": "弹", "歸": "归", "錄": "录",
    "彥": "彦", "彫": "雕", "徑": "径", "從": "从", "復": "复", "複": "复", "徵": "征", "徹": "彻",
    "憶": "忆", "懷": "怀", "態": "态", "總": "总", "戀": "恋", "恆": "恒", "恥": "耻", "惱": "恼",
    "悅": "悦", "懸": "悬", "悶": "闷", "驚": "惊", "愛": "爱", "慘": "惨", "慣": "惯", "慮": "虑",
    "慾": "欲", "憂": "忧", "憊": "惫", "憐": "怜", "懇": "恳", "應": "应", "懶": "懒", "懺": "忏",
    "懼": "惧", "懾": "慑", "戲": "戏", "戰": "战", "戶": "户", "撲": "扑", "擴": "扩", "掃": "扫",
    "揚": "扬", "擾": "扰", "搶": "抢", "護": "护", "擬": "拟", "攏": "拢", "揀": "拣", "擁": "拥",
    "攔": "拦", "擰": "拧", "撥": "拨", "擇": "择", "舉": "举", "摯": "挚", "挾": "挟", "損": "损",
    "撿": "捡", "換": "换", "搗": "捣", "捨": "舍", "據": "据", "捲": "卷", "掛": "挂", "採": "采",
    "擲": "掷", "撣": "掸", "摻": "掺", "揮": "挥", "搖": "摇", "攜": "携", "攝": "摄", "擺": "摆",
    "攤": "摊", "摺": "折", "撈": "捞", "撐": "撑", "撓": "挠", "撫": "抚", "撻": "挞", "擋": "挡",
    "擔": "担", "擠": "挤", "擱": "搁", "攢": "攒", "攪": "搅", "攬": "揽", "敘": "叙", "敗": "败",
    "數": "数", "敵": "敌", "斂": "敛", "斃": "毙", "齋": "斋", "斬": "斩", "斷": "断", "無": "无",
    "舊": "旧", "時": "时", "昇": "升", "晉": "晋", "曬": "晒", "晝": "昼", "暫": "暂", "暈": "晕",
    "暢": "畅", "曇": "昙", "曉": "晓", "曖": "暧", "曠": "旷", "書": "书", "會": "会", "術": "术",
    "樸": "朴", "機": "机", "殺": "杀", "雜": "杂", "權": "权", "條": "条", "來": "来", "楊": "杨",
    "極": "极", "構": "构", "樞": "枢", "棗": "枣", "槍": "枪", "楓": "枫", "標": "标", "棧": "栈",
    "欄": "栏", "樹": "树", "樣": "样", "檔": "档", "橋": "桥", "槳": "桨", "樁": "桩", "檢": "检",
    "棟": "栋", "棲": "栖", "橢": "椭", "榮": "荣", "樓": "楼", "樺": "桦", "橫": "横", "檜": "桧",
    "檻": "槛", "櫃": "柜", "檸": "柠", "櫻": "樱", "鬱": "郁", "歡": "欢", "歐": "欧", "欽": "钦",
    "歲": "岁", "殲": "歼", "殘": "残", "殞": "陨", "殤": "伤", "殼": "壳", "毀": "毁", "毆": "殴",
    "畢": "毕", "氣": "气", "氫": "氢", "漢": "汉", "湯": "汤", "溝": "沟", "沒": "没", "滄": "沧",
    "淚": "泪", "澤": "泽", "洩": "泄", "淺": "浅", "漿": "浆", "澆": "浇", "濁": "浊", "測": "测",
    "濟": "济", "瀏": "浏", "渾": "浑", "濃": "浓", "湧": "涌", "濤": "涛", "漲": "涨", "淪": "沦",
    "淵": "渊", "溫": "温", "游": "游", "遊": "游", "濕": "湿", "滅": "灭", "滾": "滚", "滯": "滞",
    "滿": "满", "漁": "渔", "漬": "渍", "漸": "渐", "潔": "洁", "潛": "潜", "潤": "润", "潰": "溃",
    "濫": "滥", "濱": "滨", "濺": "溅", "濾": "滤", "瀉": "泻", "瀋": "沈", "瀕": "濒", "瀝": "沥",
    "瀟": "潇", "灣": "湾", "燈": "灯", "靈": "灵", "災": "灾", "燦": "灿", "爐": "炉", "點": "点",
    "煉": "炼", "熾": "炽", "爍": "烁", "爛": "烂", "煩": "烦", "燒": "烧", "熱": "热", "煙": "烟",
    "煥": "焕", "燉": "炖", "營": "营", "燭": "烛", "爺": "爷", "牆": "墙", "牠": "它", "牽": "牵",
    "犧": "牺", "狀": "状", "猶": "犹", "獨": "独", "狹": "狭", "獅": "狮", "獄": "狱", "獵": "猎",
    "豬": "猪", "貓": "猫", "獻": "献", "獲": "获", "環": "环", "現": "现", "瑣": "琐", "瑪": "玛",
    "瑤": "瑶", "璽": "玺", "瓊": "琼", "甦": "苏", "蘇": "苏", "電": "电", "畫": "画", "當": "当",
    "疇": "畴", "療": "疗", "瘋": "疯", "瘍": "疡", "瘡": "疮", "癡": "痴", "癢": "痒", "癱": "瘫",
    "癲": "癫", "皺": "皱", "監": "监", "盤": "盘", "盪": "荡", "眾": "众", "著": "着", "睜": "睁",
    "瞞": "瞒", "瞭": "了", "矯": "矫", "磚": "砖", "確": "确", "碼": "码", "礦": "矿", "礙": "碍",
    "碩": "硕", "磯": "矶", "礎": "础", "禮": "礼", "祿": "禄", "禍": "祸", "禎": "祯", "禦": "御",
    "禪": "禅", "禱": "祷", "稱": "称", "稅": "税", "種": "种", "穩": "稳", "穀": "谷", "積": "积",
    "穎": "颖", "穢": "秽", "穫": "获", "窮": "穷", "窩": "窝", "窪": "洼", "窯": "窑", "窺": "窥",
    "竄": "窜", "競": "竞", "筆": "笔", "簽": "签", "籤": "签", "簡": "简", "節": "节", "範": "范",
    "築": "筑", "篩": "筛", "篤": "笃", "籠": "笼", "籌": "筹", "籃": "篮", "類": "类", "粵": "粤",
    "糧": "粮", "係": "系", "繫": "系", "紀": "纪", "約": "约", "紅": "红", "納": "纳", "紐": "纽",
    "純": "纯", "紙": "纸", "級": "级", "紛": "纷", "細": "细", "紳": "绅", "紹": "绍", "終": "终",
    "組": "组", "結": "结", "絕": "绝", "絞": "绞", "絡": "络", "給": "给", "絨": "绒", "統": "统",
    "絳": "绛", "繪": "绘", "綁": "绑", "經": "经", "綜": "综", "綠": "绿", "維": "维", "綱": "纲",
    "網": "网", "綴": "缀", "綵": "彩", "綸": "纶", "緊": "紧", "緒": "绪", "線": "线", "締": "缔",
    "編": "编", "緩": "缓", "緬": "缅", "緯": "纬", "練": "练", "緻": "致", "緣": "缘", "縛": "缚",
    "縫": "缝", "縮": "缩", "縱": "纵", "績": "绩", "繃": "绷", "織": "织", "繞": "绕", "繳": "缴",
    "繼": "继", "續": "续", "纏": "缠", "纜": "缆", "羅": "罗", "罰": "罚", "罵": "骂", "罷": "罢",
    "羈": "羁", "羨": "羡", "翹": "翘", "恥": "耻", "聞": "闻", "聯": "联", "聰": "聪", "聲": "声",
    "聳": "耸", "職": "职", "肅": "肃", "脈": "脉", "腦": "脑", "腳": "脚", "脫": "脱", "臉": "脸",
    "騰": "腾", "膚": "肤", "膠": "胶", "膩": "腻", "膽": "胆", "膿": "脓", "臟": "脏", "髒": "脏",
    "臥": "卧", "臺": "台", "檯": "台", "颱": "台", "艦": "舰", "艱": "艰", "豔": "艳", "藝": "艺",
    "蒼": "苍", "蘆": "芦", "蔥": "葱", "蓋": "盖", "蓮": "莲", "蔭": "荫", "蕭": "萧", "薩": "萨",
    "藍": "蓝", "藥": "药", "蘋": "苹", "蘿": "萝", "薑": "姜", "處": "处", "虛": "虚", "虜": "虏",
    "蟲": "虫", "雖": "虽", "蝦": "虾", "蝕": "蚀", "螢": "萤", "蟻": "蚁", "衝": "冲", "襲": "袭",
    "裝": "装", "裡": "里", "裏": "里", "補": "补", "褲": "裤", "見": "见", "規": "规", "視": "视",
    "覽": "览", "覺": "觉", "觀": "观", "觸": "触", "訂": "订", "計": "计", "訊": "讯", "討": "讨",
    "訓": "训", "記": "记", "訪": "访", "設": "设", "許": "许", "訴": "诉", "診": "诊", "註": "注",
    "証": "证", "證": "证", "評": "评", "詞": "词", "詢": "询", "試": "试", "詩": "诗", "話": "话",
    "該": "该", "詳": "详", "語": "语", "誤": "误", "說": "说", "誰": "谁", "課": "课", "調": "调",
    "談": "谈", "請": "请", "論": "论", "諸": "诸", "諺": "谚", "諾": "诺", "謀": "谋", "謂": "谓",
    "謎": "谜", "謝": "谢", "謠": "谣", "謹": "谨", "識": "识", "譜": "谱", "警": "警", "譯": "译",
    "議": "议", "譽": "誉", "讀": "读", "讓": "让", "讚": "赞", "贊": "赞", "貝": "贝", "貞": "贞",
    "負": "负", "財": "财", "貢": "贡", "貧": "贫", "貨": "货", "販": "贩", "貪": "贪", "貫": "贯",
    "責": "责", "貴": "贵", "貸": "贷", "費": "费", "貼": "贴", "貿": "贸", "賀": "贺", "資": "资",
    "賈": "贾", "賊": "贼", "賜": "赐", "賞": "赏", "賠": "赔", "賢": "贤", "賦": "赋", "質": "质",
    "賭": "赌", "賴": "赖", "賺": "赚", "購": "购", "賽": "赛", "贈": "赠", "贏": "赢", "趕": "赶",
    "趨": "趋", "跡": "迹", "蹤": "踪", "躍": "跃", "車": "车", "軌": "轨", "軒": "轩", "軟": "软",
    "較": "较", "載": "载", "輔": "辅", "輕": "轻", "輛": "辆", "輝": "辉", "輩": "辈", "輪": "轮",
    "輸": "输", "轉": "转", "轟": "轰", "辭": "辞", "辦": "办", "辯": "辩", "這": "这", "進": "进",
    "遠": "远", "違": "违", "連": "连", "遲": "迟", "逕": "径", "週": "周", "運": "运", "過": "过",
    "達": "达", "遙": "遥", "遜": "逊", "遞": "递", "適": "适", "遷": "迁", "選": "选", "遺": "遗",
    "邁": "迈", "還": "还", "邊": "边", "邏": "逻", "郵": "邮", "鄭": "郑", "鄰": "邻", "醬": "酱",
    "釀": "酿", "釋": "释", "釐": "厘", "針": "针", "釣": "钓", "鈣": "钙", "鈍": "钝", "鈔": "钞",
    "鐘": "钟", "鍾": "钟", "鋼": "钢", "鑰": "钥", "鈞": "钧", "鈕": "钮", "錢": "钱", "錦": "锦",
    "錫": "锡", "錯": "错", "鍋": "锅", "鍛": "锻", "鎮": "镇", "鏡": "镜", "鏈": "链", "鎖": "锁",
    "鐵": "铁", "鑄": "铸", "鑑": "鉴", "鑒": "鉴", "鑽": "钻", "長": "长", "門": "门", "閃": "闪",
    "閉": "闭", "閏": "闰", "閒": "闲", "間": "间", "閘": "闸", "鬧": "闹", "閨": "闺", "閥": "阀",
    "閣": "阁", "閱": "阅", "閹": "阉", "閻": "阎", "闊": "阔", "闌": "阑", "闖": "闯", "闡": "阐",
    "闢": "辟", "陣": "阵", "陰": "阴", "陳": "陈", "陸": "陆", "陽": "阳", "隊": "队", "階": "阶",
    "際": "际", "隨": "随", "險": "险", "隱": "隐", "隸": "隶", "隻": "只", "衹": "只", "難": "难",
    "雞": "鸡", "離": "离", "霧": "雾", "靜": "静", "鞏": "巩", "韋": "韦", "韓": "韩", "韻": "韵",
    "頁": "页", "頂": "顶", "頃": "顷", "項": "项", "順": "顺", "須": "须", "預": "预", "頑": "顽",
    "頒": "颁", "頓": "顿", "頗": "颇", "領": "领", "頰": "颊", "頸": "颈", "頻": "频", "顆": "颗",
    "題": "题", "額": "额", "顏": "颜", "願": "愿", "顛": "颠", "顧": "顾", "顫": "颤", "顯": "显",
    "風": "风", "飄": "飘", "飛": "飞", "飢": "饥", "饑": "饥", "飯": "饭", "飲": "饮", "飾": "饰",
    "飽": "饱", "飼": "饲", "餅": "饼", "館": "馆", "馬": "马", "馭": "驭", "馮": "冯", "馳": "驰",
    "馴": "驯", "駁": "驳", "駐": "驻", "駕": "驾", "駛": "驶", "駝": "驼", "驕": "骄", "驗": "验",
    "驛": "驿", "驟": "骤", "鬆": "松", "鬍": "胡", "鬥": "斗", "魚": "鱼", "魯": "鲁", "鮮": "鲜",
    "鯉": "鲤", "鯨": "鲸", "鳥": "鸟", "鳴": "鸣", "鴨": "鸭", "鴻": "鸿", "鵝": "鹅", "鶴": "鹤",
    "鷹": "鹰", "麥": "麦", "麵": "面", "黃": "黄", "齊": "齐", "齒": "齿", "齡": "龄", "龍": "龙",
    "龜": "龟", "纔": "才", "睏": "困", "臘": "腊", "鹵": "卤", "滷": "卤", "濛": "蒙", "矇": "蒙",
    "衊": "蔑", "麴": "曲", "癥": "症", "薦": "荐", "備": "备",
    "問": "问", "劍": "剑", "騎": "骑", "銀": "银", "銅": "铜", "餓": "饿", "劇": "剧", "鎧": "铠",
    "銳": "锐", "鋒": "锋", "鈴": "铃", "騙": "骗", "駿": "骏", "駒": "驹", "驢": "驴", "騾": "骡",
    "饒": "饶", "餡": "馅", "館": "馆", "餚": "肴", "饗": "飨", "餾": "馏", "饅": "馒", "饒": "饶"
  });

  function toSimplifiedChinese(str) {
    if (!str) return "";
    const input = String(str);
    for (let i = 0; i < input.length; i++) {
      const mapped = TRAD_TO_SIMP[input[i]];
      if (mapped) {
        let out = input.slice(0, i) + mapped;
        for (let j = i + 1; j < input.length; j++) {
          const ch = input[j];
          out += TRAD_TO_SIMP[ch] || ch;
        }
        return out;
      }
    }
    return input;
  }

  const HIRAGANA_RE = /[\u3040-\u309f]/;
  const KATAKANA_RE = /[\u30a0-\u30ff]/;
  const KANA_RE = /[\u3040-\u30ff]/;
  const KANA_OR_HANGUL_RE = /[\u3040-\u30ff\uac00-\ud7af]/;

  function hasJapaneseKana(text) {
    return KANA_RE.test(String(text || ""));
  }

  function isLikelyJapaneseText(text, options) {
    const s = String(text || "");
    if (!KANA_RE.test(s)) return false;
    const isOcr = Boolean(options && options.isOcr);
    let kanaCount = 0;
    let hiraCount = 0;
    let hanziCount = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code >= 0x3040 && code <= 0x309f) {
        kanaCount++;
        hiraCount++;
      } else if (code >= 0x30a0 && code <= 0x30ff) {
        kanaCount++;
      } else if (isHanziCode(code)) {
        hanziCount++;
      }
    }
    // On OCR output, a single stray Katakana noise mark (e.g. ー or ノ) inside >=4 Hanzi chars is OCR noise, not Japanese
    if (isOcr && hiraCount === 0 && kanaCount === 1 && hanziCount >= 4) {
      return false;
    }
    return kanaCount > 0;
  }

  /**
   * Preprocessing specifically for Chinese OCR output before Layer 1 dictionary matching:
   *  1. Collapses spurious spaces & newlines between CJK characters (e.g. "美 杜\n莎" -> "美杜莎")
   *  2. Normalizes full-width/half-width spaces & punctuation
   *  3. Converts Traditional Chinese -> Simplified Chinese
   */
  const CJK_CHAR_CLASS = "\\u3400-\\u9fff\\uf900-\\ufaff\\u3000-\\u303f\\uff00-\\uffef";
  const CJK_SPACE_CJK_RE = new RegExp(`([${CJK_CHAR_CLASS}])[ \\t\\r\\n\\u3000]+([${CJK_CHAR_CLASS}])`, "g");
  const CJK_SPACE_PUNCT_RE = new RegExp(`([${CJK_CHAR_CLASS}])[ \\t\\r\\n]+([,.;:!?~…\\-])`, "g");
  const PUNCT_SPACE_CJK_RE = new RegExp(`([,.;:!?~…\\-])[ \\t\\r\\n]+([${CJK_CHAR_CLASS}])`, "g");

  function preprocessChineseOcrText(raw) {
    let s = String(raw || "");
    if (!s.trim()) return "";

    // Strip zero-width & control chars, normalize line endings & full-width spaces
    s = s
      .replace(/[\u200b-\u200d\ufeff]/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\u3000/g, " ");

    // Collapse spaces/newlines between CJK characters (run twice to catch adjacent single-char gaps like "美 杜 莎")
    s = s.replace(CJK_SPACE_CJK_RE, "$1$2");
    s = s.replace(CJK_SPACE_CJK_RE, "$1$2");

    // Collapse spaces between CJK characters and punctuation
    s = s.replace(CJK_SPACE_PUNCT_RE, "$1$2");
    s = s.replace(PUNCT_SPACE_CJK_RE, "$1$2");

    // Normalize common half-width punctuation next to Hanzi into standard forms and normalize multi-spaces
    s = s
      .replace(/\n+/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\.{3,}/g, "…")
      .replace(/！+/g, "！")
      .replace(/？+/g, "？")
      .trim();

    // Convert Traditional -> Simplified before dictionary lookup
    s = toSimplifiedChinese(s);
    return s;
  }

  /**
   * Vietnamese Post-Processing Regex Layer:
   * Removes classic VietPhrase convert artifacts while preserving proper nouns and meaning.
   */
  const VN_POST_RULES = [
    // Strip stray dictionary metadata artifacts
    [/\(\*[^)]*\)/g, ""],
    [/[{}|]/g, ""],
    [/\(\s*\)|\[\s*\]/g, ""],
    // Classic standalone convert interjections (strictly when adjacent to sentence start / punctuation)
    [/(^|["“(\s])Ân(?=[,.!?;:…\s]*($|[,!?;:.…]))/g, "$1Ừ"],
    [/(^|["“(\s])ân(?=[,.!?;:…])/g, "$1ừ"],
    [/(^|["“(\s])Nga(?=[,!?;:.…])/g, "$1Ồ"],
    [/(^|["“(\s])nga(?=[,!?;:.…])/g, "$1ồ"],
    [/(^|["“(\s])Di(?=[,!?;:.…])/g, "$1Ủa"],
    [/(^|["“(\s])di(?=[,!?;:.…])/g, "$1ủa"],
    [/(^|["“(\s])Uy(?=[,!?;:.…])/g, "$1Này"],
    [/(^|["“(\s])uy(?=[,!?;:.…])/g, "$1này"],
    [/(^|["“(\s])Ách(?=[,!?;:.…])/g, "$1Ặc"],
    [/(^|["“(\s])ách(?=[,!?;:.…])/g, "$1ặc"],
    // Redundant convert fillers & awkward calques (using Unicode letter boundaries for Vietnamese diacritics)
    [/(?<!\p{L})chỉ là muốn(?!\p{L})/giu, "chỉ muốn"],
    [/(?<!\p{L})nghĩ muốn(?!\p{L})/giu, "muốn"],
    [/(?<!\p{L})nhưng là(?!\p{L})/giu, "nhưng"],
    [/(?<!\p{L})tuy nhiên là(?!\p{L})/giu, "tuy nhiên"],
    [/(?<!\p{L})xuống phía dưới(?!\p{L})/giu, "xuống dưới"],
    [/(?<!\p{L})lên phía trên(?!\p{L})/giu, "lên trên"],
    [/(?<!\p{L})vào phía trong(?!\p{L})/giu, "vào trong"],
    [/(?<!\p{L})ra phía ngoài(?!\p{L})/giu, "ra ngoài"],
    [/(?<!\p{L})cười đứng lên(?!\p{L})/giu, "bật cười"],
    [/(?<!\p{L})khóc đứng lên(?!\p{L})/giu, "bật khóc"],
    [/(?<!\p{L})nóng nảy đứng lên(?!\p{L})/giu, "nổi nóng lên"],
    [/(?<!\p{L})khẩn trương đứng lên(?!\p{L})/giu, "căng thẳng lên"],
    [/(?<!\p{L})đến tột cùng là(?!\p{L})/giu, "rốt cuộc là"],
    [/(?<!\p{L})không có biện pháp(?!\p{L})/giu, "không còn cách nào"],
    [/(?<!\p{L})một cái nháy mắt(?!\p{L})/giu, "trong chớp mắt"],
    [/(?<!\p{L})một bộ dáng(?!\p{L})/giu, "vẻ mặt"],
    [/(?<!\p{L})tại trong(?!\p{L})/giu, "trong"],
    [/(?<!\p{L})vẫn là không(?!\p{L})/giu, "vẫn không"],
    [/(?<!\p{L})nếu nhỡ mà nói(?!\p{L})/giu, "nếu"],
    [/(?<!\p{L})(trong|tại|ở|của|đã|không|đang|là|và|rất|cũng)\s+\1(?!\p{L})/giu, "$1"]
  ];

  /**
   * ThuanViet-only Post-Processing Rules:
   * Applied STRICTLY when thuanVietMode = true (Web / E-Commerce / Pixiv / Game).
   * NEVER applied in "novel" (Đọc truyện / VietPhrase) mode.
   */
  const THUAN_VIET_POST_RULES = [
    // Classic convert pronouns / possessives -> modern everyday Vietnamese
    [/(?<!\p{L})(của|với|cho|từ|bên|lên|xuống|về|giúp|nhìn|hỏi|bảo|nhớ|tin|cứu|nhờ)\s+ta(?!\p{L})/giu, "$1 tôi"],
    [/(^|[.!?…,:;]\s*["“(\[]?)(ta)(?=\s+(?:đang|đã|sẽ|không|chẳng|chỉ|muốn|cần|biết|thấy|nghe|nghĩ|nói|làm|phải|có|là|rất|thật|cũng|vẫn|đều|đừng|đặt|lấy|mua|bán|ăn|uống|đi|chạy|ngồi|đứng|nhớ|quên|hiểu|yêu|ghét|gặp|về|vào|ra|lên|xuống|đưa|cầm|nhận|cho|gửi|giữ|tìm|chờ|đợi|hỏi|trả|vừa|tự|cảm)(?!\p{L}))/giu, "$1tôi"],
    [/(?<!\p{L})(tự)\s+ta(?!\p{L})/giu, "$1 tôi"],
    [/(?<!\p{L})ngươi(?!\p{L})/giu, "bạn"],
    [/(?<!\p{L})hắn(?!\p{L})/giu, "anh ấy"],
    [/(?<!\p{L})nàng(?!\p{L})/giu, "cô ấy"],
    [/(?<!\p{L})bọn họ(?!\p{L})/giu, "họ"],
    [/(?<!\p{L})tại hạ(?!\p{L})/giu, "tôi"],
    [/(?<!\p{L})các hạ(?!\p{L})/giu, "bạn"],
    [/(?<!\p{L})bổn tọa(?!\p{L})/giu, "tôi"],
    [/(?<!\p{L})bản tọa(?!\p{L})/giu, "tôi"],

    // Everyday Hán-Việt nouns & family terms -> Thuần Việt
    [/(?<!\p{L})thanh âm(?!\p{L})/giu, "giọng nói"],
    [/(?<!\p{L})thân ảnh(?!\p{L})/giu, "bóng dáng"],
    [/(?<!\p{L})bằng hữu(?!\p{L})/giu, "bạn bè"],
    [/(?<!\p{L})hài tử(?!\p{L})/giu, "đứa trẻ"],
    [/(?<!\p{L})tiểu hài(?!\p{L})/giu, "em bé"],
    [/(?<!\p{L})phụ thân(?!\p{L})/giu, "bố"],
    [/(?<!\p{L})mẫu thân(?!\p{L})/giu, "mẹ"],
    [/(?<!\p{L})thê tử(?!\p{L})/giu, "vợ"],
    [/(?<!\p{L})nương tử(?!\p{L})/giu, "vợ"],
    [/(?<!\p{L})trượng phu(?!\p{L})/giu, "chồng"],
    [/(?<!\p{L})phu quân(?!\p{L})/giu, "chồng"],
    [/(?<!\p{L})huynh đệ(?!\p{L})/giu, "anh em"],
    [/(?<!\p{L})tỷ muội(?!\p{L})/giu, "chị em"],
    [/(?<!\p{L})nữ tử(?!\p{L})/giu, "cô gái"],
    [/(?<!\p{L})nam tử(?!\p{L})/giu, "chàng trai"],
    [/(?<!\p{L})thiếu nữ(?!\p{L})/giu, "cô gái trẻ"],
    [/(?<!\p{L})lão giả(?!\p{L})/giu, "ông lão"],
    [/(?<!\p{L})lão nhân(?!\p{L})/giu, "người già"],
    [/(?<!\p{L})nhi tử(?!\p{L})/giu, "con trai"],
    [/(?<!\p{L})nữ nhi(?!\p{L})/giu, "con gái"],
    [/(?<!\p{L})biện pháp(?!\p{L})/giu, "cách"],
    [/(?<!\p{L})thời điểm(?!\p{L})/giu, "lúc"],
    [/(?<!\p{L})địa phương(?!\p{L})/giu, "chỗ"],
    [/(?<!\p{L})cái này đồ vật(?!\p{L})/giu, "món đồ này"],
    [/(?<!\p{L})cái kia đồ vật(?!\p{L})/giu, "món đồ kia"],
    [/(?<!\p{L})thứ đồ vật(?!\p{L})/giu, "đồ vật"],
    [/(?<!\p{L})y phục(?!\p{L})/giu, "quần áo"],
    [/(?<!\p{L})gian phòng(?!\p{L})/giu, "căn phòng"],
    [/(?<!\p{L})thần sắc(?!\p{L})/giu, "sắc mặt"],
    [/(?<!\p{L})mục quang(?!\p{L})/giu, "ánh mắt"],
    [/(?<!\p{L})nhãn thần(?!\p{L})/giu, "ánh mắt"],
    [/(?<!\p{L})tâm trung(?!\p{L})/giu, "trong lòng"],
    [/(?<!\p{L})nội tâm(?!\p{L})/giu, "trong lòng"],
    [/(?<!\p{L})thời gian(?!\p{L})/giu, "thời gian"],
    [/(?<!\p{L})tinh lực(?!\p{L})/giu, "sức lực"],
    [/(?<!\p{L})khí lực(?!\p{L})/giu, "sức lực"],
    [/(?<!\p{L})tính mệnh(?!\p{L})/giu, "tính mạng"],
    [/(?<!\p{L})tình báo(?!\p{L})/giu, "thông tin"],
    [/(?<!\p{L})chân tướng(?!\p{L})/giu, "sự thật"],
    [/(?<!\p{L})sự thực(?!\p{L})/giu, "sự thật"],
    [/(?<!\p{L})ý niệm(?!\p{L})/giu, "ý nghĩ"],
    [/(?<!\p{L})tâm tư(?!\p{L})/giu, "suy nghĩ"],
    [/(?<!\p{L})hành tung(?!\p{L})/giu, "tung tích"],

    // Everyday Hán-Việt connectors, adverbs & adjectives -> Thuần Việt
    [/(?<!\p{L})bất quá(?!\p{L})/giu, "nhưng mà"],
    [/(?<!\p{L})cư nhiên(?!\p{L})/giu, "thế mà lại"],
    [/(?<!\p{L})tức khắc(?!\p{L})/giu, "ngay lập tức"],
    [/(?<!\p{L})lập khắc(?!\p{L})/giu, "ngay lập tức"],
    [/(?<!\p{L})đốn thời(?!\p{L})/giu, "ngay lập tức"],
    [/(?<!\p{L})tức thì(?!\p{L})/giu, "ngay lập tức"],
    [/(?<!\p{L})hoàn toàn không(?!\p{L})/giu, "chẳng hề"],
    [/(?<!\p{L})căn bản không(?!\p{L})/giu, "chẳng hề"],
    [/(?<!\p{L})nhất thời(?!\p{L})/giu, "lúc đó"],
    [/(?<!\p{L})tựa hồ(?!\p{L})/giu, "dường như"],
    [/(?<!\p{L})phảng phất(?!\p{L})/giu, "như thể"],
    [/(?<!\p{L})nguyên bản(?!\p{L})/giu, "vốn dĩ"],
    [/(?<!\p{L})nguyên lai(?!\p{L})/giu, "hóa ra"],
    [/(?<!\p{L})hết thảy(?!\p{L})/giu, "tất cả"],
    [/(?<!\p{L})chẳng qua là(?!\p{L})/giu, "chỉ là"],
    [/(?<!\p{L})đại hiệu(?!\p{L})/giu, "cỡ lớn"],
    [/(?<!\p{L})trung hiệu(?!\p{L})/giu, "cỡ vừa"],
    [/(?<!\p{L})tiểu hiệu(?!\p{L})/giu, "cỡ nhỏ"],
    [/(?<!\p{L})khả dụng(?!\p{L})/giu, "dùng được"],
    [/(?<!\p{L})bất tri bất giác(?!\p{L})/giu, "không hay không biết"],
    [/(?<!\p{L})hảo hảo(?!\p{L})/giu, "tử tế"],
    [/(?<!\p{L})cao hứng(?!\p{L})/giu, "vui vẻ"],
    [/(?<!\p{L})kỳ thật(?!\p{L})/giu, "thật ra"],
    [/(?<!\p{L})xác thực(?!\p{L})/giu, "đúng là"],
    [/(?<!\p{L})thập phần(?!\p{L})/giu, "rất"],
    [/(?<!\p{L})cực kỳ(?!\p{L})/giu, "cực kỳ"],
    [/(?<!\p{L})khả ái(?!\p{L})/giu, "dễ thương"],
    [/(?<!\p{L})mỹ lệ(?!\p{L})/giu, "xinh đẹp"],
    [/(?<!\p{L})tuấn mỹ(?!\p{L})/giu, "điển trai"],
    [/(?<!\p{L})chấn kinh(?!\p{L})/giu, "sững sờ"],
    [/(?<!\p{L})kinh ngạc(?!\p{L})/giu, "bất ngờ"],
    [/(?<!\p{L})phẫn nộ(?!\p{L})/giu, "tức giận"],
    [/(?<!\p{L})bi thương(?!\p{L})/giu, "đau buồn"],
    [/(?<!\p{L})trầm mặc(?!\p{L})/giu, "im lặng"],
    [/(?<!\p{L})minh bạch(?!\p{L})/giu, "hiểu rõ"],
    [/(?<!\p{L})nghi hoặc(?!\p{L})/giu, "thắc mắc"],
    [/(?<!\p{L})bảo hộ(?!\p{L})/giu, "bảo vệ"],
    [/(?<!\p{L})khẩn trương(?!\p{L})/giu, "căng thẳng"],
    [/(?<!\p{L})chậm rãi(?!\p{L})/giu, "từ từ"],
    [/(?<!\p{L})vô dụng(?!\p{L})/giu, "vô ích"],
    [/(?<!\p{L})hữu dụng(?!\p{L})/giu, "có ích"],
    [/(?<!\p{L})vô tội(?!\p{L})/giu, "oan ức"],
    [/(?<!\p{L})uy hiếp(?!\p{L})/giu, "đe dọa"],
    [/(?<!\p{L})khẩn cầu(?!\p{L})/giu, "cầu xin"],
    [/(?<!\p{L})thực tế bên trên(?!\p{L})/giu, "thật ra"]
  ];

  function resolveReadingMode(options) {
    if (!options || typeof options !== "object") return "novel";
    if (typeof options.readingMode === "string") {
      const m = options.readingMode.trim().toLowerCase();
      if (m === "hanviet" || m === "hv" || m === "han-viet") return "hanviet";
      if (m === "thuanviet" || m === "tv" || m === "thuan-viet") return "thuanviet";
      return "novel";
    }
    if (typeof options.thuanVietMode === "boolean") {
      return options.thuanVietMode ? "thuanviet" : "novel";
    }
    return "novel";
  }

  function resolveThuanVietMode(options) {
    return resolveReadingMode(options) === "thuanviet";
  }

  function postProcessVietnamese(raw, options) {
    let s = String(raw || "").normalize("NFC").trim();
    if (!s) return "";
    if (/[，。！？；：、]/.test(s)) {
      s = s
        .replace(/，/g, ", ")
        .replace(/。/g, ". ")
        .replace(/！/g, "! ")
        .replace(/？/g, "? ")
        .replace(/；/g, "; ")
        .replace(/：/g, ": ")
        .replace(/、/g, ", ");
    }

    for (let i = 0; i < VN_POST_RULES.length; i++) {
      s = s.replace(VN_POST_RULES[i][0], VN_POST_RULES[i][1]);
    }

    if (resolveThuanVietMode(options)) {
      for (let i = 0; i < THUAN_VIET_POST_RULES.length; i++) {
        s = s.replace(THUAN_VIET_POST_RULES[i][0], THUAN_VIET_POST_RULES[i][1]);
      }
    }

    // Punctuation & bracket spacing cleanup
    s = s
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([,.!?;:])/g, "$1")
      .replace(/([,!?;:])(?=\p{L})/gu, "$1 ")
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/\[\s+/g, "[")
      .replace(/\s+\]/g, "]")
      .replace(/\s+([.,!?;:])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim();

    // Capitalize first letter of sentence and after sentence-ending punctuation (. ! ?)
    if (s.length > 0 && /\p{L}/u.test(s[0])) {
      s = s[0].toUpperCase() + s.slice(1);
    }
    s = s.replace(/([.!?]\s+["“(\[]?)(\p{L})/gu, (_m, sep, ch) => sep + ch.toUpperCase());
    return s;
  }

  const CN_DIGITS = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "兩": 2,
    "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9
  };
  const CN_UNITS = { "十": 10, "百": 100, "千": 1000, "万": 10000, "萬": 10000, "亿": 100000000, "億": 100000000 };

  function parseChineseNumber(raw) {
    const str = String(raw || "").trim();
    if (!str) return null;
    if (/^\d+$/.test(str)) return str;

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
  const DIGIT_DAYS_RE = /(\d{1,5})\s*天(?![下上空气赋地道劫生然天堂庭宫界])/g;
  const DIGIT_DISCOUNT_RE = /(\d(?:\.\d)?)\s*折(?![磨叠损])/g;

  // Currency, large Chinese number units & e-commerce measure words (guarded by negative lookaheads)
  const DIGIT_QIANWAN_YUAN_RE = /(\d+(?:\.\d+)?)\s*千万元(?![旦素老气宵首帅凶勋年])/g;
  const DIGIT_QIANWAN_RE = /(\d+(?:\.\d+)?)\s*千万(?![不别莫])/g;
  const DIGIT_WAN_YUAN_RE = /(\d+(?:\.\d+)?)\s*万元(?![旦素老气宵首帅凶勋年])/g;
  const DIGIT_WAN_RE = /(\d+(?:\.\d+)?)\s*万(?![一岁物象事能分般元])/g;
  const DIGIT_YI_YUAN_RE = /(\d+(?:\.\d+)?)\s*亿元(?![旦素老气宵首帅凶勋年])/g;
  const DIGIT_YI_RE = /(\d+(?:\.\d+)?)\s*亿(?![万元])/g;
  const DIGIT_YUAN_RE = /(\d+(?:\.\d+)?)\s*元(?![旦素老气宵首帅凶勋年])/g;

  // Shopping measure words after digits (applied strictly in thuanVietMode)
  const DIGIT_SET_JIAN_RE = /(\d+(?:\.\d+)?)\s*件套/g;
  const DIGIT_JIAN_RE = /(\d+(?:\.\d+)?)\s*件(?![事案数品套])/g;
  const DIGIT_BAO_RE = /(\d+(?:\.\d+)?)\s*包(?![邮括含装裹])/g;
  const DIGIT_HE_ZHUANG_RE = /(\d+(?:\.\d+)?)\s*盒装/g;
  const DIGIT_HE_RE = /(\d+(?:\.\d+)?)\s*盒(?![装])/g;
  const DIGIT_PING_RE = /(\d+(?:\.\d+)?)\s*瓶(?![颈盖口])/g;
  const DIGIT_SHUANG_RE = /(\d+(?:\.\d+)?)\s*双(?![方重倍手眼脚层面开核])/g;
  const DIGIT_ZHANG_RE = /(\d+(?:\.\d+)?)\s*张(?![开扬狂望嘴口])/g;
  const DIGIT_CHOU_RE = /(\d+(?:\.\d+)?)\s*抽(?![象奖签烟筋])/g;

  function formatCleanDecimal(num) {
    if (!Number.isFinite(num)) return "";
    const rounded = Math.round(num * 10000) / 10000;
    return String(rounded);
  }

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

  function preprocessNumbersAndChapters(line, options) {
    if (!line || line.length < 2) return line;
    const thuanVietMode = resolveThuanVietMode(options);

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

    out = out.replace(DIGIT_DAYS_RE, (_m, dRaw) => `\u0001${dRaw} ngày\u0002`);
    out = out.replace(DIGIT_DISCOUNT_RE, (_m, zRaw) => {
      const z = Number(zRaw);
      if (!Number.isFinite(z) || z <= 0 || z >= 10) return _m;
      const off = Math.round((10 - z) * 10);
      return off > 0 ? `\u0001giảm ${off}%\u0002` : _m;
    });

    // Large number units & currency (run compound units like 千万元/万元 BEFORE 万/元)
    out = out.replace(DIGIT_QIANWAN_YUAN_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      return `\u0001${formatCleanDecimal(n * 10)} triệu Tệ\u0002`;
    });
    out = out.replace(DIGIT_QIANWAN_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      return `\u0001${formatCleanDecimal(n * 10)} triệu\u0002`;
    });
    out = out.replace(DIGIT_WAN_YUAN_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      if (!thuanVietMode) return `\u0001${nRaw} vạn tệ\u0002`;
      if (n >= 100) return `\u0001${formatCleanDecimal(n / 100)} triệu Tệ\u0002`;
      return `\u0001${formatCleanDecimal(n * 10)} nghìn Tệ\u0002`;
    });
    out = out.replace(DIGIT_WAN_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      if (!thuanVietMode) return `\u0001${nRaw} vạn\u0002`;
      if (n >= 100) return `\u0001${formatCleanDecimal(n / 100)} triệu\u0002`;
      return `\u0001${formatCleanDecimal(n * 10)} nghìn\u0002`;
    });
    out = out.replace(DIGIT_YI_YUAN_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      if (!thuanVietMode) return `\u0001${nRaw} ức tệ\u0002`;
      if (n >= 10) return `\u0001${formatCleanDecimal(n / 10)} tỷ Tệ\u0002`;
      return `\u0001${formatCleanDecimal(n * 100)} triệu Tệ\u0002`;
    });
    out = out.replace(DIGIT_YI_RE, (_m, nRaw) => {
      const n = Number(nRaw);
      if (!Number.isFinite(n)) return _m;
      if (!thuanVietMode) return `\u0001${nRaw} ức\u0002`;
      if (n >= 10) return `\u0001${formatCleanDecimal(n / 10)} tỷ\u0002`;
      return `\u0001${formatCleanDecimal(n * 100)} triệu\u0002`;
    });
    out = out.replace(DIGIT_YUAN_RE, (_m, nRaw) => `\u0001${nRaw} ${thuanVietMode ? "Tệ" : "tệ"}\u0002`);

    if (thuanVietMode) {
      out = out.replace(DIGIT_SET_JIAN_RE, (_m, nRaw) => `\u0001bộ ${nRaw} món\u0002`);
      out = out.replace(DIGIT_JIAN_RE, (_m, nRaw) => `\u0001${nRaw} chiếc\u0002`);
      out = out.replace(DIGIT_BAO_RE, (_m, nRaw) => `\u0001${nRaw} gói\u0002`);
      out = out.replace(DIGIT_HE_ZHUANG_RE, (_m, nRaw) => `\u0001${nRaw} hộp\u0002`);
      out = out.replace(DIGIT_HE_RE, (_m, nRaw) => `\u0001${nRaw} hộp\u0002`);
      out = out.replace(DIGIT_PING_RE, (_m, nRaw) => `\u0001${nRaw} chai\u0002`);
      out = out.replace(DIGIT_SHUANG_RE, (_m, nRaw) => `\u0001${nRaw} đôi\u0002`);
      out = out.replace(DIGIT_ZHANG_RE, (_m, nRaw) => `\u0001${nRaw} tờ\u0002`);
      out = out.replace(DIGIT_CHOU_RE, (_m, nRaw) => `\u0001${nRaw} tờ\u0002`);
    }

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

  function isChineseText(text, options) {
    const s = String(text || "");
    if (!containsHanzi(s)) return false;
    if (/[\uac00-\ud7af]/.test(s)) return false;
    if (isLikelyJapaneseText(s, options)) return false;
    return true;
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

  function isAsciiAlnum(ch) {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  }

  function countHanzi(str) {
    let count = 0;
    for (let i = 0; i < str.length; i++) {
      if (isHanziCode(str.charCodeAt(i))) count++;
    }
    return count;
  }

  function parseThuanVietKeyValueToTsv(rawText) {
    if (!rawText) return "";
    const lines = String(rawText).split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const k = toSimplifiedChinese(line.slice(0, eq).trim());
      const v = line.slice(eq + 1).trim();
      if (!k || !v) continue;
      const hc = countHanzi(k);
      if (hc >= 2 || (hc >= 1 && /[A-Za-z0-9]/.test(k) && k.length >= 2)) {
        out.push(`${k}\t${v}`);
      }
    }
    return out.join("\n");
  }

  /**
   * Detect entries in base `names.tsv.gz` that are clearly misfiled lowercase slang/common phrases
   * (e.g. `超级男人 -> siêu nhân`, `饿滴神 -> trời ơi`), while preserving camelCase brands (`iPhone`).
   */
  function isMisfiledLowercasePhrase(value) {
    if (!value) return false;
    if (/^[a-z][A-Z]/.test(value)) return false; // Preserve iPhone, eSports, YouTube, etc.
    return /^[a-zàáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/.test(value);
  }

  class VietPhraseEngine {
    constructor() {
      // Tier 1: Names Override (Western/Mythology/ACGN Standard Names — CompactTrie)
      this._namesOverride = CompactTrie.empty();
      this._namesOverrideMaxLenByFirstChar = new Map();
      // Tier 1.5: ThuanViet Override (thuanviet_override.tsv.gz — active in thuanviet mode only)
      this._thuanViet = CompactTrie.empty();
      // Tier 2: Base Names (names.tsv.gz, >= 2 chars only, Title Cased — CompactTrie)
      this._names = CompactTrie.empty();
      // Tier 3: VietPhrase Smooth (Curated natural Vietnamese overrides — CompactTrie)
      this._vpSmooth = CompactTrie.empty();
      // Tier 4: Base VietPhrase (vietphrase.tsv.gz, >= 2 chars + 197 whitelist ONLY — CompactTrie)
      this._vietPhrase = CompactTrie.empty();
      // Tier 5: LuatNhan (QuickTranslator `prefix{0}suffix=template` + 3-col TSV)
      this._lnIndex = { byPrefixChar: new Map(), bySuffixChar: new Map(), count: 0 };
      // Tier 6: Han-Viet / Phien Am (single char map for O(1) fallback)
      this._hanViet = new Map();
      // Keep raw HV/LN strings for snapshot export without reconstructing
      this._hvRaw = "";
      this._lnRaw = "";

      this._loaded = false;
      this._loadPromise = null;
      this._loadedFromCache = false;
      this._filterStats = {
        droppedSingleCharVp: 0,
        droppedSingleCharNames: 0,
        routedLowercaseNames: 0
      };
    }

    get stats() {
      const trieBytes =
        this._namesOverride.byteLength +
        this._thuanViet.byteLength +
        this._names.byteLength +
        this._vpSmooth.byteLength +
        this._vietPhrase.byteLength;
      return {
        loaded: this._loaded,
        loadedFromCache: this._loadedFromCache,
        namesOverrideCount: this._namesOverride.size,
        thuanVietCount: this._thuanViet.size,
        namesCount: this._names.size,
        vpSmoothCount: this._vpSmooth.size,
        vietPhraseCount: this._vietPhrase.size + this._vpSmooth.size,
        luatNhanCount: this._lnIndex.count,
        hanVietCount: this._hanViet.size,
        whitelistCount: WHITELIST_SIZE,
        trieBytes,
        droppedSingleCharVp: this._filterStats.droppedSingleCharVp,
        droppedSingleCharNames: this._filterStats.droppedSingleCharNames,
        routedLowercaseNames: this._filterStats.routedLowercaseNames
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

    _parseTsvIntoMap(tsvText, targetMap, options) {
      if (!tsvText) return;
      const overwrite = Boolean(options && options.overwrite);
      const allowEmpty = Boolean(options && options.allowEmpty);
      const transformKey = options && typeof options.transformKey === "function" ? options.transformKey : null;
      const transformValue = options && typeof options.transformValue === "function" ? options.transformValue : null;
      const filter = options && typeof options.filter === "function" ? options.filter : null;

      let pos = 0;
      const total = tsvText.length;
      while (pos < total) {
        let nl = tsvText.indexOf("\n", pos);
        if (nl === -1) nl = total;
        const tab = tsvText.indexOf("\t", pos);
        if (tab > pos && tab < nl) {
          let k = tsvText.slice(pos, tab).trim();
          let v = tsvText.slice(tab + 1, nl);
          if (v.length > 0 && v.charCodeAt(v.length - 1) === 13) {
            v = v.slice(0, -1);
          }
          if (k && (allowEmpty || v)) {
            if (transformKey) k = transformKey(k);
            if (k) {
              if (transformValue) v = transformValue(v, k);
              if (allowEmpty || v) {
                if (!filter || filter(k, v)) {
                  if (overwrite || !targetMap.has(k)) {
                    targetMap.set(k, v);
                  }
                }
              }
            }
          }
        }
        pos = nl + 1;
      }
    }

    _parseTsvIntoPairs(tsvText, outPairs, options) {
      if (!tsvText) return;
      const allowEmpty = Boolean(options && options.allowEmpty);
      const transformKey = options && typeof options.transformKey === "function" ? options.transformKey : null;
      const transformValue = options && typeof options.transformValue === "function" ? options.transformValue : null;
      const filter = options && typeof options.filter === "function" ? options.filter : null;

      let pos = 0;
      const total = tsvText.length;
      while (pos < total) {
        let nl = tsvText.indexOf("\n", pos);
        if (nl === -1) nl = total;
        const tab = tsvText.indexOf("\t", pos);
        if (tab > pos && tab < nl) {
          let k = tsvText.slice(pos, tab).trim();
          let v = tsvText.slice(tab + 1, nl);
          if (v.length > 0 && v.charCodeAt(v.length - 1) === 13) {
            v = v.slice(0, -1);
          }
          if (k && (allowEmpty || v)) {
            if (transformKey) k = transformKey(k);
            if (k) {
              if (transformValue) v = transformValue(v, k);
              if (allowEmpty || v) {
                if (!filter || filter(k, v)) {
                  outPairs.push([k, v]);
                }
              }
            }
          }
        }
        pos = nl + 1;
      }
    }

    _loadHanVietFromText(hvTsv) {
      this._hanViet.clear();
      this._hvRaw = hvTsv || "";
      if (!hvTsv) return;
      let pos = 0;
      const total = hvTsv.length;
      while (pos < total) {
        let nl = hvTsv.indexOf("\n", pos);
        if (nl === -1) nl = total;
        const tab = hvTsv.indexOf("\t", pos);
        if (tab > pos && tab < nl) {
          const ch = hvTsv.slice(pos, tab);
          let reading = hvTsv.slice(tab + 1, nl);
          if (reading.length > 0 && reading.charCodeAt(reading.length - 1) === 13) {
            reading = reading.slice(0, -1);
          }
          if (ch && reading && !this._hanViet.has(ch)) {
            this._hanViet.set(ch, takeFirstMeaning(reading));
          }
        }
        pos = nl + 1;
      }
    }

    /**
     * Load dictionaries from raw TSV/text directly into flat CSR `CompactTrie` instances.
     * Pre-filters garbage BEFORE creating any Trie nodes:
     *   - Drops single-char `vietphrase` entries NOT in the 197-word `whitelist.js`
     *   - Drops single-char `names` entries (e.g. `朋 -> Bằng`)
     *   - Routes all-lowercase misfiled `names` slang into `_vietPhrase` AFTER curated `vietphrase`
     *   - Strict override precedence:
     *       `names_override > names (clean) > thuanviet_override > CORE_VP_SMOOTH > vietphrase (2+ & whitelist) > hanviet`
     *     (Note: in `thuanviet` mode, `thuanviet_override` retains mode-specific top priority
     *      for modern e-commerce/brand overrides like `维达 -> Vinda`, while `names_override` wins in novel/hanviet.)
     */
    loadFromTexts(vpTsv, lnText, hvTsv, namesTsv, extra) {
      const opts = extra || {};
      this._namesOverrideMaxLenByFirstChar.clear();
      this._filterStats = {
        droppedSingleCharVp: 0,
        droppedSingleCharNames: 0,
        routedLowercaseNames: 0
      };

      // 1. Names Override (file override first, then built-in fallback; enforce Title Case)
      const namesOverrideMap = new Map();
      if (opts.namesOverrideTsv) {
        this._parseTsvIntoMap(opts.namesOverrideTsv, namesOverrideMap, {
          overwrite: true,
          transformKey: toSimplifiedChinese,
          transformValue: (v) => toProperTitleCase(takeFirstMeaning(v))
        });
      }
      for (let i = 0; i < CORE_NAMES_OVERRIDE.length; i++) {
        const [rawK, v] = CORE_NAMES_OVERRIDE[i];
        const k = toSimplifiedChinese(rawK);
        if (!namesOverrideMap.has(k)) {
          namesOverrideMap.set(k, toProperTitleCase(v));
        }
      }
      for (const k of namesOverrideMap.keys()) {
        this._registerLen(this._namesOverrideMaxLenByFirstChar, k);
      }
      this._namesOverride = CompactTrie.fromMap(namesOverrideMap);
      namesOverrideMap.clear();

      // 1.5. ThuanViet Override (first meaning only after `/` or `;`)
      const thuanVietMap = new Map();
      if (opts.thuanVietTsv) {
        this._parseTsvIntoMap(opts.thuanVietTsv, thuanVietMap, {
          overwrite: true,
          transformKey: toSimplifiedChinese,
          transformValue: takeFirstMeaning
        });
      }
      if (opts.thuanVietText) {
        this._parseTsvIntoMap(parseThuanVietKeyValueToTsv(opts.thuanVietText), thuanVietMap, {
          overwrite: true,
          transformKey: toSimplifiedChinese,
          transformValue: takeFirstMeaning
        });
      }
      this._thuanViet = CompactTrie.fromMap(thuanVietMap);
      thuanVietMap.clear();

      // 2. Base Names (>= 2 chars ONLY; lowercase misfiled slang buffered to route AFTER clean VietPhrase)
      //    Uses flat pair array (no intermediate Map hash table!) + stable sort dedup in CompactTrie.fromPairs.
      const namesPairs = [];
      const routedLowerNames = [];
      if (namesTsv) {
        let pos = 0;
        const total = namesTsv.length;
        while (pos < total) {
          let nl = namesTsv.indexOf("\n", pos);
          if (nl === -1) nl = total;
          const tab = namesTsv.indexOf("\t", pos);
          if (tab > pos && tab < nl) {
            const rawK = namesTsv.slice(pos, tab).trim();
            let rawV = namesTsv.slice(tab + 1, nl);
            if (rawV.length > 0 && rawV.charCodeAt(rawV.length - 1) === 13) rawV = rawV.slice(0, -1);
            if (rawK && rawV) {
              const k = toSimplifiedChinese(rawK);
              if (k.length < 2) {
                this._filterStats.droppedSingleCharNames++;
              } else {
                const firstMeaning = takeFirstMeaning(rawV);
                if (firstMeaning) {
                  if (isMisfiledLowercasePhrase(firstMeaning)) {
                    routedLowerNames.push([k, firstMeaning]);
                    this._filterStats.routedLowercaseNames++;
                  } else {
                    namesPairs.push([k, toProperTitleCase(firstMeaning)]);
                  }
                }
              }
            }
          }
          pos = nl + 1;
        }
      }
      this._names = CompactTrie.fromPairs(namesPairs, false);
      namesPairs.length = 0;

      // 3. VietPhrase Smooth (built-in curated smooth overrides + colloquial_ext + optional smooth file)
      const vpSmoothMap = new Map();
      for (let i = 0; i < CORE_VP_SMOOTH.length; i++) {
        const [rawK, v] = CORE_VP_SMOOTH[i];
        const k = toSimplifiedChinese(rawK);
        vpSmoothMap.set(k, takeFirstMeaning(v));
      }
      if (opts.colloquialExtTsv) {
        this._parseTsvIntoMap(opts.colloquialExtTsv, vpSmoothMap, {
          overwrite: false,
          transformKey: toSimplifiedChinese,
          transformValue: takeFirstMeaning
        });
      }
      if (opts.vpSmoothTsv) {
        this._parseTsvIntoMap(opts.vpSmoothTsv, vpSmoothMap, {
          overwrite: true,
          allowEmpty: true,
          transformKey: toSimplifiedChinese,
          transformValue: takeFirstMeaning
        });
      }
      this._vpSmooth = CompactTrie.fromMap(vpSmoothMap);
      vpSmoothMap.clear();

      // 4. Base VietPhrase: filter out single-char entries NOT in whitelist.js BEFORE Trie insertion!
      //    Pushed into flat pair array directly; ES2019 stable sort ensures clean VP entries ALWAYS
      //    appear before appended misfiled lowercase `names` slang when CompactTrie.fromPairs deduplicates.
      const vpPairs = [];
      if (vpTsv) {
        let dropped = 0;
        this._parseTsvIntoPairs(vpTsv, vpPairs, {
          allowEmpty: true,
          transformKey: toSimplifiedChinese,
          transformValue: takeFirstMeaning,
          filter: (k) => {
            if (k.length < 2 && !isWhitelistedSingleChar(k)) {
              dropped++;
              return false;
            }
            return true;
          }
        });
        this._filterStats.droppedSingleCharVp = dropped;
      }
      for (let i = 0; i < routedLowerNames.length; i++) {
        vpPairs.push(routedLowerNames[i]);
      }
      this._vietPhrase = CompactTrie.fromPairs(vpPairs, false);
      vpPairs.length = 0;

      // 5. Han-Viet (single-char fallback table)
      this._loadHanVietFromText(hvTsv);

      // 6. LuatNhan (supports BOTH QuickTranslator `prefix{0}suffix=template` AND 3-col TSV)
      this._lnRaw = lnText || "";
      this._lnIndex = lnText
        ? parseLuatNhanRules(lnText, toSimplifiedChinese)
        : { byPrefixChar: new Map(), bySuffixChar: new Map(), count: 0 };

      this._loaded =
        this._vietPhrase.size > 0 ||
        this._vpSmooth.size > 0 ||
        this._names.size > 0 ||
        this._hanViet.size > 0;
    }

    /**
     * Export compiled flat CSR binary snapshot (`VLTR`) for zero-copy IndexedDB persistence.
     */
    exportBinarySnapshot() {
      return {
        format: "csr-v1",
        namesOverrideBin: this._namesOverride.toBinary(),
        thuanVietBin: this._thuanViet.toBinary(),
        namesBin: this._names.toBinary(),
        vpSmoothBin: this._vpSmooth.toBinary(),
        vietPhraseBin: this._vietPhrase.toBinary(),
        hvTsv: this._hvRaw,
        lnRaw: this._lnRaw
      };
    }

    /**
     * Restore engine state directly from a compiled `csr-v1` snapshot via zero-copy TypedArray views.
     * Eliminates `.tsv.gz` decompression and Trie rebuilding on MV3 Service Worker wake-up.
     */
    loadFromBinarySnapshot(snap) {
      if (!snap || snap.format !== "csr-v1") return false;
      const no = CompactTrie.fromBinary(snap.namesOverrideBin);
      const tv = CompactTrie.fromBinary(snap.thuanVietBin);
      const nm = CompactTrie.fromBinary(snap.namesBin);
      const sm = CompactTrie.fromBinary(snap.vpSmoothBin);
      const vp = CompactTrie.fromBinary(snap.vietPhraseBin);
      if (!no || !tv || !nm || !sm || !vp) return false;

      this._namesOverride = no;
      this._thuanViet = tv;
      this._names = nm;
      this._vpSmooth = sm;
      this._vietPhrase = vp;
      this._namesOverrideMaxLenByFirstChar.clear();
      this._loadHanVietFromText(snap.hvTsv || "");
      this._lnRaw = snap.lnRaw || "";
      this._lnIndex = snap.lnRaw
        ? parseLuatNhanRules(snap.lnRaw, toSimplifiedChinese)
        : { byPrefixChar: new Map(), bySuffixChar: new Map(), count: 0 };

      this._loaded =
        this._vietPhrase.size > 0 ||
        this._vpSmooth.size > 0 ||
        this._names.size > 0 ||
        this._hanViet.size > 0;
      this._loadedFromCache = this._loaded;
      return this._loaded;
    }

    async ensureLoaded() {
      if (this._loaded) return;
      if (!this._loadPromise) {
        this._loadPromise = (async () => {
          // 1. Fast path: restore pre-compiled CSR binary snapshot from IndexedDB (zero-copy wake-up!)
          if (DictCacheMod && DictCacheMod.isIndexedDbAvailable()) {
            const snap = await DictCacheMod.loadSnapshot(DICT_CACHE_VERSION);
            if (snap) {
              if (snap.format === "csr-v1" && this.loadFromBinarySnapshot(snap)) {
                return;
              }
              if (snap.namesTsv || snap.hvTsv || snap.vpTsv) {
                this.loadFromTexts(snap.vpTsv, snap.lnRaw, snap.hvTsv, snap.namesTsv, {
                  namesOverrideTsv: snap.namesOverrideTsv,
                  vpSmoothTsv: snap.vpSmoothTsv,
                  thuanVietTsv: snap.thuanVietTsv
                });
                if (this._loaded) {
                  this._loadedFromCache = true;
                  return;
                }
              }
            }
          }

          // 2. Cold path: fetch compressed dictionaries
          const [vp, lnTsv, hv, names, namesOverrideTsv, vpSmoothTsv, thuanVietTsv, colloquialExtTsv] = await Promise.all([
            readGzipText("dict/vietphrase.tsv.gz").catch((err) => {
              console.warn("[VietLens][VP] Không tìm thấy dict/vietphrase.tsv.gz, chạy chế độ Smooth + Names + LuatNhan + HanViet:", err && err.message);
              return "";
            }),
            readGzipText("dict/luatnhan.tsv.gz").catch(() => ""),
            readGzipText("dict/hanviet.tsv.gz").catch(() => ""),
            readGzipText("dict/names.tsv.gz").catch(() => ""),
            readGzipText("dict/names_override.tsv.gz").catch(() => ""),
            readGzipText("dict/vietphrase_smooth.tsv.gz").catch(() => ""),
            readGzipText("dict/thuanviet_override.tsv.gz").catch(() => ""),
            readGzipText("dict/colloquial_ext.tsv.gz").catch(() => "")
          ]);

          this.loadFromTexts(vp, lnTsv, hv, names, { namesOverrideTsv, vpSmoothTsv, thuanVietTsv, colloquialExtTsv });

          // 3. Persist pre-filtered compiled CSR binary snapshot to IndexedDB asynchronously
          if (this._loaded && DictCacheMod && DictCacheMod.isIndexedDbAvailable()) {
            DictCacheMod.saveSnapshot(this.exportBinarySnapshot(), DICT_CACHE_VERSION).catch(() => {});
          }
        })().catch((err) => {
          this._loadPromise = null;
          throw err;
        });
      }
      await this._loadPromise;
    }

    _buildGlossaryTrie(glossary) {
      if (!Array.isArray(glossary) || glossary.length === 0) return null;
      const trie = new PrefixTrie();
      for (let i = 0; i < glossary.length; i++) {
        const g = glossary[i];
        if (!g || !g.source || !g.target) continue;
        const src = String(g.source).trim();
        const dst = String(g.target).trim();
        if (!src || !dst) continue;
        trie.set(src, dst, true);
        const simp = toSimplifiedChinese(src);
        if (simp !== src) trie.set(simp, dst, true);
      }
      return trie.size > 0 ? trie : null;
    }

    _maxPhraseLenAt(str, pos, mode) {
      const thuanVietMode = mode === "thuanviet";
      const hanVietMode = mode === "hanviet";
      let m = Math.max(
        this._namesOverride.maxMatchLength(str, pos),
        this._names.maxMatchLength(str, pos)
      );
      if (hanVietMode) return m;
      if (thuanVietMode) {
        const tvLen = this._thuanViet.maxMatchLength(str, pos);
        if (tvLen > m) m = tvLen;
      }
      const smLen = this._vpSmooth.maxMatchLength(str, pos);
      if (smLen > m) m = smLen;
      const vpLen = this._vietPhrase.maxMatchLength(str, pos);
      if (vpLen > m) m = vpLen;
      return m;
    }

    /**
     * Returns true when a trigger char (被/把/将/在/的/中/里...) at `pos` is enclosed inside
     * a known multi-character dictionary entry (e.g. `被` inside `烘被除螨` or `的` inside `的士`).
     * For `的`, pronoun+的 compounds ending at `pos` (like `我的` in `我的剑`) are allowed to invert.
     */
    _isCoveredByDictPhrase(str, pos, mode, glossTrie) {
      if (pos < 0 || pos >= str.length) return false;
      const ch = str[pos];
      const isDe = ch === "的";
      const minStart = Math.max(0, pos - 6);
      for (let start = minStart; start <= pos; start++) {
        const c = str.charCodeAt(start);
        if (c === 1 || c === 2) continue;
        let maxLen = this._maxPhraseLenAt(str, start, mode);
        if (glossTrie) {
          const glLen = glossTrie.maxMatchLength(str, start);
          if (glLen > maxLen) maxLen = glLen;
        }
        if (maxLen < 2) continue;
        const end = start + maxLen;
        if (isDe) {
          // Only block `的` when the phrase extends past `的` (e.g. `的士`, `目的`), not `我的`/`他的`
          if (end > pos + 1) return true;
        } else if (start < pos ? end > pos : end > pos + 1) {
          return true;
        }
      }
      return false;
    }

    /**
     * QuickTranslator lookahead: if matching `phraseLen` at `startIndex` would slice through
     * a strictly longer phrase starting at `startIndex + 1 .. startIndex + phraseLen - 1`, yield.
     */
    _isLongestAtPosition(str, startIndex, phraseLen, mode) {
      if (phraseLen < 2) return true;
      const threshold = Math.max(phraseLen, 2);
      const end = startIndex + phraseLen - 1;
      for (let pos = startIndex + 1; pos <= end; pos++) {
        const c = str.charCodeAt(pos);
        if (c === 1 || c === 2) break;
        if (this._maxPhraseLenAt(str, pos, mode) > threshold) {
          return false;
        }
      }
      return true;
    }

    /**
     * Strict Maximal Matching (Longest Prefix Match) across tiered PrefixTries.
     * Priority order on equal length:
     *   - Hán-Việt mode: Glossary (0) > NamesOverride (1) > Names >=2 (2) > HanViet fallback
     *   - Thuần Việt mode: Glossary (0) > ThuanVietOverride >=2 (1) > NamesOverride (1.5) > Names >=2 (2)
     *                      > VietPhraseSmooth >=2 (3) > VietPhrase >=2 (4) > Single-Char Whitelist (5) > HanViet
     *   - Novel mode: Glossary (0) > NamesOverride (1) > Names >=2 (2)
     *                 > VietPhraseSmooth >=2 (3) > VietPhrase >=2 (4) > Novel single-char pronouns/particles (5) > HanViet
     */
    _matchBestAt(str, i, glossTrie, mode) {
      const thuanVietMode = mode === "thuanviet";
      const hanVietMode = mode === "hanviet";

      // Tier 0: User Glossary (always highest priority)
      if (glossTrie) {
        const gl = glossTrie.matchLongest(str, i, 1);
        if (gl) return gl;
      }

      // Collect longest match from each active Trie (O(L) each, zero slice allocations)
      const candidates = [];
      const noHit = this._namesOverride.matchLongest(str, i, 1);
      if (noHit) candidates.push({ val: noHit.val, len: noHit.len, prio: 1.5 });

      const nmHit = this._names.matchLongest(str, i, 2); // >= 2 chars only!
      if (nmHit) candidates.push({ val: nmHit.val, len: nmHit.len, prio: 2 });

      if (!hanVietMode) {
        if (thuanVietMode) {
          const tvHit = this._thuanViet.matchLongest(str, i, 2);
          if (tvHit) candidates.push({ val: tvHit.val, len: tvHit.len, prio: 1 });
        }
        const smHit = this._vpSmooth.matchLongest(str, i, 2);
        if (smHit) candidates.push({ val: smHit.val, len: smHit.len, prio: 3 });

        const vpHit = this._vietPhrase.matchLongest(str, i, 2);
        if (vpHit) candidates.push({ val: vpHit.val, len: vpHit.len, prio: 4 });
      }

      if (candidates.length > 0) {
        // Sort longest first, then strictly by lowest priority number
        candidates.sort((a, b) => (b.len !== a.len ? b.len - a.len : a.prio - b.prio));
        for (let c = 0; c < candidates.length; c++) {
          const cand = candidates[c];
          // Exact override tiers (NamesOverride) don't yield to shorter lookaheads; others respect maximal matching
          if (cand.prio <= 1.5 && cand.len >= 2) {
            return { val: cand.val, len: cand.len };
          }
          if (cand.len === 1 || this._isLongestAtPosition(str, i, cand.len, mode)) {
            return { val: cand.val, len: cand.len };
          }
        }
      }

      // Single-character handling (STRICT Whitelist in Thuần Việt mode!)
      if (!hanVietMode) {
        const ch = str[i];
        const wlMeaning = getWhitelistedSingleMeaning(ch, thuanVietMode);
        if (wlMeaning !== null) {
          return { val: wlMeaning, len: 1 };
        }
        // Novel mode only: allow curated single-char entries from VietPhraseSmooth/VietPhrase
        // (Thuần Việt mode strictly blocks non-whitelisted single Hanzi -> falls back to Hán-Việt!)
        if (!thuanVietMode) {
          const sm1 = this._vpSmooth.get(ch);
          if (sm1 !== undefined) return { val: sm1, len: 1 };
          const vp1 = this._vietPhrase.get(ch);
          if (vp1 !== undefined) return { val: vp1, len: 1 };
        }
      }

      return null;
    }

    _matchMixedCompoundAt(str, i, glossTrie, mode) {
      const ch = str[i];
      if (isAsciiAlnum(ch) && i > 0 && isAsciiAlnum(str[i - 1])) {
        return null;
      }
      if (glossTrie) {
        const gl = glossTrie.matchLongest(str, i, 2);
        if (gl) return gl;
      }
      if (mode === "thuanviet") {
        const tv = this._thuanViet.matchLongest(str, i, 2);
        if (tv) return tv;
      }
      const no = this._namesOverride.matchLongest(str, i, 2);
      if (no) return no;
      return null;
    }

    getHanVietChar(ch) {
      if (this._hanViet.has(ch)) return this._hanViet.get(ch);
      const simp = TRAD_TO_SIMP[ch];
      if (simp && this._hanViet.has(simp)) return this._hanViet.get(simp);
      return null;
    }

    _translateTokensOnly(segment, glossTrie, mode, alreadySimplified) {
      const normalized = alreadySimplified ? segment : toSimplifiedChinese(segment);
      const out = [];
      let i = 0;

      while (i < normalized.length) {
        const ch = normalized[i];
        const code = ch.charCodeAt(0);
        if (!isHanziCode(code)) {
          if (PUNCTUATION_MAP.has(ch)) {
            out.push(PUNCTUATION_MAP.get(ch).trim());
            i++;
            continue;
          }
          const mixedHit = this._matchMixedCompoundAt(normalized, i, glossTrie, mode);
          if (mixedHit !== null) {
            if (mixedHit.val && mixedHit.val !== "()" && mixedHit.val !== "[]") {
              out.push(mixedHit.val);
            }
            i += mixedHit.len;
            continue;
          }
          out.push(ch);
          i++;
          continue;
        }

        const hit = this._matchBestAt(normalized, i, glossTrie, mode);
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

    _translateSmoothChunk(chunk, glossTrie, mode) {
      if (!chunk) return "";
      const parts = [];
      let idx = 0;
      while (idx < chunk.length) {
        const s = chunk.indexOf("\u0001", idx);
        if (s === -1) {
          const t = this._translateTokensOnly(chunk.slice(idx), glossTrie, mode);
          if (t) parts.push(t);
          break;
        }
        if (s > idx) {
          const t = this._translateTokensOnly(chunk.slice(idx, s), glossTrie, mode);
          if (t) parts.push(t);
        }
        const e = chunk.indexOf("\u0002", s + 1);
        if (e === -1) {
          const t = this._translateTokensOnly(chunk.slice(s + 1), glossTrie, mode);
          if (t) parts.push(t);
          break;
        }
        parts.push(chunk.slice(s + 1, e));
        idx = e + 1;
      }
      return parts.join(" ").replace(/\s{2,}/g, " ").trim();
    }

    _translateSingleLine(line, glossTrie, mode) {
      const thuanVietMode = mode === "thuanviet";
      const hanVietMode = mode === "hanviet";

      // Step 1: Normalize Traditional Chinese -> Simplified BEFORE any lookup
      const simplifiedLine = toSimplifiedChinese(line);

      // Step 2: Numbers, chapters, dates, currency (skipped in pure Hán-Việt mode)
      const withNumbers = hanVietMode
        ? simplifiedLine
        : preprocessNumbersAndChapters(simplifiedLine, { thuanVietMode });

      // Step 2.5: Normalize variable-length expressive interjections & SFX (skipped in pure Hán-Việt mode)
      const withSfx = !hanVietMode && SfxNormalizerMod && typeof SfxNormalizerMod.normalizeChineseSfx === "function"
        ? SfxNormalizerMod.normalizeChineseSfx(withNumbers, { useSentinels: true })
        : withNumbers;

      // Step 3: Heuristic Proper Name Detection (locks unseen names like 白云宗, 林风师兄 -> Title-Cased HV)
      const withHeuristicNames = lockHeuristicNames(withSfx, {
        getHanVietChar: (c) => this.getHanVietChar(c),
        knownNameTrie: this._names,
        vpTrie: this._vietPhrase,
        hasGlossaryKey: glossTrie ? (k) => glossTrie.has(k) : null,
        hanVietMode
      });

      // Step 4: Grammar Inversion Engine (`除了...之外`, `在...中/里/上/下`, `把/将`, `被`, `的`)
      const withGrammar = hanVietMode
        ? withHeuristicNames
        : applyGrammarInversions(withHeuristicNames, {
            containsHanzi,
            thuanVietMode,
            hanVietMode,
            isInsideDictPhrase: (str, pos) => this._isCoveredByDictPhrase(str, pos, mode, glossTrie),
            translateTokensOnly: (seg) => this._translateTokensOnly(seg, glossTrie, mode, true),
            translateSmoothChunk: (seg) => this._translateSmoothChunk(seg, glossTrie, mode)
          });

      // Step 5: QuickTranslator LuatNhan rule engine (`prefix{0}suffix=template`)
      const preprocessed = hanVietMode
        ? withGrammar
        : applyLuatNhan(
            withGrammar,
            this._lnIndex,
            (arg) => this._translateTokensOnly(arg, glossTrie, mode, true),
            containsHanzi,
            3
          );

      // Step 6: Linear Maximal Matching pass across Tiered PrefixTries
      const out = [];
      let i = 0;
      let needSpace = false;

      const appendWord = (word) => {
        if (!word) return;
        const clean = word.trim();
        if (!clean || clean === "()" || clean === "[]") return;
        if (clean === "+" && out.length > 0 && out[out.length - 1] !== " ") {
          out.push(clean);
          needSpace = true;
          return;
        }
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
          const mixedHit = this._matchMixedCompoundAt(preprocessed, i, glossTrie, mode);
          if (mixedHit !== null) {
            appendWord(mixedHit.val);
            i += mixedHit.len;
            continue;
          }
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

        const hit = this._matchBestAt(preprocessed, i, glossTrie, mode);
        if (hit !== null) {
          appendWord(hit.val);
          i += hit.len;
        } else {
          const hv = this.getHanVietChar(ch);
          appendWord(hv || ch);
          i++;
        }
      }

      // Final Step: Vietnamese Post-Processing Regex cleanup & punctuation spacing
      return postProcessVietnamese(out.join(""), { readingMode: mode, thuanVietMode });
    }

    translate(input, glossary, options) {
      const text = String(input || "");
      if (!text.trim()) return "";
      if (!containsHanzi(text)) return text.trim();
      if (isLikelyJapaneseText(text, options)) return text.trim();

      const glossTrie = this._buildGlossaryTrie(glossary);
      const isOcr = Boolean(options && options.isOcr);
      const mode = resolveReadingMode(options);
      const normalizedInput = isOcr ? preprocessChineseOcrText(text) : text;
      const lines = normalizedInput.replace(/\r\n/g, "\n").split("\n");
      const outLines = [];
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        outLines.push(this._translateSingleLine(trimmed, glossTrie, mode));
      }
      return outLines.join("\n");
    }

    translateBatch(texts, glossary, options) {
      const glossTrie = this._buildGlossaryTrie(glossary);
      const isOcr = Boolean(options && options.isOcr);
      const mode = resolveReadingMode(options);
      const out = new Array(texts.length);
      for (let i = 0; i < texts.length; i++) {
        const raw = String(texts[i] || "").trim();
        if (!raw) {
          out[i] = "";
          continue;
        }
        if (!containsHanzi(raw) || isLikelyJapaneseText(raw, options)) {
          out[i] = raw;
          continue;
        }
        const normalizedInput = isOcr ? preprocessChineseOcrText(raw) : raw;
        const lines = normalizedInput.replace(/\r\n/g, "\n").split("\n");
        const translatedLines = [];
        for (let l = 0; l < lines.length; l++) {
          const trimmed = lines[l].trim();
          if (!trimmed) continue;
          translatedLines.push(this._translateSingleLine(trimmed, glossTrie, mode));
        }
        out[i] = translatedLines.join("\n") || raw;
      }
      return out;
    }
  }

  return {
    VietPhraseEngine,
    PrefixTrie,
    CompactTrie,
    DICT_CACHE_VERSION,
    containsHanzi,
    isChineseText,
    isHanziCode,
    hasJapaneseKana,
    isLikelyJapaneseText,
    toSimplifiedChinese,
    preprocessChineseOcrText,
    postProcessVietnamese,
    parseChineseNumber,
    parseThuanVietKeyValueToTsv,
    parseLuatNhanRules,
    resolveReadingMode,
    resolveThuanVietMode,
    isWhitelistedSingleChar,
    takeFirstMeaning,
    toProperTitleCase,
    lockHeuristicNames,
    toHanVietTitle,
    readGzipText
  };
});
