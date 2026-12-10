import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCacheKey,
  computeDHash,
  detectVerticalShift,
  evaluateFrameDiff,
  findFuzzyCacheMatch,
  fitTextToBox,
  getContrastTextColor,
  hammingDistance,
  normalizeBBoxToPixels,
  sampleBorderColor,
  shiftBlocksVertically,
  textSimilarity,
} from "./overlayEngine";

test("computeDHash produces deterministic 16-char hex and detects image differences", () => {
  const gradientA = new Uint8Array(72);
  const gradientB = new Uint8Array(72);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 9; col++) {
      // Strictly descending left-to-right => all 1 bits => ffffffffffffffff
      gradientA[row * 9 + col] = 200 - col * 20;
      // Strictly ascending left-to-right => all 0 bits => 0000000000000000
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

  // First frame always triggers immediately
  const first = evaluateFrameDiff(
    { lastStableHash: null, pendingHash: null, pendingSinceMs: null, lastDistance: 0 },
    "0000000000000000",
    1000,
    config
  );
  assert.equal(first.shouldTriggerOcr, true);
  assert.equal(first.status, "triggered");

  // Identical frame is skipped (unchanged)
  const same = evaluateFrameDiff(first.nextState, "0000000000000000", 1050, config);
  assert.equal(same.shouldTriggerOcr, false);
  assert.equal(same.status, "unchanged");

  // Large change detected at t=1200 -> enters stabilizing state
  const changed = evaluateFrameDiff(same.nextState, "ffffffff00000000", 1200, config);
  assert.equal(changed.shouldTriggerOcr, false);
  assert.equal(changed.status, "stabilizing");

  // At t=1300 (only 100ms elapsed) -> still stabilizing
  const stillWaiting = evaluateFrameDiff(changed.nextState, "ffffffff00000000", 1300, config);
  assert.equal(stillWaiting.shouldTriggerOcr, false);
  assert.equal(stillWaiting.status, "stabilizing");

  // At t=1360 (160ms >= 150ms) -> triggers OCR!
  const triggered = evaluateFrameDiff(stillWaiting.nextState, "ffffffff00000000", 1360, config);
  assert.equal(triggered.shouldTriggerOcr, true);
  assert.equal(triggered.status, "triggered");
  assert.equal(triggered.nextState.lastStableHash, "ffffffff00000000");
});

test("sampleBorderColor extracts median background RGB and picks WCAG contrast text color", () => {
  const width = 40;
  const height = 40;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fill entire image with cream speech bubble color (248, 246, 240)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 248;
    rgba[i * 4 + 1] = 246;
    rgba[i * 4 + 2] = 240;
    rgba[i * 4 + 3] = 255;
  }

  const lightColor = sampleBorderColor(rgba, width, height, { x: 5, y: 5, width: 30, height: 20 });
  assert.deepEqual(lightColor, { r: 248, g: 246, b: 240 });
  assert.equal(getContrastTextColor(lightColor), "#0F172A");

  // Dark JRPG dialogue box (18, 24, 38)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 18;
    rgba[i * 4 + 1] = 24;
    rgba[i * 4 + 2] = 38;
    rgba[i * 4 + 3] = 255;
  }
  const darkColor = sampleBorderColor(rgba, width, height, { x: 5, y: 5, width: 30, height: 20 });
  assert.deepEqual(darkColor, { r: 18, g: 24, b: 38 });
  assert.equal(getContrastTextColor(darkColor), "#F8FAFC");

  // Rounded light comic bubble surrounded by dark night sky at corners
  const bw = 100;
  const bh = 80;
  const comicRgba = new Uint8ClampedArray(bw * bh * 4);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = (y * bw + x) * 4;
      const inCorner = (x < 18 || x >= bw - 18) && (y < 18 || y >= bh - 18);
      const onOutline = x < 3 || x >= bw - 3 || y < 3 || y >= bh - 3;
      if (inCorner || onOutline) {
        comicRgba[idx] = 15;
        comicRgba[idx + 1] = 23;
        comicRgba[idx + 2] = 42;
      } else {
        comicRgba[idx] = 250;
        comicRgba[idx + 1] = 248;
        comicRgba[idx + 2] = 245;
      }
      comicRgba[idx + 3] = 255;
    }
  }
  const bubbleColor = sampleBorderColor(comicRgba, bw, bh, { x: 0, y: 0, width: bw, height: bh });
  assert.deepEqual(bubbleColor, { r: 250, g: 248, b: 245 });
  assert.equal(getContrastTextColor(bubbleColor), "#0F172A");
});

test("fitTextToBox wraps Vietnamese text and fits within box dimensions", () => {
  const measureWidth = (str: string, fontSize: number) => str.length * fontSize * 0.56;
  const fitted = fitTextToBox(
    "Phía trước là đại điện thành cổ, hãy chuẩn bị tinh thần chiến đấu!",
    260,
    72,
    measureWidth
  );

  assert.ok(fitted.fontSize >= 11 && fitted.fontSize <= 34);
  assert.ok(fitted.lines.length >= 2);
  assert.ok(fitted.lines.length * fitted.lineHeight <= 72);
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

  // Missing comma & changed question mark after slight scroll
  const hit = findFuzzyCacheMatch("区区魔教宵小也敢在此阻我剑路!", "manga", entries);
  assert.ok(hit);
  assert.equal(
    hit.translatedText,
    "Lũ tiểu nhân Ma Giáo cũng dám cản đường kiếm của ta sao?"
  );

  // Completely different sentence must not match
  const miss = findFuzzyCacheMatch("今日饶你们一命，速速滚回总坛！", "manga", entries);
  assert.equal(miss, null);
  assert.ok(textSimilarity("Hello world!", "hello world") === 1);
});

test("detectVerticalShift identifies slight up/down scroll and shiftBlocksVertically glides overlays", () => {
  const w = 32;
  const h = 32;
  const prev = new Uint8Array(w * h);
  const curr = new Uint8Array(w * h);

  // Create distinct horizontal stripes in prev, shifted down by +2 rows in curr
  for (let r = 0; r < h; r++) {
    const val = (r * 37) % 240;
    for (let c = 0; c < w; c++) {
      prev[r * w + c] = val;
    }
  }
  const shiftRows = 2;
  for (let r = 0; r < h; r++) {
    const srcRow = Math.max(0, Math.min(h - 1, r - shiftRows));
    for (let c = 0; c < w; c++) {
      curr[r * w + c] = prev[srcRow * w + c];
    }
  }

  const result = detectVerticalShift(prev, curr, w, h, 6);
  assert.equal(result.matched, true);
  assert.equal(result.dyRows, 2);
  assert.ok(Math.abs(result.dyNorm - 2 / 32) < 0.001);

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
  assert.equal(shifted[0].bbox[0], 263);
  assert.equal(shifted[0].bbox[2], 363);
});
