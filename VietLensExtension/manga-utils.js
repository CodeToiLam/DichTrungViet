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
    root.MangaUtils = exportsObj;
  }
  if (typeof globalThis !== "undefined" && globalThis && typeof globalThis === "object") {
    globalThis.VietLensMangaUtils = exportsObj;
    globalThis.MangaUtils = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_TILE_TRIGGER_HEIGHT = 2400;
  const DEFAULT_TILE_HEIGHT = 1200;
  const DEFAULT_TILE_OVERLAP = 240;
  const MIN_OCR_CONFIDENCE = 0.75;

  const HANZI_RE = /[\u4E00-\u9FFF]/;
  const KANA_RE = /[\u3040-\u30FF]/;
  const CJK_OR_KANA_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
  const DIMENSION_ONLY_RE = /\b\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?(?:\s*[xX×*]\s*\d+(?:\.\d+)?)?\b/g;

  const ECOMMERCE_HOST_RE = /(?:^|\.)(?:taobao\.com|1688\.com|tmall\.com|tmall\.hk|alicdn\.com|tbcdn\.cn|jd\.com|360buyimg\.com|pinduoduo\.com|yangkeduo\.com|aliexpress\.com|alibaba\.com|suning\.com|dangdang\.com|vip\.com|shopee\.(?:com|vn|tw|sg|co\.th|co\.id|com\.my|ph|com\.br)|susercontent\.com|lazada\.(?:com|vn|sg|co\.th|co\.id|com\.my|com\.ph)|lzd\.co|tiki\.vn|sendo\.vn|amazon\.(?:com|co\.jp|co\.uk|de|fr|sg|com\.au)|ebay\.(?:com|co\.uk|de)|coupang\.com|rakuten\.co\.jp|shein\.com|temu\.com)$/i;
  const COMIC_HOST_RE = /(?:^|\.)(pixiv\.net|pximg\.net|mangadex\.org|webtoons\.com|bato\.to|manhuagui\.com|ac\.qq\.com|kuaikanmanhua\.com|colamanga\.com|shonenjumpplus\.com|comic-walker\.com|tonarinoyj\.jp|nicovideo\.jp|fanbox\.cc|x\.com|twitter\.com)$/i;
  const COMIC_HOST_KEYWORD_RE = /(?:manga|manhua|manhwa|webtoon|comic|nettruyen|truyenqq|cmanga|pixiv)/i;

  function resolveImageSceneMode(imageMode, pageUrl, sourceLang, readingMode) {
    const mode = String(imageMode || "auto").toLowerCase();
    if (mode === "ecommerce" || mode === "comic") return mode;

    let host = "";
    if (pageUrl) {
      try {
        host = new URL(String(pageUrl)).hostname.toLowerCase();
      } catch {
        host = String(pageUrl).toLowerCase();
      }
    }
    if (host) {
      if (ECOMMERCE_HOST_RE.test(host)) return "ecommerce";
      if (COMIC_HOST_RE.test(host) || COMIC_HOST_KEYWORD_RE.test(host)) return "comic";
    }
    if (String(sourceLang || "").toLowerCase() === "ja") return "comic";
    if (String(readingMode || "").toLowerCase() === "novel") return "comic";
    return "ecommerce";
  }

  /**
   * Returns true only when OCR text actually needs translation.
   * For Chinese/Auto (e.g. Taobao product images), text without Hanzi/Kana
   * (pure numbers, Latin codes, dimensions, currency, punctuation like "1000", "3X3", "24", "DOU")
   * is preserved untouched (never erased, never translated).
   * Always allows Japanese Kana (Hiragana/Katakana) even if sourceLang was left on "zh"
   * so Japanese comic/Pixiv speech bubbles are routed to Japanese->Vietnamese instead of dropped.
   */
  function shouldTranslateOcrText(text, sourceLang) {
    const s = String(text || "").trim();
    if (!s) return false;
    const lang = String(sourceLang || "auto").toLowerCase();
    if (lang === "en") {
      const withoutDims = s.replace(DIMENSION_ONLY_RE, "").trim();
      return /[A-Za-z]{2,}/.test(withoutDims);
    }
    if (KANA_RE.test(s)) {
      return true;
    }
    if (lang === "zh") {
      return HANZI_RE.test(s);
    }
    if (lang === "ja") {
      return CJK_OR_KANA_RE.test(s);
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
        const compact = line.text.replace(/\s+/g, "");
        const noiseMatches = compact.match(/[?？ヽゝ々・_|~^\\/]/g);
        const noiseRatio = (noiseMatches ? noiseMatches.length : 0) / Math.max(1, compact.length);
        let effectiveMin = minConfidence;
        if (cjkCount >= 4 && noiseRatio < 0.25 && (KANA_RE.test(line.text) || line.lockedRegion)) {
          effectiveMin = Math.min(minConfidence, 0.35);
        } else if (line.inBubble && cjkCount >= 2 && noiseRatio < 0.3) {
          effectiveMin = Math.min(minConfidence, 0.25);
        } else if (cjkCount >= 2 && KANA_RE.test(line.text) && noiseRatio < 0.2) {
          effectiveMin = Math.min(minConfidence, 0.42);
        }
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

  function remapContourToFull(contour, tile, fullHeight) {
    if (!Array.isArray(contour) || contour.length === 0) return undefined;
    const safeFullH = Math.max(1, Number(fullHeight) || (tile && tile.height) || 1);
    const tileY = tile && Number.isFinite(Number(tile.y)) ? Number(tile.y) : 0;
    const tileH = tile && Number.isFinite(Number(tile.height)) ? Number(tile.height) : safeFullH;
    return contour.map((pt) => {
      const py = Math.max(0, Math.min(1000, Number(pt[0]) || 0));
      const px = Math.max(0, Math.min(1000, Number(pt[1]) || 0));
      const fullYPx = tileY + (py / 1000) * tileH;
      const normY = Math.max(0, Math.min(1000, (fullYPx / safeFullH) * 1000));
      return [Math.round(normY * 10) / 10, Math.round(px * 10) / 10];
    });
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
   * When `options.onlyCrossTile` is true, blocks originating on the same tile
   * are never merged/deduplicated so adjacent speech bubbles stay distinct.
   */
  function deduplicateTiledBlocks(blocks, options) {
    if (!Array.isArray(blocks) || blocks.length <= 1) return Array.isArray(blocks) ? blocks : [];
    const onlyCrossTile = Boolean(options && options.onlyCrossTile);

    const kept = [];
    for (let i = 0; i < blocks.length; i++) {
      const candidate = blocks[i];
      if (!candidate || !Array.isArray(candidate.bbox)) continue;

      let duplicateIdx = -1;
      for (let j = 0; j < kept.length; j++) {
        const existing = kept[j];
        if (
          onlyCrossTile &&
          Number.isFinite(candidate._tileIdx) &&
          Number.isFinite(existing._tileIdx) &&
          candidate._tileIdx === existing._tileIdx
        ) {
          continue;
        }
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
  function expandVerticalBubbleBox(bbox, boxType, allBboxes, selfIndex, aspectRatio, blockMeta) {
    if (!Array.isArray(bbox) || bbox.length < 4) return bbox;
    if (boxType === "narration" || boxType === "sfx" || boxType === "skip") return bbox.slice();

    const [y1, x1, y2, x2] = bbox;
    const h = Math.max(1, y2 - y1);
    const w = Math.max(1, x2 - x1);

    let nextY1 = y1;
    let nextY2 = y2;
    let nextX1 = x1;
    let nextX2 = x2;

    if (boxType === "banner" && !(blockMeta && blockMeta.inBubble)) {
      const padY = Math.min(12, Math.max(3, Math.round(h * 0.14)));
      // Keep tiny narrow pill tags (e.g. 5号 / 7号 / 耐用型 with w <= 120) tight horizontally so background pills aren't grazed
      const padX = w <= 125 ? Math.min(4, Math.max(1, Math.round(w * 0.02))) : Math.min(10, Math.max(3, Math.round(w * 0.025)));
      let candY1 = y1 > 6 ? Math.max(2, y1 - padY) : y1;
      let candY2 = y2 < 994 ? Math.min(998, y2 + padY) : y2;
      let candX1 = Math.max(2, x1 - padX);
      let candX2 = Math.min(998, x2 + padX);

      if (Array.isArray(allBboxes)) {
        for (let i = 0; i < allBboxes.length; i++) {
          if (i === selfIndex) continue;
          const other = allBboxes[i];
          if (!Array.isArray(other) || other.length < 4) continue;
          const hOv = Math.min(candX2, other[3]) - Math.max(candX1, other[1]);
          const vOvTight = Math.min(y2, other[2]) - Math.max(y1, other[0]);
          if (hOv > 4) {
            if (other[2] <= y1 && other[2] + 3 > candY1) candY1 = Math.min(y1, other[2] + 3);
            if (other[0] >= y2 && other[0] - 3 < candY2) candY2 = Math.max(y2, other[0] - 3);
          }
          if (vOvTight > 2) {
            if (other[3] <= x1 && other[3] + 4 > candX1) candX1 = Math.min(x1, other[3] + 4);
            if (other[1] >= x2 && other[1] - 4 < candX2) candX2 = Math.max(x2, other[1] - 4);
          }
        }
      }
      return [
        Math.round(candY1 * 10) / 10,
        Math.round(candX1 * 10) / 10,
        Math.round(candY2 * 10) / 10,
        Math.round(candX2 * 10) / 10
      ];
    }

    if (
      blockMeta &&
      blockMeta.inBubble &&
      Array.isArray(blockMeta.bubbleBbox) &&
      blockMeta.bubbleBbox.length >= 4 &&
      (!blockMeta.isDarkBubble || blockMeta.boxType !== "narration")
    ) {
      const [by1, bx1, by2, bx2] = blockMeta.bubbleBbox;
      const bw = Math.max(10, bx2 - bx1);
      const bh = Math.max(10, by2 - by1);

      const safeLeft = bx1 + bw * 0.14;
      const safeRight = bx2 - bw * 0.14;
      const safeTop = by1 + bh * 0.045;
      const safeBottom = by2 - bh * 0.045;

      const padY = Math.min(bh * 0.025, Math.max(4, h * 0.025));
      const padX = Math.max(bw * 0.045, w * 0.05);

      if (safeBottom > safeTop + 6) {
        nextY1 = Math.min(y1, Math.max(safeTop, y1 - padY));
        nextY2 = Math.max(y2, Math.min(safeBottom, y2 + padY));
      }

      if ((Number(blockMeta.bubbleClusterCount) || 1) === 1 && safeRight > safeLeft + 10) {
        // Widen to ~68% (64-72%) of the enclosing bubble width while anchoring near original text center
        // and NEVER shrinking/shifting away from the original source text span [x1..x2]
        const bubbleCenter = (bx1 + bx2) / 2;
        const textCenter = (x1 + x2) / 2;
        const anchorCenter =
          textCenter >= safeLeft && textCenter <= safeRight
            ? textCenter * 0.45 + bubbleCenter * 0.55
            : bubbleCenter;
        const halfTarget = (bw * 0.68) / 2;
        let targetX1 = anchorCenter - halfTarget;
        let targetX2 = anchorCenter + halfTarget;
        if (targetX1 < safeLeft) {
          targetX2 = Math.min(safeRight, targetX2 + (safeLeft - targetX1));
          targetX1 = safeLeft;
        }
        if (targetX2 > safeRight) {
          targetX1 = Math.max(safeLeft, targetX1 - (targetX2 - safeRight));
          targetX2 = safeRight;
        }
        nextX1 = Math.min(x1, Math.max(safeLeft, Math.min(targetX1, x1 - padX)));
        nextX2 = Math.max(x2, Math.min(safeRight, Math.max(targetX2, x2 + padX)));
      } else if (safeRight > safeLeft + 10) {
        nextX1 = Math.min(x1, Math.max(safeLeft, x1 - padX));
        nextX2 = Math.max(x2, Math.min(safeRight, x2 + padX));
      }
    } else {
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

      nextX1 = Math.max(4, x1 - maxExpandEachSide);
      nextX2 = Math.min(996, x2 + maxExpandEachSide);
    }

    // Prevent colliding with horizontally adjacent bubbles at the same vertical band
    if (Array.isArray(allBboxes)) {
      for (let i = 0; i < allBboxes.length; i++) {
        if (i === selfIndex) continue;
        const other = allBboxes[i];
        if (!Array.isArray(other) || other.length < 4) continue;
        const vertOverlap = Math.min(nextY2, other[2]) - Math.max(nextY1, other[0]);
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
      Math.round(nextY1 * 10) / 10,
      Math.round(nextX1 * 10) / 10,
      Math.round(nextY2 * 10) / 10,
      Math.round(nextX2 * 10) / 10
    ];
  }

  const VIETNAMESE_SFX_RE =
    /^(?:a{3,}h*!*|u{2,}a*!*|hu+!*|o{2,}!*|e{2,}!*|uỳ?nh+|ram+|am+|bum+|dung+|xoet+|vut+|vu+|phap+|bop+|chat+|cop+|keng+|choang+|cach+|rac+|ao+|xao\s*xac|hahaha+|huhu+|khac+|khu+)[\s!?.~…]*$/i;

  const CJK_SFX_ONLY_RE =
    /^[\u30a0-\u30ff\u30fc\u3001-\u3003!！?？…~～\s]{1,12}$|^(.)\1{2,}[\s!！?？~～]*$|^[轰砰嘭咚哐咔嚓刷唰嗖咻啪哒嗡呜啊呀呃哼呵哈唔喔哦一]{2,}[!！~～…\s]*$/;

  function stripVietnameseDiacritics(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D");
  }

  function isRepetitiveOcrGarbage(sourceText, translatedText) {
    const src = String(sourceText || "").trim();
    const tr = String(translatedText || "").trim();

    // Never flag genuine dialogue/screams with ! or ? (e.g. "おおおおおん!!", "とめでぇ!!")
    if (/[!！?？]/.test(src) && /[\u3040-\u309F]/.test(src)) {
      return false;
    }

    // 1) Repetitive CJK/Kana OCR garbage (e.g. "阿啊啊啊啊啊", "唔啊啊啊", "かかかか", "かゆいかゆい")
    const srcChars = src.replace(/[\s!！?？…~～\-.,，。、・「」『』"'()[\]<>]+/g, "");
    const trAlpha = stripVietnameseDiacritics(tr).toLowerCase().replace(/[\s"'「」『』.,!?]+/g, "");
    if (!/[!！?？]/.test(src) && /^[a-z]{6,}$/.test(trAlpha) && (/([a-z]{2,3})\1{2,}/.test(trAlpha) || /(.)\1{3,}/.test(trAlpha))) {
      return true;
    }
    if (srcChars.length >= 4 && CJK_OR_KANA_RE.test(srcChars)) {
      const uniqueChars = new Set(Array.from(srcChars));
      if (!/[!！?？]/.test(src) && uniqueChars.size / srcChars.length <= 0.35) {
        return true;
      }
      if (/^[轰砰嘭咚哐咔嚓刷唰嗖咻啪哒嗡呜啊呀呃哼呵哈唔喔哦一]{3,}$/.test(srcChars)) {
        return true;
      }
      // Repeating Kana background wall motif (e.g. "かゆいかゆい", "かゆい かゆい・かゆい", "どきどきどき")
      // Preserves short common 4-char reduplicatives like "どれどれ", "いろいろ", "まあまあ" (len === 4)
      if (!/[!！?？。、]/.test(src) && srcChars.length >= 5 && /^[\u3040-\u30FF\u30FC]+$/.test(srcChars)) {
        for (let period = 2; period <= 4; period++) {
          if (srcChars.length < period + 2) continue;
          let matches = 0;
          for (let k = period; k < srcChars.length; k++) {
            if (srcChars[k] === srcChars[k % period]) matches++;
          }
          const comparisons = srcChars.length - period;
          if (matches === comparisons || (comparisons >= 4 && matches / comparisons >= 0.8)) {
            return true;
          }
        }
      }
      // Space/bullet-separated identical short Kana repeats (e.g. "かゆい かゆい かゆい")
      if (!/[!！?？。]/.test(src)) {
        const kanaParts = src.split(/[\s・…~～\-.,，。、]+/).filter(Boolean);
        if (kanaParts.length >= 3) {
          const counts = new Map();
          let topCount = 0;
          for (let p = 0; p < kanaParts.length; p++) {
            const tok = kanaParts[p];
            if (/^[\u3040-\u30FF\u30FC]{2,5}$/.test(tok)) {
              const c = (counts.get(tok) || 0) + 1;
              counts.set(tok, c);
              if (c > topCount) topCount = c;
            }
          }
          if (topCount >= 3 && topCount / kanaParts.length >= 0.65) {
            return true;
          }
        }
      }
    }

    // 2) Repetitive Vietnamese vowel/interjection noise after translation
    //    (e.g. "Á a a a a a á a a a", "Ư a a a", "Ư ư")
    if (tr) {
      const ascii = stripVietnameseDiacritics(tr).toLowerCase();
      const words = ascii
        .replace(/[^a-z0-9\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const compact = words.join("");
      if (compact.length >= 2 && /^[auoeh]+$/.test(compact) && new Set(compact).size <= 2) {
        if (words.length >= 2 || compact.length >= 3) {
          return true;
        }
      }
    }

    return false;
  }

  function isLikelySfxText(sourceText, translatedText) {
    const src = String(sourceText || "").trim();
    const tr = String(translatedText || "").trim();
    if (!src && !tr) return true;
    if (isRepetitiveOcrGarbage(src, tr)) return true;

    const asciiTr = stripVietnameseDiacritics(tr).trim();
    if (VIETNAMESE_SFX_RE.test(asciiTr)) return true;
    if (/[!！?？]/.test(src) && /[\u3040-\u309F]/.test(src)) return false;
    if (CJK_SFX_ONLY_RE.test(src) && tr.split(/\s+/).length <= 4) return true;
    // Repeated short Vietnamese onomatopoeia like "uỳnh uỳnh", "vút vút"
    const words = asciiTr
      .toLowerCase()
      .replace(/[!?.~…,"'-]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length >= 2 && words.length <= 6 && new Set(words).size === 1 && words[0].length <= 5) {
      return true;
    }
    return false;
  }

  function isPointInContour(cy, cx, contour, tol) {
    if (!Array.isArray(contour) || contour.length < 3) return true;
    const pad = Number(tol) || 0;
    // Quick vertical bounds with tolerance
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < contour.length; i++) {
      if (contour[i][0] < minY) minY = contour[i][0];
      if (contour[i][0] > maxY) maxY = contour[i][0];
    }
    if (cy < minY - pad || cy > maxY + pad) return false;
    // Ray-casting test against polygon edges + tolerance check near boundary
    let inside = false;
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const yi = contour[i][0], xi = contour[i][1];
      const yj = contour[j][0], xj = contour[j][1];
      const intersect = (yi > cy) !== (yj > cy) && cx < ((xj - xi) * (cy - yi)) / (yj - yi + 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    if (inside || pad <= 0) return inside;
    for (let i = 0; i < contour.length; i++) {
      if (Math.abs(contour[i][0] - cy) <= pad && Math.abs(contour[i][1] - cx) <= pad) return true;
    }
    return false;
  }

  function isOcrGarbageBlock(rawText, translatedText, inBubble) {
    const raw = String(rawText || "").trim();
    const tr = String(translatedText || "").trim();
    const rawCompact = raw.replace(/\s+/g, "");
    if (!rawCompact && !tr.replace(/\s+/g, "")) return true;

    // Even inside detected regions, pure punctuation with zero letters/digits (e.g. "?", "??", "・" or "か" -> "?") is always garbage
    if (!/[\p{L}\p{N}]/u.test(rawCompact)) return true;
    if (tr && !/[\p{L}\p{N}]/u.test(tr)) return true;

    const cjkMatches = rawCompact.match(/[\u3040-\u30FF\u4E00-\u9FFF]/g);
    const validCjkCount = cjkMatches ? cjkMatches.length : 0;

    const rawAscii = raw.replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    );
    const noisySymbolMatches = rawCompact.match(/[?？ヽゝ々・_|~^\\/[\]]/g);
    let noiseChars = noisySymbolMatches ? noisySymbolMatches.length : 0;
    const latinTokens = rawAscii.match(/\b[A-Za-z]{1,3}\b/g) || [];
    if (CJK_OR_KANA_RE.test(raw) || (tr && CJK_OR_KANA_RE.test(raw) === false && latinTokens.length >= 2)) {
      for (let i = 0; i < latinTokens.length; i++) {
        noiseChars += latinTokens[i].length;
      }
    }
    const noiseRatio = noiseChars / Math.max(1, rawCompact.length);

    // Block obvious OCR hallucinations like "?? 内", "PF ge )", "N?? かん M", "ゝ 良 いび ゝ??? ヵ" even inside bright walls
    if (validCjkCount <= 1 && noiseRatio >= 0.45) return true;
    if (
      validCjkCount <= 3 &&
      latinTokens.length >= 1 &&
      (/[?？()[\]|/\\ヽゝ]/.test(raw) || (latinTokens.length >= 2 && CJK_OR_KANA_RE.test(raw))) &&
      !/\d+\s*[\u4E00-\u9FFF]/.test(rawCompact) &&
      !/^[A-Za-z0-9\s%¥￥$.,+-]{3,}$/.test(rawAscii)
    ) {
      return true;
    }
    if (
      validCjkCount === 0 &&
      /[()[\]|/\\]/.test(raw) &&
      latinTokens.length >= 1 &&
      rawCompact.length <= 14
    ) {
      return true;
    }
    if (latinTokens.length >= 2 && validCjkCount <= 2 && /[?？[\]|/\\ヽゝ]/.test(raw)) return true;
    if (/\?{2,}|？{2,}/.test(raw) && (latinTokens.length >= 1 || validCjkCount <= 4)) return true;
    if (
      /[ヽゝ々]/.test(raw) &&
      (/[?？[\]|/\\]/.test(raw) || latinTokens.length >= 1 || (rawCompact.match(/[ヽゝ々]/g) || []).length >= 2)
    ) {
      return true;
    }
    if (noiseChars >= 4 && (noiseRatio >= 0.28 || latinTokens.length >= 3) && /[?？[\]|/\\ヽゝ]/.test(raw)) {
      return true;
    }
    if (tr) {
      if (/^[?？!！.,。、・\s]{2,}/.test(tr) && tr.length <= 24) return true;
      if (/[ヽゝ]/.test(tr) && (/[?？]/.test(tr) || /\b[A-Za-z]{1,3}\b/.test(tr))) return true;
      const trBracketed = /[[\]|\\]/.test(tr) && validCjkCount <= 3;
      // Split whitespace cleanly so Vietnamese diacritics (e.g. "Bền bỉ") never trigger ASCII \b boundaries
      const trTokens = tr.split(/\s+/).filter(Boolean);
      let trConsonantNoise = 0;
      for (let i = 0; i < trTokens.length; i++) {
        const cleanTok = trTokens[i].replace(/^[.,!?'"()[\]:;«»]+|[.,!?'"()[\]:;«»]+$/g, "");
        if (!cleanTok || /[^\x00-\x7F]/.test(cleanTok)) continue;
        if (/^[bcdfghjklmnpqrstvwxz]{2,}$/i.test(cleanTok)) {
          trConsonantNoise++;
        } else if (
          /^[A-Za-z]{1,2}$/.test(cleanTok) &&
          (/[?？[\]|/\\ヽゝ]/.test(raw) || CJK_OR_KANA_RE.test(raw)) &&
          !/^(?:OK|ok|AI|AG|XL|XS|UV|TV|PC|UI|UX|VS|km|cm|mm|kg|mg|ml|hr)$/i.test(cleanTok)
        ) {
          trConsonantNoise++;
        }
      }
      if (trBracketed || (trConsonantNoise >= 2 && trTokens.length <= 5 && validCjkCount <= 3)) {
        return true;
      }
    }

    // Block repetitive motif hallucinations like "「かかかか" / "\"kakakaka\"" even inside detected white areas
    if (
      isRepetitiveOcrGarbage(raw, tr) &&
      (!inBubble || rawCompact.length <= 10 || /[「『"'()]/.test(raw) || /^[a-z"'«\s]+$/i.test(tr))
    ) {
      return true;
    }

    if (inBubble) return false;

    // NEVER delete genuine text with >= 4 valid CJK/Kana characters and low noise
    if (validCjkCount >= 4 && noiseRatio < 0.25) {
      return false;
    }

    // Preserve short e-commerce quantity/size labels outside bubbles (e.g. "5号", "7号", "3包", "1提", "2倍")
    if (validCjkCount >= 1 && /\d+\s*[\u4E00-\u9FFF]/.test(rawCompact) && noiseRatio < 0.2) {
      return false;
    }

    // 1) Outside-bubble <= 1 valid CJK/Kana char or pure punctuation ("?", "??", "・", "ゆ", "Của")
    if (validCjkCount <= 1) return true;
    if (/^[?？!！.,。、・ヽゝ々~～\-_|/\\()[\]{}:;"'<>]+$/.test(rawCompact)) return true;

    // 2) High OCR noise density (>= 35%) AND fewer than 4 valid CJK/Kana chars
    if (noiseRatio >= 0.35 && validCjkCount < 4) {
      return true;
    }

    return false;
  }

  function normalizeComicBoxType(rawBoxType, rawBlockType, sceneMode, meta) {
    const bt = String(rawBoxType || "").trim().toLowerCase();
    const blk = String(rawBlockType || "").trim().toLowerCase();
    const mode = sceneMode === "ecommerce" ? "ecommerce" : "comic";

    if (bt === "skip" || blk === "skip") return "skip";
    if (mode === "ecommerce") {
      if (bt === "narration" || blk === "narration") return "narration";
      if (bt === "banner") return "banner";
      return "normal";
    }
    if (bt === "sfx" || blk === "sfx") {
      const src = meta && meta.sourceText ? String(meta.sourceText).trim() : "";
      const tr = meta && meta.translatedText ? String(meta.translatedText).trim() : "";
      const inBubble = Boolean(meta && meta.inBubble);
      const isDarkBubble = Boolean(meta && meta.isDarkBubble);
      // Any expression sitting inside a white speech bubble (including handwritten screams or Katakana like ヒュッ)
      // MUST be translated & filled inside its bubble rather than skipped or floated as external SFX!
      if (inBubble && !isDarkBubble && src.length > 0) {
        return /[!！]|[\u30a0-\u30ff]/.test(src) ? "scream" : "normal";
      }
      const looksLikeDialogueSentence =
        src.length > 0 &&
        !isLikelySfxText(src, tr) &&
        (inBubble ||
          /[。？?]$/.test(src) ||
          /(?:ます|です|ません|でした|よ[？?]?|ね[？?]?|て[？?]?|だろ[？?]?)$/.test(src));
      if (looksLikeDialogueSentence) {
        return /[!！]{2,}/.test(src) ? "scream" : "normal";
      }
      return "sfx";
    }
    if (bt === "scream") return "scream";
    if (bt === "whisper") return "whisper";
    if (bt === "narration" || blk === "narration") return "narration";
    if (bt === "banner") return "banner";
    return "normal";
  }

  function classifyBlockBoxType(block, sceneMode) {
    if (!block) return "normal";
    const mode = sceneMode === "ecommerce" ? "ecommerce" : "comic";
    const rawBox = String(block.boxType || "").toLowerCase();
    const rawBlk = String(block.blockType || "").toLowerCase();
    const src = String(block.sourceText || "").trim();
    const tr = String(block.translatedText || "").trim();

    if (rawBox === "skip" || rawBlk === "skip") return "skip";
    if (mode === "ecommerce") {
      if (rawBox === "narration" || rawBlk === "narration") return "narration";
      if (rawBox === "banner") return "banner";
      return "normal";
    }

    if (rawBox === "sfx" || rawBlk === "sfx") return "sfx";
    if (!/[!！?？]/.test(src) && isRepetitiveOcrGarbage(src, tr)) {
      return "sfx";
    }
    if ((rawBox === "banner" || !rawBox) && isLikelySfxText(src, tr)) {
      return "sfx";
    }
    if (rawBox === "scream" || rawBox === "whisper" || rawBox === "narration") {
      return rawBox;
    }

    const combined = `${src} ${tr}`;
    const hasShoutPunct =
      /[!！]{2,}|[!！]\s*[?？]|[?？]\s*[!！]|[!！]/.test(combined) &&
      (/[!!！？]{2,}/.test(combined) ||
        /[ぁぃぅぇぉゃゅょァィゥェォー]{1,3}[!！]+/.test(src) ||
        /(?:やめ|とめ|やめろ|とめて|とめで|ぎゃ|うわ|くそ|ばか|しね|たすけ|だめ|なにごと)/.test(src));
    if (hasShoutPunct && rawBox !== "banner") {
      return "scream";
    }

    const hasWhisperCue =
      (/^[(\[（【…・]+/.test(src) && /[)\]）】…・]+$/.test(src)) ||
      (src.length > 0 && src.length <= 12 && /[…・]{2,}/.test(src) && !/[!！]/.test(combined));
    if (hasWhisperCue && rawBox !== "banner") {
      return "whisper";
    }

    if (rawBox === "banner") return "banner";
    return "normal";
  }

  function filterBlocksBySfx(blocks, includeSfx) {
    if (!Array.isArray(blocks)) return [];
    return blocks.filter((b) => {
      if (!b) return false;
      const boxT = String(b.boxType || "").toLowerCase();
      const blkT = String(b.blockType || b.type || "dialogue").toLowerCase();
      if (boxT === "skip" || blkT === "skip") return false;
      if (includeSfx) return true;
      if (boxT === "sfx" || blkT === "sfx") return false;
      // Preserve shouted dialogue inside a real speech bubble (normal/scream/whisper) even with "!!"
      if ((boxT === "banner" || !boxT) && isLikelySfxText(b.sourceText, b.translatedText)) return false;
      return true;
    });
  }

  /**
   * Perceived linear brightness (0..1) for fast pixel-threshold segmentation.
   */
  function perceivedLuma(r, g, b) {
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function srgbChannelToLinear(c) {
    const v = Math.max(0, Math.min(255, Number(c) || 0)) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  /**
   * Computes true WCAG 2.1 sRGB relative luminance (0..1) of an RGB triplet.
   */
  function relativeLuminance(r, g, b) {
    return (
      0.2126 * srgbChannelToLinear(r) +
      0.7152 * srgbChannelToLinear(g) +
      0.0722 * srgbChannelToLinear(b)
    );
  }

  function wcagContrastRatio(l1, l2) {
    const hi = Math.max(l1, l2) + 0.05;
    const lo = Math.min(l1, l2) + 0.05;
    return hi / lo;
  }

  function parseCssRgbColor(cssStr) {
    if (!cssStr) return null;
    const str = String(cssStr).trim();
    const rgbMatch = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (rgbMatch) {
      return {
        r: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
        g: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
        b: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
        a: rgbMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbMatch[4]))) : 1
      };
    }
    const hex6 = str.match(/^#([0-9a-f]{6})$/i);
    if (hex6) {
      const n = parseInt(hex6[1], 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }
    const hex3 = str.match(/^#([0-9a-f]{3})$/i);
    if (hex3) {
      const h = hex3[1];
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1
      };
    }
    return null;
  }

  function extractGradientRgbStops(gradientStr) {
    if (!gradientStr || typeof gradientStr !== "string") return [];
    const matches = gradientStr.match(/rgba?\([^)]+\)|#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || [];
    const out = [];
    for (let i = 0; i < matches.length; i++) {
      const parsed = parseCssRgbColor(matches[i]);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  function rgbToHex(r, g, b) {
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  /**
   * Contrast Invariant Resolver:
   * Guarantees that every rendered bubble/mask and its text satisfy WCAG >= 4.5:1 contrast,
   * white/bright manga bubbles (or L_bubble >= 0.70 neutral paper) ALWAYS render clean white
   * (#ffffff) with dark ink (#111827), and dark backgrounds ALWAYS render light text (#f8fafc).
   */
  function resolveAccessibleBubbleColors(opts) {
    const o = opts || {};
    const adaptive = o.adaptiveBubbleColors !== false;
    const inBubble = Boolean(o.inBubble);
    const isDarkBubble = Boolean(o.isDarkBubble);
    const isWhisper = Boolean(o.isWhisper);
    const isSfx = Boolean(o.isSfx);
    const boxType = String(o.boxType || "").toLowerCase();

    let maskSource = "fixed-light";
    let rawBg = "rgb(255, 255, 255)";
    let rawGrad = "";

    if (o.forcedMaskBg) {
      rawBg = String(o.forcedMaskBg);
      rawGrad = "";
      maskSource = o.forcedMaskSource ? String(o.forcedMaskSource) : "shared-bubble-mask";
    } else if (adaptive && o.bgColor) {
      rawBg = String(o.bgColor);
      rawGrad = o.bgGradient ? String(o.bgGradient) : "";
      maskSource = rawGrad ? "sampled-gradient" : "sampled-solid";
    }

    let bgRgb = parseCssRgbColor(rawBg);
    if (!bgRgb) {
      bgRgb = { r: 255, g: 255, b: 255, a: 1 };
      rawBg = "rgb(255, 255, 255)";
      rawGrad = "";
      maskSource = "fallback-white";
    }

    let bgLuma = perceivedLuma(bgRgb.r, bgRgb.g, bgRgb.b);
    let bgSat = Math.max(bgRgb.r, bgRgb.g, bgRgb.b) - Math.min(bgRgb.r, bgRgb.g, bgRgb.b);

    // 1) White/bright manga speech bubble or neutral bright paper (L_bubble >= 0.70):
    //    Force crisp #ffffff mask + #111827 text so dark edges/borders never leak dark masks.
    const isWhiteMangaBubble = inBubble && !isDarkBubble && o.imageSceneMode !== "ecommerce";
    const isNeutralBrightPaper = !isDarkBubble && bgLuma >= 0.7 && bgSat <= 32 && boxType !== "sfx";
    if (isWhiteMangaBubble) {
      const wasDarkContaminated = bgLuma < 0.7;
      bgRgb = { r: 255, g: 255, b: 255, a: 1 };
      rawBg = "#ffffff";
      rawGrad = "";
      bgLuma = 1;
      bgSat = 0;
      maskSource = o.forcedMaskBg
        ? maskSource
        : wasDarkContaminated
        ? "clamped-white-bubble"
        : "white-manga-bubble";
    } else if (isNeutralBrightPaper && !o.forcedMaskBg && (!rawGrad || boxType !== "banner")) {
      bgRgb = { r: 255, g: 255, b: 255, a: 1 };
      rawBg = "#ffffff";
      rawGrad = "";
      bgLuma = 1;
      bgSat = 0;
      maskSource = "clamped-bright-paper";
    }

    const bgHex = rgbToHex(bgRgb.r, bgRgb.g, bgRgb.b);
    const bgLumWcag = relativeLuminance(bgRgb.r, bgRgb.g, bgRgb.b);

    // 2) Choose foreground color with guaranteed WCAG contrast >= 4.5:1
    const fgDark = { hex: "#111827", lum: relativeLuminance(17, 24, 39) };
    const fgDarkMax = { hex: "#000000", lum: 0 };
    const fgDarkWhisper = { hex: "#374151", lum: relativeLuminance(55, 65, 81) };
    const fgLight = { hex: "#f8fafc", lum: relativeLuminance(248, 250, 252) };
    const fgLightMax = { hex: "#ffffff", lum: 1 };
    const fgLightWhisper = { hex: "#e2e8f0", lum: relativeLuminance(226, 232, 240) };

    const darkRatio = wcagContrastRatio(bgLumWcag, fgDark.lum);
    const lightRatio = wcagContrastRatio(bgLumWcag, fgLight.lum);
    const isDarkBg = lightRatio > darkRatio;

    let fgHex;
    let fgLum;
    if (isDarkBg) {
      if (isSfx) {
        fgHex = "#ffffff";
        fgLum = 1;
      } else if (isWhisper && wcagContrastRatio(bgLumWcag, fgLightWhisper.lum) >= 4.5) {
        fgHex = fgLightWhisper.hex;
        fgLum = fgLightWhisper.lum;
      } else if (lightRatio >= 4.5) {
        fgHex = fgLight.hex;
        fgLum = fgLight.lum;
      } else {
        fgHex = fgLightMax.hex;
        fgLum = fgLightMax.lum;
      }
    } else {
      if (isSfx) {
        fgHex = "#0f172a";
        fgLum = relativeLuminance(15, 23, 42);
      } else if (isWhisper && wcagContrastRatio(bgLumWcag, fgDarkWhisper.lum) >= 4.5) {
        fgHex = fgDarkWhisper.hex;
        fgLum = fgDarkWhisper.lum;
      } else if (darkRatio >= 4.5) {
        fgHex = fgDark.hex;
        fgLum = fgDark.lum;
      } else {
        fgHex = fgDarkMax.hex;
        fgLum = fgDarkMax.lum;
      }
    }

    // Preserve explicit custom textColor ONLY if it already passes WCAG >= 4.5:1 against final bg
    if (!isSfx && !isWhisper && adaptive && o.textColor && !isWhiteMangaBubble && !isNeutralBrightPaper) {
      const customFg = parseCssRgbColor(o.textColor);
      if (customFg) {
        const customLum = relativeLuminance(customFg.r, customFg.g, customFg.b);
        if (wcagContrastRatio(bgLumWcag, customLum) >= 4.5) {
          fgHex = rgbToHex(customFg.r, customFg.g, customFg.b);
          fgLum = customLum;
        }
      }
    }

    // 3) Validate gradient stops: drop gradient if any stop crosses dark/light polarity or fails WCAG 4.5:1
    let finalGradient = "";
    if (rawGrad && !o.forcedMaskBg) {
      const stops = extractGradientRgbStops(rawGrad);
      if (stops.length >= 2) {
        let gradientSafe = true;
        for (let i = 0; i < stops.length; i++) {
          const stopLum = relativeLuminance(stops[i].r, stops[i].g, stops[i].b);
          const stopIsDark =
            wcagContrastRatio(stopLum, fgLight.lum) > wcagContrastRatio(stopLum, fgDark.lum);
          if (stopIsDark !== isDarkBg || wcagContrastRatio(stopLum, fgLum) < 4.5) {
            gradientSafe = false;
            break;
          }
        }
        if (gradientSafe) {
          finalGradient = rawGrad;
        } else {
          maskSource = "gradient-dropped-low-contrast";
        }
      }
    }

    const contrastRatio = Math.round(wcagContrastRatio(bgLumWcag, fgLum) * 100) / 100;
    const bgRgbCss = `rgb(${bgRgb.r}, ${bgRgb.g}, ${bgRgb.b})`;
    return {
      bgColor: bgRgbCss,
      bgHex,
      bgCss: finalGradient || bgHex,
      bgGradient: finalGradient,
      textColor: fgHex,
      strokeColor: isDarkBg ? "#0b0f19" : "#ffffff",
      isDarkBg,
      bgLuminance: Math.round(bgLumWcag * 1000) / 1000,
      contrastRatio,
      maskSource
    };
  }

  /**
   * Color-Thief style quantized dominant-color extractor from raw RGBA pixels:
   * - For free/banner text (`boxType === "banner"`): samples BOTH interior paper and a 3px exterior halo.
   *   If the interior contains dark glyph ink printed on bright white card paper (e.g. Taobao product
   *   cards beneath a dark colored header), samples the bright paper interior instead of the colored header.
   *   Otherwise samples the exterior halo ring so white glyphs on dark gradient banners stay dark.
   * - For speech bubbles / narration boxes: filters out border/glyph ink so white bubbles & white
   *   narration boxes never inherit black borders or dark panel art.
   * Also tracks top vs bottom dominant colors to emit seamless linear gradients (`bgGradient`)
   * only when both stops share the same dark/light polarity.
   */
  function sampleBubbleColorsFromRgba(rgba, imgW, imgH, bbox, opts) {
    const fallback = {
      bgColor: "#ffffff",
      bgHex: "#ffffff",
      bgGradient: "",
      textColor: "#111827",
      strokeColor: "#ffffff",
      isDarkBg: false,
      bgLuminance: 1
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
    const isBanner = Boolean(opts && (opts.boxType === "banner" || opts.boxType === "sfx"));
    const isSfx = Boolean(opts && opts.boxType === "sfx");
    const samples = [];
    const midY = (y1 + y2) / 2;

    const pushPxTo = (arr, px, py) => {
      const cx = Math.max(0, Math.min(imgW - 1, Math.round(px)));
      const cy = Math.max(0, Math.min(imgH - 1, Math.round(py)));
      const offset = (cy * imgW + cx) * 4;
      if (offset < 0 || offset + 3 >= rgba.length) return;
      const a = rgba[offset + 3];
      if (a < 180) return;
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];
      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      arr.push({
        r,
        g,
        b,
        luma: perceivedLuma(r, g, b),
        sat: maxC - minC,
        isTop: cy <= midY
      });
    };

    const steps = 16;
    const isBrightBubble = Boolean(opts && opts.inBubble && !opts.isDarkBubble);
    const isDarkBubble = Boolean(opts && opts.isDarkBubble);

    if (isBanner) {
      // Sample 4px exterior halo ring
      const haloSamples = [];
      const pad = 4;
      const hx1 = Math.max(0, x1 - pad);
      const hx2 = Math.min(imgW - 1, x2 + pad);
      const hy1 = Math.max(0, y1 - pad);
      const hy2 = Math.min(imgH - 1, y2 + pad);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = hx1 + (hx2 - hx1) * t;
        const sy = hy1 + (hy2 - hy1) * t;
        pushPxTo(haloSamples, sx, hy1);
        pushPxTo(haloSamples, sx, hy2);
        pushPxTo(haloSamples, hx1, sy);
        pushPxTo(haloSamples, hx2, sy);
      }

      // Inspect interior grid to distinguish "dark text on white/cream product card"
      // from "white text printed on a dark/saturated banner" (where white glyphs are NOT background paper!).
      const innerSamples = [];
      const gx1 = Math.min(x2, x1 + Math.max(1, Math.round(w * 0.08)));
      const gx2 = Math.max(x1, x2 - Math.max(1, Math.round(w * 0.08)));
      const gy1 = Math.min(y2, y1 + Math.max(1, Math.round(h * 0.08)));
      const gy2 = Math.max(y1, y2 - Math.max(1, Math.round(h * 0.08)));
      for (let iy = 0; iy <= 6; iy++) {
        const sy = gy1 + ((gy2 - gy1) * iy) / 6;
        for (let ix = 0; ix <= 6; ix++) {
          const sx = gx1 + ((gx2 - gx1) * ix) / 6;
          pushPxTo(innerSamples, sx, sy);
        }
      }

      let innerBrightPaper = 0;
      let innerLightOrMidPaper = 0;
      let innerMidGrayOrPastel = 0;
      let innerDarkInk = 0;
      let innerColoredBackdrop = 0;
      for (let i = 0; i < innerSamples.length; i++) {
        const s = innerSamples[i];
        if (s.luma >= 0.78 && s.sat <= 36) innerBrightPaper++;
        if (s.luma >= 0.46) innerLightOrMidPaper++;
        if (s.luma >= 0.34 && s.luma <= 0.85 && s.sat <= 36) innerMidGrayOrPastel++;
        if (s.luma <= 0.36) innerDarkInk++;
        if (s.sat >= 40 && s.luma <= 0.72) innerColoredBackdrop++;
      }
      let haloBrightCount = 0;
      let haloDarkOrColored = 0;
      let haloLumSum = 0;
      for (let i = 0; i < haloSamples.length; i++) {
        const hs = haloSamples[i];
        haloLumSum += hs.luma;
        if (hs.luma >= 0.76 && hs.sat <= 38) haloBrightCount++;
        if (hs.luma <= 0.58 || hs.sat >= 40) haloDarkOrColored++;
      }
      const innerCount = Math.max(1, innerSamples.length);
      const haloCount = Math.max(1, haloSamples.length);
      const innerBrightRatio = innerBrightPaper / innerCount;
      const innerLightOrMidRatio = innerLightOrMidPaper / innerCount;
      const innerMidGrayRatio = innerMidGrayOrPastel / innerCount;
      const innerDarkRatio = innerDarkInk / innerCount;
      const innerColoredRatio = innerColoredBackdrop / innerCount;
      const haloBrightRatio = haloBrightCount / haloCount;
      const haloDarkColoredRatio = haloDarkOrColored / haloCount;
      const haloMeanLum = haloLumSum / haloCount;

      const isWhiteTextOnDarkOrColorBanner =
        !isSfx &&
        haloDarkColoredRatio >= 0.55 &&
        haloBrightRatio < 0.25 &&
        (innerColoredRatio >= 0.12 || (innerDarkRatio >= 0.22 && haloMeanLum < 0.48));

      // 1) Dark glyphs printed on bright white/light neutral paper: use bright paper pixels
      if (
        !isSfx &&
        !isWhiteTextOnDarkOrColorBanner &&
        innerBrightRatio >= 0.48 &&
        innerColoredRatio < 0.15 &&
        (haloBrightRatio >= 0.28 || (innerDarkRatio >= 0.025 && innerDarkRatio <= 0.36))
      ) {
        for (let i = 0; i < innerSamples.length; i++) {
          if (innerSamples[i].luma >= 0.76 && innerSamples[i].sat <= 38) {
            samples.push(innerSamples[i]);
          }
        }
      } else if (
        !isSfx &&
        !isWhiteTextOnDarkOrColorBanner &&
        ((innerLightOrMidRatio >= 0.45 && innerDarkRatio >= 0.04) ||
          (innerMidGrayRatio >= 0.36 && haloMeanLum < 0.22))
      ) {
        // 2) Dark glyphs on uniform cream/beige/pastel/gray pill (even with dark dashed outline):
        //    sample non-ink interior pixels so dark outlines NEVER turn the pill black (#030303)!
        for (let i = 0; i < innerSamples.length; i++) {
          if (innerSamples[i].luma >= 0.38) {
            samples.push(innerSamples[i]);
          }
        }
      } else {
        for (let i = 0; i < haloSamples.length; i++) samples.push(haloSamples[i]);
      }
    } else if (isBrightBubble) {
      // Bright detected speech bubble: sample inner core (24%..76%) and keep ONLY bright paper pixels
      // so dark coats/hair/panel frames outside oval corners can NEVER turn the bubble dark!
      const coreX1 = Math.round(x1 + w * 0.24);
      const coreX2 = Math.round(x2 - w * 0.24);
      const coreY1 = Math.round(y1 + h * 0.2);
      const coreY2 = Math.round(y2 - h * 0.2);
      for (let iy = 0; iy <= 6; iy++) {
        const sy = coreY1 + ((coreY2 - coreY1) * iy) / 6;
        for (let ix = 0; ix <= 6; ix++) {
          const sx = coreX1 + ((coreX2 - coreX1) * ix) / 6;
          pushPxTo(samples, sx, sy);
        }
      }
      const brightOnly = samples.filter((s) => s.luma >= 0.72);
      if (brightOnly.length === 0) {
        return fallback;
      }
      samples.length = 0;
      for (let i = 0; i < brightOnly.length; i++) samples.push(brightOnly[i]);
    } else {
      // Narration / dark card / normal box: sample inner perimeter + interior grid and filter outlier glyph ink
      const insetX = Math.max(1, Math.round(w * 0.06));
      const insetY = Math.max(1, Math.round(h * 0.06));
      const innerX1 = Math.min(x2, x1 + insetX);
      const innerX2 = Math.max(x1, x2 - insetX);
      const innerY1 = Math.min(y2, y1 + insetY);
      const innerY2 = Math.max(y1, y2 - insetY);
      const rawPool = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = innerX1 + (innerX2 - innerX1) * t;
        const sy = innerY1 + (innerY2 - innerY1) * t;
        pushPxTo(rawPool, sx, innerY1);
        pushPxTo(rawPool, sx, innerY2);
        pushPxTo(rawPool, innerX1, sy);
        pushPxTo(rawPool, innerX2, sy);
      }
      for (let iy = 1; iy <= 5; iy++) {
        const sy = innerY1 + ((innerY2 - innerY1) * iy) / 6;
        for (let ix = 1; ix <= 5; ix++) {
          const sx = innerX1 + ((innerX2 - innerX1) * ix) / 6;
          pushPxTo(rawPool, sx, sy);
        }
      }

      if (isDarkBubble) {
        const darkOnly = rawPool.filter((s) => s.luma <= 0.46);
        const chosen = darkOnly.length >= 6 ? darkOnly : rawPool;
        for (let i = 0; i < chosen.length; i++) samples.push(chosen[i]);
      } else {
        const brightPool = rawPool.filter((s) => s.luma >= 0.46);
        const darkPool = rawPool.filter((s) => s.luma <= 0.38);
        if (rawPool.length > 0 && brightPool.length / rawPool.length >= 0.46) {
          for (let i = 0; i < brightPool.length; i++) samples.push(brightPool[i]);
        } else if (rawPool.length > 0 && darkPool.length / rawPool.length >= 0.52) {
          for (let i = 0; i < darkPool.length; i++) samples.push(darkPool[i]);
        } else {
          for (let i = 0; i < rawPool.length; i++) samples.push(rawPool[i]);
        }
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
      const topLum = relativeLuminance(topDom.r, topDom.g, topDom.b);
      const botLum = relativeLuminance(botDom.r, botDom.g, botDom.b);
      const topDark = wcagContrastRatio(topLum, relativeLuminance(248, 250, 252)) > wcagContrastRatio(topLum, relativeLuminance(17, 24, 39));
      const botDark = wcagContrastRatio(botLum, relativeLuminance(248, 250, 252)) > wcagContrastRatio(botLum, relativeLuminance(17, 24, 39));
      const dist = Math.hypot(topDom.r - botDom.r, topDom.g - botDom.g, topDom.b - botDom.b);
      if (topDark === isDarkBg && botDark === isDarkBg && dist >= 16 && dist <= 135) {
        bgGradient = `linear-gradient(180deg, rgb(${topDom.r}, ${topDom.g}, ${topDom.b}), rgb(${botDom.r}, ${botDom.g}, ${botDom.b}))`;
      }
    }

    const bgHex = rgbToHex(r, g, b);
    return {
      bgColor: `rgb(${r}, ${g}, ${b})`,
      bgHex,
      bgGradient,
      textColor: isDarkBg ? (isSfx ? "#ffffff" : "#f8fafc") : (isSfx ? "#0f172a" : "#111827"),
      strokeColor: isDarkBg ? "#0b0f19" : "#ffffff",
      isDarkBg,
      bgLuminance: Math.round(lum * 1000) / 1000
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
        if (!a || !Array.isArray(a.bbox) || a.blockType === "sfx" || a.boxType === "sfx" || a.boxType === "skip") continue;
        for (let j = i + 1; j < out.length; j++) {
          const b = out[j];
          if (!b || !Array.isArray(b.bbox) || b.blockType === "sfx" || b.boxType === "sfx" || b.boxType === "skip") continue;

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

    const gridW = Math.min(260, Math.max(64, Math.round(imgW / 3)));
    const gridH = Math.min(360, Math.max(64, Math.round(imgH / 3)));
    const total = gridW * gridH;

    // Partition every pixel into its grid cell and check cell samples so even 1px thin
    // oval outlines NEVER slip between grid points and leak into white panels.
    const mask = new Uint8Array(total);
    const lumAt = (x, y) => {
      const o = (y * imgW + x) * 4;
      return (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
    };

    for (let gy = 0; gy < gridH; gy++) {
      const y0 = Math.floor((gy / gridH) * imgH);
      const y1 = Math.min(imgH - 1, Math.max(y0, Math.floor(((gy + 1) / gridH) * imgH) - 1));
      const py = (y0 + y1) >> 1;
      const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 4));
      for (let gx = 0; gx < gridW; gx++) {
        const x0 = Math.floor((gx / gridW) * imgW);
        const x1 = Math.min(imgW - 1, Math.max(x0, Math.floor(((gx + 1) / gridW) * imgW) - 1));
        const px = (x0 + x1) >> 1;
        const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 4));
        const off = (py * imgW + px) * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC - minC;
        const lum = perceivedLuma(r, g, b);

        if (lum >= 0.8 && sat <= 38) {
          let hitsOutline = false;
          // Scan horizontal & vertical midlines through the cell center: seals 1px continuous oval outlines
          // on wide panels without fracturing narrow vertical bubbles (e.g. ヒュッ) on off-axis text strokes.
          for (let sx = x0; sx <= x1 && !hitsOutline; sx++) {
            if (lumAt(sx, py) < 0.72) hitsOutline = true;
          }
          for (let sy = y0; sy <= y1 && !hitsOutline; sy++) {
            if (lumAt(px, sy) < 0.72) hitsOutline = true;
          }
          if (hitsOutline) continue; // Sealed thin 1-2px outline pixel inside this cell
          mask[gy * gridW + gx] = 1;
        } else if (lum <= 0.36 && sat <= 48) {
          mask[gy * gridW + gx] = 2;
        }
      }
    }

    // Bridge 1-cell interior white/glowing text stroke holes inside dark gradient cards (kind === 2)
    // without ever eroding narrow white speech bubbles sitting next to dark outlines.
    const bridgedDark = [];
    for (let gy = 1; gy < gridH - 1; gy++) {
      const rowOff = gy * gridW;
      for (let gx = 1; gx < gridW - 1; gx++) {
        const idx = rowOff + gx;
        if (mask[idx] === 2) continue;
        const l2 = mask[idx - 1] === 2;
        const r2 = mask[idx + 1] === 2;
        const t2 = mask[idx - gridW] === 2;
        const b2 = mask[idx + gridW] === 2;
        const n2 = (l2 ? 1 : 0) + (r2 ? 1 : 0) + (t2 ? 1 : 0) + (b2 ? 1 : 0);
        if (mask[idx] === 0) {
          if ((l2 && r2) || (t2 && b2) || n2 >= 3) {
            bridgedDark.push(idx);
          }
        } else if (mask[idx] === 1) {
          // Only bridge isolated 1-cell white text dots surrounded on >= 3 sides by dark card pixels
          if (n2 >= 3) {
            bridgedDark.push(idx);
          }
        }
      }
    }
    for (let i = 0; i < bridgedDark.length; i++) {
      mask[bridgedDark[i]] = 2;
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
      let touchLeft = false, touchRight = false, touchTop = false, touchBottom = false;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % gridW;
        const cy = (cur / gridW) | 0;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx === 0) touchLeft = true;
        if (cx === gridW - 1) touchRight = true;
        if (cy === 0) touchTop = true;
        if (cy === gridH - 1) touchBottom = true;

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
      const borderEdgesTouched = (touchLeft ? 1 : 0) + (touchRight ? 1 : 0) + (touchTop ? 1 : 0) + (touchBottom ? 1 : 0);
      const touchesBorder = borderEdgesTouched > 0;

      // Ignore tiny speckles or full-page 4-edge backgrounds (allow narrow vertical bubbles like ヒュッ down to 0.0018)
      if (borderEdgesTouched >= 4) continue;
      if (areaRatio < (kind === 1 ? 0.0018 : 0.008) || areaRatio > 0.72) continue;
      if (!touchesBorder && areaRatio > 0.58) continue;
      if (bw > gridW * 0.85 && bh > gridH * 0.85 && touchesBorder) continue;
      if (bw < (kind === 1 && bh >= 8 ? 2 : 3) || bh < 4) continue;
      // Allow spiky shout bubbles down to boxFill >= 0.24 (chord ink check filters blank gaps)
      if (kind === 1 && boxFill < 0.24) continue;

      const bbox = [
        Math.round((minY / gridH) * 1000),
        Math.round((minX / gridW) * 1000),
        Math.round(((maxY + 1) / gridH) * 1000),
        Math.round(((maxX + 1) / gridW) * 1000)
      ];

      // Skip thin outer page margin gutters touching image frame edges (e.g. right strip x >= 94%)
      if (
        kind === 1 &&
        touchesBorder &&
        areaRatio < 0.025 &&
        ((touchRight && bbox[1] >= 940) || (touchLeft && bbox[3] <= 60) || (touchBottom && bbox[0] >= 940))
      ) {
        continue;
      }

      // Dark gradient cards / dark narration boxes: require compact rectangular/card fill (>= 0.72)
      // so irregular black anime hair/clothes/shadows NEVER pose as dark narration boxes.
      if (kind === 2) {
        if (borderEdgesTouched > 1 || areaRatio < 0.008 || areaRatio > 0.45) continue;
        if (touchesBorder && boxFill < 0.78) continue;
        if (bw > gridW * 0.88 || bh > gridH * 0.88) continue;
        if (boxFill < 0.72) continue;
        const darkInk = measureBubbleInkDensity(rgba, imgW, imgH, bbox, true);
        if (!darkInk.hasTextLikeInk) {
          // Keep small solid rectangular dark narration cards only if strictly solid and enclosed
          if (boxFill < 0.86 || touchesBorder || areaRatio > 0.14 || bw > gridW * 0.55 || bh > gridH * 0.55) {
            continue;
          }
        }
      }

      const boxType = kind === 2 || boxFill > 0.86 ? "narration" : "bubble";

      // Extract per-row interior chord bounds [rowMinX..rowMaxX] of the flood-filled component itself
      let contour;
      const rowMinX = new Int16Array(bh);
      const rowMaxX = new Int16Array(bh);
      rowMinX.fill(gridW);
      rowMaxX.fill(-1);
      for (let k = 0; k < tail; k++) {
        const cur = queue[k];
        const cx = cur % gridW;
        const cy = ((cur / gridW) | 0) - minY;
        if (cy >= 0 && cy < bh) {
          if (cx < rowMinX[cy]) rowMinX[cy] = cx;
          if (cx > rowMaxX[cy]) rowMaxX[cy] = cx;
        }
      }

      // Verify interior ink strictly inside the component's own horizontal chords (so concave outer gaps
      // between panel borders and speech ovals NEVER pick up the oval outline as fake "interior ink"!)
      const needInkCheck =
        (touchesBorder &&
          (borderEdgesTouched <= 2
            ? areaRatio > 0.45 || areaRatio > 0.06 || bw > gridW * 0.45 || bh > gridH * 0.45
            : true)) ||
        (!touchesBorder && kind === 1 && imgW >= 320 && imgH >= 320);

      if (touchesBorder && borderEdgesTouched <= 2 && areaRatio > 0.45) continue;

      if (needInkCheck && kind === 1) {
        let compSamples = 0;
        let compInk = 0;
        const isSmallNarrow = bw < 14 || bh < 14;
        const ryStart = Math.max(1, Math.floor(bh * (isSmallNarrow ? 0.08 : 0.12)));
        const ryEnd = Math.min(bh - 2, Math.ceil(bh * (isSmallNarrow ? 0.92 : 0.88)));
        const ryStep = Math.max(1, Math.floor((ryEnd - ryStart + 1) / 36));
        for (let ry = ryStart; ry <= ryEnd; ry += ryStep) {
          const lG = rowMinX[ry];
          const rG = rowMaxX[ry];
          const chordW = rG - lG;
          if (chordW < 2) continue;
          const insetG = chordW >= 5 ? Math.max(1, Math.round(chordW * 0.14)) : Math.min(1, Math.floor(chordW / 3));
          const sxStart = Math.floor(((lG + insetG) / gridW) * imgW);
          const sxEnd = Math.min(imgW - 1, Math.floor(((rG - insetG + 1) / gridW) * imgW));
          const py = Math.min(imgH - 1, Math.floor(((minY + ry + 0.5) / gridH) * imgH));
          const sxStep = Math.max(1, Math.floor((sxEnd - sxStart + 1) / 32));
          for (let sx = sxStart; sx <= sxEnd; sx += sxStep) {
            compSamples++;
            if (lumAt(sx, py) < 0.68) compInk++;
          }
        }
        const minSamples = isSmallNarrow ? 6 : 12;
        const minInk = isSmallNarrow ? 2 : 4;
        if (compSamples < minSamples || compInk < minInk || compInk / compSamples < 0.004) {
          continue;
        }
      }

      // Extract smooth interior contour polygon (up to 22 rows -> 44 vertices) for speech bubbles (and small dark bubbles <= 14% area)
      const buildContourFromRows = (rMinX, rMaxX, offsetY, boxH, boxW) => {
        if (boxH < 4 || boxW < 4) return undefined;
        const sampleCount = Math.min(22, boxH);
        const leftPts = [];
        const rightPts = [];
        for (let s = 0; s < sampleCount; s++) {
          const ry = sampleCount === 1 ? 0 : Math.round((s / (sampleCount - 1)) * (boxH - 1));
          let lX = rMinX[ry];
          let rX = rMaxX[ry];
          for (let d = -1; d <= 1; d++) {
            const nry = ry + d;
            if (nry >= 0 && nry < boxH && rMaxX[nry] >= rMinX[nry]) {
              if (rMinX[nry] < lX) lX = rMinX[nry];
              if (rMaxX[nry] > rX) rX = rMaxX[nry];
            }
          }
          if (rX < lX) continue;
          const yNorm = Math.round(((offsetY + ry + 0.5) / gridH) * 1000 * 10) / 10;
          const inset = rX - lX >= 4 ? 0.28 : 0.12;
          const lNorm = Math.round(((lX + inset) / gridW) * 1000 * 10) / 10;
          const rNorm = Math.round(((rX + 1 - inset) / gridW) * 1000 * 10) / 10;
          leftPts.push([yNorm, lNorm]);
          rightPts.push([yNorm, rNorm]);
        }
        return leftPts.length >= 3 ? leftPts.concat(rightPts.reverse()) : undefined;
      };

      // Distance-Transform Peak Splitting for figure-8 / multi-lobe connected speech bubbles (kind === 1)
      let splitEmitted = false;
      if (kind === 1 && boxType === "bubble" && bw >= 12 && bh >= 12 && tail >= 48) {
        const compMask = new Uint8Array(bw * bh);
        for (let k = 0; k < tail; k++) {
          const cur = queue[k];
          const lx = (cur % gridW) - minX;
          const ly = ((cur / gridW) | 0) - minY;
          compMask[ly * bw + lx] = 1;
        }
        // Fill interior text-stroke holes before DT so text columns NEVER fake multiple peaks inside 1 oval
        const cTotal = bw * bh;
        const cOutside = new Uint8Array(cTotal);
        const cQ = new Int32Array(cTotal);
        let cH = 0;
        let cT = 0;
        const pushCOut = (cIdx) => {
          if (!compMask[cIdx] && !cOutside[cIdx]) {
            cOutside[cIdx] = 1;
            cQ[cT++] = cIdx;
          }
        };
        for (let x = 0; x < bw; x++) {
          pushCOut(x);
          pushCOut((bh - 1) * bw + x);
        }
        for (let y = 1; y < bh - 1; y++) {
          pushCOut(y * bw);
          pushCOut(y * bw + bw - 1);
        }
        while (cH < cT) {
          const cur = cQ[cH++];
          const cx = cur % bw;
          const cy = (cur / bw) | 0;
          if (cx > 0) pushCOut(cur - 1);
          if (cx < bw - 1) pushCOut(cur + 1);
          if (cy > 0) pushCOut(cur - bw);
          if (cy < bh - 1) pushCOut(cur + bw);
        }
        for (let cIdx = 0; cIdx < cTotal; cIdx++) {
          if (!cOutside[cIdx]) compMask[cIdx] = 1;
        }
        const dt = computeMaskDistanceTransform(compMask, bw, bh);

        // Find local distance peaks separated by a true pinched neck
        const rawPeaks = [];
        for (let ly = 2; ly < bh - 2; ly++) {
          for (let lx = 2; lx < bw - 2; lx++) {
            const dVal = dt[ly * bw + lx];
            if (dVal < 5.0) continue;
            let isLocalMax = true;
            for (let dy = -2; dy <= 2 && isLocalMax; dy++) {
              for (let dx = -2; dx <= 2; dx++) {
                if (dt[(ly + dy) * bw + (lx + dx)] > dVal + 0.01) {
                  isLocalMax = false;
                  break;
                }
              }
            }
            if (isLocalMax) rawPeaks.push({ x: lx, y: ly, d: dVal });
          }
        }
        rawPeaks.sort((a, b) => b.d - a.d);

        const peaks = [];
        for (let p = 0; p < rawPeaks.length && peaks.length < 4; p++) {
          const cand = rawPeaks[p];
          let distinct = true;
          for (let q = 0; q < peaks.length; q++) {
            const prev = peaks[q];
            const distPx = Math.hypot(cand.x - prev.x, cand.y - prev.y);
            if (distPx < Math.max(8, Math.min(cand.d, prev.d) * 1.25)) {
              distinct = false;
              break;
            }
            // Check minimum DT along straight bridge between the two lobe centers
            const steps = Math.max(8, Math.ceil(distPx));
            let minBridge = Math.min(cand.d, prev.d);
            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              const bx = Math.round(prev.x + (cand.x - prev.x) * t);
              const by = Math.round(prev.y + (cand.y - prev.y) * t);
              const bd = dt[by * bw + bx];
              if (bd < minBridge) minBridge = bd;
            }
            if (minBridge > Math.min(cand.d, prev.d) * 0.56) {
              distinct = false;
              break;
            }
          }
          if (distinct) peaks.push(cand);
        }

        if (peaks.length >= 2) {
          const lobeCells = peaks.map(() => []);
          for (let k = 0; k < tail; k++) {
            const cur = queue[k];
            const lx = (cur % gridW) - minX;
            const ly = ((cur / gridW) | 0) - minY;
            let bestP = 0;
            let bestScore = Infinity;
            for (let p = 0; p < peaks.length; p++) {
              const pk = peaks[p];
              const dx = lx - pk.x;
              const dy = ly - pk.y;
              const score = (dx * dx + dy * dy) / Math.max(4, pk.d * pk.d);
              if (score < bestScore) {
                bestScore = score;
                bestP = p;
              }
            }
            lobeCells[bestP].push([minX + lx, minY + ly]);
          }

          const validLobes = [];
          for (let p = 0; p < lobeCells.length; p++) {
            const cells = lobeCells[p];
            if (cells.length < 18) continue;
            let lMinX = gridW, lMaxX = 0, lMinY = gridH, lMaxY = 0;
            for (let c = 0; c < cells.length; c++) {
              const cx = cells[c][0];
              const cy = cells[c][1];
              if (cx < lMinX) lMinX = cx;
              if (cx > lMaxX) lMaxX = cx;
              if (cy < lMinY) lMinY = cy;
              if (cy > lMaxY) lMaxY = cy;
            }
            const lbw = lMaxX - lMinX + 1;
            const lbh = lMaxY - lMinY + 1;
            if (lbw < 3 || lbh < 4) continue;
            const lBbox = [
              Math.round((lMinY / gridH) * 1000),
              Math.round((lMinX / gridW) * 1000),
              Math.round(((lMaxY + 1) / gridH) * 1000),
              Math.round(((lMaxX + 1) / gridW) * 1000)
            ];
            const lInk = measureBubbleInkDensity(rgba, imgW, imgH, lBbox, false);
            if (!lInk.hasTextLikeInk) continue;

            const lRowMinX = new Int16Array(lbh);
            const lRowMaxX = new Int16Array(lbh);
            lRowMinX.fill(gridW);
            lRowMaxX.fill(-1);
            for (let c = 0; c < cells.length; c++) {
              const cx = cells[c][0];
              const rcy = cells[c][1] - lMinY;
              if (cx < lRowMinX[rcy]) lRowMinX[rcy] = cx;
              if (cx > lRowMaxX[rcy]) lRowMaxX[rcy] = cx;
            }
            const lContour = buildContourFromRows(lRowMinX, lRowMaxX, lMinY, lbh, lbw);
            validLobes.push({
              bbox: lBbox,
              contour: lContour,
              boxType: "bubble",
              fillRatio: cells.length / Math.max(1, lbw * lbh),
              isDark: false,
              touchesBorder
            });
          }

          if (validLobes.length >= 2) {
            for (let v = 0; v < validLobes.length; v++) {
              bubbles.push(validLobes[v]);
            }
            splitEmitted = true;
          }
        }
      }

      if (!splitEmitted) {
        if ((boxType === "bubble" || (kind === 2 && areaRatio <= 0.14)) && bh >= 4 && bw >= 4) {
          contour = buildContourFromRows(rowMinX, rowMaxX, minY, bh, bw);
        }
        bubbles.push({ bbox, contour, boxType, fillRatio: boxFill, isDark: kind === 2, touchesBorder });
      }
    }

    return bubbles;
  }

  /**
   * 2-pass Chamfer (1, sqrt2) Distance Transform on a binary mask (1 = interior, 0 = border/outside).
   * Returns Float32Array of Euclidean-approximated pixel distances to the nearest 0-pixel or edge.
   */
  function computeMaskDistanceTransform(mask, w, h) {
    const total = w * h;
    const dist = new Float32Array(total);
    if (!mask || w <= 0 || h <= 0) return dist;

    const INF = w + h + 10;
    const DIAG = Math.SQRT2;

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        if (!mask[idx]) {
          dist[idx] = 0;
          continue;
        }
        let d = x === 0 || y === 0 || x === w - 1 || y === h - 1 ? 1 : INF;
        if (x > 0) {
          const cand = dist[idx - 1] + 1;
          if (cand < d) d = cand;
        }
        if (y > 0) {
          const top = idx - w;
          const cand = dist[top] + 1;
          if (cand < d) d = cand;
          if (x > 0) {
            const c2 = dist[top - 1] + DIAG;
            if (c2 < d) d = c2;
          }
          if (x < w - 1) {
            const c3 = dist[top + 1] + DIAG;
            if (c3 < d) d = c3;
          }
        }
        dist[idx] = d;
      }
    }

    for (let y = h - 1; y >= 0; y--) {
      const row = y * w;
      for (let x = w - 1; x >= 0; x--) {
        const idx = row + x;
        let d = dist[idx];
        if (d <= 0) continue;
        if (x < w - 1) {
          const cand = dist[idx + 1] + 1;
          if (cand < d) d = cand;
        }
        if (y < h - 1) {
          const bot = idx + w;
          const cand = dist[bot] + 1;
          if (cand < d) d = cand;
          if (x < w - 1) {
            const c2 = dist[bot + 1] + DIAG;
            if (c2 < d) d = c2;
          }
          if (x > 0) {
            const c3 = dist[bot - 1] + DIAG;
            if (c3 < d) d = c3;
          }
        }
        dist[idx] = d;
      }
    }

    return dist;
  }

  /**
   * Computes the largest safe inscribed rectangle inside a speech-bubble interior mask
   * using a 2-pass Distance Transform so Vietnamese text stays centered at the visual
   * core and never touches dark bubble borders or spiky burst rays.
   */
  function computeSafeInscribedRect(mask, w, h, options) {
    const opts = options || {};
    if (!mask || w <= 0 || h <= 0) {
      return { x: 0, y: 0, width: 0, height: 0, visualCenter: { x: 0, y: 0 }, maxRadius: 0, dist: new Float32Array(0) };
    }

    const dist = opts.dist instanceof Float32Array && opts.dist.length === w * h
      ? opts.dist
      : computeMaskDistanceTransform(mask, w, h);

    let maxRadius = 0;
    for (let i = 0; i < dist.length; i++) {
      if (dist[i] > maxRadius) maxRadius = dist[i];
    }

    if (maxRadius <= 0) {
      return { x: 0, y: 0, width: 0, height: 0, visualCenter: { x: w / 2, y: h / 2 }, maxRadius: 0, dist };
    }

    // Visual center: centroid of deepest core pixels (>= 90% of maxRadius)
    const coreThresh = maxRadius * 0.9;
    let sumCx = 0;
    let sumCy = 0;
    let coreCnt = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (dist[row + x] >= coreThresh) {
          sumCx += x;
          sumCy += y;
          coreCnt++;
        }
      }
    }
    const cx = coreCnt > 0 ? sumCx / coreCnt : w / 2;
    const cy = coreCnt > 0 ? sumCy / coreCnt : h / 2;

    const minPad = opts.marginPx != null
      ? Number(opts.marginPx)
      : Math.max(1.5, Math.min(7, maxRadius * 0.14));
    const safeThresh = Math.min(maxRadius * 0.65, minPad);

    // Largest inscribed rectangle via O(w*h) histogram DP over pixels with dist >= safeThresh
    const heights = new Int32Array(w);
    const stack = new Int32Array(w + 1);
    let bestScore = -1;
    let bestRect = { x: Math.floor(cx), y: Math.floor(cy), width: 1, height: 1 };

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        heights[x] = dist[row + x] >= safeThresh ? heights[x] + 1 : 0;
      }

      let sp = 0;
      for (let x = 0; x <= w; x++) {
        const curH = x < w ? heights[x] : 0;
        while (sp > 0 && heights[stack[sp - 1]] > curH) {
          const barH = heights[stack[--sp]];
          const left = sp > 0 ? stack[sp - 1] + 1 : 0;
          const barW = x - left;
          if (barW >= 2 && barH >= 2) {
            const top = y - barH + 1;
            const area = barW * barH;
            const containsCenter = cx >= left && cx <= x - 1 && cy >= top && cy <= y;
            const aspect = Math.max(barW / barH, barH / barW);
            const aspectWeight = aspect > 4.5 ? 0.72 : aspect > 3 ? 0.9 : 1;
            const score = area * (containsCenter ? 1.25 : 0.85) * aspectWeight;
            if (score > bestScore) {
              bestScore = score;
              bestRect = { x: left, y: top, width: barW, height: barH };
            }
          }
        }
        stack[sp++] = x;
      }
    }

    return {
      x: bestRect.x,
      y: bestRect.y,
      width: bestRect.width,
      height: bestRect.height,
      visualCenter: { x: cx, y: cy },
      maxRadius,
      dist
    };
  }

  /**
   * Multi-seed Center Flood-Fill Snap (pure JS):
   * Samples core 60% of Vision AI bbox to locate the dominant solid paper/box color,
   * runs multi-seed BFS flood-fill bounded within an expanded window around bbox (so open
   * borders never leak onto the whole page), fills enclosed interior text/counter holes,
   * and returns the interior mask, medianBgColor, bubbleBbox, safeBbox, and Distance Transform.
   */
  function snapBoxToBubbleByCenter(rgba, imgW, imgH, bbox, options) {
    const opts = options || {};
    const fallbackResult = {
      mask: new Uint8Array(0),
      dist: new Float32Array(0),
      width: 0,
      height: 0,
      offsetX: 0,
      offsetY: 0,
      bubbleBbox: Array.isArray(bbox) ? bbox.slice(0, 4) : [0, 0, 100, 100],
      safeBbox: Array.isArray(bbox) ? bbox.slice(0, 4) : [0, 0, 100, 100],
      medianBgColor: { r: 255, g: 255, b: 255 },
      isDarkBubble: false,
      isSolidBubble: false
    };

    if (!rgba || imgW < 16 || imgH < 16 || !Array.isArray(bbox) || bbox.length < 4) {
      return fallbackResult;
    }

    const bx1 = Math.max(0, Math.min(imgW - 2, Math.floor((Number(bbox[1]) / 1000) * imgW)));
    const by1 = Math.max(0, Math.min(imgH - 2, Math.floor((Number(bbox[0]) / 1000) * imgH)));
    const bx2 = Math.max(bx1 + 2, Math.min(imgW, Math.ceil((Number(bbox[3]) / 1000) * imgW)));
    const by2 = Math.max(by1 + 2, Math.min(imgH, Math.ceil((Number(bbox[2]) / 1000) * imgH)));
    const bw = bx2 - bx1;
    const bh = by2 - by1;
    if (bw < 6 || bh < 6) return fallbackResult;

    const maxExpandPx = Number(opts.maxExpandPx) > 0 ? Number(opts.maxExpandPx) : 72;
    const expandRatio = Number(opts.expandRatio) > 0 ? Number(opts.expandRatio) : 0.18;
    const expandX = Math.min(maxExpandPx, Math.max(12, Math.round(bw * expandRatio)));
    const expandY = Math.min(maxExpandPx, Math.max(12, Math.round(bh * expandRatio)));

    const winX1 = Math.max(0, bx1 - expandX);
    const winY1 = Math.max(0, by1 - expandY);
    const winX2 = Math.min(imgW, bx2 + expandX);
    const winY2 = Math.min(imgH, by2 + expandY);
    const winW = winX2 - winX1;
    const winH = winY2 - winY1;
    const total = winW * winH;
    if (winW < 6 || winH < 6) return fallbackResult;

    // 1) Sample grid inside the inner 60% core of bbox to find dominant solid background color
    const coreInsetX = Math.floor(bw * 0.2);
    const coreInsetY = Math.floor(bh * 0.2);
    const coreX1 = Math.max(winX1, bx1 + coreInsetX);
    const coreY1 = Math.max(winY1, by1 + coreInsetY);
    const coreX2 = Math.min(winX2 - 1, Math.max(coreX1, bx2 - coreInsetX - 1));
    const coreY2 = Math.min(winY2 - 1, Math.max(coreY1, by2 - coreInsetY - 1));
    const coreW = Math.max(1, coreX2 - coreX1 + 1);
    const coreH = Math.max(1, coreY2 - coreY1 + 1);

    const stepX = Math.max(1, Math.floor(coreW / 10));
    const stepY = Math.max(1, Math.floor(coreH / 10));
    const coreSamples = [];
    const bins = new Map();

    for (let y = coreY1; y <= coreY2; y += stepY) {
      for (let x = coreX1; x <= coreX2; x += stepX) {
        const off = (y * imgW + x) * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        coreSamples.push({ x, y, r, g, b });
        // 16-unit quantization bins (0..15) so slight JPEG noise clusters together
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        let entry = bins.get(key);
        if (!entry) {
          entry = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
          bins.set(key, entry);
        }
        entry.count++;
        entry.sumR += r;
        entry.sumG += g;
        entry.sumB += b;
      }
    }

    if (coreSamples.length === 0) return fallbackResult;

    let bestBin = null;
    for (const entry of bins.values()) {
      if (!bestBin || entry.count > bestBin.count) bestBin = entry;
    }
    const approxR = bestBin.sumR / bestBin.count;
    const approxG = bestBin.sumG / bestBin.count;
    const approxB = bestBin.sumB / bestBin.count;

    // Collect core samples near the dominant cluster to compute exact median RGB
    const bgRs = [];
    const bgGs = [];
    const bgBs = [];
    for (let i = 0; i < coreSamples.length; i++) {
      const s = coreSamples[i];
      const d = Math.abs(s.r - approxR) + Math.abs(s.g - approxG) + Math.abs(s.b - approxB);
      if (d <= 48) {
        bgRs.push(s.r);
        bgGs.push(s.g);
        bgBs.push(s.b);
      }
    }

    const coreDominantRatio = bgRs.length / coreSamples.length;
    if (coreDominantRatio < 0.18) {
      return fallbackResult;
    }

    bgRs.sort((a, b) => a - b);
    bgGs.sort((a, b) => a - b);
    bgBs.sort((a, b) => a - b);
    const mid = bgRs.length >> 1;
    const bgR = bgRs[mid];
    const bgG = bgGs[mid];
    const bgB = bgBs[mid];
    const medianBgColor = { r: bgR, g: bgG, b: bgB };
    const bgLuma = perceivedLuma(bgR, bgG, bgB);
    const bgSat = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);
    const isDarkBubble = bgLuma < 0.36;

    // Reject mid-tone / saturated illustration colors (e.g. skin tones, sky, clothes)
    const isBubbleLikeBg =
      (bgLuma >= 0.88 && bgSat <= 65) ||
      (bgLuma >= 0.80 && bgSat <= 32) ||
      (bgLuma <= 0.28 && bgSat <= 40);
    if (!isBubbleLikeBg) {
      return Object.assign({}, fallbackResult, { medianBgColor, isDarkBubble });
    }

    // 2) Multi-seed BFS flood-fill in bounded window (tighter tolerance on neutral paper to stop at 1px borders)
    const defaultTol = (bgLuma >= 0.88 || bgLuma <= 0.16) && bgSat <= 28 ? 30 : 38;
    const bgTol = Number(opts.bgTolerance) > 0 ? Number(opts.bgTolerance) : defaultTol;
    const seedTol = Math.round(bgTol * 0.6);
    const bgMask = new Uint8Array(total);
    const blockedMask = new Uint8Array(total);

    // Build normalized elliptical Voronoi barriers so touching/figure-8 or diagonal 1-big+1-small
    // adjacent bubbles NEVER bleed into each other or chop diagonally tucked small bubbles.
    const neighbors = Array.isArray(opts.neighborBboxes) ? opts.neighborBboxes : [];
    if (neighbors.length > 0) {
      const selfCx = (bx1 + bx2) / 2;
      const selfCy = (by1 + by2) / 2;
      const selfRx = Math.max(4, bw / 2);
      const selfRy = Math.max(4, bh / 2);

      for (let n = 0; n < neighbors.length; n++) {
        const nb = neighbors[n];
        if (!Array.isArray(nb) || nb.length < 4) continue;
        const ov = computeBoxOverlapMetrics(bbox, nb);
        if (ov.iou >= 0.65) continue;

        const nbX1 = Math.max(0, Math.min(imgW - 1, Math.floor((Number(nb[1]) / 1000) * imgW)));
        const nbY1 = Math.max(0, Math.min(imgH - 1, Math.floor((Number(nb[0]) / 1000) * imgH)));
        const nbX2 = Math.max(nbX1 + 1, Math.min(imgW, Math.ceil((Number(nb[3]) / 1000) * imgW)));
        const nbY2 = Math.max(nbY1 + 1, Math.min(imgH, Math.ceil((Number(nb[2]) / 1000) * imgH)));
        if (nbX2 + 8 < winX1 || nbX1 - 8 >= winX2 || nbY2 + 8 < winY1 || nbY1 - 8 >= winY2) continue;

        const nbCx = (nbX1 + nbX2) / 2;
        const nbCy = (nbY1 + nbY2) / 2;
        const nbRx = Math.max(4, (nbX2 - nbX1) / 2);
        const nbRy = Math.max(4, (nbY2 - nbY1) / 2);

        const gMinX = Math.max(winX1, nbX1 - 8);
        const gMaxX = Math.min(winX2 - 1, nbX2 + 8);
        const gMinY = Math.max(winY1, nbY1 - 8);
        const gMaxY = Math.min(winY2 - 1, nbY2 + 8);

        for (let gy = gMinY; gy <= gMaxY; gy++) {
          const dySelf = (gy - selfCy) / selfRy;
          const dyNb = (gy - nbCy) / nbRy;
          const dySelf2 = dySelf * dySelf;
          const dyNb2 = dyNb * dyNb;
          const row = (gy - winY1) * winW;
          for (let gx = gMinX; gx <= gMaxX; gx++) {
            const dxSelf = (gx - selfCx) / selfRx;
            const dSelf = dxSelf * dxSelf + dySelf2;
            if (dSelf <= 0.35) continue;
            const dxNb = (gx - nbCx) / nbRx;
            const dNb = dxNb * dxNb + dyNb2;
            if (dNb < 0.96 && dNb < dSelf) {
              blockedMask[row + (gx - winX1)] = 1;
            }
          }
        }
      }
    }

    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    // Gather dense seeds across 85% of bbox (avoids dense vertical text columns trapping side pockets)
    const seedInsetX = Math.floor(bw * 0.075);
    const seedInsetY = Math.floor(bh * 0.075);
    const seedX1 = Math.max(winX1, bx1 + seedInsetX);
    const seedY1 = Math.max(winY1, by1 + seedInsetY);
    const seedX2 = Math.min(winX2 - 1, Math.max(seedX1, bx2 - seedInsetX - 1));
    const seedY2 = Math.min(winY2 - 1, Math.max(seedY1, by2 - seedInsetY - 1));
    const seedW = Math.max(1, seedX2 - seedX1 + 1);
    const seedH = Math.max(1, seedY2 - seedY1 + 1);
    const seedStepX = Math.max(1, Math.floor(seedW / 12));
    const seedStepY = Math.max(1, Math.floor(seedH / 12));
    for (let y = seedY1; y <= seedY2; y += seedStepY) {
      const ly = y - winY1;
      for (let x = seedX1; x <= seedX2; x += seedStepX) {
        const lx = x - winX1;
        const idx = ly * winW + lx;
        if (blockedMask[idx]) continue;
        const off = (y * imgW + x) * 4;
        const d = Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB);
        if (d <= seedTol) {
          if (!bgMask[idx]) {
            bgMask[idx] = 1;
            queue[tail++] = idx;
          }
        }
      }
    }

    if (tail === 0) {
      // Fallback: pick closest matching pixel inside 60% core
      let bestIdx = -1;
      let bestD = 9999;
      for (let y = coreY1; y <= coreY2; y++) {
        for (let x = coreX1; x <= coreX2; x++) {
          const idx = (y - winY1) * winW + (x - winX1);
          if (blockedMask[idx]) continue;
          const off = (y * imgW + x) * 4;
          const d = Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB);
          if (d < bestD) {
            bestD = d;
            bestIdx = idx;
          }
        }
      }
      if (bestIdx >= 0 && bestD <= bgTol) {
        bgMask[bestIdx] = 1;
        queue[tail++] = bestIdx;
      }
    }

    if (tail === 0) return fallbackResult;

    while (head < tail) {
      const cur = queue[head++];
      const lx = cur % winW;
      const ly = (cur / winW) | 0;
      const gx = winX1 + lx;
      const gy = winY1 + ly;

      if (lx > 0) {
        const nb = cur - 1;
        if (!bgMask[nb] && !blockedMask[nb]) {
          const off = (gy * imgW + (gx - 1)) * 4;
          if (Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB) <= bgTol) {
            bgMask[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
      if (lx < winW - 1) {
        const nb = cur + 1;
        if (!bgMask[nb] && !blockedMask[nb]) {
          const off = (gy * imgW + (gx + 1)) * 4;
          if (Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB) <= bgTol) {
            bgMask[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
      if (ly > 0) {
        const nb = cur - winW;
        if (!bgMask[nb] && !blockedMask[nb]) {
          const off = ((gy - 1) * imgW + gx) * 4;
          if (Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB) <= bgTol) {
            bgMask[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
      if (ly < winH - 1) {
        const nb = cur + winW;
        if (!bgMask[nb] && !blockedMask[nb]) {
          const off = ((gy + 1) * imgW + gx) * 4;
          if (Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB) <= bgTol) {
            bgMask[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
    }

    // Check how much of the bounded window perimeter the flood touched (detects borderless / wide-open areas)
    let edgeHits = 0;
    for (let x = 0; x < winW; x++) {
      if (bgMask[x]) edgeHits++;
      if (winH > 1 && bgMask[(winH - 1) * winW + x]) edgeHits++;
    }
    for (let y = 1; y < winH - 1; y++) {
      if (bgMask[y * winW]) edgeHits++;
      if (winW > 1 && bgMask[y * winW + winW - 1]) edgeHits++;
    }
    const perimeterTotal = Math.max(1, 2 * winW + Math.max(0, 2 * (winH - 2)));
    const edgeTouchRatio = edgeHits / perimeterTotal;

    // Require minimum flooded area inside bbox (allow dense full-text bubbles like かゆいかゆい)
    if (tail < Math.max(16, bw * bh * 0.1)) {
      return Object.assign({}, fallbackResult, { medianBgColor, isDarkBubble });
    }

    // Wide-open background without an enclosing outline:
    // Only treat as solid paper if uniform near-white or near-black, and clamp mask to bbox
    const wideOpen = edgeTouchRatio > 0.65;
    if (wideOpen) {
      const isUniformPaper = ((bgLuma >= 0.85 || bgLuma <= 0.16) && bgSat <= 32) && coreDominantRatio >= 0.3;
      if (!isUniformPaper) {
        return Object.assign({}, fallbackResult, { medianBgColor, isDarkBubble });
      }
    }

    // 3) Seal interior text strokes inside bbox that touch a bubble/panel border (e.g. spiky scream brush strokes)
    // A thin ink stroke inside bbox flanked on opposite sides by bgMask===1 is sealed so outsideMask cannot walk down it.
    const sealedBg = new Uint8Array(bgMask);
    const sMinX = Math.max(2, bx1 - winX1 - 6);
    const sMaxX = Math.min(winW - 3, bx2 - winX1 + 6);
    const sMinY = Math.max(2, by1 - winY1 - 6);
    const sMaxY = Math.min(winH - 3, by2 - winY1 + 6);
    const spanSearch = 22;
    for (let y = sMinY; y <= sMaxY; y++) {
      const row = y * winW;
      for (let x = sMinX; x <= sMaxX; x++) {
        const idx = row + x;
        if (bgMask[idx]) continue;
        let hasL = false;
        let hasR = false;
        for (let d = 1; d <= spanSearch; d++) {
          if (!hasL && x - d >= 0 && bgMask[row + (x - d)]) hasL = true;
          if (!hasR && x + d < winW && bgMask[row + (x + d)]) hasR = true;
          if (hasL && hasR) break;
        }
        if (hasL && hasR) {
          sealedBg[idx] = 1;
          continue;
        }
        let hasT = false;
        let hasB = false;
        for (let d = 1; d <= spanSearch; d++) {
          if (!hasT && y - d >= 0 && bgMask[(y - d) * winW + x]) hasT = true;
          if (!hasB && y + d < winH && bgMask[(y + d) * winW + x]) hasB = true;
          if (hasT && hasB) break;
        }
        if (hasT && hasB) {
          sealedBg[idx] = 1;
        }
      }
    }

    // 4) Fill interior holes (text strokes & enclosed counters like 口/め/お) via inverse border BFS
    const outsideMask = new Uint8Array(total);
    let oHead = 0;
    let oTail = 0;
    const pushOutside = (idx) => {
      if (!sealedBg[idx] && !outsideMask[idx]) {
        outsideMask[idx] = 1;
        queue[oTail++] = idx;
      }
    };
    for (let x = 0; x < winW; x++) {
      pushOutside(x);
      pushOutside((winH - 1) * winW + x);
    }
    for (let y = 1; y < winH - 1; y++) {
      pushOutside(y * winW);
      pushOutside(y * winW + winW - 1);
    }
    while (oHead < oTail) {
      const cur = queue[oHead++];
      const lx = cur % winW;
      const ly = (cur / winW) | 0;
      if (lx > 0) pushOutside(cur - 1);
      if (lx < winW - 1) pushOutside(cur + 1);
      if (ly > 0) pushOutside(cur - winW);
      if (ly < winH - 1) pushOutside(cur + winW);
    }

    const mask = new Uint8Array(total);
    let minLx = winW;
    let maxLx = 0;
    let minLy = winH;
    let maxLy = 0;
    let interiorArea = 0;

    const clampPad = 2;
    const cMinX = Math.max(0, bx1 - winX1 - clampPad);
    const cMaxX = Math.min(winW - 1, bx2 - winX1 + clampPad);
    const cMinY = Math.max(0, by1 - winY1 - clampPad);
    const cMaxY = Math.min(winH - 1, by2 - winY1 + clampPad);

    for (let y = 0; y < winH; y++) {
      const row = y * winW;
      for (let x = 0; x < winW; x++) {
        const idx = row + x;
        const inside = bgMask[idx] === 1 || outsideMask[idx] === 0;
        if (!inside) continue;
        if (wideOpen && (x < cMinX || x > cMaxX || y < cMinY || y > cMaxY)) continue;
        mask[idx] = 1;
        interiorArea++;
        if (x < minLx) minLx = x;
        if (x > maxLx) maxLx = x;
        if (y < minLy) minLy = y;
        if (y > maxLy) maxLy = y;
      }
    }

    if (interiorArea < Math.max(24, bw * bh * 0.25) || maxLx <= minLx || maxLy <= minLy) {
      return Object.assign({}, fallbackResult, { medianBgColor, isDarkBubble });
    }

    // Check solidity of interior within bbox (complex halftone/patterned artwork fails solidity)
    let bboxInteriorHits = 0;
    for (let y = by1 - winY1; y < by2 - winY1; y++) {
      if (y < 0 || y >= winH) continue;
      const row = y * winW;
      for (let x = bx1 - winX1; x < bx2 - winX1; x++) {
        if (x < 0 || x >= winW) continue;
        if (mask[row + x]) bboxInteriorHits++;
      }
    }
    const bboxCoverage = bboxInteriorHits / Math.max(1, bw * bh);
    if (bboxCoverage < (Number(opts.minSolidCoverage) || 0.24)) {
      return Object.assign({}, fallbackResult, { medianBgColor, isDarkBubble });
    }

    const safeInfo = computeSafeInscribedRect(mask, winW, winH);
    let wipeDist = safeInfo.dist;
    if (neighbors.length > 0) {
      let hasBlocked = false;
      const realMask = new Uint8Array(mask);
      for (let y = 0; y < winH; y++) {
        const gy = winY1 + y;
        const row = y * winW;
        for (let x = 0; x < winW; x++) {
          const idx = row + x;
          if (!blockedMask[idx]) continue;
          const gx = winX1 + x;
          const off = (gy * imgW + gx) * 4;
          const d = Math.abs(rgba[off] - bgR) + Math.abs(rgba[off + 1] - bgG) + Math.abs(rgba[off + 2] - bgB);
          if (d <= bgTol) {
            realMask[idx] = 1;
            hasBlocked = true;
          }
        }
      }
      if (hasBlocked) {
        wipeDist = computeMaskDistanceTransform(realMask, winW, winH);
      }
    }
    const toNormX = (px) => Math.round(((winX1 + px) / imgW) * 1000 * 10) / 10;
    const toNormY = (py) => Math.round(((winY1 + py) / imgH) * 1000 * 10) / 10;

    const bubbleBbox = [
      toNormY(minLy),
      toNormX(minLx),
      toNormY(maxLy + 1),
      toNormX(maxLx + 1)
    ];

    const safeBbox =
      safeInfo.width >= 6 && safeInfo.height >= 6
        ? [
            toNormY(safeInfo.y),
            toNormX(safeInfo.x),
            toNormY(safeInfo.y + safeInfo.height),
            toNormX(safeInfo.x + safeInfo.width)
          ]
        : bbox.slice(0, 4);

    return {
      mask,
      dist: safeInfo.dist,
      wipeDist,
      width: winW,
      height: winH,
      offsetX: winX1,
      offsetY: winY1,
      bubbleBbox,
      safeBbox,
      medianBgColor,
      isDarkBubble,
      isSolidBubble: true
    };
  }

  /**
   * Measures interior ink and edge density inside a candidate bubble bbox (0..1000)
   * while excluding the outer border rim (adaptive 8..12% inset) so blank white regions
   * or solid flat rectangles are never sent to Vision AI.
   */
  function measureBubbleInkDensity(rgba, imgW, imgH, bbox, isDark) {
    const empty = { inkRatio: 0, edgeRatio: 0, inkSamples: 0, totalSamples: 0, hasTextLikeInk: false };
    if (!rgba || !imgW || !imgH || !Array.isArray(bbox) || bbox.length < 4) return empty;

    const px1 = Math.max(0, Math.min(imgW - 1, Math.round((bbox[1] / 1000) * imgW)));
    const py1 = Math.max(0, Math.min(imgH - 1, Math.round((bbox[0] / 1000) * imgH)));
    const px2 = Math.max(px1 + 1, Math.min(imgW - 1, Math.round((bbox[3] / 1000) * imgW)));
    const py2 = Math.max(py1 + 1, Math.min(imgH - 1, Math.round((bbox[2] / 1000) * imgH)));
    const bw = px2 - px1;
    const bh = py2 - py1;
    if (bw < 12 || bh < 12) return empty;

    const insetRatio = Math.min(bw, bh) < 55 ? 0.08 : 0.12;
    const insetX = Math.max(2, Math.round(bw * insetRatio));
    const insetY = Math.max(2, Math.round(bh * insetRatio));
    const ix1 = px1 + insetX;
    const ix2 = px2 - insetX;
    const iy1 = py1 + insetY;
    const iy2 = py2 - insetY;
    if (ix2 - ix1 < 5 || iy2 - iy1 < 5) return empty;

    const step = Math.max(1, Math.floor(Math.max(ix2 - ix1, iy2 - iy1) / 64));
    let totalSamples = 0;
    let inkSamples = 0;
    let edgeSamples = 0;
    let minInkX = ix2;
    let maxInkX = ix1;
    let minInkY = iy2;
    let maxInkY = iy1;

    const lumAt = (x, y) => {
      const off = (y * imgW + x) * 4;
      return (0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]) / 255;
    };

    for (let y = iy1; y < iy2; y += step) {
      for (let x = ix1; x < ix2; x += step) {
        const off = (y * imgW + x) * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const sat = maxC - minC;
        totalSamples++;

        const isInk = isDark
          ? lum > 0.5 || (lum > 0.38 && sat > 36) || maxC >= 168
          : lum < 0.68 || (lum < 0.78 && sat > 36);
        if (isInk) {
          inkSamples++;
          if (x < minInkX) minInkX = x;
          if (x > maxInkX) maxInkX = x;
          if (y < minInkY) minInkY = y;
          if (y > maxInkY) maxInkY = y;
        }

        const nx = Math.min(ix2 - 1, x + step);
        const ny = Math.min(iy2 - 1, y + step);
        const lumR = lumAt(nx, y);
        const lumD = lumAt(x, ny);
        if (Math.abs(lum - lumR) > 0.15 || Math.abs(lum - lumD) > 0.15) {
          edgeSamples++;
        }
      }
    }

    if (totalSamples < 14) return empty;
    const inkRatio = inkSamples / totalSamples;
    const edgeRatio = edgeSamples / totalSamples;
    const spanW = maxInkX - minInkX;
    const spanH = maxInkY - minInkY;
    const hasTextLikeInk =
      inkSamples >= 4 &&
      inkRatio >= 0.004 &&
      inkRatio <= 0.72 &&
      edgeRatio >= 0.004 &&
      (spanW >= 3 || spanH >= 3);

    return { inkRatio, edgeRatio, inkSamples, totalSamples, hasTextLikeInk };
  }

  /**
   * Computes a compact side-callout bbox (0..1000) placed adjacent to an SFX region
   * without overlapping sibling speech bubbles/boxes or overflowing image boundaries.
   */
  function computeSfxAnnotationPlacement(sfxBbox, otherBboxes, textLen) {
    if (!Array.isArray(sfxBbox) || sfxBbox.length < 4) return [0, 0, 40, 120];
    const [sy1, sx1, sy2, sx2] = sfxBbox;
    const sw = Math.max(12, sx2 - sx1);
    const sh = Math.max(12, sy2 - sy1);
    const chars = Math.max(2, Number(textLen) || 6);

    const labelW = Math.max(72, Math.min(200, Math.round(chars * 13 + 22)));
    const labelH = Math.max(30, Math.min(62, Math.round(Math.max(28, Math.min(48, sh * 0.48)))));
    const gap = 8;

    const candidates = [
      // Right side (vertically centered)
      [Math.round((sy1 + sy2 - labelH) / 2), sx2 + gap, Math.round((sy1 + sy2 + labelH) / 2), sx2 + gap + labelW],
      // Left side (vertically centered)
      [Math.round((sy1 + sy2 - labelH) / 2), sx1 - gap - labelW, Math.round((sy1 + sy2 + labelH) / 2), sx1 - gap],
      // Bottom side (horizontally centered)
      [sy2 + gap, Math.round((sx1 + sx2 - labelW) / 2), sy2 + gap + labelH, Math.round((sx1 + sx2 + labelW) / 2)],
      // Top side (horizontally centered)
      [sy1 - gap - labelH, Math.round((sx1 + sx2 - labelW) / 2), sy1 - gap, Math.round((sx1 + sx2 + labelW) / 2)],
      // Bottom-right corner fallback
      [sy2 - labelH, sx2 - labelW, sy2, sx2]
    ];

    const others = Array.isArray(otherBboxes) ? otherBboxes : [];
    let bestBox = null;
    let bestPenalty = Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const outPenalty =
        Math.max(0, 8 - c[0]) * 50 +
        Math.max(0, 8 - c[1]) * 50 +
        Math.max(0, c[2] - 992) * 50 +
        Math.max(0, c[3] - 992) * 50;

      const clampedY1 = Math.max(8, Math.min(992 - labelH, c[0]));
      const clampedX1 = Math.max(8, Math.min(992 - labelW, c[1]));
      const clamped = [clampedY1, clampedX1, clampedY1 + labelH, clampedX1 + labelW];

      let overlapPenalty = 0;
      for (let j = 0; j < others.length; j++) {
        const ob = others[j];
        if (!Array.isArray(ob) || ob.length < 4) continue;
        const iy1 = Math.max(clamped[0], ob[0]);
        const ix1 = Math.max(clamped[1], ob[1]);
        const iy2 = Math.min(clamped[2], ob[2]);
        const ix2 = Math.min(clamped[3], ob[3]);
        if (iy2 > iy1 && ix2 > ix1) {
          overlapPenalty += (iy2 - iy1) * (ix2 - ix1);
        }
      }

      // Slight preference order (right/left/bottom/top) when tie
      const totalPenalty = overlapPenalty * 10 + outPenalty + i * 0.5;
      if (totalPenalty < bestPenalty) {
        bestPenalty = totalPenalty;
        bestBox = clamped;
      }
      if (overlapPenalty === 0 && outPenalty === 0 && i < 4) {
        bestBox = clamped;
        break;
      }
    }

    return bestBox || [Math.max(8, sy1), Math.max(8, sx1), Math.min(992, sy1 + labelH), Math.min(992, sx1 + labelW)];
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

          // Keep distinct detected bubbles or intentionally split staggered lobes separated
          if (
            (a._splitGroupId != null && b._splitGroupId != null && a._splitGroupId !== b._splitGroupId) ||
            (a._bubbleIdx != null &&
              b._bubbleIdx != null &&
              (a._bubbleIdx >= 0 || b._bubbleIdx >= 0) &&
              a._bubbleIdx !== b._bubbleIdx)
          ) {
            continue;
          }
          if (
            typeof opts.hasDarkDividerWallFn === "function" &&
            opts.imageRgba &&
            opts.imgW > 0 &&
            opts.imgH > 0 &&
            opts.hasDarkDividerWallFn(opts.imageRgba, opts.imgW, opts.imgH, a.bbox, b.bbox, { normalized: true })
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
          if (Array.isArray(a.text_bbox) && Array.isArray(b.text_bbox)) {
            merged.text_bbox = [
              Math.round(Math.min(a.text_bbox[0], b.text_bbox[0]) * 10) / 10,
              Math.round(Math.min(a.text_bbox[1], b.text_bbox[1]) * 10) / 10,
              Math.round(Math.max(a.text_bbox[2], b.text_bbox[2]) * 10) / 10,
              Math.round(Math.max(a.text_bbox[3], b.text_bbox[3]) * 10) / 10
            ];
          } else if (Array.isArray(b.text_bbox) && !Array.isArray(a.text_bbox)) {
            merged.text_bbox = b.text_bbox.slice(0, 4);
          }
          if (Array.isArray(a.ocrLineBoxes) || Array.isArray(b.ocrLineBoxes)) {
            merged.ocrLineBoxes = []
              .concat(Array.isArray(a.ocrLineBoxes) ? a.ocrLineBoxes : [])
              .concat(Array.isArray(b.ocrLineBoxes) ? b.ocrLineBoxes : []);
          }
          if (Array.isArray(a._ocrLineBoxesFull) || Array.isArray(b._ocrLineBoxesFull)) {
            merged._ocrLineBoxesFull = []
              .concat(Array.isArray(a._ocrLineBoxesFull) ? a._ocrLineBoxesFull : [])
              .concat(Array.isArray(b._ocrLineBoxesFull) ? b._ocrLineBoxesFull : []);
          }
          if (isBlock) {
            merged.sourceText = mergeTextPair(a, b, true);
            if (a.jp_text != null || b.jp_text != null) {
              merged.jp_text = merged.sourceText;
            }
            if (a.translatedText != null || b.translatedText != null) {
              merged.translatedText = mergeTranslatedPair(a, b);
            }
            if (a.raw_vi_text != null || b.raw_vi_text != null) {
              merged.raw_vi_text = merged.translatedText;
            }
            if (a.final_vi_text != null || b.final_vi_text != null) {
              merged.final_vi_text = merged.translatedText;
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
  const ORPHAN_PUNCT_RE = /^[！!？?…‥・。、〜~ー]+$/;
  const TERMINAL_PUNCT_RE = /[！!？?。…‥」』）\)]$/;
  const PURE_KANA_RE = /^[\u3040-\u30FFー・]+$/;

  /**
   * Re-attaches standalone punctuation boxes (e.g. "!", "!!", "?") emitted separately by OCR
   * to the nearest host dialogue line within ~1.6x character thickness so trailing emphasis and
   * clean bubble coverage are preserved before filtering.
   */
  function attachOrphanPunctuationToLines(lines) {
    if (!Array.isArray(lines) || lines.length < 2) return lines || [];
    const out = lines.map((l) => (l ? Object.assign({}, l, { bbox: Array.isArray(l.bbox) ? l.bbox.slice() : l.bbox }) : l));
    const orphans = [];
    const hosts = [];
    for (let i = 0; i < out.length; i++) {
      const l = out[i];
      if (!l || typeof l.text !== "string" || !Array.isArray(l.bbox) || l.bbox.length < 4) continue;
      const t = l.text.trim();
      if (!t) continue;
      if (ORPHAN_PUNCT_RE.test(t) && t.length <= 4) {
        orphans.push(i);
      } else if (CJK_OR_KANA_RE.test(t) || /[A-Za-z0-9]/.test(t)) {
        hosts.push(i);
      }
    }
    if (orphans.length === 0 || hosts.length === 0) return out;
    const dropSet = new Set();
    for (let oi = 0; oi < orphans.length; oi++) {
      const oIdx = orphans[oi];
      const ob = out[oIdx].bbox;
      const oTh = Math.max(8, Math.min(ob[2] - ob[0], ob[3] - ob[1]));
      let bestHost = -1;
      let bestDist = Infinity;
      for (let hi = 0; hi < hosts.length; hi++) {
        const hIdx = hosts[hi];
        const hb = out[hIdx].bbox;
        const hTh = Math.max(10, Math.min(hb[2] - hb[0], hb[3] - hb[1]));
        const maxGap = Math.max(18, Math.max(oTh, hTh) * 1.65);
        const dx = Math.max(0, ob[1] - hb[3], hb[1] - ob[3]);
        const dy = Math.max(0, ob[0] - hb[2], hb[0] - ob[2]);
        const dist = Math.hypot(dx, dy);
        if (dist <= maxGap && dist < bestDist) {
          bestDist = dist;
          bestHost = hIdx;
        }
      }
      if (bestHost >= 0) {
        const hb = out[bestHost].bbox;
        out[bestHost].text = out[bestHost].text.trim() + out[oIdx].text.trim();
        out[bestHost].bbox = [
          Math.min(hb[0], ob[0]),
          Math.min(hb[1], ob[1]),
          Math.max(hb[2], ob[2]),
          Math.max(hb[3], ob[3])
        ];
        dropSet.add(oIdx);
      }
    }
    if (dropSet.size === 0) return out;
    return out.filter((_, idx) => !dropSet.has(idx));
  }

  /**
   * Filters small vertical ruby/furigana Kana annotations hugging a wider vertical Kanji column
   * so ruby readings do not widen bubble bounding boxes or corrupt Japanese text output.
   */
  function suppressRubyFuriganaLines(lines) {
    if (!Array.isArray(lines) || lines.length < 2) return lines || [];
    const drop = new Array(lines.length).fill(false);
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i];
      const txtA = String(a.text || "").trim();
      if (!PURE_KANA_RE.test(txtA) || txtA.length > 8) continue;
      const ab = a.bbox;
      const aw = Math.max(1, ab[3] - ab[1]);
      const ah = Math.max(1, ab[2] - ab[0]);
      if (aw > 26 || ah <= aw) continue;
      for (let j = 0; j < lines.length; j++) {
        if (i === j || drop[j]) continue;
        const bb = lines[j].bbox;
        const bw = Math.max(1, bb[3] - bb[1]);
        const bh = Math.max(1, bb[2] - bb[0]);
        if (aw >= bw * 0.48 || !HANZI_RE.test(lines[j].text || "")) continue;
        const vOv = Math.min(ab[2], bb[2]) - Math.max(ab[0], bb[0]);
        const hGap = Math.max(0, ab[1] - bb[3], bb[1] - ab[3]);
        if (vOv >= Math.min(ah, bh) * 0.45 && hGap <= bw * 0.75) {
          drop[i] = true;
          break;
        }
      }
    }
    return lines.filter((_, idx) => !drop[idx]);
  }

  /**
   * Clean-room post-merge utterance & conjoined-lobe splitter (MIT XianScan clustering rules).
   * Resolves conjoined double speech bubbles (figure-8 lobes or staggered touching ovals)
   * even when YOLO instance segmentation returns a single enclosing bubble contour.
   */
  function splitGroupByLobesAndUtterances(group) {
    if (!Array.isArray(group) || group.length <= 1) return [group];
    const lineMetrics = group.map((line) => {
      const bb = line.bbox;
      const h = Math.max(4, bb[2] - bb[0]);
      const w = Math.max(4, bb[3] - bb[1]);
      return {
        line,
        x1: bb[1],
        y1: bb[0],
        x2: bb[3],
        y2: bb[2],
        w,
        h,
        cx: (bb[1] + bb[3]) / 2,
        cy: (bb[0] + bb[2]) / 2,
        th: Math.max(10, Math.min(w, h)),
        isVert: h > w * 1.15
      };
    });

    const thValues = lineMetrics.map((m) => m.th).sort((a, b) => a - b);
    const medianTh = thValues[thValues.length >> 1] || 18;
    const vertCount = lineMetrics.filter((m) => m.isVert).length;
    const majorityVert = vertCount * 2 >= lineMetrics.length;

    if (majorityVert) {
      // Manga reading order: Right-to-Left (X descending), then Top-to-Bottom (Y ascending)
      const sorted = lineMetrics.slice().sort((a, b) => {
        const dx = b.x1 - a.x1;
        if (Math.abs(dx) >= 15) return dx;
        return a.y1 - b.y1;
      });

      const parts = [];
      let sub = [];
      let prev = null;
      const minCenterShift = Math.max(25, medianTh * 0.85);
      const minTopStagger = Math.max(30, medianTh * 1.2);
      const maxOpposingShrink = medianTh * 0.5;

      for (let i = 0; i < sorted.length; i++) {
        const cur = sorted[i];
        if (prev) {
          const prevText = String(prev.line.text || "").trim();
          const endsWithTerm = TERMINAL_PUNCT_RE.test(prevText);
          const horizStep = Math.abs(cur.x1 - prev.x1);
          const horizGap = Math.max(0, prev.x1 - cur.x2, cur.x1 - prev.x2);
          const topStagger = cur.y1 - prev.y1;
          const botStagger = cur.y2 - prev.y2;
          const sameColGap = Math.max(0, cur.y1 - prev.y2, prev.y1 - cur.y2);
          const centerShiftY = cur.cy - prev.cy;
          const overlapY = Math.min(prev.y2, cur.y2) - Math.max(prev.y1, cur.y1);
          const gapBetween = overlapY <= 0 ? Math.max(0, cur.y1 - prev.y2, prev.y1 - cur.y2) : 0;

          const isSameColSplit =
            horizStep < 18 &&
            (sameColGap >= Math.max(22, medianTh * 1.35) ||
              (endsWithTerm && sameColGap >= Math.max(12, medianTh * 1.0)));

          const isLobeShift =
            Math.abs(centerShiftY) >= Math.max(1, 0.35 * Math.min(prev.h, cur.h));

          // Conjoined figure-8 bubbles separated by an inter-lobe gutter + top/center offset
          // (works even when trailing punctuation '。' is dropped by OCR)
          const isGapLobeSplit =
            horizGap >= Math.max(26, medianTh * 0.85) &&
            (Math.abs(topStagger) >= Math.max(22, medianTh * 0.75) || Math.abs(centerShiftY) >= Math.max(24, medianTh * 0.75));

          const isSmallGapPunctLobeSplit =
            horizGap >= Math.max(16, medianTh * 0.65) &&
            endsWithTerm &&
            (Math.abs(topStagger) >= Math.max(18, medianTh * 0.7) || Math.abs(centerShiftY) >= Math.max(22, medianTh * 0.7));

          // Guard against false-splitting adjacent wrapped columns inside one tall oval (small horizGap + high vertical overlap)
          const hasSeparatedLobeGeometry =
            horizGap >= Math.max(15, medianTh * 0.6) ||
            overlapY < Math.min(prev.h, cur.h) * 0.48;

          const hasDistinctVerticalShift =
            hasSeparatedLobeGeometry &&
            ((Math.abs(topStagger) >= 20 && Math.abs(botStagger) >= 20) ||
              (horizGap >= Math.max(12, medianTh * 0.55) && (Math.abs(topStagger) >= 15 || Math.abs(botStagger) >= 25)) ||
              (overlapY <= 0 && gapBetween >= Math.max(6, medianTh * 0.45)));

          const isPunctLobeSplit =
            horizStep >= 15 &&
            endsWithTerm &&
            isLobeShift &&
            Math.abs(centerShiftY) >= minCenterShift &&
            hasDistinctVerticalShift;

          const isDownShift =
            topStagger >= minTopStagger &&
            botStagger >= -maxOpposingShrink &&
            centerShiftY >= minCenterShift;

          const isUpShift =
            topStagger <= -minTopStagger &&
            botStagger <= maxOpposingShrink &&
            centerShiftY <= -minCenterShift;

          const isExtremeBoxTranslation =
            horizStep >= 15 && hasSeparatedLobeGeometry && isLobeShift && (isDownShift || isUpShift);

          if ((isSameColSplit || isGapLobeSplit || isSmallGapPunctLobeSplit || isPunctLobeSplit || isExtremeBoxTranslation) && sub.length > 0) {
            parts.push(sub.map((m) => m.line));
            sub = [];
          }
        }
        sub.push(cur);
        prev = cur;
      }
      if (sub.length > 0) parts.push(sub.map((m) => m.line));
      return parts.length >= 2 ? parts : [group];
    }

    // Horizontal CJK/Latin utterance splitting: sort Top-to-Bottom, then Left-to-Right
    const sortedH = lineMetrics.slice().sort((a, b) => {
      const dy = a.cy - b.cy;
      if (Math.abs(dy) >= medianTh * 0.5) return dy;
      return a.x1 - b.x1;
    });
    const hParts = [];
    let hSub = [];
    let hPrev = null;
    for (let i = 0; i < sortedH.length; i++) {
      const cur = sortedH[i];
      if (hPrev) {
        const prevText = String(hPrev.line.text || "").trim();
        const endsWithTerm = TERMINAL_PUNCT_RE.test(prevText);
        const vGap = Math.max(0, cur.y1 - hPrev.y2, hPrev.y1 - cur.y2);
        const hGap = Math.max(0, cur.x1 - hPrev.x2, hPrev.x1 - cur.x2);
        const vOv = Math.min(hPrev.y2, cur.y2) - Math.max(hPrev.y1, cur.y1);
        const hOv = Math.min(hPrev.x2, cur.x2) - Math.max(hPrev.x1, cur.x1);
        const isVertBreak =
          vOv <= 0 &&
          (vGap >= Math.max(24, medianTh * 1.4) ||
            (endsWithTerm && vGap >= Math.max(12, medianTh * 0.95)));
        const isSideBySideBreak =
          hOv <= 0 &&
          hGap >= Math.max(24, medianTh * 1.5) &&
          (endsWithTerm || Math.abs(cur.cy - hPrev.cy) >= Math.max(20, medianTh * 0.9));
        if ((isVertBreak || isSideBySideBreak) && hSub.length > 0) {
          hParts.push(hSub.map((m) => m.line));
          hSub = [];
        }
      }
      hSub.push(cur);
      hPrev = cur;
    }
    if (hSub.length > 0) hParts.push(hSub.map((m) => m.line));
    return hParts.length >= 2 ? hParts : [group];
  }

  function clusterOcrLinesToBubbles(ocrLines, detectedBubbles, sourceLang, options) {
    if (!Array.isArray(ocrLines) || ocrLines.length === 0) return [];
    const clusterOpts = options || {};
    const dividerWallFn =
      typeof clusterOpts.hasDarkDividerWallFn === "function" &&
      clusterOpts.imageRgba &&
      clusterOpts.imgW > 0 &&
      clusterOpts.imgH > 0
        ? (boxA, boxB) =>
            clusterOpts.hasDarkDividerWallFn(
              clusterOpts.imageRgba,
              clusterOpts.imgW,
              clusterOpts.imgH,
              boxA,
              boxB,
              { normalized: true }
            )
        : null;

    const withAttachedPunct = attachOrphanPunctuationToLines(ocrLines);
    const filteredLines = filterOcrLines(withAttachedPunct, {
      minConfidence: MIN_OCR_CONFIDENCE,
      sourceLang: sourceLang || "auto"
    });
    if (filteredLines.length === 0) return [];

    function findBubbleIdxForCenter(cy, cx, lineBox) {
      if (!Array.isArray(detectedBubbles)) return -1;
      let matchedIdx = -1;
      let smallestArea = Infinity;
      let bestContainment = 0;
      for (let b = 0; b < detectedBubbles.length; b++) {
        const db = detectedBubbles[b];
        const bb = db.bbox;
        const tol = db.isDark ? 0 : 3;
        if (cy >= bb[0] - tol && cy <= bb[2] + tol && cx >= bb[1] - tol && cx <= bb[3] + tol) {
          if (Array.isArray(db.contour) && db.contour.length >= 6 && !isPointInContour(cy, cx, db.contour, 6)) {
            continue;
          }
          let containment = 1;
          if (Array.isArray(lineBox)) {
            const ov = computeBoxOverlapMetrics(lineBox, bb);
            containment = ov.containment;
            if (db.isDark && containment < 0.72) continue;
            if (!db.isDark && containment < 0.5) continue;
          }
          const area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
          if (containment > bestContainment + 0.05 || (Math.abs(containment - bestContainment) <= 0.05 && area < smallestArea)) {
            bestContainment = containment;
            smallestArea = area;
            matchedIdx = b;
          }
        }
      }
      return matchedIdx;
    }

    const rawMapped = filteredLines.map((l) => {
      const bb = [Number(l.bbox[0]), Number(l.bbox[1]), Number(l.bbox[2]), Number(l.bbox[3])];
      const ownerIdx = findBubbleIdxForCenter((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, bb);
      return {
        text: l.text.trim(),
        bbox: bb,
        score: normalizeOcrConfidence(l),
        inBubble: Boolean(l.inBubble) || ownerIdx >= 0,
        _bubbleIdx: ownerIdx,
        lockedRegion: Boolean(l.lockedRegion)
      };
    });
    const preMergedLines = rawMapped.some((l) => l.lockedRegion)
      ? rawMapped
      : mergeOverlappingAndAdjacentBoxes(rawMapped, {
          iouThreshold: 0.3,
          containmentThreshold: 0.6,
          mergeAdjacentSameRow: false,
          imageRgba: clusterOpts.imageRgba,
          imgW: clusterOpts.imgW,
          imgH: clusterOpts.imgH,
          hasDarkDividerWallFn: clusterOpts.hasDarkDividerWallFn
        });

    const validLines = suppressRubyFuriganaLines(
      preMergedLines.map((l) => ({
        text: l.text.trim(),
        bbox: l.bbox.slice(),
        _bubbleIdx: l._bubbleIdx != null ? l._bubbleIdx : -1,
        lockedRegion: Boolean(l.lockedRegion)
      }))
    );

    if (validLines.length === 0) return [];

    // Refresh bubble index if line lacks explicit pre-merge owner tag
    for (let i = 0; i < validLines.length; i++) {
      if (validLines[i]._bubbleIdx == null || validLines[i]._bubbleIdx < 0) {
        const bb = validLines[i].bbox;
        validLines[i]._bubbleIdx = findBubbleIdxForCenter((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, bb);
      }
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
            const seedDb = detectedBubbles && detectedBubbles[seedBubbleIdx];
            const horizOverlap = Math.min(union[3], b[3]) - Math.max(union[1], b[1]);
            const vertOverlap = Math.min(union[2], b[2]) - Math.max(union[0], b[0]);
            const vertGap = Math.max(0, Math.max(b[0] - union[2], union[0] - b[2]));
            const horizGap = Math.max(0, Math.max(b[1] - union[3], union[1] - b[3]));
            if (seedDb && seedDb.fromYolo) {
              // Instance-segmented YOLO speech bubble: merge all sibling columns inside this bubble instance
              if (horizGap <= Math.max(32, avgColW * 1.45) && vertGap <= 40) {
                shouldMerge = true;
              }
            } else if (isVertGroup) {
              const unionH = Math.max(4, union[2] - union[0]);
              const maxHorizGap = Math.max(16, Math.min(34, avgColW * 0.95));
              const alignedTop = Math.abs(union[0] - b[0]) <= Math.max(unionH, candH) * 0.45;
              const maxColVertGap = Math.max(24, avgColW * 0.85);
              if (
                (alignedTop && vertOverlap > Math.min(unionH, candH) * 0.35 && horizGap <= maxHorizGap) ||
                (horizOverlap > Math.min(avgColW, candW) * 0.4 && vertGap <= maxColVertGap)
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

          if (shouldMerge && dividerWallFn) {
            for (let g = 0; g < group.length; g++) {
              if (dividerWallFn(group[g].bbox, b)) {
                shouldMerge = false;
                break;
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

      const subGroups = isLocked ? [group] : splitGroupByLobesAndUtterances(group);
      for (let sg = 0; sg < subGroups.length; sg++) {
        const sub = subGroups[sg];
        if (!sub || sub.length === 0) continue;
        const subUnion = sub[0].bbox.slice();
        for (let g = 1; g < sub.length; g++) {
          const sb = sub[g].bbox;
          if (sb[0] < subUnion[0]) subUnion[0] = sb[0];
          if (sb[1] < subUnion[1]) subUnion[1] = sb[1];
          if (sb[2] > subUnion[2]) subUnion[2] = sb[2];
          if (sb[3] > subUnion[3]) subUnion[3] = sb[3];
        }
        const ordered = sortLinesInsideBubble(sub);
        let lineHSum = 0;
        for (let g = 0; g < sub.length; g++) {
          lineHSum += Math.max(8, sub[g].bbox[2] - sub[g].bbox[0]);
        }
        const meanLineH = lineHSum / Math.max(1, sub.length);
        const clampedLineScale = Math.min(meanLineH, 32);
        const padFreeY = isLocked ? 1.5 : Math.min(3, Math.max(1, Math.round(clampedLineScale * 0.08)));
        const padFreeX = isLocked ? 1.5 : Math.min(4, Math.max(2, Math.round(clampedLineScale * 0.1)));
        const tight = [
          Math.max(0, Math.round((subUnion[0] - padFreeY) * 10) / 10),
          Math.max(0, Math.round((subUnion[1] - padFreeX) * 10) / 10),
          Math.min(1000, Math.round((subUnion[2] + padFreeY) * 10) / 10),
          Math.min(1000, Math.round((subUnion[3] + padFreeX) * 10) / 10)
        ];

        const finalBbox = tight;
        const boxType = isLocked && seedBubbleIdx >= 0 ? "bubble" : "banner";
        const blockType = "dialogue";

        const clusterBubbleIdx = findBubbleIdxForCenter((subUnion[0] + subUnion[2]) / 2, (subUnion[1] + subUnion[3]) / 2, subUnion);
        const splitGroupId = subGroups.length >= 2 ? `split-${clusters.length}` : undefined;
        clusters.push({
          sourceText: joinClusterOcrLines(ordered),
          bbox: finalBbox,
          union: subUnion.slice(),
          tight,
          boxType,
          blockType,
          lineCount: ordered.length,
          ocrLineBoxes: ordered.map((l) => l.bbox.slice()),
          lockedRegion: isLocked,
          _bubbleIdx: clusterBubbleIdx,
          _splitGroupId: splitGroupId
        });
      }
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
          ocrLineBoxes: c.ocrLineBoxes,
          lockedRegion: true,
          inBubble: c._bubbleIdx >= 0,
          bubbleBbox: db && Array.isArray(db.bbox) ? db.bbox.slice() : undefined,
          bubbleContour: db && Array.isArray(db.contour) ? db.contour.map((p) => p.slice()) : undefined,
          sourceAnchorBbox: c.tight.slice(),
          bubbleClusterCount: c._bubbleIdx >= 0 ? bubbleClusterCounts.get(c._bubbleIdx) || 1 : 0,
          isDarkBubble: Boolean(db && db.isDark),
          _bubbleIdx: c._bubbleIdx,
          _splitGroupId: c._splitGroupId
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
          // Hug the original text footprint tightly inside enclosed bubbles, but never chop overhanging text spans
          const safeInY = Math.round(dbH * 0.03);
          const safeInX = Math.round(dbW * 0.03);
          const padOverflow = 12;
          finalBbox = [
            c.tight[0] < dbBox[0] - padOverflow ? c.tight[0] : Math.max(dbBox[0] + safeInY, c.tight[0]),
            c.tight[1] < dbBox[1] - padOverflow ? c.tight[1] : Math.max(dbBox[1] + safeInX, c.tight[1]),
            c.tight[2] > dbBox[2] + padOverflow ? c.tight[2] : Math.min(dbBox[2] - safeInY, c.tight[2]),
            c.tight[3] > dbBox[3] + padOverflow ? c.tight[3] : Math.min(dbBox[3] - safeInX, c.tight[3])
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
          ocrLineBoxes: c.ocrLineBoxes,
          lockedRegion: Boolean(c.lockedRegion),
          inBubble: true,
          bubbleBbox: dbBox.slice(),
          bubbleContour: Array.isArray(db.contour) ? db.contour.map((p) => p.slice()) : undefined,
          sourceAnchorBbox: c.tight.slice(),
          bubbleClusterCount: countInDb,
          isDarkBubble: Boolean(db.isDark),
          _bubbleIdx: idx,
          _splitGroupId: c._splitGroupId
        };
      }
      return {
        sourceText: c.sourceText,
        bbox: c.bbox,
        boxType: c.boxType,
        blockType: c.blockType,
        lineCount: c.lineCount,
        ocrLineBoxes: c.ocrLineBoxes,
        lockedRegion: Boolean(c.lockedRegion),
        inBubble: false,
        _bubbleIdx: -1,
        _splitGroupId: c._splitGroupId
      };
    });

    const mergedFinalized = mergeOverlappingAndAdjacentBoxes(finalized, {
      iouThreshold: 0.3,
      containmentThreshold: 0.6,
      mergeAdjacentSameRow: true,
      imageRgba: clusterOpts.imageRgba,
      imgW: clusterOpts.imgW,
      imgH: clusterOpts.imgH,
      hasDarkDividerWallFn: clusterOpts.hasDarkDividerWallFn
    }).map((b) => {
      const cleaned = Object.assign({}, b);
      delete cleaned._bubbleIdx;
      delete cleaned._splitGroupId;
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

  /**
   * Computes an adaptive Otsu stroke mask for a cropped RGBA patch (width x height),
   * separating foreground glyph strokes (dark on light OR light on dark) from artwork
   * and dilating by `dilatePx` (2..4px) to swallow anti-aliased edges and outlines.
   */
  function extractStrokeMaskOtsu(rgba, patchW, patchH, options) {
    const opts = options || {};
    const total = patchW * patchH;
    const mask = new Uint8Array(total);
    if (!rgba || total <= 0) return { mask, isBgLight: true, otsuThresh: 127 };

    const gray = new Uint8Array(total);
    const hist = new Int32Array(256);
    let borderSum = 0;
    let borderCnt = 0;

    for (let y = 0; y < patchH; y++) {
      const row = y * patchW;
      const isEdgeY = y <= 1 || y >= patchH - 2;
      for (let x = 0; x < patchW; x++) {
        const idx = row + x;
        const off = idx * 4;
        const g = Math.min(255, Math.max(0, Math.round(0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2])));
        gray[idx] = g;
        hist[g]++;
        if (isEdgeY || x <= 1 || x >= patchW - 2) {
          borderSum += g;
          borderCnt++;
        }
      }
    }

    const avgBorder = borderCnt > 0 ? borderSum / borderCnt : 127;
    const isBgLight = avgBorder >= 120;

    // 1D Otsu threshold across the interior box
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0;
    let wB = 0;
    let varMax = 0;
    let otsuThresh = 127;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const varBetween = wB * wF * (mB - mF) * (mB - mF);
      if (varBetween > varMax) {
        varMax = varBetween;
        otsuThresh = t;
      }
    }

    // Clamp threshold safely away from flat monochrome background noise
    const safeThresh = isBgLight
      ? Math.min(otsuThresh, Math.max(30, avgBorder - 28))
      : Math.max(otsuThresh, Math.min(225, avgBorder + 28));

    const innerPadX = Math.max(2, Math.floor(patchW * 0.04));
    const innerPadY = Math.max(2, Math.floor(patchH * 0.04));
    const rawMask = new Uint8Array(total);
    let hitCount = 0;

    for (let y = innerPadY; y < patchH - innerPadY; y++) {
      const row = y * patchW;
      for (let x = innerPadX; x < patchW - innerPadX; x++) {
        const idx = row + x;
        const g = gray[idx];
        const isInk = isBgLight ? g <= safeThresh : g >= safeThresh;
        if (isInk) {
          rawMask[idx] = 1;
          hitCount++;
        }
      }
    }

    // Guard against huge solid artwork dark coats flooding (> 58% of inner patch)
    const innerArea = Math.max(1, (patchW - innerPadX * 2) * (patchH - innerPadY * 2));
    if (hitCount === 0 || hitCount / innerArea > 0.58) {
      return { mask, isBgLight, otsuThresh: safeThresh, empty: true };
    }

    const dilatePx = Math.max(2, Math.min(4, Number(opts.dilatePx) || 2));
    const rSq = dilatePx * dilatePx + 1;
    for (let y = 0; y < patchH; y++) {
      const row = y * patchW;
      for (let x = 0; x < patchW; x++) {
        if (!rawMask[row + x]) continue;
        const y0 = Math.max(1, y - dilatePx);
        const y1 = Math.min(patchH - 2, y + dilatePx);
        const x0 = Math.max(1, x - dilatePx);
        const x1 = Math.min(patchW - 2, x + dilatePx);
        for (let ny = y0; ny <= y1; ny++) {
          const dy = ny - y;
          const nRow = ny * patchW;
          for (let nx = x0; nx <= x1; nx++) {
            const dx = nx - x;
            if (dx * dx + dy * dy <= rSq) {
              mask[nRow + nx] = 1;
            }
          }
        }
      }
    }

    return { mask, isBgLight, otsuThresh: safeThresh, empty: false };
  }

  /**
   * Telea (2004) Fast Marching Method (FMM) inpainting over a small RGBA patch.
   * Mutates `rgba` in place across pixels where `mask[i] === 1`, preserving border pixels
   * and smoothly diffusing surrounding colors & gradients inward.
   */
  function inpaintTeleaFMMPatch(rgba, width, height, mask, radius) {
    if (!rgba || !mask || width <= 2 || height <= 2) return 0;
    const rad = Math.max(2, Math.min(6, Number(radius) || 3));
    const FLAG_KNOWN = 0;
    const FLAG_BAND = 1;
    const FLAG_INSIDE = 2;
    const INF = 1e6;

    const pw = width + 2;
    const ph = height + 2;
    const pTotal = pw * ph;
    const flags = new Uint8Array(pTotal);
    const dists = new Float32Array(pTotal);

    // Typed binary min-heap for FMM priority queue
    let cap = Math.min(pTotal, 16384);
    let hVals = new Float32Array(cap);
    let hIdxs = new Int32Array(cap);
    let hLen = 0;
    const heapPush = (v, idx) => {
      if (hLen >= cap) {
        cap *= 2;
        const nv = new Float32Array(cap);
        const ni = new Int32Array(cap);
        nv.set(hVals);
        ni.set(hIdxs);
        hVals = nv;
        hIdxs = ni;
      }
      let i = hLen++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hVals[p] <= v) break;
        hVals[i] = hVals[p];
        hIdxs[i] = hIdxs[p];
        i = p;
      }
      hVals[i] = v;
      hIdxs[i] = idx;
    };
    const heapPop = () => {
      if (hLen === 0) return -1;
      const top = hIdxs[0];
      const lv = hVals[--hLen];
      const li = hIdxs[hLen];
      if (hLen > 0) {
        let i = 0;
        const half = hLen >> 1;
        while (i < half) {
          let left = (i << 1) + 1;
          const right = left + 1;
          if (right < hLen && hVals[right] < hVals[left]) left = right;
          if (lv <= hVals[left]) break;
          hVals[i] = hVals[left];
          hIdxs[i] = hIdxs[left];
          i = left;
        }
        hVals[i] = lv;
        hIdxs[i] = li;
      }
      return top;
    };

    let maskedCount = 0;
    for (let y = 1; y <= height; y++) {
      const pRow = y * pw;
      const mRow = (y - 1) * width;
      for (let x = 1; x <= width; x++) {
        const pIdx = pRow + x;
        if (mask[mRow + x - 1]) {
          flags[pIdx] = FLAG_INSIDE;
          dists[pIdx] = INF;
          maskedCount++;
        }
      }
    }
    if (maskedCount === 0) return 0;

    for (let y = 1; y <= height; y++) {
      const pRow = y * pw;
      for (let x = 1; x <= width; x++) {
        const pIdx = pRow + x;
        if (flags[pIdx] === FLAG_KNOWN) {
          if (
            flags[pIdx - 1] === FLAG_INSIDE ||
            flags[pIdx + 1] === FLAG_INSIDE ||
            flags[pIdx - pw] === FLAG_INSIDE ||
            flags[pIdx + pw] === FLAG_INSIDE
          ) {
            flags[pIdx] = FLAG_BAND;
            heapPush(0, pIdx);
          }
        }
      }
    }

    const solveEikonal = (i1, j1, i2, j2) => {
      const id1 = i1 * pw + j1;
      const id2 = i2 * pw + j2;
      const a1 = dists[id1];
      const a2 = dists[id2];
      const m = a1 < a2 ? a1 : a2;
      const k1 = flags[id1] !== FLAG_INSIDE;
      const k2 = flags[id2] !== FLAG_INSIDE;
      if (k1 && k2) {
        const diff = Math.abs(a1 - a2);
        if (diff >= 1) return 1 + m;
        const det = 2 - diff * diff;
        return 0.5 * (a1 + a2 + Math.sqrt(det > 0 ? det : 0));
      }
      if (k1) return 1 + a1;
      if (k2) return 1 + a2;
      return 1 + m;
    };

    const dR = [-1, 0, 1, 0];
    const dC = [0, -1, 0, 1];
    let painted = 0;

    while (hLen > 0) {
      const pIdx = heapPop();
      if (pIdx < 0) break;
      const py = (pIdx / pw) | 0;
      const px = pIdx % pw;
      flags[pIdx] = FLAG_KNOWN;

      for (let k = 0; k < 4; k++) {
        const ny = py + dR[k];
        const nx = px + dC[k];
        if (ny < 1 || ny > height || nx < 1 || nx > width) continue;
        const nIdx = ny * pw + nx;
        if (flags[nIdx] !== FLAG_INSIDE) continue;

        const d1 = solveEikonal(ny - 1, nx, ny, nx - 1);
        const d2 = solveEikonal(ny + 1, nx, ny, nx - 1);
        const d3 = solveEikonal(ny - 1, nx, ny, nx + 1);
        const d4 = solveEikonal(ny + 1, nx, ny, nx + 1);
        const sol = Math.min(d1, d2, d3, d4);
        dists[nIdx] = sol;

        const fR = flags[ny * pw + (nx + 1)] !== FLAG_INSIDE;
        const fL = flags[ny * pw + (nx - 1)] !== FLAG_INSIDE;
        const gx = fR && fL
          ? (dists[ny * pw + (nx + 1)] - dists[ny * pw + (nx - 1)]) * 0.5
          : fR ? dists[ny * pw + (nx + 1)] - sol : fL ? sol - dists[ny * pw + (nx - 1)] : 0;

        const fD = flags[(ny + 1) * pw + nx] !== FLAG_INSIDE;
        const fU = flags[(ny - 1) * pw + nx] !== FLAG_INSIDE;
        const gy = fD && fU
          ? (dists[(ny + 1) * pw + nx] - dists[(ny - 1) * pw + nx]) * 0.5
          : fD ? dists[(ny + 1) * pw + nx] - sol : fU ? sol - dists[(ny - 1) * pw + nx] : 0;

        let sR = 0, sG = 0, sB = 0, wSum = 0;
        const y0 = Math.max(1, ny - rad);
        const y1 = Math.min(height, ny + rad);
        const x0 = Math.max(1, nx - rad);
        const x1 = Math.min(width, nx + rad);
        const rSqLimit = rad * rad;

        for (let qy = y0; qy <= y1; qy++) {
          const dy = ny - qy;
          const qpRow = qy * pw;
          const imgRow = (qy - 1) * width;
          for (let qx = x0; qx <= x1; qx++) {
            const dx = nx - qx;
            const d2Sq = dx * dx + dy * dy;
            if (d2Sq === 0 || d2Sq > rSqLimit) continue;
            const qPIdx = qpRow + qx;
            if (flags[qPIdx] === FLAG_INSIDE) continue;

            const distLen = Math.sqrt(d2Sq);
            const dirDot = Math.abs(dx * gx + dy * gy);
            const dirW = dirDot > 1e-5 ? dirDot / distLen : 1e-3;
            const dstW = 1 / (d2Sq * distLen);
            const levW = 1 / (1 + Math.abs(dists[qPIdx] - sol));
            const weight = dirW * dstW * levW;

            const qOff = (imgRow + (qx - 1)) * 4;
            sR += rgba[qOff] * weight;
            sG += rgba[qOff + 1] * weight;
            sB += rgba[qOff + 2] * weight;
            wSum += weight;
          }
        }

        if (wSum > 0) {
          const dstOff = ((ny - 1) * width + (nx - 1)) * 4;
          rgba[dstOff] = Math.min(255, Math.max(0, Math.round(sR / wSum)));
          rgba[dstOff + 1] = Math.min(255, Math.max(0, Math.round(sG / wSum)));
          rgba[dstOff + 2] = Math.min(255, Math.max(0, Math.round(sB / wSum)));
          rgba[dstOff + 3] = 255;
          painted++;
        }

        flags[nIdx] = FLAG_BAND;
        heapPush(sol, nIdx);
      }
    }
    return painted;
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

  /**
   * Generates a clockwise 2D ellipse or rounded rectangle polygon contour in local coordinates.
   */
  function generateEllipseContour(width, height, radius, segments) {
    const w = Math.max(4, Number(width) || 4);
    const h = Math.max(4, Number(height) || 4);
    const maxR = Math.min(w, h) * 0.5;
    const r = radius != null ? Math.max(0, Math.min(maxR, Number(radius))) : maxR;
    if (r <= 0.5) {
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h }
      ];
    }
    const pts = [];
    if (r >= maxR * 0.92) {
      const n = Math.max(16, segments || 32);
      const cx = w * 0.5;
      const cy = h * 0.5;
      for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n;
        pts.push({ x: cx + cx * Math.cos(a), y: cy + cy * Math.sin(a) });
      }
      return pts;
    }
    const cornerSteps = 4;
    const corners = [
      { cx: w - r, cy: r, start: -Math.PI / 2 },
      { cx: w - r, cy: h - r, start: 0 },
      { cx: r, cy: h - r, start: Math.PI / 2 },
      { cx: r, cy: r, start: Math.PI }
    ];
    for (let c = 0; c < corners.length; c++) {
      const cor = corners[c];
      for (let i = 0; i <= cornerSteps; i++) {
        const a = cor.start + (Math.PI / 2) * (i / cornerSteps);
        pts.push({ x: cor.cx + r * Math.cos(a), y: cor.cy + r * Math.sin(a) });
      }
    }
    return pts;
  }

  /**
   * Extracts a clean closed 2D perimeter polygon [{x, y}] from a binary interior bubble mask
   * in image-space pixel coordinates (offsetX + lx, offsetY + ly).
   */
  function extractMaskContourPolygon(mask, w, h, offsetX, offsetY, maxPoints) {
    if (!mask || w < 2 || h < 2) return null;
    const ox = Number(offsetX) || 0;
    const oy = Number(offsetY) || 0;
    const leftPts = [];
    const rightPts = [];
    for (let y = 0; y < h; y++) {
      const rOff = y * w;
      let firstX = -1;
      let lastX = -1;
      for (let x = 0; x < w; x++) {
        if (mask[rOff + x]) {
          if (firstX < 0) firstX = x;
          lastX = x;
        }
      }
      if (firstX >= 0) {
        leftPts.push({ x: ox + firstX, y: oy + y + 0.5 });
        if (lastX > firstX) {
          rightPts.push({ x: ox + lastX + 1, y: oy + y + 0.5 });
        }
      }
    }
    if (leftPts.length + rightPts.length < 6) return null;
    // Build clockwise outer boundary: left edge goes bottom->top, right edge goes top->bottom
    const closed = rightPts.concat(leftPts.slice().reverse());
    const cap = Math.max(16, maxPoints || 36);
    if (closed.length <= cap) return closed;
    const step = closed.length / cap;
    const sampled = [];
    for (let i = 0; i < cap; i++) {
      sampled.push(closed[Math.min(closed.length - 1, Math.floor(i * step))]);
    }
    return sampled;
  }

  /**
   * Sutherland-Hodgman polygon half-plane clipper: retains points where x*nx + y*ny <= offset.
   */
  function clipPolygonHalfPlane(polygon, nx, ny, offset) {
    if (!Array.isArray(polygon) || polygon.length < 3) return [];
    const EPS = 1e-5;
    const output = [];
    let prev = polygon[polygon.length - 1];
    let prevDist = prev.x * nx + prev.y * ny - offset;
    for (let i = 0; i < polygon.length; i++) {
      const cur = polygon[i];
      const curDist = cur.x * nx + cur.y * ny - offset;
      const prevIn = prevDist <= EPS;
      const curIn = curDist <= EPS;
      if (prevIn !== curIn) {
        const denom = prevDist - curDist;
        if (Math.abs(denom) > EPS) {
          const t = prevDist / denom;
          output.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
        }
      }
      if (curIn) output.push({ x: cur.x, y: cur.y });
      prev = cur;
      prevDist = curDist;
    }
    return output;
  }

  /**
   * Partitions a shared container polygon among multiple utterance anchor centers using
   * Voronoi perpendicular bisector half-plane clipping with sibling gap clearance.
   */
  function partitionBubblePolygonsVoronoi(containerPoly, anchorCenters, siblingGap) {
    if (!Array.isArray(anchorCenters) || anchorCenters.length === 0) return [];
    if (!Array.isArray(containerPoly) || containerPoly.length < 3) {
      return anchorCenters.map(() => containerPoly);
    }
    const halfGap = Math.max(0, siblingGap != null ? Number(siblingGap) * 0.5 : 3);
    const cells = [];
    for (let i = 0; i < anchorCenters.length; i++) {
      let cell = containerPoly.map((p) => ({ x: p.x, y: p.y }));
      const si = anchorCenters[i];
      for (let j = 0; j < anchorCenters.length; j++) {
        if (i === j || cell.length < 3) continue;
        const sj = anchorCenters[j];
        const dx = sj.x - si.x;
        const dy = sj.y - si.y;
        const len = Math.hypot(dx, dy);
        if (len < 1e-3) continue;
        const nx = dx / len;
        const ny = dy / len;
        const midX = (si.x + sj.x) * 0.5;
        const midY = (si.y + sj.y) * 0.5;
        const offset = midX * nx + midY * ny - halfGap;
        const clipped = clipPolygonHalfPlane(cell, nx, ny, offset);
        if (clipped.length >= 3) {
          cell = clipped;
        }
      }
      cells.push(cell.length >= 3 ? cell : containerPoly);
    }
    return cells;
  }

  function pointInPolygonXY(x, y, poly) {
    if (!Array.isArray(poly) || poly.length < 3) return true;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const inter = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
      if (inter) inside = !inside;
    }
    return inside;
  }

  /**
   * Intersects a polygon contour with horizontal scanline y using half-open edge crossings.
   */
  function polygonInlineSpans(contour, y) {
    if (!Array.isArray(contour) || contour.length < 3) return [];
    const crossings = [];
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i];
      const b = contour[(i + 1) % contour.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        crossings.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
      }
    }
    crossings.sort((m, n) => m - n);
    const spans = [];
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      spans.push([crossings[i], crossings[i + 1]]);
    }
    return spans;
  }

  /**
   * 2D Contour Scanline Typesetter (clean-room Koharu scanline profile layout).
   * Binary-searches the largest fontSize where every wrapped line of `text` fits strictly
   * inside the curved polygon's 5-point scanline chord widths with guaranteed wall clearance.
   */
  function layoutTextInBubbleContour(contourPoly, text, measureWidthFn, options) {
    const opts = options || {};
    const clean = String(text || "").trim().replace(/\s+/g, " ");
    const words = clean.split(" ").filter(Boolean);
    const minFont = opts.minFont != null ? Number(opts.minFont) : 8;
    const maxFont = opts.maxFont != null ? Number(opts.maxFont) : 26;
    const linePitch = opts.linePitch != null ? Number(opts.linePitch) : 1.22;

    let poly = Array.isArray(contourPoly) && contourPoly.length >= 3 ? contourPoly : null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    if (poly) {
      for (let i = 0; i < poly.length; i++) {
        if (poly[i].x < minX) minX = poly[i].x;
        if (poly[i].x > maxX) maxX = poly[i].x;
        if (poly[i].y < minY) minY = poly[i].y;
        if (poly[i].y > maxY) maxY = poly[i].y;
      }
    } else {
      minX = 0; maxX = opts.width || 120;
      minY = 0; maxY = opts.height || 80;
      poly = generateEllipseContour(maxX, maxY);
    }
    const frameW = Math.max(8, maxX - minX);
    const frameH = Math.max(8, maxY - minY);
    const measure =
      typeof measureWidthFn === "function"
        ? measureWidthFn
        : (str, fs) => String(str || "").length * fs * 0.56;

    if (words.length === 0) {
      return {
        fontSize: Math.max(minFont, 12),
        lineHeight: 15,
        lines: [],
        bounds: { minX, minY, maxX, maxY },
        overflowed: false
      };
    }

    function tryLayoutAtSize(fontSize, allowForceBreak) {
      const airX = opts.airX != null ? Number(opts.airX) : Math.max(4, Math.min(11, fontSize * 0.42));
      const airY = opts.airY != null ? Number(opts.airY) : Math.max(4, Math.min(11, fontSize * 0.42));
      const topY = minY + airY;
      const botY = maxY - airY;
      const lineH = fontSize * linePitch;
      const inkH = fontSize * 0.92;
      const usableH = botY - topY;
      if (usableH < inkH) return null;

      const maxLines = Math.max(1, Math.min(24, Math.floor((usableH - inkH) / lineH) + 1));

      // Try increasing line counts until words fit strictly inside each row's contour chords
      for (let numLines = 1; numLines <= maxLines; numLines++) {
        const blockH = inkH + (numLines - 1) * lineH;
        const originY = topY + (usableH - blockH) * 0.5;
        const rowSlots = [];
        let geometryValid = true;

        for (let li = 0; li < numLines; li++) {
          const y0 = originY + li * lineH;
          let safeL = -Infinity;
          let safeR = Infinity;
          for (let s = 0; s <= 4; s++) {
            const sy = y0 + (inkH * s) / 4;
            const spans = polygonInlineSpans(poly, sy);
            let bestSpan = null;
            let bestW = 0;
            for (let k = 0; k < spans.length; k++) {
              const sw = spans[k][1] - spans[k][0];
              if (sw > bestW) {
                bestW = sw;
                bestSpan = spans[k];
              }
            }
            if (!bestSpan) {
              geometryValid = false;
              break;
            }
            if (bestSpan[0] + airX > safeL) safeL = bestSpan[0] + airX;
            if (bestSpan[1] - airX < safeR) safeR = bestSpan[1] - airX;
          }
          if (!geometryValid || safeR - safeL < fontSize * 1.1) {
            geometryValid = false;
            break;
          }
          rowSlots.push({
            left: safeL,
            right: safeR,
            width: safeR - safeL,
            cx: (safeL + safeR) * 0.5,
            cy: y0 + inkH * 0.5,
            yTop: y0
          });
        }
        if (!geometryValid || rowSlots.length !== numLines) continue;

        // Pack words into rowSlots[0..numLines-1] with balanced slack preference
        const totalWordW = measure(clean, fontSize);
        const totalSlotW = rowSlots.reduce((sum, s) => sum + s.width, 0);
        if (totalWordW > totalSlotW * 1.05 && numLines < maxLines) continue;

        const avgSlotFill = Math.min(1, totalWordW / Math.max(1, totalSlotW));
        const packedLines = [];
        let wIdx = 0;
        let overflowed = false;

        for (let li = 0; li < numLines && wIdx < words.length; li++) {
          const slotW = rowSlots[li].width * 0.96;
          // Target balanced line fill slightly narrower on outer rows if plenty of space remains
          const remSlots = Math.max(1, numLines - li);
          const remText = words.slice(wIdx).join(" ");
          const remW = measure(remText, fontSize);
          const balCap =
            remW > slotW
              ? Math.min(slotW, Math.max(slotW * 0.72, (remW / remSlots) * 1.12))
              : slotW;

          let line = words[wIdx];
          if (measure(line, fontSize) > slotW) {
            if (!allowForceBreak) {
              overflowed = true;
              break;
            }
            // Last-resort character split inside ultra-narrow bubbles so word stays inside wall
            wIdx++;
            let chunk = "";
            for (let ch = 0; ch < line.length; ch++) {
              if (measure(chunk + line[ch], fontSize) <= slotW || !chunk) {
                chunk += line[ch];
              } else {
                packedLines.push({ text: chunk, slot: rowSlots[li] });
                chunk = line[ch];
                li++;
                if (li >= numLines) {
                  overflowed = true;
                  break;
                }
              }
            }
            if (overflowed) break;
            if (chunk) packedLines.push({ text: chunk, slot: rowSlots[li] });
            continue;
          }
          wIdx++;
          while (wIdx < words.length) {
            const cand = line + " " + words[wIdx];
            const cw = measure(cand, fontSize);
            if (cw <= slotW && (li === numLines - 1 || cw <= balCap || avgSlotFill >= 0.85)) {
              line = cand;
              wIdx++;
            } else {
              break;
            }
          }
          packedLines.push({ text: line, slot: rowSlots[li] });
        }

        if (!overflowed && wIdx >= words.length) {
          // Re-center vertically based on actually used line count
          const usedN = packedLines.length;
          const usedBlockH = inkH + (usedN - 1) * lineH;
          const usedStartY = topY + (usableH - usedBlockH) * 0.5;
          const positioned = [];
          for (let li = 0; li < usedN; li++) {
            const y0 = usedStartY + li * lineH;
            let bestL = -Infinity;
            let bestR = Infinity;
            for (let s = 0; s <= 4; s++) {
              const spans = polygonInlineSpans(poly, y0 + (inkH * s) / 4);
              const best = spans.reduce((b, sp) => (!b || sp[1] - sp[0] > b[1] - b[0] ? sp : b), null);
              if (best) {
                if (best[0] + airX > bestL) bestL = best[0] + airX;
                if (best[1] - airX < bestR) bestR = best[1] - airX;
              }
            }
            const safeW = bestR > bestL ? (bestR - bestL) * 0.96 : packedLines[li].slot.width;
            const safeCx = bestR > bestL ? (bestL + bestR) * 0.5 : packedLines[li].slot.cx;
            if (measure(packedLines[li].text, fontSize) > safeW * 1.01) {
              overflowed = true;
              break;
            }
            positioned.push({
              text: packedLines[li].text,
              x: safeCx,
              y: y0 + inkH * 0.5,
              cx: safeCx,
              cy: y0 + inkH * 0.5,
              maxWidth: safeW
            });
          }
          if (!overflowed) {
            return {
              fontSize,
              lineHeight: lineH,
              lines: positioned,
              bounds: { minX, minY, maxX, maxY },
              overflowed: false
            };
          }
        }
      }
      return null;
    }

    // Binary search largest fitting fontSize in [minFont .. capMax]
    const areaCap = Math.min(maxFont, Math.max(minFont + 2, Math.sqrt((frameW * frameH) / Math.max(8, clean.length)) * 1.55));
    let low = minFont;
    let high = Math.max(minFont, areaCap);
    let best = null;

    const hiTry = tryLayoutAtSize(high, false);
    if (hiTry) {
      best = hiTry;
    } else {
      for (let iter = 0; iter < 12; iter++) {
        const mid = (low + high) * 0.5;
        const res = tryLayoutAtSize(mid, false);
        if (res) {
          best = res;
          low = mid;
        } else {
          high = mid;
        }
        if (high - low < 0.35) break;
      }
    }
    if (!best) {
      for (let fs = minFont; fs >= 6; fs -= 0.75) {
        const fallbackRes = tryLayoutAtSize(fs, true);
        if (fallbackRes) {
          best = fallbackRes;
          break;
        }
      }
    }
    if (best) return best;

    // Extreme fallback: stay centered safely within frame bounds
    const safeW = Math.max(12, frameW * 0.76);
    const fs = Math.max(7, Math.min(minFont, frameH * 0.45));
    const lines = wrapText(clean, Math.max(4, Math.floor(safeW / Math.max(4, fs * 0.55)))).split("\n");
    const lh = fs * linePitch;
    const cyMid = (minY + maxY) * 0.5;
    const cxMid = (minX + maxX) * 0.5;
    return {
      fontSize: fs,
      lineHeight: lh,
      lines: lines.map((line, i) => ({
        text: line,
        x: cxMid,
        y: cyMid - ((lines.length - 1) * lh) * 0.5 + i * lh,
        cx: cxMid,
        cy: cyMid - ((lines.length - 1) * lh) * 0.5 + i * lh,
        maxWidth: safeW
      })),
      bounds: { minX, minY, maxX, maxY },
      overflowed: true
    };
  }

  /**
   * Detect blank/tiny inline placeholder URIs commonly placed on lazy-loaded webtoon images.
   */
  function isPlaceholderImageUrl(url) {
    const s = String(url || "").trim();
    if (!s) return true;
    if (/^data:image\/(gif|svg\+xml|x-icon)/i.test(s) && s.length < 2048) return true;
    if (/^(about:blank|javascript:)/i.test(s)) return true;
    return false;
  }

  /**
   * Resolve the real image URL from an `<img>` element or plain attribute map, preferring
   * live `currentSrc`/`src` unless blank/placeholder, then checking lazy-load CDN attributes.
   */
  function resolveImageSourceUrl(imgOrAttrs, baseHref) {
    if (!imgOrAttrs || typeof imgOrAttrs !== "object") return "";
    const readAttr = (name) => {
      if (typeof imgOrAttrs.getAttribute === "function") {
        return String(imgOrAttrs.getAttribute(name) || "").trim();
      }
      return String(imgOrAttrs[name] || "").trim();
    };
    const candidates = [
      String(imgOrAttrs.currentSrc || "").trim(),
      String(imgOrAttrs.src || "").trim(),
      readAttr("data-src"),
      readAttr("data-original"),
      readAttr("data-lazy-src"),
      readAttr("data-actualsrc"),
      readAttr("data-url")
    ];
    let picked = "";
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c || isPlaceholderImageUrl(c)) continue;
      picked = c;
      break;
    }
    if (!picked) return "";
    if (/^(https?:|data:|blob:)/i.test(picked)) return picked;
    if (picked.startsWith("//")) {
      const proto = baseHref && /^http:/i.test(baseHref) ? "http:" : "https:";
      return proto + picked;
    }
    if (baseHref) {
      try {
        return new URL(picked, baseHref).href;
      } catch {
        return picked;
      }
    }
    return picked;
  }

  /**
   * Returns true when `imgUrl` is a remote HTTP(S) image from a different origin than `pageUrl`,
   * meaning `<canvas>.getImageData()` may hit `SecurityError: Tainted canvas` without background fetch.
   */
  function isCrossOriginImageUrl(imgUrl, pageUrl) {
    const s = String(imgUrl || "").trim();
    if (!s || /^data:|^blob:/i.test(s)) return false;
    try {
      const u = new URL(s, pageUrl || undefined);
      if (!pageUrl) return /^https?:/i.test(u.protocol);
      const p = new URL(pageUrl);
      return u.origin !== p.origin;
    } catch {
      return false;
    }
  }

  return {
    DEFAULT_TILE_TRIGGER_HEIGHT,
    DEFAULT_TILE_HEIGHT,
    DEFAULT_TILE_OVERLAP,
    MIN_OCR_CONFIDENCE,
    resolveImageSceneMode,
    shouldTranslateOcrText,
    normalizeOcrConfidence,
    filterOcrLines,
    computeVerticalTiles,
    remapTileBboxToFull,
    remapContourToFull,
    computeBoxOverlapMetrics,
    deduplicateTiledBlocks,
    mergeOverlappingAndAdjacentBoxes,
    wrapText,
    fitTextInBox,
    expandVerticalBubbleBox,
    resolveBubbleOverlaps,
    detectSpeechBubblesFromRgba,
    snapBoxToBubbleByCenter,
    computeSafeInscribedRect,
    extractMaskContourPolygon,
    generateEllipseContour,
    clipPolygonHalfPlane,
    partitionBubblePolygonsVoronoi,
    pointInPolygonXY,
    polygonInlineSpans,
    layoutTextInBubbleContour,
    extractStrokeMaskOtsu,
    inpaintTeleaFMMPatch,
    measureBubbleInkDensity,
    computeSfxAnnotationPlacement,
    joinClusterOcrLines,
    attachOrphanPunctuationToLines,
    splitGroupByLobesAndUtterances,
    clusterOcrLinesToBubbles,
    isLikelySfxText,
    isRepetitiveOcrGarbage,
    isOcrGarbageBlock,
    stripVietnameseDiacritics,
    normalizeComicBoxType,
    classifyBlockBoxType,
    filterBlocksBySfx,
    relativeLuminance,
    wcagContrastRatio,
    parseCssRgbColor,
    resolveAccessibleBubbleColors,
    sampleBubbleColorsFromRgba,
    normalizeReadingOrder,
    normalizeChapterKey,
    updateChapterContext,
    formatChapterContextPrompt,
    generateDeviceId,
    isPlaceholderImageUrl,
    resolveImageSourceUrl,
    isCrossOriginImageUrl
  };
});
