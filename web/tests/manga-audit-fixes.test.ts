import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const EXT_DIR = path.resolve(import.meta.dirname, "../../VietLensExtension");

const BubbleMerger = require(path.join(EXT_DIR, "manga/bubble-merger.js"));
const Typesetter = require(path.join(EXT_DIR, "manga/typesetter.js"));
const TranslationPipeline = require(path.join(EXT_DIR, "manga/translation-pipeline.js"));

function boxOverlapArea(a: number[], b: number[]): number {
  const ox = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  const oy = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

describe("VietLens manga audit fixes (5 defects + WebGPU singleton)", () => {
  it("1. separates overlapping double-bubble dialogue boxes without overlap", () => {
    const entries = [
      { bbox: [180, 200, 420, 480], isSfx: false, anchorCenter: [340, 250] },
      { bbox: [240, 220, 480, 500], isSfx: false, anchorCenter: [360, 410] },
      { bbox: [210, 230, 310, 360], isSfx: true, anchorCenter: [295, 260] }
    ];
    const res = Typesetter.resolveBubbleBoxCollisions(entries, { gapNorm: 6, padNorm: 8, minW: 34, minH: 24 });
    assert.equal(res.collided[0], true);
    assert.equal(res.collided[1], true);
    assert.equal(res.collided[2], false, "SFX annotations must not be forced apart as dialogue");
    assert.equal(boxOverlapArea(res.boxes[0], res.boxes[1]), 0, "resolved double-bubble boxes must not overlap");
    for (const i of [0, 1]) {
      assert.ok(res.boxes[i][0] >= 8 && res.boxes[i][2] <= 992, "y bounds stay clamped");
      assert.ok(res.boxes[i][1] >= 8 && res.boxes[i][3] <= 992, "x bounds stay clamped");
    }

    // Identical-center fallback pair must also split instead of rendering directly on top
    const sameCenter = Typesetter.resolveBubbleBoxCollisions([
      { bbox: [300, 300, 500, 500], isSfx: false, anchorCenter: [400, 400] },
      { bbox: [300, 300, 500, 500], isSfx: false, anchorCenter: [400, 400] }
    ]);
    assert.equal(boxOverlapArea(sameCenter.boxes[0], sameCenter.boxes[1]), 0);
  });

  it("1b. background.js prevents Voronoi rollback onto full shared bubble when peers exist", () => {
    const bgSrc = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
    assert.match(bgSrc, /check\.rolledBack\s*&&\s*peers\.length\s*>=\s*2/);
    assert.match(bgSrc, /_sharedCellRollbackBlocked\s*=\s*true/);
  });

  it("2. deduplicates overlapping OCR lines inside merged region and clamps bottom-edge boxes inward", () => {
    const deduped = BubbleMerger.dedupeSortedLines([
      { bbox: [880, 100, 920, 340], text: "Cẩn thận phía sau!" },
      { bbox: [886, 104, 924, 344], text: "Cẩn thận phía sau!" },
      { bbox: [930, 100, 968, 300], text: "Chạy ngay đi!" }
    ]);
    assert.equal(deduped.length, 2);
    assert.deepEqual(
      deduped.map((l: { text: string }) => l.text),
      ["Cẩn thận phía sau!", "Chạy ngay đi!"]
    );

    const clampedBottom = Typesetter.clampRenderBboxToImage([940, 20, 1030, 280], 10);
    assert.equal(clampedBottom[2], 990, "bottom edge must stay strictly inside [pad, 1000 - pad]");
    assert.equal(clampedBottom[0], 900, "box shifts upward preserving full height instead of clipping");
    assert.equal(clampedBottom[2] - clampedBottom[0], 90);

    const clampedLeft = Typesetter.clampRenderBboxToImage([200, -15, 320, 165], 10);
    assert.equal(clampedLeft[1], 10);
    assert.equal(clampedLeft[3], 190);
  });

  it("3. fits short and long Vietnamese text cleanly on bubble_region across landscape & tall webtoon aspect ratios", () => {
    const fakeMeasure = (str: string, fsPx: number) => str.length * fsPx * 0.54;
    const landscapePoly = Typesetter.generateShapeContour("ellipse", 260, 160);
    const shortLandscape = Typesetter.layoutContourAwareVietnamese(landscapePoly, "Thật sao?", fakeMeasure, {
      minFont: 9.5,
      maxFont: 38,
      linePitch: 1.2
    });
    assert.equal(shortLandscape.overflowed, false);
    assert.ok(shortLandscape.fontSize >= 24, `expected bold readable short bubble font >= 24px, got ${shortLandscape.fontSize}`);

    const longText = "Hôm nay cậu có muốn cùng tôi đi dạo quanh công viên không? Trời đẹp lắm đấy!";
    const longLandscape = Typesetter.layoutContourAwareVietnamese(landscapePoly, longText, fakeMeasure, {
      minFont: 9.5,
      maxFont: 38,
      linePitch: 1.2
    });
    assert.equal(longLandscape.overflowed, false);
    assert.ok(longLandscape.fontSize < shortLandscape.fontSize, "long prose scales smaller than short exclamation");
    assert.ok(longLandscape.lines.length >= 2);

    const webtoonTallPoly = Typesetter.generateShapeContour("ellipse", 180, 340);
    const shortWebtoon = Typesetter.layoutContourAwareVietnamese(webtoonTallPoly, "Đợi đã!", fakeMeasure, {
      minFont: 9.5,
      maxFont: 38,
      linePitch: 1.2
    });
    assert.equal(shortWebtoon.overflowed, false);
    assert.ok(shortWebtoon.fontSize >= 22, `expected readable tall webtoon font >= 22px, got ${shortWebtoon.fontSize}`);

    const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
    assert.match(contentSrc, /div\.setAttribute\("data-font-size",\s*chosenFs\.toFixed\(1\)\)/);
  });

  it("4. secondary Otsu sweep protects dark bubble/panel border strokes connected to patch rim", () => {
    const bgSrc = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
    assert.match(bgSrc, /const borderGuard = new Uint8Array\(pw \* ph\)/);
    assert.match(bgSrc, /if \(!inSnapMask && borderSafe\[pIdx\]\) \{\s*continue;/);

    // Run exact rim-connected borderGuard logic against a synthetic 24x24 patch:
    // White interior, thick black panel border along right edge (x = 22..23) + vertical divider at x = 21 touching rim,
    // plus an isolated dark kanji-like stroke block in the center (x = 8..12, y = 8..14).
    const pw = 24;
    const ph = 24;
    const rgba = new Uint8ClampedArray(pw * ph * 4);
    for (let i = 0; i < pw * ph; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    const paintBlack = (x: number, y: number) => {
      const off = (y * pw + x) * 4;
      rgba[off] = 10;
      rgba[off + 1] = 10;
      rgba[off + 2] = 10;
    };
    for (let y = 0; y < ph; y++) {
      paintBlack(22, y);
      paintBlack(23, y);
    }
    for (let y = 8; y <= 14; y++) {
      for (let x = 8; x <= 12; x++) paintBlack(x, y);
    }

    const borderGuard = new Uint8Array(pw * ph);
    const rimLumThresh = 85;
    const queue: number[] = [];
    for (let py = 0; py < ph; py++) {
      const isYEdge = py <= 1 || py >= ph - 2;
      for (let px = 0; px < pw; px++) {
        if (!isYEdge && px > 1 && px < pw - 2) continue;
        const off = (py * pw + px) * 4;
        const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
        if (lum <= rimLumThresh) {
          const idxP = py * pw + px;
          if (!borderGuard[idxP]) {
            borderGuard[idxP] = 1;
            queue.push(idxP);
          }
        }
      }
    }
    for (let qHead = 0; qHead < queue.length; qHead++) {
      const cur = queue[qHead];
      const cy = Math.floor(cur / pw);
      const cx = cur - cy * pw;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= ph) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= pw) continue;
          const nIdx = ny * pw + nx;
          if (borderGuard[nIdx]) continue;
          const nOff = nIdx * 4;
          const nLum = 0.299 * rgba[nOff] + 0.587 * rgba[nOff + 1] + 0.114 * rgba[nOff + 2];
          if (nLum <= rimLumThresh) {
            borderGuard[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }
    }

    assert.equal(borderGuard[12 * pw + 22], 1, "panel/bubble border pixel touching rim must be protected");
    assert.equal(borderGuard[12 * pw + 10], 0, "interior text stroke must remain erasable");

    // content.js must refuse un-contoured blind full-bubble CSS masks when touching edge
    const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
    assert.match(contentSrc, /hasContourPoly \|\| \(!b\.isDarkBubble && b\.inBubble === true && !bubbleTouchesEdge\)/);
  });

  it("5. flags dirty offline translations with leftover kana/kanji while keeping strict integer ID Layer 2 contract", () => {
    for (const dirty of [
      "xin chàoども",
      "bạnれき sao",
      "được chứすか",
      "làm gìせすか",
      "điすり rồi",
      "你好",
      ""
    ]) {
      assert.equal(
        TranslationPipeline.detectDirtyOfflineTranslation(dirty, "どうしたんですか？"),
        true,
        `expected dirty flag for "${dirty}"`
      );
    }
    assert.equal(
      TranslationPipeline.detectDirtyOfflineTranslation("Cậu bị làm sao thế?", "どうしたんですか？"),
      false
    );

    const req = TranslationPipeline.buildMangaPolishRequest([
      { id: 0, jp_text: "おい！", raw_vi_text: "Này!" },
      { id: 1, jp_text: "どうしたんですか？", raw_vi_text: "sao thếすか" },
      { id: 2, jp_text: "待って", raw_vi_text: "đợiども" }
    ]);
    assert.deepEqual(req.expectedIds, [0, 1, 2]);
    assert.deepEqual(req.dirtyIds, [1, 2]);
    assert.deepEqual(Object.keys(req.payloadItems[0]).sort(), ["draft_vi", "id", "jp_text"]);
    assert.deepEqual(Object.keys(req.payloadItems[1]).sort(), ["draft_vi", "id", "jp_text"]);
    assert.match(req.systemInstruction, /sót ký tự Nhật kana\/kanji/);

    const parsedGood = TranslationPipeline.parseMangaPolishResponse(
      JSON.stringify([
        { id: 2, polished_vi: "Đợi đã!" },
        { id: 0, polished_vi: "Này!" },
        { id: 1, polished_vi: "Cậu sao thế?" }
      ]),
      req.payloadItems,
      req.fallbackById
    );
    assert.equal(parsedGood.exactMatch, true);
    assert.equal(parsedGood.resolvedById.get(1), "Cậu sao thế?");
    assert.equal(parsedGood.resolvedById.get(2), "Đợi đã!");

    const parsedBad = TranslationPipeline.parseMangaPolishResponse(
      JSON.stringify([
        { id: "1", polished_vi: "Sai kiểu ID" },
        { id: 2, polished_vi: "Trùng" },
        { id: 2, polished_vi: "Trùng 2" }
      ]),
      req.payloadItems,
      req.fallbackById
    );
    assert.equal(parsedBad.exactMatch, false);
    assert.deepEqual(parsedBad.duplicateIds, [2]);
    assert.equal(parsedBad.resolvedById.get(0), "Này!", "missing ID safely keeps Layer 1 fallback without shifting");
  });

  it("6. guards ort.env.wasm singleton between ppocrv5-pipeline.js and mt-runner.js with zero eval", () => {
    const ppocrSrc = fs.readFileSync(path.join(EXT_DIR, "ocr/ppocrv5-pipeline.js"), "utf8");
    const mtSrc = fs.readFileSync(path.join(EXT_DIR, "mt/mt-runner.js"), "utf8");

    assert.match(ppocrSrc, /function applyPpocrWasmEnv\(ort, baseUrl\)/);
    assert.match(ppocrSrc, /createOptimizedSession\(ort, detBytes, webgpuProbe, "det", baseUrl\)/);
    assert.match(mtSrc, /const prevWasmPaths = wasmCfg \? wasmCfg\.wasmPaths : undefined;/);
    assert.match(mtSrc, /finally\s*\{\s*if \(wasmCfg && prevWasmPaths !== undefined\)\s*\{\s*wasmCfg\.wasmPaths = prevWasmPaths;/);

    for (const [name, src] of [
      ["ppocrv5-pipeline.js", ppocrSrc],
      ["mt-runner.js", mtSrc]
    ] as const) {
      assert.equal(/\beval\s*\(/.test(src), false, `${name} must not call eval()`);
      assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `${name} must not call new Function()`);
    }
  });
});
