/* VietLens Manga Pipeline — Contour-Aware Vietnamese Typesetting (Clean-Room Implementation)
 *   - Elliptical / diamond / ray-cast polygon chord sampling
 *   - Dynamic Programming (DP) line breaking that hugs bubble curvature (narrower first/last lines)
 *     and NEVER splits Vietnamese words mid-word
 *   - Binary search for largest readable `fontSize` with 2D centering
 *   - Vietnamese comic font stack + contrast-adaptive rescue `strokeText` (`lineJoin = 'round'`,
 *     `~0.18 * fontSize`, opposite polarity) on dark/artwork backgrounds
 *   - `devicePixelRatio` crisp canvas rendering
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensTypesetter = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VIETNAMESE_COMIC_FONT_STACK =
    '"VietLensComicNormal", "Be Vietnam Pro", "Nunito", "Comic Neue", "Segoe UI", system-ui, sans-serif';

  function parseRgb(colorStr) {
    if (!colorStr) return [0, 0, 0];
    const s = String(colorStr).trim();
    const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    const rgb = s.match(/rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (s.toLowerCase() === "white") return [255, 255, 255];
    return [0, 0, 0];
  }

  function relLuminance(rgb) {
    const ch = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
  }

  function contrastRatio(fgRgb, bgRgb) {
    const l1 = relLuminance(fgRgb);
    const l2 = relLuminance(bgRgb);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  /**
   * Generate a smooth elliptical or diamond contour polygon inside `(width, height)`.
   */
  function generateShapeContour(shape, width, height, segments) {
    const w = Math.max(8, Number(width) || 8);
    const h = Math.max(8, Number(height) || 8);
    const cx = w * 0.5;
    const cy = h * 0.5;
    if (shape === "diamond") {
      return [
        { x: cx, y: 0 },
        { x: w, y: cy },
        { x: cx, y: h },
        { x: 0, y: cy }
      ];
    }
    const n = Math.max(16, segments || 32);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      pts.push({ x: cx + cx * Math.cos(a), y: cy + cy * Math.sin(a) });
    }
    return pts;
  }

  /**
   * Compute widest horizontal interior span `[left, right]` of a closed polygon at scanline `y`.
   */
  function computeChordSpanAtY(poly, y) {
    const xs = [];
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = poly[j];
      const b = poly[i];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
    if (xs.length < 2) return null;
    xs.sort((a, b) => a - b);
    let best = null;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const l = xs[i];
      const r = xs[i + 1];
      if (!best || r - l > best[1] - best[0]) {
        best = [l, r];
      }
    }
    return best;
  }

  /**
   * Dynamic Programming contour-aware line breaker across `numLines = rowSlots.length`.
   * Strictly keeps every Vietnamese word intact (no mid-word splits) and penalizes
   * ragged whitespace relative to each row's chord width so lines naturally hug ovals/diamonds.
   */
  function wrapWordsContourDP(words, wordWidths, spaceWidth, rowSlots) {
    const W = words.length;
    const L = rowSlots.length;
    if (W === 0 || L === 0 || W < L) {
      // Allow fewer words than slots only when packed into fewer lines by caller
      if (W > L) return null;
    }

    // Prefix sum of word widths for O(1) line width lookup
    const pref = new Float64Array(W + 1);
    for (let i = 0; i < W; i++) {
      pref[i + 1] = pref[i] + wordWidths[i];
    }
    const lineWidth = (i, j) => (pref[j] - pref[i]) + Math.max(0, j - i - 1) * spaceWidth;

    // dp[r][j] = min cost to place words[0..j-1] into rows[0..r-1]
    const INF = 1e18;
    const dp = Array.from({ length: L + 1 }, () => new Float64Array(W + 1).fill(INF));
    const prev = Array.from({ length: L + 1 }, () => new Int32Array(W + 1).fill(-1));
    dp[0][0] = 0;

    for (let r = 1; r <= L; r++) {
      const slotW = rowSlots[r - 1].width;
      const isOuter = r === 1 || r === L;
      for (let j = r; j <= W; j++) {
        for (let i = r - 1; i < j; i++) {
          if (dp[r - 1][i] >= INF) continue;
          const lw = lineWidth(i, j);
          if (lw > slotW) continue;
          const slack = (slotW - lw) / Math.max(1, slotW);
          // Cubic badness (aligned with Kites/Knuth-Plass): strongly prefers balanced lines hugging bubble arc
          let cost = slack * slack * slack * (isOuter ? 1.2 : 1.0);
          // Penalize orphaned single short word when multi-word lines exist
          if (j - i === 1 && W >= 4 && lw < slotW * 0.28) {
            cost += 0.35;
          }
          const totalCost = dp[r - 1][i] + cost;
          if (totalCost < dp[r][j]) {
            dp[r][j] = totalCost;
            prev[r][j] = i;
          }
        }
      }
    }

    if (dp[L][W] >= INF) return null;

    // Backtrack optimal line splits
    const lines = new Array(L);
    let cur = W;
    for (let r = L; r >= 1; r--) {
      const start = prev[r][cur];
      lines[r - 1] = words.slice(start, cur).join(" ");
      cur = start;
    }
    const rawCost = dp[L][W];
    const normalizedCost = rawCost / L + L * 0.08;
    return { lines, cost: normalizedCost, rawCost };
  }

  /**
   * Fit Vietnamese text inside an arbitrary closed polygon (`contourPoly`) using
   * contour-aware DP line breaking + binary search over `fontSize`.
   */
  function layoutContourAwareVietnamese(contourPoly, text, measureWidthFn, options) {
    const opts = options || {};
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    const poly =
      Array.isArray(contourPoly) && contourPoly.length >= 3
        ? contourPoly
        : generateShapeContour(opts.shape || "ellipse", opts.width || 160, opts.height || 100);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const frameW = Math.max(8, maxX - minX);
    const frameH = Math.max(8, maxY - minY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    if (!clean) {
      return { fontSize: 12, lineHeight: 14.4, lines: [], bounds: { minX, minY, maxX, maxY }, overflowed: false };
    }

    const measure =
      typeof measureWidthFn === "function"
        ? measureWidthFn
        : (str, fs) => str.length * fs * 0.54;

    const minFont = Math.max(6, Number(opts.minFont) || 8);
    const maxFont = Math.max(minFont, Number(opts.maxFont) || 44);
    const linePitch = Math.max(1.08, Math.min(1.5, Number(opts.linePitch) || 1.22));
    const padRatio = Math.max(0.04, Math.min(0.18, opts.paddingRatio != null ? Number(opts.paddingRatio) : 0.08));
    const padX = frameW * padRatio * 0.5;
    const padY = frameH * padRatio * 0.5;
    const usableTop = minY + padY;
    const usableH = Math.max(6, frameH - padY * 2);

    // Split into intact Vietnamese words (space-delimited syllables/tokens; NEVER split mid-word in primary DP pass)
    const words = clean.split(" ").filter(Boolean);
    const chordCache = new Map();
    const getChordSpan = (y) => {
      const key = Math.round(y * 2);
      if (chordCache.has(key)) return chordCache.get(key);
      const sp = computeChordSpanAtY(poly, y);
      chordCache.set(key, sp);
      return sp;
    };

    function tryAtFontSize(fontSize) {
      const lineH = fontSize * linePitch;
      const inkH = fontSize;
      const maxLines = Math.min(words.length, Math.max(1, Math.floor((usableH - inkH) / lineH) + 1));
      const wordWidths = words.map((w) => measure(w, fontSize));
      const spaceWidth = measure(" ", fontSize);

      for (let numLines = 1; numLines <= maxLines; numLines++) {
        const blockH = inkH + (numLines - 1) * lineH;
        const startY = usableTop + (usableH - blockH) * 0.5;
        const rowSlots = [];
        let valid = true;

        for (let r = 0; r < numLines; r++) {
          const yTop = startY + r * lineH;
          // Sample 3 scanlines across the glyph height to guarantee corners never clip bubble walls
          let bestL = -Infinity;
          let bestR = Infinity;
          for (const frac of [0.15, 0.5, 0.85]) {
            const sp = getChordSpan(yTop + inkH * frac);
            if (!sp) {
              valid = false;
              break;
            }
            if (sp[0] + padX > bestL) bestL = sp[0] + padX;
            if (sp[1] - padX < bestR) bestR = sp[1] - padX;
          }
          if (!valid || bestR <= bestL + 4) {
            valid = false;
            break;
          }
          rowSlots.push({
            cx: (bestL + bestR) * 0.5,
            cy: yTop + inkH * 0.5,
            width: bestR - bestL
          });
        }
        if (!valid) continue;

        const dpRes = wrapWordsContourDP(words, wordWidths, spaceWidth, rowSlots);
        if (dpRes) {
          return {
            fontSize,
            lineHeight: lineH,
            lines: dpRes.lines.map((lineText, idx) => ({
              text: lineText,
              cx: rowSlots[idx].cx,
              cy: rowSlots[idx].cy,
              x: rowSlots[idx].cx,
              y: rowSlots[idx].cy,
              maxWidth: rowSlots[idx].width
            })),
            cost: dpRes.cost,
            bounds: { minX, minY, maxX, maxY },
            overflowed: false
          };
        }
      }
      return null;
    }

    // Binary search for largest fitting fontSize
    const isShortPhrase = words.length <= 3 || clean.length <= 16;
    const areaFactor = isShortPhrase ? 1.95 : 1.65;
    const areaEstimate = Math.min(
      maxFont,
      Math.max(minFont + 2, Math.sqrt((frameW * frameH) / Math.max(isShortPhrase ? 4 : 6, clean.length)) * areaFactor)
    );
    let lo = minFont;
    let hi = Math.max(minFont, isShortPhrase ? maxFont : areaEstimate);
    let best = tryAtFontSize(hi);

    if (!best) {
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) * 0.5;
        const candidate = tryAtFontSize(mid);
        if (candidate) {
          best = candidate;
          lo = mid;
        } else {
          hi = mid;
        }
        if (hi - lo < 0.35) break;
      }
    } else if (hi < maxFont) {
      // If areaEstimate already fits, check whether a larger readable size still fits cleanly
      let upLo = hi;
      let upHi = maxFont;
      for (let iter = 0; iter < 8; iter++) {
        const mid = (upLo + upHi) * 0.5;
        const candidate = tryAtFontSize(mid);
        if (candidate) {
          best = candidate;
          upLo = mid;
        } else {
          upHi = mid;
        }
        if (upHi - upLo < 0.4) break;
      }
    }

    if (best) return best;

    // Graceful fallback: smallest readable font; break ONLY unbreakable oversized tokens (e.g. "AAAAAAAHHH!!")
    const fallbackFs = Math.max(6, minFont);
    const lh = fallbackFs * linePitch;
    const maxLineW = Math.max(24, frameW * 0.82);
    const approxChars = Math.max(4, Math.floor(maxLineW / Math.max(3, fallbackFs * 0.54)));
    const fbLines = [];
    let line = "";
    for (let i = 0; i < words.length; i++) {
      let tok = words[i];
      if (tok.length > approxChars + 2 && measure(tok, fallbackFs) > maxLineW) {
        if (line) {
          fbLines.push(line);
          line = "";
        }
        const chunkLen = Math.max(3, approxChars - 1);
        while (tok.length > chunkLen + 1) {
          fbLines.push(tok.slice(0, chunkLen) + "-");
          tok = tok.slice(chunkLen);
        }
      }
      const cand = line ? line + " " + tok : tok;
      if (cand.length <= approxChars || !line) {
        line = cand;
      } else {
        fbLines.push(line);
        line = tok;
      }
    }
    if (line) fbLines.push(line);

    return {
      fontSize: fallbackFs,
      lineHeight: lh,
      lines: fbLines.map((t, i) => ({
        text: t,
        cx,
        cy: cy - ((fbLines.length - 1) * lh) * 0.5 + i * lh,
        x: cx,
        y: cy - ((fbLines.length - 1) * lh) * 0.5 + i * lh,
        maxWidth: frameW * 0.82
      })),
      bounds: { minX, minY, maxX, maxY },
      overflowed: true
    };
  }

  /**
   * Contrast-adaptive rescue stroke for text over complex artwork or without a white speech bubble.
   * Uses `lineJoin = 'round'`, `lineWidth ≈ 0.18 * fontSize`, and opposite polarity to `fillText`.
   */
  function computeContrastRescueStroke(fgColor, bgColor, fontSize, options) {
    const opts = options || {};
    const fgRgb = parseRgb(fgColor || "#111827");
    const bgRgb = bgColor ? parseRgb(bgColor) : null;
    const fgLum = relLuminance(fgRgb);
    const onArtwork = Boolean(opts.onArtwork);
    const ratio = bgRgb ? contrastRatio(fgRgb, bgRgb) : 1;
    const needsStroke = onArtwork || !bgRgb || ratio < (opts.minContrast || 4.5);

    if (!needsStroke) {
      return { enabled: false, strokeColor: "transparent", lineWidth: 0, lineJoin: "round", contrast: ratio };
    }

    // Opposite polarity: light fill -> dark outline, dark fill -> crisp white outline
    const strokeColor = fgLum >= 0.45 ? "#0b0f17" : "#ffffff";
    const ratioScale = opts.strokeRatio != null ? Number(opts.strokeRatio) : 0.18;
    const lineWidth = Math.max(1.2, Math.round(Math.max(8, Number(fontSize) || 14) * ratioScale * 10) / 10);

    return {
      enabled: true,
      strokeColor,
      lineWidth,
      lineJoin: "round",
      contrast: ratio
    };
  }

  /**
   * Render a computed layout onto a 2D Canvas / OffscreenCanvas context with `devicePixelRatio` sharpness.
   */
  function renderTypesetOnCanvas(ctx, layout, styleOptions) {
    if (!ctx || !layout || !Array.isArray(layout.lines) || layout.lines.length === 0) return;
    const opts = styleOptions || {};
    const dpr = Math.max(1, Number(opts.dpr) || (typeof globalThis.devicePixelRatio === "number" ? globalThis.devicePixelRatio : 1));
    const fontFamily = opts.fontFamily || VIETNAMESE_COMIC_FONT_STACK;
    const fontWeight = opts.fontWeight || "600";
    const fillColor = opts.fillColor || "#111827";
    const rescue = computeContrastRescueStroke(fillColor, opts.bgColor, layout.fontSize, {
      onArtwork: opts.onArtwork,
      strokeRatio: opts.strokeRatio
    });

    ctx.save();
    if (dpr !== 1 && typeof ctx.scale === "function" && !opts.alreadyScaled) {
      ctx.scale(dpr, dpr);
    }
    ctx.font = `${fontWeight} ${layout.fontSize.toFixed(1)}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = rescue.lineJoin;
    ctx.miterLimit = 2;

    for (let i = 0; i < layout.lines.length; i++) {
      const ln = layout.lines[i];
      if (rescue.enabled && typeof ctx.strokeText === "function") {
        ctx.strokeStyle = rescue.strokeColor;
        ctx.lineWidth = rescue.lineWidth;
        ctx.strokeText(ln.text, ln.cx, ln.cy);
      }
      if (typeof ctx.fillText === "function") {
        ctx.fillStyle = fillColor;
        ctx.fillText(ln.text, ln.cx, ln.cy);
      }
    }
    ctx.restore();
  }

  /**
   * Kites-style rollback guard for Voronoi-partitioned shared speech bubbles.
   * Rejects a clipped sub-chamber cell if it overflows when the full chamber fits,
   * or shrinks fontSize below `minSharedFontRatio` (default 0.85) AND below `minReadableFont`.
   */
  function evaluateSharedBubbleRollback(fullPoly, clippedPoly, text, measureWidthFn, options) {
    const opts = options || {};
    const minRatio = opts.minSharedFontRatio != null ? Number(opts.minSharedFontRatio) : 0.85;
    const minReadableFont = opts.minReadableFont != null ? Number(opts.minReadableFont) : 10.5;
    const layoutOpts = {
      minFont: opts.minFont != null ? Number(opts.minFont) : 7,
      maxFont: opts.maxFont != null ? Number(opts.maxFont) : 28,
      linePitch: opts.linePitch != null ? Number(opts.linePitch) : 1.2
    };

    const fullLayout = layoutContourAwareVietnamese(fullPoly, text, measureWidthFn, layoutOpts);
    if (!Array.isArray(clippedPoly) || clippedPoly.length < 3) {
      return { rolledBack: true, poly: fullPoly, layout: fullLayout, ratio: 0, reason: "degenerate-cell" };
    }

    const cellLayout = layoutContourAwareVietnamese(clippedPoly, text, measureWidthFn, layoutOpts);
    const ratio = fullLayout.fontSize > 0 ? cellLayout.fontSize / fullLayout.fontSize : 1;

    if (cellLayout.overflowed && !fullLayout.overflowed) {
      return { rolledBack: true, poly: fullPoly, layout: fullLayout, ratio, reason: "cell-overflow" };
    }
    if (ratio < minRatio && cellLayout.fontSize < minReadableFont) {
      return { rolledBack: true, poly: fullPoly, layout: fullLayout, ratio, reason: "font-ratio-too-small" };
    }
    return { rolledBack: false, poly: clippedPoly, layout: cellLayout, ratio, reason: "ok" };
  }

  /**
   * Clamp a normalized `[y1, x1, y2, x2]` render bbox (0..1000) strictly inside
   * `[padNorm, 1000 - padNorm]`. Shifts the box inward when hitting the bottom/right
   * edge instead of slicing text height/width off.
   */
  function clampRenderBboxToImage(bbox, padNorm) {
    if (!Array.isArray(bbox) || bbox.length < 4) return bbox;
    const pad = Math.max(0, Math.min(40, padNorm != null ? Number(padNorm) : 8));
    const minCoord = pad;
    const maxCoord = 1000 - pad;
    const maxSpan = Math.max(10, maxCoord - minCoord);

    let y1 = Number(bbox[0]) || 0;
    let x1 = Number(bbox[1]) || 0;
    let y2 = Number(bbox[2]) || 0;
    let x2 = Number(bbox[3]) || 0;
    if (y2 < y1) { const t = y1; y1 = y2; y2 = t; }
    if (x2 < x1) { const t = x1; x1 = x2; x2 = t; }

    let h = Math.min(maxSpan, Math.max(14, y2 - y1));
    let w = Math.min(maxSpan, Math.max(14, x2 - x1));

    if (y1 < minCoord) {
      y1 = minCoord;
      y2 = y1 + h;
    }
    if (y2 > maxCoord) {
      y2 = maxCoord;
      y1 = Math.max(minCoord, y2 - h);
    }
    if (x1 < minCoord) {
      x1 = minCoord;
      x2 = x1 + w;
    }
    if (x2 > maxCoord) {
      x2 = maxCoord;
      x1 = Math.max(minCoord, x2 - w);
    }
    return [y1, x1, y2, x2];
  }

  /**
   * Resolve overlapping dialogue/narration render bboxes (normalized 0..1000) so text
   * inside double or adjacent speech bubbles never renders directly on top of a neighbor.
   * Mutates nothing; returns a new array of `[y1, x1, y2, x2]` boxes + `collidedFlags`.
   */
  function resolveBubbleBoxCollisions(entries, options) {
    const opts = options || {};
    const gap = Math.max(2, opts.gapNorm != null ? Number(opts.gapNorm) : 6);
    const pad = opts.padNorm != null ? Number(opts.padNorm) : 8;
    const minW = Math.max(20, opts.minW != null ? Number(opts.minW) : 34);
    const minH = Math.max(18, opts.minH != null ? Number(opts.minH) : 24);
    const maxPasses = Math.max(1, Math.min(6, opts.maxPasses != null ? Number(opts.maxPasses) : 4));

    const boxes = (Array.isArray(entries) ? entries : []).map((e) =>
      e && Array.isArray(e.bbox) && e.bbox.length >= 4
        ? clampRenderBboxToImage(e.bbox, pad)
        : null
    );
    const collided = new Array(boxes.length).fill(false);

    for (let pass = 0; pass < maxPasses; pass++) {
      let movedAny = false;
      for (let i = 0; i < boxes.length; i++) {
        const ei = entries[i];
        const a = boxes[i];
        if (!a || !ei || ei.isSfx) continue;

        for (let j = i + 1; j < boxes.length; j++) {
          const ej = entries[j];
          const b = boxes[j];
          if (!b || !ej || ej.isSfx) continue;

          const ovW = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
          const ovH = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
          if (ovW <= 2 || ovH <= 2) continue;

          const aArea = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
          const bArea = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
          const interRatio = (ovW * ovH) / Math.min(aArea, bArea);
          if (interRatio < 0.04 && ovW < 8 && ovH < 8) continue;

          collided[i] = true;
          collided[j] = true;
          movedAny = true;

          const acx = Array.isArray(ei.anchorCenter) ? ei.anchorCenter[0] : (a[1] + a[3]) * 0.5;
          const acy = Array.isArray(ei.anchorCenter) ? ei.anchorCenter[1] : (a[0] + a[2]) * 0.5;
          const bcx = Array.isArray(ej.anchorCenter) ? ej.anchorCenter[0] : (b[1] + b[3]) * 0.5;
          const bcy = Array.isArray(ej.anchorCenter) ? ej.anchorCenter[1] : (b[0] + b[2]) * 0.5;

          const dx = Math.abs(acx - bcx);
          const dy = Math.abs(acy - bcy);
          const splitVertical = dy >= dx || (dx < 8 && dy < 8);

          if (splitVertical) {
            const topIsA = acy < bcy || (acy === bcy && i < j);
            const top = topIsA ? a : b;
            const bot = topIsA ? b : a;
            const unionTop = Math.min(top[0], bot[0]);
            const unionBot = Math.max(top[2], bot[2]);
            let mid = (acy + bcy) * 0.5;
            if (Math.abs(acy - bcy) < 4) {
              mid = (unionTop + unionBot) * 0.5;
            }
            const safeTopLimit = Math.max(unionTop + minH, Math.min(unionBot - minH - gap, mid - gap * 0.5));
            const safeBotStart = Math.min(unionBot - minH, Math.max(unionTop + minH + gap, mid + gap * 0.5));
            if (safeBotStart > safeTopLimit) {
              top[2] = Math.min(top[2], safeTopLimit);
              bot[0] = Math.max(bot[0], safeBotStart);
              if (top[2] - top[0] < minH) top[0] = Math.max(pad, top[2] - minH);
              if (bot[2] - bot[0] < minH) bot[2] = Math.min(1000 - pad, bot[0] + minH);
            }
          } else {
            const leftIsA = acx < bcx || (acx === bcx && i < j);
            const left = leftIsA ? a : b;
            const right = leftIsA ? b : a;
            const unionL = Math.min(left[1], right[1]);
            const unionR = Math.max(left[3], right[3]);
            const mid = (acx + bcx) * 0.5;
            const safeLeftLimit = Math.max(unionL + minW, Math.min(unionR - minW - gap, mid - gap * 0.5));
            const safeRightStart = Math.min(unionR - minW, Math.max(unionL + minW + gap, mid + gap * 0.5));
            if (safeRightStart > safeLeftLimit) {
              left[3] = Math.min(left[3], safeLeftLimit);
              right[1] = Math.max(right[1], safeRightStart);
              if (left[3] - left[1] < minW) left[1] = Math.max(pad, left[3] - minW);
              if (right[3] - right[1] < minW) right[3] = Math.min(1000 - pad, right[1] + minW);
            }
          }
        }
      }
      if (!movedAny) break;
    }

    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i]) boxes[i] = clampRenderBboxToImage(boxes[i], pad);
    }
    return { boxes, collided };
  }

  return {
    VIETNAMESE_COMIC_FONT_STACK,
    generateShapeContour,
    computeChordSpanAtY,
    wrapWordsContourDP,
    layoutContourAwareVietnamese,
    evaluateSharedBubbleRollback,
    computeContrastRescueStroke,
    renderTypesetOnCanvas,
    clampRenderBboxToImage,
    resolveBubbleBoxCollisions
  };
});
