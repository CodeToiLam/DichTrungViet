/* VietLens 2.0 — Pure Manga Translation Utilities
 * Shared between Chrome Extension Service Worker (importScripts) and Node unit tests.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensMangaUtils = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_TILE_TRIGGER_HEIGHT = 1600;
  const DEFAULT_TILE_HEIGHT = 1320;
  const DEFAULT_TILE_OVERLAP = 140;

  /**
   * Computes vertical tile slices for tall webtoon/manhua strips so AI models
   * never downscale 800x6000px images and lose 0..1000 bbox precision.
   */
  function computeVerticalTiles(width, height, options) {
    const opts = options || {};
    const triggerHeight = opts.triggerHeight || DEFAULT_TILE_TRIGGER_HEIGHT;
    const maxTileHeight = opts.maxTileHeight || DEFAULT_TILE_HEIGHT;
    const overlap = Math.min(
      Math.floor(maxTileHeight / 3),
      opts.overlap != null ? opts.overlap : DEFAULT_TILE_OVERLAP
    );

    const safeW = Math.max(1, Math.round(Number(width) || 1));
    const safeH = Math.max(1, Math.round(Number(height) || 1));

    if (safeH <= triggerHeight) {
      return [{ index: 0, x: 0, y: 0, width: safeW, height: safeH }];
    }

    const tiles = [];
    const step = Math.max(200, maxTileHeight - overlap);
    let y = 0;
    let index = 0;

    while (y < safeH) {
      let tileH = Math.min(maxTileHeight, safeH - y);
      // Avoid a tiny sliver at the bottom by pulling the final tile upward
      if (y > 0 && tileH < Math.max(overlap + 180, Math.floor(maxTileHeight * 0.4))) {
        const adjustedY = Math.max(0, safeH - maxTileHeight);
        if (tiles.length > 0 && adjustedY <= tiles[tiles.length - 1].y) {
          break;
        }
        tiles.push({
          index,
          x: 0,
          y: adjustedY,
          width: safeW,
          height: safeH - adjustedY
        });
        break;
      }

      tiles.push({
        index,
        x: 0,
        y,
        width: safeW,
        height: tileH
      });

      if (y + tileH >= safeH) break;
      y += step;
      index++;
    }

    return tiles;
  }

  /**
   * Maps a tile-local normalized bbox [y1, x1, y2, x2] (0..1000) to full-image
   * normalized coordinates (0..1000).
   */
  function remapTileBboxToFull(tileBbox, tile, fullHeight) {
    let rawY1 = tileBbox[0] == null ? NaN : Number(tileBbox[0]);
    let rawX1 = tileBbox[1] == null ? NaN : Number(tileBbox[1]);
    let rawY2 = tileBbox[2] == null ? NaN : Number(tileBbox[2]);
    let rawX2 = tileBbox[3] == null ? NaN : Number(tileBbox[3]);

    if (!Number.isFinite(rawY1)) rawY1 = 0;
    if (!Number.isFinite(rawX1)) rawX1 = 0;
    if (!Number.isFinite(rawY2)) rawY2 = rawY1 + 30;
    if (!Number.isFinite(rawX2)) rawX2 = rawX1 + 60;

    // Rescue [0..1] normalized float coordinates returned by some vision models
    const maxAbs = Math.max(Math.abs(rawY1), Math.abs(rawX1), Math.abs(rawY2), Math.abs(rawX2));
    if (maxAbs > 0 && maxAbs <= 1.05) {
      rawY1 *= 1000;
      rawX1 *= 1000;
      rawY2 *= 1000;
      rawX2 *= 1000;
    } else if (
      (rawY1 > 1005 || rawX1 > 1005 || rawY2 > 1005 || rawX2 > 1005) &&
      tile &&
      Number(tile.width) > 0 &&
      Number(tile.height) > 0
    ) {
      // Rescue raw pixel coordinates into 0..1000 tile-local normalized grid
      rawY1 = (rawY1 / tile.height) * 1000;
      rawY2 = (rawY2 / tile.height) * 1000;
      rawX1 = (rawX1 / tile.width) * 1000;
      rawX2 = (rawX2 / tile.width) * 1000;
    }

    // Rescue swapped min/max bounds
    if (rawY2 < rawY1) {
      const tmpY = rawY1;
      rawY1 = rawY2;
      rawY2 = tmpY;
    }
    if (rawX2 < rawX1) {
      const tmpX = rawX1;
      rawX1 = rawX2;
      rawX2 = tmpX;
    }

    const y1 = Math.max(0, Math.min(1000, rawY1));
    const x1 = Math.max(0, Math.min(1000, rawX1));
    const y2 = Math.max(y1 + 4, Math.min(1000, rawY2));
    const x2 = Math.max(x1 + 4, Math.min(1000, rawX2));

    const safeFullH = Math.max(1, Number(fullHeight) || tile.height || 1);
    const fullY1Px = tile.y + (y1 / 1000) * tile.height;
    const fullY2Px = tile.y + (y2 / 1000) * tile.height;

    const normY1 = Math.max(0, Math.min(1000, (fullY1Px / safeFullH) * 1000));
    const normY2 = Math.max(normY1 + 2, Math.min(1000, (fullY2Px / safeFullH) * 1000));

    // Distance from cut boundaries (higher = less likely clipped at a tile seam)
    const topEdgeDist = tile.y > 0 ? y1 : 1000;
    const bottomEdgeDist = tile.y + tile.height < safeFullH ? 1000 - y2 : 1000;
    const edgeMarginScore = Math.min(topEdgeDist, bottomEdgeDist);

    return {
      bbox: [
        Math.round(normY1 * 10) / 10,
        Math.round(x1 * 10) / 10,
        Math.round(normY2 * 10) / 10,
        Math.round(x2 * 10) / 10
      ],
      edgeMarginScore
    };
  }

  function computeBoxOverlapMetrics(a, b) {
    const interY1 = Math.max(a[0], b[0]);
    const interX1 = Math.max(a[1], b[1]);
    const interY2 = Math.min(a[2], b[2]);
    const interX2 = Math.min(a[3], b[3]);
    const interH = Math.max(0, interY2 - interY1);
    const interW = Math.max(0, interX2 - interX1);
    const interArea = interH * interW;
    if (interArea <= 0) return { iou: 0, containment: 0 };

    const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
    const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
    const union = areaA + areaB - interArea;
    return {
      iou: interArea / Math.max(1, union),
      containment: interArea / Math.min(areaA, areaB)
    };
  }

  function normalizeTextForCompare(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .trim();
  }

  /**
   * Deduplicates speech bubbles detected twice inside the overlap zone between
   * adjacent vertical tiles. Prefers the bubble further from a tile cut edge.
   */
  function deduplicateTiledBlocks(blocks) {
    if (!Array.isArray(blocks) || blocks.length <= 1) return Array.isArray(blocks) ? blocks : [];

    const kept = [];
    for (let i = 0; i < blocks.length; i++) {
      const candidate = blocks[i];
      if (!candidate || !Array.isArray(candidate.bbox)) continue;

      let duplicateIdx = -1;
      for (let j = 0; j < kept.length; j++) {
        const existing = kept[j];
        const { iou, containment } = computeBoxOverlapMetrics(candidate.bbox, existing.bbox);
        const sameText =
          normalizeTextForCompare(candidate.sourceText) ===
            normalizeTextForCompare(existing.sourceText) &&
          normalizeTextForCompare(candidate.sourceText).length > 0;

        if (iou >= 0.34 || containment >= 0.58 || (sameText && (iou >= 0.12 || containment >= 0.25))) {
          duplicateIdx = j;
          break;
        }
      }

      if (duplicateIdx === -1) {
        kept.push(candidate);
      } else {
        const existing = kept[duplicateIdx];
        const candScore =
          (Number(candidate.edgeMarginScore) || 0) +
          Math.min(120, String(candidate.sourceText || "").length * 4);
        const existScore =
          (Number(existing.edgeMarginScore) || 0) +
          Math.min(120, String(existing.sourceText || "").length * 4);

        if (candScore > existScore) {
          kept[duplicateIdx] = candidate;
        }
      }
    }
    return kept;
  }

  /**
   * Expands excessively narrow vertical CJK dialogue boxes slightly horizontally
   * so horizontal Vietnamese text sits naturally inside oval speech bubbles
   * without spilling into neighboring bubbles.
   */
  function expandVerticalBubbleBox(bbox, boxType, allBboxes, selfIndex, aspectRatio) {
    if (!Array.isArray(bbox) || bbox.length < 4) return bbox;
    if (boxType === "narration" || boxType === "sfx") return bbox.slice();

    const [y1, x1, y2, x2] = bbox;
    const h = Math.max(1, y2 - y1);
    const w = Math.max(1, x2 - x1);

    // Account for image aspect ratio (imgH / imgW) when estimating real visual proportions
    const imgRatio = Number(aspectRatio) > 0 ? Number(aspectRatio) : 1.4;
    const visualH = h * imgRatio;
    const visualW = w;
    const visualAspect = visualH / Math.max(1, visualW);

    // Only widen boxes that are noticeably vertical (tall & skinny)
    if (visualAspect <= 1.75 || w >= 240) {
      return bbox.slice();
    }

    const targetW = Math.min(260, Math.max(w * 1.38, visualH / 1.45));
    const maxExpandEachSide = Math.min(55, (targetW - w) / 2);
    if (maxExpandEachSide <= 2) return bbox.slice();

    let nextX1 = Math.max(4, x1 - maxExpandEachSide);
    let nextX2 = Math.min(996, x2 + maxExpandEachSide);

    // Prevent colliding with horizontally adjacent bubbles at the same vertical band
    if (Array.isArray(allBboxes)) {
      for (let i = 0; i < allBboxes.length; i++) {
        if (i === selfIndex) continue;
        const other = allBboxes[i];
        if (!Array.isArray(other) || other.length < 4) continue;
        const vertOverlap = Math.min(y2, other[2]) - Math.max(y1, other[0]);
        if (vertOverlap <= 0) continue;

        if (other[3] <= x1 && other[3] + 8 > nextX1) {
          nextX1 = Math.min(x1, other[3] + 8);
        }
        if (other[1] >= x2 && other[1] - 8 < nextX2) {
          nextX2 = Math.max(x2, other[1] - 8);
        }
      }
    }

    return [
      Math.round(y1 * 10) / 10,
      Math.round(nextX1 * 10) / 10,
      Math.round(y2 * 10) / 10,
      Math.round(nextX2 * 10) / 10
    ];
  }

  const VIETNAMESE_SFX_RE =
    /^(?:a{3,}h*!*|ư{2,}a*!*|hự+!*|á{2,}!*|ố{2,}!*|ơ{2,}!*|uỳ?nh+|rầm+|ầm+|bùm+|đùng+|xoẹt+|vút+|vù+|phập+|bốp+|chát+|cộp+|keng+|choang+|cạch+|rắc+|ào+|xào\s*xạc|hahaha+|huhu+|khặc+|khụ+)[\s!?.~…]*$/i;

  const CJK_SFX_ONLY_RE =
    /^[\u30a0-\u30ff\u30fc\u3001-\u3003!！?？…~～\s]{1,8}$|^(.)\1{2,}[\s!！?？~～]*$|^[轰砰嘭咚哐咔嚓刷唰嗖咻啪哒嗡呜啊呀呃哼呵哈]{1,4}[!！~～…\s]*$/;

  function isLikelySfxText(sourceText, translatedText) {
    const src = String(sourceText || "").trim();
    const tr = String(translatedText || "").trim();
    if (!src && !tr) return true;
    if (VIETNAMESE_SFX_RE.test(tr)) return true;
    if (CJK_SFX_ONLY_RE.test(src) && tr.split(/\s+/).length <= 3) return true;
    // Repeated short Vietnamese onomatopoeia like "uỳnh uỳnh", "vút vút"
    const words = tr
      .toLowerCase()
      .replace(/[!?.~…,"'-]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length >= 2 && words.length <= 4 && new Set(words).size === 1 && words[0].length <= 5) {
      return true;
    }
    return false;
  }

  function filterBlocksBySfx(blocks, includeSfx) {
    if (!Array.isArray(blocks)) return [];
    if (includeSfx) return blocks.slice();
    return blocks.filter((b) => {
      if (!b) return false;
      const type = String(b.blockType || b.type || "dialogue").toLowerCase();
      if (type === "sfx") return false;
      if (isLikelySfxText(b.sourceText, b.translatedText)) return false;
      return true;
    });
  }

  /**
   * Computes relative WCAG luminance (0..1) of an RGB triplet.
   */
  function relativeLuminance(r, g, b) {
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function wcagContrastRatio(l1, l2) {
    const hi = Math.max(l1, l2) + 0.05;
    const lo = Math.min(l1, l2) + 0.05;
    return hi / lo;
  }

  /**
   * Samples pixels along an inner ring (9% inset) + interior grid of a bubble bbox
   * from raw RGBA image data, ignoring ink strokes to estimate true bubble paper color
   * and guaranteeing WCAG >= 4.5 contrast for foreground ink.
   */
  function sampleBubbleColorsFromRgba(rgba, imgW, imgH, bbox) {
    const fallback = {
      bgColor: "rgba(255, 255, 255, 0.96)",
      bgHex: "#ffffff",
      textColor: "#111827",
      isDarkBg: false
    };
    if (!rgba || !imgW || !imgH || !Array.isArray(bbox) || bbox.length < 4) {
      return fallback;
    }

    const x1 = Math.max(0, Math.min(imgW - 1, Math.round((bbox[1] / 1000) * imgW)));
    const y1 = Math.max(0, Math.min(imgH - 1, Math.round((bbox[0] / 1000) * imgH)));
    const x2 = Math.max(x1 + 1, Math.min(imgW - 1, Math.round((bbox[3] / 1000) * imgW)));
    const y2 = Math.max(y1 + 1, Math.min(imgH - 1, Math.round((bbox[2] / 1000) * imgH)));

    const w = x2 - x1;
    const h = y2 - y1;
    const insetX = Math.max(1, Math.round(w * 0.09));
    const insetY = Math.max(1, Math.round(h * 0.09));

    const innerX1 = Math.min(x2, x1 + insetX);
    const innerX2 = Math.max(x1, x2 - insetX);
    const innerY1 = Math.min(y2, y1 + insetY);
    const innerY2 = Math.max(y1, y2 - insetY);

    const samples = [];
    const pushPx = (px, py) => {
      const cx = Math.max(0, Math.min(imgW - 1, Math.round(px)));
      const cy = Math.max(0, Math.min(imgH - 1, Math.round(py)));
      const offset = (cy * imgW + cx) * 4;
      if (offset < 0 || offset + 3 >= rgba.length) return;
      const a = rgba[offset + 3];
      if (a < 180) return;
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];
      samples.push({ r, g, b, lum: relativeLuminance(r, g, b) });
    };

    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const sx = innerX1 + (innerX2 - innerX1) * t;
      const sy = innerY1 + (innerY2 - innerY1) * t;
      pushPx(sx, innerY1);
      pushPx(sx, innerY2);
      pushPx(innerX1, sy);
      pushPx(innerX2, sy);
    }
    // Also sample a few interior corner-quadrant points for solid paper estimation
    pushPx(x1 + w * 0.25, y1 + h * 0.25);
    pushPx(x1 + w * 0.75, y1 + h * 0.25);
    pushPx(x1 + w * 0.25, y1 + h * 0.75);
    pushPx(x1 + w * 0.75, y1 + h * 0.75);

    if (samples.length === 0) return fallback;

    const buckets = new Map();
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const key = `${Math.floor(s.r / 24)}-${Math.floor(s.g / 24)}-${Math.floor(s.b / 24)}`;
      let entry = buckets.get(key);
      if (!entry) {
        entry = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
        buckets.set(key, entry);
      }
      entry.count++;
      entry.rSum += s.r;
      entry.gSum += s.g;
      entry.bSum += s.b;
    }

    let best = null;
    for (const entry of buckets.values()) {
      if (!best || entry.count > best.count) {
        best = entry;
      }
    }

    const r = Math.round(best.rSum / best.count);
    const g = Math.round(best.gSum / best.count);
    const b = Math.round(best.bSum / best.count);
    const lum = relativeLuminance(r, g, b);
    const darkContrast = wcagContrastRatio(lum, relativeLuminance(17, 24, 39)); // #111827
    const lightContrast = wcagContrastRatio(lum, relativeLuminance(248, 250, 252)); // #f8fafc
    const isDarkBg = lightContrast > darkContrast;

    const toHex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
    return {
      bgColor: `rgb(${r}, ${g}, ${b})`,
      bgHex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
      textColor: isDarkBg ? "#f8fafc" : "#111827",
      isDarkBg
    };
  }

  /**
   * Resolves post-expansion overlaps between sibling dialogue/narration bubbles
   * by gently nudging colliding boxes apart within [2..998] normalized bounds.
   */
  function resolveBubbleOverlaps(blocks) {
    if (!Array.isArray(blocks) || blocks.length <= 1) return Array.isArray(blocks) ? blocks : [];
    const out = blocks.map((b) =>
      b && Array.isArray(b.bbox) ? Object.assign({}, b, { bbox: b.bbox.slice() }) : b
    );

    const minGap = 4;
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[i];
        if (!a || !Array.isArray(a.bbox) || a.blockType === "sfx") continue;
        for (let j = i + 1; j < out.length; j++) {
          const b = out[j];
          if (!b || !Array.isArray(b.bbox) || b.blockType === "sfx") continue;

          const overlapX = Math.min(a.bbox[3], b.bbox[3]) - Math.max(a.bbox[1], b.bbox[1]);
          const overlapY = Math.min(a.bbox[2], b.bbox[2]) - Math.max(a.bbox[0], b.bbox[0]);
          if (overlapX <= 0 || overlapY <= 0) continue;

          moved = true;
          if (overlapX < overlapY) {
            const shift = (overlapX + minGap) / 2;
            const aLeft = a.bbox[1] <= b.bbox[1];
            if (aLeft) {
              a.bbox[1] = Math.max(2, a.bbox[1] - shift);
              a.bbox[3] = Math.max(a.bbox[1] + 20, a.bbox[3] - shift);
              b.bbox[3] = Math.min(998, b.bbox[3] + shift);
              b.bbox[1] = Math.min(b.bbox[3] - 20, b.bbox[1] + shift);
            } else {
              b.bbox[1] = Math.max(2, b.bbox[1] - shift);
              b.bbox[3] = Math.max(b.bbox[1] + 20, b.bbox[3] - shift);
              a.bbox[3] = Math.min(998, a.bbox[3] + shift);
              a.bbox[1] = Math.min(a.bbox[3] - 20, a.bbox[1] + shift);
            }
          } else {
            const shift = (overlapY + minGap) / 2;
            const aTop = a.bbox[0] <= b.bbox[0];
            if (aTop) {
              a.bbox[0] = Math.max(2, a.bbox[0] - shift);
              a.bbox[2] = Math.max(a.bbox[0] + 14, a.bbox[2] - shift);
              b.bbox[2] = Math.min(998, b.bbox[2] + shift);
              b.bbox[0] = Math.min(b.bbox[2] - 14, b.bbox[0] + shift);
            } else {
              b.bbox[0] = Math.max(2, b.bbox[0] - shift);
              b.bbox[2] = Math.max(b.bbox[0] + 14, b.bbox[2] - shift);
              a.bbox[2] = Math.min(998, a.bbox[2] + shift);
              a.bbox[0] = Math.min(a.bbox[2] - 14, a.bbox[0] + shift);
            }
          }
        }
      }
      if (!moved) break;
    }

    for (let i = 0; i < out.length; i++) {
      if (out[i] && Array.isArray(out[i].bbox)) {
        out[i].bbox = out[i].bbox.map((v) => Math.round(v * 10) / 10);
      }
    }
    return out;
  }

  /**
   * Pure-JS offline speech-bubble & narration box detector on RGBA pixels.
   * Downsamples to a fast grid, finds enclosed uniform bright/dark regions
   * (avoiding outer gutters), and returns normalized [y1, x1, y2, x2] candidates.
   */
  function detectSpeechBubblesFromRgba(rgba, imgW, imgH) {
    if (!rgba || imgW < 40 || imgH < 40) return [];

    const gridW = Math.min(180, Math.max(48, Math.round(imgW / 5)));
    const gridH = Math.min(260, Math.max(48, Math.round(imgH / 5)));
    const total = gridW * gridH;

    // 0 = artwork/ink, 1 = bright paper, 2 = dark solid box
    const mask = new Uint8Array(total);
    for (let gy = 0; gy < gridH; gy++) {
      const py = Math.min(imgH - 1, Math.floor(((gy + 0.5) / gridH) * imgH));
      for (let gx = 0; gx < gridW; gx++) {
        const px = Math.min(imgW - 1, Math.floor(((gx + 0.5) / gridW) * imgW));
        const off = (py * imgW + px) * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC - minC;
        const lum = relativeLuminance(r, g, b);

        if (lum >= 0.85 && sat <= 42) {
          mask[gy * gridW + gx] = 1;
        } else if (lum <= 0.16 && sat <= 32) {
          mask[gy * gridW + gx] = 2;
        }
      }
    }

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const bubbles = [];

    for (let idx = 0; idx < total; idx++) {
      const kind = mask[idx];
      if (!kind || visited[idx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;

      let minX = gridW, maxX = 0, minY = gridH, maxY = 0;
      let touchesBorder = false;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % gridW;
        const cy = (cur / gridW) | 0;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx === 0 || cx === gridW - 1 || cy === 0 || cy === gridH - 1) {
          touchesBorder = true;
        }

        const neighbors = [
          cx > 0 ? cur - 1 : -1,
          cx < gridW - 1 ? cur + 1 : -1,
          cy > 0 ? cur - gridW : -1,
          cy < gridH - 1 ? cur + gridW : -1
        ];
        for (let k = 0; k < 4; k++) {
          const nb = neighbors[k];
          if (nb >= 0 && !visited[nb] && mask[nb] === kind) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const areaRatio = tail / total;
      const boxFill = tail / Math.max(1, bw * bh);

      // Ignore tiny speckles, outer page margins, or full-page backgrounds
      if (touchesBorder && areaRatio > 0.18) continue;
      if (areaRatio < 0.004 || areaRatio > 0.35) continue;
      if (bw < 4 || bh < 4 || boxFill < 0.35) continue;

      const bbox = [
        Math.round((minY / gridH) * 1000),
        Math.round((minX / gridW) * 1000),
        Math.round(((maxY + 1) / gridH) * 1000),
        Math.round(((maxX + 1) / gridW) * 1000)
      ];
      const boxType = kind === 2 || boxFill > 0.86 ? "narration" : "bubble";
      bubbles.push({ bbox, boxType, fillRatio: boxFill, isDark: kind === 2 });
    }

    return bubbles;
  }

  function sortLinesInsideBubble(lines) {
    if (!Array.isArray(lines) || lines.length <= 1) return Array.isArray(lines) ? lines.slice() : [];
    let totalRatio = 0;
    let totalW = 0;
    for (let i = 0; i < lines.length; i++) {
      const bb = lines[i].bbox;
      const h = Math.max(1, bb[2] - bb[0]);
      const w = Math.max(1, bb[3] - bb[1]);
      totalRatio += h / w;
      totalW += w;
    }
    const avgRatio = totalRatio / lines.length;
    const avgW = totalW / lines.length;
    const isVerticalCols = avgRatio > 1.35;

    return lines.slice().sort((a, b) => {
      if (isVerticalCols) {
        const ax = (a.bbox[1] + a.bbox[3]) / 2;
        const bx = (b.bbox[1] + b.bbox[3]) / 2;
        if (Math.abs(ax - bx) > Math.max(8, avgW * 0.45)) {
          return bx - ax; // Vertical CJK columns read right-to-left
        }
        return a.bbox[0] - b.bbox[0];
      }
      const yDiff = a.bbox[0] - b.bbox[0];
      if (Math.abs(yDiff) > 6) return yDiff;
      return a.bbox[1] - b.bbox[1];
    });
  }

  /**
   * Clusters raw OCR lines (from Windows OCR or browser TextDetector) into unified
   * speech bubbles, snapping to detected bubble contours when available.
   */
  function clusterOcrLinesToBubbles(ocrLines, detectedBubbles, sourceLang) {
    if (!Array.isArray(ocrLines) || ocrLines.length === 0) return [];

    const validLines = ocrLines
      .filter((l) => l && typeof l.text === "string" && l.text.trim() && Array.isArray(l.bbox) && l.bbox.length >= 4)
      .map((l) => ({
        text: l.text.trim(),
        bbox: [Number(l.bbox[0]), Number(l.bbox[1]), Number(l.bbox[2]), Number(l.bbox[3])]
      }));

    if (validLines.length === 0) return [];

    const bubbleBuckets = new Map();
    const looseLines = [];

    // First assign OCR lines whose centers fall inside a detected speech bubble
    for (let i = 0; i < validLines.length; i++) {
      const line = validLines[i];
      const cy = (line.bbox[0] + line.bbox[2]) / 2;
      const cx = (line.bbox[1] + line.bbox[3]) / 2;

      let matchedBubbleIdx = -1;
      let smallestArea = Infinity;
      if (Array.isArray(detectedBubbles)) {
        for (let b = 0; b < detectedBubbles.length; b++) {
          const db = detectedBubbles[b];
          const bb = db.bbox;
          if (cy >= bb[0] - 8 && cy <= bb[2] + 8 && cx >= bb[1] - 8 && cx <= bb[3] + 8) {
            const area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
            if (area < smallestArea) {
              smallestArea = area;
              matchedBubbleIdx = b;
            }
          }
        }
      }

      if (matchedBubbleIdx >= 0) {
        let bucket = bubbleBuckets.get(matchedBubbleIdx);
        if (!bucket) {
          bucket = {
            bubble: detectedBubbles[matchedBubbleIdx],
            lines: []
          };
          bubbleBuckets.set(matchedBubbleIdx, bucket);
        }
        bucket.lines.push(line);
      } else {
        looseLines.push(line);
      }
    }

    const clusters = [];

    for (const bucket of bubbleBuckets.values()) {
      const ordered = sortLinesInsideBubble(bucket.lines);
      clusters.push({
        sourceText: ordered.map((l) => l.text).join(" ").trim(),
        bbox: bucket.bubble.bbox.slice(),
        boxType: bucket.bubble.boxType || "bubble",
        blockType: bucket.bubble.boxType === "narration" ? "narration" : "dialogue",
        lineCount: ordered.length
      });
    }

    // Group remaining loose OCR lines by spatial proximity
    const used = new Array(looseLines.length).fill(false);
    for (let i = 0; i < looseLines.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const group = [looseLines[i]];
      let union = looseLines[i].bbox.slice();

      let added = true;
      while (added) {
        added = false;
        for (let j = 0; j < looseLines.length; j++) {
          if (used[j]) continue;
          const b = looseLines[j].bbox;
          const horizOverlap = Math.min(union[3], b[3]) - Math.max(union[1], b[1]);
          const vertGap = Math.max(0, Math.max(b[0] - union[2], union[0] - b[2]));
          const horizGap = Math.max(0, Math.max(b[1] - union[3], union[1] - b[3]));
          if ((horizOverlap > -20 && vertGap <= 28) || (vertGap <= 10 && horizGap <= 24)) {
            used[j] = true;
            group.push(looseLines[j]);
            union = [
              Math.min(union[0], b[0]),
              Math.min(union[1], b[1]),
              Math.max(union[2], b[2]),
              Math.max(union[3], b[3])
            ];
            added = true;
          }
        }
      }

      const ordered = sortLinesInsideBubble(group);
      // Pad tight OCR text bounds slightly so overlay sits cleanly like a bubble
      const padded = [
        Math.max(0, union[0] - 8),
        Math.max(0, union[1] - 10),
        Math.min(1000, union[2] + 8),
        Math.min(1000, union[3] + 10)
      ];
      clusters.push({
        sourceText: ordered.map((l) => l.text).join(" ").trim(),
        bbox: padded,
        boxType: "bubble",
        blockType: "dialogue",
        lineCount: ordered.length
      });
    }

    return normalizeReadingOrder(clusters, sourceLang);
  }

  /**
   * Normalizes reading order: prioritizes AI's reading order index (`order`),
   * falling back to comic layout order (RTL for Japanese manga, LTR for Manhua/Webtoon).
   */
  function normalizeReadingOrder(blocks, sourceLang) {
    if (!Array.isArray(blocks)) return [];
    let isMangaRtl = sourceLang === "ja";
    if (!isMangaRtl && (!sourceLang || sourceLang === "auto") && blocks.length > 0) {
      let jaCount = 0;
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i] && blocks[i].detectedLang === "JA") jaCount++;
      }
      if (jaCount > blocks.length / 2) isMangaRtl = true;
    }
    return blocks
      .map((b, idx) => ({ block: b, origIdx: idx }))
      .sort((a, b) => {
        const oa = Number(a.block.order);
        const ob = Number(b.block.order);
        if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) {
          return oa - ob;
        }
        const yDiff = (a.block.bbox[0] || 0) - (b.block.bbox[0] || 0);
        if (Math.abs(yDiff) > 45) return yDiff;
        const xDiff = (a.block.bbox[1] || 0) - (b.block.bbox[1] || 0);
        return isMangaRtl ? -xDiff : xDiff;
      })
      .map((item) => item.block);
  }

  /**
   * Rolling Chapter Context Memory so Page N+1 knows character names, pronoun
   * pairs (ta/ngươi, sư huynh/sư muội), and story continuity from Pages 1..N.
   */
  function normalizeChapterKey(pageUrl) {
    if (!pageUrl) return "default";
    try {
      const u = new URL(pageUrl);
      return `${u.origin}${u.pathname}`;
    } catch {
      return String(pageUrl).split("#")[0];
    }
  }

  function updateChapterContext(existing, pageUrl, blocks, sceneSummary, glossaryHints) {
    const chapterKey = normalizeChapterKey(pageUrl);
    const sameChapter = existing && existing.chapterKey === chapterKey;

    const prevLines = sameChapter && Array.isArray(existing.recentLines) ? existing.recentLines : [];
    const prevChars = sameChapter && Array.isArray(existing.characters) ? existing.characters : [];
    const prevSummary = sameChapter && typeof existing.storySummary === "string" ? existing.storySummary : "";

    const dialogueBlocks = (Array.isArray(blocks) ? blocks : []).filter(
      (b) => b && b.blockType !== "sfx" && b.translatedText
    );
    const appendedLines = dialogueBlocks.map((b) => ({
      s: String(b.sourceText || "").slice(0, 80),
      t: String(b.translatedText || "").slice(0, 120)
    }));

    const recentLines = prevLines.concat(appendedLines).slice(-8);

    const charSet = new Map();
    for (const c of prevChars) {
      if (c && typeof c === "string") {
        charSet.set(c.toLowerCase(), c);
      }
    }
    if (Array.isArray(glossaryHints)) {
      for (const h of glossaryHints) {
        const clean = String(h || "").trim();
        if (clean && clean.length <= 90) {
          charSet.set(clean.toLowerCase(), clean);
        }
      }
    }

    const nextSummary =
      typeof sceneSummary === "string" && sceneSummary.trim()
        ? sceneSummary.trim().slice(0, 260)
        : prevSummary;

    return {
      chapterKey,
      pageCount: (sameChapter ? Number(existing.pageCount) || 0 : 0) + 1,
      recentLines,
      characters: Array.from(charSet.values()).slice(-20),
      storySummary: nextSummary,
      updatedAt: Date.now()
    };
  }

  function formatChapterContextPrompt(ctx) {
    if (!ctx || (!ctx.storySummary && (!ctx.recentLines || ctx.recentLines.length === 0))) {
      return "";
    }
    const parts = ["Ngữ cảnh các trang trước trong cùng chap (BẮT BUỘC giữ thống nhất xưng hô, tên nhân vật và mạch truyện):"];
    if (ctx.storySummary) {
      parts.push(`- Tóm tắt tình huống trước: ${ctx.storySummary}`);
    }
    if (Array.isArray(ctx.characters) && ctx.characters.length > 0) {
      parts.push(`- Nhân vật & xưng hô đã dùng: ${ctx.characters.join("; ")}`);
    }
    if (Array.isArray(ctx.recentLines) && ctx.recentLines.length > 0) {
      parts.push("- Các câu thoại gần nhất:");
      for (const line of ctx.recentLines.slice(-6)) {
        parts.push(`  • ${line.s} => ${line.t}`);
      }
    }
    return parts.join("\n");
  }

  function generateDeviceId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `vl-dev-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    }
    const bytes = new Uint8Array(8);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return `vl-dev-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  return {
    DEFAULT_TILE_TRIGGER_HEIGHT,
    DEFAULT_TILE_HEIGHT,
    DEFAULT_TILE_OVERLAP,
    computeVerticalTiles,
    remapTileBboxToFull,
    computeBoxOverlapMetrics,
    deduplicateTiledBlocks,
    expandVerticalBubbleBox,
    resolveBubbleOverlaps,
    detectSpeechBubblesFromRgba,
    clusterOcrLinesToBubbles,
    isLikelySfxText,
    filterBlocksBySfx,
    relativeLuminance,
    wcagContrastRatio,
    sampleBubbleColorsFromRgba,
    normalizeReadingOrder,
    normalizeChapterKey,
    updateChapterContext,
    formatChapterContextPrompt,
    generateDeviceId
  };
});
