import type {
  ArchivedScrollBlock,
  CacheEntry,
  ContentMode,
  FrameDiffConfig,
  FrameDiffState,
  NormalizedBBox,
  PixelRect,
  RGBColor,
  RoiRect,
  ShortTermScrollMemoryState,
  ShortTermTextEntry,
  TextBlock,
} from "../types/translator";

/**
 * Computes a 64-bit Perceptual Difference Hash (dHash) from a 9x8 grayscale grid (72 bytes).
 * For each of the 8 rows, compares adjacent horizontal pixels (col < col + 1) => 64 bits => 16 hex chars.
 */
export function computeDHash(grayscale9x8: Uint8Array | number[]): string {
  if (grayscale9x8.length < 72) {
    throw new Error(`computeDHash expects at least 72 grayscale pixels (9x8), got ${grayscale9x8.length}`);
  }
  let hex = "";
  let nibble = 0;
  let bitIndex = 0;

  for (let row = 0; row < 8; row++) {
    const rowOffset = row * 9;
    for (let col = 0; col < 8; col++) {
      const bit = grayscale9x8[rowOffset + col] > grayscale9x8[rowOffset + col + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitIndex++;
      if (bitIndex === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitIndex = 0;
      }
    }
  }
  return hex;
}

/**
 * Calculates Hamming distance (number of differing bits) between two equal-length hex hashes.
 */
export function hammingDistance(hashA: string, hashB: string): number {
  if (!hashA || !hashB || hashA.length !== hashB.length) {
    return 64;
  }
  let distance = 0;
  for (let i = 0; i < hashA.length; i++) {
    const xor = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    if (Number.isNaN(xor)) continue;
    let v = xor;
    while (v > 0) {
      distance += v & 1;
      v >>= 1;
    }
  }
  return distance;
}

export interface FrameDiffEvaluation {
  shouldTriggerOcr: boolean;
  status: "unchanged" | "stabilizing" | "triggered";
  distance: number;
  nextState: FrameDiffState;
}

/**
 * Pure state machine implementing Anti-Lag Frame Diffing:
 * Only triggers OCR when the perceptual hash differs from lastStableHash by >= hammingThreshold
 * AND remains visually stable (distance <= 2 from pendingHash) for at least debounceMs (default 150ms).
 */
export function evaluateFrameDiff(
  prevState: FrameDiffState,
  currentHash: string,
  nowMs: number,
  config: FrameDiffConfig
): FrameDiffEvaluation {
  if (!prevState.lastStableHash) {
    return {
      shouldTriggerOcr: true,
      status: "triggered",
      distance: 64,
      nextState: {
        lastStableHash: currentHash,
        pendingHash: null,
        pendingSinceMs: null,
        lastDistance: 64,
      },
    };
  }

  const distFromStable = hammingDistance(prevState.lastStableHash, currentHash);

  if (distFromStable < config.hammingThreshold) {
    return {
      shouldTriggerOcr: false,
      status: "unchanged",
      distance: distFromStable,
      nextState: {
        lastStableHash: prevState.lastStableHash,
        pendingHash: null,
        pendingSinceMs: null,
        lastDistance: distFromStable,
      },
    };
  }

  // Screen changed significantly from last translated frame; check if it has settled.
  if (
    prevState.pendingHash &&
    prevState.pendingSinceMs !== null &&
    hammingDistance(prevState.pendingHash, currentHash) <= 2
  ) {
    const elapsed = nowMs - prevState.pendingSinceMs;
    if (elapsed >= config.debounceMs) {
      return {
        shouldTriggerOcr: true,
        status: "triggered",
        distance: distFromStable,
        nextState: {
          lastStableHash: currentHash,
          pendingHash: null,
          pendingSinceMs: null,
          lastDistance: distFromStable,
        },
      };
    }
    return {
      shouldTriggerOcr: false,
      status: "stabilizing",
      distance: distFromStable,
      nextState: {
        ...prevState,
        lastDistance: distFromStable,
      },
    };
  }

  // New motion detected: start debounce timer
  return {
    shouldTriggerOcr: false,
    status: "stabilizing",
    distance: distFromStable,
    nextState: {
      lastStableHash: prevState.lastStableHash,
      pendingHash: currentHash,
      pendingSinceMs: nowMs,
      lastDistance: distFromStable,
    },
  };
}

/**
 * Converts normalized [ymin, xmin, ymax, xmax] (0..1000) to pixel coordinates.
 * Preserves partially scrolled off-screen coordinates cleanly so clipped canvas rendering glides smoothly.
 */
export function normalizeBBoxToPixels(
  bbox: NormalizedBBox,
  imgWidth: number,
  imgHeight: number,
  roi?: RoiRect | null
): PixelRect {
  const offsetX = roi ? roi.x * imgWidth : 0;
  const offsetY = roi ? roi.y * imgHeight : 0;
  const targetW = roi ? roi.width * imgWidth : imgWidth;
  const targetH = roi ? roi.height * imgHeight : imgHeight;

  const [ymin, xmin, ymax, xmax] = bbox;
  const x1 = Math.max(0, Math.min(imgWidth, Math.round(offsetX + (xmin / 1000) * targetW)));
  const y1 = Math.round(offsetY + (ymin / 1000) * targetH);
  const x2 = Math.max(x1 + 12, Math.min(imgWidth, Math.round(offsetX + (xmax / 1000) * targetW)));
  const y2 = Math.max(y1 + 12, Math.round(offsetY + (ymax / 1000) * targetH));

  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 24;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

/**
 * Background Masking:
 * Samples the central 55% of each edge just inside the bounding box (skipping rounded corners
 * and outer comic strokes) and takes the median RGB color so the mask blends seamlessly into
 * speech bubbles, JRPG dialogue windows, or light web/UI surfaces.
 */
export function sampleBorderColor(
  rgba: Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  box: PixelRect
): RGBColor {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  const pushPixel = (px: number, py: number) => {
    const cx = Math.max(0, Math.min(imgWidth - 1, Math.round(px)));
    const cy = Math.max(0, Math.min(imgHeight - 1, Math.round(py)));
    const idx = (cy * imgWidth + cx) * 4;
    if (idx >= 0 && idx + 2 < rgba.length) {
      rs.push(rgba[idx]);
      gs.push(rgba[idx + 1]);
      bs.push(rgba[idx + 2]);
    }
  };

  const clampedX = Math.max(0, Math.min(imgWidth - 2, box.x));
  const clampedY = Math.max(0, Math.min(imgHeight - 2, box.y));
  const clampedR = Math.max(clampedX + 2, Math.min(imgWidth - 1, box.x + box.width));
  const clampedB = Math.max(clampedY + 2, Math.min(imgHeight - 1, box.y + box.height));
  const clampedW = clampedR - clampedX;
  const clampedH = clampedB - clampedY;

  const minSide = Math.min(clampedW, clampedH);
  const inset = Math.max(2, Math.min(8, Math.floor(minSide * 0.08)));
  const cornerSkipX = Math.floor(clampedW * 0.22);
  const cornerSkipY = Math.floor(clampedH * 0.22);

  const startX = clampedX + cornerSkipX;
  const endX = Math.max(startX + 1, clampedR - cornerSkipX);
  const stepX = Math.max(1, Math.floor((endX - startX) / 10));

  const startY = clampedY + cornerSkipY;
  const endY = Math.max(startY + 1, clampedB - cornerSkipY);
  const stepY = Math.max(1, Math.floor((endY - startY) / 8));

  const topY = Math.max(0, clampedY + inset);
  const botY = Math.min(imgHeight - 1, clampedB - inset);
  for (let x = startX; x <= endX; x += stepX) {
    pushPixel(x, topY);
    pushPixel(x, botY);
  }

  const leftX = Math.max(0, clampedX + inset);
  const rightX = Math.min(imgWidth - 1, clampedR - inset);
  for (let y = startY; y <= endY; y += stepY) {
    pushPixel(leftX, y);
    pushPixel(rightX, y);
  }

  return {
    r: median(rs),
    g: median(gs),
    b: median(bs),
  };
}

/**
 * Picks high-contrast foreground text color (#0F172A or #F8FAFC) based on WCAG relative luminance.
 */
export function getContrastTextColor(rgb: RGBColor): string {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance =
    0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
  return luminance > 0.36 ? "#0F172A" : "#F8FAFC";
}

export interface FittedTextLayout {
  fontSize: number;
  lineHeight: number;
  lines: string[];
}

export function wrapWords(
  text: string,
  maxWidth: number,
  fontSize: number,
  measureWidth: (str: string, fontSize: number) => number
): string[] {
  const paragraphs = text.split(/\n+/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    let currentLine = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${currentLine} ${words[i]}`;
      if (measureWidth(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
      } else {
        lines.push(currentLine);
        currentLine = words[i];
      }
    }
    lines.push(currentLine);
  }

  return lines.length > 0 ? lines : [text];
}

/**
 * Estimates the original source font size (in pixels) for a text block so the Vietnamese overlay
 * matches the source typography closely instead of inflating oversized inside tall paragraph boxes.
 */
export function estimateSourceFontSize(
  rect: PixelRect,
  sourceText: string,
  lineCount?: number,
  explicitSourceFontPx?: number
): number {
  if (explicitSourceFontPx && explicitSourceFontPx > 6) {
    return Math.max(10, Math.min(30, Math.round(explicitSourceFontPx)));
  }

  const explicitNewlines = sourceText.split("\n").filter((l) => l.trim().length > 0).length;
  let estLines = Math.max(1, lineCount ?? explicitNewlines);

  // If lineCount wasn't supplied on a tall multi-line paragraph box, infer approximate line count from text density
  if (!lineCount && explicitNewlines === 1 && rect.height > 44) {
    const cjkChars = (sourceText.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length;
    const isMostlyCjk = cjkChars > sourceText.length * 0.3;
    const approxCharAspect = isMostlyCjk ? 1.0 : 0.56;
    // Solve heuristically for typical font size ~15-20px
    const approxCharsPerLine = Math.max(6, Math.floor((rect.width - 20) / (17 * approxCharAspect)));
    const inferredLines = Math.max(1, Math.ceil(sourceText.length / approxCharsPerLine));
    estLines = Math.max(1, Math.min(12, inferredLines));
  }

  // Account for typical padding inside dialogue boxes / bubbles
  const usableH = Math.max(14, rect.height - (estLines === 1 ? 8 : 14));
  const perLineH = usableH / estLines;
  // Line height is typically ~1.35x font size
  const est = Math.round(perLineH / 1.35);
  return Math.max(11, Math.min(26, est));
}

/**
 * Auto-Fit Font Sizing engine:
 * Binary searches for the largest font size between [minFontSize, cappedMaxFontSize]
 * such that the wrapped Vietnamese text fits comfortably inside boxWidth x boxHeight
 * while NEVER inflating larger than the original source text size (`targetFontSize`).
 */
export function fitTextToBox(
  text: string,
  boxWidth: number,
  boxHeight: number,
  measureWidth: (str: string, fontSize: number) => number,
  options?: {
    minFontSize?: number;
    maxFontSize?: number;
    targetFontSize?: number;
    lineHeightRatio?: number;
    paddingX?: number;
    paddingY?: number;
  }
): FittedTextLayout {
  const minFont = options?.minFontSize ?? 11;
  const rawMax = options?.maxFontSize ?? 34;
  const maxFont =
    options?.targetFontSize !== undefined
      ? Math.max(minFont, Math.min(rawMax, Math.round(options.targetFontSize)))
      : rawMax;
  const lineHeightRatio = options?.lineHeightRatio ?? 1.28;
  const padX = options?.paddingX ?? 10;
  const padY = options?.paddingY ?? 6;

  const availW = Math.max(24, boxWidth - padX * 2);
  const availH = Math.max(16, boxHeight - padY * 2);

  let low = minFont;
  let high = maxFont;
  let bestSize = minFont;
  let bestLines = wrapWords(text, availW, minFont, measureWidth);

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const lines = wrapWords(text, availW, mid, measureWidth);
    const totalHeight = lines.length * mid * lineHeightRatio;
    const widestLine = lines.reduce(
      (maxW, line) => Math.max(maxW, measureWidth(line, mid)),
      0
    );

    if (totalHeight <= availH && widestLine <= availW * 1.02) {
      bestSize = mid;
      bestLines = lines;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return {
    fontSize: bestSize,
    lineHeight: Math.round(bestSize * lineHeightRatio),
    lines: bestLines,
  };
}

function containsCjk(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(text);
}

/**
 * Two-pass spatial merger for OCR/AI text blocks:
 * 1) Merges horizontal fragments sitting on the same visual line.
 * 2) Merges stacked adjacent lines in the same column/paragraph into ONE unified block
 *    (so 4 consecutive lines never render as 4 mismatched boxes!), while keeping distinct
 *    columns and differently sized headings separate.
 */
export function mergeAdjacentTextBlocks(
  blocks: TextBlock[],
  canvasWidth = 1080,
  canvasHeight = 608
): TextBlock[] {
  if (blocks.length <= 1) {
    return blocks.map((b) => ({
      ...b,
      lineCount: b.lineCount ?? Math.max(1, b.sourceText.split("\n").length),
    }));
  }

  interface WorkingBlock {
    block: TextBlock;
    ymin: number;
    xmin: number;
    ymax: number;
    xmax: number;
    singleLineH: number; // in 0..1000 units
    lineHeights: number[];
    lineCount: number;
    sourceParts: string[];
    translatedParts: string[];
  }

  const toWorking = (b: TextBlock): WorkingBlock => {
    const [ymin, xmin, ymax, xmax] = b.bbox;
    const lc = Math.max(1, b.lineCount ?? 1);
    const singleH = Math.max(8, (ymax - ymin) / lc);
    return {
      block: b,
      ymin,
      xmin,
      ymax,
      xmax,
      singleLineH: singleH,
      lineHeights: [singleH],
      lineCount: lc,
      sourceParts: [b.sourceText.trim()],
      translatedParts: [b.translatedText.trim()],
    };
  };

  // Pass 1: Horizontal same-line merge
  const sortedHoriz = blocks
    .map(toWorking)
    .sort((a, b) => (a.ymin + a.ymax) / 2 - (b.ymin + b.ymax) / 2 || a.xmin - b.xmin);

  const horizMerged: WorkingBlock[] = [];
  const pxScaleX = canvasWidth / 1000;
  const pxScaleY = canvasHeight / 1000;

  for (const cur of sortedHoriz) {
    let targetIdx = -1;
    let bestGap = Infinity;

    for (let i = horizMerged.length - 1; i >= 0; i--) {
      const cand = horizMerged[i];
      const centerDiffY = Math.abs((cur.ymin + cur.ymax) / 2 - (cand.ymin + cand.ymax) / 2);
      const maxH = Math.max(cur.singleLineH, cand.singleLineH);
      if (centerDiffY > maxH * 1.1) break;

      const overlapY = Math.min(cand.ymax, cur.ymax) - Math.max(cand.ymin, cur.ymin);
      const minH = Math.min(cand.ymax - cand.ymin, cur.ymax - cur.ymin);
      if (overlapY < minH * 0.5) continue;

      const heightRatio = Math.min(cand.singleLineH, cur.singleLineH) / maxH;
      if (heightRatio < 0.65) continue;

      const gapX = cur.xmin - cand.xmax;
      const lineHPx = maxH * pxScaleY;
      const gapXPx = gapX * pxScaleX;
      if (gapXPx < -8 || gapXPx > lineHPx * 1.35) continue;

      if (gapX < bestGap) {
        bestGap = gapX;
        targetIdx = i;
      }
    }

    if (targetIdx >= 0) {
      const prev = horizMerged[targetIdx];
      prev.ymin = Math.min(prev.ymin, cur.ymin);
      prev.xmin = Math.min(prev.xmin, cur.xmin);
      prev.ymax = Math.max(prev.ymax, cur.ymax);
      prev.xmax = Math.max(prev.xmax, cur.xmax);
      prev.lineHeights.push(cur.singleLineH);
      prev.singleLineH = median(prev.lineHeights);
      const joinTight =
        containsCjk(prev.sourceParts[prev.sourceParts.length - 1]) &&
        containsCjk(cur.sourceParts[0]);
      prev.sourceParts[prev.sourceParts.length - 1] +=
        (joinTight ? "" : " ") + cur.sourceParts.join(" ");
      prev.translatedParts[prev.translatedParts.length - 1] +=
        " " + cur.translatedParts.join(" ");
    } else {
      horizMerged.push(cur);
    }
  }

  // Pass 2: Multi-column-aware vertical paragraph merge
  const sortedVert = [...horizMerged].sort((a, b) => a.ymin - b.ymin || a.xmin - b.xmin);
  const clusters: WorkingBlock[] = [];

  for (const cur of sortedVert) {
    let bestCluster: WorkingBlock | null = null;
    let bestGap = Infinity;

    for (let i = clusters.length - 1; i >= 0; i--) {
      const c = clusters[i];
      const avgLineH = Math.max(8, (c.singleLineH + cur.singleLineH) / 2);
      const gapY = cur.ymin - c.ymax;

      // Must sit directly below the paragraph within normal line spacing (supports web line-height up to ~1.9)
      if (gapY < -avgLineH * 0.28 || gapY > avgLineH * 1.15) continue;

      // Never merge large heading with small body text
      const ratio =
        Math.min(c.singleLineH, cur.singleLineH) / Math.max(c.singleLineH, cur.singleLineH);
      if (ratio < 0.65) continue;

      // Same column check: overlap OR left-aligned / center-aligned / right-aligned
      const overlapX = Math.min(c.xmax, cur.xmax) - Math.max(c.xmin, cur.xmin);
      if (overlapX <= 0) continue;

      const cW = Math.max(1, c.xmax - c.xmin);
      const curW = Math.max(1, cur.xmax - cur.xmin);
      const minW = Math.min(cW, curW);
      const overlapRatio = overlapX / minW;

      const avgLineWidthUnit = (avgLineH * pxScaleY) / pxScaleX;
      const leftAligned =
        Math.abs(cur.xmin - c.xmin) <= avgLineWidthUnit * 2.2 &&
        cur.xmax <= c.xmax + avgLineWidthUnit * 3.5;
      const centerAligned =
        Math.abs((cur.xmin + cur.xmax) / 2 - (c.xmin + c.xmax) / 2) <= avgLineWidthUnit * 2.2;

      if (overlapRatio < 0.35 && !leftAligned && !centerAligned) continue;

      if (gapY < bestGap) {
        bestGap = gapY;
        bestCluster = c;
      }
    }

    if (bestCluster) {
      bestCluster.ymin = Math.min(bestCluster.ymin, cur.ymin);
      bestCluster.xmin = Math.min(bestCluster.xmin, cur.xmin);
      bestCluster.ymax = Math.max(bestCluster.ymax, cur.ymax);
      bestCluster.xmax = Math.max(bestCluster.xmax, cur.xmax);
      bestCluster.lineHeights.push(...cur.lineHeights);
      bestCluster.singleLineH = median(bestCluster.lineHeights);
      bestCluster.lineCount += cur.lineCount;
      bestCluster.sourceParts.push(...cur.sourceParts);
      bestCluster.translatedParts.push(...cur.translatedParts);
    } else {
      clusters.push(cur);
    }
  }

  return clusters.map((c) => {
    const joinedSource = c.sourceParts.reduce((acc, part, idx) => {
      if (idx === 0) return part;
      return acc + (containsCjk(acc) && containsCjk(part) ? "" : " ") + part;
    }, "");
    const joinedVi = c.translatedParts.join(" ").replace(/\s{2,}/g, " ").trim();
    const singleLinePx = c.singleLineH * pxScaleY;
    const estFontPx = Math.max(11, Math.min(26, Math.round(singleLinePx * 0.74)));

    return {
      ...c.block,
      sourceText: joinedSource,
      translatedText: joinedVi,
      bbox: [
        Math.round(c.ymin),
        Math.round(c.xmin),
        Math.round(c.ymax),
        Math.round(c.xmax),
      ] as NormalizedBBox,
      lineCount: c.lineCount,
      sourceFontPx: c.block.sourceFontPx ?? estFontPx,
    };
  });
}

/**
 * Prevents rendered overlay rectangles from overlapping stacked paragraphs below them.
 */
export function resolveOverlappingRects(rects: PixelRect[]): PixelRect[] {
  if (rects.length <= 1) return rects;
  const out = rects.map((r) => ({ ...r }));
  const order = out.map((_, idx) => idx).sort((a, b) => out[a].y - out[b].y);

  for (let oi = 0; oi < order.length; oi++) {
    const upper = out[order[oi]];
    for (let oj = oi + 1; oj < order.length; oj++) {
      const lower = out[order[oj]];
      const overlapX =
        Math.min(upper.x + upper.width, lower.x + lower.width) - Math.max(upper.x, lower.x);
      if (overlapX <= 6) continue;

      const upperBottom = upper.y + upper.height;
      if (upperBottom > lower.y - 2) {
        const trimmedH = lower.y - upper.y - 2;
        if (trimmedH >= Math.max(18, upper.height * 0.65)) {
          upper.height = Math.round(trimmedH);
        }
      }
    }
  }

  return out;
}

/**
 * Deterministic cache key for 0ms translation memory lookups.
 */
export function buildCacheKey(sourceText: string, mode: ContentMode): string {
  const normalized = sourceText.trim().replace(/\s+/g, " ").toLowerCase();
  return `${mode}::${normalized}`;
}

export function rgbToCss(rgb: RGBColor, alpha = 1): string {
  if (alpha >= 1) {
    return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
  }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(2)})`;
}

/**
 * Strips punctuation and collapses whitespace so minor OCR punctuation flicker
 * after slight scrolling still hits the 0ms translation memory cache.
 */
export function normalizeForFuzzyMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

/**
 * Character-bigram Dice coefficient (0..1). Works equally well for CJK without spaces
 * and spaced Latin/English strings.
 */
export function textSimilarity(a: string, b: string): number {
  const na = normalizeForFuzzyMatch(a);
  const nb = normalizeForFuzzyMatch(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length < 2 || nb.length < 2) {
    return na === nb ? 1 : 0;
  }

  const bigrams = new Map<string, number>();
  for (let i = 0; i < na.length - 1; i++) {
    const bg = na.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) ?? 0) + 1);
  }

  let overlap = 0;
  for (let i = 0; i < nb.length - 1; i++) {
    const bg = nb.slice(i, i + 2);
    const count = bigrams.get(bg) ?? 0;
    if (count > 0) {
      overlap++;
      bigrams.set(bg, count - 1);
    }
  }

  return (2 * overlap) / (na.length - 1 + (nb.length - 1));
}

/**
 * Finds an exact or high-confidence fuzzy match (>= 0.86) in Translation Memory
 * so lines that already appeared never get re-translated with different wording
 * after minor scrolling or 1-character OCR jitter.
 */
export function findFuzzyCacheMatch(
  sourceText: string,
  mode: ContentMode,
  entries: Array<Pick<CacheEntry, "key" | "sourceText" | "translatedText" | "mode">>,
  minSimilarity = 0.86
): Pick<CacheEntry, "key" | "sourceText" | "translatedText" | "mode"> | null {
  const exactKey = buildCacheKey(sourceText, mode);
  for (const entry of entries) {
    if (entry.key === exactKey) return entry;
  }

  const targetNorm = normalizeForFuzzyMatch(sourceText);
  if (targetNorm.length < 4) return null;

  let best: Pick<CacheEntry, "key" | "sourceText" | "translatedText" | "mode"> | null = null;
  let bestScore = minSimilarity;

  for (const entry of entries) {
    const sim = textSimilarity(sourceText, entry.sourceText);
    const threshold = entry.mode === mode ? bestScore : Math.max(bestScore, 0.94);
    if (sim >= threshold) {
      bestScore = sim;
      best = entry;
    }
  }

  return best;
}

export interface VerticalShiftResult {
  matched: boolean;
  dyRows: number;
  /** Normalized vertical shift (-1..+1): positive means content moved downward on screen (scroll up) */
  dyNorm: number;
  mad: number;
  zeroMad: number;
}

/**
 * High-Precision Scroll-Resilient Tracker:
 * Compares two grayscale grids (32x32 or 64x64) across vertical offsets [-maxShiftRows..+maxShiftRows]
 * with parabolic sub-row refinement so overlays glide smoothly 1:1 with webpage mouse-wheel scrolling.
 */
export function detectVerticalShift(
  prevGrid: Uint8Array,
  currGrid: Uint8Array,
  width = 32,
  height = 32,
  maxShiftRows = 6,
  maxAllowedMad = 14
): VerticalShiftResult {
  const expected = width * height;
  if (prevGrid.length < expected || currGrid.length < expected) {
    return { matched: false, dyRows: 0, dyNorm: 0, mad: 255, zeroMad: 255 };
  }

  const colPad = Math.max(2, Math.floor(width * 0.08));

  const computeMad = (dy: number): number => {
    const startRow = Math.max(0, -dy);
    const endRow = Math.min(height, height - dy);
    const rows = endRow - startRow;
    if (rows < Math.floor(height * 0.45)) return 255;

    let sum = 0;
    let count = 0;
    for (let r = startRow; r < endRow; r++) {
      const prevOff = r * width;
      const currOff = (r + dy) * width;
      for (let c = colPad; c < width - colPad; c++) {
        sum += Math.abs(prevGrid[prevOff + c] - currGrid[currOff + c]);
        count++;
      }
    }
    return count > 0 ? sum / count : 255;
  };

  const zeroMad = computeMad(0);
  if (zeroMad < 1.0) {
    return { matched: false, dyRows: 0, dyNorm: 0, mad: zeroMad, zeroMad };
  }

  const clampedMax = Math.min(maxShiftRows, Math.floor(height * 0.45));
  const mads = new Float64Array(clampedMax * 2 + 1);
  mads[clampedMax] = zeroMad;

  let bestDy = 0;
  let bestMad = zeroMad;

  for (let dy = -clampedMax; dy <= clampedMax; dy++) {
    if (dy === 0) continue;
    const mad = computeMad(dy);
    mads[dy + clampedMax] = mad;
    if (mad < bestMad) {
      bestMad = mad;
      bestDy = dy;
    }
  }

  const isClearScroll =
    bestDy !== 0 && bestMad <= maxAllowedMad && bestMad < zeroMad * 0.65;

  if (!isClearScroll) {
    return {
      matched: false,
      dyRows: 0,
      dyNorm: 0,
      mad: bestMad,
      zeroMad,
    };
  }

  // Parabolic sub-row interpolation for smooth sub-grid accuracy
  let refinedDy = bestDy;
  const idx = bestDy + clampedMax;
  if (idx > 0 && idx < mads.length - 1) {
    const left = mads[idx - 1];
    const center = mads[idx];
    const right = mads[idx + 1];
    const denom = left - 2 * center + right;
    if (Math.abs(denom) > 0.001) {
      const offset = Math.max(-0.45, Math.min(0.45, (0.5 * (left - right)) / denom));
      refinedDy += offset;
    }
  }

  return {
    matched: true,
    dyRows: bestDy,
    dyNorm: refinedDy / height,
    mad: bestMad,
    zeroMad,
  };
}

/**
 * Smoothly shifts all overlay bounding boxes vertically by dyNorm (-1..+1) in 0ms
 * and drops blocks that scrolled completely out of the viewport.
 */
export function shiftBlocksVertically(
  blocks: TextBlock[],
  dyNorm: number
): TextBlock[] {
  const delta = Math.round(dyNorm * 1000);
  if (delta === 0) return blocks;

  return blocks
    .map((block) => {
      const [ymin, xmin, ymax, xmax] = block.bbox;
      const nextYmin = ymin + delta;
      const nextYmax = ymax + delta;
      return {
        ...block,
        bbox: [nextYmin, xmin, nextYmax, xmax] as NormalizedBBox,
      };
    })
    .filter((b) => b.bbox[2] > 10 && b.bbox[0] < 990);
}

// ============================================================================
// Short-Term Scroll Memory (Spatial Archive + Fast Text LRU Cache)
// ============================================================================

const SHORT_TERM_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ARCHIVED_BLOCKS = 180;
const MAX_SHORT_TERM_TEXT = 300;

export function createScrollMemoryState(): ShortTermScrollMemoryState {
  return {
    virtualScrollOffset: 0,
    visibleBlocks: [],
    archivedBlocks: [],
    textMemory: [],
  };
}

function bboxesOverlapSignificantly(a: NormalizedBBox, b: NormalizedBBox): boolean {
  const oy = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const ox = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (ox <= 0 || oy <= 0) return false;
  const minW = Math.max(1, Math.min(a[3] - a[1], b[3] - b[1]));
  const minH = Math.max(1, Math.min(a[2] - a[0], b[2] - b[0]));
  return ox / minW > 0.4 && oy / minH > 0.4;
}

/**
 * Applies a vertical scroll shift (dyNorm: + means content moved DOWN / user scrolled UP,
 * - means content moved UP / user scrolled DOWN) to the short-term scroll memory:
 * - Visible blocks glide 1:1 with the source text.
 * - Blocks leaving [0..1000] are hidden and archived with their virtual Y coordinates.
 * - Archived blocks re-entering [0..1000] are restored in 0ms with `fromShortTermMemory: true`.
 */
export function applyScrollToMemory(
  state: ShortTermScrollMemoryState,
  dyNorm: number,
  nowMs = Date.now()
): { nextState: ShortTermScrollMemoryState; restoredCount: number; hiddenCount: number } {
  const delta = dyNorm * 1000;
  if (Math.abs(delta) < 0.25) {
    return { nextState: state, restoredCount: 0, hiddenCount: 0 };
  }

  const nextVirtualOffset = state.virtualScrollOffset - delta;
  const activeArchive: ArchivedScrollBlock[] = state.archivedBlocks.filter(
    (entry) => nowMs - entry.archivedAt <= SHORT_TERM_TTL_MS
  );

  const nextVisible: TextBlock[] = [];
  let hiddenCount = 0;

  for (const block of state.visibleBlocks) {
    const [ymin, xmin, ymax, xmax] = block.bbox;
    const nextYmin = ymin + delta;
    const nextYmax = ymax + delta;

    // Completely scrolled outside the viewport -> hide & archive in short-term memory
    if (nextYmax <= 4 || nextYmin >= 996) {
      hiddenCount++;
      const vYmin = nextYmin + nextVirtualOffset;
      const vYmax = nextYmax + nextVirtualOffset;

      // Deduplicate archive entry at same virtual location
      const dedupIdx = activeArchive.findIndex(
        (e) =>
          Math.abs(e.virtualYmin - vYmin) < 25 &&
          Math.abs(e.block.bbox[1] - xmin) < 40
      );
      const archivedItem: ArchivedScrollBlock = {
        block: { ...block, bbox: [nextYmin, xmin, nextYmax, xmax] },
        virtualYmin: vYmin,
        virtualYmax: vYmax,
        archivedAt: nowMs,
      };
      if (dedupIdx >= 0) {
        activeArchive[dedupIdx] = archivedItem;
      } else {
        activeArchive.push(archivedItem);
      }
    } else {
      nextVisible.push({
        ...block,
        bbox: [nextYmin, xmin, nextYmax, xmax],
      });
    }
  }

  // Restore any archived blocks whose virtual coordinates just scrolled back into [0..1000]
  let restoredCount = 0;
  const remainingArchive: ArchivedScrollBlock[] = [];

  for (const entry of activeArchive) {
    const screenYmin = entry.virtualYmin - nextVirtualOffset;
    const screenYmax = entry.virtualYmax - nextVirtualOffset;

    if (screenYmax > 4 && screenYmin < 996) {
      const restoredBbox: NormalizedBBox = [
        screenYmin,
        entry.block.bbox[1],
        screenYmax,
        entry.block.bbox[3],
      ];
      const alreadyVisible = nextVisible.some((vb) =>
        bboxesOverlapSignificantly(vb.bbox, restoredBbox)
      );
      if (!alreadyVisible) {
        nextVisible.push({
          ...entry.block,
          bbox: restoredBbox,
          fromShortTermMemory: true,
          fromCache: true,
        });
        restoredCount++;
      }
    } else {
      remainingArchive.push(entry);
    }
  }

  const trimmedArchive =
    remainingArchive.length > MAX_ARCHIVED_BLOCKS
      ? remainingArchive.slice(remainingArchive.length - MAX_ARCHIVED_BLOCKS)
      : remainingArchive;

  return {
    nextState: {
      ...state,
      virtualScrollOffset: nextVirtualOffset,
      visibleBlocks: nextVisible,
      archivedBlocks: trimmedArchive,
    },
    restoredCount,
    hiddenCount,
  };
}

/**
 * Reconciles newly detected/visible blocks against short-term text memory + long-term cache:
 * - Previously seen paragraphs hit 0ms short-term memory (no re-translation).
 * - Genuinely new paragraphs are recorded into short-term memory.
 * - Stale blocks not in the current viewport are pruned cleanly.
 */
export function reconcileBlocksWithShortTermMemory(
  state: ShortTermScrollMemoryState,
  incomingBlocks: TextBlock[],
  mode: ContentMode,
  longTermCache: CacheEntry[] = [],
  nowMs = Date.now()
): {
  nextState: ShortTermScrollMemoryState;
  visibleBlocks: TextBlock[];
  memoryHits: number;
  newlyTranslated: number;
} {
  const freshTextMemory: ShortTermTextEntry[] = state.textMemory.filter(
    (e) => nowMs - e.updatedAt <= SHORT_TERM_TTL_MS
  );

  let memoryHits = 0;
  let newlyTranslated = 0;

  const resolved: TextBlock[] = incomingBlocks.map((block) => {
    const stHit = findFuzzyCacheMatch(block.sourceText, mode, freshTextMemory, 0.86);
    if (stHit) {
      memoryHits++;
      return {
        ...block,
        translatedText: stHit.translatedText,
        fromCache: true,
        fromShortTermMemory: true,
      };
    }

    const ltHit = findFuzzyCacheMatch(block.sourceText, mode, longTermCache, 0.86);
    if (ltHit) {
      memoryHits++;
      upsertShortTermText(freshTextMemory, block.sourceText, ltHit.translatedText, block.detectedLang, mode, nowMs);
      return {
        ...block,
        translatedText: ltHit.translatedText,
        fromCache: true,
        fromShortTermMemory: true,
      };
    }

    newlyTranslated++;
    upsertShortTermText(freshTextMemory, block.sourceText, block.translatedText, block.detectedLang, mode, nowMs);
    return {
      ...block,
      fromCache: false,
      fromShortTermMemory: false,
    };
  });

  // Remove archive entries that are currently visible on screen so they don't duplicate
  const cleanedArchive = state.archivedBlocks.filter((entry) => {
    if (nowMs - entry.archivedAt > SHORT_TERM_TTL_MS) return false;
    const screenBbox: NormalizedBBox = [
      entry.virtualYmin - state.virtualScrollOffset,
      entry.block.bbox[1],
      entry.virtualYmax - state.virtualScrollOffset,
      entry.block.bbox[3],
    ];
    return !resolved.some((vb) => bboxesOverlapSignificantly(vb.bbox, screenBbox));
  });

  return {
    nextState: {
      virtualScrollOffset: state.virtualScrollOffset,
      visibleBlocks: resolved,
      archivedBlocks: cleanedArchive,
      textMemory:
        freshTextMemory.length > MAX_SHORT_TERM_TEXT
          ? freshTextMemory.slice(freshTextMemory.length - MAX_SHORT_TERM_TEXT)
          : freshTextMemory,
    },
    visibleBlocks: resolved,
    memoryHits,
    newlyTranslated,
  };
}

function upsertShortTermText(
  list: ShortTermTextEntry[],
  sourceText: string,
  translatedText: string,
  detectedLang: string,
  mode: ContentMode,
  nowMs: number
) {
  const key = buildCacheKey(sourceText, mode);
  const normalized = normalizeForFuzzyMatch(sourceText);
  if (!normalized) return;

  const idx = list.findIndex((e) => e.key === key);
  if (idx >= 0) {
    list[idx] = { ...list[idx], translatedText, updatedAt: nowMs };
  } else {
    list.push({
      key,
      normalized,
      sourceText,
      translatedText,
      detectedLang,
      mode,
      updatedAt: nowMs,
    });
  }
}
