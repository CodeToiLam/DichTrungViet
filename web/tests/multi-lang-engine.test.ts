import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("../../VietLensExtension/vietphrase-engine.js");
const loaded = require("../../VietLensExtension/multi-lang-engine.js");
const mod =
  loaded && typeof loaded.MultiLangEngine === "function"
    ? loaded
    : (globalThis as Record<string, any>).VietLensMultiLang;

const { MultiLangEngine, detectLanguage, katakanaToRomaji } = mod;

function loadMultiLangEngine() {
  const dictDir = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");
  const readGz = (name: string) => {
    const full = path.join(dictDir, name);
    if (!fs.existsSync(full)) return "";
    return zlib.gunzipSync(fs.readFileSync(full)).toString("utf8");
  };

  const engine = new MultiLangEngine();
  engine.loadFromTexts({
    vpTsv: readGz("vietphrase.tsv.gz"),
    lnTsv: readGz("luatnhan.tsv.gz"),
    hvTsv: readGz("hanviet.tsv.gz"),
    namesTsv: readGz("names.tsv.gz"),
    namesOverrideTsv: readGz("names_override.tsv.gz"),
    thuanVietTsv: readGz("thuanviet_override.tsv.gz"),
    javiTsv: readGz("javi.tsv.gz"),
    enviTsv: readGz("envi.tsv.gz")
  });
  return engine;
}

test("MultiLangEngine loads all 3 language dictionaries (Chinese primary, Japanese secondary, English basic)", () => {
  const engine = loadMultiLangEngine();
  assert.equal(engine.stats.loaded, true);
  assert.equal(engine.stats.zh.loaded, true);
  assert.equal(engine.stats.ja.loaded, true);
  assert.equal(engine.stats.en.loaded, true);
  assert.ok(engine.stats.zh.namesOverrideCount >= 500, "Expected Names Override entries");
  assert.ok(engine.stats.ja.count >= 800, "Expected rich Japanese offline dictionary");
  assert.ok(engine.stats.en.count >= 600, "Expected solid English offline dictionary");
});

test("detectLanguage enforces priority: Chinese primary -> Japanese secondary -> English tertiary", () => {
  assert.equal(detectLanguage("混蛋，放开我！", "auto"), "zh");
  assert.equal(detectLanguage("私の剣はどこですか？", "auto"), "ja");
  assert.equal(detectLanguage("Watch out, there is a monster!", "auto"), "en");
  // Pure Kanji respects explicit Japanese selection when user selects ja
  assert.equal(detectLanguage("魔王城", "ja"), "ja");
  assert.equal(detectLanguage("魔王城", "auto"), "zh");
  // Pixiv Chinese-only mode NEVER misclassifies Japanese Kana+Kanji as Chinese
  assert.equal(detectLanguage("異世界の冒険", "zh"), "ja");
  // OCR mode tolerates a single stray Katakana noise mark inside >= 4 Hanzi
  assert.equal(detectLanguage("師兄小心後面ー", "zh", { isOcr: true }), "zh");
});

test("Chinese primary engine handles Traditional Chinese fallback, Pixiv Japanese skip, and OCR bubbles", () => {
  const engine = loadMultiLangEngine();
  const trad = engine.translate("師兄小心！這個人太強了！", "zh", []);
  assert.equal(trad.lang, "zh");
  assert.match(trad.text, /sư huynh/i);
  assert.match(trad.text, /cẩn thận/i);

  const slang = engine.translate("混蛋，怎么回事！", "zh", []);
  assert.match(slang.text, /khốn kiếp/i);
  assert.match(slang.text, /chuyện gì thế này/i);

  // In explicit zh mode, Japanese Kana+Kanji text is skipped untouched instead of mangled
  const jpOnPixiv = engine.translate("異世界の冒険", "zh", []);
  assert.equal(jpOnPixiv.skipped, true);
  assert.equal(jpOnPixiv.text, "異世界の冒険");

  // OCR mode translates broken Chinese OCR bubbles cleanly via shared offline engine
  const ocrBubble = engine.translate("美 杜\n莎", "zh", [], { isOcr: true });
  assert.equal(ocrBubble.lang, "zh");
  assert.equal(ocrBubble.text, "Medusa");
});

test("Japanese offline engine handles deconjugation, possessive swap, Shinjitai HanViet, and Katakana", () => {
  const engine = loadMultiLangEngine();

  const j1 = engine.translate("私の剣を見てください！", "ja", []);
  assert.equal(j1.lang, "ja");
  assert.match(j1.text, /kiếm của ta/i);

  const j2 = engine.translate("彼は食べなかった。", "ja", []);
  assert.match(j2.text, /hắn/i);
  assert.match(j2.text, /đã không ăn/i);

  // Shinjitai Kanji fallback (戦, 桜, 駅 -> Hán-Việt chiến, anh, dịch)
  const j3 = engine.translate("第12話 桜の駅", "ja", []);
  assert.match(j3.text, /Chap 12/i);
  assert.doesNotMatch(j3.text, /[桜駅]/);

  assert.equal(katakanaToRomaji("ドラゴン"), "doragon");

  // Casual manga dialogue, Kansai-ben, Katakana words, and elongated Hiragana scream
  const j4 = engine.translate("ウチの商品を、ウチで試したいって？", "ja", [], { isOcr: true });
  assert.doesNotMatch(j4.text, /uchi|たい/i);
  const j5 = engine.translate("おおおおおん!!", "ja", [], { isOcr: true });
  assert.match(j5.text, /Ô ô/i);
  const j6 = engine.translate("サービスっちゅーことで。その代わり、お代はしっかりはずんでもらいますよ？", "ja", [], { isOcr: true });
  assert.doesNotMatch(j6.text, /saabisu|っちゅ|ます|はずんで/i);
  const j7 = engine.translate("… まあ、お 得意 さん やし なぁ\nサービス っちゅー こと で。\nその 代わり、お 代 は しっかり\nはず んで も らい ます よ？", "ja", [], { isOcr: true });
  assert.doesNotMatch(j7.text, /saabisu|máu|まあ|なぁ|はず|ます/i);
  const j8 = engine.translate("好きにどーぞ。フフッ", "ja", [], { isOcr: true });
  assert.doesNotMatch(j8.text, /どーぞ|フフ/);
});

test("English offline engine handles contractions, lemmatization, phrasal expressions, and adj-noun swap", () => {
  const engine = loadMultiLangEngine();

  const e1 = engine.translate("What's happening? Watch out!", "en", []);
  assert.equal(e1.lang, "en");
  assert.match(e1.text, /chuyện gì đang xảy ra/i);
  assert.match(e1.text, /cẩn thận/i);

  const e2 = engine.translate("This is a new chapter with dark forest.", "en", []);
  assert.match(e2.text, /chương mới/i);
  assert.match(e2.text, /khu rừng tối/i);

  const e3 = engine.translate("He didn't fight the monsters.", "en", []);
  assert.match(e3.text, /đã không chiến đấu/i);
  assert.match(e3.text, /quái vật/i);
});

test("Bug 4 — English offline engine handles curly apostrophes, possessives, irregulars, doubled consonants, and hyphenated UI terms", () => {
  const engine = loadMultiLangEngine();

  const e1 = engine.translate("Don’t worry, it’s the king’s sword!", "en", []);
  assert.equal(e1.lang, "en");
  assert.match(e1.text, /đừng lo/i);
  assert.match(e1.text, /kiếm của/i);

  const e2 = engine.translate("He went and saw the children running.", "en", []);
  assert.match(e2.text, /đi/i);
  assert.match(e2.text, /thấy/i);
  assert.match(e2.text, /chạy/i);

  const e3 = engine.translate("They stopped at a bigger sign-in page.", "en", []);
  assert.doesNotMatch(e3.text, /\bstopped\b|\bbigger\b|\bsign-in\b/i);
  assert.match(e3.text, /đăng nhập/i);

  const e4 = engine.translate("Add to cart", "en", []);
  assert.match(e4.text, /thêm vào giỏ/i);
});

test("Bug 4 — Japanese offline engine translates dark-card manga captions, SFX, and grammar auxiliaries without raw Kana leaks", () => {
  const engine = loadMultiLangEngine();

  const c1 = engine.translate("素手厳禁", "ja", [], { isOcr: true });
  assert.match(c1.text, /cấm chạm tay trần/i);

  const c2 = engine.translate("かゆみ・感度上昇", "ja", [], { isOcr: true });
  assert.doesNotMatch(c2.text, /[\u3040-\u30FF\u4E00-\u9FFF]/);
  assert.match(c2.text, /ngứa/i);

  const c3 = engine.translate("超強力 媚薬粘液♥", "ja", [], { isOcr: true });
  assert.doesNotMatch(c3.text, /[\u3040-\u30FF\u4E00-\u9FFF]/);

  const c4 = engine.translate("1.対象を全裸で拘束台に固定する。", "ja", [], { isOcr: true });
  assert.doesNotMatch(c4.text, /[\u3040-\u30FF\u4E00-\u9FFF]/);
  assert.match(c4.text, /cố định/i);

  const c5 = engine.translate("ヒュッ", "ja", [], { isOcr: true });
  assert.match(c5.text, /vút/i);

  const c6 = engine.translate("にゅる〜♡", "ja", [], { isOcr: true });
  assert.doesNotMatch(c6.text, /[\u3040-\u30FF]/);

  const c7 = engine.translate("食べてしまった。", "ja", []);
  assert.doesNotMatch(c7.text, /てしまった/);

  const c8 = engine.translate("一時間経過はどうだ？そろそろ何か情報でもゲロってもらえるとうれしいんだが", "ja", [], {
    isOcr: true
  });
  assert.doesNotMatch(c8.text, /[\u3040-\u30FF\u4E00-\u9FFF]/);
  assert.doesNotMatch(c8.text, /\bge ro\b/i);

  const c9 = engine.translate("かゆい かゆい", "ja", [], { isOcr: true });
  assert.doesNotMatch(c9.text, /[\u3040-\u30FF]/);
  assert.match(c9.text, /ngứa/i);

  const zhBirthday = engine.translate("生快乐", "zh", [], { isOcr: true });
  assert.match(zhBirthday.text, /sinh nhật vui vẻ/i);
});

test("MultiLangEngine differentiates ThuanViet mode vs Novel mode for Japanese and Chinese dialogue", () => {
  const engine = loadMultiLangEngine();

  const jaNovel = engine.translate("私の剣を見てください！彼は食べなかった。", "ja", [], { readingMode: "novel" });
  const jaTv = engine.translate("私の剣を見てください！彼は食べなかった。", "ja", [], { readingMode: "thuanviet" });
  assert.match(jaNovel.text, /\bta\b/i);
  assert.match(jaNovel.text, /hắn/i);
  assert.match(jaTv.text, /của tôi/i);
  assert.match(jaTv.text, /anh ấy/i);
  assert.doesNotMatch(jaTv.text, /\bhắn\b|\bkiến\b/i);

  const zhNovel = engine.translate("其实我没有办法，她真好。", "zh", [], { readingMode: "novel" });
  const zhTv = engine.translate("其实我没有办法，她真好。", "zh", [], { readingMode: "thuanviet" });
  assert.match(zhNovel.text, /kỳ thật|ta/i);
  assert.match(zhTv.text, /thật ra/i);
  assert.match(zhTv.text, /tôi/i);
  assert.match(zhTv.text, /cô ấy/i);
});

