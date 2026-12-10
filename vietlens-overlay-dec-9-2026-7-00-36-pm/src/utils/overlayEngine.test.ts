import test from "node:test";
import assert from "node:assert/strict";
import {
  applyScrollToMemory,
  buildCacheKey,
  computeDHash,
  createScrollMemoryState,
  detectVerticalShift,
  estimateSourceFontSize,
  evaluateFrameDiff,
  findFuzzyCacheMatch,
  fitTextToBox,
  getContrastTextColor,
  hammingDistance,
  mergeAdjacentTextBlocks,
  normalizeBBoxToPixels,
  reconcileBlocksWithShortTermMemory,
  resolveOverlappingRects,
  sampleBorderColor,
  shiftBlocksVertically,
  textSimilarity,
} from "./overlayEngine";
import type { TextBlock } from "../types/translator";

test("computeDHash produces deterministic 16-char hex and detects image differences", () => {
  const gradientA = new Uint8Array(72);
  const gradientB = new Uint8Array(72);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 9; col++) {
      gradientA[row * 9 + col] = 200 - col * 20;
      gradientB[row * 9 + col] = col * 20;
    }
  }

  const hashA = computeDHash(gradientA);
  const hashB = computeDHash(gradientB);

  assert.equal(hashA, "ffffffffffffffff");
  assert.equal(hashB, "0000000000000000");
  assert.equal(hammingDistance(hashA, hashA), 0);
  assert.equal(hammingDistance(hashA, hashB), 64);
});

test("evaluateFrameDiff waits for 150ms stability before triggering OCR", () => {
  const config = { hammingThreshold: 6, debounceMs: 150 };

  const first = evaluateFrameDiff(
    { lastStableHash: null, pendingHash: null, pendingSinceMs: null, lastDistance: 0 },
    "0000000000000000",
    1000,
    config
  );
  assert.equal(first.shouldTriggerOcr, true);
  assert.equal(first.status, "triggered");

  const same = evaluateFrameDiff(first.nextState, "0000000000000000", 1050, config);
  assert.equal(same.shouldTriggerOcr, false);
  assert.equal(same.status, "unchanged");

  const changed = evaluateFrameDiff(same.nextState, "ffffffff00000000", 1200, config);
  assert.equal(changed.shouldTriggerOcr, false);
  assert.equal(changed.status, "stabilizing");

  const stillWaiting = evaluateFrameDiff(changed.nextState, "ffffffff00000000", 1300, config);
  assert.equal(stillWaiting.shouldTriggerOcr, false);
  assert.equal(stillWaiting.status, "stabilizing");

  const triggered = evaluateFrameDiff(stillWaiting.nextState, "ffffffff00000000", 1360, config);
  assert.equal(triggered.shouldTriggerOcr, true);
  assert.equal(triggered.status, "triggered");
  assert.equal(triggered.nextState.lastStableHash, "ffffffff00000000");
});

test("sampleBorderColor extracts median background RGB and picks WCAG contrast text color", () => {
  const width = 40;
  const height = 40;
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 248;
    rgba[i * 4 + 1] = 246;
    rgba[i * 4 + 2] = 240;
    rgba[i * 4 + 3] = 255;
  }

  const lightColor = sampleBorderColor(rgba, width, height, { x: 5, y: 5, width: 30, height: 20 });
  assert.deepEqual(lightColor, { r: 248, g: 246, b: 240 });
  assert.equal(getContrastTextColor(lightColor), "#0F172A");

  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 18;
    rgba[i * 4 + 1] = 24;
    rgba[i * 4 + 2] = 38;
    rgba[i * 4 + 3] = 255;
  }
  const darkColor = sampleBorderColor(rgba, width, height, { x: 5, y: 5, width: 30, height: 20 });
  assert.deepEqual(darkColor, { r: 18, g: 24, b: 38 });
  assert.equal(getContrastTextColor(darkColor), "#F8FAFC");
});

test("mergeAdjacentTextBlocks merges 4 consecutive lines into 1 unified paragraph while keeping columns & headings separate", () => {
  const fourLinesPlusSidebar: TextBlock[] = [
    // Large heading (height 68 units -> ~41px) should stay separate from small body text
    {
      id: "h1",
      sourceText: "第四十二章",
      translatedText: "Chương 42",
      detectedLang: "ZH",
      bbox: [60, 50, 128, 520],
    },
    // 4 stacked consecutive lines in left column (including short 4th line)
    {
      id: "l1",
      sourceText: "夜色如墨青云山脉的寒风穿过古老石门",
      translatedText: "Màn đêm như mực, gió lạnh Thanh Vân luồn qua cổng đá",
      detectedLang: "ZH",
      bbox: [150, 50, 182, 620],
    },
    // Interleaved right-column sidebar line at same Y
    {
      id: "s1",
      sourceText: "阅读提示第一行",
      translatedText: "Ghi chú đọc dòng một",
      detectedLang: "ZH",
      bbox: [152, 720, 182, 950],
    },
    {
      id: "l2",
      sourceText: "卷起阵阵枯叶林渊立于城墙之上",
      translatedText: "cuốn theo lá khô, Lâm Uyên đứng trên tường thành",
      detectedLang: "ZH",
      bbox: [192, 50, 224, 615],
    },
    {
      id: "s2",
      sourceText: "支持滚轮同步翻译",
      translatedText: "hỗ trợ cuộn đồng bộ",
      detectedLang: "ZH",
      bbox: [194, 720, 224, 940],
    },
    {
      id: "l3",
      sourceText: "目光平静地俯瞰下方灯火稀疏的街道",
      translatedText: "ánh mắt điềm tĩnh nhìn xuống con phố thưa đèn",
      detectedLang: "ZH",
      bbox: [234, 50, 266, 618],
    },
    {
      id: "l4",
      sourceText: "早早闭门谢客。",
      translatedText: "sớm đóng cửa nghỉ.",
      detectedLang: "ZH",
      bbox: [276, 50, 308, 240], // short trailing paragraph line
    },
  ];

  const merged = mergeAdjacentTextBlocks(fourLinesPlusSidebar, 1080, 608);
  // Expect exactly 3 blocks: Heading (1), Left 4-line paragraph (1), Right 2-line sidebar (1)
  assert.equal(merged.length, 3);

  const leftPara = merged.find((b) => b.lineCount === 4);
  const rightSide = merged.find((b) => b.lineCount === 2);
  const heading = merged.find((b) => b.id === "h1");

  assert.ok(heading, "Heading stays separate from body lines");
  assert.ok(leftPara, "4 consecutive lines merge into 1 unified paragraph");
  assert.ok(rightSide, "2 sidebar lines merge into 1 separate sidebar block");
  assert.equal(leftPara.bbox[0], 150);
  assert.equal(leftPara.bbox[2], 308);
  assert.ok(
    leftPara.sourceFontPx !== undefined && leftPara.sourceFontPx >= 12 && leftPara.sourceFontPx <= 18,
    `Estimated sourceFontPx (${leftPara.sourceFontPx}) should match single-line height, not 4-line total`
  );
});

test("estimateSourceFontSize & fitTextToBox keep Vietnamese size matched to source text without ballooning", () => {
  const measureWidth = (str: string, fontSize: number) => str.length * fontSize * 0.56;

  // A 4-line paragraph box (112px tall) with 15px original font should NOT blow up to 28px!
  const est = estimateSourceFontSize(
    { x: 56, y: 148, width: 676, height: 112 },
    "Màn đêm đặc quánh như mực",
    4,
    15
  );
  assert.equal(est, 15);

  const fitted = fitTextToBox(
    "Một câu ngắn gọn hơn bình thường.",
    676,
    112,
    measureWidth,
    { minFontSize: 10, maxFontSize: 28, targetFontSize: est }
  );
  assert.equal(fitted.fontSize, 15, "Font size must never inflate past original source font size");
});

test("resolveOverlappingRects trims upper box height so stacked cards never collide", () => {
  const resolved = resolveOverlappingRects([
    { x: 50, y: 100, width: 400, height: 110 },
    { x: 50, y: 195, width: 400, height: 80 },
  ]);
  assert.ok(resolved[0].y + resolved[0].height <= resolved[1].y);
});

test("ShortTermScrollMemory hides scrolled-out blocks and restores them in 0ms on scroll-back", () => {
  let mem = createScrollMemoryState();
  const initial: TextBlock[] = [
    {
      id: "top-p",
      sourceText: "第一段内容",
      translatedText: "Nội dung đoạn một",
      detectedLang: "ZH",
      bbox: [80, 50, 220, 650],
    },
    {
      id: "mid-p",
      sourceText: "第二段内容",
      translatedText: "Nội dung đoạn hai",
      detectedLang: "ZH",
      bbox: [300, 50, 440, 650],
    },
  ];

  const initRec = reconcileBlocksWithShortTermMemory(mem, initial, "app", [], 1000);
  mem = initRec.nextState;
  assert.equal(mem.visibleBlocks.length, 2);
  assert.equal(mem.textMemory.length, 2);

  // User scrolls DOWN by 30% of viewport (content moves UP -> dyNorm = -0.30)
  const down = applyScrollToMemory(mem, -0.3, 1200);
  mem = down.nextState;
  assert.equal(down.hiddenCount, 1, "Top paragraph scrolled off-screen and was archived");
  assert.equal(mem.visibleBlocks.length, 1);
  assert.equal(mem.visibleBlocks[0].id, "mid-p");
  assert.equal(mem.archivedBlocks.length, 1);

  // User scrolls BACK UP by 30% (content moves DOWN -> dyNorm = +0.30)
  const up = applyScrollToMemory(mem, 0.3, 1500);
  mem = up.nextState;
  assert.equal(up.restoredCount, 1, "Top paragraph immediately restored from short-term memory");
  assert.equal(mem.visibleBlocks.length, 2);
  const restored = mem.visibleBlocks.find((b) => b.id === "top-p");
  assert.ok(restored);
  assert.equal(restored.fromShortTermMemory, true);
  assert.equal(restored.translatedText, "Nội dung đoạn một");
  assert.ok(Math.abs(restored.bbox[0] - 80) <= 1);
});

test("normalizeBBoxToPixels maps normalized coordinates with optional ROI offset", () => {
  const full = normalizeBBoxToPixels([500, 100, 800, 900], 1000, 500);
  assert.deepEqual(full, { x: 100, y: 250, width: 800, height: 150 });

  const withRoi = normalizeBBoxToPixels([0, 0, 1000, 1000], 1000, 500, {
    x: 0.2,
    y: 0.5,
    width: 0.5,
    height: 0.4,
  });
  assert.deepEqual(withRoi, { x: 200, y: 250, width: 500, height: 200 });
});

test("buildCacheKey normalizes whitespace and casing deterministically", () => {
  assert.equal(buildCacheKey("  Hello   World ", "app"), "app::hello world");
  assert.notEqual(buildCacheKey("Skill", "game"), buildCacheKey("Skill", "app"));
});

test("findFuzzyCacheMatch reuses 0ms translation despite minor OCR punctuation jitter", () => {
  const entries = [
    {
      key: buildCacheKey("区区魔教宵小，也敢在此阻我剑路？", "manga"),
      sourceText: "区区魔教宵小，也敢在此阻我剑路？",
      translatedText: "Lũ tiểu nhân Ma Giáo cũng dám cản đường kiếm của ta sao?",
      detectedLang: "ZH",
      mode: "manga" as const,
      hits: 3,
      updatedAt: 1000,
    },
  ];

  const hit = findFuzzyCacheMatch("区区魔教宵小也敢在此阻我剑路!", "manga", entries);
  assert.ok(hit);
  assert.equal(
    hit.translatedText,
    "Lũ tiểu nhân Ma Giáo cũng dám cản đường kiếm của ta sao?"
  );

  const miss = findFuzzyCacheMatch("今日饶你们一命，速速滚回总坛！", "manga", entries);
  assert.equal(miss, null);
  assert.ok(textSimilarity("Hello world!", "hello world") === 1);
});

test("detectVerticalShift identifies 64x64 scroll jumps and shiftBlocksVertically glides overlays", () => {
  const w = 64;
  const h = 64;
  const prev = new Uint8Array(w * h);
  const curr = new Uint8Array(w * h);

  for (let r = 0; r < h; r++) {
    const val = (r * 37) % 240;
    for (let c = 0; c < w; c++) {
      prev[r * w + c] = val;
    }
  }
  const shiftRows = 10;
  for (let r = 0; r < h; r++) {
    const srcRow = Math.max(0, Math.min(h - 1, r - shiftRows));
    for (let c = 0; c < w; c++) {
      curr[r * w + c] = prev[srcRow * w + c];
    }
  }

  const result = detectVerticalShift(prev, curr, w, h, 20);
  assert.equal(result.matched, true);
  assert.equal(result.dyRows, 10);
  assert.ok(Math.abs(result.dyNorm - 10 / 64) < 0.01);

  const shifted = shiftBlocksVertically(
    [
      {
        id: "b1",
        sourceText: "Test",
        translatedText: "Thử nghiệm",
        detectedLang: "EN",
        bbox: [200, 100, 300, 500],
      },
    ],
    result.dyNorm
  );
  assert.equal(shifted.length, 1);
  assert.ok(Math.abs(shifted[0].bbox[0] - 356) <= 3);
});
