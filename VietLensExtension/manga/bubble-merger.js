/* VietLens Manga Pipeline — Spatial Bubble & Line Merging (Clean-Room Implementation)
 * Merges fragmented OCR bounding boxes belonging to the same speech bubble into a single
 * `MergedRegion`, verifying against dark-pixel divider walls on the original RGBA image so
 * adjacent bubbles never collapse together.
 *
 * Reading order:
 *   - Vertical CJK columns (`height > width * 1.5`): sorted Right-to-Left (RTL), then TTB.
 *   - Horizontal text lines: sorted Top-to-Bottom (TTB), then LTR.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensBubbleMerger = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /**
   * Detect orientation of a single bbox `[y1, x1, y2, x2]`.
   * Vertical CJK column rule: `height > width * 1.5`.
   */
  function detectBoxOrientation(bbox) {
    const h = Math.max(1, bbox[2] - bbox[0]);
    const w = Math.max(1, bbox[3] - bbox[1]);
    return h > w * 1.5 ? "vertical" : "horizontal";
  }

  function luminanceAt(rgba, idx) {
    const off = idx * 4;
    return 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
  }

  function toPixelBox(bbox, imgW, imgH, isNormalized) {
    if (!isNormalized) {
      return [
        Math.max(0, Math.min(imgH - 1, bbox[0])),
        Math.max(0, Math.min(imgW - 1, bbox[1])),
        Math.max(0, Math.min(imgH, bbox[2])),
        Math.max(0, Math.min(imgW, bbox[3]))
      ];
    }
    return [
      Math.max(0, Math.min(imgH - 1, (bbox[0] / 1000) * imgH)),
      Math.max(0, Math.min(imgW - 1, (bbox[1] / 1000) * imgW)),
      Math.max(0, Math.min(imgH, (bbox[2] / 1000) * imgH)),
      Math.max(0, Math.min(imgW, (bbox[3] / 1000) * imgW))
    ];
  }

  /**
   * Check whether a dark-pixel divider wall (speech bubble border / panel gutter) sits
   * in the gap separating `boxA` and `boxB` inside `rgba` (`imgW x imgH`).
   * Scans the gap perpendicular to the separation axis; returns true if a continuous
   * dark column/row crosses >= `wallRatio` of the overlapping span (or straight centroid ray).
   */
  function hasDarkDividerWall(rgba, imgW, imgH, boxA, boxB, options) {
    if (!rgba || !imgW || !imgH) return false;
    const opts = options || {};
    const darkThresh = opts.darkThreshold != null ? Number(opts.darkThreshold) : 90;
    const wallRatio = opts.wallRatio != null ? Number(opts.wallRatio) : 0.55;
    const isNormalized = Boolean(opts.normalized);

    const a = toPixelBox(boxA, imgW, imgH, isNormalized);
    const b = toPixelBox(boxB, imgW, imgH, isNormalized);

    // Check centroid-to-centroid straight line sample first (handles diagonal & narrow gaps)
    const acx = (a[1] + a[3]) * 0.5;
    const acy = (a[0] + a[2]) * 0.5;
    const bcx = (b[1] + b[3]) * 0.5;
    const bcy = (b[0] + b[2]) * 0.5;

    const hGapLeft = Math.min(a[3], b[3]);
    const hGapRight = Math.max(a[1], b[1]);
    const vOverlapTop = Math.max(a[0], b[0]);
    const vOverlapBot = Math.min(a[2], b[2]);

    // Case 1: Horizontally separated boxes (side-by-side columns or adjacent bubbles)
    if (hGapRight > hGapLeft + 1 && vOverlapBot > vOverlapTop + 2) {
      const y0 = Math.max(0, Math.floor(vOverlapTop));
      const y1 = Math.min(imgH - 1, Math.ceil(vOverlapBot));
      const spanH = Math.max(1, y1 - y0 + 1);
      const xStart = Math.max(0, Math.floor(hGapLeft));
      const xEnd = Math.min(imgW - 1, Math.ceil(hGapRight));
      for (let x = xStart; x <= xEnd; x++) {
        let darkCount = 0;
        for (let y = y0; y <= y1; y++) {
          if (luminanceAt(rgba, y * imgW + x) <= darkThresh) {
            darkCount++;
          }
        }
        if (darkCount / spanH >= wallRatio) {
          return true;
        }
      }
    }

    const vGapTop = Math.min(a[2], b[2]);
    const vGapBot = Math.max(a[0], b[0]);
    const hOverlapLeft = Math.max(a[1], b[1]);
    const hOverlapRight = Math.min(a[3], b[3]);

    // Case 2: Vertically separated boxes (stacked horizontal lines or stacked bubbles)
    if (vGapBot > vGapTop + 1 && hOverlapRight > hOverlapLeft + 2) {
      const x0 = Math.max(0, Math.floor(hOverlapLeft));
      const x1 = Math.min(imgW - 1, Math.ceil(hOverlapRight));
      const spanW = Math.max(1, x1 - x0 + 1);
      const yStart = Math.max(0, Math.floor(vGapTop));
      const yEnd = Math.min(imgH - 1, Math.ceil(vGapBot));
      for (let y = yStart; y <= yEnd; y++) {
        const row = y * imgW;
        let darkCount = 0;
        for (let x = x0; x <= x1; x++) {
          if (luminanceAt(rgba, row + x) <= darkThresh) {
            darkCount++;
          }
        }
        if (darkCount / spanW >= wallRatio) {
          return true;
        }
      }
    }

    // Case 3: Diagonal or narrow-gap ray check between facing edges using Bresenham step
    const dx = bcx - acx;
    const dy = bcy - acy;
    const dist = Math.hypot(dx, dy);
    if (dist > 2) {
      const steps = Math.ceil(dist);
      let darkRun = 0;
      let maxDarkRun = 0;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = Math.max(0, Math.min(imgW - 1, Math.round(acx + dx * t)));
        const py = Math.max(0, Math.min(imgH - 1, Math.round(acy + dy * t)));
        // Only count pixels strictly outside BOTH box interiors so text glyphs don't false-trigger
        const insideA = px >= a[1] && px <= a[3] && py >= a[0] && py <= a[2];
        const insideB = px >= b[1] && px <= b[3] && py >= b[0] && py <= b[2];
        if (insideA || insideB) {
          darkRun = 0;
          continue;
        }
        if (luminanceAt(rgba, py * imgW + px) <= darkThresh) {
          darkRun++;
          if (darkRun > maxDarkRun) maxDarkRun = darkRun;
        } else {
          darkRun = 0;
        }
      }
      // Two adjacent bubbles with touching borders yield a >= 2px dark barrier along the gap ray
      const minWallPx = opts.minRayWallPx != null ? Number(opts.minRayWallPx) : 2;
      if (maxDarkRun >= minWallPx && (hGapRight > hGapLeft + 1 || vGapBot > vGapTop + 1)) {
        // Confirm at least one parallel probe also hits dark ink (guards against random thin speedline)
        const nx = -dy / dist;
        const ny = dx / dist;
        let confirmHits = 0;
        for (const offset of [-3, 3]) {
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const px = Math.max(0, Math.min(imgW - 1, Math.round(acx + dx * t + nx * offset)));
            const py = Math.max(0, Math.min(imgH - 1, Math.round(acy + dy * t + ny * offset)));
            const insideA = px >= a[1] && px <= a[3] && py >= a[0] && py <= a[2];
            const insideB = px >= b[1] && px <= b[3] && py >= b[0] && py <= b[2];
            if (insideA || insideB) continue;
            if (luminanceAt(rgba, py * imgW + px) <= darkThresh) {
              confirmHits++;
              break;
            }
          }
        }
        if (confirmHits >= 1) return true;
      }
    }

    return false;
  }

  function boxesShouldMerge(itemA, itemB, rgba, imgW, imgH, opts) {
    const a = itemA.bbox;
    const b = itemB.bbox;
    const aH = Math.max(1, a[2] - a[0]);
    const aW = Math.max(1, a[3] - a[1]);
    const bH = Math.max(1, b[2] - b[0]);
    const bW = Math.max(1, b[3] - b[1]);

    const hGap = Math.max(0, Math.max(a[1] - b[3], b[1] - a[3]));
    const vGap = Math.max(0, Math.max(a[0] - b[2], b[0] - a[2]));
    const hOverlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    const vOverlap = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);

    const isVert = itemA.orientation === "vertical" || itemB.orientation === "vertical";
    // Require compatible orientation unless one box is a tiny single-character glyph/punctuation
    const aShort = aH < aW * 1.35 && aW < aH * 1.35;
    const bShort = bH < bW * 1.35 && bW < bH * 1.35;
    if (itemA.orientation !== itemB.orientation && !aShort && !bShort) {
      return false;
    }

    let closeEnough = false;
    if (isVert) {
      const avgW = (aW + bW) * 0.5;
      const minH = Math.min(aH, bH);
      const maxHorizGap = opts.maxVertColGap != null ? opts.maxVertColGap : Math.max(avgW * 1.25, 16);
      const maxVertGap = opts.maxVertJoinGap != null ? opts.maxVertJoinGap : Math.max(minH * 0.35, 12);
      // Side-by-side vertical columns in the same speech bubble
      if (vOverlap > minH * 0.35 && hGap <= maxHorizGap) {
        closeEnough = true;
      } else if (hOverlap > Math.min(aW, bW) * 0.45 && vGap <= maxVertGap) {
        // Broken column split vertically
        closeEnough = true;
      }
    } else {
      const avgH = (aH + bH) * 0.5;
      const minW = Math.min(aW, bW);
      const maxLineGap = opts.maxHorizLineGap != null ? opts.maxHorizLineGap : Math.max(avgH * 0.95, 14);
      const maxWordGap = opts.maxHorizWordGap != null ? opts.maxHorizWordGap : Math.max(avgH * 1.1, 16);
      // Stacked horizontal lines in the same speech bubble
      if (hOverlap > minW * 0.3 && vGap <= maxLineGap) {
        closeEnough = true;
      } else if (vOverlap > Math.min(aH, bH) * 0.45 && hGap <= maxWordGap) {
        // Adjacent fragments on the same horizontal row
        closeEnough = true;
      }
    }

    if (!closeEnough) return false;

    // Never merge across a dark-pixel bubble border or panel gutter
    if (rgba && imgW > 0 && imgH > 0) {
      if (hasDarkDividerWall(rgba, imgW, imgH, a, b, opts)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Sort OCR lines inside a merged region strictly according to reading direction:
   *   - Vertical CJK: Right-to-Left (column center X descending), then Top-to-Bottom.
   *   - Horizontal: Top-to-Bottom (line center Y ascending), then Left-to-Right.
   */
  function sortLinesInRegion(lines, orientation) {
    const out = lines.slice();
    if (orientation === "vertical") {
      out.sort((a, b) => {
        const aW = Math.max(1, a.bbox[3] - a.bbox[1]);
        const bW = Math.max(1, b.bbox[3] - b.bbox[1]);
        const colTol = Math.min(aW, bW) * 0.55;
        const acx = (a.bbox[1] + a.bbox[3]) * 0.5;
        const bcx = (b.bbox[1] + b.bbox[3]) * 0.5;
        if (Math.abs(acx - bcx) <= colTol) {
          return a.bbox[0] - b.bbox[0];
        }
        return bcx - acx; // RTL
      });
    } else {
      out.sort((a, b) => {
        const aH = Math.max(1, a.bbox[2] - a.bbox[0]);
        const bH = Math.max(1, b.bbox[2] - b.bbox[0]);
        const rowTol = Math.min(aH, bH) * 0.55;
        const acy = (a.bbox[0] + a.bbox[2]) * 0.5;
        const bcy = (b.bbox[0] + b.bbox[2]) * 0.5;
        if (Math.abs(acy - bcy) <= rowTol) {
          return a.bbox[1] - b.bbox[1];
        }
        return acy - bcy; // TTB
      });
    }
    return out;
  }

  /**
   * Merge fragmented OCR boxes into `MergedRegion[]`.
   * @param {Array<{bbox:number[], text:string, confidence?:number}>} ocrBoxes
   * @param {Uint8ClampedArray|null} imageRgba
   * @param {number} imgW
   * @param {number} imgH
   * @param {object} [options]
   * @returns {Array<object>} MergedRegion[]
   */
  function mergeOcrBoxesToRegions(ocrBoxes, imageRgba, imgW, imgH, options) {
    if (!Array.isArray(ocrBoxes) || ocrBoxes.length === 0) return [];
    const opts = options || {};

    const items = [];
    for (let i = 0; i < ocrBoxes.length; i++) {
      const b = ocrBoxes[i];
      if (!b || !Array.isArray(b.bbox) || b.bbox.length < 4) continue;
      const text = String(b.text || "").trim();
      if (!text) continue;
      const bbox = [Number(b.bbox[0]), Number(b.bbox[1]), Number(b.bbox[2]), Number(b.bbox[3])];
      if (bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) continue;
      items.push({
        bbox,
        text,
        confidence: b.confidence != null ? Number(b.confidence) : 1,
        orientation: detectBoxOrientation(bbox)
      });
    }
    if (items.length === 0) return [];

    // Union-Find clustering
    const n = items.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (boxesShouldMerge(items[i], items[j], imageRgba, imgW, imgH, opts)) {
          union(i, j);
        }
      }
    }

    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let g = groups.get(r);
      if (!g) {
        g = [];
        groups.set(r, g);
      }
      g.push(items[i]);
    }

    const regions = [];
    for (const group of groups.values()) {
      let vertVotes = 0;
      let y1 = Infinity, x1 = Infinity, y2 = -Infinity, x2 = -Infinity;
      for (let i = 0; i < group.length; i++) {
        const it = group[i];
        if (it.orientation === "vertical") vertVotes++;
        if (it.bbox[0] < y1) y1 = it.bbox[0];
        if (it.bbox[1] < x1) x1 = it.bbox[1];
        if (it.bbox[2] > y2) y2 = it.bbox[2];
        if (it.bbox[3] > x2) x2 = it.bbox[3];
      }
      const orientation = vertVotes * 2 > group.length ? "vertical" : "horizontal";
      const sortedLines = dedupeSortedLines(sortLinesInRegion(group, orientation));
      const joiner = orientation === "vertical" ? "" : " ";
      const text = sortedLines.map((l) => l.text).join(joiner).replace(/\s{2,}/g, " ").trim();

      regions.push({
        bbox: [y1, x1, y2, x2],
        center: { x: (x1 + x2) * 0.5, y: (y1 + y2) * 0.5 },
        orientation,
        lines: sortedLines,
        boxCount: sortedLines.length,
        text
      });
    }

    // Global reading order across bubbles: RTL for vertical manga pages, TTB for horizontal/webtoon
    const allVert = regions.filter((r) => r.orientation === "vertical").length * 2 >= regions.length;
    regions.sort((a, b) => {
      if (allVert) {
        const rowBucketA = Math.floor(a.center.y / 120);
        const rowBucketB = Math.floor(b.center.y / 120);
        if (rowBucketA !== rowBucketB) return rowBucketA - rowBucketB;
        return b.center.x - a.center.x; // RTL within manga tier
      }
      const rowTol = 24;
      if (Math.abs(a.center.y - b.center.y) <= rowTol) return a.center.x - b.center.x;
      return a.center.y - b.center.y;
    });

    return regions.map((r, idx) => ({
      id: `region-${idx + 1}`,
      readingOrder: idx + 1,
      ...r
    }));
  }

  function computeNormBoxOverlap(a, b) {
    const ix1 = Math.max(a[1], b[1]);
    const iy1 = Math.max(a[0], b[0]);
    const ix2 = Math.min(a[3], b[3]);
    const iy2 = Math.min(a[2], b[2]);
    if (ix2 <= ix1 || iy2 <= iy1) return { iou: 0, containment: 0 };
    const inter = (ix2 - ix1) * (iy2 - iy1);
    const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
    const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
    return {
      iou: inter / Math.max(1, areaA + areaB - inter),
      containment: inter / Math.min(areaA, areaB)
    };
  }

  /**
   * Remove duplicate/overlapping OCR lines inside the same merged region
   * (e.g., when tile-overlap or duplicate detector passes emit the same line twice).
   */
  function dedupeSortedLines(lines) {
    if (!Array.isArray(lines) || lines.length <= 1) return Array.isArray(lines) ? lines.slice() : [];
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
      const cur = lines[i];
      if (!cur) continue;
      const curTxt = String(cur.text || "").replace(/\s+/g, " ").trim().toLowerCase();
      const curBox = Array.isArray(cur.bbox) && cur.bbox.length >= 4 ? cur.bbox : null;
      let isDup = false;
      for (let j = 0; j < kept.length; j++) {
        const prev = kept[j];
        const prevTxt = String(prev.text || "").replace(/\s+/g, " ").trim().toLowerCase();
        if (!curTxt || curTxt !== prevTxt) continue;
        const prevBox = Array.isArray(prev.bbox) && prev.bbox.length >= 4 ? prev.bbox : null;
        if (!curBox || !prevBox) continue;
        const ov = computeNormBoxOverlap(curBox, prevBox);
        const adjacentSameText =
          j === kept.length - 1 &&
          Math.abs((curBox[0] + curBox[2]) * 0.5 - (prevBox[0] + prevBox[2]) * 0.5) <
            Math.max(18, (prevBox[2] - prevBox[0]) * 1.4) &&
          Math.abs((curBox[1] + curBox[3]) * 0.5 - (prevBox[1] + prevBox[3]) * 0.5) <
            Math.max(18, (prevBox[3] - prevBox[1]) * 1.4);
        if (ov.iou >= 0.35 || ov.containment >= 0.65 || adjacentSameText) {
          isDup = true;
          break;
        }
      }
      if (!isDup) kept.push(cur);
    }
    return kept;
  }

  return {
    detectBoxOrientation,
    hasDarkDividerWall,
    sortLinesInRegion,
    dedupeSortedLines,
    mergeOcrBoxesToRegions
  };
});
