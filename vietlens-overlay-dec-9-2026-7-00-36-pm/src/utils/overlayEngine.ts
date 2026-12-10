import type {
  CacheEntry,
  ContentMode,
  FrameDiffConfig,
  FrameDiffState,
  NormalizedBBox,
  PixelRect,
  RGBColor,
  RoiRect,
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
 * Converts normalized [ymin, xmin, ymax, xmax] (0..1000) to clamped pixel coordinates.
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
  const y1 = Math.max(0, Math.min(imgHeight, Math.round(offsetY + (ymin / 1000) * targetH)));
  const x2 = Math.max(x1 + 12, Math.min(imgWidth, Math.round(offsetX + (xmax / 1000) * targetW)));
  const y2 = Math.max(y1 + 12, Math.min(imgHeight, Math.round(offsetY + (ymax / 1000) * targetH)));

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
 * Background Masking Secret:
 * Samples the central 55% of each edge just inside the bounding box (skipping rounded corners
 * and outer comic strokes) and takes the median RGB color so the mask blends seamlessly into
 * speech bubbles, JRPG dialogue windows, or light UI cards.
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

  const minSide = Math.min(box.width, box.height);
  const inset = Math.max(2, Math.min(8, Math.floor(minSide * 0.08)));
  const cornerSkipX = Math.floor(box.width * 0.22);
  const cornerSkipY = Math.floor(box.height * 0.22);

  const startX = box.x + cornerSkipX;
  const endX = Math.max(startX + 1, box.x + box.width - cornerSkipX);
  const stepX = Math.max(1, Math.floor((endX - startX) / 10));

  const startY = box.y + cornerSkipY;
  const endY = Math.max(startY + 1, box.y + box.height - cornerSkipY);
  const stepY = Math.max(1, Math.floor((endY - startY) / 8));

  const topY = Math.max(0, box.y + inset);
  const botY = Math.min(imgHeight - 1, box.y + box.height - inset);
  for (let x = startX; x <= endX; x += stepX) {
    pushPixel(x, topY);
    pushPixel(x, botY);
  }

  const leftX = Math.max(0, box.x + inset);
  const rightX = Math.min(imgWidth - 1, box.x + box.width - inset);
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
 * Auto-Fit Font Sizing engine:
 * Binary searches for the largest font size between [minFontSize, maxFontSize]
 * such that the wrapped Vietnamese text fits comfortably inside boxWidth x boxHeight.
 */
export function fitTextToBox(
  text: string,
  boxWidth: number,
  boxHeight: number,
  measureWidth: (str: string, fontSize: number) => number,
  options?: {
    minFontSize?: number;
    maxFontSize?: number;
    lineHeightRatio?: number;
    paddingX?: number;
    paddingY?: number;
  }
): FittedTextLayout {
  const minFont = options?.minFontSize ?? 11;
  const maxFont = options?.maxFontSize ?? 34;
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
  entries: CacheEntry[],
  minSimilarity = 0.86
): CacheEntry | null {
  const exactKey = buildCacheKey(sourceText, mode);
  for (const entry of entries) {
    if (entry.key === exactKey) return entry;
  }

  const targetNorm = normalizeForFuzzyMatch(sourceText);
  if (targetNorm.length < 4) return null;

  let best: CacheEntry | null = null;
  let bestScore = minSimilarity;

  for (const entry of entries) {
    // Allow matching same mode first, or any mode if similarity is nearly identical (>= 0.94)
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
  /** Normalized vertical shift (-1..+1): positive means content moved downward on screen */
  dyNorm: number;
  mad: number;
  zeroMad: number;
}

/**
 * Scroll-Resilient Tracker:
 * Compares two tiny grayscale grids (e.g. 32x32) across vertical offsets [-maxShiftRows..+maxShiftRows]
 * to detect when the user simply scrolled slightly up or down, allowing existing overlays to glide
 * along in 0ms without re-triggering OCR.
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

  const computeMad = (dy: number): number => {
    const startRow = Math.max(0, -dy);
    const endRow = Math.min(height, height - dy);
    const rows = endRow - startRow;
    if (rows < Math.floor(height * 0.5)) return 255;

    let sum = 0;
    let count = 0;
    for (let r = startRow; r < endRow; r++) {
      const prevOff = r * width;
      const currOff = (r + dy) * width;
      for (let c = 2; c < width - 2; c++) {
        sum += Math.abs(prevGrid[prevOff + c] - currGrid[currOff + c]);
        count++;
      }
    }
    return count > 0 ? sum / count : 255;
  };

  const zeroMad = computeMad(0);
  let bestDy = 0;
  let bestMad = zeroMad;

  for (let dy = -maxShiftRows; dy <= maxShiftRows; dy++) {
    if (dy === 0) continue;
    const mad = computeMad(dy);
    if (mad < bestMad) {
      bestMad = mad;
      bestDy = dy;
    }
  }

  const isClearScroll =
    bestDy !== 0 && bestMad <= maxAllowedMad && bestMad < zeroMad * 0.65;

  return {
    matched: isClearScroll,
    dyRows: isClearScroll ? bestDy : 0,
    dyNorm: isClearScroll ? bestDy / height : 0,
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
      const nextYmin = Math.max(0, Math.min(1000, ymin + delta));
      const nextYmax = Math.max(0, Math.min(1000, ymax + delta));
      return {
        ...block,
        bbox: [nextYmin, xmin, nextYmax, xmax] as NormalizedBBox,
      };
    })
    .filter((b) => b.bbox[2] - b.bbox[0] >= 16);
}
