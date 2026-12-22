#!/usr/bin/env node
/**
 * Build neutral colloquial & SFX extension dictionaries from 4 real open datasets in /tmp/vl_sources:
 *   1. EhTagTranslation/DatabaseReleases (`ehtag_db.text.json.gz`) — namespaces: female, male, mixed, other
 *   2. nanoskript/jp-onomatopoeia (`jp_onomatopoeia.json`) — Japanese manga onomatopoeia & SFX
 *   3. yuboxie/chime (`chime_full.json`) — Chinese internet slang & homophonic puns
 *   4. CC-CEDICT (`cedict.txt.gz`) — entries tagged `slang` or `coll.`
 *
 * Outputs:
 *   - VietLensExtension/dict/colloquial_ext.tsv.gz  (Chinese key -> natural Vietnamese)
 *   - VietLensExtension/dict/javi_sfx_ext.tsv.gz    (Japanese kana SFX -> natural Vietnamese)
 *
 * Run with: npx --yes tsx scripts/build-colloquial-ext.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const SRC_DIR = "/tmp/vl_sources";
const DICT_DIR = path.resolve(process.cwd(), "VietLensExtension/dict");

function readGzLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8").split(/\r?\n/);
}

function readTsvMap(gzPath) {
  const map = new Map();
  for (const line of readGzLines(gzPath)) {
    const t = line.indexOf("\t");
    if (t <= 0) continue;
    const k = line.slice(0, t).trim();
    const v = line.slice(t + 1).trim();
    if (k && v && !map.has(k)) map.set(k, v.split(/[\/;]/)[0].trim());
  }
  return map;
}

function stripEmojiAndMd(str) {
  return String(str || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasHanzi(s) {
  return /[\u3400-\u9fff]/.test(s);
}

// Curated natural Vietnamese mappings for high-frequency English manga/SFX/slang glosses
const BAD_ENVI_SKIP = new Set([
  "不会", "一块", "不行了", "东大", "一号", "不儿", "不分", "一水儿", "下毛毛雨", "丁丁"
]);

const EN_GLOSS_TO_VI = new Map([
  // Common manga tag terms (neutral, concise)
  ["glasses", "đeo kính"],
  ["twintails", "tóc hai bím"],
  ["ponytail", "tóc đuôi ngựa"],
  ["short hair", "tóc ngắn"],
  ["long hair", "tóc dài"],
  ["swimsuit", "đồ bơi"],
  ["schoolgirl uniform", "đồng phục nữ sinh"],
  ["schoolboy uniform", "đồng phục nam sinh"],
  ["maid", "hầu gái"],
  ["nurse", "y tá"],
  ["kimono", "kimono"],
  ["yukata", "yukata"],
  ["stockings", "tất dài"],
  ["pantyhose", "quần tất"],
  ["kneehighs", "tất ngang gối"],
  ["lingerie", "đồ lót"],
  ["bikini", "bikini"],
  ["blush", "đỏ mặt"],
  ["sweating", "toát mồ hôi"],
  ["tears", "rơi nước mắt"],
  ["kissing", "hôn nhau"],
  ["hugging", "ôm nhau"],
  ["sleeping", "đang ngủ"],
  ["drunk", "say rượu"],
  ["yandere", "yandere"],
  ["tsundere", "tsundere"],
  ["kuudere", "kuudere"],
  ["tomboy", "cô nàng cá tính"],
  ["gyaru", "gyaru"],
  ["elf", "tinh linh"],
  ["demon girl", "quỷ nữ"],
  ["angel", "thiên thần"],
  ["vampire", "ma cà rồng"],
  ["fox girl", "hồ ly"],
  ["catgirl", "miêu nữ"],
  ["bunny girl", "cô gái thỏ"],
  ["ghost", "hồn ma"],
  ["teacher", "giáo viên"],
  ["student", "học sinh"],
  ["childhood friend", "bạn thuở nhỏ"],
  ["big sister", "chị gái"],
  ["little sister", "em gái"],
  ["big brother", "anh trai"],
  ["little brother", "em trai"],
  ["crossdressing", "giả trang khác giới"],
  ["gender bender", "chuyển giới"],
  ["body swap", "hoán đổi thân xác"],
  ["time stop", "ngưng đọng thời gian"],
  ["mind control", "kiểm soát tâm trí"],
  ["hypnosis", "thôi miên"],
  ["cosplay", "cosplay"],
  ["full color", "truyện màu"],
  ["uncensored", "bản không che"],
  ["mosaic censorship", "che mờ ô vuông"],
  ["decensored", "đã gỡ che"],
  ["webtoon", "webtoon"],
  ["doujinshi", "đồng nhân"],
  ["oneshot", "truyện ngắn một tập"],
  ["anthology", "tuyển tập"],
  ["rough translation", "bản dịch thô"],
  ["translated", "đã dịch"],
  ["tankoubon", "tập sách in"],
  ["monochrome", "đen trắng"],
  ["dakimakura", "gối ôm"],
  ["artbook", "sách tranh"],
  ["multi-work series", "bộ nhiều phần"],
  ["sole female", "chỉ một nữ"],
  ["sole male", "chỉ một nam"],
  ["group", "nhiều người"],
  ["story arc", "tuyến truyện"],
  ["comedy", "hài hước"],
  ["drama", "chính kịch"],
  ["romance", "lãng mạn"],
  ["dark skin", "da ngăm"],
  ["tanlines", "vết rám nắng"],
  ["scar", "vết sẹo"],
  ["bandages", "băng gạc"],
  ["collar", "vòng cổ"],
  ["choker", "vòng cổ choker"],
  ["apron", "tạp dề"],
  ["boots", "giày bốt"],
  ["high heels", "giày cao gót"],
  ["gloves", "găng tay"],
  ["hat", "mũ"],
  ["ribbon", "ruy băng"],
  ["wings", "đôi cánh"],
  ["horns", "sừng"],
  ["tail", "đuôi"],
  ["pointed ears", "tai nhọn"],
  ["fangs", "răng nanh"],
  ["heterochromia", "hai màu mắt"],
  ["blindfold", "bịt mắt"],
  ["mask", "mặt nạ"],
  ["halo", "vòng hào quang"],
  ["tattoo", "hình xăm"],
  ["piercing", "khuyên"],
  ["freckles", "tàn nhang"],
  ["muscular", "cơ bắp"],
  ["tall", "cao ráo"],
  ["short", "nhỏ nhắn"],
  ["petite", "nhỏ nhắn"],
  ["slim", "thon gọn"],
  ["cheating", "ngoại tình"],
  ["netorare", "bị cướp người yêu"],
  ["vanilla", "thuần ái"],
  ["harem", "hậu cung"],
  ["reverse harem", "nghịch hậu cung"],
  ["yuri", "bách hợp"],
  ["yaoi", "đam mỹ"],
  ["femdom", "nữ chiếm ưu thế"],
  ["maledom", "nam chiếm ưu thế"],
  ["bondage", "trói buộc"],
  ["exhibitionism", "phơi bày"],
  ["voyeurism", "nhìn lén"],
  ["blackmail", "tống tiền"],
  ["hidden cam", "quay lén"],
  ["sweat", "mồ hôi"],
  ["drooling", "chảy nước miếng"],
  ["ahegao", "ahegao"],
  ["heart-shaped pupils", "đồng tử hình tim"],
  ["trembling", "run rẩy"],
  ["panting", "thở dốc"],
  ["moaning", "rên khẽ"],
  ["sighing", "thở dài"],
  ["kiss", "nụ hôn"],
  ["hug", "ôm"],
  ["slap", "tát"],
  ["gasp", "há hốc"],
  ["yawn", "ngáp"],
  ["laugh", "cười"],
  ["chuckle", "cười khẽ"],
  ["giggle", "cười khúc khích"],
  ["sob", "khóc nức nở"],
  ["sniff", "sụt sùi"],
  ["shiver", "rùng mình"],
  ["gulp", "nuốt nước bọt"],
  ["heartbeat", "nhịp tim"],
  ["thump", "thình thịch"],
  ["bang", "rầm"],
  ["crash", "rầm"],
  ["boom", "ầm"],
  ["splash", "tõm"],
  ["drip", "tách"],
  ["rustle", "sột soạt"],
  ["creak", "cọt kẹt"],
  ["click", "tách"],
  ["snap", "tách"],
  ["whoosh", "vút"],
  ["swoosh", "vèo"],
  ["crack", "rắc"],
  ["pop", "bụp"],
  ["boing", "tưng"],
  ["thud", "bịch"],
  ["clap", "bốp"],
  ["knock", "cốc cốc"],
  ["ring", "reng reng"],
  ["buzz", "vo ve"],
  ["sizzle", "xèo xèo"],
  ["sparkle", "lấp lánh"],
  ["glare", "trừng mắt"],
  ["stare", "nhìn chằm chằm"],
  ["nod", "gật đầu"],
  ["whisper", "thì thầm"],
  ["mumble", "lẩm bẩm"],
  ["shout", "hét lớn"],
  ["scream", "hét lên"],
  ["groan", "rên rỉ"],
  ["chew", "nhai"],
  ["bite", "cắn"],
  ["lick", "liếm"],
  ["suck", "hút"],
  ["squeeze", "bóp chặt"],
  ["grab", "túm lấy"],
  ["shake", "lắc"],
  ["twitch", "giật nhẹ"],
  ["flop", "ngã phịch"],
  ["slump", "gục xuống"],
  ["slide", "trượt"],
  ["bounce", "nảy lên"],
  ["pat", "vỗ nhẹ"],
  ["brush", "chạm nhẹ"],
  ["stroke", "vuốt ve"],
  ["poke", "chọc nhẹ"],
  ["pinch", "vé nhẹ"],
  ["flick", "búng tay"],
  ["snap fingers", "búng tay"],
  ["thank you", "cảm ơn"],
  ["bye-bye", "tạm biệt"],
  ["cool", "ngầu"],
  ["awesome", "đỉnh thật"],
  ["amazing", "tuyệt vời"],
  ["idiotic", "ngớ ngẩn"],
  ["idiot", "đồ ngốc"],
  ["fool", "kẻ ngốc"],
  ["coward", "hèn nhát"],
  ["show off", "khoe khoang"],
  ["gossip", "tám chuyện"],
  ["flirt", "tán tỉnh"],
  ["tease", "trêu chọc"],
  ["complain", "cằn nhằn"],
  ["lie", "nói dối"],
  ["cheat", "gian lận"],
  ["scam", "lừa đảo"],
  ["nerd", "mọt sách"],
  ["loser", "kẻ thất bại"],
  ["rich", "giàu có"],
  ["broke", "cháy túi"],
  ["tired", "mệt rã rời"],
  ["exhausted", "kiệt sức"],
  ["sleepy", "buồn ngủ"],
  ["hungry", "đói bụng"],
  ["angry", "tức giận"],
  ["annoying", "phiền phức"],
  ["embarrassing", "ngượng quá"],
  ["awkward", "ngượng ngùng"],
  ["shocked", "choáng váng"],
  ["confused", "bối rối"],
  ["cute", "dễ thương"],
  ["handsome", "điển trai"],
  ["pretty", "xinh đẹp"],
  ["sexy", "quyến rũ"]
]);

// Curated natural colloquial Chinese additions (slang, everyday dialogue, expressive SFX)
const CURATED_COLLOQUIAL_ZH = [
  ["破防", "sụp đổ tâm lý"],
  ["破防了", "đúng chỗ đau rồi"],
  ["社死", "quê muốn độn thổ"],
  ["内卷", "cày đua khốc liệt"],
  ["躺平", "nằm yên mặc kệ đời"],
  ["摆烂", "buông xuôi"],
  ["摸鱼", "lười biếng trốn việc"],
  ["吃瓜", "hóng chuyện"],
  ["打脸", "vả mặt"],
  ["上头", "cuốn quá mức"],
  ["下头", "tụt hứng"],
  ["真香", "nói một đằng làm một nẻo"],
  ["绝绝子", "đỉnh hết nước chấm"],
  ["离谱", "quá vô lý"],
  ["牛马", "cày cuốc khổ cực"],
  ["牛马三件套", "combo áp lực nhà xe con cái"],
  ["嘴硬", "cứng miệng"],
  ["口嫌体正直", "ngoài miệng chê nhưng thật lòng thích"],
  ["傲娇", "ngoài lạnh trong nóng"],
  ["病娇", "cuồng yêu"],
  ["天然呆", "ngơ ngác đáng yêu"],
  ["脸红", "đỏ mặt"],
  ["心跳加速", "tim đập nhanh"],
  ["喘气", "thở dốc"],
  ["轻喘", "thở khẽ"],
  ["闷哼", "rên khẽ"],
  ["低吟", "khẽ rên"],
  ["嘶哑", "khàn đặc"],
  ["发抖", "run rẩy"],
  ["浑身发软", "cả người mềm nhũn"],
  ["别闹", "đừng nghịch nữa"],
  ["别动", "đừng nhúc nhích"],
  ["别这样", "đừng như vậy"],
  ["快点", "nhanh lên"],
  ["慢点", "chậm thôi"],
  ["轻点", "nhẹ tay chút"],
  ["好痛", "đau quá"],
  ["好痒", "nhột quá"],
  ["好热", "nóng quá"],
  ["好冷", "lạnh quá"],
  ["坏蛋", "đồ xấu xa"],
  ["色狼", "đồ háo sắc"],
  ["变态", "biến thái"],
  ["流氓", "đồ lưu manh"],
  ["笨蛋", "đồ ngốc"],
  ["傻瓜", "đồ khờ"],
  ["讨厌", "đáng ghét"],
  ["害羞", "ngại ngùng"],
  ["撒娇", "làm nũng"],
  ["吃醋", "ghen tuông"],
  ["表白", "tỏ tình"],
  ["暧昧", "mập mờ"],
  ["心动", "rung động"],
  ["吻上去", "hôn lên"],
  ["抱紧", "ôm chặt"],
  ["松手", "buông tay"],
  ["闭眼", "nhắm mắt lại"],
  ["脸烫", "mặt nóng bừng"],
  ["耳根红", "vành tai đỏ ửng"],
  ["低声", "hạ giọng"],
  ["小声", "nói khẽ"],
  ["咽口水", "nuốt nước bọt"],
  ["咬唇", "cắn môi"],
  ["瞪眼", "trừng mắt"],
  ["翻白眼", "trợn trắng mắt"],
  ["吐槽", "châm chọc"],
  ["无语", "cạn lời"],
  ["服了", "chịu thua luôn"],
  ["稳了", "chắc kèo rồi"],
  ["凉了", "xong đời rồi"],
  ["寄了", "toang rồi"],
  ["炸了", "bùng nổ rồi"],
  ["崩了", "sụp đổ rồi"],
  ["太离谱", "quá vô lý rồi"],
  ["笑死", "cười muốn xỉu"],
  ["笑死我了", "cười chết tôi mất"],
  ["哭死", "khóc muốn ngất"],
  ["累瘫", "mệt rã rời"],
  ["困死", "buồn ngủ chết mất"],
  ["饿扁", "đói meo bụng"],
  ["干嘛", "làm gì vậy"],
  ["咋了", "sao thế"],
  ["啥玩意", "cái quái gì vậy"],
  ["搞什么", "giở trò gì đấy"],
  ["算了吧", "thôi bỏ đi"],
  ["没门", "đừng mơ"],
  ["少来", "bớt đi"],
  ["得了", "thôi đi"],
  ["拉倒", "dẹp đi"],
  ["得了吧", "thôi đừng nói nữa"],
  ["少废话", "bớt nói nhảm"],
  ["滚开", "cút ra"],
  ["走开", "tránh ra"],
  ["别跑", "đừng chạy"],
  ["等一下", "chờ chút đã"],
  ["对不住", "xin lỗi nhé"],
  ["多谢", "cảm ơn nhiều"],
  ["拜托", "làm ơn đi"],
  ["拜托了", "nhờ bạn đấy"],
  ["随便你", "tùy bạn thôi"],
  ["随你便", "muốn sao thì tùy"],
  ["真拿你没办法", "thật hết cách với cậu"],
  ["怎么可能呢", "sao có thể như vậy được"],
  ["不会吧", "không thể nào"],
  ["真的假的", "thật hay đùa vậy"],
  ["开玩笑", "nói đùa thôi"],
  ["别吓我", "đừng hù tôi"],
  ["吓死我了", "hù chết tôi rồi"],
  ["心跳漏了一拍", "tim hẫng một nhịp"],
  ["气死我了", "tức chết tôi mất"],
  ["好家伙", "ghê thật đấy"],
  ["绝了", "đỉnh thật"],
  ["牛批", "đỉnh vãi"],
  ["厉害了", "đỉnh quá"],
  ["可以啊", "được đấy chứ"],
  ["行吧", "thôi được rồi"],
  ["好吧", "được thôi"],
  ["没事吧", "không sao chứ"],
  ["我没事", "tôi không sao"],
  ["别担心", "đừng lo"],
  ["放心吧", "yên tâm đi"],
  ["交给我", "giao cho tôi"],
  ["没问题", "không vấn đề gì"],
  ["搞定了", "xong xuôi rồi"],
  ["差不多", "gần được rồi"],
  ["说不定", "biết đâu đấy"],
  ["估计", "chắc là"],
  ["大概", "có lẽ"],
  ["反正", "dù sao thì"],
  ["其实", "thật ra"],
  ["顺便", "tiện thể"],
  ["差点", "suýt nữa"],
  ["幸好", "may mà"],
  ["还好", "may quá"],
  ["活该", "đáng đời"],
  ["认真的", "nghiêm túc đấy à"],
  ["装傻", "giả ngốc"],
  ["装蒜", "giả vờ không biết"],
  ["装逼", "ra vẻ"],
  ["甩锅", "đổ lỗi"],
  ["背锅", "chịu trận thay"],
  ["画饼", "hứa suông"],
  ["舔狗", "kẻ bám đuôi mù quáng"],
  ["工具人", "người bị lợi dụng"],
  ["海王", "kẻ bắt cá nhiều tay"],
  ["渣男", "gã tồi"],
  ["渣女", "cô nàng lăng nhăng"],
  ["恋爱脑", "mù quáng vì yêu"],
  ["吃软饭", "ăn bám người yêu"],
  ["撩人", "thả thính"],
  ["壁咚", "ép tường"],
  ["摸头杀", "xoa đầu tình cảm"],
  ["公主抱", "bế kiểu công chúa"],
  ["十指相扣", "đan mười ngón tay"],
  ["小鹿乱撞", "tim đập loạn nhịp"],
  ["脑补", "tự tưởng tượng"],
  ["中二", "ảo tưởng tuổi dậy thì"],
  ["氪金", "nạp tiền"],
  ["肝帝", "dân cày"],
  ["欧皇", "người cực may mắn"],
  ["非酋", "người cực xui xẻo"],
  ["翻车", "toang giữa chừng"],
  ["塌房", "sụp đổ hình tượng"],
  ["吃土", "nghèo rớt mồng tơi"],
  ["剁手", "mua sắm quá tay"],
  ["种草", "bị dụ mua"],
  ["拔草", "bỏ ý định mua"],
  ["安利", "giới thiệu nhiệt tình"],
  ["打call", "cổ vũ nhiệt tình"],
  ["刷屏", "spam màn hình"],
  ["潜水", "im lặng xem"],
  ["冒泡", "xuất hiện lại"],
  ["蹲一个", "hóng một slot"],
  ["顶不住", "chịu không nổi"],
  ["撑不住", "gượng không nổi"],
  ["扛不住", "không đỡ nổi"],
  ["受不了", "không chịu nổi"],
  ["忍不住", "không nhịn nổi"],
  ["看呆了", "nhìn ngẩn người"],
  ["吓懵了", "sợ đờ người"],
  ["气炸了", "tức muốn nổ tung"],
  ["甜炸了", "ngọt xỉu"],
  ["萌化了", "dễ thương tan chảy"],
  ["帅呆了", "đẹp trai ngất ngây"],
  ["美翻了", "xinh đẹp hút hồn"],
  ["好耶", "tuyệt quá"],
  ["加油", "cố lên"],
  ["辛苦了", "vất vả rồi"],
  ["慢走", "đi cẩn thận"],
  ["早点睡", "ngủ sớm đi"],
  ["晚安", "ngủ ngon"],
  ["早安", "chào buổi sáng"],
  ["午安", "chào buổi trưa"],
  ["你好啊", "chào bạn nhé"],
  ["好久不见", "lâu rồi không gặp"],
  ["最近怎么样", "dạo này thế nào"],
  ["别客气", "đừng khách sáo"],
  ["太感谢了", "cảm ơn rất nhiều"],
  ["黑化", "hắc hóa"],
  ["龟毛", "khó tính soi mói"],
  ["社恐", "sợ giao tiếp xã hội"],
  ["社牛", "hòa đồng hướng ngoại"],
  ["显眼包", "kẻ nổi bật gây chú ý"],
  ["纯爱", "thuần ái"],
  ["双马尾", "tóc hai bím"],
  ["单马尾", "tóc đuôi ngựa"],
  ["黑丝", "tất đen"],
  ["白丝", "tất trắng"],
  ["过膝袜", "tất ngang gối"],
  ["连裤袜", "quần tất"],
  ["水手服", "đồng phục thủy thủ"],
  ["女仆装", "trang phục hầu gái"],
  ["兔女郎", "cô gái thỏ"],
  ["狐娘", "hồ ly"],
  ["猫娘", "miêu nữ"],
  ["修罗场", "tình huống khó xử"],
  ["白月光", "người trong mộng"],
  ["朱砂痣", "nốt ruồi son khó quên"],
  ["工具人", "người bị lợi dụng"],
  ["吃狗粮", "ngậm cẩu lương"],
  ["虐狗", "rắc cơm chó"],
  ["撒狗粮", "khoe tình cảm"]
];

// Curated Japanese SFX -> natural Vietnamese (matched against nanoskript/jp-onomatopoeia entries)
const CURATED_JA_SFX = [
  ["ドキドキ", "thình thịch"],
  ["どきどき", "thình thịch"],
  ["バクバク", "đập thình thịch"],
  ["ワクワク", "háo hức"],
  ["わくわく", "háo hức"],
  ["ゾクゾク", "rùng mình"],
  ["ビクッ", "giật mình"],
  ["ビクビク", "run rẩy"],
  ["ブルブル", "run cầm cập"],
  ["ガタガタ", "lạch cạch"],
  ["カタカタ", "lách cách"],
  ["フラフラ", "loạng choạng"],
  ["クラクラ", "choáng váng"],
  ["キラキラ", "lấp lánh"],
  ["ピカピカ", "sáng bóng"],
  ["メラメラ", "bừng cháy"],
  ["ゴゴゴ", "rền vang"],
  ["ザワザワ", "xôn xao"],
  ["シーン", "im phăng phắc"],
  ["シーン…", "im phăng phắc..."],
  ["シクシク", "sụt sùi"],
  ["メソメソ", "thút thít"],
  ["ニコニコ", "cười tươi"],
  ["ニヤニヤ", "cười gian"],
  ["クスクス", "khúc khích"],
  ["ゲラゲラ", "cười ha hả"],
  ["ハァハァ", "hộc hộc"],
  ["はぁはぁ", "hộc hộc"],
  ["ゼェゼェ", "thở hổn hển"],
  ["ゴクン", "ực"],
  ["ゴクリ", "ực"],
  ["ペロッ", "liếm nhẹ"],
  ["チュッ", "chụt"],
  ["ちゅっ", "chụt"],
  ["パチン", "tách"],
  ["パンッ", "bốp"],
  ["バチン", "bốp"],
  ["ドンッ", "rầm"],
  ["ドーン", "ầm"],
  ["バンッ", "đoàng"],
  ["ガンッ", "cốp"],
  ["ドカン", "đùng"],
  ["ザッ", "xạt"],
  ["スッ", "vút"],
  ["サッ", "soạt"],
  ["シュッ", "vèo"],
  ["ビュッ", "vút"],
  ["ギュッ", "siết chặt"],
  ["ギューッ", "ôm chặt"],
  ["ムギュ", "ép chặt"],
  ["ポッ", "đỏ mặt"],
  ["ぽっ", "đỏ mặt"],
  ["ジッ", "nhìn chằm chằm"],
  ["ジーッ", "nhìn chằm chằm"],
  ["チラッ", "liếc nhìn"],
  ["ギロッ", "trừng mắt"],
  ["カッ", "lóe sáng"],
  ["ピカッ", "lóe lên"],
  ["バサッ", "phần phật"],
  ["パタッ", "ngã phịch"],
  ["ドサッ", "bịch"],
  ["ゴトン", "rầm nhẹ"],
  ["ガチャ", "cạch"],
  ["カチッ", "cách"],
  ["キィー", "két"],
  ["ピンポーン", "kính coong"],
  ["リンリン", "reng reng"],
  ["ジリジリ", "reo inh ỏi"],
  ["モグモグ", "nhai nhóp nhép"],
  ["パクッ", "ngoạm"],
  ["ゴクゴク", "ừng ực"],
  ["プハー", "khà"],
  ["フーッ", "phù"],
  ["はぁー", "thở dài"],
  ["ふぅー", "phù"],
  ["くすっ", "khẽ cười"],
  ["ぷっ", "phì cười"],
  ["えへへ", "hì hì"],
  ["てへっ", "lè lưỡi"],
  ["ぐすっ", "sụt sùi"],
  ["ひっ", "hí"],
  ["きゃっ", "kyaa"],
  ["わぁ", "oa"],
  ["おお", "ồ"],
  ["へぇ", "thế à"],
  ["ふーん", "ừm thế à"],
  ["えっ", "hả"],
  ["あっ", "a"],
  ["んっ", "ưm"],
  ["うっ", "ư hự"],
  ["くっ", "khự"],
  ["ぐっ", "hự"],
  ["イライラ", "bực bội"],
  ["ムカムカ", "tức anh ách"],
  ["オドオド", "rụt rè"],
  ["ソワソワ", "bồn chồn"],
  ["ウロウロ", "đi đi lại lại"],
  ["ブラブラ", "lang thang"],
  ["ダラダラ", "uể oải"],
  ["ペコペコ", "đói meo"],
  ["ヘトヘト", "mệt rã rời"],
  ["グッタリ", "kiệt sức"],
  ["スヤスヤ", "ngủ ngon lành"],
  ["グーグー", "ngáy khò khò"],
  ["ピタッ", "dừng phắt"],
  ["ボソッ", "lẩm bẩm"],
  ["コソコソ", "lén lút"],
  ["ヒソヒソ", "thì thào"],
  ["ワイワイ", "ầm ĩ vui vẻ"],
  ["ガヤガヤ", "ồn ào"],
  ["ドタバタ", "nhốn nháo"],
  ["バタバタ", "tất bật"],
  ["パラパラ", "lật rào rào"],
  ["ザァザァ", "rào rào"],
  ["シトシト", "tí tách"],
  ["ポタポタ", "nhỏ giọt"],
  ["サラサラ", "mượt mà"],
  ["ふわふわ", "mềm xốp"],
  ["フワフワ", "mềm mại"],
  ["モチモチ", "dẻo mịn"],
  ["ツヤツヤ", "bóng mượt"],
  ["ツルツル", "trơn láng"],
  ["ベタベタ", "dính nhớp"],
  ["ヌルヌル", "trơn trượt"],
  ["ズキズキ", "đau nhói"],
  ["チクチク", "châm chích"],
  ["ヒリヒリ", "rát bỏng"],
  ["ポカポカ", "ấm áp"],
  ["ムシムシ", "oi bức"],
  ["ブルッ", "rùng mình"],
  ["ゾッ", "lạnh sống lưng"]
];

function lookupViFromEnGloss(rawGloss) {
  const clean = stripEmojiAndMd(rawGloss)
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/^["'*]+|["'*]+$/g, "")
    .replace(/^(to|a|an|the)\s+/i, "")
    .split(/[\/,;]/)[0]
    .trim();
  if (!clean || clean.length < 2) return "";
  if (EN_GLOSS_TO_VI.has(clean)) return EN_GLOSS_TO_VI.get(clean);
  return "";
}

function main() {
  const existingTv = readTsvMap(path.join(DICT_DIR, "thuanviet_override.tsv.gz"));
  const existingJavi = readTsvMap(path.join(DICT_DIR, "javi.tsv.gz"));

  const zhOut = new Map();
  const addZh = (k, v) => {
    const key = stripEmojiAndMd(k).trim();
    const val = stripEmojiAndMd(v).split(/[\/;]/)[0].trim();
    if (!key || !val || key.length < 2 || key.length > 12) return;
    if (!hasHanzi(key) || BAD_ENVI_SKIP.has(key)) return;
    if (!zhOut.has(key)) zhOut.set(key, val);
  };

  // Seed curated natural colloquial Chinese first
  for (const [k, v] of CURATED_COLLOQUIAL_ZH) addZh(k, v);

  // Source 1: EhTagTranslation/DatabaseReleases (ONLY female, male, mixed, other)
  let ehtagExtracted = 0;
  const ehtagPath = path.join(SRC_DIR, "ehtag_db.text.json.gz");
  if (fs.existsSync(ehtagPath)) {
    const ehtag = JSON.parse(zlib.gunzipSync(fs.readFileSync(ehtagPath)).toString("utf8"));
    const allowedNs = new Set(["female", "male", "mixed", "other"]);
    for (const section of ehtag.data || []) {
      if (!allowedNs.has(section.namespace)) continue;
      for (const [enTag, meta] of Object.entries(section.data || {})) {
        const zhName = stripEmojiAndMd(meta && meta.name);
        if (!zhName || !hasHanzi(zhName) || zhName.length < 2 || BAD_ENVI_SKIP.has(zhName)) continue;
        // Prefer curated natural Vietnamese or verified existing thuanviet_override entry
        let vi = lookupViFromEnGloss(enTag);
        if (!vi && existingTv.has(zhName)) vi = existingTv.get(zhName);
        if (vi) {
          addZh(zhName, vi);
          ehtagExtracted++;
        }
      }
    }
  }

  // Source 3: yuboxie/chime (Chinese internet slang & homophonic puns)
  let chimeExtracted = 0;
  const chimePath = path.join(SRC_DIR, "chime_full.json");
  if (fs.existsSync(chimePath)) {
    const chimeArr = JSON.parse(fs.readFileSync(chimePath, "utf8"));
    for (const item of chimeArr) {
      const meme = stripEmojiAndMd(item && item.meme);
      if (!meme || !hasHanzi(meme) || meme.length < 2 || meme.length > 8 || BAD_ENVI_SKIP.has(meme)) continue;
      if (zhOut.has(meme)) {
        chimeExtracted++;
        continue;
      }
      if (existingTv.has(meme)) {
        addZh(meme, existingTv.get(meme));
        chimeExtracted++;
      }
    }
  }

  // Source 4: CC-CEDICT entries labeled `slang` or `coll.`
  let cedictMatched = 0;
  let cedictAdded = 0;
  const cedictPath = path.join(SRC_DIR, "cedict.txt.gz");
  if (fs.existsSync(cedictPath)) {
    const re = /^(\S+)\s+(\S+)\s+\[[^\]]+\]\s+\/(.+)\/$/;
    for (const line of readGzLines(cedictPath)) {
      if (!line || line.startsWith("#")) continue;
      if (!/\b(slang|coll\.)/i.test(line)) continue;
      const m = line.match(re);
      if (!m) continue;
      cedictMatched++;
      const simp = m[2];
      if (!hasHanzi(simp) || simp.length < 2 || BAD_ENVI_SKIP.has(simp)) continue;
      const defs = m[3].split("/");
      for (const rawDef of defs) {
        const vi = lookupViFromEnGloss(rawDef);
        if (vi) {
          if (!zhOut.has(simp)) {
            addZh(simp, vi);
            cedictAdded++;
          }
          break;
        }
      }
    }
  }

  // Source 2: nanoskript/jp-onomatopoeia -> javi_sfx_ext.tsv.gz
  const jaOut = new Map();
  for (const [k, v] of CURATED_JA_SFX) {
    if (!jaOut.has(k)) jaOut.set(k, v);
  }
  let jpOnoMatched = 0;
  let jpOnoAdded = 0;
  const onoPath = path.join(SRC_DIR, "jp_onomatopoeia.json");
  if (fs.existsSync(onoPath)) {
    const onoObj = JSON.parse(fs.readFileSync(onoPath, "utf8"));
    for (const [kana, defs] of Object.entries(onoObj)) {
      if (!kana || kana.length < 2 || !Array.isArray(defs)) continue;
      jpOnoMatched++;
      if (jaOut.has(kana) || existingJavi.has(kana)) continue;
      for (const d of defs) {
        const vi = lookupViFromEnGloss(d && d.english);
        if (vi) {
          jaOut.set(kana, vi);
          jpOnoAdded++;
          break;
        }
      }
    }
  }

  const zhLines = Array.from(zhOut.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}\t${v}`);
  const jaLines = Array.from(jaOut.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}\t${v}`);

  const zhOutPath = path.join(DICT_DIR, "colloquial_ext.tsv.gz");
  const jaOutPath = path.join(DICT_DIR, "javi_sfx_ext.tsv.gz");
  fs.writeFileSync(zhOutPath, zlib.gzipSync(zhLines.join("\n"), { level: 9 }));
  fs.writeFileSync(jaOutPath, zlib.gzipSync(jaLines.join("\n"), { level: 9 }));

  console.log("[build-colloquial-ext] Done!");
  console.log(`  EhTag (female/male/mixed/other) mapped: ${ehtagExtracted}`);
  console.log(`  Chime slang/pun matched: ${chimeExtracted}`);
  console.log(`  CC-CEDICT slang/coll matched: ${cedictMatched}, added: ${cedictAdded}`);
  console.log(`  JP Onomatopoeia scanned: ${jpOnoMatched}, newly mapped: ${jpOnoAdded}`);
  console.log(`  Wrote colloquial_ext.tsv.gz: ${zhLines.length} entries (${fs.statSync(zhOutPath).size} bytes)`);
  console.log(`  Wrote javi_sfx_ext.tsv.gz: ${jaLines.length} entries (${fs.statSync(jaOutPath).size} bytes)`);
}

main();
