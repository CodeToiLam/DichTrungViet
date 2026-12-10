import React, { useMemo, useState } from "react";
import { Download, Plus, Search, Trash2 } from "lucide-react";
import type { CacheEntry, ContentMode, GlossaryItem } from "../types/translator";

interface MemoryGlossaryViewProps {
  cache: CacheEntry[];
  onDeleteCacheEntry: (key: string) => void;
  onClearCache: () => void;
  glossary: GlossaryItem[];
  onAddGlossaryItem: (
    source: string,
    target: string,
    mode: ContentMode | "all",
    note?: string
  ) => void;
  onDeleteGlossaryItem: (id: string) => void;
}

const MODE_LABELS: Record<ContentMode | "all", string> = {
  all: "Tất cả",
  game: "Game",
  manga: "Truyện",
  app: "Ứng dụng",
};

export const MemoryGlossaryView: React.FC<MemoryGlossaryViewProps> = ({
  cache,
  onDeleteCacheEntry,
  onClearCache,
  glossary,
  onAddGlossaryItem,
  onDeleteGlossaryItem,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<"history" | "glossary">("history");
  const [searchQuery, setSearchQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<ContentMode | "all">("all");

  const [newSource, setNewSource] = useState("");
  const [newTarget, setNewTarget] = useState("");
  const [newMode, setNewMode] = useState<ContentMode | "all">("all");
  const [formError, setFormError] = useState<string | null>(null);

  const filteredCache = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cache.filter((entry) => {
      if (modeFilter !== "all" && entry.mode !== modeFilter) return false;
      if (!q) return true;
      return (
        entry.sourceText.toLowerCase().includes(q) ||
        entry.translatedText.toLowerCase().includes(q)
      );
    });
  }, [cache, modeFilter, searchQuery]);

  const handleAddGlossary = (e: React.FormEvent) => {
    e.preventDefault();
    const s = newSource.trim();
    const t = newTarget.trim();
    if (!s || !t) {
      setFormError("Vui lòng nhập cả từ gốc và nghĩa tiếng Việt.");
      return;
    }
    setFormError(null);
    onAddGlossaryItem(s, t, newMode);
    setNewSource("");
    setNewTarget("");
  };

  const handleExportJson = () => {
    const payload = JSON.stringify({ cache, glossary }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vietlens-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Simple Segmented Switch + Export */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "history"}
            onClick={() => setActiveSubTab("history")}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === "history"
                ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            }`}
          >
            Đã dịch ({cache.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "glossary"}
            onClick={() => setActiveSubTab("glossary")}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === "glossary"
                ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            }`}
          >
            Từ điển riêng ({glossary.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sao lưu JSON</span>
          </button>
          {activeSubTab === "history" && (
            <button
              type="button"
              onClick={onClearCache}
              disabled={cache.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-200 dark:hover:border-red-900/60 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Xóa lịch sử</span>
            </button>
          )}
        </div>
      </div>

      {activeSubTab === "history" ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search
                className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="cache-search-input" className="sr-only">
                Tìm câu đã dịch
              </label>
              <input
                id="cache-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm câu gốc hoặc bản dịch..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(["all", "game", "manga", "app"] as Array<ContentMode | "all">).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModeFilter(m)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    modeFilter === m
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  {MODE_LABELS[m]}
                </button>
              ))}
            </div>
          </div>

          {filteredCache.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Chưa có câu nào khớp tìm kiếm
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Các câu bạn dịch sẽ tự động lưu tại đây để lần sau hiện ngay lập tức.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-800/40">
                    <th className="py-2.5 px-4">Câu gốc</th>
                    <th className="py-2.5 px-4">Tiếng Việt</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Loại</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Xóa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {filteredCache.map((entry) => (
                    <tr
                      key={entry.key}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400 max-w-[280px] break-words">
                        {entry.sourceText}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 max-w-[340px] break-words">
                        {entry.translatedText}
                      </td>
                      <td className="py-3 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {entry.detectedLang} · {MODE_LABELS[entry.mode]}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onDeleteCacheEntry(entry.key)}
                          aria-label={`Xóa bản dịch '${entry.sourceText.slice(0, 24)}'`}
                          className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <form
            onSubmit={handleAddGlossary}
            className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 space-y-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label
                  htmlFor="gloss-source"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Từ gốc
                </label>
                <input
                  id="gloss-source"
                  type="text"
                  value={newSource}
                  onChange={(e) => setNewSource(e.target.value)}
                  placeholder="VD: 魔教 hoặc HP"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="md:col-span-4">
                <label
                  htmlFor="gloss-target"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Dịch cố định thành
                </label>
                <input
                  id="gloss-target"
                  type="text"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  placeholder="VD: Ma Giáo hoặc Sinh lực"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="gloss-mode"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Áp dụng
                </label>
                <select
                  id="gloss-mode"
                  value={newMode}
                  onChange={(e) => setNewMode(e.target.value as ContentMode | "all")}
                  className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="all">Tất cả</option>
                  <option value="game">Game</option>
                  <option value="manga">Truyện</option>
                  <option value="app">Ứng dụng</option>
                </select>
              </div>

              <div className="md:col-span-2">
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Thêm từ</span>
                </button>
              </div>
            </div>

            {formError && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400 font-medium">
                {formError}
              </p>
            )}
          </form>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse" data-testid="glossary-table">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-800/40">
                  <th className="py-2.5 px-4">Từ gốc</th>
                  <th className="py-2.5 px-4">Nghĩa cố định</th>
                  <th className="py-2.5 px-4">Áp dụng</th>
                  <th className="py-2.5 px-4 text-right">Xóa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {glossary.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono text-slate-800 dark:text-slate-200">
                      {item.source}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                      {item.target}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {MODE_LABELS[item.mode]}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onDeleteGlossaryItem(item.id)}
                        aria-label={`Xóa từ '${item.source}'`}
                        className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
