import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const SfxNormalizer = require("../../VietLensExtension/engine/sfx-normalizer.js");
const DOMChunker = require("../../VietLensExtension/engine/dom-chunker.js");
const { VietPhraseEngine } = require("../../VietLensExtension/vietphrase-engine.js");
const { MultiLangEngine } = require("../../VietLensExtension/multi-lang-engine.js");
const Inpainter = require("../../VietLensExtension/manga/inpainter.js");
const BubbleFitter = require("../../VietLensExtension/manga/bubble-fitter.js");
const Typesetter = require("../../VietLensExtension/manga/typesetter.js");
const MangaUtils = require("../../VietLensExtension/manga-utils.js");

const DICT_DIR = path.resolve(import.meta.dirname, "../../VietLensExtension/dict");

function readGzText(filename: string): string {
  const full = path.join(DICT_DIR, filename);
  return zlib.gunzipSync(fs.readFileSync(full)).toString("utf8");
}

test("sfx-normalizer handles variable-length Chinese interjections & SFX while preserving expressive symbols", () => {
  const r1 = SfxNormalizer.normalizeChineseSfx("啊啊啊～");
  assert.match(r1, /^Aa+~$/);

  const r2 = SfxNormalizer.normalizeChineseSfx("嗯……");
  assert.equal(r2, "Ưm…");

  const r3 = SfxNormalizer.normalizeChineseSfx("哈啊哈啊♡");
  assert.ok(r3.includes("Hộc") && r3.includes("♡"), `got: ${r3}`);

  const r4 = SfxNormalizer.normalizeChineseSfx("呜呜♥");
  assert.ok(r4.includes("Hu hu") && r4.includes("♥"), `got: ${r4}`);

  const r5 = SfxNormalizer.normalizeChineseSfx("嘶——");
  assert.ok(r5.includes("Xuýt") && r5.includes("…"), `got: ${r5}`);

  const r6 = SfxNormalizer.normalizeChineseSfx("噗嗤♪");
  assert.ok(r6.includes("Phì") && r6.includes("♪"), `got: ${r6}`);

  const r7 = SfxNormalizer.normalizeChineseSfx("啪!");
  assert.equal(r7, "Bốp!");
});

test("sfx-normalizer handles Japanese Hiragana/Katakana SFX & breath sequences cleanly", () => {
  assert.ok(SfxNormalizer.normalizeJapaneseSfx("ああっ～").includes("~"));
  assert.match(SfxNormalizer.normalizeJapaneseSfx("ああっ～"), /Aaa~/);

  const n = SfxNormalizer.normalizeJapaneseSfx("んんっ…");
  assert.ok(n.includes("Ưm") && n.includes("…"), `got: ${n}`);

  const h = SfxNormalizer.normalizeJapaneseSfx("ハァハァ");
  assert.ok(h.includes("Hộc"), `got: ${h}`);

  const d = SfxNormalizer.normalizeJapaneseSfx("ドキドキ");
  assert.equal(d, "Thình thịch");

  const k = SfxNormalizer.normalizeJapaneseSfx("チュッ♡");
  assert.ok(k.includes("Chụt") && k.includes("♡"), `got: ${k}`);

  const p = SfxNormalizer.normalizeJapaneseSfx("パンッ!");
  assert.equal(p, "Bốp!");
});

test("normalizeCjkPunctuation converts full-width wave dash to ~ and preserves ♡ ♥ ♪ … verbatim", () => {
  const input = "「你好～♡」……真的吗♥？太棒了♪！";
  const out = DOMChunker.normalizeCjkPunctuation(input);
  assert.ok(out.includes("~"), `missing ~ in: ${out}`);
  assert.ok(!out.includes("～"), `full-width ～ should convert to ~: ${out}`);
  assert.ok(out.includes("♡"), `missing ♡ in: ${out}`);
  assert.ok(out.includes("♥"), `missing ♥ in: ${out}`);
  assert.ok(out.includes("♪"), `missing ♪ in: ${out}`);
  assert.ok(out.includes("……") || out.includes("…"), `missing … in: ${out}`);
});

test("colloquial_ext.tsv.gz and javi_sfx_ext.tsv.gz load cleanly into offline engines with no leaked sentinels", () => {
  const colExt = readGzText("colloquial_ext.tsv.gz");
  const jaExt = readGzText("javi_sfx_ext.tsv.gz");
  const hv = readGzText("hanviet.tsv.gz");
  const ln = readGzText("luatnhan.tsv.gz");
  const names = readGzText("names.tsv.gz");
  const namesOv = readGzText("names_override.tsv.gz");
  const tvOv = readGzText("thuanviet_override.tsv.gz");
  const javi = readGzText("javi.tsv.gz");

  assert.ok(colExt.split("\n").filter(Boolean).length >= 300, "colloquial_ext should have >=300 clean entries");
  assert.ok(jaExt.split("\n").filter(Boolean).length >= 250, "javi_sfx_ext should have >=250 clean entries");

  const vpEngine = new VietPhraseEngine();
  vpEngine.loadFromTexts("", ln, hv, names, {
    namesOverrideTsv: namesOv,
    thuanVietTsv: tvOv,
    colloquialExtTsv: colExt
  });

  const out1 = vpEngine.translate("他彻底破防了，简直社死～♡", [], { readingMode: "thuanviet" });
  assert.ok(!out1.includes("\u0001") && !out1.includes("\u0002"), `sentinel leaked: ${out1}`);
  assert.ok(out1.includes("~") && out1.includes("♡"), `expressive symbols lost: ${out1}`);
  assert.ok(/sụp đổ tâm lý|đúng chỗ đau/i.test(out1), `expected colloquial slang in: ${out1}`);
  assert.ok(/quê muốn độn thổ/i.test(out1), `expected 社死 colloquial translation in: ${out1}`);

  const out2 = vpEngine.translate("啊啊啊～嗯……她脸红了♪", [], { readingMode: "thuanviet" });
  assert.ok(out2.includes("A") && out2.includes("~") && out2.includes("…") && out2.includes("♪"), `bad SFX output: ${out2}`);
  assert.ok(/đỏ mặt/i.test(out2), `expected 脸红 -> đỏ mặt in: ${out2}`);

  const out3 = vpEngine.translate("傲娇", [], { readingMode: "thuanviet" });
  assert.ok(/tsundere|ngoài lạnh trong nóng/i.test(out3), `expected 傲娇 in: ${out3}`);

  const out4 = vpEngine.translate("他有点社恐，差点黑化。", [], { readingMode: "thuanviet" });
  assert.ok(/sợ giao tiếp xã hội/i.test(out4), `expected 社恐 in: ${out4}`);
  assert.ok(/hắc hóa/i.test(out4), `expected 黑化 in: ${out4}`);

  const multi = new MultiLangEngine();
  multi.loadFromTexts({
    vpTsv: "",
    lnTsv: ln,
    hvTsv: hv,
    namesTsv: names,
    namesOverrideTsv: namesOv,
    thuanVietTsv: tvOv,
    colloquialExtTsv: colExt,
    javiTsv: javi,
    javiSfxExtTsv: jaExt
  });

  const ja1 = multi.translate("ドキドキ…チュッ♡", "ja", [], { readingMode: "thuanviet", isOcr: true });
  assert.ok(!ja1.text.includes("\u0001") && !ja1.text.includes("\u0002"), `JA sentinel leaked: ${ja1.text}`);
  assert.ok(/thình thịch/i.test(ja1.text) && /chụt/i.test(ja1.text), `JA SFX mismatch: ${ja1.text}`);
  assert.ok(ja1.text.includes("…") && ja1.text.includes("♡"), `JA symbols lost: ${ja1.text}`);

  const ja2 = multi.translate("ハァハァ～", "ja", [], { readingMode: "thuanviet", isOcr: true });
  assert.ok(/hộc/i.test(ja2.text) && ja2.text.includes("~"), `JA breath mismatch: ${ja2.text}`);
});

test("Kites clean-room upgrades: adaptive fontHeight dilation, dark-card polarity, normalized DP line cost", () => {
  // 1. Adaptive stroke dilation scales up when fontHeight is large (SFX halos)
  const w = 64;
  const h = 64;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 250;
    rgba[i * 4 + 1] = 250;
    rgba[i * 4 + 2] = 250;
    rgba[i * 4 + 3] = 255;
  }
  for (let y = 26; y <= 38; y++) {
    for (let x = 28; x <= 36; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = 15;
      rgba[o + 1] = 15;
      rgba[o + 2] = 15;
    }
  }
  const smallD = Inpainter.buildStrokeMask(rgba, w, h, { fontHeight: 12 });
  const largeD = Inpainter.buildStrokeMask(rgba, w, h, { fontHeight: 40 });
  const sumMask = (m: Uint8Array) => {
    let s = 0;
    for (let i = 0; i < m.length; i++) s += m[i];
    return s;
  };
  assert.ok(sumMask(largeD.mask) > sumMask(smallD.mask), "larger fontHeight should dilate stroke mask wider");

  // 2. 16-bin histogram detects dark narration card background even with bright white text strokes
  const darkCard = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    darkCard[i * 4] = 20;
    darkCard[i * 4 + 1] = 24;
    darkCard[i * 4 + 2] = 32;
    darkCard[i * 4 + 3] = 255;
  }
  for (let y = 20; y <= 40; y += 2) {
    for (let x = 18; x <= 46; x++) {
      const o = (y * w + x) * 4;
      darkCard[o] = 250;
      darkCard[o + 1] = 250;
      darkCard[o + 2] = 250;
    }
  }
  const bg = BubbleFitter.sampleInteriorBackground(darkCard, w, h, 4, 4, w - 5, h - 5);
  assert.ok(bg[3] < 60, `expected dark narration card luminance < 60, got ${bg[3]}`);

  // 3. Normalized DP cost penalizes unnecessary extra lines
  const words = ["Tôi", "không", "sao", "đâu"];
  const widths = words.map((t) => t.length * 8);
  const dp1 = Typesetter.wrapWordsContourDP(words, widths, 6, [{ cx: 100, cy: 20, width: 180 }]);
  const dp3 = Typesetter.wrapWordsContourDP(words, widths, 6, [
    { cx: 100, cy: 10, width: 180 },
    { cx: 100, cy: 26, width: 180 },
    { cx: 100, cy: 42, width: 180 }
  ]);
  assert.ok(dp1 && dp3, "DP solutions should exist");
  assert.ok(dp1.cost < dp3.cost, `expected 1-line cost (${dp1.cost}) < 3-line cost (${dp3.cost})`);
});

test("CORS tainted canvas bypass helpers resolve lazy-load webtoon attributes and cross-origin URLs", () => {
  assert.equal(MangaUtils.isPlaceholderImageUrl(""), true);
  assert.equal(MangaUtils.isPlaceholderImageUrl("data:image/gif;base64,R0lGODlhAQABAAAAACw="), true);
  assert.equal(MangaUtils.isPlaceholderImageUrl("https://cdn.example.com/page01.webp"), false);

  const lazyImg = {
    currentSrc: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
    src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
    getAttribute: (name: string) =>
      name === "data-original" ? "//img-cdn.webtoon.test/ch1/001.jpg" : ""
  };
  assert.equal(
    MangaUtils.resolveImageSourceUrl(lazyImg, "https://reader.site/ch1"),
    "https://img-cdn.webtoon.test/ch1/001.jpg"
  );

  const lazySrcImg = {
    currentSrc: "",
    src: "",
    getAttribute: (name: string) =>
      name === "data-lazy-src" ? "/media/ch2/002.png" : ""
  };
  assert.equal(
    MangaUtils.resolveImageSourceUrl(lazySrcImg, "https://reader.site/ch2/"),
    "https://reader.site/media/ch2/002.png"
  );

  assert.equal(
    MangaUtils.isCrossOriginImageUrl("https://i.pximg.net/img-original/a.png", "https://www.pixiv.net/artworks/1"),
    true
  );
  assert.equal(
    MangaUtils.isCrossOriginImageUrl("https://reader.site/media/002.png", "https://reader.site/ch2"),
    false
  );
  assert.equal(
    MangaUtils.isCrossOriginImageUrl("data:image/png;base64,aaaa", "https://reader.site/ch2"),
    false
  );
});

test("Regression: manga-utils exposes globalThis.MangaUtils and content.js never throws ReferenceError on MangaUtils", () => {
  assert.equal((globalThis as any).MangaUtils, (globalThis as any).VietLensMangaUtils);
  assert.equal(typeof (globalThis as any).MangaUtils.resolveImageSourceUrl, "function");

  const contentCode = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../VietLensExtension/content.js"),
    "utf8"
  );
  assert.doesNotMatch(
    contentCode,
    /\(\s*MangaUtils\s*&&/,
    "content.js must guard MangaUtils with typeof check or globalThis.VietLensMangaUtils"
  );
  assert.match(contentCode, /typeof MangaUtils !== "undefined"/);
  assert.match(contentCode, /img\.dataset\s*&&\s*!img\.dataset\.vlImgHooked/);
});

