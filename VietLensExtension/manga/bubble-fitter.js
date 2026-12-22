/* VietLens Manga Pipeline — Ray-Casting Bubble Interior Contour Fitting (Clean-Room)
 * Casts radial rays outward from a merged text-cluster centroid to recover the true speech
 * bubble boundary, rejects protruding pointer tails via local-median + MAD clamping,
 * expands horizontally for Vietnamese prose, and applies 8–12% interior safety padding.
 */
(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root && typeof root === "object") {
    root.VietLensBubbleFitter = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function medianOf(arr) {
    if (!arr || arr.length === 0) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
  }

  function luminance(rgba, off) {
    return 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
  }

  /**
   * Estimate clean interior background RGB inside `regionBbox` by taking the brightest
   * (or modal) quartile around the cluster perimeter/gaps, resisting dark text ink.
   */
  function sampleInteriorBackground(rgba, imgW, imgH, x1, y1, x2, y2) {
    const numBins = 16;
    const binCounts = new Uint32Array(numBins);
    const binSumR = new Float64Array(numBins);
    const binSumG = new Float64Array(numBins);
    const binSumB = new Float64Array(numBins);
    const binSumL = new Float64Array(numBins);
    let total = 0;

    const stepX = Math.max(1, Math.floor((x2 - x1) / 16));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 16));
    const marginX = Math.max(2, Math.round((x2 - x1) * 0.12));
    const marginY = Math.max(2, Math.round((y2 - y1) * 0.12));
    const sx0 = Math.max(0, Math.floor(x1 - marginX));
    const sx1 = Math.min(imgW - 1, Math.ceil(x2 + marginX));
    const sy0 = Math.max(0, Math.floor(y1 - marginY));
    const sy1 = Math.min(imgH - 1, Math.ceil(y2 + marginY));
    // Measure polarity along the perimeter ring (avoids dense dark text cores inside `x1..x2, y1..y2`)
    const rimCounts = new Uint32Array(numBins);
    let rimTotal = 0;
    const innerX0 = Math.max(sx0, Math.floor(x1 + (x2 - x1) * 0.15));
    const innerX1 = Math.min(sx1, Math.ceil(x2 - (x2 - x1) * 0.15));
    const innerY0 = Math.max(sy0, Math.floor(y1 + (y2 - y1) * 0.15));
    const innerY1 = Math.min(sy1, Math.ceil(y2 - (y2 - y1) * 0.15));
    for (let y = sy0; y <= sy1; y += stepY) {
      const row = y * imgW;
      for (let x = sx0; x <= sx1; x += stepX) {
        const off = (row + x) * 4;
        const r = rgba[off];
        const g = rgba[off + 1];
        const b = rgba[off + 2];
        const lum = luminance(rgba, off);
        const bin = Math.max(0, Math.min(numBins - 1, (lum / 16) | 0));
        binCounts[bin]++;
        binSumR[bin] += r;
        binSumG[bin] += g;
        binSumB[bin] += b;
        binSumL[bin] += lum;
        total++;
        const isRim = x < innerX0 || x > innerX1 || y < innerY0 || y > innerY1;
        if (isRim) {
          rimCounts[bin]++;
          rimTotal++;
        }
      }
    }
    if (total === 0) return [255, 255, 255, 255];

    // Pick modal extreme paper bin using perimeter ring when available (resists dense ink cores)
    const polarityHist = rimTotal >= 12 ? rimCounts : binCounts;
    const polarityTotal = rimTotal >= 12 ? rimTotal : total;
    let darkMass = 0;
    let lightMass = 0;
    for (let b = 0; b < 5; b++) darkMass += polarityHist[b];
    for (let b = 11; b < numBins; b++) lightMass += polarityHist[b];

    let bestBin = -1;
    let bestCount = -1;
    const isDarkCard = darkMass > lightMass * 1.35 && darkMass >= polarityTotal * 0.45;
    if (isDarkCard) {
      for (let b = 0; b < 6; b++) {
        if (polarityHist[b] > bestCount) {
          bestCount = polarityHist[b];
          bestBin = b;
        }
      }
    } else {
      for (let b = 10; b < numBins; b++) {
        if (polarityHist[b] > bestCount) {
          bestCount = polarityHist[b];
          bestBin = b;
        }
      }
    }
    if (bestBin < 0 || bestCount === 0 || binCounts[bestBin] === 0) {
      for (let b = 0; b < numBins; b++) {
        if (binCounts[b] > bestCount) {
          bestCount = binCounts[b];
          bestBin = b;
        }
      }
    }

    const cnt = Math.max(1, binCounts[bestBin]);
    return [
      Math.round(binSumR[bestBin] / cnt),
      Math.round(binSumG[bestBin] / cnt),
      Math.round(binSumB[bestBin] / cnt),
      Math.round(binSumL[bestBin] / cnt)
    ];
  }

  /**
   * Ray-cast from cluster centroid outward to fit the true speech bubble interior contour.
   *
   * @param {Uint8ClampedArray} rgba Full image RGBA buffer
   * @param {number} imgW Image width in pixels
   * @param {number} imgH Image height in pixels
   * @param {number[]} regionBbox `[y1, x1, y2, x2]` in pixel coordinates
   * @param {object} [options]
   *   - `numRays`: number of radial rays (default 36)
   *   - `paddingRatio`: interior safety margin in [0.08..0.12] (default 0.10)
   *   - `expandXRatio`: extra horizontal bias for Vietnamese text (default 0.08)
   *   - `wallColorDist`: RGB distance from background marking a bubble wall (default 72)
   *   - `maxRadiusRatio`: max search radius relative to image min dimension (default 0.48)
   * @returns {{ contour: Array<{x:number,y:number}>, safeBox: number[], bounds: object, centroid: object, rawRadii: number[], cleanRadii: number[], paddingRatio: number, expandedForVi: boolean }}
   */
  function fitBubbleContourRayCast(rgba, imgW, imgH, regionBbox, options) {
    const opts = options || {};
    const numRays = Math.max(12, Math.min(72, Math.round(Number(opts.numRays) || 36)));
    const paddingRatio = Math.max(0.08, Math.min(0.12, opts.paddingRatio != null ? Number(opts.paddingRatio) : 0.10));
    const expandXRatio = Math.max(0, Math.min(0.25, opts.expandXRatio != null ? Number(opts.expandXRatio) : 0.08));
    const wallColorDist = opts.wallColorDist != null ? Number(opts.wallColorDist) : 72;
    const wallDistSq = wallColorDist * wallColorDist;

    const ry1 = Math.max(0, regionBbox[0]);
    const rx1 = Math.max(0, regionBbox[1]);
    const ry2 = Math.min(imgH - 1, regionBbox[2]);
    const rx2 = Math.min(imgW - 1, regionBbox[3]);
    const rw = Math.max(4, rx2 - rx1);
    const rh = Math.max(4, ry2 - ry1);
    const cx = (rx1 + rx2) * 0.5;
    const cy = (ry1 + ry2) * 0.5;

    const bg = sampleInteriorBackground(rgba, imgW, imgH, rx1, ry1, rx2, ry2);
    const bgR = bg[0], bgG = bg[1], bgB = bg[2];

    const maxSearchR = opts.maxRadiusPx != null
      ? Math.max(16, Number(opts.maxRadiusPx))
      : Math.max(Math.max(rw, rh) * 1.8, Math.min(imgW, imgH) * (Number(opts.maxRadiusRatio) || 0.45));

    // Step past the inner text core only after seeing clean background so text ink never stops rays early
    const textHalfW = rw * 0.5;
    const textHalfH = rh * 0.5;

    const rawRadii = new Array(numRays);
    for (let i = 0; i < numRays; i++) {
      const angle = (2 * Math.PI * i) / numRays;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      // Estimate distance along ray to leave the original text bounding box
      const tx = Math.abs(cos) > 1e-4 ? textHalfW / Math.abs(cos) : Infinity;
      const ty = Math.abs(sin) > 1e-4 ? textHalfH / Math.abs(sin) : Infinity;
      const minTextExit = Math.min(tx, ty);
      const startR = Math.max(2, minTextExit * 0.85);

      let hitR = Math.min(maxSearchR, Math.hypot(rw, rh) * 0.65);
      let sawCleanBg = false;
      let wallRun = 0;

      for (let r = startR; r <= maxSearchR; r += 2) {
        const px = Math.round(cx + cos * r);
        const py = Math.round(cy + sin * r);
        if (px <= 0 || px >= imgW - 1 || py <= 0 || py >= imgH - 1) {
          hitR = r;
          break;
        }
        const off = (py * imgW + px) * 4;
        const dr = rgba[off] - bgR;
        const dg = rgba[off + 1] - bgG;
        const db = rgba[off + 2] - bgB;
        const dSq = dr * dr + dg * dg + db * db;

        if (dSq >= wallDistSq) {
          if (sawCleanBg || r > minTextExit + 2) {
            // Refine 1px back for exact boundary precision
            const prevR = Math.max(startR, r - 1);
            const ppx = Math.round(cx + cos * prevR);
            const ppy = Math.round(cy + sin * prevR);
            if (ppx > 0 && ppx < imgW - 1 && ppy > 0 && ppy < imgH - 1) {
              const poff = (ppy * imgW + ppx) * 4;
              const pdr = rgba[poff] - bgR;
              const pdg = rgba[poff + 1] - bgG;
              const pdb = rgba[poff + 2] - bgB;
              hitR = pdr * pdr + pdg * pdg + pdb * pdb >= wallDistSq ? prevR : r;
            } else {
              hitR = r;
            }
            break;
          }
        } else {
          sawCleanBg = true;
          wallRun = 0;
        }
      }
      rawRadii[i] = Math.max(4, hitR);
    }

    // Tail rejection: clamp localized outward spikes (bubble pointer tails) using local angular median + MAD
    const globalMed = medianOf(rawRadii);
    const absDevs = rawRadii.map((v) => Math.abs(v - globalMed));
    const mad = Math.max(2, medianOf(absDevs));
    const globalCap = Math.max(globalMed * 1.32, globalMed + 2.2 * mad);

    const cleanRadii = new Array(numRays);
    for (let i = 0; i < numRays; i++) {
      const neighbors = [];
      for (let d = -3; d <= 3; d++) {
        if (d === 0) continue;
        neighbors.push(rawRadii[(i + d + numRays) % numRays]);
      }
      const localMed = medianOf(neighbors);
      const localCap = Math.min(globalCap, localMed * 1.24);
      cleanRadii[i] = rawRadii[i] > localCap ? localMed : rawRadii[i];
    }

    // Compute clean interior polygon, apply horizontal Vietnamese expansion (clamped inside raw wall),
    // and enforce 8–12% interior safety padding.
    const contour = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let expandedForVi = false;
    const innerScale = 1 - paddingRatio;

    for (let i = 0; i < numRays; i++) {
      const angle = (2 * Math.PI * i) / numRays;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      let r = cleanRadii[i] * innerScale;

      // Bias horizontally for Vietnamese text width when ray points left/right and wall allows
      if (expandXRatio > 0 && Math.abs(cos) > 0.55) {
        const boost = 1 + expandXRatio * Math.abs(cos);
        const maxAllowed = rawRadii[i] * (1 - paddingRatio * 0.85);
        const boosted = Math.min(maxAllowed, r * boost);
        if (boosted > r + 0.5) {
          r = boosted;
          expandedForVi = true;
        }
      }

      const x = Math.max(1, Math.min(imgW - 2, cx + cos * r));
      const y = Math.max(1, Math.min(imgH - 2, cy + sin * r));
      contour.push({ x, y });
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    // Safe inscribed box `[y1, x1, y2, x2]` with safety margin inside fitted contour
    const spanW = Math.max(4, maxX - minX);
    const spanH = Math.max(4, maxY - minY);
    const safeBox = [
      minY + spanH * (paddingRatio * 0.5),
      minX + spanW * (paddingRatio * 0.5),
      maxY - spanH * (paddingRatio * 0.5),
      maxX - spanW * (paddingRatio * 0.5)
    ];

    return {
      contour,
      safeBox,
      bounds: { minX, minY, maxX, maxY, width: spanW, height: spanH },
      centroid: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 },
      rawRadii,
      cleanRadii,
      paddingRatio,
      expandedForVi,
      backgroundRgb: [bgR, bgG, bgB]
    };
  }

  return {
    fitBubbleContourRayCast,
    sampleInteriorBackground
  };
});
