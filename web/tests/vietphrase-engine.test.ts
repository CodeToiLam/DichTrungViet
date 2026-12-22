import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const loaded = require("../../VietLensExtension/vietphrase-engine.js");
const vpMod =
  loaded && typeof loaded.VietPhraseEngine === "function"
    ? loaded
    : (globalThis as Record<string, any>).VietLensVietPhrase;

const {
  VietPhraseEngine,
  isChineseText,
  toSimplifiedChinese,
  preprocessChineseOcrText,
  postProcessVietnamese,
  isLikelyJapaneseText
} = vpMod;

function readOptionalGz(dictDir: string, fileName: string): string {
  const fullPath = path.join(dictDir, fileName);
  if (!fs.existsSync(fullPath)) return "";
  return zlib.gunzipSync(fs.readFileSync(fullPath)).toString("utf8");
}

function loadRealEngine() {
  const dictDir = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");
  const hasFullVp = fs.existsSync(path.join(dictDir, "vietphrase.tsv.gz"));
  const vpTsv = readOptionalGz(dictDir, "vietphrase.tsv.gz");
  const lnTsv = readOptionalGz(dictDir, "luatnhan.tsv.gz");
  const hvTsv = readOptionalGz(dictDir, "hanviet.tsv.gz");
  const namesTsv = readOptionalGz(dictDir, "names.tsv.gz");
  const namesOverrideTsv = readOptionalGz(dictDir, "names_override.tsv.gz");
  const thuanVietTsv = readOptionalGz(dictDir, "thuanviet_override.tsv.gz");
  const engine = new VietPhraseEngine();
  engine.loadFromTexts(vpTsv, lnTsv, hvTsv, namesTsv, { namesOverrideTsv, thuanVietTsv });
  return { engine, hasFullVp };
}

test("VietPhraseEngine loads compressed dictionaries cleanly and rapidly", () => {
  const t0 = performance.now();
  const { engine, hasFullVp } = loadRealEngine();
  const elapsed = performance.now() - t0;

  assert.equal(engine.stats.loaded, true);
  assert.ok(engine.stats.namesOverrideCount >= 500, "Expected 500+ Names Override entries");
  assert.ok(engine.stats.namesCount > 100_000, "Expected 100k+ Names entries");
  assert.ok(engine.stats.vpSmoothCount >= 200, "Expected 200+ VietPhrase Smooth entries");
  if (hasFullVp) {
    assert.ok(engine.stats.vietPhraseCount > 600_000, "Expected 600k+ clean deduplicated VietPhrase entries");
  }
  assert.ok(engine.stats.hanVietCount > 10_000, "Expected 10k+ Han-Viet entries");
  assert.ok(elapsed < 4000, `Dictionary load took too long: ${elapsed}ms`);
});

test("VietPhraseEngine translates Chinese web & novel text offline with Glossary & LuatNhan", () => {
  const { engine } = loadRealEngine();
  const glossary = [
    { source: "宗门", target: "Tông Môn" },
    { source: "林风", target: "Lâm Phong" }
  ];

  const t1 = engine.translate("凡人修仙传", glossary);
  assert.match(t1, /phàm nhân/i);
  assert.match(t1, /tu tiên/i);

  const t2 = engine.translate("林风回到宗门，准备开始修炼！", glossary);
  assert.match(t2, /Lâm Phong/);
  assert.match(t2, /Tông Môn/);
  assert.match(t2, /tu luyện/i);

  const batch = engine.translateBatch(["目录", "立即阅读", "Login"], glossary);
  assert.equal(batch.length, 3);
  assert.match(batch[0], /Mục lục/i);
  assert.match(batch[1], /Đọc ngay/i);
  assert.equal(batch[2], "Login");
});

test("isChineseText and isLikelyJapaneseText distinguish Chinese Hanzi from Japanese Kana and Korean Hangul", () => {
  assert.equal(isChineseText("凡人修仙传"), true);
  assert.equal(isChineseText("第1章"), true);
  assert.equal(isChineseText("異世界の冒険"), false);
  assert.equal(isChineseText("안녕하세요"), false);
  assert.equal(isChineseText("Hello world"), false);

  // Japanese titles on Pixiv must NOT be mangled by Chinese engine
  assert.equal(isLikelyJapaneseText("異世界の冒険"), true);
  assert.equal(isLikelyJapaneseText("魔法少女リリカル"), true);
  // OCR mode tolerates a single stray Katakana noise mark inside >= 4 Hanzi characters
  assert.equal(isLikelyJapaneseText("師兄小心後面ー", { isOcr: true }), false);
  assert.equal(isChineseText("師兄小心後面ー", { isOcr: true }), true);
});

test("VietPhraseEngine enforces strict priority: Glossary > Names Override > Names > VietPhrase Smooth > VietPhrase > HanViet", () => {
  const engine = new VietPhraseEngine();
  engine.loadFromTexts(
    "美杜莎\tMỹ Đỗ Toa VP\n测试词\tBản VP gốc\n",
    "",
    "美\tmỹ\n杜\tđỗ\n莎\ttoa\n测\ttrắc\n试\tthí\n词\ttừ\n",
    "美杜莎\tMỹ Đỗ Toa Names\n",
    {
      namesOverrideTsv: "美杜莎\tMedusa\n",
      vpSmoothTsv: "测试词\tTừ thử mượt\n"
    }
  );

  // Tier 1 (Names Override) beats Tier 2 (Names) & Tier 4 (VietPhrase)
  assert.equal(engine.translate("美杜莎", []), "Medusa");
  // Tier 0 (User Glossary) beats Tier 1 (Names Override)
  assert.equal(engine.translate("美杜莎", [{ source: "美杜莎", target: "Nữ Vương Medusa" }]), "Nữ Vương Medusa");
  // Tier 3 (VietPhrase Smooth) beats Tier 4 (VietPhrase)
  assert.equal(engine.translate("测试词", []), "Từ thử mượt");
});

test("VietPhraseEngine converts Traditional Chinese -> Simplified BEFORE lookup without corrupting Simplified chars", () => {
  assert.equal(toSimplifiedChinese("這個人是師兄"), "这个人是师兄");
  assert.equal(toSimplifiedChinese("異世界漫畫推薦"), "异世界漫画推荐");
  assert.equal(toSimplifiedChinese("愛麗絲與美杜莎"), "爱丽丝与美杜莎");
  assert.equal(toSimplifiedChinese("第十二話"), "第十二话");
  assert.equal(toSimplifiedChinese("對不起請問怎麼走"), "对不起请问怎么走");
  assert.equal(toSimplifiedChinese("凡人修仙傳"), "凡人修仙传");
  // Simplified Chinese text stays completely untouched
  const simplifiedSample = "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可";
  assert.equal(toSimplifiedChinese(simplifiedSample), simplifiedSample);

  const { engine } = loadRealEngine();
  assert.match(engine.translate("凡人修仙傳", []), /Phàm Nhân Tu Tiên Truyện/);
  assert.match(engine.translate("愛麗絲與美杜莎", []), /Alice/);
  assert.match(engine.translate("愛麗絲與美杜莎", []), /Medusa/);
  assert.match(engine.translate("師兄小心！這個人太強了！", []), /Sư huynh cẩn thận! Người này quá mạnh rồi!/i);
  assert.match(engine.translate("第十二話", []), /Chap 12/i);
  // Japanese Kana titles stay untouched
  assert.equal(engine.translate("異世界の冒険", []), "異世界の冒険");
});

test("preprocessChineseOcrText merges broken CJK OCR spaces/newlines and normalizes Traditional chars", () => {
  assert.equal(preprocessChineseOcrText("美 杜\n莎"), "美杜莎");
  assert.equal(preprocessChineseOcrText("師 兄\n小 心 ！"), "师兄小心！");
  assert.equal(preprocessChineseOcrText("  愛 麗 絲\r\n與 美 杜 莎  "), "爱丽丝与美杜莎");

  const { engine } = loadRealEngine();
  assert.equal(engine.translate(preprocessChineseOcrText("美 杜\n莎"), []), "Medusa");
  assert.match(engine.translate(preprocessChineseOcrText("師 兄\n小 心 ！"), []), /Sư huynh cẩn thận!/i);
});

test("postProcessVietnamese cleans classic convert interjections, fillers, spacing, and capitalization safely", () => {
  const s1 = postProcessVietnamese("Ân, ta chỉ là muốn nhìn xuống phía dưới, nhưng là hắn cười đứng lên.");
  assert.equal(s1, "Ừ, ta chỉ muốn nhìn xuống dưới, nhưng hắn bật cười.");

  const s2 = postProcessVietnamese("Nga! Di? Uy, Ách... đến tột cùng là nghĩ muốn làm gì?");
  assert.equal(s2, "Ồ! Ủa? Này, Ặc... Rốt cuộc là muốn làm gì?");

  // Proper nouns & regular Vietnamese words MUST NOT be altered
  const s3 = postProcessVietnamese("Ân oán Nga Mi tại Di tích uy lực vô song.");
  assert.equal(s3, "Ân oán Nga Mi tại Di tích uy lực vô song.");
});

test("VietPhraseEngine handles natural pronouns, particle skipping, chapters, and dates", () => {
  const { engine } = loadRealEngine();

  // Natural pronouns and no raw "đích" / "liễu"
  const sentence = engine.translate("他拿着我的剑走了", []);
  assert.doesNotMatch(sentence, /\bđích\b/i);
  assert.doesNotMatch(sentence, /\bliễu\b/i);
  assert.match(sentence, /hắn/i);
  assert.match(sentence, /của ta/i);

  // Chapter headers & Chinese numbers & dates
  assert.match(engine.translate("第十二章", []), /Chương 12/i);
  assert.match(engine.translate("2026年5月1日", []), /1 tháng 5 năm 2026/i);
});

test("VietPhraseEngine translates phrases without leaking English and applies tu dien.txt Western names", () => {
  const { engine } = loadRealEngine();

  const love = engine.translate("我爱你，虽然很晚了，不过第二天再说吧。", []);
  assert.doesNotMatch(love, /\bi love you\b/i);
  assert.match(love, /ta yêu ngươi/i);
  assert.match(love, /mặc dù/i);
  assert.match(love, /nhưng mà/i);
  assert.match(love, /ngày hôm sau/i);

  const ui = engine.translate("退出登录并保存设置", []);
  assert.doesNotMatch(ui, /\blogout\b|\bsave config\b/i);
  assert.match(ui, /đăng xuất/i);
  assert.match(ui, /lưu cài đặt/i);

  const names = engine.translate("美杜莎、克苏鲁、奥西里斯和爱丽丝在星巴克", []);
  assert.match(names, /Medusa/);
  assert.match(names, /Cthulhu/);
  assert.match(names, /Osiris/);
  assert.doesNotMatch(names, /Áo Tây Lý Tư/);
  assert.match(names, /Alice/);
  assert.match(names, /Starbucks/);

  const noBraces = engine.translate("我岂不是白当你的师姐了？为我定为第一。", []);
  assert.doesNotMatch(noBraces, /[{}|]/);
  assert.doesNotMatch(noBraces, /\(\*/);
});

test("VietPhraseEngine translates manhua dialogue, e-commerce UI, and conditional story clauses naturally", () => {
  const { engine } = loadRealEngine();

  const manhua1 = engine.translate("我说……", []);
  const manhua2 = engine.translate("能不能别打扰我？", []);
  assert.match(manhua1, /ta nói này/i);
  assert.match(manhua2, /đừng làm phiền ta được không/i);
  assert.doesNotMatch(manhua2, /có thể hay không|quấy rầy/i);

  const promo1 = engine.translate("1天 3天 7天", []);
  assert.match(promo1, /1 ngày 3 ngày 7 ngày/i);
  assert.doesNotMatch(promo1, /thiên/i);

  const promo2 = engine.translate("自动发货 支持 电脑/手机版/平板 柔感系列", []);
  assert.match(promo2, /giao tự động/i);
  assert.match(promo2, /máy tính/i);
  assert.match(promo2, /máy tính bảng/i);
  assert.match(promo2, /dòng/i);
  assert.doesNotMatch(promo2, /computer|cứng nhắc|sê-ri/i);

  const story = engine.translate("如果连圣剑里的力量都未曾动用，仅凭这一年的努力就能打败我的话，我岂不是白当你的师姐了？", []);
  assert.match(story, /ngay cả sức mạnh trong thánh kiếm cũng/i);
  assert.match(story, /thì,/i);
  assert.doesNotMatch(story, /lời của ta/i);
  assert.doesNotMatch(story, /[{}|]/);
});

test("VietPhraseEngine separates ThuanViet mode from Novel mode cleanly and converts currency/large numbers", () => {
  const { engine } = loadRealEngine();
  assert.ok(engine.stats.thuanVietCount >= 600, "Expected 600+ ThuanViet Override entries");

  // E-commerce & Taobao phrases in ThuanViet mode vs Novel mode
  assert.match(engine.translate("大号被夹", [], { readingMode: "thuanviet" }), /kẹp chăn cỡ lớn/i);
  assert.match(engine.translate("孕婴可用", [], { readingMode: "thuanviet" }), /an toàn cho mẹ và bé/i);
  assert.match(engine.translate("烘被除螨", [], { readingMode: "thuanviet" }), /sấy chăn diệt mạt bụi/i);
  assert.match(engine.translate("控温10元", [], { readingMode: "thuanviet" }), /chỉnh nhiệt độ 10 Tệ/i);
  assert.match(engine.translate("上号秒发", [], { readingMode: "thuanviet" }), /vào tài khoản giao ngay/i);
  assert.match(engine.translate("DOU音币", [], { readingMode: "thuanviet" }), /xu Douyin/i);

  // Literary Han-Viet style must stay intact in Novel mode while converted in ThuanViet mode
  const novelVoice = engine.translate("她的声音和身影", [], { readingMode: "novel" });
  const tvVoice = engine.translate("她的声音和身影", [], { readingMode: "thuanviet" });
  assert.match(novelVoice, /thanh âm/i);
  assert.match(novelVoice, /thân ảnh/i);
  assert.match(tvVoice, /giọng nói/i);
  assert.match(tvVoice, /bóng dáng/i);

  // Currency & large Chinese numbers without breaking idioms
  assert.match(engine.translate("1万元", [], { readingMode: "thuanviet" }), /10 nghìn Tệ/i);
  assert.match(engine.translate("1万元", [], { readingMode: "novel" }), /1 vạn tệ/i);
  assert.match(engine.translate("1千万粉丝", [], { readingMode: "thuanviet" }), /10 triệu/i);
  assert.match(engine.translate("千万不要", [], { readingMode: "thuanviet" }), /tuyệt đối đừng/i);
  assert.match(engine.translate("10元", [], { readingMode: "novel" }), /10 tệ/i);

  // Expanded Danbooru/Pixiv/ACGN/NSFW & modern internet slang coverage
  assert.ok(engine.stats.namesOverrideCount >= 10_000, "Expected 10k+ Names Override entries");
  assert.ok(engine.stats.thuanVietCount >= 7_000, "Expected 7k+ ThuanViet entries");
  assert.match(engine.translate("步兵 无修 圣光", [], { readingMode: "thuanviet" }), /không che.*bản không che.*tia sáng che/i);
  assert.match(engine.translate("生肉 熟肉", [], { readingMode: "thuanviet" }), /bản raw chưa dịch.*bản đã dịch/i);
  assert.match(engine.translate("扶她 阿黑颜 后入式", [], { readingMode: "thuanviet" }), /futa.*ahegao.*tư thế doggy/i);
  assert.match(engine.translate("社死 摸鱼 内卷 大模型", [], { readingMode: "thuanviet" }), /quê muốn độn thổ.*trốn việc.*cày đua.*LLM/i);
  assert.match(engine.translate("碧蓝档案的博丽灵梦和雷电将军", [], { readingMode: "thuanviet" }), /Blue Archive.*Hakurei Reimu.*Raiden Shogun/);

  // Taobao categories, brands & measure words must never be hijacked by ACGN synonyms or Norse gods
  assert.match(engine.translate("女鞋 / 男鞋 / 运动鞋", [], { readingMode: "thuanviet" }), /Giày nữ \/ giày nam \/ giày thể thao/i);
  assert.match(engine.translate("女装 / 男装 / 童装", [], { readingMode: "thuanviet" }), /Thời trang nữ \/ thời trang nam \/ thời trang trẻ em/i);
  assert.doesNotMatch(engine.translate("女装", [], { readingMode: "thuanviet" }), /giả trang/i);
  assert.match(engine.translate("维达超韧软抽纸100抽 实惠装 瓶装", [], { readingMode: "thuanviet" }), /Vinda.*100 tờ.*gói tiết kiệm.*đóng chai/i);
  assert.match(engine.translate("维达", [], { readingMode: "novel" }), /Vidar/);

  // Enriched CVDICT / xue-hanzi / vntk / underthesea Thuần Việt vs Novel separation
  assert.ok(engine.stats.thuanVietCount >= 30_000, "Expected 30k+ enriched ThuanViet entries");
  assert.ok(engine.stats.hanVietCount >= 14_000, "Expected 14k+ enriched HanViet entries");

  const dlgNovel = engine.translate("我真的很高兴能见到你，我的朋友！", [], { readingMode: "novel" });
  const dlgTv = engine.translate("我真的很高兴能见到你，我的朋友！", [], { readingMode: "thuanviet" });
  assert.match(dlgNovel, /\bta\b/i);
  assert.match(dlgNovel, /cao hứng/i);
  assert.match(dlgNovel, /bằng hữu/i);
  assert.match(dlgTv, /\btôi\b/i);
  assert.match(dlgTv, /vui vẻ/i);
  assert.match(dlgTv, /bạn bè/i);
  assert.doesNotMatch(dlgTv, /cao hứng|bằng hữu|ngươi/i);

  const kidNovel = engine.translate("孩子立刻跑去那个地方。", [], { readingMode: "novel" });
  const kidTv = engine.translate("孩子立刻跑去那个地方。", [], { readingMode: "thuanviet" });
  assert.match(kidNovel, /hài tử/i);
  assert.match(kidTv, /đứa trẻ/i);
  assert.match(kidTv, /ngay lập tức/i);
});
