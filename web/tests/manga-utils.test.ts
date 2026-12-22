import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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
  assert.equal(clustered[0].sourceText, "第一行第二行");
  assert.equal(clustered[0].lineCount, 2);
});

test("clusterOcrLinesToBubbles sorts vertical CJK columns right-to-left and collapses CJK line breaks", () => {
  const clustered = utils.clusterOcrLinesToBubbles(
    [
      { text: "左列", bbox: [200, 300, 420, 340] },
      { text: "右列", bbox: [200, 360, 420, 400] }
    ],
    [{ bbox: [180, 280, 450, 420], boxType: "bubble" }],
    "zh"
  );
  assert.equal(clustered.length, 1);
  assert.equal(clustered[0].sourceText, "右列左列");
});

test("joinClusterOcrLines collapses stray spaces/newlines between Chinese chars while keeping English spaces", () => {
  const zhJoined = utils.joinClusterOcrLines([
    { text: "美 杜" },
    { text: "莎" }
  ]);
  assert.equal(zhJoined, "美杜莎");

  const enJoined = utils.joinClusterOcrLines([
    { text: "Watch out" },
    { text: "behind you!" }
  ]);
  assert.equal(enJoined, "Watch out behind you!");
});

test("clusterOcrLinesToBubbles keeps touching speech bubbles separated instead of forming one giant box", () => {
  // Simulates two physically overlapping bubbles (e.g. "我说……" top right, "能不能别/打扰我?" lower left)
  // merged into a single detected bubble contour [70, 260, 460, 740].
  const mergedContour = [{ bbox: [70, 260, 460, 740], boxType: "bubble", fillRatio: 0.55 }];
  const lines = [
    { text: "我说……", bbox: [100, 500, 145, 680] },
    { text: "能不能别", bbox: [285, 340, 330, 515] },
    { text: "打扰我?", bbox: [338, 340, 382, 500] }
  ];

  const clustered = utils.clusterOcrLinesToBubbles(lines, mergedContour, "zh");
  assert.equal(clustered.length, 2);
  assert.equal(clustered[0].sourceText, "我说……");
  assert.equal(clustered[1].sourceText, "能不能别打扰我?");
  // Ensure neither cluster ballooned across the entire merged vertical span [70..460]
  assert.ok(clustered[0].bbox[2] < 240, `Expected top bubble bottom < 240, got ${clustered[0].bbox[2]}`);
  assert.ok(clustered[1].bbox[0] > 180, `Expected bottom bubble top > 180, got ${clustered[1].bbox[0]}`);
});

test("sampleBubbleColorsFromRgba extracts exterior halo gradient for banner boxes without interior glyph ink", () => {
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Smooth deep blue vertical gradient outside (top rgb(15,40,115) -> bottom rgb(35,80,165))
  for (let y = 0; y < h; y++) {
    const r = Math.round(15 + (y / h) * 20);
    const g = Math.round(40 + (y / h) * 40);
    const b = Math.round(115 + (y / h) * 50);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  // Fill interior of bbox [300, 200, 700, 800] with pure white glyphs to make sure interior does not corrupt halo sampling
  for (let y = 32; y <= 68; y++) {
    for (let x = 22; x <= 78; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 255;
      rgba[idx + 1] = 255;
      rgba[idx + 2] = 255;
    }
  }
  const sampled = utils.sampleBubbleColorsFromRgba(rgba, w, h, [300, 200, 700, 800], { boxType: "banner" });
  assert.equal(sampled.isDarkBg, true);
  assert.equal(sampled.textColor, "#f8fafc");
  assert.match(sampled.bgGradient, /^linear-gradient\(180deg, rgb\(/);
});

test("clusterOcrLinesToBubbles fills clear interior of isolated bubble and marks free text as banner", () => {
  const singleBubble = [{ bbox: [400, 360, 560, 620], boxType: "bubble" }];
  const lines = [
    { text: "吃……", bbox: [495, 450, 520, 540] }, // shifted OCR box inside isolated bubble
    { text: "星爸爸", bbox: [180, 410, 220, 670] }  // free banner text outside bubble contour
  ];
  const res = utils.clusterOcrLinesToBubbles(lines, singleBubble, "zh");
  assert.equal(res.length, 2);
  const banner = res.find((b: any) => b.sourceText === "星爸爸");
  const bubble = res.find((b: any) => b.sourceText === "吃……");
  assert.equal(banner.boxType, "banner");
  assert.equal(bubble.boxType, "bubble");
  // Single isolated bubble expands to cover upper part of the bubble oval cleanly (above shifted OCR y1=495)
  assert.ok(bubble.bbox[0] <= 425, `Expected bubble overlay top <= 425 to cover missed top glyph, got ${bubble.bbox[0]}`);
});

test("clusterOcrLinesToBubbles keeps separate free banner pills isolated instead of chaining across cards", () => {
  const lines = [
    { text: "WPS超级会员", bbox: [210, 30, 290, 210] },
    { text: "WPS AI大会员", bbox: [320, 15, 420, 230] },
    { text: "1天3天7天", bbox: [515, 24, 560, 115] },
    { text: "灭菌级", bbox: [115, 515, 190, 610] },
    { text: "医用棉签", bbox: [210, 512, 275, 612] },
    { text: "家庭常备", bbox: [685, 420, 725, 480] }
  ];
  const clusters = utils.clusterOcrLinesToBubbles(lines, [], "zh");
  // Should NOT chain separate cards / distinct font-height titles & badges into 1 mega-block
  assert.ok(clusters.length >= 4, `Expected >= 4 separated banner clusters, got ${clusters.length}`);
  for (const c of clusters) {
    assert.ok(c.bbox[3] - c.bbox[1] < 450, `Banner cluster unexpectedly spanned width ${c.bbox[3] - c.bbox[1]}`);
  }
});

test("filterOcrLines enforces >= 0.75 confidence and skips non-Hanzi numbers/Latin/currency (1000, 3X3, 24, DOU)", () => {
  const rawLines = [
    { text: "大号被夹", score: 0.91, bbox: [100, 100, 140, 260] },
    { text: "孕婴可用", conf: 78, bbox: [160, 100, 200, 260] },
    { text: "背景纹理误识别", score: 0.72, bbox: [220, 100, 260, 260] }, // < 0.75 -> reject
    { text: "阴影噪点", conf: 65, bbox: [280, 100, 320, 260] }, // < 75 -> reject
    { text: "1000", score: 0.99, bbox: [340, 100, 390, 210] }, // pure number -> keep untouched
    { text: "3X3", score: 0.96, bbox: [400, 100, 440, 180] }, // dimension -> keep untouched
    { text: "24", score: 0.95, bbox: [450, 100, 490, 150] }, // number -> keep untouched
    { text: "DOU", score: 0.94, bbox: [500, 100, 540, 190] }, // Latin logo -> keep untouched
    { text: "¥99.9", score: 0.97, bbox: [550, 100, 590, 200] }, // currency -> keep untouched
    { text: "满10元包邮", score: 0.88, bbox: [600, 100, 640, 260] } // contains Hanzi -> keep
  ];

  const filtered = utils.filterOcrLines(rawLines, { minConfidence: 0.75, sourceLang: "auto" });
  assert.deepEqual(
    filtered.map((l: any) => l.text),
    ["大号被夹", "孕婴可用", "满10元包邮"]
  );
  assert.equal(utils.shouldTranslateOcrText("1000", "zh"), false);
  assert.equal(utils.shouldTranslateOcrText("3X3", "auto"), false);
  assert.equal(utils.shouldTranslateOcrText("24", "auto"), false);
  assert.equal(utils.shouldTranslateOcrText("DOU", "auto"), false);
  assert.equal(utils.shouldTranslateOcrText("大号被夹", "auto"), true);
});

test("wrapText wraps strictly by space-separated words and fitTextInBox applies 6-10% padding without clipping", () => {
  const mockCtx = {
    fontSizePx: 12,
    set font(val: string) {
      const m = String(val).match(/(\d+(?:\.\d+)?)px/);
      if (m) this.fontSizePx = Number(m[1]);
    },
    measureText(str: string) {
      return { width: String(str).length * (this.fontSizePx * 0.56) };
    }
  };

  const lines = utils.wrapText(mockCtx, "Từng cái kẹp chăn cỡ lớn rất bền", 90);
  assert.ok(lines.length >= 2);
  for (const line of lines) {
    assert.ok(!/\bTừn\b|\bg\b/.test(line), `Unexpected mid-word split in line: "${line}"`);
  }
  assert.equal(lines.join(" "), "Từng cái kẹp chăn cỡ lớn rất bền");

  const fitted = utils.fitTextInBox(mockCtx, "Từng cái kẹp chăn cỡ lớn an toàn cho mẹ và bé", 110, 72, {
    paddingRatio: 0.08,
    minFont: 6.5,
    maxFont: 20
  });
  assert.ok(fitted.padX >= Math.round(110 * 0.06) && fitted.padX <= Math.round(110 * 0.1) + 1);
  assert.ok(fitted.padY >= Math.round(72 * 0.06) && fitted.padY <= Math.round(72 * 0.1) + 1);
  assert.ok(fitted.fits, "Expected text to auto-fit cleanly inside padded box");
  assert.equal(fitted.lines.join(" "), "Từng cái kẹp chăn cỡ lớn an toàn cho mẹ và bé");
});

test("mergeOverlappingAndAdjacentBoxes merges boxes with IoU > 0.3 and same-row neighbors without duplicating text", () => {
  const boxes = [
    {
      id: "a",
      boxType: "banner",
      sourceText: "大号被夹",
      translatedText: "Kẹp chăn cỡ lớn",
      bbox: [100, 100, 160, 260],
      score: 0.9
    },
    {
      id: "b",
      boxType: "banner",
      sourceText: "大号被夹",
      translatedText: "Kẹp chăn cỡ lớn",
      bbox: [108, 110, 164, 265], // IoU > 0.3 duplicate
      score: 0.85
    },
    {
      id: "c",
      boxType: "banner",
      sourceText: "孕婴",
      bbox: [240, 100, 285, 175],
      score: 0.88
    },
    {
      id: "d",
      boxType: "banner",
      sourceText: "可用",
      bbox: [242, 182, 286, 255], // Same row adjacent (hGap = 7)
      score: 0.91
    }
  ];

  const merged = utils.mergeOverlappingAndAdjacentBoxes(boxes, {
    iouThreshold: 0.3,
    mergeAdjacentSameRow: true
  });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].sourceText, "大号被夹");
  assert.equal(merged[1].sourceText, "孕婴可用");
  assert.deepEqual(merged[1].bbox, [240, 100, 286, 255]);
});

test("manga regression: rejects dark coats & oversized border gutters and keeps side-by-side bubbles separate", () => {
  // 1) Dark coat near white speech bubble must not be detected as dark narration card or swallow the bubble
  const w = 200;
  const h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Neutral mid-gray panel background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 120;
    rgba[i * 4 + 1] = 120;
    rgba[i * 4 + 2] = 125;
    rgba[i * 4 + 3] = 255;
  }
  // White margin touching top/right border (gutter)
  for (let y = 0; y < 120; y++) {
    for (let x = 140; x < w; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 252;
      rgba[idx + 1] = 252;
      rgba[idx + 2] = 252;
    }
  }
  // Small dark solid coat in lower middle
  for (let y = 110; y < 190; y++) {
    for (let x = 60; x < 120; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 24;
    }
  }
  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  // Border-touching white margin (>6% area) should be rejected
  assert.equal(
    detected.some((b: any) => b.touchesBorder && (b.bbox[2] - b.bbox[0]) > 450),
    false,
    "Oversized border-touching white gutter should not become a speech bubble"
  );

  // 2) Two separate speech bubbles on the same horizontal row must stay separate
  const bubbles = [
    { boxType: "bubble", sourceText: "くすぐり…っ", bbox: [40, 680, 260, 770] },
    { boxType: "bubble", sourceText: "今日の訓練は実践だ", bbox: [40, 778, 260, 960] }
  ];
  const merged = utils.mergeOverlappingAndAdjacentBoxes(bubbles, {
    iouThreshold: 0.3,
    mergeAdjacentSameRow: true
  });
  assert.equal(merged.length, 2, "Separate side-by-side speech bubbles must not merge");

  // 3) Inside-bubble Japanese line at 0.62 passes while outside-bubble line at 0.62 is rejected
  const ocrLines = [
    { text: "お、どもっす。", score: 0.62, inBubble: true, bbox: [220, 160, 440, 210] },
    { text: "背景噪点", score: 0.62, inBubble: false, bbox: [10, 10, 40, 80] }
  ];
  const filtered = utils.filterOcrLines(ocrLines, { minConfidence: 0.75, sourceLang: "auto" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].text, "お、どもっす。");

  // 4) Border-touching vertical columns of varying heights inside one speech bubble must merge right-to-left
  const borderVertCols = [
    { text: "手を抜くような真似はするなよ。", score: 0.85, bbox: [660, 100, 960, 140] },
    { text: "私が相手だからと言って", score: 0.85, bbox: [650, 150, 920, 190] },
    { text: "いいか、これは訓練だ。", score: 0.85, bbox: [670, 200, 880, 240] }
  ];
  const mergedVert = utils.clusterOcrLinesToBubbles(borderVertCols, [], "ja");
  assert.equal(mergedVert.length, 1, "Vertical columns of varying heights inside one bubble should merge");
  assert.equal(
    mergedVert[0].sourceText,
    "いいか、これは訓練だ。私が相手だからと言って手を抜くような真似はするなよ。"
  );

  // 5) Joined double-bubble staggered lobes inside one contour stay separated & inner-trimmed without expanding outward
  const doubleContour = [{ bbox: [320, 720, 560, 880], boxType: "bubble", fillRatio: 0.65 }];
  const doubleLines = [
    { text: "シナリオも入っているからな。", score: 0.88, bbox: [340, 800, 495, 855] },
    { text: "当然だ。", score: 0.88, bbox: [425, 735, 520, 775] }
  ];
  const splitDouble = utils.clusterOcrLinesToBubbles(doubleLines, doubleContour, "ja");
  assert.equal(splitDouble.length, 2, "Staggered joined double-bubble lobes must stay 2 separate blocks");
  assert.ok(splitDouble[1].bbox[3] - splitDouble[1].bbox[1] < 60, "Small 4-char bubble must stay tight");

  // 6) resolveBubbleOverlaps never pushes outer edges outward
  const trimmed = utils.resolveBubbleOverlaps([
    { id: "left", blockType: "dialogue", bbox: [100, 100, 220, 300] },
    { id: "right", blockType: "dialogue", bbox: [110, 260, 230, 440] }
  ]);
  assert.equal(trimmed[0].bbox[1], 100, "Outer left edge must not expand outward");
  assert.equal(trimmed[1].bbox[3], 440, "Outer right edge must not expand outward");
  assert.ok(trimmed[0].bbox[3] <= trimmed[1].bbox[1], "Inner edges must trim cleanly");

  // 7) lockedRegion boxes stay anchored strictly on original text positions without merging or snapping to dbBox
  const lockedLines = [
    { text: "シナリオも入っているからな。", score: 0.9, lockedRegion: true, bbox: [340, 800, 495, 855] },
    { text: "当然だ。", score: 0.9, lockedRegion: true, bbox: [425, 745, 515, 780] }
  ];
  const lockedOut = utils.clusterOcrLinesToBubbles(lockedLines, doubleContour, "ja");
  assert.equal(lockedOut.length, 2);
  assert.ok(Math.abs(lockedOut[0].bbox[1] - 800) <= 2, "Big bubble stays anchored on text");
  assert.ok(Math.abs(lockedOut[1].bbox[1] - 745) <= 2, "Small bubble stays anchored on text");
});

test("offscreen clusterDetBoxesIntoRegions merges uneven sibling columns and splits curved/pinched touching bubbles", () => {
  // 1) Zoomed panel bubble covering ~40% area must still be detected by detectSpeechBubblesFromRgba
  const zw = 200;
  const zh = 280;
  const zRgba = new Uint8ClampedArray(zw * zh * 4).fill(255);
  for (let y = 0; y < zh; y++) {
    for (let x = 0; x < zw; x++) {
      const idx = (y * zw + x) * 4;
      const inBigOval = ((x - 100) / 72) ** 2 + ((y - 140) / 118) ** 2 <= 1;
      const v = inBigOval ? 255 : 28;
      zRgba[idx] = v;
      zRgba[idx + 1] = v;
      zRgba[idx + 2] = v;
    }
  }
  const zoomedBubbles = utils.detectSpeechBubblesFromRgba(zRgba, zw, zh);
  assert.equal(zoomedBubbles.length, 1, "Close-up speech bubble (~40% area) should be detected");

  // 2) Load real offscreen.js helpers in isolated VM sandbox
  const offscreenPath = path.resolve(import.meta.dirname, "../../VietLensExtension/offscreen.js");
  const offscreenCode = fs.readFileSync(offscreenPath, "utf8");
  const sandbox: Record<string, any> = {
    console,
    Math,
    Number,
    String,
    Array,
    Boolean,
    Object,
    Set,
    Map,
    Uint8ClampedArray,
    Uint8Array,
    Int32Array,
    document: { createElement: () => ({}) },
    chrome: { runtime: { onMessage: { addListener: () => {} } } },
    globalThis: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(offscreenCode, sandbox);

  const dw = 400;
  const dh = 600;

  // Case A: Tall left column + shorter right sibling column inside ONE plain white bubble -> must merge
  const singleBubblePx = new Uint8ClampedArray(dw * dh * 4).fill(255);
  const detSameBubble = [
    { bbox: [130, 260, 820, 350] }, // tall left column
    { bbox: [180, 395, 450, 445] }  // shorter right column (e.g. これを見ろ。 / ならまずは)
  ];
  const mergedCols = sandbox.clusterDetBoxesIntoRegions(
    detSameBubble,
    [],
    dw,
    dh,
    { data: singleBubblePx },
    dw,
    dh
  );
  assert.equal(mergedCols.length, 1, "Shorter right column inside same bubble must merge with tall left column");
  assert.equal(mergedCols[0].colCount, 2);

  // Case B: Two touching bubbles separated by a CURVED 2px black arc -> must stay split
  const curvedPx = new Uint8ClampedArray(dw * dh * 4).fill(255);
  for (let y = 0; y < dh; y++) {
    // Draw a curved diagonal dark arc between x ≈ 108..122 over y = 250..560
    if (y >= 240 && y <= 560) {
      const t = (y - 400) / 160;
      const cx = Math.round(118 - 10 * t * t);
      for (let dx = -1; dx <= 1; dx++) {
        const pxX = cx + dx;
        if (pxX >= 0 && pxX < dw) {
          const off = (y * dw + pxX) * 4;
          curvedPx[off] = 20;
          curvedPx[off + 1] = 20;
          curvedPx[off + 2] = 20;
        }
      }
    }
  }
  const smallHeartBox = [560, 140, 880, 250]; // x: 56..100 px
  const mainBubbleBox = [140, 320, 880, 480]; // x: 128..192 px
  assert.equal(
    sandbox.hasDarkDividerBetween({ data: curvedPx }, dw, dh, smallHeartBox, mainBubbleBox),
    true,
    "Curved dark outline between touching bubbles must be detected"
  );
  const splitCurved = sandbox.clusterDetBoxesIntoRegions(
    [{ bbox: smallHeartBox }, { bbox: mainBubbleBox }],
    [],
    dw,
    dh,
    { data: curvedPx },
    dw,
    dh
  );
  assert.equal(splitCurved.length, 2, "Touching bubbles separated by curved outline must not merge");

  // Case C: Concave top/bottom pinch between two open-throat touching ovals -> must stay split
  const pinchPx = new Uint8ClampedArray(dw * dh * 4).fill(255);
  // Gap center x = 200; top pinch pokes down over y = 120..240 (between 200..400 normalized = 120..240 px)
  for (let y = 100; y <= 235; y++) {
    for (let x = 192; x <= 208; x++) {
      const off = (y * dw + x) * 4;
      pinchPx[off] = 25;
      pinchPx[off + 1] = 25;
      pinchPx[off + 2] = 25;
    }
  }
  const leftLobe = [200, 340, 820, 470];  // x: 136..188
  const rightLobe = [180, 530, 740, 660]; // x: 212..264
  assert.equal(
    sandbox.hasDarkDividerBetween({ data: pinchPx }, dw, dh, leftLobe, rightLobe),
    true,
    "Concave pinch between touching ovals must be detected as a divider"
  );
});

test("background Layer 2 reuses Layer 1 OCR cache, passes s+l1, and preserves exact Layer 1 bbox/order", async () => {
  const extDir = path.resolve(import.meta.dirname, "../../VietLensExtension");
  const bgCode = fs.readFileSync(path.join(extDir, "background.js"), "utf8");
  const vpMod = require("../../VietLensExtension/vietphrase-engine.js");
  const mlMod = require("../../VietLensExtension/multi-lang-engine.js");
  const vpResolved = vpMod && vpMod.VietPhraseEngine ? vpMod : (globalThis as any).VietLensVietPhrase;
  const mlResolved = mlMod && mlMod.MultiLangEngine ? mlMod : (globalThis as any).VietLensMultiLang;
  const seededEngine = new mlResolved.MultiLangEngine();
  seededEngine.loadFromTexts({
    vpTsv: "大号被夹\tQuý danh bị kẹp\n孕婴可用\tChửa anh có thể dùng\n",
    hvTsv: "大\tđại\n号\thiệu\n",
    thuanVietTsv: "大号被夹\tkẹp chăn cỡ lớn\n孕婴可用\tan toàn cho mẹ và bé\n"
  });

  let capturedOpenAiPayload: any = null;
  const storageData: Record<string, any> = {
    vietlensSettings: {
      aiProvider: "openai-compatible",
      openaiBaseUrl: "https://example.invalid/v1",
      openaiApiKey: "sk-test",
      openaiModel: "test-model",
      styleProfile: "google-smooth",
      readingMode: "thuanviet",
      sourceLang: "zh",
      licenseKey: "PRO-TEST",
      licenseState: { valid: true, expiresAt: Date.now() + 86400_000 }
    }
  };

  const sandbox: Record<string, any> = {
    console,
    Math,
    Number,
    String,
    Array,
    Boolean,
    Object,
    Set,
    Map,
    Date,
    Promise,
    JSON,
    URL,
    Error,
    RegExp,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "Chrome" },
    btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    importScripts: () => {},
    VietLensMangaUtils: utils,
    VietLensTranslationPipeline: (() => {
      const tpMod = require("../../VietLensExtension/manga/translation-pipeline.js");
      return tpMod && tpMod.buildTwoTierPrompt
        ? tpMod
        : (globalThis as any).VietLensTranslationPipeline;
    })(),
    VietLensVietPhrase: vpResolved,
    VietLensMultiLang: Object.assign({}, mlResolved, {
      MultiLangEngine: function () {
        return seededEngine;
      }
    }),
    fetch: async (_url: string, init?: any) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      capturedOpenAiPayload = body;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: "test-model",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  sceneSummary: "Ảnh sản phẩm Taobao",
                  items: [
                    { id: "l1-box-1", t: "**Kẹp chăn**\ncỡ lớn" },
                    { id: "l1-box-2", t: "- An toàn cho mẹ & bé" }
                  ]
                })
              }
            }
          ]
        })
      };
    },
    chrome: {
      storage: {
        local: {
          get: async (k: string) => (k ? { [k]: storageData[k] } : storageData),
          set: async (obj: Record<string, any>) => Object.assign(storageData, obj)
        }
      },
      runtime: {
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: () => {} },
        sendMessage: async (msg: any) => {
          if (msg && msg.type === "vl:offscreen-capabilities") {
            return {
              ok: true,
              caps: { hasTextDetector: false, hasWasmOcr: true, hasPpocr: true }
            };
          }
          return { ok: false };
        },
        connectNative: () => {
          throw new Error("native messaging host not found");
        },
        getContexts: async () => [{ contextType: "OFFSCREEN_DOCUMENT" }]
      },
      offscreen: {
        createDocument: async () => {}
      },
      tabs: {
        onUpdated: { addListener: () => {} },
        onRemoved: { addListener: () => {} },
        sendMessage: async () => {}
      },
      contextMenus: { onClicked: { addListener: () => {} }, create: () => {} },
      commands: { onCommand: { addListener: () => {} } }
    },
    globalThis: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bgCode, sandbox);

  // 1) isOfflineOcrLikelyAvailable must treat built-in WASM OCR as ready even without WinOCR/TextDetector
  const ocrReady = await sandbox.isOfflineOcrLikelyAvailable();
  assert.equal(ocrReady, true, "WASM OCR must keep Layer 1 OCR available when Layer 2 AI is enabled");

  // 2) Reusing Layer 1 cached baseBlocks must pass BOTH s + l1 and keep exact bbox/order/colors
  const layer1BaseBlocks = [
    {
      id: "l1-box-1",
      order: 1,
      blockType: "dialogue",
      boxType: "bubble",
      sourceText: "大号被夹",
      translatedText: "Quý danh bị kẹp",
      bbox: [120, 480, 310, 740],
      bgColor: "rgb(255, 255, 255)",
      textColor: "#111827",
      lockedRegion: true
    },
    {
      id: "l1-box-2",
      order: 2,
      blockType: "dialogue",
      boxType: "narration",
      sourceText: "孕婴可用",
      translatedText: "Chửa anh có thể dùng",
      bbox: [410, 150, 590, 430],
      bgColor: "rgb(15, 23, 42)",
      textColor: "#f8fafc",
      lockedRegion: true
    }
  ];

  const resp = await sandbox.handleTranslateImage({
    imgUrl: "https://example.invalid/taobao-01.jpg",
    styleProfile: "google-smooth",
    readingMode: "thuanviet",
    sourceLang: "zh",
    forceRefresh: true,
    reuseLayer1Cache: true,
    baseBlocks: layer1BaseBlocks
  });

  assert.equal(resp.ok, true);
  assert.equal(resp.layer, 2);
  assert.equal(resp.reusedLayer1, true);
  assert.equal(resp.blocks.length, 2);
  // Exact bboxes, order & sampled colors preserved from Layer 1
  assert.deepEqual(resp.blocks[0].bbox, [120, 480, 310, 740]);
  assert.deepEqual(resp.blocks[1].bbox, [410, 150, 590, 430]);
  assert.equal(resp.blocks[0].bgColor, "rgb(255, 255, 255)");
  assert.equal(resp.blocks[1].bgColor, "rgb(15, 23, 42)");
  assert.equal(resp.blocks[0].translatedText, "Kẹp chăn cỡ lớn");
  assert.equal(resp.blocks[1].translatedText, "An toàn cho mẹ & bé");

  // Verify AI prompt received BOTH s (original) and l1 (current engine draft)
  const userMsg = capturedOpenAiPayload?.messages?.[1]?.content || "";
  assert.match(userMsg, /"s":"大号被夹"/);
  assert.match(userMsg, /"l1":"Kẹp chăn cỡ lớn"/i);
  assert.match(userMsg, /"s":"孕婴可用"/);
  assert.match(userMsg, /"l1":"An toàn cho mẹ và bé"/i);
});

test("detectSpeechBubblesFromRgba retains large border-touching bubbles with interior ink while rejecting blank gutters", () => {
  const w = 220;
  const h = 220;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 95;
    rgba[i * 4 + 1] = 100;
    rgba[i * 4 + 2] = 110;
    rgba[i * 4 + 3] = 255;
  }

  // Large white speech bubble touching top + right borders (y = 0..120, x = 110..220, areaRatio ~ 0.27)
  // WITH dark handwritten strokes inside -> MUST be kept!
  for (let y = 0; y < 120; y++) {
    for (let x = 110; x < w; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 248;
      rgba[idx + 1] = 248;
      rgba[idx + 2] = 248;
    }
  }
  for (let y = 26; y < 94; y++) {
    for (let x = 135; x < 195; x++) {
      if ((x + y) % 7 === 0 || (x >= 160 && x <= 163)) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15;
        rgba[idx + 1] = 15;
        rgba[idx + 2] = 15;
      }
    }
  }

  // Blank white gutter touching bottom + left borders (y = 130..220, x = 0..90) with NO interior ink -> MUST be rejected!
  for (let y = 130; y < h; y++) {
    for (let x = 0; x < 90; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 252;
      rgba[idx + 1] = 252;
      rgba[idx + 2] = 252;
    }
  }

  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  const keptTopRight = detected.find((b: any) => b.touchesBorder && b.bbox[1] >= 450 && b.bbox[2] >= 500);
  const leakedBottomLeft = detected.find((b: any) => b.touchesBorder && b.bbox[0] >= 550 && b.bbox[3] <= 450);

  assert.ok(keptTopRight, "Large border-touching speech bubble with interior ink must be retained");
  assert.equal(leakedBottomLeft, undefined, "Blank border-touching gutter without ink must still be rejected");
});

test("isRepetitiveOcrGarbage and isLikelySfxText catch repeated vowel/CJK OCR garbage like 'Á a a a' and '阿啊啊啊啊啊'", () => {
  assert.equal(utils.isRepetitiveOcrGarbage("阿啊啊啊啊啊", "Á a a a a a"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("", "Á a a a a a á a a a"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("唔啊啊啊", "Ư a a a"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("", "Ư ư"), true);
  assert.equal(utils.isLikelySfxText("阿啊啊啊啊啊", "Á a a a a a á a a a"), true);
  assert.equal(utils.isLikelySfxText("唔啊啊啊", "Ư a a a"), true);

  // Genuine normal dialogue must NOT be flagged as repetitive OCR garbage
  assert.equal(utils.isRepetitiveOcrGarbage("とめでぇ!!", "Dừng lại điii!!"), false);
  assert.equal(utils.isRepetitiveOcrGarbage("住手！", "Dừng tay!"), false);
  assert.equal(utils.isRepetitiveOcrGarbage("啊", "À"), false);
});

test("expandVerticalBubbleBox expands single-occupant inBubble boxes to ~68% bubble width + ink cover padding", () => {
  const bubbleBbox = [100, 100, 500, 500]; // width=400, height=400
  const narrowText = [130, 270, 470, 330]; // skinny 60-unit vertical column in center
  const expanded = utils.expandVerticalBubbleBox(narrowText, "normal", [narrowText], 0, 1.4, {
    inBubble: true,
    bubbleBbox,
    bubbleClusterCount: 1,
    isDarkBubble: false
  });
  const expandedW = expanded[3] - expanded[1];
  assert.ok(expandedW >= 256 && expandedW <= 290, `Expected 64-72% of 400 = 256..288, got ${expandedW}`);
  assert.ok(expanded[1] >= 100 + 400 * 0.14 - 0.5, "Must keep >=14% left margin inside bubble");
  assert.ok(expanded[3] <= 500 - 400 * 0.14 + 0.5, "Must keep >=14% right margin inside bubble");
  assert.ok(expanded[0] < narrowText[0] && expanded[2] > narrowText[2], "Must add vertical cover padding");
});

test("isOcrGarbageBlock filters outside-bubble 1-char & high-noise fragments while NEVER deleting valid Japanese sentences", () => {
  assert.equal(utils.isOcrGarbageBlock("?", "?", false), true);
  assert.equal(utils.isOcrGarbageBlock("ゆ", "ゆ", false), true);
  assert.equal(utils.isOcrGarbageBlock("の", "Của", false), true);
  assert.equal(utils.isOcrGarbageBlock("Vv? ヽ ゝ 々", "Vv? ヽ ゝ 々", false), true);
  assert.equal(utils.isOcrGarbageBlock("Vv tun ヽ ふ ? ゝ", "Vv tun tốt ヽ ふ ? ゝ", false), true);

  // Valid Japanese text with >= 4 CJK/Kana chars must NEVER be deleted even if !inBubble and residual Kana remains
  assert.equal(utils.isOcrGarbageBlock("ふし おお まま", "ふし Nghe đây おお まま", false), false);
  assert.equal(utils.isOcrGarbageBlock("1.対象を全裸で拘束台に固定する。", "1.対象を全裸で...", false), false);
  assert.equal(utils.isOcrGarbageBlock("まあ、そういうこと", "Chà, đại loại vậy", false), false);

  // Inside real speech bubbles, valid Kana is kept, while pure symbol / hallucination noise is dropped
  assert.equal(utils.isOcrGarbageBlock("ゆ", "ゆ", true), false);
  assert.equal(utils.isOcrGarbageBlock("?", "?", true), true);
  assert.equal(utils.isOcrGarbageBlock("か", "?", true), true);
  assert.equal(utils.isOcrGarbageBlock("?? 内", "?? Bên trong", true), true);
  assert.equal(utils.isOcrGarbageBlock("か か 内", "?? Bên trong", true), true);
  assert.equal(utils.isOcrGarbageBlock("Vn Ln nn 良[", "Vn Ln nn tốt[", true), true);
  assert.equal(utils.isOcrGarbageBlock("Vv tun", "Vn Ln nn tốt[", true), true);
  assert.equal(
    utils.normalizeComicBoxType("sfx", "sfx", "comic", {
      sourceText: "ヒュッ",
      translatedText: "Vút!",
      inBubble: true,
      isDarkBubble: false
    }),
    "scream"
  );
});

test("detectSpeechBubblesFromRgba seals 1px thin oval outline inside wide panel and keeps 3-edge scream bubble with ink", () => {
  const w = 1280;
  const h = 800;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Fill entire image white (like a comic panel)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255;
    rgba[i + 1] = 255;
    rgba[i + 2] = 255;
    rgba[i + 3] = 255;
  }

  // Draw a 1px dark black oval centered at (960, 400), rx=180, ry=320
  const cx = 960;
  const cy = 400;
  const rx = 180;
  const ry = 320;
  for (let y = cy - ry - 2; y <= cy + ry + 2; y++) {
    for (let x = cx - rx - 2; x <= cx + rx + 2; x++) {
      const dist = ((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry);
      if (dist >= 0.985 && dist <= 1.015) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 10;
        rgba[idx + 1] = 10;
        rgba[idx + 2] = 10;
      }
    }
  }
  // Draw interior vertical text ink inside oval
  for (let y = 200; y < 600; y++) {
    for (let x = 945; x < 975; x++) {
      if ((x + y) % 9 === 0) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15;
        rgba[idx + 1] = 15;
        rgba[idx + 2] = 15;
      }
    }
  }

  const detectedOval = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  assert.ok(detectedOval.length >= 1, "1px oval inside 1280x800 white panel must be sealed and detected");

  // Now test a narrow 260x500 bubble touching top, bottom, and left borders (67% width) with interior ink (like おおおおおん!!)
  const w2 = 260;
  const h2 = 500;
  const rgba2 = new Uint8ClampedArray(w2 * h2 * 4);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const idx = (y * w2 + x) * 4;
      const inBubble = x <= 172;
      rgba2[idx] = inBubble ? 252 : 70;
      rgba2[idx + 1] = inBubble ? 252 : 70;
      rgba2[idx + 2] = inBubble ? 252 : 70;
      rgba2[idx + 3] = 255;
      if (x >= 173 && x <= 176) {
        rgba2[idx] = 15;
        rgba2[idx + 1] = 15;
        rgba2[idx + 2] = 15;
      }
    }
  }
  for (let y = 40; y < 440; y++) {
    for (let x = 40; x < 140; x++) {
      if ((x + y) % 8 === 0) {
        const idx = (y * w2 + x) * 4;
        rgba2[idx] = 15;
        rgba2[idx + 1] = 15;
        rgba2[idx + 2] = 15;
      }
    }
  }
  const detected3Edge = utils.detectSpeechBubblesFromRgba(rgba2, w2, h2);
  assert.ok(detected3Edge.length >= 1, "3-edge touching scream bubble with interior ink must be kept");
  assert.ok(Array.isArray(detectedOval[0].contour) && detectedOval[0].contour.length >= 6, "Bubble contour polygon must be extracted");
});

test("detectSpeechBubblesFromRgba rejects blank enclosed white panel gaps (>=320px) and expandVerticalBubbleBox never shifts off source text", () => {
  const w = 360;
  const h = 400;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  // Draw closed panel rectangle border [20..380, 20..340] leaving an empty white left panel gap [20..380, 20..180]
  for (let y = 20; y <= 380; y++) {
    for (let x = 20; x <= 340; x++) {
      const isFrame = y <= 23 || y >= 377 || x <= 23 || x >= 337 || (x >= 178 && x <= 181);
      if (isFrame) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15; rgba[idx + 1] = 15; rgba[idx + 2] = 15;
      }
    }
  }
  // Draw interior text ink ONLY in the right bubble [x: 200..320, y: 60..340]
  for (let y = 60; y < 340; y++) {
    for (let x = 230; x < 290; x++) {
      if ((x + y) % 8 === 0) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15; rgba[idx + 1] = 15; rgba[idx + 2] = 15;
      }
    }
  }
  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  const blankLeft = detected.find((b: any) => (b.bbox[1] + b.bbox[3]) / 2 < 450);
  assert.equal(blankLeft, undefined, "Blank white panel gap with 0 ink must NOT be detected as speech bubble");

  // Even if an offset bubbleBbox is passed, expandVerticalBubbleBox never shrinks past original [x1..x2]
  const srcBox = [100, 185, 400, 205];
  const expanded = utils.expandVerticalBubbleBox(srcBox, "normal", [srcBox], 0, 1.4, {
    inBubble: true,
    bubbleBbox: [40, 45, 440, 195],
    bubbleClusterCount: 1,
    isDarkBubble: false
  });
  assert.ok(expanded[1] <= 185 && expanded[3] >= 205, "Must never shift box off its own original text [185..205]");

  // Bright oval bubble surrounded by dark green/purple corners MUST still sample bright white paper, not dark corners
  const sw = 120;
  const sh = 160;
  const sRgba = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      const dist = ((x - 60) / 52) ** 2 + ((y - 80) / 74) ** 2;
      if (dist <= 1) {
        sRgba[idx] = 254; sRgba[idx + 1] = 254; sRgba[idx + 2] = 254;
      } else {
        // Dark teal/purple outside oval
        sRgba[idx] = 20; sRgba[idx + 1] = 45; sRgba[idx + 2] = 42;
      }
      sRgba[idx + 3] = 255;
    }
  }
  const sampled = utils.sampleBubbleColorsFromRgba(sRgba, sw, sh, [50, 50, 950, 950], {
    boxType: "bubble",
    inBubble: true,
    isDarkBubble: false
  });
  assert.equal(sampled.isDarkBg, false, "Bright oval speech bubble must never be colored dark from corner background");
  assert.equal(sampled.textColor, "#111827");
});

test("isRepetitiveOcrGarbage and filterBlocksBySfx preserve elongated Hiragana scream with exclamation like おおおおおん!!", () => {
  assert.equal(utils.isRepetitiveOcrGarbage("おおおおおん!!", "Ô ô ô!!"), false);
  assert.equal(utils.isLikelySfxText("おおおおおん!!", "Ô ô ô!!"), false);
  const kept = utils.filterBlocksBySfx(
    [{ id: "1", text: "Ô ô ô!!", sourceText: "おおおおおん!!", boxType: "scream", inBubble: true }],
    false
  );
  assert.equal(kept.length, 1);
  assert.equal(
    utils.normalizeComicBoxType("sfx", "dialogue", "comic", {
      sourceText: "はずんでもらいますよ？",
      translatedText: "Phải trả hậu hĩnh đấy nhé?",
      inBubble: true
    }),
    "normal"
  );
});

test("Bug 1 — resolveAccessibleBubbleColors enforces WCAG >= 4.5:1 Contrast Invariant, white bubble clamping, and shared mask sync", () => {
  // 1) Contaminated dark bg (#1e1e1e) on a white manga speech bubble MUST clamp to #ffffff + #111827
  const whiteBubble = utils.resolveAccessibleBubbleColors({
    bgColor: "#1e1e1e",
    textColor: "#111827",
    inBubble: true,
    isDarkBubble: false,
    adaptiveBubbleColors: true,
    boxType: "normal"
  });
  assert.equal(whiteBubble.bgHex, "#ffffff");
  assert.equal(whiteBubble.bgColor, "rgb(255, 255, 255)");
  assert.equal(whiteBubble.textColor, "#111827");
  assert.equal(whiteBubble.isDarkBg, false);
  assert.ok(whiteBubble.contrastRatio >= 4.5);
  assert.equal(whiteBubble.maskSource, "clamped-white-bubble");

  // 2) True dark background (#122b29 or #1e1e1e) with mismatched dark text (#111827) MUST force light text (#f8fafc)
  const darkCard = utils.resolveAccessibleBubbleColors({
    bgColor: "#122b29",
    textColor: "#111827",
    inBubble: false,
    isDarkBubble: true,
    adaptiveBubbleColors: true,
    boxType: "narration"
  });
  assert.equal(darkCard.isDarkBg, true);
  assert.equal(darkCard.textColor, "#f8fafc");
  assert.ok(darkCard.contrastRatio >= 4.5, `Expected WCAG contrast >= 4.5 on #122b29, got ${darkCard.contrastRatio}`);

  // 3) Mixed-polarity gradient (dark top -> bright white bottom) MUST be dropped so text never loses contrast
  const mixedGrad = utils.resolveAccessibleBubbleColors({
    bgColor: "#ffffff",
    bgGradient: "linear-gradient(180deg, #122b29 0%, #ffffff 100%)",
    textColor: "#111827",
    inBubble: false,
    isDarkBubble: false,
    adaptiveBubbleColors: true,
    boxType: "banner"
  });
  assert.equal(mixedGrad.bgGradient, "");
  assert.equal(mixedGrad.textColor, "#111827");
  assert.ok(mixedGrad.contrastRatio >= 4.5);

  // 4) Sibling block sharing a dark bubble mask honors forcedMaskBg so fg always matches the rendered mask
  const sharedDark = utils.resolveAccessibleBubbleColors({
    bgColor: "#ffffff",
    textColor: "#111827",
    inBubble: true,
    isDarkBubble: true,
    forcedMaskBg: "#1e1e1e",
    forcedMaskSource: "shared-bubble-mask"
  });
  assert.equal(sharedDark.bgHex, "#1e1e1e");
  assert.equal(sharedDark.textColor, "#f8fafc");
  assert.equal(sharedDark.maskSource, "shared-bubble-mask");
  assert.ok(sharedDark.contrastRatio >= 4.5);
});

test("Bug 1 — sampleBubbleColorsFromRgba keeps Taobao white textbook card bright white under dark green header (#122b29) and resists thick borders", () => {
  // Simulate Taobao 物理 textbook cover: dark green header (#122b29) at top y=0..46, bright white cover y=47..160
  // with dark printed text inside y=50..90 (banner box sitting right beneath the dark green header)
  const w = 160;
  const h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (y < 48) {
        // Dark green header (#122b29)
        rgba[idx] = 18;
        rgba[idx + 1] = 43;
        rgba[idx + 2] = 41;
      } else {
        // White book paper
        rgba[idx] = 250;
        rgba[idx + 1] = 251;
        rgba[idx + 2] = 250;
      }
      rgba[idx + 3] = 255;
    }
  }
  // Draw dark printed text strokes inside the white book paper bbox y=50..92, x=24..136
  for (let y = 54; y < 88; y++) {
    for (let x = 30; x < 130; x++) {
      if ((x % 9 === 0 && y % 3 !== 0) || (y % 11 === 0 && x % 4 !== 0)) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 24;
        rgba[idx + 1] = 28;
        rgba[idx + 2] = 32;
      }
    }
  }

  const sampledCard = utils.sampleBubbleColorsFromRgba(rgba, w, h, [300, 150, 580, 850], {
    boxType: "banner",
    inBubble: false,
    isDarkBubble: false
  });
  assert.equal(sampledCard.isDarkBg, false, "White product card under dark green header must NEVER sample dark green");
  assert.equal(sampledCard.textColor, "#111827");
  assert.ok(sampledCard.bgLuminance >= 0.7, `Expected bright paper luminance >= 0.7, got ${sampledCard.bgLuminance}`);

  // Also check CSS dark-mode isolation & DevTools inspection attributes exist in content.css / content.js
  const cssSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/content.css"), "utf8");
  assert.match(cssSrc, /color-scheme:\s*only light\s*!important/);
  assert.match(cssSrc, /forced-color-adjust:\s*none\s*!important/);

  const contentSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/content.js"), "utf8");
  assert.match(contentSrc, /setAttribute\("data-bg"/);
  assert.match(contentSrc, /setAttribute\("data-fg"/);
  assert.match(contentSrc, /setAttribute\("data-mask-source"/);
  assert.match(contentSrc, /setAttribute\("data-darkreader-ignore",\s*"1"\)/);
});

test("Bug 2 — detectSpeechBubblesFromRgba detects dark gradient cards with glowing white text while rejecting empty dark hair, and offscreen local-dark inversion isolates dark cards", () => {
  const w = 240;
  const h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Bright manga page background
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 242;
    rgba[i + 1] = 242;
    rgba[i + 2] = 242;
    rgba[i + 3] = 255;
  }

  // 1) Dark charcoal gradient card (x=120..224, y=24..148) with bright white/pink glowing Japanese strokes inside
  for (let y = 24; y <= 148; y++) {
    const grad = Math.round(20 + ((y - 24) / 124) * 52); // lum ~0.08..0.28 dark gradient
    for (let x = 120; x <= 224; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = grad;
      rgba[idx + 1] = grad + 2;
      rgba[idx + 2] = grad + 6;
    }
  }
  // Draw bright white & pink-glowing strokes inside the dark gradient card
  for (let y = 42; y <= 130; y++) {
    for (let x = 136; x <= 208; x++) {
      if ((x % 12 <= 2 && y % 8 <= 4) || (y % 14 <= 1 && x % 5 <= 2)) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 250;
        rgba[idx + 1] = y < 86 ? 250 : 185; // white top + glowing pink bottom
        rgba[idx + 2] = y < 86 ? 250 : 210;
      }
    }
  }

  // 2) Solid black character hair region (x=16..88, y=30..140) with NO bright text strokes -> MUST be rejected!
  for (let y = 30; y <= 140; y++) {
    for (let x = 16; x <= 88; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 22;
      rgba[idx + 1] = 24;
      rgba[idx + 2] = 28;
    }
  }

  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  const darkCard = detected.find((b: any) => b.isDark && b.bbox[1] >= 450);
  const hairFalsePositive = detected.find((b: any) => b.isDark && b.bbox[3] <= 420);

  assert.ok(darkCard, "Dark charcoal gradient card containing bright/glowing strokes must be detected as isDark bubble");
  assert.equal(hairFalsePositive, undefined, "Blank dark hair/coat region without bright text strokes must be rejected");

  // Verify offscreen.js local-dark inversion keeps white regions white (#ffffff) and turns glowing text in dark cards black (#000000)
  const offscreenSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/offscreen.js"), "utf8");
  const vm = require("node:vm");
  const mockCanvasFactory = () => {
    let storedData: Uint8ClampedArray | null = null;
    return {
      width: 0,
      height: 0,
      getContext() {
        return {
          createImageData(cw: number, ch: number) {
            return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) };
          },
          putImageData(img: { data: Uint8ClampedArray }) {
            storedData = img.data;
          },
          getImageData() {
            return { data: storedData };
          }
        };
      }
    };
  };
  const offSandbox: Record<string, any> = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Uint8Array,
    Uint8ClampedArray,
    Int32Array,
    Float32Array,
    chrome: { runtime: { onMessage: { addListener() {} }, getURL: (p: string) => p } },
    document: { createElement: () => mockCanvasFactory() },
    globalThis: {}
  };
  offSandbox.globalThis = offSandbox;
  vm.runInNewContext(offscreenSrc, offSandbox, { filename: "offscreen.js" });

  const imgData = { data: rgba, width: w, height: h };
  const gridInfo = offSandbox.analyzeLocalDarkCardBlocks(imgData, w, h);
  assert.ok(gridInfo.darkCardStrokeBlocks >= 3, `Expected local dark stroke blocks >= 3, got ${gridInfo.darkCardStrokeBlocks}`);

  const invCanvas = offSandbox.buildHighLumInvertedCanvas(imgData, w, h, [darkCard], gridInfo);
  const invData: Uint8ClampedArray = invCanvas.getContext("2d").getImageData().data;
  // White page corner (x=5, y=5) MUST stay pure white (255), NOT inverted to black!
  const cornerOff = (5 * w + 5) * 4;
  assert.equal(invData[cornerOff], 255, "White manga background must stay pure white on inverted pass");
  // A bright stroke pixel inside the dark card (x=144, y=48 => 144%12===0, 48%8===0) MUST turn dark ink (0)!
  const strokeOff = (48 * w + 144) * 4;
  assert.equal(invData[strokeOff], 0, "Bright stroke inside dark gradient card must invert to pure black ink");
});

test("Bug 3 — spiky/narrow bubble detection & repetitive Kana wall filtering (かゆいかゆい vs おおおおおん!! / ヒュッ)", () => {
  // 1) Repetitive background Kana wall motifs are caught while expressive dialogue & normal 4-char words are preserved
  assert.equal(utils.isRepetitiveOcrGarbage("かゆいかゆい", "ngứa ngứa"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("かゆいかゆ", "ngứa ngứa"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("かゆいかゆいかゆい", "ngứa ngứa ngứa"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("どきどきどき", "thình thịch"), true);
  assert.equal(utils.isRepetitiveOcrGarbage("おおおおおん!!", "Ô ô ô!!"), false);
  assert.equal(utils.isRepetitiveOcrGarbage("ヒュッ", "Vút!"), false);
  assert.equal(utils.isRepetitiveOcrGarbage("どれどれ", "Để xem nào"), false);
  assert.equal(utils.isRepetitiveOcrGarbage("いろいろ", "Đủ thứ"), false);

  // 2) Narrow vertical bubble (like ヒュッ) and low-fill spiky shout bubble (boxFill ~ 0.30) MUST be detected
  const w = 260;
  const h = 260;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 90;
    rgba[i + 1] = 92;
    rgba[i + 2] = 98;
    rgba[i + 3] = 255;
  }

  // Narrow white oval bubble (x=28..56, y=40..136) with crisp black outline & interior strokes (like ヒュッ)
  for (let y = 38; y <= 138; y++) {
    for (let x = 26; x <= 58; x++) {
      const dist = ((x - 42) / 14) ** 2 + ((y - 88) / 48) ** 2;
      const idx = (y * w + x) * 4;
      if (dist <= 0.86) {
        rgba[idx] = 253;
        rgba[idx + 1] = 253;
        rgba[idx + 2] = 253;
      } else if (dist <= 1.12) {
        rgba[idx] = 12;
        rgba[idx + 1] = 12;
        rgba[idx + 2] = 12;
      }
    }
  }
  for (let y = 58; y <= 118; y++) {
    for (let x = 37; x <= 47; x++) {
      if ((x + y) % 5 === 0) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15;
        rgba[idx + 1] = 15;
        rgba[idx + 2] = 15;
      }
    }
  }

  // Spiky star-like shout bubble centered at (175, 130) with low bounding-box fill (~0.32) & interior ink
  for (let y = 40; y <= 220; y++) {
    for (let x = 100; x <= 250; x++) {
      const dx = x - 175;
      const dy = y - 130;
      const angle = Math.atan2(dy, dx);
      const r = Math.hypot(dx, dy);
      const spikeR = 44 + 30 * Math.pow(Math.abs(Math.cos(angle * 4)), 3);
      const idx = (y * w + x) * 4;
      if (r <= spikeR - 2) {
        rgba[idx] = 254;
        rgba[idx + 1] = 254;
        rgba[idx + 2] = 254;
      } else if (r <= spikeR + 1.5) {
        rgba[idx] = 12;
        rgba[idx + 1] = 12;
        rgba[idx + 2] = 12;
      }
    }
  }
  for (let y = 104; y <= 156; y++) {
    for (let x = 152; x <= 198; x++) {
      if ((x + y) % 6 === 0) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 18;
        rgba[idx + 1] = 18;
        rgba[idx + 2] = 18;
      }
    }
  }

  const detected = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  const narrowFound = detected.find((b: any) => !b.isDark && b.bbox[3] <= 300);
  const spikyFound = detected.find((b: any) => !b.isDark && b.bbox[1] >= 350);
  assert.ok(narrowFound, "Narrow vertical speech bubble (ヒュッ) must be detected");
  assert.ok(spikyFound, "Spiky low-fill shout bubble must be detected");
});

test("Bug 4 — content.js applyNarrowInlineFix widens vertically wrapped nav labels (Giỏ hàng / Yêu thích) and restores cleanly", () => {
  const contentSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../../VietLensExtension/content.js"), "utf8");
  const fnMatch = contentSrc.match(/function clearNarrowInlineFix[\s\S]*?function applyNarrowInlineFix[\s\S]*?\n  \}/);
  assert.ok(fnMatch, "Expected clearNarrowInlineFix and applyNarrowInlineFix helpers in content.js");

  const vm = require("node:vm");
  const makeClassList = () => {
    const s = new Set<string>();
    return {
      add: (c: string) => s.add(c),
      remove: (c: string) => s.delete(c),
      contains: (c: string) => s.has(c)
    };
  };

  // Simulated Taobao/Pixiv nav button: <nav><div class="nav-item"><span>Giỏ hàng</span></div></nav>
  // Original narrow CJK width (24px) causes "Giỏ hàng" to wrap vertically to 60px height (> lineH * 1.65)
  const makeEl = (tagName: string, w: number, h: number, text: string, parentElement: any = null) => {
    const attrs = new Map<string, string>();
    return {
      tagName,
      className: tagName === "DIV" ? "nav-item" : "",
      textContent: text,
      parentElement,
      classList: makeClassList(),
      getBoundingClientRect: () => ({ width: w, height: h }),
      getAttribute: (k: string) => attrs.get(k) || null,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
      closest: (sel: string) => (sel.includes("nav") ? { tagName: "NAV" } : null)
    };
  };

  const navWrapper = makeEl("DIV", 26, 62, "Giỏ hàng", null);
  const labelSpan = makeEl("SPAN", 24, 60, "Giỏ hàng", navWrapper);

  const ctx = {
    BLOCK_TAGS: new Set(["DIV", "P", "LI", "SECTION", "ARTICLE", "H1", "H2", "H3", "H4", "H5", "H6"]),
    window: {
      getComputedStyle: () => ({ fontSize: "14px", lineHeight: "18px", display: "inline-block" })
    }
  };
  vm.runInNewContext(`${fnMatch[0]}\nthis.applyNarrowInlineFix = applyNarrowInlineFix; this.clearNarrowInlineFix = clearNarrowInlineFix;`, ctx);

  (ctx as any).applyNarrowInlineFix(labelSpan, "Giỏ hàng", "购物车");
  assert.equal(labelSpan.classList.contains("vl-ext-vn-nowrap-fix"), true, "Narrow nav span must get nowrap-fix");
  assert.equal(navWrapper.classList.contains("vl-ext-vn-nowrap-fix"), true, "Narrow nav DIV ancestor must get nowrap-fix");

  (ctx as any).clearNarrowInlineFix(labelSpan);
  assert.equal(labelSpan.classList.contains("vl-ext-vn-nowrap-fix"), false, "clearNarrowInlineFix must remove class on span");
  assert.equal(navWrapper.classList.contains("vl-ext-vn-nowrap-fix"), false, "clearNarrowInlineFix must restore ancestor DIV");
});

test("Repetitive Kana wallpaper with spaces/commas inside detected bubble converts to sfx and ecommerce preserves colored cards", () => {
  const wallText = "かゆい かゆい\nかゆい・かゆい\nかゆい かゆい,\nかゆい かゆい";
  assert.equal(utils.isRepetitiveOcrGarbage(wallText, "ngứa ngáy"), true);
  assert.equal(
    utils.classifyBlockBoxType(
      { boxType: "bubble", blockType: "dialogue", sourceText: wallText, translatedText: "ngứa ngáy" },
      "comic"
    ),
    "sfx"
  );

  // Ecommerce colored card should not be forced white just because inBubble was true, while keeping WCAG >= 4.5:1
  const pinkCard = utils.resolveAccessibleBubbleColors({
    bgColor: "rgb(254, 205, 211)",
    inBubble: true,
    isDarkBubble: false,
    imageSceneMode: "ecommerce"
  });
  assert.equal(pinkCard.bgHex, "#fecdd3");
  assert.ok(pinkCard.contrastRatio >= 4.5);
});

test("Large dark gradient background keeps boxType=narration without oversized contour painting the panel", () => {
  const w = 220;
  const h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Outer light border frame
      if (x < 6 || x >= w - 6 || y < 6 || y >= h - 6) {
        rgba[idx] = 230;
        rgba[idx + 1] = 230;
        rgba[idx + 2] = 230;
      } else {
        // Large dark panel (~30% of image with a cutout bright area in middle, irregular fillRatio < 0.84)
        rgba[idx] = 35;
        rgba[idx + 1] = 36;
        rgba[idx + 2] = 40;
      }
      rgba[idx + 3] = 255;
    }
  }
  // Cut out center pink illustration (40..180, 55..105) + add bright stroke below
  for (let y = 55; y <= 105; y++) {
    for (let x = 30; x <= 190; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 210;
      rgba[idx + 1] = 115;
      rgba[idx + 2] = 165;
    }
  }
  for (let y = 118; y <= 136; y++) {
    for (let x = 60; x <= 140; x += 4) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 242;
      rgba[idx + 1] = 242;
      rgba[idx + 2] = 242;
    }
  }

  const bubbles = utils.detectSpeechBubblesFromRgba(rgba, w, h);
  const darkPanel = bubbles.find((b: any) => b.isDark);
  if (darkPanel) {
    assert.equal(darkPanel.boxType, "narration", "Large dark background must stay narration, never comic bubble");
    assert.equal(darkPanel.contour, undefined, "Large dark background (>14% area) must not emit full-panel polygon mask");
  }
});

test("Uniform beige/gray product card with dark ink and dark outer border never turns black", () => {
  const w = 160;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Dark photo frame outside bbox [200, 200, 800, 800] (y: 20..80, x: 32..128)
      if (y < 22 || y > 78 || x < 34 || x > 126) {
        rgba[idx] = 24;
        rgba[idx + 1] = 24;
        rgba[idx + 2] = 28;
      } else {
        // Uniform warm gray/beige background (luma ~ 0.64) inside box
        rgba[idx] = 175;
        rgba[idx + 1] = 162;
        rgba[idx + 2] = 148;
      }
      rgba[idx + 3] = 255;
    }
  }
  // Draw dark text ink strokes inside interior
  for (let y = 38; y <= 62; y++) {
    for (let x = 48; x <= 112; x += 5) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 18;
      rgba[idx + 1] = 18;
      rgba[idx + 2] = 20;
    }
  }

  const res = utils.sampleBubbleColorsFromRgba(rgba, w, h, [200, 200, 800, 800], {
    boxType: "banner",
    inBubble: false,
    isDarkBubble: false
  });
  assert.equal(res.isDarkBg, false, "Uniform pastel/gray background with dark ink must NEVER sample dark halo");
  assert.equal(res.textColor, "#111827");
});

test("sampleBubbleColorsFromRgba detects white bold text on purple/blue banner without clamping to white paper", () => {
  const w = 160;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 72;
      rgba[idx + 1] = 45;
      rgba[idx + 2] = 118;
      rgba[idx + 3] = 255;
    }
  }
  // Dense white bold typography covering > 50% of box interior
  for (let y = 26; y <= 74; y++) {
    for (let x = 24; x <= 136; x++) {
      if ((x % 3) !== 0 && (y % 4) !== 0) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 252;
        rgba[idx + 1] = 252;
        rgba[idx + 2] = 255;
      }
    }
  }
  const res = utils.sampleBubbleColorsFromRgba(rgba, w, h, [220, 140, 780, 860], {
    boxType: "banner",
    inBubble: false,
    isDarkBubble: false
  });
  assert.equal(res.isDarkBg, true);
  assert.equal(res.textColor, "#f8fafc");
  assert.notEqual(res.maskSource, "clamped-bright-paper");
});

test("sampleBubbleColorsFromRgba keeps gray card with black dashed border gray rather than #030303", () => {
  const w = 140;
  const h = 90;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Black border outer ring
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inInner = x >= 24 && x <= 116 && y >= 22 && y <= 68;
      rgba[idx] = inInner ? 165 : 5;
      rgba[idx + 1] = inInner ? 165 : 5;
      rgba[idx + 2] = inInner ? 165 : 5;
      rgba[idx + 3] = 255;
    }
  }
  // Dark text strokes inside gray card
  for (let y = 34; y <= 56; y++) {
    for (let x = 36; x <= 104; x += 6) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 15;
      rgba[idx + 1] = 15;
      rgba[idx + 2] = 15;
    }
  }
  const res = utils.sampleBubbleColorsFromRgba(rgba, w, h, [220, 170, 760, 830], {
    boxType: "banner",
    inBubble: false,
    isDarkBubble: false
  });
  assert.equal(res.isDarkBg, false);
  assert.equal(res.textColor, "#111827");
});

test("isOcrGarbageBlock preserves accented short e-commerce labels & size tags while rejecting wall hallucinations", () => {
  assert.equal(utils.isOcrGarbageBlock("耐用型", "Bền bỉ hình", false), false);
  assert.equal(utils.isOcrGarbageBlock("5号", "5 hào", false), false);
  assert.equal(utils.isOcrGarbageBlock("7号", "7 hào", false), false);
  assert.equal(utils.isOcrGarbageBlock("PF げ )", "PF ge )", true), true);
  assert.equal(utils.isOcrGarbageBlock("「かかかか", "\"kakakaka\"", true), true);
  assert.equal(utils.isOcrGarbageBlock("N?? かん M", "N?? かん M", true), true);
  assert.equal(utils.isOcrGarbageBlock("ゝ 良 いび ゝ??? ヵ", "ゝ tốt いび ゝ??? ヵ", true), true);
});

test("clusterOcrLinesToBubbles never clips overhanging text spans to a narrower half-detected pill", () => {
  const clustered = utils.clusterOcrLinesToBubbles(
    [{ text: "不锈钢内胆", score: 0.98, bbox: [154, 598, 228, 946] }],
    [{ bbox: [150, 752, 235, 935], fillRatio: 0.72, isDark: false, touchesBorder: false }],
    "zh"
  );
  assert.equal(clustered.length, 1);
  assert.equal(clustered[0].bbox[1] <= 600, true, "Must keep full left edge of 598 instead of clipping to 752");
});

test("snapBoxToBubbleByCenter + computeSafeInscribedRect snaps white oval bubble with closed loop & colored ink while protecting outline", () => {
  const w = 240;
  const h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Outer gray/patterned panel background
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const shade = ((x + y) % 8 < 4) ? 140 : 110;
      rgba[idx] = shade;
      rgba[idx + 1] = shade;
      rgba[idx + 2] = shade;
      rgba[idx + 3] = 255;
    }
  }
  // White oval speech bubble centered at (120, 120), rx=60, ry=80 with 3px black outline
  const cx = 120;
  const cy = 120;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const normDist = ((x - cx) / 60) ** 2 + ((y - cy) / 80) ** 2;
      const idx = (y * w + x) * 4;
      if (normDist <= 1.0) {
        if (normDist >= 0.86) {
          // Black border
          rgba[idx] = 10;
          rgba[idx + 1] = 10;
          rgba[idx + 2] = 10;
        } else {
          // Pure white interior
          rgba[idx] = 252;
          rgba[idx + 1] = 252;
          rgba[idx + 2] = 252;
        }
      }
    }
  }
  // Closed character loop (like 口) + red exclamation mark inside bubble
  for (let y = 95; y <= 125; y++) {
    for (let x = 105; x <= 135; x++) {
      const onBox = y <= 98 || y >= 122 || x <= 108 || x >= 132;
      if (onBox) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 12;
        rgba[idx + 1] = 12;
        rgba[idx + 2] = 12;
      }
    }
  }
  for (let y = 135; y <= 155; y++) {
    for (let x = 118; x <= 122; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 220;
      rgba[idx + 1] = 25;
      rgba[idx + 2] = 25;
    }
  }

  // Vision bbox slightly shifted 4% off from true oval bounds
  const shiftedBbox = [220, 290, 790, 720];
  const snap = utils.snapBoxToBubbleByCenter(rgba, w, h, shiftedBbox);
  assert.equal(snap.isSolidBubble, true);
  assert.equal(snap.isDarkBubble, false);
  assert.ok(snap.medianBgColor.r >= 245 && snap.medianBgColor.g >= 245 && snap.medianBgColor.b >= 245);

  // Enclosed white hole inside 口 (120, 110) must be included in interior mask & have dist >= 2
  const lx = 120 - snap.offsetX;
  const ly = 110 - snap.offsetY;
  assert.equal(snap.mask[ly * snap.width + lx], 1);
  assert.ok(snap.dist[ly * snap.width + lx] >= 2);

  // Safe area must stay strictly inside the oval interior (never touch black border)
  assert.ok(snap.safeBbox[0] > snap.bubbleBbox[0]);
  assert.ok(snap.safeBbox[1] > snap.bubbleBbox[1]);
  assert.ok(snap.safeBbox[2] < snap.bubbleBbox[2]);
  assert.ok(snap.safeBbox[3] < snap.bubbleBbox[3]);
});

test("snapBoxToBubbleByCenter detects dark narration boxes and rejects complex multicolored artwork", () => {
  const w = 200;
  const h = 200;
  // 1) Dark box (#141820) with white text inside light panel
  const darkRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inBox = x >= 40 && x <= 160 && y >= 50 && y <= 140;
      darkRgba[idx] = inBox ? 20 : 240;
      darkRgba[idx + 1] = inBox ? 24 : 240;
      darkRgba[idx + 2] = inBox ? 32 : 240;
      darkRgba[idx + 3] = 255;
    }
  }
  for (let y = 85; y <= 105; y++) {
    for (let x = 70; x <= 130; x += 6) {
      const idx = (y * w + x) * 4;
      darkRgba[idx] = 248;
      darkRgba[idx + 1] = 248;
      darkRgba[idx + 2] = 248;
    }
  }
  const darkSnap = utils.snapBoxToBubbleByCenter(darkRgba, w, h, [270, 220, 680, 780]);
  assert.equal(darkSnap.isSolidBubble, true);
  assert.equal(darkSnap.isDarkBubble, true);
  assert.ok(darkSnap.medianBgColor.r <= 35);

  // 2) Complex multicolored gradient / textured illustration -> isSolidBubble must be false
  const artRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      artRgba[idx] = (x * 5 + y * 3) % 255;
      artRgba[idx + 1] = (x * 7 + y * 11) % 255;
      artRgba[idx + 2] = (x * 13 + y * 2) % 255;
      artRgba[idx + 3] = 255;
    }
  }
  const artSnap = utils.snapBoxToBubbleByCenter(artRgba, w, h, [250, 250, 750, 750]);
  assert.equal(artSnap.isSolidBubble, false);

  // 3) Smooth mid-tone skin artwork (rgb 229, 187, 177) must NOT be treated as a solid speech bubble
  const skinRgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    skinRgba[i] = 229;
    skinRgba[i + 1] = 187;
    skinRgba[i + 2] = 177;
    skinRgba[i + 3] = 255;
  }
  const skinSnap = utils.snapBoxToBubbleByCenter(skinRgba, w, h, [250, 250, 750, 750]);
  assert.equal(skinSnap.isSolidBubble, false);
});

test("snapBoxToBubbleByCenter with neighborBboxes and deduplicateTiledBlocks(onlyCrossTile) keep touching figure-8 bubbles separate", () => {
  const w = 240;
  const h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inLeft = ((x - 75) / 50) ** 2 + ((y - 80) / 50) ** 2 <= 1;
      const inRight = ((x - 165) / 50) ** 2 + ((y - 80) / 50) ** 2 <= 1;
      // Figure-8 open white neck connecting left and right bubbles
      const inNeck = x >= 110 && x <= 130 && y >= 65 && y <= 95;
      const isWhite = inLeft || inRight || inNeck;
      rgba[idx] = isWhite ? 253 : 25;
      rgba[idx + 1] = isWhite ? 253 : 25;
      rgba[idx + 2] = isWhite ? 253 : 25;
      rgba[idx + 3] = 255;
    }
  }

  const leftBox = [250, 140, 750, 470];
  const rightBox = [250, 520, 750, 860];
  const leftSnap = utils.snapBoxToBubbleByCenter(rgba, w, h, leftBox, { neighborBboxes: [rightBox] });
  const rightSnap = utils.snapBoxToBubbleByCenter(rgba, w, h, rightBox, { neighborBboxes: [leftBox] });

  assert.equal(leftSnap.isSolidBubble, true);
  assert.equal(rightSnap.isSolidBubble, true);
  assert.ok(leftSnap.safeBbox[3] <= rightSnap.safeBbox[1] + 5, "Safe boxes of touching figure-8 bubbles must not merge");

  const sameTileBlocks = [
    { id: "b1", _tileIdx: 0, sourceText: "甲", bbox: leftSnap.safeBbox, edgeMarginScore: 200 },
    { id: "b2", _tileIdx: 0, sourceText: "乙", bbox: rightSnap.safeBbox, edgeMarginScore: 200 }
  ];
  const kept = utils.deduplicateTiledBlocks(sameTileBlocks, { onlyCrossTile: true });
  assert.equal(kept.length, 2, "Must preserve both adjacent bubbles on the same tile");
});

test("computeSafeInscribedRect centers safely inside a spiky starburst bubble away from spike tips", () => {
  const w = 120;
  const h = 120;
  const mask = new Uint8Array(w * h);
  const cx = 60;
  const cy = 60;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const angle = Math.atan2(dy, dx);
      const r = Math.hypot(dx, dy);
      const spikeR = 30 + 22 * Math.max(0, Math.cos(angle * 8));
      if (r <= spikeR) {
        mask[y * w + x] = 1;
      }
    }
  }
  const safe = utils.computeSafeInscribedRect(mask, w, h);
  assert.ok(safe.width >= 28 && safe.height >= 28);
  // Every corner of safe rect must lie strictly inside mask (away from spike tips)
  for (let y = safe.y; y < safe.y + safe.height; y++) {
    for (let x = safe.x; x < safe.x + safe.width; x++) {
      assert.equal(mask[y * w + x], 1, `Pixel (${x},${y}) in safe rect escaped bubble mask`);
    }
  }
  // Visual center must lie inside safe rect
  assert.ok(safe.visualCenter.x >= safe.x && safe.visualCenter.x <= safe.x + safe.width);
  assert.ok(safe.visualCenter.y >= safe.y && safe.visualCenter.y <= safe.y + safe.height);
});

test("extractStrokeMaskOtsu + inpaintTeleaFMMPatch cleanly erase bright strokes on dark gradients without flat rectangles", () => {
  const pw = 48;
  const ph = 32;
  const patch = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = (y * pw + x) * 4;
      // Smooth dark gradient background (rgb ~ 20..50)
      const base = 20 + Math.round((x / pw) * 30);
      patch[idx] = base;
      patch[idx + 1] = base + 4;
      patch[idx + 2] = base + 8;
      patch[idx + 3] = 255;
    }
  }
  // Draw white text stroke bar inside center (x=14..34, y=13..18)
  for (let y = 13; y <= 18; y++) {
    for (let x = 14; x <= 34; x++) {
      const idx = (y * pw + x) * 4;
      patch[idx] = 250;
      patch[idx + 1] = 250;
      patch[idx + 2] = 252;
    }
  }

  const otsu = utils.extractStrokeMaskOtsu(patch, pw, ph, { dilatePx: 2 });
  assert.equal(otsu.empty, false);
  assert.equal(otsu.isBgLight, false);

  const painted = utils.inpaintTeleaFMMPatch(patch, pw, ph, otsu.mask, 3);
  assert.ok(painted >= 50);

  // Center stroke pixels must now blend cleanly back into the dark gradient (< 70 luminance)
  const midOff = (15 * pw + 24) * 4;
  assert.ok(patch[midOff] < 70 && patch[midOff + 1] < 70 && patch[midOff + 2] < 75, "Telea should blend white text into dark gradient");
});

test("clusterOcrLinesToBubbles splits staggered figure-8 utterances even inside a single fromYolo bubble and attaches orphan punctuation", () => {
  // 1) Shared fromYolo double-bubble bbox containing top-right lobe + shifted lower-left lobe
  const sharedYolo = [
    { bbox: [803, 10, 1000, 265], boxType: "bubble", fromYolo: true, fillRatio: 0.72 }
  ];
  const conjoinedLines = [
    { text: "そうか、残念だ。", score: 0.91, inBubble: true, bbox: [810, 190, 905, 232] },
    { text: "ならまずは手始めに", score: 0.90, inBubble: true, bbox: [880, 95, 985, 130] },
    { text: "1時間といくか。", score: 0.89, inBubble: true, bbox: [882, 50, 985, 86] }
  ];
  const splitOut = utils.clusterOcrLinesToBubbles(conjoinedLines, sharedYolo, "ja");
  assert.equal(splitOut.length, 2, "Staggered double-lobe utterances inside one YOLO box must split into 2 blocks");
  assert.equal(splitOut[0].sourceText, "そうか、残念だ。");
  assert.equal(splitOut[1].sourceText, "ならまずは手始めに1時間といくか。");

  // 2) Continuous vertical 3-column sentence inside a single YOLO bubble must stay merged as 1 block
  const singleYolo = [{ bbox: [100, 300, 420, 620], boxType: "bubble", fromYolo: true }];
  const continuousCols = [
    { text: "今日の訓練は", score: 0.92, inBubble: true, bbox: [130, 520, 360, 560] },
    { text: "実践形式で", score: 0.91, inBubble: true, bbox: [142, 460, 345, 500] },
    { text: "行ってみよう。", score: 0.90, inBubble: true, bbox: [138, 400, 355, 440] }
  ];
  const mergedSingle = utils.clusterOcrLinesToBubbles(continuousCols, singleYolo, "ja");
  assert.equal(mergedSingle.length, 1, "Aligned multi-column sentence inside single YOLO bubble must stay 1 block");
  assert.equal(mergedSingle[0].sourceText, "今日の訓練は実践形式で行ってみよう。");

  // 3) Orphan exclamation punctuation + narrow vertical ruby furigana handling
  const punctAndRuby = [
    { text: "まてよぉぉっ", score: 0.82, inBubble: true, bbox: [400, 200, 560, 240] },
    { text: "!!", score: 0.78, inBubble: true, bbox: [565, 205, 590, 235] },
    { text: "じっせん", score: 0.85, inBubble: true, bbox: [140, 502, 220, 514] }, // narrow ruby beside column
    { text: "実践", score: 0.91, inBubble: true, bbox: [140, 468, 225, 498] }
  ];
  const cleanPunct = utils.clusterOcrLinesToBubbles(punctAndRuby, [], "ja");
  const screamBlock = cleanPunct.find((b: any) => b.sourceText.includes("まてよぉぉっ"));
  const kanjiBlock = cleanPunct.find((b: any) => b.sourceText.includes("実践"));
  assert.ok(screamBlock && screamBlock.sourceText.endsWith("!!"), "Orphan '!!' should re-attach to host dialogue line");
  assert.ok(kanjiBlock && !kanjiBlock.sourceText.includes("じっせん"), "Small vertical ruby furigana should be suppressed");
});

test("extractMaskContourPolygon, partitionBubblePolygonsVoronoi, and layoutTextInBubbleContour fit oval text without wall overflow", () => {
  // 1) Binary oval mask -> clockwise perimeter polygon + Voronoi 2-cell bisector split
  const w = 100;
  const h = 140;
  const ovalMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (((x - 50) / 46) ** 2 + ((y - 70) / 66) ** 2 <= 1) {
        ovalMask[y * w + x] = 1;
      }
    }
  }
  const contour = utils.extractMaskContourPolygon(ovalMask, w, h, 0, 0, 32);
  assert.ok(Array.isArray(contour) && contour.length >= 16);

  const cells = utils.partitionBubblePolygonsVoronoi(
    contour,
    [
      { x: 35, y: 40 },
      { x: 65, y: 100 }
    ],
    6
  );
  assert.equal(cells.length, 2);
  // Anchor 1 belongs inside cell 0 and outside cell 1; anchor 2 belongs inside cell 1 and outside cell 0
  assert.equal(utils.pointInPolygonXY(35, 40, cells[0]), true);
  assert.equal(utils.pointInPolygonXY(35, 40, cells[1]), false);
  assert.equal(utils.pointInPolygonXY(65, 100, cells[1]), true);
  assert.equal(utils.pointInPolygonXY(65, 100, cells[0]), false);

  // 2) Contour scanline typesetting guarantees every line endpoint stays strictly inside oval wall
  const measureFn = (str: string, fs: number) => str.length * fs * 0.56;
  const fitted = utils.layoutTextInBubbleContour(
    contour,
    "Hôm nay huấn luyện thực chiến với bài tập mới rất quan trọng đấy",
    measureFn,
    { minFont: 8, maxFont: 18, linePitch: 1.2 }
  );
  assert.ok(fitted.lines.length >= 3);
  for (const ln of fitted.lines) {
    const halfW = measureFn(ln.text, fitted.fontSize) * 0.5;
    assert.equal(utils.pointInPolygonXY(ln.x - halfW, ln.y, contour), true, `Left edge of "${ln.text}" overflowed contour`);
    assert.equal(utils.pointInPolygonXY(ln.x + halfW, ln.y, contour), true, `Right edge of "${ln.text}" overflowed contour`);
  }

  // 3) Side-by-side oval columns with small hGap & high Y-overlap stay merged despite terminal punctuation
  const ovalCols = [
    { text: "本来であれば薬を用いる今回は未使用とする。", score: 0.9, inBubble: true, bbox: [10, 335, 214, 407] },
    { text: "詳しくはこのマニュアルに書いてある。", score: 0.9, inBubble: true, bbox: [37, 278, 228, 330] }
  ];
  const ovalBubble = [{ bbox: [6, 270, 232, 412], boxType: "bubble", fromYolo: true }];
  const keptMerged = utils.clusterOcrLinesToBubbles(ovalCols, ovalBubble, "ja");
  assert.equal(keptMerged.length, 1, "Adjacent oval columns overlapping vertically must not split on terminal punctuation");
});





