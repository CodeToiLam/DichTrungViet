import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Puzzle,
  RefreshCw,
  RotateCw,
} from "lucide-react";
import type {
  ContentMode,
  GlossaryItem,
  OverlaySettings,
  SourceLang,
  TextBlock,
} from "../types/translator";
import {
  normalizeUserUrl,
  validateProxyUrl,
  type WebTranslateDisplayMode,
} from "../utils/webProxyUtils";

interface WebTranslatorViewProps {
  settings: OverlaySettings;
  onUpdateSettings: (patch: Partial<OverlaySettings>) => void;
  glossary: GlossaryItem[];
  onRecordTranslations: (blocks: TextBlock[], mode: ContentMode) => void;
}

interface HistoryEntry {
  displayUrl: string;
  iframeSrc: string;
  isSample: boolean;
}

interface LiveStats {
  translatedCount: number;
  totalTrackable: number;
  cachedCount: number;
  cacheHits: number;
  pendingCount: number;
  isTranslating: boolean;
  pageTitle: string;
  lastError: string;
}

const EMPTY_STATS: LiveStats = {
  translatedCount: 0,
  totalTrackable: 0,
  cachedCount: 0,
  cacheHits: 0,
  pendingCount: 0,
  isTranslating: false,
  pageTitle: "",
  lastError: "",
};

const DISPLAY_MODE_OPTIONS: Array<{
  id: WebTranslateDisplayMode;
  label: string;
}> = [
  { id: "replace", label: "Thay chữ gốc" },
  { id: "bilingual", label: "Song ngữ" },
  { id: "original", label: "Xem gốc" },
];

const SOURCE_LANG_OPTIONS: Array<{ id: SourceLang; label: string }> = [
  { id: "auto", label: "Tự nhận diện" },
  { id: "zh", label: "Tiếng Trung" },
  { id: "ja", label: "Tiếng Nhật" },
  { id: "en", label: "Tiếng Anh" },
  { id: "ko", label: "Tiếng Hàn" },
];

const QUICK_LAUNCH_ITEMS: Array<{
  id: string;
  title: string;
  subtitle: string;
  target: string;
  isSample: boolean;
  icon: "grid" | "book" | "globe";
}> = [
  {
    id: "sample-list",
    title: "Danh sách truyện & ảnh bìa (Trung / Nhật / Anh)",
    subtitle: "Kiểm thử bố cục nhiều cột dày đặc — chèn bản dịch thẳng vào tiêu đề & mô tả",
    target: "/api/web-sample/manga-list",
    isSample: true,
    icon: "grid",
  },
  {
    id: "sample-chapter",
    title: "Trang đọc chương truyện dài (Trung / Nhật)",
    subtitle: "Cuộn chuột dịch mượt theo vùng nhìn, bấm chuyển chương ngay trong khung",
    target: "/api/web-sample/novel-chapter?book=jian-lai",
    isSample: true,
    icon: "book",
  },
  {
    id: "wiki-zh",
    title: "Wikipedia Tiếng Trung — 武侠小说",
    subtitle: "Trang web thật công khai — thử tốc độ dịch trực tiếp qua proxy",
    target: "https://zh.wikipedia.org/wiki/%E6%AD%A6%E4%BE%A0%E5%B0%8F%E8%AF%B4",
    isSample: false,
    icon: "globe",
  },
  {
    id: "wiki-ja",
    title: "Wikipedia Tiếng Nhật — ライトノベル",
    subtitle: "Trang web tiếng Nhật thật — giữ nguyên định dạng mục lục & liên kết",
    target: "https://ja.wikipedia.org/wiki/%E3%83%A9%E3%82%A4%E3%83%88%E3%83%8E%E3%83%99%E3%83%AB",
    isSample: false,
    icon: "globe",
  },
];

export const WebTranslatorView: React.FC<WebTranslatorViewProps> = ({
  settings,
  onUpdateSettings,
  glossary,
  onRecordTranslations,
}) => {
  const [subTab, setSubTab] = useState<"extension" | "proxy">("extension");
  const [copiedCmd, setCopiedCmd] = useState<string>("");
  const [urlInput, setUrlInput] = useState<string>("");
  const [urlError, setUrlError] = useState<string>("");
  const [displayMode, setDisplayMode] = useState<WebTranslateDisplayMode>("replace");
  const [sourceLang, setSourceLang] = useState<SourceLang>("auto");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [iframeKey, setIframeKey] = useState<number>(1);
  const [isLoadingFrame, setIsLoadingFrame] = useState<boolean>(false);
  const [stats, setStats] = useState<LiveStats>(EMPTY_STATS);
  const [copiedProxyUrl, setCopiedProxyUrl] = useState<boolean>(false);

  const handleCopyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCmd(key);
      setTimeout(() => setCopiedCmd(""), 1800);
    } catch {
      // Ignore if clipboard unavailable
    }
  };

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const currentEntry = historyIdx >= 0 ? history[historyIdx] ?? null : null;

  const activeGlossaryPayload = useMemo(
    () =>
      glossary
        .filter((g) => g.mode === "all" || g.mode === "app" || g.mode === "manga")
        .slice(0, 40)
        .map((g) => ({ source: g.source, target: g.target })),
    [glossary]
  );

  const postConfigToIframe = useCallback(
    (
      nextDisplayMode: WebTranslateDisplayMode,
      nextStyleProfile: "vietphrase" | "google-smooth",
      nextSourceLang: SourceLang
    ) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      try {
        win.postMessage(
          {
            type: "vietlens:set-config",
            displayMode: nextDisplayMode,
            styleProfile: nextStyleProfile,
            sourceLang: nextSourceLang,
            glossary: activeGlossaryPayload,
          },
          window.location.origin
        );
      } catch {
        // Ignore if iframe is transitioning
      }
    },
    [activeGlossaryPayload]
  );

  // Sync live toolbar changes into the active proxied page without reloading
  useEffect(() => {
    if (!currentEntry) return;
    postConfigToIframe(displayMode, settings.styleProfile, sourceLang);
  }, [displayMode, settings.styleProfile, sourceLang, activeGlossaryPayload, currentEntry, postConfigToIframe]);

  const buildIframeSrc = useCallback(
    (rawTarget: string, isSample: boolean): { displayUrl: string; iframeSrc: string } => {
      const qs = new URLSearchParams();
      qs.set("displayMode", displayMode);
      qs.set("styleProfile", settings.styleProfile);
      qs.set("sourceLang", sourceLang);

      if (isSample) {
        const parsed = new URL(rawTarget, window.location.origin);
        const cleanDisplay = new URL(parsed.href);
        cleanDisplay.searchParams.delete("displayMode");
        cleanDisplay.searchParams.delete("styleProfile");
        cleanDisplay.searchParams.delete("sourceLang");

        parsed.searchParams.set("displayMode", displayMode);
        parsed.searchParams.set("styleProfile", settings.styleProfile);
        parsed.searchParams.set("sourceLang", sourceLang);
        return {
          displayUrl: cleanDisplay.pathname + cleanDisplay.search,
          iframeSrc: parsed.pathname + parsed.search,
        };
      }

      qs.set("url", rawTarget);
      return {
        displayUrl: rawTarget,
        iframeSrc: `/api/web-proxy?${qs.toString()}`,
      };
    },
    [displayMode, settings.styleProfile, sourceLang]
  );

  const navigateTo = useCallback(
    (rawTarget: string, isSample: boolean) => {
      setUrlError("");
      let target = rawTarget.trim();

      if (!isSample) {
        if (target.startsWith("/api/web-sample/")) {
          isSample = true;
        } else {
          const checked = validateProxyUrl(target);
          if (!checked.ok) {
            setUrlError(checked.error);
            return;
          }
          target = checked.url.href;
        }
      }

      const built = buildIframeSrc(target, isSample);
      const nextEntry: HistoryEntry = {
        displayUrl: built.displayUrl,
        iframeSrc: built.iframeSrc,
        isSample,
      };

      setHistory((prev) => [...prev.slice(0, historyIdx + 1), nextEntry]);
      setHistoryIdx((prev) => prev + 1);
      setUrlInput(isSample ? built.displayUrl : target);
      setIsLoadingFrame(true);
      setStats(EMPTY_STATS);
    },
    [buildIframeSrc, historyIdx]
  );

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw) {
      setUrlError("Vui lòng nhập đường dẫn trang web cần dịch.");
      return;
    }
    const isSample = raw.startsWith("/api/web-sample/");
    navigateTo(isSample ? raw : normalizeUserUrl(raw), isSample);
  };

  const handleGoBack = () => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    const entry = history[nextIdx];
    setHistoryIdx(nextIdx);
    setUrlInput(entry.displayUrl);
    setIsLoadingFrame(true);
    setStats(EMPTY_STATS);
  };

  const handleGoForward = () => {
    if (historyIdx >= history.length - 1) return;
    const nextIdx = historyIdx + 1;
    const entry = history[nextIdx];
    setHistoryIdx(nextIdx);
    setUrlInput(entry.displayUrl);
    setIsLoadingFrame(true);
    setStats(EMPTY_STATS);
  };

  const handleReload = () => {
    if (!currentEntry) return;
    setIsLoadingFrame(true);
    setStats(EMPTY_STATS);
    setIframeKey((k) => k + 1);
  };

  const handleRetranslatePage = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: "vietlens:retranslate" }, window.location.origin);
    } catch {
      // Ignore
    }
  };

  const handleCopyProxyLink = async () => {
    if (!currentEntry) return;
    const fullProxyUrl = `${window.location.origin}${currentEntry.iframeSrc}`;
    try {
      await navigator.clipboard.writeText(fullProxyUrl);
      setCopiedProxyUrl(true);
      setTimeout(() => setCopiedProxyUrl(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  // Listen to live messages from the injected DOM translator runtime inside the iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (iframeRef.current && ev.source !== iframeRef.current.contentWindow) return;
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "vietlens:ready") {
        setIsLoadingFrame(false);
        postConfigToIframe(displayMode, settings.styleProfile, sourceLang);
        if (typeof msg.url === "string" && msg.url) {
          let cleaned = msg.url;
          if (cleaned.startsWith("/api/web-sample/")) {
            try {
              const u = new URL(cleaned, window.location.origin);
              u.searchParams.delete("displayMode");
              u.searchParams.delete("styleProfile");
              u.searchParams.delete("sourceLang");
              cleaned = u.pathname + u.search;
            } catch {
              // Keep original
            }
          }
          setUrlInput(cleaned);
        }
      } else if (msg.type === "vietlens:stats") {
        setStats({
          translatedCount: Number(msg.translatedCount) || 0,
          totalTrackable: Number(msg.totalTrackable) || 0,
          cachedCount: Number(msg.cachedCount) || 0,
          cacheHits: Number(msg.cacheHits) || 0,
          pendingCount: Number(msg.pendingCount) || 0,
          isTranslating: Boolean(msg.isTranslating),
          pageTitle: typeof msg.pageTitle === "string" ? msg.pageTitle : "",
          lastError: typeof msg.lastError === "string" ? msg.lastError : "",
        });
      } else if (msg.type === "vietlens:navigating") {
        let nextDisplay = typeof msg.url === "string" ? msg.url : "";
        const nextProxy = typeof msg.proxyHref === "string" ? msg.proxyHref : "";
        if (nextDisplay.startsWith("/api/web-sample/")) {
          try {
            const u = new URL(nextDisplay, window.location.origin);
            u.searchParams.delete("displayMode");
            u.searchParams.delete("styleProfile");
            u.searchParams.delete("sourceLang");
            nextDisplay = u.pathname + u.search;
          } catch {
            // Keep original
          }
        }
        if (nextDisplay && nextProxy) {
          setIsLoadingFrame(true);
          setStats(EMPTY_STATS);
          setUrlInput(nextDisplay);
          setHistory((prev) => {
            const base = prev.slice(0, historyIdx + 1);
            const last = base[base.length - 1];
            if (last && last.iframeSrc === nextProxy) return base;
            return [
              ...base,
              {
                displayUrl: nextDisplay,
                iframeSrc: nextProxy,
                isSample: Boolean(msg.isSample),
              },
            ];
          });
          setHistoryIdx((prev) => prev + 1);
        }
      } else if (msg.type === "vietlens:translations" && Array.isArray(msg.items)) {
        const blocks: TextBlock[] = msg.items
          .filter(
            (it: unknown): it is { sourceText: string; translatedText: string } =>
              Boolean(it) &&
              typeof (it as { sourceText?: unknown }).sourceText === "string" &&
              typeof (it as { translatedText?: unknown }).translatedText === "string"
          )
          .slice(0, 20)
          .map((it: { sourceText: string; translatedText: string }, idx: number) => ({
            id: `web-${Date.now()}-${idx}`,
            sourceText: it.sourceText,
            translatedText: it.translatedText,
            detectedLang: sourceLang === "auto" ? "AUTO" : sourceLang.toUpperCase(),
            bbox: [0, 0, 0, 0],
            fromCache: false,
          }));
        if (blocks.length > 0) {
          onRecordTranslations(blocks, "app");
        }
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [displayMode, settings.styleProfile, sourceLang, historyIdx, onRecordTranslations, postConfigToIframe]);

  const fullProxyPreviewUrl = currentEntry
    ? `${window.location.origin}${currentEntry.iframeSrc}`
    : "";

  const currentServerOrigin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  return (
    <div className="space-y-4">
      {/* Sub-mode switcher: Real Chrome/Edge Extension (Recommended) vs Quick Web Preview */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center p-1 bg-slate-200/75 dark:bg-slate-800/90 rounded-lg"
          role="tablist"
          aria-label="Chọn cách dịch trang web"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "extension"}
            onClick={() => setSubTab("extension")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === "extension"
                ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <Puzzle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tiện ích Chrome / Edge</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "proxy"}
            onClick={() => setSubTab("proxy")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === "proxy"
                ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <Globe className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Thử nhanh trong khung web</span>
          </button>
        </div>

        <span className="text-xs text-slate-500 dark:text-slate-400">
          Thay thế Google Dịch trên mọi trang web (không bị Cloudflare chặn) + dịch ảnh truyện tranh
        </span>
      </div>

      {subTab === "extension" ? (
        <div className="space-y-4">
          {/* Hero Download Card */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-7">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
              <div className="space-y-2.5 max-w-2xl">
                <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  Tiện ích trình duyệt VietLens (Chrome / Edge / Cốc Cốc / Brave)
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Chạy thẳng trên trang web gốc trong trình duyệt của bạn để thay thế Google Dịch tự động:
                  dịch tiêu đề truyện, thẻ thể loại, danh sách truyện nhiều cột bằng văn phong{" "}
                  <strong className="text-slate-800 dark:text-slate-200">VietPhrase / Tự nhiên</strong>, đồng thời
                  gắn bản dịch trực tiếp lên từng trang ảnh truyện tranh (Manga / Manhua) mà không bị lệch khi cuộn.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <a
                  href="/api/extension/download"
                  download="VietLens-Chrome-Extension.zip"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Tải gói Extension (.zip)</span>
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setSubTab("proxy");
                    navigateTo("/api/web-sample/manga-list", true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <LayoutGrid className="w-4 h-4" aria-hidden="true" />
                  <span>Xem thử dịch danh sách</span>
                </button>
              </div>
            </div>

            {/* 2 Core Capabilities */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6 pt-6 border-t border-slate-200 dark:border-slate-800">
              <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    <span>1. Thay thế Google Dịch trên mọi trang web</span>
                  </div>
                  <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300">
                    Alt+T
                  </kbd>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Dịch trực tiếp tiêu đề truyện, tên tác giả, tag và mô tả ngay trong thẻ chữ thật. Hỗ trợ tick{" "}
                  <strong>Tự động dịch trang web này mỗi lần mở</strong>, chuyển nhanh <em>Thay chữ gốc / Song ngữ / Xem gốc</em>{" "}
                  và dùng từ điển riêng để giữ chuẩn tên riêng.
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <ImageIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    <span>2. Dịch chữ trực tiếp trong ảnh truyện tranh</span>
                  </div>
                  <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300">
                    Alt+M
                  </kbd>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Rê chuột vào bất kỳ trang manga/manhua nào bấm <strong>Dịch ảnh</strong> (hoặc chuột phải →{" "}
                  <em>VietLens: Dịch chữ trong ảnh này</em>, hoặc bật tự dịch từng trang khi cuộn). Tiện ích lấy ảnh trực tiếp
                  bằng phiên trình duyệt nên không bị lỗi CORS hay Cloudflare, ô thoại bám chặt theo ảnh khi lăn chuột.
                </p>
              </div>
            </div>
          </section>

          {/* 3-Step Installation Guide */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-4">
              Cài đặt trong 30 giây (chỉ làm 1 lần duy nhất)
            </h3>

            <ol className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <li className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  Bước 1 · Giải nén
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Bấm <strong>Tải gói Extension (.zip)</strong> ở trên rồi giải nén ra thành thư mục{" "}
                  <code className="font-mono text-[11px] px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                    VietLensExtension
                  </code>{" "}
                  (hoặc dùng luôn thư mục có sẵn trong mã nguồn dự án).
                </p>
              </li>

              <li className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  Bước 2 · Nạp vào trình duyệt
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Mở trang quản lý tiện ích, bật <strong>Chế độ nhà phát triển (Developer mode)</strong>, rồi bấm{" "}
                  <strong>Tải tiện ích đã giải nén (Load unpacked)</strong> và chọn thư mục vừa giải nén.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => handleCopyText("chrome://extensions", "chrome")}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-blue-400 cursor-pointer"
                  >
                    {copiedCmd === "chrome" ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    <span>chrome://extensions</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyText("edge://extensions", "edge")}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-blue-400 cursor-pointer"
                  >
                    {copiedCmd === "edge" ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    <span>edge://extensions</span>
                  </button>
                </div>
              </li>

              <li className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  Bước 3 · Bật máy chủ &amp; dùng
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Mỗi khi cần dịch, chạy <code className="font-mono text-[11px] px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800">Start-VietLens-Web.bat</code>{" "}
                  (mặc định <code className="font-mono text-[11px]">http://localhost:3000</code>), hoặc dán địa chỉ máy chủ dưới đây vào mục cài đặt trong popup tiện ích:
                </p>
                <button
                  type="button"
                  onClick={() => handleCopyText(currentServerOrigin, "origin")}
                  className="inline-flex items-center gap-1.5 max-w-full px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-blue-400 cursor-pointer"
                >
                  {copiedCmd === "origin" ? <Check className="w-3 h-3 shrink-0 text-emerald-500" /> : <Copy className="w-3 h-3 shrink-0" />}
                  <span className="truncate">{currentServerOrigin}</span>
                </button>
              </li>
            </ol>
          </section>
        </div>
      ) : (
        <>
          {/* Top Browser Address Bar + Translation Controls */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <form
          onSubmit={handleSubmitUrl}
          className="p-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2"
        >
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleGoBack}
              disabled={historyIdx <= 0}
              aria-label="Quay lại trang trước"
              className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleGoForward}
              disabled={historyIdx < 0 || historyIdx >= history.length - 1}
              aria-label="Tiến tới trang sau"
              className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleReload}
              disabled={!currentEntry}
              aria-label="Tải lại trang"
              className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <RotateCw className={`w-4 h-4 ${isLoadingFrame ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="relative flex-1 min-w-[220px]">
            <Globe
              className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (urlError) setUrlError("");
              }}
              placeholder="Nhập địa chỉ web cần dịch trực tiếp (ví dụ: syosetu.com, zh.wikipedia.org...)"
              aria-label="Địa chỉ trang web cần dịch"
              className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 font-mono"
            />
          </div>

          <button
            type="submit"
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Mở &amp; Dịch
          </button>

          {currentEntry && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyProxyLink}
                title="Sao chép đường dẫn localhost đã gắn dịch"
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                {copiedProxyUrl ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Đã chép link</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Chép link proxy</span>
                  </>
                )}
              </button>
              <a
                href={currentEntry.iframeSrc}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Mở tab riêng</span>
              </a>
            </div>
          )}
        </form>

        {urlError && (
          <div className="px-4 py-2 text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900/50">
            {urlError}
          </div>
        )}

        {/* Secondary Live Reading Controls */}
        <div className="px-3 py-2.5 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Display mode toggle */}
            <div
              className="inline-flex items-center p-0.5 bg-slate-200/75 dark:bg-slate-800 rounded-lg"
              role="radiogroup"
              aria-label="Chế độ hiển thị bản dịch trên trang web"
            >
              {DISPLAY_MODE_OPTIONS.map((opt) => {
                const active = displayMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setDisplayMode(opt.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Source language selector */}
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
              <span className="hidden sm:inline">Ngôn ngữ:</span>
              <select
                value={sourceLang}
                onChange={(e) => setSourceLang(e.target.value as SourceLang)}
                aria-label="Chọn ngôn ngữ gốc của trang web"
                className="px-2 py-1 text-xs font-medium rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500 cursor-pointer"
              >
                {SOURCE_LANG_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            {/* Translation style toggle */}
            <div
              className="inline-flex items-center p-0.5 bg-slate-200/75 dark:bg-slate-800 rounded-lg"
              role="radiogroup"
              aria-label="Phong cách dịch"
            >
              <button
                type="button"
                role="radio"
                aria-checked={settings.styleProfile === "vietphrase"}
                onClick={() => onUpdateSettings({ styleProfile: "vietphrase" })}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.styleProfile === "vietphrase"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                VietPhrase
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={settings.styleProfile === "google-smooth"}
                onClick={() => onUpdateSettings({ styleProfile: "google-smooth" })}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.styleProfile === "google-smooth"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                Tự nhiên
              </button>
            </div>

            {currentEntry && (
              <button
                type="button"
                onClick={handleRetranslatePage}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Dịch lại</span>
              </button>
            )}
          </div>

          {/* Quiet unboxed translation progress */}
          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 min-w-0">
            {currentEntry ? (
              <>
                {(isLoadingFrame || stats.isTranslating) && (
                  <span className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 font-medium whitespace-nowrap">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{isLoadingFrame ? "Đang tải trang..." : "Đang dịch chữ hiển thị..."}</span>
                  </span>
                )}
                {stats.totalTrackable > 0 && (
                  <span className="whitespace-nowrap">
                    Đã dịch <strong className="text-slate-800 dark:text-slate-200">{stats.translatedCount}</strong>
                    /{stats.totalTrackable} đoạn
                    {stats.cachedCount > 0 ? ` · Nhớ tạm ${stats.cachedCount}` : ""}
                  </span>
                )}
                {stats.lastError && (
                  <span className="text-amber-700 dark:text-amber-400 truncate max-w-[260px]" title={stats.lastError}>
                    {stats.lastError}
                  </span>
                )}
              </>
            ) : (
              <span className="whitespace-nowrap">
                Chèn thẳng bản dịch vào văn bản trang web · Từ điển đang dùng: {activeGlossaryPayload.length} mục
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Main Viewport: Either Quick Start Picker or Live Proxied Webpage */}
      {!currentEntry ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          <div className="max-w-3xl space-y-6">
            <div className="space-y-2">
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Dịch trực tiếp nội dung trang web (giữ nguyên bố cục &amp; ảnh bìa)
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Khác với chụp màn hình OCR, chế độ này tải mã nguồn trang web qua máy chủ trung gian cục bộ (
                <code className="font-mono text-xs px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded text-slate-700 dark:text-slate-300">
                  localhost/api/web-proxy?url=...
                </code>
                ) và thay thế trực tiếp chữ ngoại ngữ ngay bên trong từng thẻ văn bản. Nhờ đó, các trang danh sách truyện
                nhiều cột, ảnh bìa xếp sát nhau hay chương chữ dài giữ đúng phông chữ, cỡ chữ, cuộn mượt theo con lăn chuột
                và tự nhớ tạm khi cuộn lên lại.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {QUICK_LAUNCH_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.target, item.isSample)}
                  className="text-left p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-blue-400 dark:hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-blue-950/20 transition-colors cursor-pointer group"
                >
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 text-blue-600 dark:text-blue-400 group-hover:border-blue-300 dark:group-hover:border-blue-600">
                      {item.icon === "grid" ? (
                        <LayoutGrid className="w-4 h-4" />
                      ) : item.icon === "book" ? (
                        <BookOpen className="w-4 h-4" />
                      ) : (
                        <Globe className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400">
                        {item.title}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        {item.subtitle}
                      </p>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                Bấm vào bất kỳ liên kết hoặc chương nào trong trang đang mở để tiếp tục dịch liền mạch.
              </span>
              <span>Lưu ý: Trang bật Cloudflare chặn bot hoặc yêu cầu đăng nhập riêng nên dùng mục Dịch màn hình.</span>
            </div>
          </div>
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          {/* Quiet proxied localhost URL reference bar */}
          <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0 flex items-center gap-2">
              <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">
                {stats.pageTitle || currentEntry.displayUrl}
              </span>
              <span className="text-slate-300 dark:text-slate-700 hidden md:inline">·</span>
              <span
                className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate hidden md:inline"
                title={fullProxyPreviewUrl}
              >
                {fullProxyPreviewUrl}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setHistory([]);
                setHistoryIdx(-1);
                setUrlInput("");
                setStats(EMPTY_STATS);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Đóng trang
            </button>
          </div>

          <div className="relative w-full h-[calc(100vh-248px)] min-h-[540px] bg-white">
            <iframe
              key={`${iframeKey}-${currentEntry.iframeSrc}`}
              ref={iframeRef}
              src={currentEntry.iframeSrc}
              title={stats.pageTitle || "Trang web đang dịch trực tiếp"}
              referrerPolicy="no-referrer"
              onLoad={() => setIsLoadingFrame(false)}
              className="w-full h-full border-0 bg-white"
            />
          </div>
        </section>
      )}
        </>
      )}
    </div>
  );
};
