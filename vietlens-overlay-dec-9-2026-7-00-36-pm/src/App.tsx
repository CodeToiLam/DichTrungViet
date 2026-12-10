import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BookMarked,
  Code2,
  Globe,
  Laptop,
  Menu,
  Monitor,
  MonitorOff,
  Moon,
  ScanText,
  Sun,
  X,
} from "lucide-react";
import { BlueprintBuilderView } from "./components/BlueprintBuilderView";
import { MemoryGlossaryView } from "./components/MemoryGlossaryView";
import { OverlayStudio } from "./components/OverlayStudio";
import { WebTranslatorView } from "./components/WebTranslatorView";
import type {
  CacheEntry,
  ContentMode,
  GlossaryItem,
  OverlaySettings,
  TextBlock,
  ThemeMode,
  WorkspaceTab,
} from "./types/translator";
import { buildCacheKey } from "./utils/overlayEngine";
import {
  loadCompletedPhases,
  loadGlossary,
  loadOverlaySettings,
  loadThemeMode,
  loadTranslationCache,
  saveCompletedPhases,
  saveGlossary,
  saveOverlaySettings,
  saveThemeMode,
  saveTranslationCache,
} from "./utils/storage";

const PRIMARY_NAV: Array<{
  id: WorkspaceTab;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "studio",
    label: "Dịch màn hình",
    breadcrumb: "Dịch màn hình",
    icon: ScanText,
  },
  {
    id: "web-reader",
    label: "Dịch trang web",
    breadcrumb: "Dịch trang web",
    icon: Globe,
  },
  {
    id: "memory",
    label: "Lịch sử & Từ điển",
    breadcrumb: "Lịch sử & Từ điển",
    icon: BookMarked,
  },
];

const DEV_NAV_ITEM: {
  id: WorkspaceTab;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
} = {
  id: "blueprint",
  label: "Mã nguồn tự build",
  breadcrumb: "Mã nguồn tự build",
  icon: Code2,
};

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "system", label: "Hệ thống", icon: Laptop },
  { id: "light", label: "Sáng", icon: Sun },
  { id: "dark", label: "Tối", icon: Moon },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("studio");
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [settings, setSettings] = useState<OverlaySettings>(() => loadOverlaySettings());
  const [cache, setCache] = useState<CacheEntry[]>(() => loadTranslationCache());
  const [glossary, setGlossary] = useState<GlossaryItem[]>(() => loadGlossary());
  const [completedPhases, setCompletedPhases] = useState<string[]>(() => loadCompletedPhases());
  const [isScreenActive, setIsScreenActive] = useState<boolean>(false);

  const screenActionRef = useRef<(() => void) | null>(null);

  // Sync themeMode with <html class="dark"> and listen to OS changes when set to "system"
  useEffect(() => {
    saveThemeMode(themeMode);
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");

    const applyTheme = () => {
      const isDark = themeMode === "dark" || (themeMode === "system" && media.matches);
      root.classList.toggle("dark", isDark);
    };

    applyTheme();
    if (themeMode !== "system") return;

    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [themeMode]);

  useEffect(() => {
    saveOverlaySettings(settings);
  }, [settings]);

  useEffect(() => {
    saveTranslationCache(cache);
  }, [cache]);

  useEffect(() => {
    saveGlossary(glossary);
  }, [glossary]);

  useEffect(() => {
    saveCompletedPhases(completedPhases);
  }, [completedPhases]);

  const handleUpdateSettings = useCallback((patch: Partial<OverlaySettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleRecordTranslations = useCallback((blocks: TextBlock[], mode: ContentMode) => {
    if (blocks.length === 0) return;
    setCache((prev) => {
      const next = [...prev];
      const now = Date.now();
      for (const block of blocks) {
        const key = buildCacheKey(block.sourceText, mode);
        const existingIdx = next.findIndex((e) => e.key === key);
        if (existingIdx >= 0) {
          next[existingIdx] = {
            ...next[existingIdx],
            translatedText: block.translatedText,
            hits: next[existingIdx].hits + 1,
            updatedAt: now,
          };
        } else {
          next.unshift({
            key,
            sourceText: block.sourceText,
            translatedText: block.translatedText,
            detectedLang: block.detectedLang,
            mode,
            hits: 1,
            updatedAt: now,
          });
        }
      }
      return next;
    });
  }, []);

  const handleDeleteCacheEntry = useCallback((key: string) => {
    setCache((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const handleClearCache = useCallback(() => {
    setCache([]);
  }, []);

  const handleAddGlossaryItem = useCallback(
    (source: string, target: string, mode: ContentMode | "all", note?: string) => {
      const cleanSource = source.trim();
      const cleanTarget = target.trim();
      if (!cleanSource || !cleanTarget) return;
      setGlossary((prev) => [
        {
          id: `gloss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          source: cleanSource,
          target: cleanTarget,
          mode,
          note,
        },
        ...prev,
      ]);
    },
    []
  );

  const handleDeleteGlossaryItem = useCallback((id: string) => {
    setGlossary((prev) => prev.filter((g) => g.id !== id));
  }, []);

  const handleTogglePhase = useCallback((phaseId: string) => {
    setCompletedPhases((prev) =>
      prev.includes(phaseId) ? prev.filter((id) => id !== phaseId) : [...prev, phaseId]
    );
  }, []);

  const registerScreenTrigger = useCallback((fn: () => void) => {
    screenActionRef.current = fn;
  }, []);

  const allNavItems = [...PRIMARY_NAV, DEV_NAV_ITEM];
  const currentNav = allNavItems.find((n) => n.id === activeTab) ?? PRIMARY_NAV[0];

  const handleHeaderPrimaryClick = () => {
    if (activeTab === "studio") {
      screenActionRef.current?.();
    } else {
      setActiveTab("studio");
    }
  };

  const renderThemeSwitcher = () => (
    <div className="space-y-2">
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Giao diện</p>
      <div
        className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg"
        role="radiogroup"
        aria-label="Chọn giao diện sáng, tối hoặc theo hệ thống"
      >
        {THEME_OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const active = themeMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setThemeMode(opt.id)}
              className={`flex flex-col items-center justify-center gap-1 py-1.5 px-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 flex transition-colors">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[236px] shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <a
            href="#studio"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab("studio");
            }}
            className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            VietLens
          </a>
        </div>

        <nav className="flex-1 p-3 flex flex-col justify-between" aria-label="Điều hướng">
          <div className="space-y-1">
            {PRIMARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400"
                      : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}

            <div className="pt-3 mt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setActiveTab(DEV_NAV_ITEM.id)}
                aria-current={activeTab === DEV_NAV_ITEM.id ? "page" : undefined}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === DEV_NAV_ITEM.id
                    ? "bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400"
                    : "text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                <Code2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{DEV_NAV_ITEM.label}</span>
              </button>
            </div>
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            {renderThemeSwitcher()}

            <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span>Khoanh vùng</span>
                <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-700 dark:text-slate-300">
                  Alt+Q
                </kbd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>Giữ xem gốc</span>
                <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-700 dark:text-slate-300">
                  Space
                </kbd>
              </div>
            </div>
          </div>
        </nav>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <button
            type="button"
            aria-label="Đóng menu"
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 bg-slate-950/50"
          />
          <div className="relative w-64 max-w-[82vw] bg-white dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between z-10">
            <div>
              <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
                <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  VietLens
                </span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Đóng menu"
                  className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="p-3 space-y-1" aria-label="Điều hướng di động">
                {allNavItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                        active
                          ? "bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400"
                          : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="p-4 border-t border-slate-200 dark:border-slate-800">
              {renderThemeSwitcher()}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar: Clean Breadcrumb on left, 1 primary CTA on right */}
        <header className="h-14 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Mở menu điều hướng"
              className="lg:hidden p-2 -ml-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-semibold text-slate-900 dark:text-slate-100 lg:hidden whitespace-nowrap">
                VietLens
              </span>
              <span className="text-slate-400 dark:text-slate-500 hidden lg:inline whitespace-nowrap">
                VietLens
              </span>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentNav.breadcrumb}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleHeaderPrimaryClick}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === "studio" && isScreenActive
                  ? "bg-red-600 text-white hover:bg-red-700"
                  : activeTab === "studio"
                  ? "bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-500"
                  : "bg-blue-600 text-white hover:bg-blue-700"
              }`}
            >
              {activeTab === "studio" ? (
                isScreenActive ? (
                  <>
                    <MonitorOff className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Dừng chia sẻ</span>
                  </>
                ) : (
                  <>
                    <Monitor className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      Chia sẻ màn hình
                    </span>
                  </>
                )
              ) : (
                <>
                  <ScanText className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Về màn hình dịch</span>
                </>
              )}
            </button>
          </div>
        </header>

        {/* Active Workspace Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === "studio" && (
            <OverlayStudio
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              cache={cache}
              onRecordTranslations={handleRecordTranslations}
              glossary={glossary}
              onAddGlossaryTerm={(source, target, mode) =>
                handleAddGlossaryItem(source, target, mode, "Lưu từ màn hình dịch")
              }
              onScreenStateChange={setIsScreenActive}
              registerScreenTrigger={registerScreenTrigger}
            />
          )}

          {activeTab === "web-reader" && (
            <WebTranslatorView
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              glossary={glossary}
              onRecordTranslations={handleRecordTranslations}
            />
          )}

          {activeTab === "memory" && (
            <MemoryGlossaryView
              cache={cache}
              onDeleteCacheEntry={handleDeleteCacheEntry}
              onClearCache={handleClearCache}
              glossary={glossary}
              onAddGlossaryItem={handleAddGlossaryItem}
              onDeleteGlossaryItem={handleDeleteGlossaryItem}
            />
          )}

          {activeTab === "blueprint" && (
            <BlueprintBuilderView
              completedPhases={completedPhases}
              onTogglePhase={handleTogglePhase}
            />
          )}
        </main>
      </div>
    </div>
  );
}
