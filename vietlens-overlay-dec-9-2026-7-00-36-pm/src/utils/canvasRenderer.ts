import type {
  OverlaySettings,
  RGBColor,
  RoiRect,
  SceneBubble,
  TextBlock,
} from "../types/translator";
import {
  fitTextToBox,
  getContrastTextColor,
  normalizeBBoxToPixels,
  rgbToCss,
  sampleBorderColor,
  wrapWords,
} from "./overlayEngine";

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws crisp, domain-authentic foreign UI / speech bubbles onto a demo scene canvas
 * so the source image contains legible Japanese / Chinese / English text before overlay masking.
 */
export function drawDemoBubbles(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  bubbles: SceneBubble[]
): void {
  ctx.save();
  for (const bubble of bubbles) {
    const rect = normalizeBBoxToPixels(bubble.bbox, width, height);

    if (bubble.style === "jrpg-box") {
      // Classic translucent dark navy JRPG dialogue window with double hairline frame
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 10);
      ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
      ctx.stroke();

      if (bubble.speaker) {
        const tagW = Math.min(rect.width * 0.42, 240);
        const tagH = 30;
        drawRoundedRect(ctx, rect.x + 18, rect.y - tagH + 6, tagW, tagH, 6);
        ctx.fillStyle = "#1E293B";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(226, 232, 240, 0.6)";
        ctx.stroke();

        ctx.fillStyle = "#F8FAFC";
        ctx.font = '600 15px "Be Vietnam Pro", "Noto Sans JP", sans-serif';
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillText(bubble.speaker, rect.x + 30, rect.y - tagH / 2 + 6, tagW - 24);
      }

      drawSourceLines(ctx, bubble.sourceText, rect, "#F8FAFC", 20, "left");
    } else if (bubble.style === "jrpg-hud") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "rgba(17, 24, 39, 0.86)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#F1F5F9", 16, "left");
    } else if (bubble.style === "manga-bubble") {
      // Clean comic cream-white speech bubble with crisp ink outline
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 26);
      ctx.fillStyle = "#FAF8F5";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#0F172A";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", 20, "center");
    } else if (bubble.style === "manga-caption") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 4);
      ctx.fillStyle = "#F1EFEA";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#1E293B";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", 18, "left");
    } else if (bubble.style === "app-header") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#CBD5E1";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", 22, "left", "700");
    } else {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "#F8FAFC";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#CBD5E1";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#1E293B", 18, "left");
    }
  }
  ctx.restore();
}

function drawSourceLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  rect: { x: number; y: number; width: number; height: number },
  color: string,
  baseSize: number,
  align: "left" | "center",
  weight = "600"
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "top";

  const padX = 18;
  const padY = 14;
  const maxW = Math.max(40, rect.width - padX * 2);

  // CJK-aware wrapping
  const fontFamily = '"Be Vietnam Pro", "PingFang SC", "Hiragino Sans", sans-serif';
  ctx.font = `${weight} ${baseSize}px ${fontFamily}`;

  const rawParagraphs = text.split("\n");
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    if (para.includes(" ")) {
      const wrapped = wrapWords(para, maxW, baseSize, (s, sz) => {
        ctx.font = `${weight} ${sz}px ${fontFamily}`;
        return ctx.measureText(s).width;
      });
      lines.push(...wrapped);
    } else {
      // Character-level wrap for CJK strings without spaces; keep trailing punctuation attached
      const noStartPunct = /^[。、！？；：」』）.,!?;:]/;
      let curr = "";
      for (const ch of para) {
        const next = curr + ch;
        if (ctx.measureText(next).width > maxW && curr.length > 0 && !noStartPunct.test(ch)) {
          lines.push(curr);
          curr = ch;
        } else {
          curr = next;
        }
      }
      if (curr) lines.push(curr);
    }
  }

  const lineH = Math.round(baseSize * 1.38);
  const totalH = lines.length * lineH;
  const startY = rect.y + Math.max(padY, (rect.height - totalH) / 2);
  const anchorX = align === "center" ? rect.x + rect.width / 2 : rect.x + padX;

  lines.forEach((line, idx) => {
    ctx.fillText(line, anchorX, startY + idx * lineH, maxW);
  });
  ctx.restore();
}

export interface OverlayRenderResult {
  enrichedBlocks: Array<{
    id: string;
    sampledBg: RGBColor;
    sampledTextColor: string;
  }>;
}

/**
 * Draws translated Vietnamese text overlays on top of the source canvas using:
 * - Real border-pixel background masking (samples perimeter pixels around each bounding box)
 * - WCAG contrast foreground selection
 * - Binary-search Auto-fit font sizing so Vietnamese text never overflows the original box
 */
export function drawTranslatedOverlay(
  ctx: CanvasRenderingContext2D,
  sourcePixels: ImageData | null,
  width: number,
  height: number,
  blocks: TextBlock[],
  settings: OverlaySettings,
  roi: RoiRect | null,
  selectedBlockId: string | null
): OverlayRenderResult {
  const enrichedBlocks: OverlayRenderResult["enrichedBlocks"] = [];
  if (blocks.length === 0) return { enrichedBlocks };

  ctx.save();
  const fontFamily = '"Be Vietnam Pro", system-ui, sans-serif';

  if (settings.displayMode === "subtitle") {
    // Floating subtitle bar at bottom of canvas
    const combinedText = blocks.map((b) => b.translatedText).join(" · ");
    const barW = Math.min(width * 0.88, 920);
    const barX = (width - barW) / 2;
    const measure = (str: string, sz: number) => {
      ctx.font = `600 ${sz}px ${fontFamily}`;
      return ctx.measureText(str).width;
    };
    const fitted = fitTextToBox(combinedText, barW, 118, measure, {
      minFontSize: 15,
      maxFontSize: Math.round(24 * settings.fontScale),
      paddingX: 24,
      paddingY: 14,
    });
    const barH = Math.max(58, fitted.lines.length * fitted.lineHeight + 28);
    const barY = height - barH - 22;

    drawRoundedRect(ctx, barX, barY, barW, barH, 10);
    ctx.fillStyle = `rgba(15, 23, 42, ${Math.max(0.75, settings.maskOpacity)})`;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.stroke();

    ctx.fillStyle = "#F8FAFC";
    ctx.font = `600 ${fitted.fontSize}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const startY = barY + (barH - fitted.lines.length * fitted.lineHeight) / 2;
    fitted.lines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, startY + idx * fitted.lineHeight);
    });

    blocks.forEach((b) => {
      enrichedBlocks.push({
        id: b.id,
        sampledBg: { r: 15, g: 23, b: 42 },
        sampledTextColor: "#F8FAFC",
      });
    });

    ctx.restore();
    return { enrichedBlocks };
  }

  for (const block of blocks) {
    const rect = normalizeBBoxToPixels(block.bbox, width, height, roi);

    // Sample perimeter pixels from the real source canvas!
    const sampledBg: RGBColor = sourcePixels
      ? sampleBorderColor(sourcePixels.data, width, height, rect)
      : block.sampledBg ?? { r: 15, g: 23, b: 42 };
    const textColor = getContrastTextColor(sampledBg);

    enrichedBlocks.push({
      id: block.id,
      sampledBg,
      sampledTextColor: textColor,
    });

    if (settings.displayMode === "boxes") {
      // OCR Coordinate inspection view: transparent fill + sharp bounding box frame
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 4);
      ctx.fillStyle =
        selectedBlockId === block.id
          ? "rgba(37, 99, 235, 0.24)"
          : "rgba(37, 99, 235, 0.10)";
      ctx.fill();
      ctx.lineWidth = selectedBlockId === block.id ? 2.5 : 1.5;
      ctx.strokeStyle = "#2563EB";
      ctx.stroke();

      // Compact coordinate label at top-left
      const label = `${block.detectedLang} · ${rect.width}×${rect.height}`;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      const labelW = ctx.measureText(label).width + 12;
      drawRoundedRect(ctx, rect.x, Math.max(2, rect.y - 22), labelW, 20, 4);
      ctx.fillStyle = "#1E293B";
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, rect.x + 6, Math.max(12, rect.y - 12));
      continue;
    }

    // Mode: "inplace" — Background Masking + Auto-Fit Vietnamese Text
    const insetPad = 5;
    const maskX = rect.x + insetPad;
    const maskY = rect.y + insetPad;
    const maskW = Math.max(20, rect.width - insetPad * 2);
    const maskH = Math.max(18, rect.height - insetPad * 2);
    const adaptiveRadius =
      maskW < width * 0.42 && maskH > 90
        ? Math.max(settings.maskRadius, 18)
        : settings.maskRadius;

    drawRoundedRect(ctx, maskX, maskY, maskW, maskH, adaptiveRadius);
    ctx.fillStyle = rgbToCss(sampledBg, settings.maskOpacity);
    ctx.fill();

    if (settings.showBBoxOutline || selectedBlockId === block.id) {
      ctx.lineWidth = selectedBlockId === block.id ? 2.5 : 1.25;
      ctx.strokeStyle =
        selectedBlockId === block.id ? "#2563EB" : "rgba(37, 99, 235, 0.55)";
      ctx.stroke();
    }

    const measure = (str: string, sz: number) => {
      ctx.font = `600 ${sz}px ${fontFamily}`;
      return ctx.measureText(str).width;
    };

    const fitted = settings.autoFitFont
      ? fitTextToBox(block.translatedText, maskW, maskH, measure, {
          minFontSize: 11,
          maxFontSize: Math.round(28 * settings.fontScale),
          lineHeightRatio: 1.32,
          paddingX: 14,
          paddingY: 8,
        })
      : {
          fontSize: Math.round(17 * settings.fontScale),
          lineHeight: Math.round(17 * settings.fontScale * 1.32),
          lines: wrapWords(
            block.translatedText,
            Math.max(40, maskW - 28),
            Math.round(17 * settings.fontScale),
            measure
          ),
        };

    ctx.fillStyle = textColor;
    ctx.font = `600 ${fitted.fontSize}px ${fontFamily}`;
    ctx.textBaseline = "top";
    const isCentered = maskW < width * 0.42 && maskH > 90;
    ctx.textAlign = isCentered ? "center" : "left";

    const totalTextH = fitted.lines.length * fitted.lineHeight;
    const startY = maskY + Math.max(6, (maskH - totalTextH) / 2);
    const anchorX = isCentered ? maskX + maskW / 2 : maskX + 14;

    fitted.lines.forEach((line, idx) => {
      const y = startY + idx * fitted.lineHeight;
      if (y + fitted.fontSize <= maskY + maskH + 2) {
        ctx.fillText(line, anchorX, y, Math.max(20, maskW - 24));
      }
    });
  }

  ctx.restore();
  return { enrichedBlocks };
}

/**
 * Downscales the active canvas region into a custom WxH grayscale Uint8Array
 * (used for both 9x8 dHash and 32x32 vertical scroll-shift tracking).
 */
export function extractGrayscaleGrid(
  sourceCanvas: HTMLCanvasElement,
  gridW: number,
  gridH: number,
  roi?: RoiRect | null
): Uint8Array {
  const tiny = document.createElement("canvas");
  tiny.width = gridW;
  tiny.height = gridH;
  const tctx = tiny.getContext("2d");
  const out = new Uint8Array(gridW * gridH);
  if (!tctx) return out;

  const sx = roi ? Math.round(roi.x * sourceCanvas.width) : 0;
  const sy = roi ? Math.round(roi.y * sourceCanvas.height) : 0;
  const sw = roi ? Math.max(gridW, Math.round(roi.width * sourceCanvas.width)) : sourceCanvas.width;
  const sh = roi ? Math.max(gridH, Math.round(roi.height * sourceCanvas.height)) : sourceCanvas.height;

  tctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, gridW, gridH);
  const data = tctx.getImageData(0, 0, gridW, gridH).data;
  for (let i = 0; i < gridW * gridH; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    out[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return out;
}

/**
 * Downscales the active canvas region into a 9x8 grayscale Uint8Array for 64-bit dHash frame diffing.
 */
export function extractGrayscale9x8(
  sourceCanvas: HTMLCanvasElement,
  roi?: RoiRect | null
): Uint8Array {
  return extractGrayscaleGrid(sourceCanvas, 9, 8, roi);
}

/**
 * Exports the active ROI (or full source canvas) as a lean JPEG base64 string (max 960px wide)
 * for ultra-fast, low-latency OCR + translation.
 */
export function exportCroppedFrameBase64(
  sourceCanvas: HTMLCanvasElement,
  roi?: RoiRect | null
): string {
  const sx = roi ? Math.round(roi.x * sourceCanvas.width) : 0;
  const sy = roi ? Math.round(roi.y * sourceCanvas.height) : 0;
  const sw = roi ? Math.max(24, Math.round(roi.width * sourceCanvas.width)) : sourceCanvas.width;
  const sh = roi ? Math.max(24, Math.round(roi.height * sourceCanvas.height)) : sourceCanvas.height;

  const outCanvas = document.createElement("canvas");
  const scale = sw > 960 ? 960 / sw : 1;
  outCanvas.width = Math.round(sw * scale);
  outCanvas.height = Math.round(sh * scale);
  const ctx = outCanvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outCanvas.width, outCanvas.height);
  return outCanvas.toDataURL("image/jpeg", 0.78);
}
