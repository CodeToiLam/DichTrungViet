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
  const KANA_RE = /[\u3040-\u30FF]/;
  const CJK_OR_KANA_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;
  const DIMENSION_ONLY_RE = /\b\d+(?:\.\d+)?\s*[xX×*]\s*\d+(?:\.\d+)?(?:\s*[xX×*]\s*\d+(?:\.\d+)?)?\b/g;

  const ECOMMERCE_HOST_RE = /(?:^|\.)(taobao\.com|1688\.com|tmall\.com|tmall\.hk|alicdn\.com|jd\.com|pinduoduo\.com|aliexpress\.com|alibaba\.com)$/i;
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
          effectiveMin = Math.min(minConfidence, 0.45);
        } else if (line.inBubble && cjkCount >= 2) {
          effectiveMin = Math.min(minConfidence, 0.55);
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

    if (
      blockMeta &&
      blockMeta.inBubble &&
      Array.isArray(blockMeta.bubbleBbox) &&
      blockMeta.bubbleBbox.length >= 4 &&
      !blockMeta.isDarkBubble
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

    // 1) Repetitive CJK/Kana OCR garbage (e.g. "阿啊啊啊啊啊", "唔啊啊啊", "かかかか")
    const srcChars = src.replace(/[\s!！?？…~～\-.,，。、]+/g, "");
    if (srcChars.length >= 4 && CJK_OR_KANA_RE.test(srcChars)) {
      const uniqueChars = new Set(Array.from(srcChars));
      if (!/[!！?？]/.test(src) && uniqueChars.size / srcChars.length <= 0.35) {
        return true;
      }
      if (/^[轰砰嘭咚哐咔嚓刷唰嗖咻啪哒嗡呜啊呀呃哼呵哈唔喔哦一]{3,}$/.test(srcChars)) {
        return true;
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

    const noisySymbolMatches = rawCompact.match(/[?？ヽゝ々・_|~^\\/[\]]/g);
    let noiseChars = noisySymbolMatches ? noisySymbolMatches.length : 0;
    const latinTokens = raw.match(/\b[A-Za-z]{1,3}\b/g) || [];
    if (CJK_OR_KANA_RE.test(raw) || (tr && CJK_OR_KANA_RE.test(raw) === false && latinTokens.length >= 2)) {
      for (let i = 0; i < latinTokens.length; i++) {
        noiseChars += latinTokens[i].length;
      }
    }
    const noiseRatio = noiseChars / Math.max(1, rawCompact.length);

    // Block obvious OCR hallucinations like "?? 内" ("?? Bên trong") or "Vn Ln nn 良[" ("Vn Ln nn tốt[") even on bright walls
    if (validCjkCount <= 1 && noiseRatio >= 0.45) return true;
    if (latinTokens.length >= 2 && validCjkCount <= 2 && /[?？[\]|/\\ヽゝ]/.test(raw)) return true;
    if (tr) {
      if (/^[?？!！.,。、・\s]{2,}/.test(tr) && tr.length <= 24) return true;
      const trBracketed = /[[\]|\\]/.test(tr) && validCjkCount <= 3;
      const trConsonantNoise = (tr.match(/\b(?:[bcdfghjklmnpqrstvwxz]{2,}|[A-Za-z]{1,2})\b/gi) || []).length;
      if (trBracketed || (trConsonantNoise >= 2 && tr.split(/\s+/).length <= 5 && validCjkCount <= 3)) {
        return true;
      }
    }

    if (inBubble) return false;

    // NEVER delete genuine text with >= 4 valid CJK/Kana characters and low noise
    if (validCjkCount >= 4 && noiseRatio < 0.25) {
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
    const isBanner = Boolean(opts && (opts.boxType === "banner" || opts.boxType === "sfx"));
    const isSfx = Boolean(opts && opts.boxType === "sfx");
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
    const isBrightBubble = Boolean(opts && opts.inBubble && !opts.isDarkBubble);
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
    } else if (isBrightBubble) {
      // Bright detected speech bubble: sample inner core (28%..72%) and keep ONLY bright paper pixels
      // so dark coats/hair/panel frames outside oval corners can NEVER turn the bubble dark!
      const coreX1 = Math.round(x1 + w * 0.28);
      const coreX2 = Math.round(x2 - w * 0.28);
      const coreY1 = Math.round(y1 + h * 0.22);
      const coreY2 = Math.round(y2 - h * 0.22);
      for (let iy = 0; iy <= 6; iy++) {
        const sy = coreY1 + ((coreY2 - coreY1) * iy) / 6;
        for (let ix = 0; ix <= 6; ix++) {
          const sx = coreX1 + ((coreX2 - coreX1) * ix) / 6;
          pushPx(sx, sy);
        }
      }
      const brightOnly = samples.filter((s) => s.lum >= 0.72);
      if (brightOnly.length === 0) {
        return fallback;
      }
      samples.length = 0;
      for (let i = 0; i < brightOnly.length; i++) samples.push(brightOnly[i]);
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
      textColor: isDarkBg ? (isSfx ? "#ffffff" : "#f8fafc") : (isSfx ? "#0f172a" : "#111827"),
      strokeColor: isDarkBg ? "#0b0f19" : "#ffffff",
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
        const lum = relativeLuminance(r, g, b);

        if (lum >= 0.82 && sat <= 36) {
          let hitsOutline = false;
          for (let sy = y0; sy <= y1 && !hitsOutline; sy += stepY) {
            for (let sx = x0; sx <= x1; sx += stepX) {
              if (lumAt(sx, sy) < 0.72) {
                hitsOutline = true;
                break;
              }
            }
          }
          if (!hitsOutline && (stepX > 1 || stepY > 1)) {
            for (let sx = x0; sx <= x1 && !hitsOutline; sx++) {
              if (lumAt(sx, py) < 0.72) hitsOutline = true;
            }
            for (let sy = y0; sy <= y1 && !hitsOutline; sy++) {
              if (lumAt(px, sy) < 0.72) hitsOutline = true;
            }
          }
          if (hitsOutline) continue; // Sealed thin 1-2px outline pixel inside this cell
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

      // Ignore tiny speckles or full-page 4-edge backgrounds
      if (borderEdgesTouched >= 4) continue;
      if (areaRatio < 0.004 || areaRatio > 0.72) continue;
      if (!touchesBorder && areaRatio > 0.58) continue;
      if (bw > gridW * 0.85 && bh > gridH * 0.85 && touchesBorder) continue;
      if (bw < 4 || bh < 4) continue;
      if (kind === 1 && boxFill < 0.34) continue;
      // Dark narration boxes must be solid rectangular cards (not dark hair/coats/shadows)
      if (kind === 2 && (boxFill < 0.86 || touchesBorder || areaRatio > 0.14 || bw > gridW * 0.55 || bh > gridH * 0.55)) continue;

      const bbox = [
        Math.round((minY / gridH) * 1000),
        Math.round((minX / gridW) * 1000),
        Math.round(((maxY + 1) / gridH) * 1000),
        Math.round(((maxX + 1) / gridW) * 1000)
      ];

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
        const ryStart = Math.max(1, Math.floor(bh * 0.12));
        const ryEnd = Math.min(bh - 2, Math.ceil(bh * 0.88));
        const ryStep = Math.max(1, Math.floor((ryEnd - ryStart + 1) / 36));
        for (let ry = ryStart; ry <= ryEnd; ry += ryStep) {
          const lG = rowMinX[ry];
          const rG = rowMaxX[ry];
          if (rG - lG < 4) continue;
          const insetG = Math.max(1, Math.round((rG - lG) * 0.14));
          const sxStart = Math.floor(((lG + insetG) / gridW) * imgW);
          const sxEnd = Math.min(imgW - 1, Math.floor(((rG - insetG + 1) / gridW) * imgW));
          const py = Math.min(imgH - 1, Math.floor(((minY + ry + 0.5) / gridH) * imgH));
          const sxStep = Math.max(1, Math.floor((sxEnd - sxStart + 1) / 32));
          for (let sx = sxStart; sx <= sxEnd; sx += sxStep) {
            compSamples++;
            if (lumAt(sx, py) < 0.68) compInk++;
          }
        }
        if (compSamples < 12 || compInk < 4 || compInk / compSamples < 0.004) {
          continue;
        }
      }

      // Extract smooth interior contour polygon (up to 22 rows -> 44 vertices)
      if (boxType === "bubble" && bh >= 4 && bw >= 4) {
        const sampleCount = Math.min(22, bh);
        const leftPts = [];
        const rightPts = [];
        for (let s = 0; s < sampleCount; s++) {
          const ry = sampleCount === 1 ? 0 : Math.round((s / (sampleCount - 1)) * (bh - 1));
          let lX = rowMinX[ry];
          let rX = rowMaxX[ry];
          for (let d = -1; d <= 1; d++) {
            const nry = ry + d;
            if (nry >= 0 && nry < bh && rowMaxX[nry] >= rowMinX[nry]) {
              if (rowMinX[nry] < lX) lX = rowMinX[nry];
              if (rowMaxX[nry] > rX) rX = rowMaxX[nry];
            }
          }
          if (rX < lX) continue;
          const yNorm = Math.round(((minY + ry + 0.5) / gridH) * 1000 * 10) / 10;
          const inset = rX - lX >= 4 ? 0.35 : 0.15;
          const lNorm = Math.round(((lX + inset) / gridW) * 1000 * 10) / 10;
          const rNorm = Math.round(((rX + 1 - inset) / gridW) * 1000 * 10) / 10;
          leftPts.push([yNorm, lNorm]);
          rightPts.push([yNorm, rNorm]);
        }
        if (leftPts.length >= 3) {
          contour = leftPts.concat(rightPts.reverse());
        }
      }

      bubbles.push({ bbox, contour, boxType, fillRatio: boxFill, isDark: kind === 2, touchesBorder });
    }

    return bubbles;
  }

  /**
   * Measures interior ink and edge density inside a candidate bubble bbox (0..1000)
   * while excluding the outer border rim (14% inset) so blank white regions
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
    if (bw < 14 || bh < 14) return empty;

    const insetX = Math.max(3, Math.round(bw * 0.14));
    const insetY = Math.max(3, Math.round(bh * 0.14));
    const ix1 = px1 + insetX;
    const ix2 = px2 - insetX;
    const iy1 = py1 + insetY;
    const iy2 = py2 - insetY;
    if (ix2 - ix1 < 6 || iy2 - iy1 < 6) return empty;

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
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        totalSamples++;

        const isInk = isDark ? lum > 0.42 : (lum < 0.68 || (lum < 0.78 && sat > 36));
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
        if (Math.abs(lum - lumR) > 0.16 || Math.abs(lum - lumD) > 0.16) {
          edgeSamples++;
        }
      }
    }

    if (totalSamples < 16) return empty;
    const inkRatio = inkSamples / totalSamples;
    const edgeRatio = edgeSamples / totalSamples;
    const spanW = maxInkX - minInkX;
    const spanH = maxInkY - minInkY;
    const hasTextLikeInk =
      inkSamples >= 5 &&
      inkRatio >= 0.004 &&
      inkRatio <= 0.72 &&
      edgeRatio >= 0.004 &&
      (spanW >= 4 || spanH >= 4);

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
          if (Array.isArray(db.contour) && db.contour.length >= 6 && !isPointInContour(cy, cx, db.contour, 6)) {
            continue;
          }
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
          inBubble: c._bubbleIdx >= 0,
          bubbleBbox: db && Array.isArray(db.bbox) ? db.bbox.slice() : undefined,
          bubbleContour: db && Array.isArray(db.contour) ? db.contour.map((p) => p.slice()) : undefined,
          sourceAnchorBbox: c.tight.slice(),
          bubbleClusterCount: c._bubbleIdx >= 0 ? bubbleClusterCounts.get(c._bubbleIdx) || 1 : 0,
          isDarkBubble: Boolean(db && db.isDark),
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
          inBubble: true,
          bubbleBbox: dbBox.slice(),
          bubbleContour: Array.isArray(db.contour) ? db.contour.map((p) => p.slice()) : undefined,
          sourceAnchorBbox: c.tight.slice(),
          bubbleClusterCount: countInDb,
          isDarkBubble: Boolean(db.isDark),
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
        inBubble: false,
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
    measureBubbleInkDensity,
    computeSfxAnnotationPlacement,
    joinClusterOcrLines,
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
    sampleBubbleColorsFromRgba,
    normalizeReadingOrder,
    normalizeChapterKey,
    updateChapterContext,
    formatChapterContextPrompt,
    generateDeviceId
  };
});
