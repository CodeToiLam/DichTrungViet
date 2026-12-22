import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const TP = require("../../VietLensExtension/manga/translation-pipeline.js");

test("sortBubblesByReadingOrder: RTL manga sorts top-to-bottom tiers, right-to-left", () => {
  const bubbles = [
    { id: "b-bl", bbox: [400, 50, 480, 200], sourceText: "Bottom Left" },
    { id: "b-tl", bbox: [50, 60, 140, 210], sourceText: "Top Left" },
    { id: "b-tr", bbox: [55, 500, 145, 650], sourceText: "Top Right" },
    { id: "b-br", bbox: [410, 520, 490, 660], sourceText: "Bottom Right" }
  ];

  const ordered = TP.sortBubblesByReadingOrder(bubbles, "rtl");
  assert.deepEqual(
    ordered.map((b: { id: number; origId: string }) => [b.id, b.origId]),
    [
      [1, "b-tr"],
      [2, "b-tl"],
      [3, "b-br"],
      [4, "b-bl"]
    ]
  );
  // Strict 1:1 origIndex tracking
  assert.deepEqual(
    ordered.map((b: { origIndex: number }) => b.origIndex),
    [2, 1, 3, 0]
  );
});

test("sortBubblesByReadingOrder: TTB webtoon sorts top-to-bottom, left-to-right on same row", () => {
  const bubbles = [
    { id: "b-bottom", bbox: [700, 100, 760, 300], sourceText: "Row 3" },
    { id: "b-row1-r", bbox: [105, 420, 165, 600], sourceText: "Row 1 Right" },
    { id: "b-row1-l", bbox: [100, 50, 160, 230], sourceText: "Row 1 Left" },
    { id: "b-row2", bbox: [380, 200, 440, 420], sourceText: "Row 2" }
  ];

  const ordered = TP.sortBubblesByReadingOrder(bubbles, "webtoon");
  assert.deepEqual(
    ordered.map((b: { id: number; origId: string }) => [b.id, b.origId]),
    [
      [1, "b-row1-l"],
      [2, "b-row1-r"],
      [3, "b-row2"],
      [4, "b-bottom"]
    ]
  );
});

test("buildTwoTierPrompt: locks Tier 1 JSON schema and injects Tier 2 style, glossary, and rolling context", () => {
  const bubbles = [
    { id: "x1", bbox: [100, 500, 180, 650], sourceText: "师兄，等等我！", translatedText: "Sư huynh, đợi ta!" },
    { id: "x2", bbox: [100, 100, 180, 250], sourceText: "我们要去宗门了吗？", translatedText: "Chúng ta đi tông môn sao?" }
  ];

  const prompt = TP.buildTwoTierPrompt({
    bubbles,
    readingDirection: "rtl",
    readingMode: "novel",
    sourceLang: "zh",
    imageSceneMode: "comic",
    storyGenre: "Tiên hiệp / Hài hước",
    customStylePrompt: "Giữ giọng điệu dí dỏm, câu thoại ngắn gọn.",
    glossary: [
      { source: "师兄", target: "Sư huynh", note: "nam gọi nam lớn hơn" },
      { source: "宗门", target: "Tông môn" },
      { source: "无关词", target: "Không khớp" }
    ],
    rollingContextPairs: [
      { source: "别跑太快！", target: "Đừng chạy nhanh quá!" },
      { source: "快到了。", target: "Sắp tới rồi." }
    ]
  });

  assert.deepEqual(prompt.expectedIds, [1, 2]);
  assert.match(prompt.systemInstruction, /TẦNG 1 - QUY TẮC ĐẦU RA CỨNG/);
  assert.match(prompt.systemInstruction, /\{"translations":\[\{"id": number, "text": string\}\]\}/);
  assert.match(prompt.systemInstruction, /TẦNG 2 - PHONG CÁCH & NGỮ CẢNH ĐỘNG/);
  assert.match(prompt.systemInstruction, /Tiên hiệp \/ Hài hước/);
  assert.match(prompt.systemInstruction, /Giữ giọng điệu dí dỏm/);
  assert.match(prompt.systemInstruction, /师兄 => Sư huynh \(nam gọi nam lớn hơn\)/);
  assert.match(prompt.systemInstruction, /宗门 => Tông môn/);
  assert.match(prompt.systemInstruction, /\[NGỮ CẢNH TRANG TRƯỚC\]/);
  assert.match(prompt.systemInstruction, /Đừng chạy nhanh quá!/);
  assert.match(prompt.userPrompt, /\[1, 2\]/);
});

test("parseAndValidateTranslations: strips markdown fences, repairs trailing commas, and preserves valid IDs on partial fallback", () => {
  const messyOutput = [
    "Đây là kết quả dịch của bạn:",
    "```json",
    "{",
    '  "sceneSummary": "Hai nhân vật nói chuyện ngoài cổng",',
    '  "translations": [',
    '    {"id": 1, "text": "Đứng lại **ngay**!", "boxType": "scream"},',
    '    {"id": 3, "text": "   "},',
    '    {"id": 4, "text": "Được thôi~"},',
    "  ],",
    "}",
    "```"
  ].join("\n");

  const fallback = new Map([
    [1, "L1-1"],
    [2, "L1-2"],
    [3, "L1-3"],
    [4, "L1-4"]
  ]);

  const parsed = TP.parseAndValidateTranslations(messyOutput, [1, 2, 3, 4], fallback);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.repaired, true);
  assert.equal(parsed.sceneSummary, "Hai nhân vật nói chuyện ngoài cổng");
  assert.deepEqual(parsed.validIds, [1, 4]);
  assert.deepEqual(parsed.missingIds, [2, 3]);
  assert.deepEqual(parsed.usedFallbackIds, [2, 3]);
  // Valid IDs keep AI output (markdown stripped); ONLY missing/empty IDs use fallback!
  assert.equal(parsed.translationsById.get(1), "Đứng lại ngay!");
  assert.equal(parsed.translationsById.get(2), "L1-2");
  assert.equal(parsed.translationsById.get(3), "L1-3");
  assert.equal(parsed.translationsById.get(4), "Được thôi~");
  assert.equal(parsed.boxTypesById.get(1), "scream");
});

test("parseAndValidateTranslations: handles completely corrupted output without throwing", () => {
  const parsed = TP.parseAndValidateTranslations("<<not valid json at all>>", [1, 2], ["fb1", "fb2"]);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.parseError.length > 0);
  assert.deepEqual(parsed.validIds, []);
  assert.deepEqual(parsed.missingIds, [1, 2]);
  assert.equal(parsed.translationsById.get(1), "fb1");
  assert.equal(parsed.translationsById.get(2), "fb2");
});

test("RollingContextMemory: enforces sliding window cap and auto-resets on story/domain switch", () => {
  const mem = new TP.RollingContextMemory({ maxPairs: 10 });
  const page1 = TP.deriveStoryScopeKey(7, "https://manga.example.com/series/naruto/chapter-1/page-1");
  const page2 = TP.deriveStoryScopeKey(7, "https://manga.example.com/series/naruto/chapter-2/page-5");
  const otherStory = TP.deriveStoryScopeKey(7, "https://manga.example.com/series/one-piece/chapter-1");
  const otherDomain = TP.deriveStoryScopeKey(7, "https://other-site.example.org/series/naruto/chapter-1");

  assert.equal(page1.storyKey, page2.storyKey);
  assert.notEqual(page1.storyKey, otherStory.storyKey);
  assert.notEqual(page1.storyKey, otherDomain.storyKey);

  // Push 14 valid pairs + 1 punctuation-only noise + 1 duplicate
  const pairs = Array.from({ length: 14 }, (_, i) => ({
    source: `台词${i + 1}`,
    target: `Thoại ${i + 1}`
  }));
  pairs.push({ source: "!!!", target: "!!!" });
  pairs.push({ source: "台词14", target: "Thoại 14" });

  mem.pushPairs(page1.scopeKey, pairs, page1.storyKey);
  const kept = mem.getPairs(page2.scopeKey, page2.storyKey);
  assert.equal(kept.length, 10);
  assert.equal(kept[0].source, "台词5");
  assert.equal(kept[9].source, "台词14");

  // Serialization roundtrip
  const snapshot = mem.toJSON();
  const restored = new TP.RollingContextMemory({ maxPairs: 10 });
  restored.fromJSON(snapshot);
  assert.equal(restored.getPairs(page2.scopeKey, page2.storyKey).length, 10);
  assert.match(restored.formatPromptBlock(page2.scopeKey, page2.storyKey), /\[NGỮ CẢNH TRANG TRƯỚC\]/);

  // Switching story resets automatically
  const afterStorySwitch = mem.pushPairs(
    otherStory.scopeKey,
    [{ source: "海贼王", target: "Vua Hải Tặc" }],
    otherStory.storyKey
  );
  assert.equal(afterStorySwitch.reset, true);
  assert.equal(afterStorySwitch.size, 1);

  // Switching domain also yields empty context on read
  assert.deepEqual(mem.getPairs(otherDomain.scopeKey, otherDomain.storyKey), []);
});

test("runTranslationWaterfall: fails over smoothly on 429, timeout, and empty output", async () => {
  const wf = await TP.runTranslationWaterfall(
    [
      {
        name: "primary-429",
        timeoutMs: 500,
        run: async () => {
          const err: Error & { status?: number } = new Error("Rate limit exceeded");
          err.status = 429;
          throw err;
        }
      },
      {
        name: "secondary-timeout",
        timeoutMs: 40,
        run: () => new Promise(() => {}) // Never resolves; must timeout quickly
      },
      {
        name: "tertiary-empty",
        timeoutMs: 200,
        run: async () => null
      },
      {
        name: "google-free",
        timeoutMs: 500,
        run: async () => ({ translations: [{ id: 1, text: "Xin chào" }] })
      }
    ],
    {},
    { timeoutMs: 200 }
  );

  assert.equal(wf.ok, true);
  assert.equal(wf.fellBack, true);
  assert.equal(wf.providerUsed, "google-free");
  assert.equal(wf.attempts.length, 4);
  assert.equal(wf.attempts[0].transient, true);
  assert.equal(wf.attempts[1].transient, true);
  assert.deepEqual(wf.result, { translations: [{ id: 1, text: "Xin chào" }] });
});

test("Google Free Translate URL builder and response parser", () => {
  const url = TP.buildGoogleFreeTranslateUrl("你好世界", "zh", "vi");
  assert.match(url, /client=gtx/);
  assert.match(url, /sl=zh-CN/);
  assert.match(url, /tl=vi/);

  const parsed = TP.parseGoogleFreeTranslateResponse([
    [
      ["Xin chào ", "你好"],
      ["thế giới", "世界"]
    ]
  ]);
  assert.equal(parsed, "Xin chào thế giới");
});

test("LruTtlCache: expires TTL entries and evicts least-recently-used entry", () => {
  let fakeNow = 1000;
  const cache = new TP.LruTtlCache({ maxEntries: 2, ttlMs: 5000, nowFn: () => fakeNow });

  cache.set("a", { blocks: [1] });
  cache.set("b", { blocks: [2] });
  // Touch "a" so "b" becomes LRU
  assert.deepEqual(cache.get("a"), { blocks: [1] });
  cache.set("c", { blocks: [3] });

  assert.equal(cache.get("b"), undefined);
  assert.deepEqual(cache.get("a"), { blocks: [1] });
  assert.deepEqual(cache.get("c"), { blocks: [3] });

  // Advance past TTL
  fakeNow += 6000;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.pruneExpired(), 1);
  assert.equal(cache.size, 0);
});

test("InFlightDeduplicator: concurrent duplicate requests share a single execution", async () => {
  const deduper = new TP.InFlightDeduplicator();
  let runs = 0;

  const task = () =>
    deduper.run("img-hash-1", async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true, id: runs };
    });

  const [r1, r2, r3] = await Promise.all([task(), task(), task()]);
  assert.equal(runs, 1);
  assert.equal(deduper.dedupedCount, 2);
  assert.equal(deduper.pendingCount, 0);
  assert.deepEqual(r1, { ok: true, id: 1 });
  assert.deepEqual(r2, { ok: true, id: 1 });
  assert.deepEqual(r3, { ok: true, id: 1 });

  // After finishing, a fresh call executes again
  const r4 = await task();
  assert.equal(runs, 2);
  assert.deepEqual(r4, { ok: true, id: 2 });
});

test("Ecommerce vs Comic isolation: resolveImageSceneMode covers all major marketplaces and supports manual override", () => {
  const muMod = require("../../VietLensExtension/manga-utils.js");
  const MangaUtils =
    muMod && typeof muMod.resolveImageSceneMode === "function"
      ? muMod
      : (globalThis as any).VietLensMangaUtils;

  const ecommerceUrls = [
    "https://item.taobao.com/item.htm?id=123",
    "https://detail.tmall.com/item.htm?id=456",
    "https://detail.1688.com/offer/789.html",
    "https://item.jd.com/1001.html",
    "https://mobile.yangkeduo.com/goods.html",
    "https://shopee.vn/product/1/2",
    "https://down-vn.img.susercontent.com/file/abc",
    "https://www.lazada.vn/products/test-i123.html",
    "https://www.aliexpress.com/item/123.html",
    "https://www.amazon.co.jp/dp/B000123",
    "https://tiki.vn/test-p123.html"
  ];
  for (const url of ecommerceUrls) {
    assert.equal(
      MangaUtils.resolveImageSceneMode("auto", url, "ja", "novel"),
      "ecommerce",
      `Expected ecommerce mode for ${url} even when sourceLang=ja and readingMode=novel`
    );
  }

  assert.equal(MangaUtils.resolveImageSceneMode("auto", "https://mangadex.org/chapter/1", "ja", "thuanviet"), "comic");
  assert.equal(MangaUtils.resolveImageSceneMode("auto", "https://www.webtoons.com/en/test", "en", "thuanviet"), "comic");
  assert.equal(MangaUtils.resolveImageSceneMode("auto", "https://www.pixiv.net/artworks/999", "ja", "thuanviet"), "comic");

  // Manual UI override always wins
  assert.equal(MangaUtils.resolveImageSceneMode("comic", "https://shopee.vn/product/1/2", "zh", "thuanviet"), "comic");
  assert.equal(MangaUtils.resolveImageSceneMode("ecommerce", "https://mangadex.org/chapter/1", "ja", "novel"), "ecommerce");
});

test("Ecommerce vs Comic isolation: buildTwoTierPrompt forces TTB/LTR, uses TMĐT preset, and blocks comic context leakage", () => {
  const tableCells = [
    { id: "cell-r1-right", bbox: [100, 460, 160, 680], sourceText: "XL码", translatedText: "Size XL" },
    { id: "cell-r1-left", bbox: [100, 80, 160, 300], sourceText: "衣长", translatedText: "Dài áo" },
    { id: "cell-r2-left", bbox: [220, 80, 280, 300], sourceText: "纯棉材质", translatedText: "Chất liệu cotton" }
  ];

  const ecomPrompt = TP.buildTwoTierPrompt({
    bubbles: tableCells,
    imageSceneMode: "ecommerce",
    readingDirection: "rtl", // caller mistakenly passes RTL — must be forced to TTB/LTR!
    readingMode: "novel",
    sourceLang: "ja",
    storyGenre: "Tiên hiệp / Huyền huyễn",
    customStylePrompt: "Xưng hô mày - tao thật gắt",
    glossary: [
      { source: "纯棉", target: "Cotton 100%" },
      { source: "林动", target: "Lâm Động" }
    ],
    rollingContextPairs: [
      { source: "你找死！", target: "Mày muốn chết à!" }
    ],
    chapterContextPrompt: "Nhân vật chính đang tức giận ở tông môn."
  });

  assert.equal(ecomPrompt.direction, "ttb");
  assert.equal(ecomPrompt.imageSceneMode, "ecommerce");
  assert.deepEqual(
    ecomPrompt.orderedBubbles.map((b: { origId: string }) => b.origId),
    ["cell-r1-left", "cell-r1-right", "cell-r2-left"]
  );
  assert.match(ecomPrompt.systemInstruction, /PRESET DỊCH ẢNH TMĐT/);
  assert.match(ecomPrompt.systemInstruction, /\[THUẬT NGỮ SẢN PHẨM BẮT BUỘC\]/);
  assert.match(ecomPrompt.systemInstruction, /纯棉 => Cotton 100%/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /林动/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /\[NGỮ CẢNH TRANG TRƯỚC\]/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /Mày muốn chết à!/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /Xưng hô mày - tao/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /Tiên hiệp \/ Huyền huyễn/);
  assert.doesNotMatch(ecomPrompt.systemInstruction, /Nhân vật chính đang tức giận/);
  assert.doesNotMatch(ecomPrompt.userPrompt, /bóng thoại/);

  // Meanwhile Comic mode preserves RTL + rolling context + custom style + genre
  const comicPrompt = TP.buildTwoTierPrompt({
    bubbles: tableCells,
    imageSceneMode: "comic",
    readingDirection: "rtl",
    readingMode: "novel",
    sourceLang: "ja",
    storyGenre: "Tiên hiệp / Huyền huyễn",
    customStylePrompt: "Giữ giọng điệu hào sảng",
    rollingContextPairs: [{ source: "师兄", target: "Sư huynh" }]
  });

  assert.equal(comicPrompt.direction, "rtl");
  assert.equal(comicPrompt.imageSceneMode, "comic");
  assert.deepEqual(
    comicPrompt.orderedBubbles.map((b: { origId: string }) => b.origId),
    ["cell-r1-right", "cell-r1-left", "cell-r2-left"]
  );
  assert.match(comicPrompt.systemInstruction, /\[NGỮ CẢNH TRANG TRƯỚC\]/);
  assert.match(comicPrompt.systemInstruction, /Giữ giọng điệu hào sảng/);
  assert.match(comicPrompt.systemInstruction, /Tiên hiệp \/ Huyền huyễn/);
});

test("Ecommerce vs Comic isolation: background.js gates Rolling Context and content.js keeps rectangular layout on ecommerce", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const bgCode = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/background.js"), "utf8");
  const contentCode = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/content.js"), "utf8");

  // Every ROLLING_CONTEXT.pushPairs call in background.js must be gated on imageSceneMode === "comic"
  const pushMatches = bgCode.match(/if\s*\([^\n]*imageSceneMode === "comic"[^\n]*\)\s*\{\s*ROLLING_CONTEXT\.pushPairs/g) || [];
  const totalPushes = (bgCode.match(/ROLLING_CONTEXT\.pushPairs\(/g) || []).length;
  assert.equal(pushMatches.length, totalPushes);
  assert.ok(totalPushes >= 2);
  assert.match(bgCode, /isComicScene && settings\.chapterContextEnabled !== false\s*\?\s*ROLLING_CONTEXT\.getPairs/);

  // content.js disables oval/contour/Voronoi bubble shaping on ecommerce blocks and auto-detects ecommerce pages
  assert.match(contentCode, /pageSceneAuto === "ecommerce"/);
  assert.match(contentCode, /useOvalProfile:\s*!isSfx && !isEcommerceBlock && isDialogueShape/);
  assert.match(contentCode, /var isDialogueShape = !isSfx && !isEcommerceBlock/);
});

