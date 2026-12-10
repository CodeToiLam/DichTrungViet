import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Download,
  Eye,
  EyeOff,
  ImageUp,
  Layers,
  ScanText,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { DEMO_SCENES } from "../data/demoScenes";
import type {
  CacheEntry,
  ContentMode,
  FrameDiffState,
  GlossaryItem,
  OverlayDisplayMode,
  OverlaySettings,
  RoiRect,
  SourceLang,
  TextBlock,
  TranslationStyleProfile,
} from "../types/translator";
import {
  drawDemoBubbles,
  drawTranslatedOverlay,
  exportCroppedFrameBase64,
  extractGrayscale9x8,
  extractGrayscaleGrid,
} from "../utils/canvasRenderer";
import {
  computeDHash,
  detectVerticalShift,
  evaluateFrameDiff,
  findFuzzyCacheMatch,
  normalizeBBoxToPixels,
  shiftBlocksVertically,
} from "../utils/overlayEngine";

interface OverlayStudioProps {
  settings: OverlaySettings;
  onUpdateSettings: (patch: Partial<OverlaySettings>) => void;
  cache: CacheEntry[];
  onRecordTranslations: (blocks: TextBlock[], mode: ContentMode) => void;
  glossary: GlossaryItem[];
  onAddGlossaryTerm: (source: string, target: string, mode: ContentMode) => void;
  onScreenStateChange?: (active: boolean) => void;
  registerScreenTrigger?: (fn: () => void) => void;
}

const CANVAS_W = 1080;
const CANVAS_H = 608;

const SIMPLE_SCENE_LABELS: Record<ContentMode, string> = {
  game: "Game",
  manga: "Truyện",
  app: "Ứng dụng",
};

export const OverlayStudio: React.FC<OverlayStudioProps> = ({
  settings,
  onUpdateSettings,
  cache,
  onRecordTranslations,
  glossary,
  onAddGlossaryTerm,
  onScreenStateChange,
  registerScreenTrigger,
}) => {
  const [sourceKind, setSourceKind] = useState<"demo" | "upload" | "screen">("demo");
  const [sceneId, setSceneId] = useState<string>(DEMO_SCENES[0].id);
  const [frameIndex, setFrameIndex] = useState<number>(0);
  const [contentMode, setContentMode] = useState<ContentMode>("game");
  const [sourceLang, setSourceLang] = useState<SourceLang>("auto");

  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string>("");
  const [isScreenActive, setIsScreenActive] = useState<boolean>(false);
  const [autoDiffEnabled, setAutoDiffEnabled] = useState<boolean>(true);

  const [blocks, setBlocks] = useState<TextBlock[]>([]);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<"blocks" | "controls">("blocks");
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [roiMode, setRoiMode] = useState<boolean>(false);
  const [roi, setRoi] = useState<RoiRect | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftRoi, setDraftRoi] = useState<RoiRect | null>(null);

  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [diffStatus, setDiffStatus] = useState<
    "idle" | "unchanged" | "stabilizing" | "triggered" | "scrolled"
  >("idle");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedGlossaryId, setSavedGlossaryId] = useState<string | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState<boolean>(false);
  const [imageVersion, setImageVersion] = useState<number>(0);

  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cleanSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadedImgRef = useRef<HTMLImageElement | null>(null);

  const diffStateRef = useRef<FrameDiffState>({
    lastStableHash: null,
    pendingHash: null,
    pendingSinceMs: null,
    lastDistance: 0,
  });
  const lastGridRef = useRef<Uint8Array | null>(null);
  const isScanningRef = useRef<boolean>(false);
  const diffStatusRef = useRef<"idle" | "unchanged" | "stabilizing" | "triggered" | "scrolled">(
    "idle"
  );

  const activeScene = useMemo(
    () => DEMO_SCENES.find((s) => s.id === sceneId) ?? DEMO_SCENES[0],
    [sceneId]
  );
  const activeDemoFrame = activeScene.frames[frameIndex % activeScene.frames.length];

  const stopScreenCapture = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsScreenActive(false);
    onScreenStateChange?.(false);
    setSourceKind("demo");
    diffStatusRef.current = "idle";
    setDiffStatus("idle");
  }, [onScreenStateChange]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Pure canvas painter (never calls setState to guarantee zero render loops)
  const renderCanvas = useCallback(
    (overrideBlocks?: TextBlock[]) => {
      const displayCanvas = displayCanvasRef.current;
      if (!displayCanvas) return;

      if (!cleanSourceCanvasRef.current) {
        cleanSourceCanvasRef.current = document.createElement("canvas");
      }
      const cleanCanvas = cleanSourceCanvasRef.current;
      cleanCanvas.width = CANVAS_W;
      cleanCanvas.height = CANVAS_H;
      displayCanvas.width = CANVAS_W;
      displayCanvas.height = CANVAS_H;

      const cleanCtx = cleanCanvas.getContext("2d", { willReadFrequently: true });
      const ctx = displayCanvas.getContext("2d");
      if (!cleanCtx || !ctx) return;

      cleanCtx.fillStyle = "#0F172A";
      cleanCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      if (sourceKind === "screen" && videoRef.current && videoRef.current.readyState >= 2) {
        const vw = videoRef.current.videoWidth || CANVAS_W;
        const vh = videoRef.current.videoHeight || CANVAS_H;
        const scale = Math.min(CANVAS_W / vw, CANVAS_H / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        cleanCtx.drawImage(videoRef.current, (CANVAS_W - dw) / 2, (CANVAS_H - dh) / 2, dw, dh);
      } else if (
        loadedImgRef.current &&
        loadedImgRef.current.complete &&
        loadedImgRef.current.naturalWidth > 0
      ) {
        const img = loadedImgRef.current;
        if (sourceKind === "upload") {
          const scale = Math.min(CANVAS_W / img.naturalWidth, CANVAS_H / img.naturalHeight);
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          cleanCtx.fillStyle = "#1E293B";
          cleanCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
          cleanCtx.drawImage(img, (CANVAS_W - dw) / 2, (CANVAS_H - dh) / 2, dw, dh);
        } else {
          const scale = Math.max(CANVAS_W / img.naturalWidth, CANVAS_H / img.naturalHeight);
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          cleanCtx.drawImage(img, (CANVAS_W - dw) / 2, (CANVAS_H - dh) / 2, dw, dh);
        }
      } else {
        const grad = cleanCtx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
        grad.addColorStop(0, "#1E293B");
        grad.addColorStop(1, "#0F172A");
        cleanCtx.fillStyle = grad;
        cleanCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }

      if (sourceKind === "demo") {
        drawDemoBubbles(cleanCtx, CANVAS_W, CANVAS_H, activeDemoFrame.bubbles);
      }

      ctx.drawImage(cleanCanvas, 0, 0);

      const blocksToDraw = overrideBlocks ?? blocks;

      if (!showOriginal && blocksToDraw.length > 0) {
        const sourcePixels = cleanCtx.getImageData(0, 0, CANVAS_W, CANVAS_H);
        drawTranslatedOverlay(
          ctx,
          sourcePixels,
          CANVAS_W,
          CANVAS_H,
          blocksToDraw,
          settings,
          sourceKind === "demo" ? null : roi,
          selectedBlockId
        );
      }

      const activeRoi = draftRoi ?? roi;
      if (activeRoi) {
        const rx = activeRoi.x * CANVAS_W;
        const ry = activeRoi.y * CANVAS_H;
        const rw = activeRoi.width * CANVAS_W;
        const rh = activeRoi.height * CANVAS_H;

        ctx.save();
        ctx.strokeStyle = "#3B82F6";
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.fillStyle = "rgba(59, 130, 246, 0.1)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.restore();
      }
    },
    [
      activeDemoFrame.bubbles,
      blocks,
      draftRoi,
      imageVersion,
      roi,
      selectedBlockId,
      settings,
      showOriginal,
      sourceKind,
    ]
  );

  // Load image only when scene or uploaded URL changes
  useEffect(() => {
    if (sourceKind === "screen") return;
    const url = sourceKind === "upload" ? uploadedImageUrl : activeScene.imageUrl;
    if (!url) return;

    let cancelled = false;
    setImageLoadFailed(false);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      loadedImgRef.current = img;
      setImageVersion((v) => v + 1);
    };
    img.onerror = () => {
      if (cancelled) return;
      setImageLoadFailed(true);
      loadedImgRef.current = null;
      setImageVersion((v) => v + 1);
    };
    img.src = url;

    return () => {
      cancelled = true;
    };
  }, [activeScene.imageUrl, sourceKind, uploadedImageUrl]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  const handleInstantDemoTranslate = useCallback(() => {
    if (sourceKind !== "demo") return;
    setErrorMsg(null);

    const translatedBlocks: TextBlock[] = activeDemoFrame.bubbles.map((b) => {
      const cached = findFuzzyCacheMatch(b.sourceText, activeScene.mode, cache);
      return {
        id: b.id,
        sourceText: b.sourceText,
        translatedText: cached ? cached.translatedText : b.translatedText,
        detectedLang: b.detectedLang,
        bbox: b.bbox,
        fromCache: Boolean(cached),
      };
    });

    setBlocks(translatedBlocks);
    setSelectedBlockId(translatedBlocks[0]?.id ?? null);
    setShowOriginal(false);
    diffStatusRef.current = "triggered";
    setDiffStatus("triggered");
    onRecordTranslations(translatedBlocks, activeScene.mode);
  }, [activeDemoFrame.bubbles, activeScene.mode, cache, onRecordTranslations, sourceKind]);

  const handleAiOcrTranslate = useCallback(async () => {
    if (isScanningRef.current) return;
    const cleanCanvas = cleanSourceCanvasRef.current;
    if (!cleanCanvas) return;

    isScanningRef.current = true;
    setIsScanning(true);
    setErrorMsg(null);

    try {
      const activeCrop = sourceKind === "demo" ? null : roi;
      const base64 = exportCroppedFrameBase64(cleanCanvas, activeCrop);
      const relevantGlossary = glossary
        .filter((g) => g.mode === "all" || g.mode === contentMode)
        .map((g) => ({ source: g.source, target: g.target }));

      const res = await fetch("/api/translate-frame", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: "image/jpeg",
          mode: contentMode,
          sourceLang,
          styleProfile: settings.styleProfile,
          glossary: relevantGlossary,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Không dịch được (mã ${res.status})`);
      }

      const incoming: TextBlock[] = Array.isArray(data.blocks)
        ? data.blocks.map((item: TextBlock) => {
            const cached = findFuzzyCacheMatch(item.sourceText, contentMode, cache);
            return cached
              ? { ...item, translatedText: cached.translatedText, fromCache: true }
              : { ...item, fromCache: false };
          })
        : [];

      if (incoming.length === 0) {
        setErrorMsg("Không thấy chữ ngoại ngữ nào trong vùng đang chọn.");
      } else {
        setBlocks(incoming);
        setSelectedBlockId(incoming[0].id);
        setShowOriginal(false);
        diffStatusRef.current = "triggered";
        setDiffStatus("triggered");
        lastGridRef.current = extractGrayscaleGrid(cleanCanvas, 32, 32, activeCrop);
        onRecordTranslations(incoming, contentMode);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Không thể kết nối máy chủ dịch.";
      setErrorMsg(msg);
    } finally {
      isScanningRef.current = false;
      setIsScanning(false);
    }
  }, [
    cache,
    contentMode,
    glossary,
    onRecordTranslations,
    roi,
    settings.styleProfile,
    sourceKind,
    sourceLang,
  ]);

  const handleStartScreenCapture = useCallback(async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setErrorMsg("Trình duyệt này không hỗ trợ chia sẻ màn hình. Bạn hãy bấm Tải ảnh để dịch.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        stopScreenCapture();
      });
      diffStateRef.current = {
        lastStableHash: null,
        pendingHash: null,
        pendingSinceMs: null,
        lastDistance: 0,
      };
      setSourceKind("screen");
      setIsScreenActive(true);
      onScreenStateChange?.(true);
      setBlocks([]);
    } catch {
      setErrorMsg("Đã hủy hoặc chưa cấp quyền chia sẻ màn hình.");
    }
  }, [onScreenStateChange, stopScreenCapture]);

  useEffect(() => {
    if (!registerScreenTrigger) return;
    registerScreenTrigger(() => {
      if (isScreenActive) {
        stopScreenCapture();
      } else {
        void handleStartScreenCapture();
      }
    });
  }, [handleStartScreenCapture, isScreenActive, registerScreenTrigger, stopScreenCapture]);

  // Keyboard shortcuts: Alt+Q for ROI crop, Spacebar to peek original
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.altKey && (e.key === "q" || e.key === "Q")) {
        e.preventDefault();
        setRoiMode((prev) => !prev);
      } else if (e.code === "Space" && blocks.length > 0) {
        e.preventDefault();
        setShowOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setShowOriginal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [blocks.length]);

  const renderCanvasRef = useRef(renderCanvas);
  renderCanvasRef.current = renderCanvas;
  const handleAiOcrRef = useRef(handleAiOcrTranslate);
  handleAiOcrRef.current = handleAiOcrTranslate;

  // Live screen loop with scroll tracking and quiet frame diffing
  useEffect(() => {
    if (!isScreenActive || sourceKind !== "screen") return;

    const timer = window.setInterval(() => {
      renderCanvasRef.current();
      if (!autoDiffEnabled || isScanningRef.current || !cleanSourceCanvasRef.current) return;

      const gray = extractGrayscale9x8(cleanSourceCanvasRef.current, roi);
      const currentHash = computeDHash(gray);

      if (lastGridRef.current && settings.scrollTolerancePct > 0) {
        const currGrid = extractGrayscaleGrid(cleanSourceCanvasRef.current, 32, 32, roi);
        const shift = detectVerticalShift(lastGridRef.current, currGrid, 32, 32, 6);
        if (shift.matched) {
          const shiftPct = Math.abs(shift.dyNorm) * 100;
          setBlocks((prev) => shiftBlocksVertically(prev, shift.dyNorm));
          lastGridRef.current = currGrid;

          if (shiftPct <= settings.scrollTolerancePct) {
            diffStateRef.current = {
              lastStableHash: currentHash,
              pendingHash: null,
              pendingSinceMs: null,
              lastDistance: 0,
            };
            if (diffStatusRef.current !== "scrolled") {
              diffStatusRef.current = "scrolled";
              setDiffStatus("scrolled");
            }
            return;
          }
        }
      }

      const evalResult = evaluateFrameDiff(diffStateRef.current, currentHash, Date.now(), {
        hammingThreshold: settings.hammingThreshold,
        debounceMs: settings.debounceMs,
      });

      diffStateRef.current = evalResult.nextState;
      if (diffStatusRef.current !== evalResult.status) {
        diffStatusRef.current = evalResult.status;
        setDiffStatus(evalResult.status);
      }

      if (evalResult.shouldTriggerOcr) {
        void handleAiOcrRef.current();
      }
    }, 150);

    return () => window.clearInterval(timer);
  }, [
    autoDiffEnabled,
    isScreenActive,
    roi,
    settings.debounceMs,
    settings.hammingThreshold,
    settings.scrollTolerancePct,
    sourceKind,
  ]);

  const handleSelectDemoScene = (nextSceneId: string) => {
    if (isScreenActive) stopScreenCapture();
    const target = DEMO_SCENES.find((s) => s.id === nextSceneId) ?? DEMO_SCENES[0];
    setSourceKind("demo");
    setSceneId(target.id);
    setFrameIndex(0);
    setContentMode(target.mode);
    setSourceLang(target.sourceLang);
    setRoi(null);
    setBlocks([]);
    setSelectedBlockId(null);
    setErrorMsg(null);
    diffStatusRef.current = "idle";
    setDiffStatus("idle");
  };

  const handleStepDemoFrame = (delta: number) => {
    const count = activeScene.frames.length;
    const nextIdx = (frameIndex + delta + count) % count;
    setFrameIndex(nextIdx);
    if (blocks.length > 0 && sourceKind === "demo") {
      const nextFrame = activeScene.frames[nextIdx];
      const nextBlocks: TextBlock[] = nextFrame.bubbles.map((b) => {
        const cached = findFuzzyCacheMatch(b.sourceText, activeScene.mode, cache);
        return {
          id: b.id,
          sourceText: b.sourceText,
          translatedText: cached ? cached.translatedText : b.translatedText,
          detectedLang: b.detectedLang,
          bbox: b.bbox,
          fromCache: Boolean(cached),
        };
      });
      setBlocks(nextBlocks);
      setSelectedBlockId(nextBlocks[0]?.id ?? null);
      diffStatusRef.current = "triggered";
      setDiffStatus("triggered");
      onRecordTranslations(nextBlocks, activeScene.mode);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (isScreenActive) stopScreenCapture();
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setUploadedImageUrl(reader.result);
        setUploadedFileName(file.name);
        setSourceKind("upload");
        setBlocks([]);
        setSelectedBlockId(null);
        setRoi(null);
        setErrorMsg(null);
        diffStatusRef.current = "idle";
        setDiffStatus("idle");
      }
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const getNormalizedPoint = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (settings.clickThroughPreview) return;
    const pt = getNormalizedPoint(e);

    if (roiMode) {
      setDragStart(pt);
      setDraftRoi({ x: pt.x, y: pt.y, width: 0, height: 0 });
      return;
    }

    const px = pt.x * CANVAS_W;
    const py = pt.y * CANVAS_H;
    const hit = blocks.find((b) => {
      const r = normalizeBBoxToPixels(b.bbox, CANVAS_W, CANVAS_H, sourceKind === "demo" ? null : roi);
      return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
    });
    if (hit) {
      setSelectedBlockId(hit.id);
      setInspectorTab("blocks");
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!roiMode || !dragStart) return;
    const pt = getNormalizedPoint(e);
    const x = Math.min(dragStart.x, pt.x);
    const y = Math.min(dragStart.y, pt.y);
    const width = Math.abs(pt.x - dragStart.x);
    const height = Math.abs(pt.y - dragStart.y);
    setDraftRoi({ x, y, width, height });
  };

  const handleCanvasMouseUp = () => {
    if (!roiMode || !dragStart) return;
    if (draftRoi && draftRoi.width > 0.04 && draftRoi.height > 0.04) {
      setRoi(draftRoi);
    }
    setDragStart(null);
    setDraftRoi(null);
    setRoiMode(false);
  };

  const handleUpdateBlockText = (id: string, nextVi: string) => {
    setBlocks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, translatedText: nextVi } : b))
    );
  };

  const handleCopyBlock = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  const handleSaveToGlossary = (block: TextBlock) => {
    onAddGlossaryTerm(block.sourceText.slice(0, 48), block.translatedText.slice(0, 64), contentMode);
    setSavedGlossaryId(block.id);
    window.setTimeout(() => setSavedGlossaryId(null), 1600);
  };

  const handleExportPng = () => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.download = `vietlens-${Date.now()}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  };

  const simpleStatus = isScanning
    ? "Đang dịch..."
    : diffStatus === "scrolled"
    ? "Giữ bản dịch khi cuộn nhẹ"
    : blocks.length > 0
    ? `Đã dịch ${blocks.length} đoạn`
    : roi
    ? "Đã chọn vùng dịch"
    : "Sẵn sàng";

  return (
    <div className="flex flex-col gap-4">
      <video ref={videoRef} className="hidden" muted playsInline />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleFileUpload}
        className="hidden"
        aria-label="Tải ảnh lên để dịch"
      />

      {/* Simple Single-Row Top Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 max-w-full min-w-0" role="group" aria-label="Chọn ảnh mẫu hoặc tải ảnh">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg max-w-full overflow-x-auto">
            {DEMO_SCENES.map((scene) => {
              const active = sourceKind === "demo" && sceneId === scene.id;
              return (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => handleSelectDemoScene(scene.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  {SIMPLE_SCENE_LABELS[scene.mode] ?? scene.shortLabel}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              sourceKind === "upload"
                ? "border-blue-600 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400"
                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}
          >
            <ImageUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tải ảnh</span>
          </button>
        </div>

        {/* Language + Translation Style */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Ngôn ngữ gốc"
            value={sourceLang}
            onChange={(e) => setSourceLang(e.target.value as SourceLang)}
            className="text-xs font-medium text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="auto">Tự nhận diện</option>
            <option value="zh">Tiếng Trung</option>
            <option value="ja">Tiếng Nhật</option>
            <option value="en">Tiếng Anh</option>
            <option value="ko">Tiếng Hàn</option>
          </select>

          <div
            className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
            role="radiogroup"
            aria-label="Kiểu dịch"
          >
            {(
              [
                { id: "vietphrase", label: "VietPhrase" },
                { id: "google-smooth", label: "Tự nhiên" },
              ] as Array<{ id: TranslationStyleProfile; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={settings.styleProfile === opt.id}
                onClick={() => onUpdateSettings({ styleProfile: opt.id })}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.styleProfile === opt.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Two-Column Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left/Center Canvas Stage */}
        <div className="xl:col-span-8 flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {/* Clean Canvas Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {sourceKind === "demo"
                  ? activeScene.title
                  : sourceKind === "upload"
                  ? uploadedFileName
                  : "Đang chia sẻ màn hình"}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {simpleStatus}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 max-w-full">
              {sourceKind === "demo" && (
                <div className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => handleStepDemoFrame(-1)}
                    aria-label="Cảnh trước"
                    className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-2 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 border-x border-slate-200 dark:border-slate-700">
                    {frameIndex + 1}/{activeScene.frames.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStepDemoFrame(1)}
                    aria-label="Cảnh sau"
                    className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setRoiMode((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  roiMode
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                <Crop className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{roiMode ? "Kéo chọn vùng..." : "Khoanh vùng"}</span>
              </button>

              {roi && (
                <button
                  type="button"
                  onClick={() => setRoi(null)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Bỏ vùng</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowOriginal((prev) => !prev)}
                disabled={blocks.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {showOriginal ? (
                  <>
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Hiện bản dịch</span>
                  </>
                ) : (
                  <>
                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Xem gốc</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* 16:9 Canvas Stage */}
          <div className="relative bg-slate-950 flex-1 flex items-center justify-center p-2.5 sm:p-4 sm:min-h-[320px]">
            <canvas
              ref={displayCanvasRef}
              data-testid="overlay-stage-canvas"
              data-block-count={blocks.length}
              data-show-original={showOriginal ? "true" : "false"}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
              onMouseLeave={handleCanvasMouseUp}
              className={`w-full h-auto max-h-[540px] object-contain rounded-lg ${
                roiMode
                  ? "cursor-crosshair"
                  : settings.clickThroughPreview
                  ? "cursor-default"
                  : "cursor-pointer"
              }`}
            />

            {imageLoadFailed && sourceKind !== "screen" && (
              <div className="absolute inset-4 flex flex-col items-center justify-center bg-slate-900/90 text-slate-200 rounded-lg p-6 text-center pointer-events-none">
                <Layers className="w-7 h-7 text-slate-400 mb-2" aria-hidden="true" />
                <p className="text-sm font-medium">Không tải được ảnh nền</p>
              </div>
            )}
          </div>

          {/* Clean Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center gap-2">
              {sourceKind === "demo" ? (
                <>
                  <button
                    type="button"
                    onClick={handleInstantDemoTranslate}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Dịch ngay</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleAiOcrTranslate}
                    disabled={isScanning}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <ScanText className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isScanning ? "Đang dịch..." : "Quét bằng AI"}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleAiOcrTranslate}
                  disabled={isScanning}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <ScanText className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isScanning ? "Đang dịch..." : "Dịch ngay"}</span>
                </button>
              )}

              {isScreenActive && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 ml-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoDiffEnabled}
                    onChange={(e) => setAutoDiffEnabled(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Tự dịch khi ảnh đổi</span>
                </label>
              )}
            </div>

            <button
              type="button"
              onClick={handleExportPng}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Lưu ảnh</span>
            </button>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="px-4 py-2.5 bg-red-50 dark:bg-red-950/50 border-t border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
            >
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="font-semibold underline whitespace-nowrap cursor-pointer"
              >
                Đóng
              </button>
            </div>
          )}
        </div>

        {/* Right Panel: Bản dịch / Tùy chỉnh */}
        <aside className="xl:col-span-4 flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-full" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "blocks"}
                onClick={() => setInspectorTab("blocks")}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  inspectorTab === "blocks"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Bản dịch ({blocks.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "controls"}
                onClick={() => setInspectorTab("controls")}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  inspectorTab === "controls"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tùy chỉnh</span>
              </button>
            </div>
          </div>

          {inspectorTab === "blocks" ? (
            <div
              data-testid="translated-blocks-panel"
              className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 max-h-[560px]"
            >
              {blocks.length === 0 ? (
                <div className="p-6 text-center flex flex-col items-center justify-center min-h-[260px]">
                  <ScanText className="w-7 h-7 text-slate-300 dark:text-slate-600 mb-2.5" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Chưa có bản dịch
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 max-w-[240px] leading-relaxed">
                    Bấm <strong className="text-slate-700 dark:text-slate-200">Dịch ngay</strong> để dịch đè trực tiếp lên ảnh, hoặc tải ảnh của bạn lên.
                  </p>
                </div>
              ) : (
                blocks.map((block, index) => {
                  const isSelected = selectedBlockId === block.id;
                  return (
                    <div
                      key={block.id}
                      className={`p-4 transition-colors ${
                        isSelected
                          ? "bg-blue-50/50 dark:bg-blue-500/10"
                          : "bg-white dark:bg-slate-900 hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedBlockId(block.id)}
                          className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 flex items-center gap-1.5 cursor-pointer"
                        >
                          <span className="font-mono tabular-nums">#{index + 1}</span>
                          <span aria-hidden="true">·</span>
                          <span>{block.detectedLang}</span>
                          {block.fromCache && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-emerald-600 dark:text-emerald-400">Đã nhớ</span>
                            </>
                          )}
                        </button>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopyBlock(block.id, block.translatedText)}
                            aria-label={`Sao chép đoạn ${index + 1}`}
                            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedId === block.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveToGlossary(block)}
                            aria-label={`Lưu đoạn ${index + 1} vào từ điển`}
                            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {savedGlossaryId === block.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed mb-2 break-words">
                        {block.sourceText}
                      </p>

                      <label className="sr-only" htmlFor={`edit-block-${block.id}`}>
                        Sửa bản dịch đoạn {index + 1}
                      </label>
                      <textarea
                        id={`edit-block-${block.id}`}
                        rows={2}
                        value={block.translatedText}
                        onFocus={() => setSelectedBlockId(block.id)}
                        onChange={(e) => handleUpdateBlockText(block.id, e.target.value)}
                        className="w-full text-xs font-medium text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-600 resize-none"
                      />
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="p-4 flex-1 overflow-y-auto space-y-5 max-h-[560px]">
              {/* Essential Setting 1: Display Mode */}
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2">
                  Cách hiển thị
                </p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                  {(
                    [
                      { id: "inplace", label: "Đè lên ảnh" },
                      { id: "subtitle", label: "Phụ đề" },
                    ] as Array<{ id: OverlayDisplayMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onUpdateSettings({ displayMode: opt.id })}
                      className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        settings.displayMode === opt.id
                          ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                          : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Essential Setting 2: Font Size */}
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <label htmlFor="font-scale-range" className="font-medium text-slate-700 dark:text-slate-300">
                    Cỡ chữ tiếng Việt
                  </label>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {Math.round(settings.fontScale * 100)}%
                  </span>
                </div>
                <input
                  id="font-scale-range"
                  type="range"
                  min={0.75}
                  max={1.35}
                  step={0.05}
                  value={settings.fontScale}
                  onChange={(e) => onUpdateSettings({ fontScale: Number(e.target.value) })}
                  className="w-full accent-blue-600"
                />
              </div>

              {/* Essential Setting 3: Mask Opacity */}
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <label htmlFor="mask-opacity-range" className="font-medium text-slate-700 dark:text-slate-300">
                    Độ đậm nền che chữ gốc
                  </label>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {Math.round(settings.maskOpacity * 100)}%
                  </span>
                </div>
                <input
                  id="mask-opacity-range"
                  type="range"
                  min={0.5}
                  max={1}
                  step={0.02}
                  value={settings.maskOpacity}
                  onChange={(e) => onUpdateSettings({ maskOpacity: Number(e.target.value) })}
                  className="w-full accent-blue-600"
                />
              </div>

              {/* Progressive Disclosure: Advanced Options collapsed by default */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((prev) => !prev)}
                  aria-expanded={showAdvanced}
                  className="w-full flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 py-1 cursor-pointer"
                >
                  <span>Tùy chọn nâng cao</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${showAdvanced ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3.5 pt-2">
                    <div>
                      <label
                        htmlFor="content-mode-select"
                        className="block text-xs text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Loại nội dung
                      </label>
                      <select
                        id="content-mode-select"
                        value={contentMode}
                        onChange={(e) => setContentMode(e.target.value as ContentMode)}
                        className="w-full text-xs font-medium text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="game">Game / Phụ đề</option>
                        <option value="manga">Truyện tranh / Manhua</option>
                        <option value="app">Phần mềm / Web</option>
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <label htmlFor="mask-radius-range" className="text-slate-600 dark:text-slate-400">
                          Bo góc nền che
                        </label>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {settings.maskRadius} px
                        </span>
                      </div>
                      <input
                        id="mask-radius-range"
                        type="range"
                        min={0}
                        max={24}
                        step={1}
                        value={settings.maskRadius}
                        onChange={(e) => onUpdateSettings({ maskRadius: Number(e.target.value) })}
                        className="w-full accent-blue-600"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <label htmlFor="scroll-tolerance-range" className="text-slate-600 dark:text-slate-400">
                          Giữ bản dịch khi cuộn nhẹ
                        </label>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          ±{settings.scrollTolerancePct}%
                        </span>
                      </div>
                      <input
                        id="scroll-tolerance-range"
                        type="range"
                        min={0}
                        max={15}
                        step={1}
                        value={settings.scrollTolerancePct}
                        onChange={(e) =>
                          onUpdateSettings({ scrollTolerancePct: Number(e.target.value) })
                        }
                        className="w-full accent-blue-600"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <label htmlFor="debounce-range" className="text-slate-600 dark:text-slate-400">
                          Chờ màn hình đứng yên
                        </label>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {settings.debounceMs} ms
                        </span>
                      </div>
                      <input
                        id="debounce-range"
                        type="range"
                        min={100}
                        max={500}
                        step={25}
                        value={settings.debounceMs}
                        onChange={(e) => onUpdateSettings({ debounceMs: Number(e.target.value) })}
                        className="w-full accent-blue-600"
                      />
                    </div>

                    <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <span>Tự thu gọn chữ vừa khung</span>
                      <input
                        type="checkbox"
                        checked={settings.autoFitFont}
                        onChange={(e) => onUpdateSettings({ autoFitFont: e.target.checked })}
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <span>Hiện viền khung chữ</span>
                      <input
                        type="checkbox"
                        checked={settings.showBBoxOutline}
                        onChange={(e) => onUpdateSettings({ showBBoxOutline: e.target.checked })}
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <span>Chế độ xuyên chuột</span>
                      <input
                        type="checkbox"
                        checked={settings.clickThroughPreview}
                        onChange={(e) =>
                          onUpdateSettings({ clickThroughPreview: e.target.checked })
                        }
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
