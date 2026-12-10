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
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar Contract: exactly 3 zones (Wordmark — 4 single-line links — 1 primary CTA) */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#"
            className="font-display text-lg font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            VietLens
          </a>

          <nav aria-label="Điều hướng chính" className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a href="#demo-4-loi" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Demo 4 lỗi
            </a>
            <a href="#bang-gia" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Bảng giá
            </a>
            <a href="#chong-share" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Chống share
            </a>
            <a href="#cai-dat" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Cài đặt
            </a>
          </nav>

          <div className="shrink-0">
            <a
              href="#thanh-toan-vietqr"
              className="inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Mua License
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section: 2-column stretched split + 4-column proof strip below */}
        <section className="py-16 sm:py-20 bg-slate-50">
          <div className="max-w-6xl mx-auto px-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-center">
                <p className="text-xs font-medium text-blue-700 mb-3">
                  VietLens 2.0 · Chrome / Edge / Cốc Cốc · Cloudflare Workers + D1
                </p>
                <h1 className="text-[clamp(2.25rem,4vw,3.35rem)] font-extrabold tracking-tight text-slate-900 leading-[1.12] text-balance">
                  Dịch truyện tranh khít bóng thoại, bán License 0đ trên Cloudflare
                </h1>
                <p className="mt-5 text-base text-slate-600 leading-relaxed max-w-xl">
                  Giải quyết trọn vẹn 4 lỗi dịch ảnh manhua/webtoon (cắt lát ảnh dài, lọc SFX, tự khớp màu giấy, nhớ ngữ cảnh chap) và tích hợp sẵn hệ thống thanh toán VietQR tự động chống share thiết bị.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <a
                    href="#thanh-toan-vietqr"
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>Tạo mã VietQR mua gói</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </a>
                  <a
                    href="#demo-4-loi"
                    className="px-4 py-3 text-sm font-semibold text-slate-700 hover:text-slate-900 transition-colors whitespace-nowrap"
                  >
                    Xem demo 4 lỗi đã sửa
                  </a>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="w-full h-full min-h-[280px] rounded-xl overflow-hidden border border-slate-200 bg-slate-200">
                  <img
                    src={heroImg}
                    alt="Bàn làm việc biên dịch truyện tranh manhua và manga của VietLens"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
            </div>

            {/* Full-width 4-column quantitative proof strip */}
            <div className="mt-14 pt-8 border-t border-slate-200 grid grid-cols-2 lg:grid-cols-4 gap-8">
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-900 tabular-nums">1320px / 140px</div>
                <div className="mt-1 text-xs text-slate-600">
                  Tự cắt lát ảnh webtoon &gt;1600px kèm vùng chồng lấn chống lệch bóng thoại
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-900 tabular-nums">3 thiết bị</div>
                <div className="mt-1 text-xs text-slate-600">
                  Khóa License theo deviceId chống share key · reset tối đa 1 lần / 30 ngày
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-900 tabular-nums">100.000/ngày</div>
                <div className="mt-1 text-xs text-slate-600">
                  Hạn mức miễn phí Cloudflare Workers + D1, không ngủ đông như Render
                </div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold tracking-tight text-slate-900 tabular-nums">3 nguồn AI</div>
                <div className="mt-1 text-xs text-slate-600">
                  Gemini BYOK · OpenRouter / Groq / DeepSeek · VietLens Pro Proxy ẩn key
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

      <footer className="border-t border-slate-200 bg-white py-8">
        <div className="max-w-6xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <div className="font-display font-bold text-slate-900 text-sm">VietLens</div>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#demo-4-loi" className="hover:text-slate-900">Demo 4 lỗi</a>
            <a href="#bang-gia" className="hover:text-slate-900">Bảng giá</a>
            <a href="#chong-share" className="hover:text-slate-900">Chống share</a>
            <a href="#cai-dat" className="hover:text-slate-900">Cài đặt</a>
          </div>
          <div>© 2026 VietLens · Cloudflare Pages &amp; Workers Ready</div>
        </div>
      </footer>
    </div>
  );
}
