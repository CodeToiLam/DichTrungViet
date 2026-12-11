import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const loaded = require("../../VietLensExtension/manga-utils.js");
const utils =
  loaded && typeof loaded.computeVerticalTiles === "function"
    ? loaded
    : (globalThis as Record<string, any>).VietLensMangaUtils;

test("computeVerticalTiles keeps short images intact and slices tall webtoons with overlap", () => {
  const shortTiles = utils.computeVerticalTiles(800, 1400);
  assert.equal(shortTiles.length, 1);
  assert.equal(shortTiles[0].y, 0);
  assert.equal(shortTiles[0].height, 1400);

  const tallTiles = utils.computeVerticalTiles(800, 4800, {
    triggerHeight: 1600,
    maxTileHeight: 1320,
    overlap: 140
  });
  assert.ok(tallTiles.length >= 4, "Expected at least 4 tiles for 4800px strip");
  assert.equal(tallTiles[0].y, 0);
  assert.equal(tallTiles[tallTiles.length - 1].y + tallTiles[tallTiles.length - 1].height, 4800);

  // Adjacent tiles must overlap by at least 140px
  for (let i = 1; i < tallTiles.length; i++) {
    const prevEnd = tallTiles[i - 1].y + tallTiles[i - 1].height;
    assert.ok(prevEnd - tallTiles[i].y >= 140, `Tile ${i} overlap too small`);
  }
});

test("remapTileBboxToFull maps tile-local Y coordinates accurately back to full strip", () => {
  const tile = { index: 1, x: 0, y: 1180, width: 800, height: 1320 };
  const mapped = utils.remapTileBboxToFull([500, 200, 600, 450], tile, 5000);
  // 1180 + 0.5 * 1320 = 1840px => 1840 / 5000 * 1000 = 368
  assert.equal(mapped.bbox[0], 368);
  assert.equal(mapped.bbox[1], 200);
  // 1180 + 0.6 * 1320 = 1972px => 394.4
  assert.equal(mapped.bbox[2], 394.4);
  assert.equal(mapped.bbox[3], 450);
  assert.equal(mapped.edgeMarginScore, 400);
});

test("deduplicateTiledBlocks merges overlap duplicates and keeps bubble further from tile edge", () => {
  const blocks = [
    {
      id: "edge-clipped",
      sourceText: "师兄小心",
      translatedText: "Sư huynh cẩn thận!",
      bbox: [240, 150, 290, 320],
      edgeMarginScore: 15
    },
    {
      id: "centered-clean",
      sourceText: "师兄小心！",
      translatedText: "Sư huynh, cẩn thận phía sau!",
      bbox: [242, 148, 292, 322],
      edgeMarginScore: 420
    },
    {
      id: "distinct-bubble",
      sourceText: "退下",
      translatedText: "Lui xuống!",
      bbox: [500, 600, 560, 760],
      edgeMarginScore: 300
    }
  ];
  const deduped = utils.deduplicateTiledBlocks(blocks);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, "centered-clean");
  assert.equal(deduped[1].id, "distinct-bubble");
});

test("expandVerticalBubbleBox widens skinny vertical CJK dialogue boxes without hitting neighbors", () => {
  const narrowBubble = [100, 400, 340, 480]; // w=80, h=240 (very tall vertical Chinese)
  const rightNeighbor = [120, 515, 280, 650];
  const expanded = utils.expandVerticalBubbleBox(
    narrowBubble,
    "bubble",
    [narrowBubble, rightNeighbor],
    0,
    1.5
  );
  assert.ok(expanded[1] < narrowBubble[1], "Left edge should widen");
  assert.ok(expanded[3] <= rightNeighbor[1] - 8, "Right edge must not collide with neighbor");
  assert.ok(expanded[3] - expanded[1] > 80, "Width should increase for Vietnamese horizontal text");

  // Narration boxes stay exact
  const narration = utils.expandVerticalBubbleBox(narrowBubble, "narration", [narrowBubble], 0, 1.5);
  assert.deepEqual(narration, narrowBubble);
});

test("filterBlocksBySfx removes SFX and stretched screams by default, preserves when enabled", () => {
  const blocks = [
    { blockType: "dialogue", sourceText: "住手！", translatedText: "Dừng tay!" },
    { blockType: "narration", sourceText: "三日后", translatedText: "Ba ngày sau" },
    { blockType: "sfx", sourceText: "轰隆", translatedText: "Uỳnh!" },
    { blockType: "dialogue", sourceText: "啊啊啊", translatedText: "Ahhhhhh!" },
    { blockType: "dialogue", sourceText: "刷刷", translatedText: "Vút vút!" }
  ];

  const clean = utils.filterBlocksBySfx(blocks, false);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].translatedText, "Dừng tay!");
  assert.equal(clean[1].translatedText, "Ba ngày sau");

  const withSfx = utils.filterBlocksBySfx(blocks, true);
  assert.equal(withSfx.length, 5);
});

test("sampleBubbleColorsFromRgba detects dark bubble vs cream/white paper bubble accurately", () => {
  const w = 100;
  const h = 100;

  // Dark speech bubble rgb(20, 22, 28)
  const darkBuf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    darkBuf[i * 4] = 20;
    darkBuf[i * 4 + 1] = 22;
    darkBuf[i * 4 + 2] = 28;
    darkBuf[i * 4 + 3] = 255;
  }
  const darkRes = utils.sampleBubbleColorsFromRgba(darkBuf, w, h, [100, 100, 900, 900]);
  assert.equal(darkRes.isDarkBg, true);
  assert.equal(darkRes.textColor, "#f8fafc");
  assert.equal(darkRes.bgColor, "rgb(20, 22, 28)");

  // Warm cream comic paper rgb(248, 244, 232)
  const creamBuf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    creamBuf[i * 4] = 248;
    creamBuf[i * 4 + 1] = 244;
    creamBuf[i * 4 + 2] = 232;
    creamBuf[i * 4 + 3] = 255;
  }
  const creamRes = utils.sampleBubbleColorsFromRgba(creamBuf, w, h, [100, 100, 900, 900]);
  assert.equal(creamRes.isDarkBg, false);
  assert.equal(creamRes.textColor, "#111827");
  assert.equal(creamRes.bgColor, "rgb(248, 244, 232)");
});

test("updateChapterContext preserves rolling context across pages and resets on new chapter URL", () => {
  const page1Blocks = [
    { blockType: "dialogue", sourceText: "师妹，退后！", translatedText: "Sư muội, lùi lại!" }
  ];
  const ctx1 = utils.updateChapterContext(
    null,
    "https://manhua.example/chap-12#p1",
    page1Blocks,
    "Lâm Phong bảo vệ sư muội trước cổng tông môn.",
    ["Lâm Phong — xưng ta/ngươi", "Tô Thanh — gọi sư huynh"]
  );
  assert.equal(ctx1.pageCount, 1);
  assert.equal(ctx1.recentLines.length, 1);

  const promptForPage2 = utils.formatChapterContextPrompt(ctx1);
  assert.match(promptForPage2, /Lâm Phong/);
  assert.match(promptForPage2, /Sư muội, lùi lại!/);

  // Moving to chap-13 resets chapter context cleanly
  const ctxNextChap = utils.updateChapterContext(
    ctx1,
    "https://manhua.example/chap-13",
    [{ blockType: "dialogue", sourceText: "清晨", translatedText: "Sáng sớm hôm sau." }],
    "Chương mới mở đầu tại sơn cốc.",
    []
  );
  assert.equal(ctxNextChap.pageCount, 1);
  assert.equal(ctxNextChap.recentLines.length, 1);
  assert.equal(ctxNextChap.characters.length, 0);
});

test("remapTileBboxToFull rescues [0..1] floats, >1000 pixels, and swapped bounds", () => {
  const tile = { index: 0, x: 0, y: 0, width: 800, height: 1200 };

  // [0..1] normalized floats
  const norm = utils.remapTileBboxToFull([0.1, 0.2, 0.3, 0.5], tile, 1200);
  assert.deepEqual(norm.bbox, [100, 200, 300, 500]);

  // Raw pixels > 1000 (e.g. y2 = 1080 on a 800x1200 tile)
  const px = utils.remapTileBboxToFull([600, 400, 1080, 720], tile, 1200);
  assert.deepEqual(px.bbox, [500, 500, 900, 900]);

  // Swapped min/max bounds
  const swapped = utils.remapTileBboxToFull([400, 600, 200, 300], tile, 1200);
  assert.deepEqual(swapped.bbox, [200, 300, 400, 600]);
});

test("resolveBubbleOverlaps separates colliding expanded bubbles cleanly", () => {
  const blocks = [
    { id: "a", blockType: "dialogue", bbox: [100, 100, 220, 300] },
    { id: "b", blockType: "dialogue", bbox: [110, 260, 230, 440] }
  ];
  const resolved = utils.resolveBubbleOverlaps(blocks);
  const overlapX =
    Math.min(resolved[0].bbox[3], resolved[1].bbox[3]) -
    Math.max(resolved[0].bbox[1], resolved[1].bbox[1]);
  assert.ok(overlapX <= 0, `Expected non-overlapping X boxes, got overlapX=${overlapX}`);
});

test("detectSpeechBubblesFromRgba finds enclosed bright speech bubble and clusters OCR lines inside", () => {
  const w = 200;
  const h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Fill dark comic background rgb(30, 30, 35)
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 30;
    rgba[i * 4 + 1] = 30;
    rgba[i * 4 + 2] = 35;
    rgba[i * 4 + 3] = 255;
  }
  // Draw an enclosed white speech bubble in [y: 30..110, x: 40..160]
  for (let y = 30; y <= 110; y++) {
    for (let x = 40; x <= 160; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 250;
      rgba[idx + 1] = 250;
      rgba[idx + 2] = 250;
    }
  }

  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  assert.ok(detected.length >= 1, "Expected at least 1 detected speech bubble");
  const b = detected[0];
  assert.ok(b.bbox[0] >= 120 && b.bbox[2] <= 600);
  assert.ok(b.bbox[1] >= 160 && b.bbox[3] <= 840);

  const clustered = utils.clusterOcrLinesToBubbles(
    [
      { text: "第一行", bbox: [220, 300, 280, 700] },
      { text: "第二行", bbox: [320, 300, 380, 700] }
    ],
    detected,
    "zh"
  );
  assert.equal(clustered.length, 1);
  assert.equal(clustered[0].sourceText, "第一行 第二行");
  assert.equal(clustered[0].lineCount, 2);
});

test("clusterOcrLinesToBubbles sorts vertical CJK columns right-to-left inside a bubble", () => {
  const clustered = utils.clusterOcrLinesToBubbles(
    [
      { text: "左列", bbox: [200, 300, 420, 340] },
      { text: "右列", bbox: [200, 360, 420, 400] }
    ],
    [{ bbox: [180, 280, 450, 420], boxType: "bubble" }],
    "zh"
  );
  assert.equal(clustered.length, 1);
  assert.equal(clustered[0].sourceText, "右列 左列");
});
