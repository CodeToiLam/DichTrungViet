/* VietLens Manga Pipeline — Stroke-Level Masking & Fast Inpainting (Clean-Room Implementation)
 * Pure TypedArray (`Uint8Array`, `Uint8ClampedArray`, `Float32Array`, `Int32Array`) implementation:
 *   1. `buildStrokeMask`: local 1D Otsu threshold + RGB color distance from border median +
 *      2–3px circular morphological dilation clamped safely away from bubble walls.
 *   2. `fillMedianBackground`: ultra-fast 256-bin median RGB fill + 1px edge feathering for
 *      low-variance flat speech bubbles / clean panels.
 *   3. `inpaintTeleaFMM`: Alexandru Telea (2004) Fast Marching Method solving the Eikonal PDE
 *      with directional, level-set, and distance weighting for gradients & complex artwork.
 *   4. `smartInpaintRegion`: variance-based dispatcher (<100ms/image budget).
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensInpainter = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function medianFromHist(hist, total) {
    const half = total * 0.5;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= half) return i;
    }
    return 127;
  }

  /**
   * Build a stroke-level binary mask (`Uint8Array`, 1 = text stroke to erase, 0 = background).
   * Combines local Otsu luminance thresholding with Euclidean RGB color distance from the
   * patch border median, followed by 2–3px circular dilation clamped by `interiorMask`.
   */
  function buildStrokeMask(rgba, width, height, options) {
    const opts = options || {};
    const total = width * height;
    const mask = new Uint8Array(total);
    if (!rgba || width < 4 || height < 4 || rgba.length < total * 4) {
      return { mask, empty: true, isBgLight: true, otsuThresh: 127, medianBg: [255, 255, 255] };
    }

    const gray = new Uint8Array(total);
    const hist = new Uint32Array(256);
    const bHistR = new Uint32Array(256);
    const bHistG = new Uint32Array(256);
    const bHistB = new Uint32Array(256);
    let bCount = 0;
    let bLumSum = 0;

    for (let y = 0; y < height; y++) {
      const row = y * width;
      const edgeY = y <= 1 || y >= height - 2;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const off = idx * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
        gray[idx] = lum;
        hist[lum]++;
        if (edgeY || x <= 1 || x >= width - 2) {
          bHistR[r]++;
          bHistG[g]++;
          bHistB[b]++;
          bLumSum += lum;
          bCount++;
        }
      }
    }

    const medR = bCount > 0 ? medianFromHist(bHistR, bCount) : 255;
    const medG = bCount > 0 ? medianFromHist(bHistG, bCount) : 255;
    const medB = bCount > 0 ? medianFromHist(bHistB, bCount) : 255;
    const avgBorderLum = bCount > 0 ? bLumSum / bCount : 255;
    const isBgLight = avgBorderLum >= 120;

    // Border variance determines whether global RGB distance is safe (flat bubble)
    // or would flood a smooth gradient (use integral-image local adaptive contrast instead).
    let bVarSum = 0;
    if (bCount > 1) {
      for (let y = 0; y < height; y++) {
        const edgeY = y <= 1 || y >= height - 2;
        const row = y * width;
        for (let x = 0; x < width; x++) {
          if (!edgeY && x > 1 && x < width - 2) continue;
          const off = (row + x) * 4;
          const dr = rgba[off] - medR;
          const dg = rgba[off + 1] - medG;
          const db = rgba[off + 2] - medB;
          bVarSum += (dr * dr + dg * dg + db * db) / 3;
        }
      }
    }
    const borderVariance = bCount > 1 ? bVarSum / bCount : 0;
    const isGradientBg = borderVariance > 180;

    // 1D Otsu threshold across luminance histogram
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0;
    let wB = 0;
    let maxVar = 0;
    let otsuThresh = 127;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > maxVar) {
        maxVar = between;
        otsuThresh = t;
      }
    }

    const safeThresh = isBgLight
      ? Math.min(otsuThresh, Math.max(30, avgBorderLum - 28))
      : Math.max(otsuThresh, Math.min(225, avgBorderLum + 28));

    // Integral image of luminance for O(1) local mean on gradient/artwork patches
    let integ = null;
    if (isGradientBg) {
      const iw = width + 1;
      integ = new Float64Array(iw * (height + 1));
      for (let y = 0; y < height; y++) {
        let rowAcc = 0;
        const gRow = y * width;
        const iRow = (y + 1) * iw;
        const pRow = y * iw;
        for (let x = 0; x < width; x++) {
          rowAcc += gray[gRow + x];
          integ[iRow + x + 1] = integ[pRow + x + 1] + rowAcc;
        }
      }
    }

    const colorDistThresh = opts.colorDistThreshold != null ? Number(opts.colorDistThreshold) : 48;
    const colorDistSqThresh = colorDistThresh * colorDistThresh;
    const localDelta = opts.localContrastDelta != null ? Number(opts.localContrastDelta) : 34;
    const localWin = Math.max(4, Math.min(10, Math.round(Math.min(width, height) * 0.14)));
    const interiorMask = opts.interiorMask && opts.interiorMask.length === total ? opts.interiorMask : null;

    const padX = opts.padX != null ? Math.max(1, Number(opts.padX)) : Math.max(1, Math.floor(width * 0.03));
    const padY = opts.padY != null ? Math.max(1, Number(opts.padY)) : Math.max(1, Math.floor(height * 0.03));

    const raw = new Uint8Array(total);
    let hits = 0;
    const iw = width + 1;

    for (let y = padY; y < height - padY; y++) {
      const row = y * width;
      const ly0 = Math.max(0, y - localWin);
      const ly1 = Math.min(height, y + localWin + 1);
      for (let x = padX; x < width - padX; x++) {
        const idx = row + x;
        if (interiorMask && !interiorMask[idx]) continue;
        const lum = gray[idx];
        let isStroke = false;
        if (isGradientBg && integ) {
          const lx0 = Math.max(0, x - localWin);
          const lx1 = Math.min(width, x + localWin + 1);
          const area = (lx1 - lx0) * (ly1 - ly0);
          const localSum =
            integ[ly1 * iw + lx1] -
            integ[ly0 * iw + lx1] -
            integ[ly1 * iw + lx0] +
            integ[ly0 * iw + lx0];
          const localMean = localSum / Math.max(1, area);
          isStroke = isBgLight ? lum <= localMean - localDelta : lum >= localMean + localDelta;
        } else {
          const off = idx * 4;
          const dr = rgba[off] - medR;
          const dg = rgba[off + 1] - medG;
          const db = rgba[off + 2] - medB;
          const distSq = dr * dr + dg * dg + db * db;
          const isOtsuInk = isBgLight ? lum <= safeThresh : lum >= safeThresh;
          isStroke = isOtsuInk || distSq >= colorDistSqThresh;
        }
        if (isStroke) {
          raw[idx] = 1;
          hits++;
        }
      }
    }

    const innerArea = Math.max(1, (width - padX * 2) * (height - padY * 2));
    if (hits === 0 || hits / innerArea > 0.58) {
      return { mask, empty: true, isBgLight, otsuThresh: safeThresh, medianBg: [medR, medG, medB] };
    }

    // Adaptive circular morphological dilation clamped strictly inside interiorMask (never erodes bubble wall):
    // When `fontHeight` is supplied, scale radius by ~12% of glyph height [2..5]px to swallow white halos on artwork SFX.
    let dilatePx;
    if (opts.dilatePx != null) {
      dilatePx = Math.max(1, Math.min(6, Math.round(Number(opts.dilatePx))));
    } else if (opts.fontHeight != null && Number(opts.fontHeight) > 0) {
      dilatePx = Math.max(2, Math.min(5, Math.round(Number(opts.fontHeight) * 0.12)));
    } else {
      dilatePx = 2;
    }
    const rSq = dilatePx * dilatePx + 1;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (!raw[row + x]) continue;
        const y0 = Math.max(1, y - dilatePx);
        const y1 = Math.min(height - 2, y + dilatePx);
        const x0 = Math.max(1, x - dilatePx);
        const x1 = Math.min(width - 2, x + dilatePx);
        for (let ny = y0; ny <= y1; ny++) {
          const dy = ny - y;
          const nRow = ny * width;
          for (let nx = x0; nx <= x1; nx++) {
            const dx = nx - x;
            if (dx * dx + dy * dy <= rSq) {
              const nIdx = nRow + nx;
              if (!interiorMask || interiorMask[nIdx]) {
                mask[nIdx] = 1;
              }
            }
          }
        }
      }
    }

    return { mask, empty: false, isBgLight, otsuThresh: safeThresh, medianBg: [medR, medG, medB] };
  }

  /**
   * Compute mean RGB variance of unmasked background pixels surrounding the mask.
   * Low variance (<= ~180) indicates a flat speech bubble suitable for fast median fill;
   * high variance indicates gradients, screentones, or artwork needing Telea FMM.
   */
  function computeRegionColorVariance(rgba, width, height, mask) {
    const total = width * height;
    let sumR = 0, sumG = 0, sumB = 0, count = 0;
    for (let i = 0; i < total; i++) {
      if (mask && mask[i]) continue;
      const off = i * 4;
      sumR += rgba[off];
      sumG += rgba[off + 1];
      sumB += rgba[off + 2];
      count++;
    }
    if (count < 4) return 0;
    const mR = sumR / count;
    const mG = sumG / count;
    const mB = sumB / count;
    let varSum = 0;
    for (let i = 0; i < total; i++) {
      if (mask && mask[i]) continue;
      const off = i * 4;
      const dr = rgba[off] - mR;
      const dg = rgba[off + 1] - mG;
      const db = rgba[off + 2] - mB;
      varSum += (dr * dr + dg * dg + db * db) / 3;
    }
    return varSum / count;
  }

  /**
   * Fast median background fill + 1px edge smoothing for low-variance flat backgrounds.
   * Mutates `rgba` in place across pixels where `mask[i] === 1`.
   */
  function fillMedianBackground(rgba, width, height, mask, options) {
    const total = width * height;
    if (!rgba || !mask || total === 0) return { paintedCount: 0, medianBg: [255, 255, 255] };

    const histR = new Uint32Array(256);
    const histG = new Uint32Array(256);
    const histB = new Uint32Array(256);
    let bgCount = 0;

    for (let i = 0; i < total; i++) {
      if (mask[i]) continue;
      const off = i * 4;
      histR[rgba[off]]++;
      histG[rgba[off + 1]]++;
      histB[rgba[off + 2]]++;
      bgCount++;
    }

    const medR = bgCount > 0 ? medianFromHist(histR, bgCount) : 255;
    const medG = bgCount > 0 ? medianFromHist(histG, bgCount) : 255;
    const medB = bgCount > 0 ? medianFromHist(histB, bgCount) : 255;

    let paintedCount = 0;
    for (let i = 0; i < total; i++) {
      if (!mask[i]) continue;
      const off = i * 4;
      rgba[off] = medR;
      rgba[off + 1] = medG;
      rgba[off + 2] = medB;
      rgba[off + 3] = 255;
      paintedCount++;
    }

    // 1px edge feather/smoothing on boundary pixels touching unmasked background
    const smoothEdges = !(options && options.smoothEdges === false);
    if (smoothEdges && paintedCount > 0) {
      const updates = [];
      for (let y = 1; y < height - 1; y++) {
        const row = y * width;
        for (let x = 1; x < width - 1; x++) {
          const idx = row + x;
          if (!mask[idx]) continue;
          let nR = 0, nG = 0, nB = 0, nCnt = 0;
          const neighbors = [idx - 1, idx + 1, idx - width, idx + width];
          for (let k = 0; k < 4; k++) {
            const ni = neighbors[k];
            if (!mask[ni]) {
              const no = ni * 4;
              nR += rgba[no];
              nG += rgba[no + 1];
              nB += rgba[no + 2];
              nCnt++;
            }
          }
          if (nCnt > 0) {
            const avgR = nR / nCnt;
            const avgG = nG / nCnt;
            const avgB = nB / nCnt;
            updates.push(
              idx,
              Math.round(medR * 0.55 + avgR * 0.45),
              Math.round(medG * 0.55 + avgG * 0.45),
              Math.round(medB * 0.55 + avgB * 0.45)
            );
          }
        }
      }
      for (let i = 0; i < updates.length; i += 4) {
        const off = updates[i] * 4;
        rgba[off] = updates[i + 1];
        rgba[off + 1] = updates[i + 2];
        rgba[off + 2] = updates[i + 3];
      }
    }

    return { paintedCount, medianBg: [medR, medG, medB] };
  }

  /**
   * Pure TypedArray Telea (2004) Fast Marching Method (FMM) inpainting.
   * Propagates surrounding color & gradient structure inward along Eikonal distance shells.
   * Mutates `rgba` in place across pixels where `mask[i] === 1`.
   */
  function inpaintTeleaFMM(rgba, width, height, mask, radius) {
    if (!rgba || !mask || width <= 2 || height <= 2) return 0;
    const rad = Math.max(2, Math.min(6, Math.round(Number(radius) || 3)));
    const KNOWN = 0;
    const BAND = 1;
    const INSIDE = 2;
    const INF = 1e6;

    const pw = width + 2;
    const ph = height + 2;
    const pTotal = pw * ph;
    const flags = new Uint8Array(pTotal);
    const dists = new Float32Array(pTotal);

    // Typed binary min-heap
    let cap = Math.min(pTotal, 16384);
    let hVals = new Float32Array(cap);
    let hIdxs = new Int32Array(cap);
    let hLen = 0;

    const push = (val, idx) => {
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
        if (hVals[p] <= val) break;
        hVals[i] = hVals[p];
        hIdxs[i] = hIdxs[p];
        i = p;
      }
      hVals[i] = val;
      hIdxs[i] = idx;
    };

    const pop = () => {
      if (hLen === 0) return -1;
      const top = hIdxs[0];
      const lv = hVals[--hLen];
      const li = hIdxs[hLen];
      if (hLen > 0) {
        let i = 0;
        const half = hLen >> 1;
        while (i < half) {
          let l = (i << 1) + 1;
          const r = l + 1;
          if (r < hLen && hVals[r] < hVals[l]) l = r;
          if (lv <= hVals[l]) break;
          hVals[i] = hVals[l];
          hIdxs[i] = hIdxs[l];
          i = l;
        }
        hVals[i] = lv;
        hIdxs[i] = li;
      }
      return top;
    };

    let masked = 0;
    for (let y = 1; y <= height; y++) {
      const pRow = y * pw;
      const mRow = (y - 1) * width;
      for (let x = 1; x <= width; x++) {
        if (mask[mRow + x - 1]) {
          flags[pRow + x] = INSIDE;
          dists[pRow + x] = INF;
          masked++;
        }
      }
    }
    if (masked === 0) return 0;

    for (let y = 1; y <= height; y++) {
      const pRow = y * pw;
      for (let x = 1; x <= width; x++) {
        const idx = pRow + x;
        if (flags[idx] === KNOWN) {
          if (
            flags[idx - 1] === INSIDE ||
            flags[idx + 1] === INSIDE ||
            flags[idx - pw] === INSIDE ||
            flags[idx + pw] === INSIDE
          ) {
            flags[idx] = BAND;
            push(0, idx);
          }
        }
      }
    }

    const solveEikonal = (i1, j1, i2, j2) => {
      const id1 = i1 * pw + j1;
      const id2 = i2 * pw + j2;
      const a1 = dists[id1];
      const a2 = dists[id2];
      const k1 = flags[id1] !== INSIDE;
      const k2 = flags[id2] !== INSIDE;
      if (k1 && k2) {
        const diff = Math.abs(a1 - a2);
        if (diff >= 1) return 1 + (a1 < a2 ? a1 : a2);
        const disc = 2 - diff * diff;
        return 0.5 * (a1 + a2 + Math.sqrt(disc > 0 ? disc : 0));
      }
      if (k1) return 1 + a1;
      if (k2) return 1 + a2;
      return 1 + (a1 < a2 ? a1 : a2);
    };

    const dr = [-1, 0, 1, 0];
    const dc = [0, -1, 0, 1];
    const rSqMax = rad * rad;
    let painted = 0;

    while (hLen > 0) {
      const idx = pop();
      if (idx < 0) break;
      const py = (idx / pw) | 0;
      const px = idx % pw;
      flags[idx] = KNOWN;

      for (let k = 0; k < 4; k++) {
        const ny = py + dr[k];
        const nx = px + dc[k];
        if (ny < 1 || ny > height || nx < 1 || nx > width) continue;
        const nIdx = ny * pw + nx;
        if (flags[nIdx] !== INSIDE) continue;

        const d1 = solveEikonal(ny - 1, nx, ny, nx - 1);
        const d2 = solveEikonal(ny + 1, nx, ny, nx - 1);
        const d3 = solveEikonal(ny - 1, nx, ny, nx + 1);
        const d4 = solveEikonal(ny + 1, nx, ny, nx + 1);
        const sol = Math.min(d1, d2, d3, d4);
        dists[nIdx] = sol;

        const fR = flags[ny * pw + (nx + 1)] !== INSIDE;
        const fL = flags[ny * pw + (nx - 1)] !== INSIDE;
        const gx = fR && fL
          ? (dists[ny * pw + (nx + 1)] - dists[ny * pw + (nx - 1)]) * 0.5
          : fR ? dists[ny * pw + (nx + 1)] - sol : fL ? sol - dists[ny * pw + (nx - 1)] : 0;

        const fD = flags[(ny + 1) * pw + nx] !== INSIDE;
        const fU = flags[(ny - 1) * pw + nx] !== INSIDE;
        const gy = fD && fU
          ? (dists[(ny + 1) * pw + nx] - dists[(ny - 1) * pw + nx]) * 0.5
          : fD ? dists[(ny + 1) * pw + nx] - sol : fU ? sol - dists[(ny - 1) * pw + nx] : 0;

        let sR = 0, sG = 0, sB = 0, wSum = 0;
        const y0 = Math.max(1, ny - rad);
        const y1 = Math.min(height, ny + rad);
        const x0 = Math.max(1, nx - rad);
        const x1 = Math.min(width, nx + rad);

        for (let qy = y0; qy <= y1; qy++) {
          const dy = ny - qy;
          const qpRow = qy * pw;
          const imgRow = (qy - 1) * width;
          for (let qx = x0; qx <= x1; qx++) {
            const dx = nx - qx;
            const d2Sq = dx * dx + dy * dy;
            if (d2Sq === 0 || d2Sq > rSqMax) continue;
            const qPIdx = qpRow + qx;
            if (flags[qPIdx] === INSIDE) continue;

            const dLen = Math.sqrt(d2Sq);
            const dot = Math.abs(dx * gx + dy * gy);
            const wDir = dot > 1e-5 ? dot / dLen : 1e-3;
            const wDst = 1 / (d2Sq * dLen);
            const wLev = 1 / (1 + Math.abs(dists[qPIdx] - sol));
            const w = wDir * wDst * wLev;

            const qOff = (imgRow + (qx - 1)) * 4;
            sR += rgba[qOff] * w;
            sG += rgba[qOff + 1] * w;
            sB += rgba[qOff + 2] * w;
            wSum += w;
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

        flags[nIdx] = BAND;
        push(sol, nIdx);
      }
    }

    return painted;
  }

  /**
   * Smart hybrid dispatcher:
   *   - Low background variance (flat speech bubble) -> fast median fill + 1px edge smoothing.
   *   - High background variance (gradient / screentone / art) -> Telea FMM diffusion.
   */
  function smartInpaintRegion(rgba, width, height, options) {
    const opts = options || {};
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const maskInfo = opts.mask
      ? { mask: opts.mask, empty: false, isBgLight: true, medianBg: [255, 255, 255] }
      : buildStrokeMask(rgba, width, height, opts);

    if (maskInfo.empty) {
      return {
        mask: maskInfo.mask,
        method: "none",
        variance: 0,
        paintedCount: 0,
        isBgLight: maskInfo.isBgLight,
        medianBg: maskInfo.medianBg,
        elapsedMs: (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
      };
    }

    const variance = computeRegionColorVariance(rgba, width, height, maskInfo.mask);
    const varianceThreshold = opts.varianceThreshold != null ? Number(opts.varianceThreshold) : 180;
    const forceTelea = Boolean(opts.forceTelea);

    let method;
    let paintedCount;
    let medianBg = maskInfo.medianBg;

    if (!forceTelea && variance <= varianceThreshold) {
      method = "median";
      const res = fillMedianBackground(rgba, width, height, maskInfo.mask, opts);
      paintedCount = res.paintedCount;
      medianBg = res.medianBg;
    } else {
      method = "telea";
      paintedCount = inpaintTeleaFMM(rgba, width, height, maskInfo.mask, opts.radius || 3);
    }

    return {
      mask: maskInfo.mask,
      method,
      variance,
      paintedCount,
      isBgLight: maskInfo.isBgLight,
      medianBg,
      elapsedMs: (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
    };
  }

  return {
    buildStrokeMask,
    computeRegionColorVariance,
    fillMedianBackground,
    inpaintTeleaFMM,
    smartInpaintRegion
  };
});
