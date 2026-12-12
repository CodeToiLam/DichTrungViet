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

  const DEFAULT_TILE_TRIGGER_HEIGHT = 2400;
  const DEFAULT_TILE_HEIGHT = 1600;
  const DEFAULT_TILE_OVERLAP = 160;
  const MIN_OCR_CONFIDENCE = 0.75;

  const HANZI_RE = /[\u4E00-\u9FFF]/;
  const CJK_OR_KANA_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
  const DIMENSION_ONLY_RE = /\b\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?(?:\s*[xX×*]\s*\d+(?:\.\d+)?)?\b/g;

  /**
   * Returns true only when OCR text actually needs translation.
   * For Chinese/Auto (e.g. Taobao product images), text without Hanzi/Kana
   * (pure numbers, Latin codes, dimensions, currency, punctuation like "1000", "3X3", "24", "DOU")
   * is preserved untouched (never erased, never translated).
   */
  function shouldTranslateOcrText(text, sourceLang) {
    const s = String(text || "").trim();
    if (!s) return false;
    const lang = String(sourceLang || "auto").toLowerCase();
    if (lang === "zh") {
      return HANZI_RE.test(s);
    }
    if (lang === "ja") {
      return CJK_OR_KANA_RE.test(s);
    }
    if (lang === "en") {
      const withoutDims = s.replace(DIMENSION_ONLY_RE, "").trim();
      return /[A-Za-z]{2,}/.test(withoutDims);
    }
    return CJK_OR_KANA_RE.test(s);
  }

  /**
   * Normalizes OCR confidence/score to [0..1] when present, or returns null
   * for engines that do not report per-line confidence.
   */
  function normalizeOcrConfidence(item) {
    if (!item || typeof item !== "object") return null;
    const raw =
      item.score != null
        ? item.score
        : item.confidence != null
        ? item.confidence
        : item.conf != null
        ? item.conf
        : item.mean;
    if (raw == null || raw === "") return null;
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    return num > 1.05 ? Math.max(0, Math.min(1, num / 100)) : Math.max(0, Math.min(1, num));
  }

  /**
   * Filters OCR lines by confidence >= minConfidence (default 0.75) and
   * skips non-Hanzi numbers/Latin/currency/punctuation (e.g. 1000, 3X3, 24, DOU).
   */
  function filterOcrLines(lines, options) {
    if (!Array.isArray(lines)) return [];
    const opts = options || {};
    const minConfidence =
      opts.minConfidence != null && Number.isFinite(Number(opts.minConfidence))
        ? Number(opts.minConfidence)
        : MIN_OCR_CONFIDENCE;
    const sourceLang = opts.sourceLang || "auto";

    return lines.filter((line) => {
      if (!line || typeof line.text !== "string") return false;
      if (!Array.isArray(line.bbox) || line.bbox.length < 4) return false;
      const y1 = Number(line.bbox[0]);
      const x1 = Number(line.bbox[1]);
      const y2 = Number(line.bbox[2]);
      const x2 = Number(line.bbox[3]);
      if (![y1, x1, y2, x2].every(Number.isFinite)) return false;
      if (y2 <= y1 || x2 <= x1) return false;

      const conf = normalizeOcrConfidence(line);
      if (conf !== null) {
        const cjkMatches = line.text.match(/[\u3040-\u30ff\u4e00-\u9fff]/g);
        const cjkCount = cjkMatches ? cjkMatches.length : 0;
        const effectiveMin = line.inBubble && cjkCount >= 2 ? Math.min(minConfidence, 0.55) : minConfidence;
        if (conf < effectiveMin) return false;
      }

      return shouldTranslateOcrText(line.text, sourceLang);
    });
  }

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

        if (iou > 0.3 || containment >= 0.58 || (sameText && (iou >= 0.12 || containment >= 0.25))) {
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

    // Only widen ultra-skinny single-column boxes slightly without ever spilling out of speech bubbles
    if (visualAspect <= 2.2 || w >= 95) {
      return bbox.slice();
    }

    const targetW = Math.min(125, Math.max(w * 1.18, visualH / 2.2));
    const maxExpandEachSide = Math.min(14, (targetW - w) / 2);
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
   * Color-Thief style quantized dominant-color extractor from raw RGBA pixels:
   * - For free/banner text (`boxType === "banner"`): samples an exterior halo ring (outside the bbox)
   *   so interior text glyphs and product logos never skew the background color.
   * - For speech bubbles / narration boxes: samples an inner perimeter rim (filtering out dark ink specks).
   * Also tracks separate top vs bottom dominant colors to emit seamless linear gradients (`bgGradient`)
   * when a box sits on a smooth vertical color gradient.
   */
  function sampleBubbleColorsFromRgba(rgba, imgW, imgH, bbox, opts) {
    const fallback = {
      bgColor: "rgba(255, 255, 255, 0.96)",
      bgHex: "#ffffff",
      bgGradient: "",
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
    const isBanner = Boolean(opts && opts.boxType === "banner");
    const samples = [];
    const midY = (y1 + y2) / 2;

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
      samples.push({ r, g, b, lum: relativeLuminance(r, g, b), isTop: cy <= midY });
    };

    const steps = 16;
    if (isBanner) {
      // Sample 2..4px halo right OUTSIDE the text bbox so zero interior glyph ink gets sampled
      const pad = 3;
      const hx1 = Math.max(0, x1 - pad);
      const hx2 = Math.min(imgW - 1, x2 + pad);
      const hy1 = Math.max(0, y1 - pad);
      const hy2 = Math.min(imgH - 1, y2 + pad);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = hx1 + (hx2 - hx1) * t;
        const sy = hy1 + (hy2 - hy1) * t;
        pushPx(sx, hy1);
        pushPx(sx, hy2);
        pushPx(hx1, sy);
        pushPx(hx2, sy);
      }
    } else {
      const insetX = Math.max(1, Math.round(w * 0.04));
      const insetY = Math.max(1, Math.round(h * 0.04));
      const innerX1 = Math.min(x2, x1 + insetX);
      const innerX2 = Math.max(x1, x2 - insetX);
      const innerY1 = Math.min(y2, y1 + insetY);
      const innerY2 = Math.max(y1, y2 - insetY);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = innerX1 + (innerX2 - innerX1) * t;
        const sy = innerY1 + (innerY2 - innerY1) * t;
        pushPx(sx, innerY1);
        pushPx(sx, innerY2);
        pushPx(innerX1, sy);
        pushPx(innerX2, sy);
      }
    }

    if (samples.length === 0) return fallback;

    const findDominant = (list) => {
      if (!list || list.length === 0) return null;
      const buckets = new Map();
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const key = `${Math.floor(s.r / 16)}-${Math.floor(s.g / 16)}-${Math.floor(s.b / 16)}`;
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
        if (!best || entry.count > best.count) best = entry;
      }
      return {
        r: Math.round(best.rSum / best.count),
        g: Math.round(best.gSum / best.count),
        b: Math.round(best.bSum / best.count),
        count: best.count
      };
    };

    const domAll = findDominant(samples);
    const r = domAll.r;
    const g = domAll.g;
    const b = domAll.b;
    const lum = relativeLuminance(r, g, b);
    const darkContrast = wcagContrastRatio(lum, relativeLuminance(17, 24, 39)); // #111827
    const lightContrast = wcagContrastRatio(lum, relativeLuminance(248, 250, 252)); // #f8fafc
    const isDarkBg = lightContrast > darkContrast;

    let bgGradient = "";
    const topDom = findDominant(samples.filter((s) => s.isTop));
    const botDom = findDominant(samples.filter((s) => !s.isTop));
    if (topDom && botDom) {
      const dist = Math.hypot(topDom.r - botDom.r, topDom.g - botDom.g, topDom.b - botDom.b);
      if (dist >= 16 && dist <= 135) {
        bgGradient = `linear-gradient(180deg, rgb(${topDom.r}, ${topDom.g}, ${topDom.b}), rgb(${botDom.r}, ${botDom.g}, ${botDom.b}))`;
      }
    }

    const toHex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
    return {
      bgColor: `rgb(${r}, ${g}, ${b})`,
      bgHex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
      bgGradient,
      textColor: isDarkBg ? "#f8fafc" : "#111827",
      isDarkBg
    };
  }

  /**
   * Resolves overlaps between sibling dialogue/narration bubbles by trimming ONLY
   * their touching inner edges toward the overlap midpoint, never pushing outer
   * edges outward into panel artwork or bubble outlines.
   */
  function resolveBubbleOverlaps(blocks) {
    if (!Array.isArray(blocks) || blocks.length <= 1) return Array.isArray(blocks) ? blocks : [];
    const out = blocks.map((b) =>
      b && Array.isArray(b.bbox) ? Object.assign({}, b, { bbox: b.bbox.slice() }) : b
    );

    const halfGap = 1.5;
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[i];
        if (!a || !Array.isArray(a.bbox) || a.blockType === "sfx") continue;
        for (let j = i + 1; j < out.length; j++) {
          const b = out[j];
          if (!b || !Array.isArray(b.bbox) || b.blockType === "sfx") continue;

          const interX1 = Math.max(a.bbox[1], b.bbox[1]);
          const interX2 = Math.min(a.bbox[3], b.bbox[3]);
          const interY1 = Math.max(a.bbox[0], b.bbox[0]);
          const interY2 = Math.min(a.bbox[2], b.bbox[2]);
          const overlapX = interX2 - interX1;
          const overlapY = interY2 - interY1;
          if (overlapX <= 0 || overlapY <= 0) continue;

          moved = true;
          if (overlapX < overlapY) {
            const midX = (interX1 + interX2) / 2;
            if (a.bbox[1] <= b.bbox[1]) {
              a.bbox[3] = Math.max(a.bbox[1] + 18, Math.min(a.bbox[3], midX - halfGap));
              b.bbox[1] = Math.min(b.bbox[3] - 18, Math.max(b.bbox[1], midX + halfGap));
            } else {
              b.bbox[3] = Math.max(b.bbox[1] + 18, Math.min(b.bbox[3], midX - halfGap));
              a.bbox[1] = Math.min(a.bbox[3] - 18, Math.max(a.bbox[1], midX + halfGap));
            }
          } else {
            const midY = (interY1 + interY2) / 2;
            if (a.bbox[0] <= b.bbox[0]) {
              a.bbox[2] = Math.max(a.bbox[0] + 14, Math.min(a.bbox[2], midY - halfGap));
              b.bbox[0] = Math.min(b.bbox[2] - 14, Math.max(b.bbox[0], midY + halfGap));
            } else {
              b.bbox[2] = Math.max(b.bbox[0] + 14, Math.min(b.bbox[2], midY - halfGap));
              a.bbox[0] = Math.min(a.bbox[2] - 14, Math.max(a.bbox[0], midY + halfGap));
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

        if (lum >= 0.87 && sat <= 32) {
          mask[gy * gridW + gx] = 1;
        } else if (lum <= 0.14 && sat <= 26) {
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

      // Ignore tiny speckles, outer page margins/gutters, or full-page backgrounds
      if (touchesBorder && (areaRatio > 0.06 || bw > gridW * 0.45 || bh > gridH * 0.45)) continue;
      if (areaRatio < 0.004 || areaRatio > 0.26) continue;
      if (bw < 4 || bh < 4 || boxFill < 0.52) continue;
      // Dark narration boxes must be solid rectangular cards (not dark hair/coats/shadows)
      if (kind === 2 && (boxFill < 0.86 || touchesBorder || areaRatio > 0.12 || bw > gridW * 0.55 || bh > gridH * 0.55)) continue;

      const bbox = [
        Math.round((minY / gridH) * 1000),
        Math.round((minX / gridW) * 1000),
        Math.round(((maxY + 1) / gridH) * 1000),
        Math.round(((maxX + 1) / gridW) * 1000)
      ];
      const boxType = kind === 2 || boxFill > 0.86 ? "narration" : "bubble";
      bubbles.push({ bbox, boxType, fillRatio: boxFill, isDark: kind === 2, touchesBorder });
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

  const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
  const CJK_GAP_RE = /([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])[\s\u3000]+([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])/g;

  /**
   * Joins ordered OCR lines inside a single speech bubble:
   * - For CJK bubbles (Chinese/Japanese): collapses spurious spaces and newlines
   *   between Hanzi/Kana (e.g. "美 杜\n莎" -> "美杜莎") so dictionary lookup succeeds.
   * - For Latin/English bubbles: preserves single space between words/lines.
   */
  function joinClusterOcrLines(orderedLines) {
    if (!Array.isArray(orderedLines) || orderedLines.length === 0) return "";
    const parts = orderedLines.map((l) => String(l.text || "").trim()).filter(Boolean);
    if (parts.length === 0) return "";
    const combined = parts.join(" ");
    if (!CJK_RE.test(combined)) {
      return combined.replace(/\s+/g, " ").trim();
    }
    let clean = parts.join("").replace(/[\u200b-\u200d\ufeff]/g, "");
    clean = clean.replace(CJK_GAP_RE, "$1$2");
    clean = clean.replace(CJK_GAP_RE, "$1$2");
    clean = clean
      .replace(/([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff])\s+([,.;:!?~…\-，。！？；：、])/g, "$1$2")
      .replace(/([,.;:!?~…\-，。！？；：、])\s+([\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff])/g, "$1$2")
      .replace(/\s{2,}/g, " ")
      .trim();
    return clean;
  }

  /**
   * Word-based Vietnamese text wrapper (splits strictly on spaces via text.split(/\s+/)).
   * Never cuts inside a word (e.g. "Từng" will never become "Từn" / "g").
   */
  function wrapText(ctx, text, maxWidth) {
    const raw = String(text || "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return [];
    const limit = Math.max(1, Number(maxWidth) || 1);
    const measure = (str) => {
      if (ctx && typeof ctx.measureText === "function") {
        return ctx.measureText(str).width;
      }
      return str.length * 8;
    };

    const paragraphs = raw.split("\n");
    const lines = [];

    for (let p = 0; p < paragraphs.length; p++) {
      const words = paragraphs[p].trim().split(" ").filter(Boolean);
      if (words.length === 0) continue;

      let currentLine = "";
      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        const candidate = currentLine ? `${currentLine} ${word}` : word;
        if (!currentLine || measure(candidate) <= limit) {
          currentLine = candidate;
        } else {
          lines.push(currentLine);
          currentLine = word;
        }
      }
      if (currentLine) {
        lines.push(currentLine);
      }
    }

    return lines;
  }

  /**
   * Auto-fits Vietnamese text inside a bounding box with 6–10% safe padding
   * (default 8%), word-based wrapping, and descender clearance on the last line.
   */
  function fitTextInBox(ctx, text, boxW, boxH, options) {
    const opts = options || {};
    const safeW = Math.max(12, Number(boxW) || 12);
    const safeH = Math.max(12, Number(boxH) || 12);
    const paddingRatio = Math.max(0.06, Math.min(0.1, Number(opts.paddingRatio) || 0.08));
    const minFont = Math.max(6, Number(opts.minFont) || 6.5);
    const maxFontCap = Math.max(minFont, Number(opts.maxFont) || 28);
    const fontFamily = opts.fontFamily || '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif';
    const fontWeight = opts.fontWeight || 600;

    const padX = Math.max(3, Math.round(safeW * paddingRatio));
    const padY = Math.max(3, Math.round(safeH * paddingRatio));
    const availW = Math.max(8, safeW - padX * 2);
    const availH = Math.max(8, safeH - padY * 2);

    const measure = (str) => {
      if (ctx && typeof ctx.measureText === "function") {
        return ctx.measureText(str).width;
      }
      return str.length * 8;
    };

    const evaluate = (fontSize) => {
      const lineHeightRatio = fontSize <= 10.5 ? 1.2 : 1.24;
      if (ctx) {
        ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
      }
      const lines = wrapText(ctx, text, availW);
      let maxLineW = 0;
      for (let i = 0; i < lines.length; i++) {
        const lw = measure(lines[i]);
        if (lw > maxLineW) maxLineW = lw;
      }
      const descenderPad = Math.max(2, Math.ceil(fontSize * 0.16));
      const totalH = lines.length * fontSize * lineHeightRatio + descenderPad;
      const fits = maxLineW <= availW + 0.5 && totalH <= availH + 0.5;
      return { fontSize, lineHeightRatio, lines, fits, maxLineW, totalH };
    };

    let lo = minFont;
    let hi = maxFontCap;
    let best = null;

    for (let step = 0; step < 10; step++) {
      const mid = (lo + hi) / 2;
      const res = evaluate(mid);
      if (res.fits) {
        best = res;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    if (!best) {
      best = evaluate(minFont);
    }

    return {
      fontSize: Math.round(best.fontSize * 10) / 10,
      lineHeightRatio: best.lineHeightRatio,
      lines: best.lines,
      text: best.lines.join("\n"),
      padX,
      padY,
      availW,
      availH,
      fits: best.fits
    };
  }

  /**
   * Merges overlapping boxes (IoU > 0.3 or high containment) and adjacent boxes
   * on the same row/block into a single unified box so text is never translated
   * or rendered twice on top of itself.
   */
  function mergeOverlappingAndAdjacentBoxes(boxes, options) {
    if (!Array.isArray(boxes) || boxes.length <= 1) {
      return Array.isArray(boxes) ? boxes.slice() : [];
    }
    const opts = options || {};
    const iouThreshold = opts.iouThreshold != null ? Number(opts.iouThreshold) : 0.3;
    const containmentThreshold = opts.containmentThreshold != null ? Number(opts.containmentThreshold) : 0.6;
    const mergeAdjacentSameRow = opts.mergeAdjacentSameRow !== false;

    const items = boxes
      .filter((b) => b && Array.isArray(b.bbox) && b.bbox.length >= 4)
      .map((b) => Object.assign({}, b, { bbox: b.bbox.slice(0, 4).map(Number) }));

    const mergeTextPair = (first, second, isBlock) => {
      const key = isBlock ? "sourceText" : "text";
      const tA = String(first[key] || "").trim();
      const tB = String(second[key] || "").trim();
      const nA = normalizeTextForCompare(tA);
      const nB = normalizeTextForCompare(tB);
      if (!nA) return tB;
      if (!nB) return tA;
      if (nA === nB || nA.includes(nB)) return tA;
      if (nB.includes(nA)) return tB;

      const ordered = sortLinesInsideBubble([
        { text: tA, bbox: first.bbox },
        { text: tB, bbox: second.bbox }
      ]);
      return joinClusterOcrLines(ordered);
    };

    const mergeTranslatedPair = (first, second) => {
      const tA = String(first.translatedText || "").trim();
      const tB = String(second.translatedText || "").trim();
      const nA = normalizeTextForCompare(tA);
      const nB = normalizeTextForCompare(tB);
      if (!nA) return tB;
      if (!nB) return tA;
      if (nA === nB || nA.includes(nB)) return tA;
      if (nB.includes(nA)) return tB;
      const ordered = sortLinesInsideBubble([
        { text: tA, bbox: first.bbox },
        { text: tB, bbox: second.bbox }
      ]);
      return ordered.map((x) => x.text).join(" ").replace(/\s+/g, " ").trim();
    };

    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let i = 0; i < items.length; i++) {
        const a = items[i];
        if (!a) continue;
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j];
          if (!b) continue;

          // Keep distinct detected bubbles separated if explicitly tagged with different bubble indices
          if (
            a._bubbleIdx != null &&
            b._bubbleIdx != null &&
            (a._bubbleIdx >= 0 || b._bubbleIdx >= 0) &&
            a._bubbleIdx !== b._bubbleIdx
          ) {
            continue;
          }

          const { iou, containment } = computeBoxOverlapMetrics(a.bbox, b.bbox);
          const hA = Math.max(1, a.bbox[2] - a.bbox[0]);
          const hB = Math.max(1, b.bbox[2] - b.bbox[0]);
          const vOv = Math.min(a.bbox[2], b.bbox[2]) - Math.max(a.bbox[0], b.bbox[0]);
          const hGap = Math.max(0, Math.max(a.bbox[1] - b.bbox[3], b.bbox[1] - a.bbox[3]));

          const sameKindCompatible =
            (!a.boxType && !b.boxType) ||
            (a.boxType === "banner" && b.boxType === "banner") ||
            (!a.boxType && b.boxType === "banner") ||
            (a.boxType === "banner" && !b.boxType);

          const isSameRowAdjacent =
            mergeAdjacentSameRow &&
            sameKindCompatible &&
            vOv > Math.min(hA, hB) * 0.55 &&
            hGap <= Math.max(14, Math.min(hA, hB) * 0.55) &&
            Math.abs(hA - hB) <= Math.max(hA, hB) * 0.45;

          const normA = normalizeTextForCompare(a.sourceText || a.text);
          const normB = normalizeTextForCompare(b.sourceText || b.text);
          const textRedundant =
            Boolean(normA && normB) &&
            (normA === normB || normA.includes(normB) || normB.includes(normA));

          const isBubblePair = a.boxType === "bubble" || b.boxType === "bubble";
          const bothLocked = Boolean(a.lockedRegion && b.lockedRegion);
          const effIouThresh =
            bothLocked && !textRedundant
              ? Math.max(iouThreshold, 0.55)
              : isBubblePair && !textRedundant
              ? Math.max(iouThreshold, 0.45)
              : iouThreshold;
          const effContThresh =
            bothLocked && !textRedundant
              ? Math.max(containmentThreshold, 0.78)
              : isBubblePair && !textRedundant
              ? Math.max(containmentThreshold, 0.72)
              : containmentThreshold;

          const shouldMerge =
            iou > effIouThresh ||
            containment >= effContThresh ||
            isSameRowAdjacent ||
            (textRedundant && (iou >= 0.12 || containment >= 0.3));

          if (!shouldMerge) continue;

          const isBlock = a.sourceText != null || b.sourceText != null;
          const unionBox = [
            Math.round(Math.min(a.bbox[0], b.bbox[0]) * 10) / 10,
            Math.round(Math.min(a.bbox[1], b.bbox[1]) * 10) / 10,
            Math.round(Math.max(a.bbox[2], b.bbox[2]) * 10) / 10,
            Math.round(Math.max(a.bbox[3], b.bbox[3]) * 10) / 10
          ];

          const merged = Object.assign({}, a, {
            bbox: unionBox
          });
          if (isBlock) {
            merged.sourceText = mergeTextPair(a, b, true);
            if (a.translatedText != null || b.translatedText != null) {
              merged.translatedText = mergeTranslatedPair(a, b);
            }
          } else {
            merged.text = mergeTextPair(a, b, false);
          }

          const confA = normalizeOcrConfidence(a);
          const confB = normalizeOcrConfidence(b);
          if (confA !== null || confB !== null) {
            merged.score = Math.max(confA || 0, confB || 0);
          }
          if (a.edgeMarginScore != null || b.edgeMarginScore != null) {
            merged.edgeMarginScore = Math.max(Number(a.edgeMarginScore) || 0, Number(b.edgeMarginScore) || 0);
          }
          if (a.lineCount != null || b.lineCount != null) {
            merged.lineCount = Math.max(Number(a.lineCount) || 1, Number(b.lineCount) || 1);
          }

          items[i] = merged;
          items.splice(j, 1);
          mergedAny = true;
          break;
        }
        if (mergedAny) break;
      }
    }

    return items;
  }

  /**
   * Clusters raw OCR lines (from Windows OCR, WASM OCR, or TextDetector) into unified
   * speech bubbles by spatial proximity FIRST so touching speech bubbles don't swallow
   * adjacent dialogue into one giant rectangle, then snaps cleanly within bubble bounds.
   */
  function clusterOcrLinesToBubbles(ocrLines, detectedBubbles, sourceLang) {
    if (!Array.isArray(ocrLines) || ocrLines.length === 0) return [];

    const filteredLines = filterOcrLines(ocrLines, {
      minConfidence: MIN_OCR_CONFIDENCE,
      sourceLang: sourceLang || "auto"
    });
    if (filteredLines.length === 0) return [];

    const rawMapped = filteredLines.map((l) => ({
      text: l.text.trim(),
      bbox: [Number(l.bbox[0]), Number(l.bbox[1]), Number(l.bbox[2]), Number(l.bbox[3])],
      score: normalizeOcrConfidence(l),
      lockedRegion: Boolean(l.lockedRegion)
    }));
    const preMergedLines = rawMapped.some((l) => l.lockedRegion)
      ? rawMapped
      : mergeOverlappingAndAdjacentBoxes(rawMapped, {
          iouThreshold: 0.3,
          containmentThreshold: 0.6,
          mergeAdjacentSameRow: false
        });

    const validLines = preMergedLines.map((l) => ({
      text: l.text.trim(),
      bbox: l.bbox.slice(),
      lockedRegion: Boolean(l.lockedRegion)
    }));

    if (validLines.length === 0) return [];

    function findBubbleIdxForCenter(cy, cx, lineBox) {
      if (!Array.isArray(detectedBubbles)) return -1;
      let matchedIdx = -1;
      let smallestArea = Infinity;
      for (let b = 0; b < detectedBubbles.length; b++) {
        const db = detectedBubbles[b];
        const bb = db.bbox;
        const tol = db.isDark ? 0 : 3;
        if (cy >= bb[0] - tol && cy <= bb[2] + tol && cx >= bb[1] - tol && cx <= bb[3] + tol) {
          if (db.isDark && Array.isArray(lineBox)) {
            const ov = computeBoxOverlapMetrics(lineBox, bb);
            if (ov.containment < 0.72) continue;
          }
          const area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
          if (area < smallestArea) {
            smallestArea = area;
            matchedIdx = b;
          }
        }
      }
      return matchedIdx;
    }

    // Tag each OCR line with its enclosing detected bubble index (if any)
    for (let i = 0; i < validLines.length; i++) {
      const bb = validLines[i].bbox;
      validLines[i]._bubbleIdx = findBubbleIdxForCenter((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, bb);
    }

    const clusters = [];
    const used = new Array(validLines.length).fill(false);

    // 1) Group OCR lines by spatial proximity first (splitting separated bubbles even inside a merged flood-fill)
    for (let i = 0; i < validLines.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const group = [validLines[i]];
      let union = validLines[i].bbox.slice();
      const seedBubbleIdx = validLines[i]._bubbleIdx;

      const isLocked = Boolean(validLines[i].lockedRegion);

      let added = !isLocked;
      while (added) {
        added = false;
        let sumH = 0;
        let sumW = 0;
        let vertCols = 0;
        for (let g = 0; g < group.length; g++) {
          const gb = group[g].bbox;
          const gh = Math.max(4, gb[2] - gb[0]);
          const gw = Math.max(4, gb[3] - gb[1]);
          sumH += gh;
          sumW += gw;
          if (gh > gw * 1.35) vertCols++;
        }
        const avgLineH = sumH / group.length;
        const avgColW = sumW / group.length;
        const isVertGroup = vertCols * 2 >= group.length;

        for (let j = 0; j < validLines.length; j++) {
          if (used[j]) continue;
          const cand = validLines[j];
          if (cand.lockedRegion) continue;
          // Never merge lines from two different speech bubbles or mix bubble with free banner text
          if (seedBubbleIdx >= 0 && cand._bubbleIdx !== seedBubbleIdx) continue;
          if (seedBubbleIdx < 0 && cand._bubbleIdx >= 0) continue;

          const b = cand.bbox;
          const candH = Math.max(4, b[2] - b[0]);
          const candW = Math.max(4, b[3] - b[1]);
          const candCx = (b[1] + b[3]) / 2;

          let shouldMerge = false;
          if (seedBubbleIdx >= 0) {
            const horizOverlap = Math.min(union[3], b[3]) - Math.max(union[1], b[1]);
            const vertOverlap = Math.min(union[2], b[2]) - Math.max(union[0], b[0]);
            const vertGap = Math.max(0, Math.max(b[0] - union[2], union[0] - b[2]));
            const horizGap = Math.max(0, Math.max(b[1] - union[3], union[1] - b[3]));
            if (isVertGroup) {
              const unionH = Math.max(4, union[2] - union[0]);
              const maxHorizGap = Math.max(12, Math.min(22, avgColW * 0.6));
              const alignedTop = Math.abs(union[0] - b[0]) <= Math.max(unionH, candH) * 0.38;
              if (
                (alignedTop && vertOverlap > Math.min(unionH, candH) * 0.45 && horizGap <= maxHorizGap) ||
                (horizOverlap > Math.min(avgColW, candW) * 0.45 && vertGap <= 18)
              ) {
                shouldMerge = true;
              }
            } else {
              const maxVertGap = Math.max(24, avgLineH * 1.05);
              const maxSameLineGap = Math.max(20, avgLineH * 0.95);
              if ((horizOverlap > Math.min(avgColW, candW) * 0.25 && vertGap <= maxVertGap) || (vertOverlap > 4 && horizGap <= maxSameLineGap)) {
                shouldMerge = true;
              }
            }
          } else {
            const nextH = Math.max(union[2], b[2]) - Math.min(union[0], b[0]);
            const nextW = Math.max(union[3], b[3]) - Math.min(union[1], b[1]);
            const bothVertCols = isVertGroup && candH > candW * 1.2;
            const maxGroupH = bothVertCols ? 460 : 240;
            const maxGroupW = bothVertCols ? 460 : 540;
            if (nextH <= maxGroupH && nextW <= maxGroupW) {
              for (let g = 0; g < group.length; g++) {
                const gb = group[g].bbox;
                const gh = Math.max(4, gb[2] - gb[0]);
                const gw = Math.max(4, gb[3] - gb[1]);
                const gbCx = (gb[1] + gb[3]) / 2;
                const pairBothVert = gh > gw * 1.2 && candH > candW * 1.2;
                if (pairBothVert) {
                  if (Math.abs(candW - gw) > Math.max(gw, candW) * 0.7) continue;
                } else {
                  if (Math.abs(candH - gh) > Math.max(gh, candH) * 0.45) continue;
                }

                const hOv = Math.min(gb[3], b[3]) - Math.max(gb[1], b[1]);
                const vOv = Math.min(gb[2], b[2]) - Math.max(gb[0], b[0]);
                const vGap = Math.max(0, Math.max(b[0] - gb[2], gb[0] - b[2]));
                const hGap = Math.max(0, Math.max(b[1] - gb[3], gb[1] - b[3]));

                if (pairBothVert) {
                  const maxColGap = Math.max(22, Math.max(gw, candW) * 0.95);
                  const vertColMatch = vOv > Math.min(gh, candH) * 0.25 && hGap <= maxColGap;
                  const sameColMatch = hOv > Math.min(gw, candW) * 0.4 && vGap <= Math.max(22, Math.max(gw, candW) * 0.8);
                  if (vertColMatch || sameColMatch) {
                    shouldMerge = true;
                    break;
                  }
                } else {
                  const stackedMatch =
                    hOv > Math.min(gw, candW) * 0.3 &&
                    vGap <= Math.min(28, avgLineH * 0.65) &&
                    Math.abs(candCx - gbCx) <= Math.max(gw, candW) * 0.55;
                  const inlineMatch =
                    vOv > Math.min(gh, candH) * 0.5 &&
                    hGap <= Math.max(16, avgLineH * 0.65);

                  const { iou: pairIou, containment: pairCont } = computeBoxOverlapMetrics(gb, b);
                  if (stackedMatch || inlineMatch || pairIou > 0.3 || pairCont >= 0.6) {
                    shouldMerge = true;
                    break;
                  }
                }
              }
            }
          }

          if (shouldMerge) {
            used[j] = true;
            group.push(cand);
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
      let lineHSum = 0;
      for (let g = 0; g < group.length; g++) {
        lineHSum += Math.max(8, group[g].bbox[2] - group[g].bbox[0]);
      }
      const meanLineH = lineHSum / Math.max(1, group.length);
      const clampedLineScale = Math.min(meanLineH, 32);
      const padFreeY = isLocked ? 1.5 : Math.min(3, Math.max(1, Math.round(clampedLineScale * 0.08)));
      const padFreeX = isLocked ? 1.5 : Math.min(4, Math.max(2, Math.round(clampedLineScale * 0.1)));
      const tight = [
        Math.max(0, Math.round((union[0] - padFreeY) * 10) / 10),
        Math.max(0, Math.round((union[1] - padFreeX) * 10) / 10),
        Math.min(1000, Math.round((union[2] + padFreeY) * 10) / 10),
        Math.min(1000, Math.round((union[3] + padFreeX) * 10) / 10)
      ];

      let finalBbox = tight;
      let boxType = isLocked && seedBubbleIdx >= 0 ? "bubble" : "banner";
      let blockType = "dialogue";

      const clusterBubbleIdx = findBubbleIdxForCenter((union[0] + union[2]) / 2, (union[1] + union[3]) / 2, union);
      clusters.push({
        sourceText: joinClusterOcrLines(ordered),
        bbox: finalBbox,
        union: union.slice(),
        tight,
        boxType,
        blockType,
        lineCount: ordered.length,
        lockedRegion: isLocked,
        _bubbleIdx: clusterBubbleIdx
      });
    }

    // Count how many distinct text clusters share each detected bubble contour
    const bubbleClusterCounts = new Map();
    for (let i = 0; i < clusters.length; i++) {
      const idx = clusters[i]._bubbleIdx;
      if (idx >= 0) {
        bubbleClusterCounts.set(idx, (bubbleClusterCounts.get(idx) || 0) + 1);
      }
    }

    const finalized = clusters.map((c) => {
      if (c.lockedRegion) {
        const db = c._bubbleIdx >= 0 && Array.isArray(detectedBubbles) ? detectedBubbles[c._bubbleIdx] : null;
        const resolvedBoxType = (db && db.boxType) || "bubble";
        return {
          sourceText: c.sourceText,
          bbox: c.tight,
          boxType: resolvedBoxType,
          blockType: resolvedBoxType === "narration" ? "narration" : "dialogue",
          lineCount: c.lineCount,
          lockedRegion: true,
          _bubbleIdx: c._bubbleIdx
        };
      }
      const idx = c._bubbleIdx;
      if (idx >= 0 && Array.isArray(detectedBubbles) && detectedBubbles[idx]) {
        const db = detectedBubbles[idx];
        const dbBox = db.bbox;
        const uw = Math.max(10, c.union[3] - c.union[1]);
        const uh = Math.max(10, c.union[2] - c.union[0]);
        const countInDb = bubbleClusterCounts.get(idx) || 1;
        const dbArea = (dbBox[2] - dbBox[0]) * (dbBox[3] - dbBox[1]);
        const tightArea = Math.max(100, (c.tight[2] - c.tight[0]) * (c.tight[3] - c.tight[1]));

        const dbW = dbBox[3] - dbBox[1];
        const dbH = dbBox[2] - dbBox[0];
        let finalBbox;
        if (
          countInDb === 1 &&
          !db.touchesBorder &&
          (!db.isDark || (db.fillRatio != null && db.fillRatio >= 0.86)) &&
          c.lineCount === 1 &&
          String(c.sourceText || "").length <= 3 &&
          /[…・.]/.test(String(c.sourceText || "")) &&
          dbArea > tightArea * 2.5 &&
          dbH <= 200 &&
          dbW <= 280
        ) {
          // Tiny 1-2 char snippet inside a small enclosed bubble ("啊……", "吃……"): expand to cover missed glyphs
          const inY = Math.round(dbH * 0.08);
          const inX = Math.round(dbW * 0.08);
          finalBbox = [
            Math.min(c.tight[0], dbBox[0] + inY),
            Math.min(c.tight[1], dbBox[1] + inX),
            Math.max(c.tight[2], dbBox[2] - inY),
            Math.max(c.tight[3], dbBox[3] - inX)
          ];
        } else {
          // Hug the original text footprint tightly and stay strictly inside the speech bubble interior (inset 3%)
          const safeInY = Math.round(dbH * 0.03);
          const safeInX = Math.round(dbW * 0.03);
          finalBbox = [
            Math.max(dbBox[0] + safeInY, c.tight[0]),
            Math.max(dbBox[1] + safeInX, c.tight[1]),
            Math.min(dbBox[2] - safeInY, c.tight[2]),
            Math.min(dbBox[3] - safeInX, c.tight[3])
          ];
          if (finalBbox[2] <= finalBbox[0] + 6 || finalBbox[3] <= finalBbox[1] + 6) {
            finalBbox = c.tight.slice();
          }
        }
        const resolvedBoxType = db.boxType || "bubble";
        return {
          sourceText: c.sourceText,
          bbox: finalBbox,
          boxType: resolvedBoxType,
          blockType: resolvedBoxType === "narration" ? "narration" : "dialogue",
          lineCount: c.lineCount,
          lockedRegion: Boolean(c.lockedRegion),
          _bubbleIdx: idx
        };
      }
      return {
        sourceText: c.sourceText,
        bbox: c.bbox,
        boxType: c.boxType,
        blockType: c.blockType,
        lineCount: c.lineCount,
        lockedRegion: Boolean(c.lockedRegion),
        _bubbleIdx: -1
      };
    });

    const mergedFinalized = mergeOverlappingAndAdjacentBoxes(finalized, {
      iouThreshold: 0.3,
      containmentThreshold: 0.6,
      mergeAdjacentSameRow: true
    }).map((b) => {
      const cleaned = Object.assign({}, b);
      delete cleaned._bubbleIdx;
      return cleaned;
    });

    return normalizeReadingOrder(mergedFinalized, sourceLang);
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
    MIN_OCR_CONFIDENCE,
    shouldTranslateOcrText,
    normalizeOcrConfidence,
    filterOcrLines,
    computeVerticalTiles,
    remapTileBboxToFull,
    computeBoxOverlapMetrics,
    deduplicateTiledBlocks,
    mergeOverlappingAndAdjacentBoxes,
    wrapText,
    fitTextInBox,
    expandVerticalBubbleBox,
    resolveBubbleOverlaps,
    detectSpeechBubblesFromRgba,
    joinClusterOcrLines,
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
