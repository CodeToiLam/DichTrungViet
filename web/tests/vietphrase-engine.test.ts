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

const { VietPhraseEngine, isChineseText } = vpMod;

function loadRealEngine() {
  const dictDir = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");
  const vpTsv = zlib.gunzipSync(fs.readFileSync(path.join(dictDir, "vietphrase.tsv.gz"))).toString("utf8");
  const lnTsv = zlib.gunzipSync(fs.readFileSync(path.join(dictDir, "luatnhan.tsv.gz"))).toString("utf8");
  const hvTsv = zlib.gunzipSync(fs.readFileSync(path.join(dictDir, "hanviet.tsv.gz"))).toString("utf8");
  const namesTsv = zlib.gunzipSync(fs.readFileSync(path.join(dictDir, "names.tsv.gz"))).toString("utf8");
  const engine = new VietPhraseEngine();
  engine.loadFromTexts(vpTsv, lnTsv, hvTsv, namesTsv);
  return engine;
}

test("VietPhraseEngine loads compressed full dictionaries cleanly and rapidly", () => {
  const t0 = performance.now();
  const engine = loadRealEngine();
  const elapsed = performance.now() - t0;

  assert.equal(engine.stats.loaded, true);
  assert.ok(engine.stats.namesCount > 100_000, "Expected 100k+ Names entries");
  assert.ok(engine.stats.vietPhraseCount > 1_000_000, "Expected 1M+ VietPhrase entries");
  assert.ok(engine.stats.hanVietCount > 10_000, "Expected 10k+ Han-Viet entries");
  assert.ok(elapsed < 4000, `Dictionary load took too long: ${elapsed}ms`);
});

test("VietPhraseEngine translates Chinese web & novel text offline with Glossary & LuatNhan", () => {
  const engine = loadRealEngine();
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

test("isChineseText distinguishes Chinese Hanzi from Japanese Kana and Korean Hangul", () => {
  assert.equal(isChineseText("凡人修仙传"), true);
  assert.equal(isChineseText("第1章"), true);
  assert.equal(isChineseText("異世界の冒険"), false);
  assert.equal(isChineseText("안녕하세요"), false);
  assert.equal(isChineseText("Hello world"), false);
});

test("VietPhraseEngine handles natural pronouns, particle skipping, chapters, and dates", () => {
  const engine = loadRealEngine();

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
  const engine = loadRealEngine();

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
