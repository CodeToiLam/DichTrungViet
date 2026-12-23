import React, { useState } from "react";
import { Layers, Sparkles, Palette, BookOpen } from "lucide-react";
import manhuaPanelImg from "../assets/images/manhua_demo_panel_1796890171849.jpg";

interface DemoBubble {
  id: string;
  type: "dialogue" | "narration" | "sfx";
  sourceText: string;
  oldText: string;
  v2Text: string;
  oldBox: { top: number; left: number; width: number; height: number };
  v2Box: { top: number; left: number; width: number; height: number };
  v2Bg: string;
  v2Fg: string;
  isDark: boolean;
}

const PAGE_1_BUBBLES: DemoBubble[] = [
  {
    id: "p1-b1",
    type: "dialogue",
    sourceText: "林风师兄，此地灵气异常！",
    oldText: "Anh Lâm Phong, nơi này khí linh lạ l...",
    v2Text: "Lâm Phong sư huynh, linh khí nơi này rất bất thường!",
    oldBox: { top: 4.5, left: 6.5, width: 14, height: 22 },
    v2Box: { top: 6.2, left: 5.5, width: 31, height: 11.5 },
    v2Bg: "rgb(250, 248, 242)",
    v2Fg: "#111827",
    isDark: false
  },
  {
    id: "p1-b2",
    type: "narration",
    sourceText: "青云宗禁地 · 深夜",
    oldText: "Cấm địa Thanh Vân Tông · Đêm...",
    v2Text: "Cấm địa Thanh Vân Tông — Đêm khuya",
    oldBox: { top: 37.5, left: 54, width: 38, height: 6.5 },
    v2Box: { top: 39.2, left: 53, width: 41, height: 6.8 },
    v2Bg: "rgb(19, 25, 38)",
    v2Fg: "#f8fafc",
    isDark: true
  },
  {
    id: "p1-sfx1",
    type: "sfx",
    sourceText: "轰隆隆！！",
    oldText: "UỲNH UỲNH UỲNH!!",
    v2Text: "UỲNH!!",
    oldBox: { top: 24, left: 72, width: 22, height: 7.5 },
    v2Box: { top: 25, left: 74, width: 20, height: 6.5 },
    v2Bg: "rgb(255, 255, 255)",
    v2Fg: "#1e293b",
    isDark: false
  },
  {
    id: "p1-b3",
    type: "dialogue",
    sourceText: "苏清师妹，拿好传音玉简，莫要离开护阵。",
    oldText: "Em Tô Thanh cầm ngọc đi đừng rời khỏi...",
    v2Text: "Tô Thanh sư muội, giữ kỹ truyền âm ngọc giản, chớ rời hộ trận.",
    oldBox: { top: 53.5, left: 6.5, width: 15.5, height: 24 },
    v2Box: { top: 55.2, left: 5.5, width: 37, height: 13.5 },
    v2Bg: "rgb(252, 251, 248)",
    v2Fg: "#111827",
    isDark: false
  },
  {
    id: "p1-sfx2",
    type: "sfx",
    sourceText: "嗡——",
    oldText: "AHHHHH ÔNG ÔNG...",
    v2Text: "VÙ——",
    oldBox: { top: 75, left: 32, width: 21, height: 6 },
    v2Box: { top: 75.5, left: 33, width: 15, height: 5.5 },
    v2Bg: "rgb(250, 248, 242)",
    v2Fg: "#0f172a",
    isDark: false
  }
];

const PAGE_2_BUBBLES: DemoBubble[] = [
  {
    id: "p2-b1",
    type: "dialogue",
    sourceText: "师兄，玉简亮了！宗门长老有消息！",
    oldText: "Anh trai, miếng ngọc sáng rồi! Ông già môn phái nhắn tin!",
    v2Text: "Sư huynh, ngọc giản phát sáng rồi! Trưởng lão tông môn vừa truyền tin!",
    oldBox: { top: 5, left: 7, width: 15, height: 23 },
    v2Box: { top: 6.5, left: 5.5, width: 35, height: 13.5 },
    v2Bg: "rgb(250, 248, 242)",
    v2Fg: "#111827",
    isDark: false
  },
  {
    id: "p2-b2",
    type: "narration",
    sourceText: "林风收剑凝神，剑意瞬间铺开十丈。",
    oldText: "Anh ta cất kiếm nhìn kỹ, ý kiếm trải ra...",
    v2Text: "Lâm Phong thu kiếm ngưng thần, Kiếm Ý tức khắc tỏa ra mười trượng.",
    oldBox: { top: 36, left: 48, width: 44, height: 8.5 },
    v2Box: { top: 38.2, left: 48, width: 46, height: 8.5 },
    v2Bg: "rgb(19, 25, 38)",
    v2Fg: "#f8fafc",
    isDark: true
  },
  {
    id: "p2-sfx1",
    type: "sfx",
    sourceText: "锵！",
    oldText: "XOẸT KENG KENG!!",
    v2Text: "KENG!",
    oldBox: { top: 22, left: 69, width: 24, height: 7 },
    v2Box: { top: 23.5, left: 73, width: 17, height: 6 },
    v2Bg: "rgb(255, 255, 255)",
    v2Fg: "#1e293b",
    isDark: false
  },
  {
    id: "p2-b3",
    type: "dialogue",
    sourceText: "既如此，你随我回山门禀报。",
    oldText: "Vậy cô đi theo tôi về cổng núi báo cáo.",
    v2Text: "Đã vậy, sư muội theo ta hồi sơn môn bẩm báo ngay.",
    oldBox: { top: 54, left: 6.5, width: 16, height: 22 },
    v2Box: { top: 56, left: 5.5, width: 36, height: 12.5 },
    v2Bg: "rgb(252, 251, 248)",
    v2Fg: "#111827",
    isDark: false
  }
];

const FOUR_FIXES = [
  {
    num: "01",
    icon: Layers,
    title: "Cắt lát ảnh dài & tọa độ lòng bóng thoại",
    detail:
      "Ảnh webtoon cao >1600px được tự động cắt lát 1320px (chồng lấn 140px) trên OffscreenCanvas trước khi gửi AI, quy đổi tọa độ Y chính xác theo pixel và nới nhẹ chiều ngang hộp chữ dọc CJK."
  },
  {
    num: "02",
    icon: Sparkles,
    title: "Phân loại JSON & lọc SFX mặc định",
    detail:
      "Schema phân tách rõ dialogue, narration và sfx. Mặc định ẩn toàn bộ tiếng động vẽ tay, chữ gào thét kéo dài và biển hiệu nền (có nút bật lại ngay trong popup)."
  },
  {
    num: "03",
    icon: Palette,
    title: "Tự khớp màu bóng thoại & auto-fit chữ",
    detail:
      "Lấy mẫu màu nền bóng thoại trực tiếp trên trình duyệt: bóng thoại tối tự dùng nền tối chữ trắng, bỏ viền xám thô và tự co cỡ chữ đảm bảo không cắt cụt dòng."
  },
  {
    num: "04",
    icon: BookOpen,
    title: "Nhớ ngữ cảnh chap & chọn chất lượng AI",
    detail:
      "Lưu 8 câu thoại gần nhất + tên nhân vật/xưng hô (Lâm Phong — Sư huynh / Tô Thanh — Sư muội) truyền sang trang tiếp theo, kết hợp tùy chọn Flash-Lite hoặc Hydrogen."
  }
];

export default function MangaDemoLab() {
  const [engineMode, setEngineMode] = useState<"v2" | "legacy">("v2");
  const [pageNum, setPageNum] = useState<1 | 2>(1);
  const [includeSfx, setIncludeSfx] = useState(false);
  const [showTileSeams, setShowTileSeams] = useState(true);

  const bubbles = pageNum === 1 ? PAGE_1_BUBBLES : PAGE_2_BUBBLES;
  const visibleBubbles = bubbles.filter((b) => {
    if (engineMode === "legacy") return true; // Legacy always cluttered with SFX
    if (b.type === "sfx" && !includeSfx) return false;
    return true;
  });

  return (
    <section id="demo-4-loi" className="py-20 border-t border-slate-800 bg-[#111520]">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-10">
          <p className="text-xs font-medium text-blue-400 mb-2">
            So sánh trực quan · 4 nâng cấp cốt lõi trong VietLens 2.0
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-100 text-balance">
            Thấy ngay khác biệt giữa bản cũ và VietLens 2.0
          </h2>
          <p className="mt-3 text-slate-400 leading-relaxed">
            Chuyển qua lại giữa bản cũ và VietLens 2.0, bật/tắt lọc SFX hoặc sang Trang 2 để xem bộ nhớ ngữ cảnh chap giữ đúng xưng hô nhân vật như thế nào.
          </p>
        </div>

        {/* Lab Controls Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-8 border-b border-slate-800">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg" role="group" aria-label="Chọn phiên bản dịch ảnh">
              <button
                type="button"
                onClick={() => setEngineMode("legacy")}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  engineMode === "legacy"
                    ? "bg-slate-700 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                Bản cũ (4 lỗi)
              </button>
              <button
                type="button"
                onClick={() => setEngineMode("v2")}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  engineMode === "v2"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                VietLens 2.0 (Đã sửa)
              </button>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg" role="group" aria-label="Chọn trang truyện">
              <button
                type="button"
                onClick={() => setPageNum(1)}
                className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  pageNum === 1 ? "bg-slate-700 text-white shadow-sm" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                Trang 1
              </button>
              <button
                type="button"
                onClick={() => setPageNum(2)}
                className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  pageNum === 2 ? "bg-slate-700 text-white shadow-sm" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                Trang 2 (Liên chap)
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs font-medium text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showTileSeams}
                onChange={(e) => setShowTileSeams(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500"
              />
              <span>Hiện lát cắt 1320px + chồng lấn 140px</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={engineMode === "legacy" ? true : includeSfx}
                disabled={engineMode === "legacy"}
                onChange={(e) => setIncludeSfx(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500 disabled:opacity-50"
              />
              <span>Hiện tiếng động (SFX)</span>
            </label>
          </div>
        </div>

        {/* 2-Column Interactive Preview + 4 Editorial Fixes */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Interactive Comic Viewport */}
          <div className="lg:col-span-6">
            <div
              data-testid="manga-demo-stage"
              data-mode={engineMode}
              data-page={pageNum}
              className="relative w-full aspect-[3/4] rounded-xl overflow-hidden border border-slate-700 bg-slate-950"
            >
              <img
                src={manhuaPanelImg}
                alt="Khung truyện Manhua minh họa cơ chế dịch bóng thoại VietLens 2.0"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover select-none brightness-95"
              />

              {/* Tile Slicing visualization (140px overlap band) */}
              {showTileSeams && engineMode === "v2" && (
                <div
                  data-testid="tile-overlap-band"
                  className="pointer-events-none absolute inset-x-0 top-[47.5%] h-[5.5%] border-y border-dashed border-blue-500/85 bg-blue-600/12 flex items-center justify-end px-3"
                >
                  <span className="text-[10.5px] font-mono font-medium text-white bg-slate-900/90 px-2 py-0.5 rounded">
                    Vùng chồng lấn 140px (chống cắt bóng thoại)
                  </span>
                </div>
              )}

              {/* Rendered Speech Bubbles */}
              {visibleBubbles.map((b) => {
                const isV2 = engineMode === "v2";
                const box = isV2 ? b.v2Box : b.oldBox;
                const text = isV2 ? b.v2Text : b.oldText;

                if (!isV2) {
                  return (
                    <div
                      key={b.id}
                      data-testid={`bubble-${b.id}`}
                      style={{
                        top: `${box.top}%`,
                        left: `${box.left}%`,
                        width: `${box.width}%`,
                        height: `${box.height}%`
                      }}
                      title={`Gốc: ${b.sourceText}`}
                      className="absolute bg-white/95 text-slate-900 border border-slate-400 rounded-md px-1.5 py-1 flex items-center justify-center text-center text-[11px] font-semibold leading-tight overflow-hidden shadow"
                    >
                      <span>{text}</span>
                    </div>
                  );
                }

                if (b.type === "sfx") {
                  return (
                    <div
                      key={b.id}
                      data-testid={`bubble-${b.id}`}
                      style={{
                        top: `${box.top}%`,
                        left: `${box.left}%`,
                        width: `${box.width}%`,
                        height: `${box.height}%`,
                        textShadow:
                          "-1.5px -1.5px 0 #fff, 1.5px -1.5px 0 #fff, -1.5px 1.5px 0 #fff, 1.5px 1.5px 0 #fff"
                      }}
                      className="absolute flex items-center justify-center text-center text-sm font-extrabold italic tracking-wide text-slate-900"
                    >
                      {text}
                    </div>
                  );
                }

                return (
                  <div
                    key={b.id}
                    data-testid={`bubble-${b.id}`}
                    style={{
                      top: `${box.top}%`,
                      left: `${box.left}%`,
                      width: `${box.width}%`,
                      height: `${box.height}%`,
                      backgroundColor: b.v2Bg,
                      color: b.v2Fg,
                      boxShadow: `0 0 8px 3px ${b.v2Bg}`,
                      borderRadius: b.type === "narration" ? "4px" : "18px"
                    }}
                    title={`Gốc: ${b.sourceText}`}
                    className="absolute px-2.5 py-1.5 flex items-center justify-center text-center text-[11.5px] sm:text-xs font-semibold leading-snug transition-all duration-200"
                  >
                    <span>{text}</span>
                  </div>
                );
              })}
            </div>

            {/* Context Memory Note under the canvas */}
            <div className="mt-4 pt-3 border-t border-slate-800 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
              {engineMode === "v2" ? (
                <>
                  <span>
                    <strong className="text-slate-100">Ngữ cảnh chap đang lưu:</strong> Lâm Phong (Sư huynh) · Tô Thanh (Sư muội) · Thanh Vân Tông
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {visibleBubbles.length} bóng thoại hiển thị
                  </span>
                </>
              ) : (
                <>
                  <span className="text-rose-400">
                    <strong>Bản cũ:</strong> Lệch hộp chữ dọc, lẫn SFX, hộp nền trắng cứng cắt cụt dòng, Trang 2 đổi xưng hô sang &ldquo;Anh / Cô ta&rdquo;.
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {visibleBubbles.length} khối (lẫn SFX)
                  </span>
                </>
              )}
            </div>
          </div>

          {/* 4 Editorial Fix Explanations */}
          <div className="lg:col-span-6 space-y-6">
            {FOUR_FIXES.map((fix) => {
              const Icon = fix.icon;
              return (
                <div key={fix.num} className="pb-6 border-b border-slate-800 last:border-b-0 last:pb-0">
                  <div className="flex items-start gap-4">
                    <div className="mt-0.5 text-slate-400 shrink-0">
                      <Icon className="w-5 h-5 text-blue-400" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-base font-semibold text-slate-100">
                        {fix.num}. {fix.title}
                      </h3>
                      <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">{fix.detail}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
