import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const merger = require("../../VietLensExtension/manga/bubble-merger.js");
const inpainter = require("../../VietLensExtension/manga/inpainter.js");
const fitter = require("../../VietLensExtension/manga/bubble-fitter.js");
const typesetter = require("../../VietLensExtension/manga/typesetter.js");

function makeRgba(width: number, height: number, r = 255, g = 255, b = 255) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    buf[o] = r;
    buf[o + 1] = g;
    buf[o + 2] = b;
    buf[o + 3] = 255;
  }
  return buf;
}

function fillRectRgba(buf: Uint8ClampedArray, w: number, x1: number, y1: number, x2: number, y2: number, r: number, g: number, b: number) {
  for (let y = Math.max(0, y1); y < y2; y++) {
    for (let x = Math.max(0, x1); x < x2; x++) {
      const o = (y * w + x) * 4;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = 255;
    }
  }
}

test("BubbleMerger merges vertical CJK columns RTL and separates adjacent bubbles via dark divider wall", () => {
  const w = 220;
  const h = 140;
  const img = makeRgba(w, h, 255, 255, 255);
  // Dark vertical speech-bubble wall at x = 104..107 separating left bubble from right bubble
  fillRectRgba(img, w, 104, 10, 108, 130, 15, 15, 15);

  const ocrBoxes = [
    // Right bubble: two vertical columns (`h > w * 1.5`)
    { bbox: [25, 155, 115, 175], text: "第一列" }, // rightmost -> read FIRST in RTL
    { bbox: [25, 125, 115, 145], text: "第二列" }, // left column -> read SECOND in RTL
    // Left bubble: separated by dark wall x=104..108
    { bbox: [25, 65, 115, 85], text: "左气泡" }
  ];

  const regions = merger.mergeOcrBoxesToRegions(ocrBoxes, img, w, h);
  assert.equal(regions.length, 2, "Dark divider wall must keep left and right bubbles separate");

  // Right bubble comes first in manga RTL global reading order
  assert.equal(regions[0].orientation, "vertical");
  assert.equal(regions[0].boxCount, 2);
  assert.equal(regions[0].text, "第一列第二列");
  assert.equal(regions[1].text, "左气泡");
});

test("BubbleMerger merges horizontal stacked lines TTB into one region", () => {
  const w = 200;
  const h = 120;
  const img = makeRgba(w, h, 255, 255, 255);
  const ocrBoxes = [
    { bbox: [60, 30, 82, 160], text: "line two" },
    { bbox: [25, 30, 47, 160], text: "line one" }
  ];
  const regions = merger.mergeOcrBoxesToRegions(ocrBoxes, img, w, h);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].orientation, "horizontal");
  assert.equal(regions[0].text, "line one line two");
});

test("Inpainter builds Otsu+color-distance stroke mask clamped inside interiorMask and dispatches median vs Telea FMM", () => {
  const w = 64;
  const h = 48;

  // 1) Low-variance flat white speech bubble with dark stroke -> must choose fast `median`
  const flat = makeRgba(w, h, 252, 250, 246);
  fillRectRgba(flat, w, 20, 16, 44, 24, 20, 20, 20);
  // Dark outer bubble wall at border row/col excluded by interiorMask
  const interior = new Uint8Array(w * h);
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      interior[y * w + x] = 1;
    }
  }
  const resFlat = inpainter.smartInpaintRegion(flat, w, h, { interiorMask: interior, dilatePx: 2 });
  assert.equal(resFlat.method, "median");
  assert.ok(resFlat.paintedCount > 0);
  // Center erased stroke pixel must now match near-white median background
  const midOff = (20 * w + 32) * 4;
  assert.ok(flat[midOff] > 235 && flat[midOff + 1] > 235 && flat[midOff + 2] > 235);
  // Interior clamping ensures outer 3px wall is never marked
  assert.equal(resFlat.mask[0], 0);
  assert.equal(resFlat.mask[w + 1], 0);

  // 2) High-variance colorful gradient artwork with bright white text stroke -> must choose `telea`
  const grad = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      grad[o] = Math.round((x / (w - 1)) * 180);
      grad[o + 1] = Math.round((y / (h - 1)) * 160);
      grad[o + 2] = 60;
      grad[o + 3] = 255;
    }
  }
  // White stroke crossing gradient
  fillRectRgba(grad, w, 24, 20, 40, 26, 255, 255, 255);
  const resGrad = inpainter.smartInpaintRegion(grad, w, h, { dilatePx: 2, radius: 3 });
  assert.equal(resGrad.method, "telea");
  assert.ok(resGrad.paintedCount > 0);
  // Restored left/right endpoints should track horizontal red gradient smoothly (right > left)
  const leftR = grad[(23 * w + 26) * 4];
  const rightR = grad[(23 * w + 38) * 4];
  assert.ok(rightR > leftR + 8, `Expected Telea to preserve horizontal gradient: leftR=${leftR}, rightR=${rightR}`);
});

test("BubbleFitter ray-casting recovers ellipse interior, rejects pointer tail, expands for VI, and keeps 8-12% padding", () => {
  const w = 240;
  const h = 200;
  // Dark background outside bubble
  const img = makeRgba(w, h, 20, 20, 20);
  const cx = 120;
  const cy = 90;
  const rx = 70;
  const ry = 48;
  // Draw white ellipse interior
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const norm = ((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry);
      if (norm <= 1) {
        const o = (y * w + x) * 4;
        img[o] = 255;
        img[o + 1] = 255;
        img[o + 2] = 255;
      }
    }
  }
  // Add long sharp downward pointer tail (must be rejected by local-median + MAD filter!)
  for (let y = cy + ry - 5; y < 185; y++) {
    const halfTail = Math.max(2, Math.round(10 * (1 - (y - (cy + ry - 5)) / 55)));
    fillRectRgba(img, w, cx - halfTail, y, cx + halfTail, y + 1, 255, 255, 255);
  }
  // Put fake dark text core inside bubble center
  fillRectRgba(img, w, cx - 22, cy - 16, cx + 22, cy + 16, 25, 25, 25);

  const fit = fitter.fitBubbleContourRayCast(img, w, h, [cy - 18, cx - 24, cy + 18, cx + 24], {
    numRays: 36,
    paddingRatio: 0.1,
    expandXRatio: 0.08
  });

  assert.equal(fit.contour.length, 36);
  assert.ok(fit.paddingRatio >= 0.08 && fit.paddingRatio <= 0.12);
  // Tail rejection keeps bottom boundary well above tip y=185
  assert.ok(fit.bounds.maxY < 155, `Expected pointer tail to be rejected, got maxY=${fit.bounds.maxY}`);
  // Horizontal span should be wide and safe inside ellipse
  assert.ok(fit.bounds.width > 95 && fit.bounds.width <= rx * 2);
});

test("Typesetter performs DP elliptical/diamond Vietnamese wrapping without mid-word splits + contrast rescue stroke", () => {
  const ellipse = typesetter.generateShapeContour("ellipse", 180, 120);
  const measure = (s: string, fs: number) => s.length * fs * 0.56;
  const text = "Không thể nào! Ngươi thực sự đã đột phá cảnh giới rồi sao?";
  const layout = typesetter.layoutContourAwareVietnamese(ellipse, text, measure, {
    minFont: 9,
    maxFont: 28,
    linePitch: 1.2
  });

  assert.equal(layout.overflowed, false);
  assert.ok(layout.fontSize >= 10, `Expected readable binary-searched fontSize, got ${layout.fontSize}`);
  assert.ok(layout.lines.length >= 2);
  // Rejoined text matches original words exactly (ZERO mid-word splitting!)
  assert.equal(layout.lines.map((l: any) => l.text).join(" "), text);

  // Verify diamond shape keeps outer lines narrower than middle line when 3+ lines
  const diamond = typesetter.generateShapeContour("diamond", 180, 160);
  const dLayout = typesetter.layoutContourAwareVietnamese(diamond, "Một hai ba bốn năm sáu bảy tám chín mười", measure, {
    minFont: 9,
    maxFont: 24
  });
  assert.equal(dLayout.lines.map((l: any) => l.text).join(" "), "Một hai ba bốn năm sáu bảy tám chín mười");
  if (dLayout.lines.length >= 3) {
    const midSlot = dLayout.lines[Math.floor(dLayout.lines.length / 2)].maxWidth;
    assert.ok(dLayout.lines[0].maxWidth < midSlot, "Top line chord on diamond should be narrower than middle");
  }

  // Contrast-adaptive rescue stroke on artwork without white bubble
  const rescue = typesetter.computeContrastRescueStroke("#ffffff", null, 20, { onArtwork: true });
  assert.equal(rescue.enabled, true);
  assert.equal(rescue.lineJoin, "round");
  assert.equal(rescue.strokeColor, "#0b0f17");
  assert.ok(rescue.lineWidth >= 3.0 && rescue.lineWidth <= 4.2, `Expected ~0.18*20=3.6, got ${rescue.lineWidth}`);

  // DPR canvas rendering mock verification
  const calls: string[] = [];
  const mockCtx = {
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    scale: (sx: number, sy: number) => calls.push(`scale:${sx},${sy}`),
    strokeText: (t: string) => calls.push(`stroke:${t}`),
    fillText: (t: string) => calls.push(`fill:${t}`),
    font: "",
    textAlign: "",
    textBaseline: "",
    lineJoin: "",
    miterLimit: 0,
    strokeStyle: "",
    lineWidth: 0,
    fillStyle: ""
  };
  typesetter.renderTypesetOnCanvas(mockCtx, layout, { dpr: 2, fillColor: "#ffffff", onArtwork: true });
  assert.ok(calls.includes("scale:2,2"));
  assert.ok(calls.some((c) => c.startsWith("stroke:")));
  assert.ok(calls.some((c) => c.startsWith("fill:")));
  assert.equal(mockCtx.lineJoin, "round");
});

test("Performance: full CV merge + inpaint + ray-cast fit + DP typeset runs well under 150ms per image", () => {
  const w = 320;
  const h = 240;
  const img = makeRgba(w, h, 255, 255, 255);
  fillRectRgba(img, w, 158, 10, 162, 230, 12, 12, 12); // dividing border
  fillRectRgba(img, w, 30, 40, 120, 110, 20, 20, 20);  // ink block left
  fillRectRgba(img, w, 200, 40, 290, 110, 20, 20, 20); // ink block right

  const boxes = [
    { bbox: [40, 200, 110, 230], text: "你好" },
    { bbox: [40, 240, 110, 270], text: "世界" },
    { bbox: [40, 40, 110, 70], text: "再见" }
  ];

  const t0 = performance.now();
  const regions = merger.mergeOcrBoxesToRegions(boxes, img, w, h);
  for (const reg of regions) {
    const fit = fitter.fitBubbleContourRayCast(img, w, h, reg.bbox, { numRays: 36, paddingRatio: 0.1 });
    typesetter.layoutContourAwareVietnamese(fit.contour, "Xin chào thế giới truyện tranh Việt Nam!", (s: string, fs: number) => s.length * fs * 0.54, {
      minFont: 8,
      maxFont: 28
    });
  }
  const patch = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    patch[i * 4] = (i % 64) * 3;
    patch[i * 4 + 1] = Math.floor(i / 64) * 3;
    patch[i * 4 + 2] = 80;
    patch[i * 4 + 3] = 255;
  }
  fillRectRgba(patch, 64, 20, 24, 44, 34, 255, 255, 255);
  inpainter.smartInpaintRegion(patch, 64, 64, { dilatePx: 2, radius: 3 });

  const elapsed = performance.now() - t0;
  console.log(`[Benchmark] Full CV + Ray-cast + Telea/Median + DP Typeset pipeline: ${elapsed.toFixed(1)}ms`);
  assert.ok(elapsed < 150, `Pipeline exceeded 150ms budget: ${elapsed.toFixed(1)}ms`);
});

test("Typesetter evaluateSharedBubbleRollback protects readability when Voronoi cell is too small", () => {
  const fullBubble = typesetter.generateShapeContour("ellipse", 180, 120);
  const tinyClipped = typesetter.generateShapeContour("ellipse", 62, 54);
  const roomyClipped = typesetter.generateShapeContour("ellipse", 156, 112);
  const text = "Ngươi thật sự nghĩ rằng mình có thể thoát khỏi nơi này sao?";
  const measure = (s: string, fs: number) => s.length * fs * 0.56;

  const badCheck = typesetter.evaluateSharedBubbleRollback(fullBubble, tinyClipped, text, measure, {
    minSharedFontRatio: 0.85,
    minReadableFont: 10.5
  });
  assert.equal(badCheck.rolledBack, true, "Tiny clipped cell must roll back to full chamber");
  assert.equal(badCheck.poly, fullBubble);

  const degenerateCheck = typesetter.evaluateSharedBubbleRollback(fullBubble, [], text, measure);
  assert.equal(degenerateCheck.rolledBack, true);
  assert.equal(degenerateCheck.reason, "degenerate-cell");

  const goodCheck = typesetter.evaluateSharedBubbleRollback(fullBubble, roomyClipped, text, measure, {
    minSharedFontRatio: 0.85,
    minReadableFont: 10.5
  });
  assert.equal(goodCheck.rolledBack, false, "Roomy Voronoi cell should keep its split polygon");
  assert.equal(goodCheck.poly, roomyClipped);
});

test("clusterOcrLinesToBubbles blocks cross-wall merges when BubbleMerger.hasDarkDividerWall is wired", () => {
  const mangaUtils = require("../../VietLensExtension/manga-utils.js");
  const w = 200;
  const h = 100;
  const img = makeRgba(w, h, 255, 255, 255);
  // Strong dark divider wall down x = 98..102 (normalized x = 490..510)
  fillRectRgba(img, w, 98, 5, 102, 95, 10, 10, 10);

  // Two side-by-side horizontal lines close enough to merge by geometry alone, normalized [0..1000]
  const lines = [
    { bbox: [300, 180, 520, 470], text: "你好啊", conf: 95 },
    { bbox: [300, 530, 520, 820], text: "世界呀", conf: 95 }
  ];

  // Without divider wall callback, free-text inline proximity may treat them differently; with callback it MUST stay 2 bubbles
  const separated = mangaUtils.clusterOcrLinesToBubbles(lines, [], "zh", {
    imageRgba: img,
    imgW: w,
    imgH: h,
    hasDarkDividerWallFn: merger.hasDarkDividerWall
  });
  assert.equal(separated.length, 2, "Dark divider wall must keep adjacent lines separate inside clusterOcrLinesToBubbles");
});

test("Inpainter adaptive fontHeight dilation scales stroke expansion between 2px and 5px without hardcoded dilatePx", () => {
  const w = 64;
  const h = 48;
  const smallPatch = makeRgba(w, h, 250, 250, 250);
  fillRectRgba(smallPatch, w, 26, 20, 38, 26, 20, 20, 20);
  const largePatch = makeRgba(w, h, 250, 250, 250);
  fillRectRgba(largePatch, w, 26, 20, 38, 26, 20, 20, 20);

  const resSmall = inpainter.smartInpaintRegion(smallPatch, w, h, { fontHeight: 14, radius: 3 });
  const resLarge = inpainter.smartInpaintRegion(largePatch, w, h, { fontHeight: 42, radius: 3 });

  assert.ok(
    resLarge.paintedCount > resSmall.paintedCount,
    `Larger fontHeight (${resLarge.paintedCount}) must dilate more pixels than small fontHeight (${resSmall.paintedCount})`
  );
});

test("Typesetter soft-breaks unbreakable oversized scream tokens safely in fallback path", () => {
  const narrow = typesetter.generateShapeContour("ellipse", 64, 56);
  const measure = (s: string, fs: number) => s.length * fs * 0.56;
  const scream = "KHÔNGGGGGGGGGGGGGG!!";
  const layout = typesetter.layoutContourAwareVietnamese(narrow, scream, measure, {
    minFont: 9,
    maxFont: 22
  });
  assert.ok(layout.lines.length >= 2, "Oversized unbreakable scream token should wrap across >= 2 lines");
  assert.ok(layout.lines[0].text.endsWith("-"), "Fallback split should insert a clean soft hyphen");
});
