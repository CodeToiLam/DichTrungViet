import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const vpLoaded = require("../../VietLensExtension/vietphrase-engine.js");
const vpMod =
  vpLoaded && typeof vpLoaded.VietPhraseEngine === "function"
    ? vpLoaded
    : (globalThis as Record<string, any>).VietLensVietPhrase;
const mtLoaded = require("../../VietLensExtension/mt-utils.js");
const mtMod =
  mtLoaded && typeof mtLoaded.protectTermsForNeuralMt === "function"
    ? mtLoaded
    : (globalThis as Record<string, any>).VietLensMtUtils;

const { VietPhraseEngine, postProcessVietnamese } = vpMod;
const {
  shouldBypassNeuralMtForThuanViet,
  protectTermsForNeuralMt,
  splitTextIntoMtChunks,
  restoreAndValidateMtOutput,
  validatePolishOutput,
  hasExcessiveRepetition
} = mtMod;

function readGz(dictDir: string, name: string): string {
  const full = path.join(dictDir, name);
  if (!fs.existsSync(full)) return "";
  return zlib.gunzipSync(fs.readFileSync(full)).toString("utf8");
}

function loadEngine() {
  const dictDir = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");
  const eng = new VietPhraseEngine();
  eng.loadFromTexts(
    readGz(dictDir, "vietphrase.tsv.gz"),
    readGz(dictDir, "luatnhan.tsv.gz"),
    readGz(dictDir, "hanviet.tsv.gz"),
    readGz(dictDir, "names.tsv.gz"),
    {
      namesOverrideTsv: readGz(dictDir, "names_override.tsv.gz"),
      thuanVietTsv: readGz(dictDir, "thuanviet_override.tsv.gz")
    }
  );
  return eng;
}

test("shouldBypassNeuralMtForThuanViet routes UI labels & Taobao keyword soups to dict, prose to neural MT", () => {
  const eng = loadEngine();
  assert.equal(shouldBypassNeuralMtForThuanViet("购物车", eng, []), true);
  assert.equal(shouldBypassNeuralMtForThuanViet("大号被夹 孕婴可用 烘被除螨 控温10元", eng, []), true);
  assert.equal(shouldBypassNeuralMtForThuanViet("我昨天在淘宝买的那件衣服非常好看，而且价格也很便宜。", eng, []), false);
  assert.equal(shouldBypassNeuralMtForThuanViet("对不起，我不是故意迟到的，路上太堵车了。", eng, []), false);
  assert.equal(shouldBypassNeuralMtForThuanViet("異世界の冒険", eng, []), true);
});

test("protectTermsForNeuralMt locks Glossary, brands, and Names Override into 【k】 without hijacking everyday words", () => {
  const eng = loadEngine();
  const glossary = [{ source: "宗门", target: "Tông môn" }];

  const r1 = protectTermsForNeuralMt("爱丽丝和美杜莎在淘宝买了女装回到宗门。", eng, glossary);
  assert.match(r1.maskedText, /【0】和【1】在【2】买了女装回到【3】/);
  assert.deepEqual(
    r1.placeholders.map((p: any) => p.target),
    ["Alice", "Medusa", "Taobao", "Tông môn"]
  );
});

test("restoreAndValidateMtOutput restores placeholders and blocks dropped names, bad digits, leaked Hanzi & loops", () => {
  const ph = [
    { index: 0, token: "【0】", target: "Alice" },
    { index: 1, token: "【1】", target: "Medusa" }
  ];

  const ok = restoreAndValidateMtOutput(
    "【0】和【1】买了10件衣服。",
    "【0】 và 【1】 đã mua 10 bộ quần áo.",
    ph,
    "FALLBACK",
    { thuanVietMode: true }
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.text, "Alice và Medusa đã mua 10 bộ quần áo.");

  const badPh = restoreAndValidateMtOutput(
    "【0】和【1】",
    "【0】 đi về nhà.",
    ph,
    "FALLBACK"
  );
  assert.equal(badPh.valid, false);
  assert.equal(badPh.text, "FALLBACK");

  const badDigit = restoreAndValidateMtOutput(
    "【0】买了10件",
    "【0】 đã mua 100 bộ",
    [ph[0]],
    "FALLBACK"
  );
  assert.equal(badDigit.valid, false);
  assert.equal(badDigit.reason, "digit_mismatch");

  const leaked = restoreAndValidateMtOutput(
    "【0】很可爱",
    "【0】 rất 可爱",
    [ph[0]],
    "FALLBACK"
  );
  assert.equal(leaked.valid, false);
  assert.equal(leaked.reason, "leaked_hanzi");

  const looped = restoreAndValidateMtOutput(
    "这款料理很好吃",
    "Món ăn kèm đồ ăn và đồ ăn và đồ ăn và đồ ăn rất ngon",
    [],
    "FALLBACK"
  );
  assert.equal(looped.valid, false);
  assert.equal(looped.reason, "repetition_loop");
  assert.equal(hasExcessiveRepetition("rất rất rất ngon đi"), false);
});

test("validatePolishOutput preserves digits and locked ASCII proper names against vp2vi corruption", () => {
  const good = validatePolishOutput(
    "Bộ y phục ta mua ở Taobao giá 10 tệ.",
    "Bộ quần áo tôi mua ở Taobao giá 10 tệ.",
    ["Taobao"]
  );
  assert.equal(good.valid, true);

  const lostBrand = validatePolishOutput(
    "Bộ y phục ta mua ở Taobao.",
    "Bộ quần áo tôi mua ở Tao.",
    ["Taobao"]
  );
  assert.equal(lostBrand.valid, false);
  assert.equal(lostBrand.text, "Bộ y phục ta mua ở Taobao.");
});

test("splitTextIntoMtChunks keeps multi-line structure and stays under maxChars", () => {
  const longText = "第一句话很长很长。".repeat(30) + "\n第二段话在这里。";
  const chunks = splitTextIntoMtChunks(longText, 120);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c: any) => c.text.length <= 120));
  assert.equal(chunks[chunks.length - 1].lineIndex, 1);
});

test("Cleaned Thuần Việt dictionary & postProcessVietnamese handle real-world conversational sentences", () => {
  const eng = loadEngine();
  assert.match(eng.translate("我家里还有很多东西没收拾。", [], { readingMode: "thuanviet" }), /chưa dọn dẹp/i);
  assert.match(eng.translate("不仅价格实惠，而且质量也比想象中好得多。", [], { readingMode: "thuanviet" }), /phải chăng.*chất lượng/i);
  assert.match(eng.translate("你确定要这么做吗？", [], { readingMode: "thuanviet" }), /chắc chắn/i);
  assert.match(eng.translate("这款和食料理套餐在东京很受欢迎", [], { readingMode: "thuanviet" }), /ẩm thực Nhật Bản.*suất ăn.*được ưa thích/i);
  assert.match(eng.translate("林风回到宗门，准备开始修炼！", [{ source: "宗门", target: "Tông môn" }, { source: "林风", target: "Lâm Phong" }], { readingMode: "thuanviet" }), /tu luyện!/i);
  assert.equal(postProcessVietnamese("Hắn nhìn thấy nàng， trong trong lòng cảm thấy rất vui.", { thuanVietMode: true }), "Anh ấy nhìn thấy cô ấy, trong lòng cảm thấy rất vui.");
  assert.equal(postProcessVietnamese("Ta đặt sách lên bàn, tự ngươi đi lấy đi.", { thuanVietMode: true }), "Tôi đặt sách lên bàn, tự bạn đi lấy đi.");
});
