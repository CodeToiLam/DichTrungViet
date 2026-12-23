import React, { useState } from "react";
import { ArrowRight } from "lucide-react";
import heroImg from "./assets/images/hero_manga_studio_1796890164663.jpg";
import MangaDemoLab from "./components/MangaDemoLab";
import PricingCheckoutSection from "./components/PricingCheckoutSection";
import LicenseVerifierSection from "./components/LicenseVerifierSection";
import SetupGuideSection from "./components/SetupGuideSection";

export default function App() {
  const [activeLicenseForTest, setActiveLicenseForTest] = useState("");

  function handleSelectLicenseForTest(key: string) {
    setActiveLicenseForTest(key);
    const el = document.getElementById("chong-share");
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#0c0e14] text-slate-100">
      {/* Top Bar Contract: exactly 3 zones (Wordmark — 4 single-line links — 1 primary CTA) */}
      <header className="sticky top-0 z-40 bg-[#0c0e14]/90 backdrop-blur border-b border-slate-800">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#"
            className="font-display text-lg font-extrabold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            VietLens
          </a>

          <nav aria-label="Điều hướng chính" className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a href="#demo-4-loi" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Demo 4 lỗi
            </a>
            <a href="#bang-gia" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Bảng giá
            </a>
            <a href="#chong-share" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Kiểm tra Key
            </a>
            <a href="#cai-dat" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Hướng dẫn
            </a>
          </nav>

          <div className="shrink-0">
            <a
              href="#thanh-toan-vietqr"
              className="inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Mua License
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section: 2-column stretched split + 4-column proof strip below */}
        <section className="py-16 sm:py-20 bg-[#0c0e14]">
          <div className="max-w-6xl mx-auto px-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-center">
                <p className="text-xs font-medium text-blue-400 mb-3">
                  VietLens 2.0 · Tiện ích Chrome / Edge / Cốc Cốc
                </p>
                <h1 className="text-[clamp(2.25rem,4vw,3.35rem)] font-extrabold tracking-tight text-slate-100 leading-[1.12] text-balance">
                  Đọc truyện tranh &amp; tiểu thuyết raw tiếng Việt mượt như bản dịch
                </h1>
                <p className="mt-5 text-base text-slate-400 leading-relaxed max-w-xl">
                  Cơ chế 2 lớp dịch offline-first hỗ trợ đủ 3 ngôn ngữ (Trung chính · Nhật phụ · Anh cơ bản): Lớp 1 dịch thô bằng engine + từ điển tích hợp (miễn phí dịch web &amp; 10 ảnh/ngày), Lớp 2 tinh chỉnh bằng AI trên bản Pro BYOK.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <a
                    href="#thanh-toan-vietqr"
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>Mua gói Pro BYOK — 49.000đ</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </a>
                  <a
                    href="#demo-4-loi"
                    className="px-4 py-3 text-sm font-semibold text-slate-300 hover:text-white transition-colors whitespace-nowrap"
                  >
                    Xem minh họa thực tế
                  </a>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="w-full h-full min-h-[280px] rounded-xl overflow-hidden border border-slate-800 bg-slate-900">
                  <img
                    src={heroImg}
                    alt="Bàn làm việc biên dịch truyện tranh manhua và manga của VietLens"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover brightness-90"
                  />
                </div>
              </div>
            </div>

            {/* Full-width 4-column quantitative proof strip */}
            <div className="mt-14 pt-8 border-t border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-8">
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-100 tabular-nums">1320px / 140px</div>
                <div className="mt-1 text-xs text-slate-400">
                  Tự cắt lát ảnh webtoon &gt;1600px kèm vùng chồng lấn chống lệch bóng thoại
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-100 tabular-nums">Trung · Nhật · Anh</div>
                <div className="mt-1 text-xs text-slate-400">
                  1.15M+ VietPhrase (Trung chính) + Nhật phụ + Anh cơ bản chạy offline 0ms
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-100 tabular-nums">3 thiết bị</div>
                <div className="mt-1 text-xs text-slate-400">
                  Kích hoạt tối đa 3 máy cùng lúc · hỗ trợ tự chuyển thiết bị 1 lần / 30 ngày
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-100 tabular-nums">1 lần · 49k</div>
                <div className="mt-1 text-xs text-slate-400">
                  Thanh toán VietQR tự động, dùng vĩnh viễn với Gemini / OpenRouter Key riêng
                </div>
              </div>
            </div>
          </div>
        </section>

        <MangaDemoLab />
        <PricingCheckoutSection onSelectLicenseForTest={handleSelectLicenseForTest} />
        <LicenseVerifierSection externalLicenseKey={activeLicenseForTest} />
        <SetupGuideSection />
      </main>

      <footer className="border-t border-slate-800 bg-[#090b10] py-8">
        <div className="max-w-6xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
          <div className="font-display font-bold text-slate-100 text-sm">VietLens</div>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#demo-4-loi" className="hover:text-slate-100">Demo 4 lỗi</a>
            <a href="#bang-gia" className="hover:text-slate-100">Bảng giá</a>
            <a href="#chong-share" className="hover:text-slate-100">Kiểm tra Key</a>
            <a href="#cai-dat" className="hover:text-slate-100">Hướng dẫn</a>
          </div>
          <div>© 2026 VietLens · Dịch Web &amp; Truyện Tranh</div>
        </div>
      </footer>
    </div>
  );
}
