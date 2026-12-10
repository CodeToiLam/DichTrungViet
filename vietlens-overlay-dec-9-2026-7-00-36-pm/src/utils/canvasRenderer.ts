import type {
  OverlaySettings,
  PixelRect,
  RGBColor,
  RoiRect,
  SceneBubble,
  ScrollableWebBlock,
  TextBlock,
} from "../types/translator";
import {
  estimateSourceFontSize,
  fitTextToBox,
  getContrastTextColor,
  normalizeBBoxToPixels,
  resolveOverlappingRects,
  rgbToCss,
  sampleBorderColor,
  wrapWords,
} from "./overlayEngine";

export const WEB_VIEWPORT_TOP_BAR_H = 48;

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
 * Renders a realistic, mouse-wheel scrollable foreign webpage inside the 16:9 canvas
 * with clean browser chrome, article paragraphs, headings, callout notes, and scrollbar.
 */
export function drawScrollableWebScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  url: string,
  blocks: ScrollableWebBlock[],
  scrollY: number,
  docHeight: number
): void {
  ctx.save();

  // Crisp paper-like webpage background
  ctx.fillStyle = "#FAF9F6";
  ctx.fillRect(0, 0, width, height);

  // Clip scrollable document body below browser bar
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, WEB_VIEWPORT_TOP_BAR_H, width, height - WEB_VIEWPORT_TOP_BAR_H);
  ctx.clip();

  // Subtle vertical divider between article column and sidebar notes
  ctx.strokeStyle = "#E5E7EB";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(744, WEB_VIEWPORT_TOP_BAR_H);
  ctx.lineTo(744, height);
  ctx.stroke();

  for (const item of blocks) {
    const viewY = WEB_VIEWPORT_TOP_BAR_H + item.docY - scrollY;
    if (viewY + item.height < WEB_VIEWPORT_TOP_BAR_H - 16 || viewY > height + 16) {
      continue;
    }

    const rect: PixelRect = {
      x: item.docX,
      y: viewY,
      width: item.width,
      height: item.height,
    };

    if (item.kind === "callout") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "#F1F5F9";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#CBD5E1";
      ctx.stroke();
      drawSourceLines(ctx, item.sourceText, rect, "#334155", item.sourceFontPx, "left", "500", 12, 10);
    } else if (item.kind === "heading") {
      drawSourceLines(ctx, item.sourceText, rect, "#0F172A", item.sourceFontPx, "left", "700", 4, 6);
      // Thin editorial underline
      ctx.fillStyle = "#E2E8F0";
      ctx.fillRect(rect.x, rect.y + rect.height - 2, rect.width, 1);
    } else if (item.kind === "subheading") {
      drawSourceLines(ctx, item.sourceText, rect, "#1E293B", item.sourceFontPx, "left", "700", 4, 4);
    } else {
      drawSourceLines(ctx, item.sourceText, rect, "#1F2937", item.sourceFontPx, "left", "400", 4, 4);
    }
  }

  // Realistic browser scrollbar on the right edge
  const viewportH = height - WEB_VIEWPORT_TOP_BAR_H;
  const maxScroll = Math.max(1, docHeight - viewportH);
  const trackX = width - 12;
  ctx.fillStyle = "rgba(148, 163, 184, 0.18)";
  ctx.fillRect(trackX, WEB_VIEWPORT_TOP_BAR_H + 4, 6, viewportH - 8);

  const thumbH = Math.max(42, Math.round((viewportH / docHeight) * (viewportH - 8)));
  const thumbTravel = Math.max(1, viewportH - 8 - thumbH);
  const thumbY = WEB_VIEWPORT_TOP_BAR_H + 4 + Math.round((scrollY / maxScroll) * thumbTravel);
  drawRoundedRect(ctx, trackX, thumbY, 6, thumbH, 3);
  ctx.fillStyle = "rgba(100, 116, 139, 0.6)";
  ctx.fill();

  ctx.restore();

  // Fixed browser address bar at top
  ctx.fillStyle = "#F1F5F9";
  ctx.fillRect(0, 0, width, WEB_VIEWPORT_TOP_BAR_H);
  ctx.fillStyle = "#CBD5E1";
  ctx.fillRect(0, WEB_VIEWPORT_TOP_BAR_H - 1, width, 1);

  // Subtle window dots
  const dotColors = ["#CBD5E1", "#CBD5E1", "#CBD5E1"];
  dotColors.forEach((c, idx) => {
    ctx.beginPath();
    ctx.arc(22 + idx * 16, WEB_VIEWPORT_TOP_BAR_H / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  });

  // URL bar
  drawRoundedRect(ctx, 84, 10, width - 250, 28, 6);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "#CBD5E1";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#475569";
  ctx.font = '500 12px "JetBrains Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(url, 98, 24, width - 278);

  // Scroll percentage readout on top-right of browser bar
  const scrollPct = Math.round((scrollY / maxScroll) * 100);
  ctx.fillStyle = "#64748B";
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.textAlign = "right";
  ctx.fillText(`Cuộn ${scrollPct}%`, width - 22, 24);

  ctx.restore();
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

      drawSourceLines(ctx, bubble.sourceText, rect, "#F8FAFC", bubble.sourceFontPx ?? 19, "left");
    } else if (bubble.style === "jrpg-hud") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "rgba(17, 24, 39, 0.86)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#F1F5F9", bubble.sourceFontPx ?? 16, "left");
    } else if (bubble.style === "manga-bubble") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 26);
      ctx.fillStyle = "#FAF8F5";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#0F172A";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", bubble.sourceFontPx ?? 18, "center");
    } else if (bubble.style === "manga-caption") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 4);
      ctx.fillStyle = "#F1EFEA";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#1E293B";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", bubble.sourceFontPx ?? 17, "left");
    } else if (bubble.style === "app-header") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#CBD5E1";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#0F172A", bubble.sourceFontPx ?? 20, "left", "700");
    } else {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 8);
      ctx.fillStyle = "#F8FAFC";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#CBD5E1";
      ctx.stroke();
      drawSourceLines(ctx, bubble.sourceText, rect, "#1E293B", bubble.sourceFontPx ?? 16, "left");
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
  weight = "600",
  padX = 18,
  padY = 14
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "top";

  const maxW = Math.max(40, rect.width - padX * 2);
  const fontFamily = '"Be Vietnam Pro", "PingFang SC", "Hiragino Sans", sans-serif';
  ctx.font = `${weight} ${baseSize}px ${fontFamily}`;

  const rawParagraphs = text.split("\n");
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    if (para.includes(" ") && !/[\u4e00-\u9fff\u3040-\u30ff]/.test(para)) {
      const wrapped = wrapWords(para, maxW, baseSize, (s, sz) => {
        ctx.font = `${weight} ${sz}px ${fontFamily}`;
        return ctx.measureText(s).width;
      });
      lines.push(...wrapped);
    } else {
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

  const lineH = Math.round(baseSize * 1.42);
  const totalH = lines.length * lineH;
  const startY =
    padY <= 6 ? rect.y + padY : rect.y + Math.max(padY, (rect.height - totalH) / 2);
  const anchorX = align === "center" ? rect.x + rect.width / 2 : rect.x + padX;

  lines.forEach((line, idx) => {
    const y = startY + idx * lineH;
    if (y + baseSize <= rect.y + rect.height + 4) {
      ctx.fillText(line, anchorX, y, maxW);
    }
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
 * - Viewport / clip-region clipping (so scrolled text glides smoothly off the edge)
 * - Real border-pixel background masking
 * - Source-matched font sizing (Vietnamese size matches original source text, never inflated huge)
 * - Overlap prevention so unified paragraph blocks never collide chaotically
 */
export function drawTranslatedOverlay(
  ctx: CanvasRenderingContext2D,
  sourcePixels: ImageData | null,
  width: number,
  height: number,
  blocks: TextBlock[],
  settings: OverlaySettings,
  roi: RoiRect | null,
  selectedBlockId: string | null,
  clipTopY = 0
): OverlayRenderResult {
  const enrichedBlocks: OverlayRenderResult["enrichedBlocks"] = [];
  if (blocks.length === 0) return { enrichedBlocks };

  ctx.save();
  // Clip cleanly to the active viewport area (e.g., below browser top bar in scrollable Web scene)
  ctx.beginPath();
  ctx.rect(0, clipTopY, width, Math.max(1, height - clipTopY));
  ctx.clip();

  const fontFamily = '"Be Vietnam Pro", system-ui, sans-serif';

  if (settings.displayMode === "subtitle") {
    const combinedText = blocks.map((b) => b.translatedText).join(" · ");
    const barW = Math.min(width * 0.88, 920);
    const barX = (width - barW) / 2;
    const measure = (str: string, sz: number) => {
      ctx.font = `500 ${sz}px ${fontFamily}`;
      return ctx.measureText(str).width;
    };
    const fitted = fitTextToBox(combinedText, barW, 112, measure, {
      minFontSize: 13,
      maxFontSize: Math.round(18 * settings.fontScale),
      paddingX: 22,
      paddingY: 12,
    });
    const barH = Math.max(54, fitted.lines.length * fitted.lineHeight + 24);
    const barY = height - barH - 20;

    drawRoundedRect(ctx, barX, barY, barW, barH, 10);
    ctx.fillStyle = `rgba(15, 23, 42, ${Math.max(0.78, settings.maskOpacity)})`;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.stroke();

    ctx.fillStyle = "#F8FAFC";
    ctx.font = `500 ${fitted.fontSize}px ${fontFamily}`;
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

  // Compute raw pixel rects and resolve vertical collisions before drawing
  const rawRects = blocks.map((b) => normalizeBBoxToPixels(b.bbox, width, height, roi));
  const resolvedRects = resolveOverlappingRects(rawRects);

  blocks.forEach((block, i) => {
    const rect = resolvedRects[i];
    // Skip completely off-screen scrolled blocks
    if (rect.y + rect.height < clipTopY - 4 || rect.y > height + 4) {
      return;
    }

    const sampledBg: RGBColor = sourcePixels
      ? sampleBorderColor(sourcePixels.data, width, height, rect)
      : block.sampledBg ?? { r: 248, g: 250, b: 252 };
    const textColor = getContrastTextColor(sampledBg);

    enrichedBlocks.push({
      id: block.id,
      sampledBg,
      sampledTextColor: textColor,
    });

    if (settings.displayMode === "boxes") {
      drawRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 4);
      ctx.fillStyle =
        selectedBlockId === block.id
          ? "rgba(37, 99, 235, 0.20)"
          : "rgba(37, 99, 235, 0.08)";
      ctx.fill();
      ctx.lineWidth = selectedBlockId === block.id ? 2 : 1.25;
      ctx.strokeStyle = "#2563EB";
      ctx.stroke();

      const label = `${block.detectedLang} · ${rect.width}×${rect.height}`;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      const labelW = ctx.measureText(label).width + 12;
      drawRoundedRect(ctx, rect.x, Math.max(clipTopY + 2, rect.y - 20), labelW, 18, 4);
      ctx.fillStyle = "#1E293B";
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, rect.x + 6, Math.max(clipTopY + 11, rect.y - 11));
      return;
    }

    // Mode: "inplace" — Seamless Background Masking + Source-Matched Font Size
    const isWebLike = clipTopY > 0;
    // On web pages, cover the full source text rect cleanly (with +2px horizontal margin on plain paragraphs)
    // and boost opacity slightly when >= 0.92 so zero faint ghost characters peek through light paper backgrounds.
    const isCalloutLike = isWebLike && rect.width < width * 0.34;
    const insetX = isWebLike ? (isCalloutLike ? 2 : -2) : 4;
    const insetY = isWebLike ? (isCalloutLike ? 2 : -1) : 4;
    const maskX = rect.x + insetX;
    const maskY = rect.y + insetY;
    const maskW = Math.max(24, rect.width - insetX * 2);
    const maskH = Math.max(18, rect.height - insetY * 2);
    const adaptiveRadius = isWebLike
      ? Math.min(settings.maskRadius, isCalloutLike ? 6 : 3)
      : maskW < width * 0.42 && maskH > 90
      ? Math.max(settings.maskRadius, 18)
      : settings.maskRadius;

    const effectiveOpacity =
      isWebLike && settings.maskOpacity >= 0.92 ? 1 : settings.maskOpacity;

    drawRoundedRect(ctx, maskX, maskY, maskW, maskH, adaptiveRadius);
    ctx.fillStyle = rgbToCss(sampledBg, effectiveOpacity);
    ctx.fill();

    if (settings.showBBoxOutline || selectedBlockId === block.id) {
      ctx.lineWidth = selectedBlockId === block.id ? 2 : 1;
      ctx.strokeStyle =
        selectedBlockId === block.id ? "#2563EB" : "rgba(37, 99, 235, 0.42)";
      ctx.stroke();
    }

    // Match Vietnamese font size directly to the ORIGINAL source text size!
    const sourcePx = estimateSourceFontSize(
      rect,
      block.sourceText,
      block.lineCount,
      block.sourceFontPx
    );
    const targetFontSize = Math.max(11, Math.min(26, Math.round(sourcePx * settings.fontScale)));
    const fontWeight = targetFontSize >= 18 ? "600" : "500";

    const measure = (str: string, sz: number) => {
      ctx.font = `${fontWeight} ${sz}px ${fontFamily}`;
      return ctx.measureText(str).width;
    };

    const padX = isWebLike ? 6 : 12;
    const padY = isWebLike ? 4 : 7;

    const fitted = settings.autoFitFont
      ? fitTextToBox(block.translatedText, maskW, maskH, measure, {
          minFontSize: 10,
          maxFontSize: Math.round(26 * settings.fontScale),
          targetFontSize,
          lineHeightRatio: 1.34,
          paddingX: padX,
          paddingY: padY,
        })
      : {
          fontSize: targetFontSize,
          lineHeight: Math.round(targetFontSize * 1.34),
          lines: wrapWords(
            block.translatedText,
            Math.max(40, maskW - padX * 2),
            targetFontSize,
            measure
          ),
        };

    ctx.fillStyle = textColor;
    ctx.font = `${fontWeight} ${fitted.fontSize}px ${fontFamily}`;
    ctx.textBaseline = "top";
    const isCentered = !isWebLike && maskW < width * 0.42 && maskH > 90;
    ctx.textAlign = isCentered ? "center" : "left";

    const totalTextH = fitted.lines.length * fitted.lineHeight;
    const startY = isWebLike
      ? maskY + Math.max(padY, Math.min(8, (maskH - totalTextH) / 2))
      : maskY + Math.max(padY, (maskH - totalTextH) / 2);
    const anchorX = isCentered ? maskX + maskW / 2 : maskX + padX;

    fitted.lines.forEach((line, idx) => {
      const y = startY + idx * fitted.lineHeight;
      if (y + fitted.fontSize <= maskY + maskH + 3) {
        ctx.fillText(line, anchorX, y, Math.max(20, maskW - padX * 2));
      }
    });
  });

  ctx.restore();
  return { enrichedBlocks };
}

/**
 * Downscales the active canvas region into a custom WxH grayscale Uint8Array
 * (used for both 9x8 dHash and 64x64 vertical scroll-shift tracking).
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
