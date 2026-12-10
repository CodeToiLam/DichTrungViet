import React, { useMemo, useState } from "react";
import { Check, Copy, FolderTree } from "lucide-react";
import {
  getBlueprintForSelection,
  REFERENCE_REPOS,
  ROADMAP_PHASES,
  TECH_STACK_MATRIX,
} from "../data/blueprintTemplates";
import type { ContentMode, PlatformTarget } from "../types/translator";

interface BlueprintBuilderViewProps {
  completedPhases: string[];
  onTogglePhase: (phaseId: string) => void;
}

const PLATFORM_OPTIONS: Array<{ id: PlatformTarget; label: string; sub: string }> = [
  { id: "csharp-wpf", label: "C# (.NET 8 + WPF)", sub: "Windows · Cân bằng nhất" },
  { id: "rust-egui", label: "Rust (egui + Win32)", sub: "Windows · Siêu nhẹ RAM" },
  { id: "android-kotlin", label: "Kotlin (Android)", sub: "Điện thoại · Không cần Root" },
];

const CONTENT_OPTIONS: Array<{ id: ContentMode; label: string }> = [
  { id: "game", label: "Game" },
  { id: "manga", label: "Truyện tranh" },
  { id: "app", label: "Web / Ứng dụng" },
];

export const BlueprintBuilderView: React.FC<BlueprintBuilderViewProps> = ({
  completedPhases,
  onTogglePhase,
}) => {
  const [platform, setPlatform] = useState<PlatformTarget>("csharp-wpf");
  const [content, setContent] = useState<ContentMode>("game");
  const [activeFileIndex, setActiveFileIndex] = useState<number>(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const blueprint = useMemo(
    () => getBlueprintForSelection(platform, content),
    [platform, content]
  );

  const safeFileIdx = Math.min(activeFileIndex, blueprint.files.length - 1);
  const activeFile = blueprint.files[safeFileIdx];

  const handleSelectPlatform = (next: PlatformTarget) => {
    setPlatform(next);
    setActiveFileIndex(0);
  };

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const progressPct = Math.round((completedPhases.length / ROADMAP_PHASES.length) * 100);

  return (
    <div className="space-y-5">
      {/* Platform & Content Picker */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Bộ mã nguồn khởi tạo app Windows / Android
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Chọn nền tảng để xem cấu trúc thư mục và đoạn mã mẫu (xuyên chuột, chống lag, che nền chữ gốc).
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-7">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">Nền tảng</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Chọn nền tảng">
              {PLATFORM_OPTIONS.map((opt) => {
                const selected = platform === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => handleSelectPlatform(opt.id)}
                    className={`text-left px-3.5 py-2.5 rounded-lg border transition-colors cursor-pointer ${
                      selected
                        ? "border-blue-600 bg-blue-50/70 dark:bg-blue-500/15 text-slate-900 dark:text-slate-100"
                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    }`}
                  >
                    <p className="text-xs font-semibold">{opt.label}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{opt.sub}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-5">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">Ưu tiên dịch</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Chọn nội dung dịch">
              {CONTENT_OPTIONS.map((opt) => {
                const selected = content === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setContent(opt.id)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      selected
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
              {blueprint.recommendedFor} ·{" "}
              <span className="font-mono text-slate-700 dark:text-slate-300">{blueprint.ramBudget}</span>
            </p>
          </div>
        </div>
      </section>

      {/* Folder Tree + Code Viewer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <section className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderTree className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Cấu trúc thư mục
              </h3>
            </div>
            <button
              type="button"
              onClick={() => handleCopy("tree", blueprint.folderTree)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === "tree" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>Đã chép</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sao chép</span>
                </>
              )}
            </button>
          </div>

          <div className="p-4 bg-slate-950 text-slate-100 flex-1 overflow-x-auto">
            <pre
              data-testid="blueprint-folder-tree"
              className="text-xs leading-relaxed font-mono whitespace-pre"
            >
              {blueprint.folderTree}
            </pre>
          </div>
        </section>

        <section className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 overflow-x-auto" role="tablist" aria-label="Tệp mã nguồn">
              {blueprint.files.map((file, idx) => {
                const shortName = file.filename.split("/").pop() ?? file.filename;
                return (
                  <button
                    key={file.filename}
                    type="button"
                    role="tab"
                    aria-selected={idx === safeFileIdx}
                    title={file.filename}
                    onClick={() => setActiveFileIndex(idx)}
                    className={`px-2.5 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      idx === safeFileIdx
                        ? "bg-slate-900 dark:bg-blue-600 text-white"
                        : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
                    }`}
                  >
                    {shortName}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => handleCopy(activeFile.filename, activeFile.code)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedKey === activeFile.filename ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>Đã chép</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sao chép mã</span>
                </>
              )}
            </button>
          </div>

          <div className="px-4 py-2 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-mono text-slate-800 dark:text-slate-200 mr-2">{activeFile.filename}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 mr-2">·</span>
            <span>{activeFile.summary}</span>
          </div>

          <div className="p-4 bg-slate-950 text-slate-100 flex-1 overflow-x-auto">
            <pre className="text-xs leading-relaxed font-mono whitespace-pre">
              <code>{activeFile.code}</code>
            </pre>
          </div>
        </section>
      </div>

      {/* 4-Phase Checklist */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Lộ trình 4 bước triển khai
          </h3>
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 font-mono tabular-nums">
            {completedPhases.length}/{ROADMAP_PHASES.length} ({progressPct}%)
          </span>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {ROADMAP_PHASES.map((item) => {
            const checked = completedPhases.includes(item.id);
            return (
              <label
                key={item.id}
                className="flex items-start gap-3 px-5 py-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onTogglePhase(item.id)}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    <span className="text-blue-600 dark:text-blue-400 mr-2">{item.phase}</span>
                    <span className={checked ? "line-through text-slate-400 dark:text-slate-500" : ""}>
                      {item.title}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                    {item.detail}
                  </p>
                </div>
              </label>
            );
          })}
        </div>
      </section>

      {/* Tech Stack Matrix & Reference Repos */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              So sánh công nghệ
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-800/40">
                  <th className="py-2.5 px-4 font-semibold">Tiêu chí</th>
                  <th className="py-2.5 px-3 font-semibold">C# (.NET 8)</th>
                  <th className="py-2.5 px-3 font-semibold">Rust</th>
                  <th className="py-2.5 px-3 font-semibold">Python</th>
                  <th className="py-2.5 px-4 font-semibold">Android</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {TECH_STACK_MATRIX.map((row) => (
                  <tr key={row.criterion} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.criterion}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{row.csharp}</td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{row.rust}</td>
                    <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400">{row.python}</td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{row.android}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Dự án mã nguồn mở tham khảo
            </h3>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {REFERENCE_REPOS.map((repo) => (
              <div key={repo.name} className="px-5 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {repo.name}{" "}
                    <span className="font-normal text-slate-500 dark:text-slate-400">
                      · {repo.author}
                    </span>
                  </p>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {repo.stack}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  {repo.lesson}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
