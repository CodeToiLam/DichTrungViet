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
