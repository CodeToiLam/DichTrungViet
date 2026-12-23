import React from "react";

const STEPS = [
  {
    num: "01",
    title: "Cài tiện ích lên Chrome / Edge / Cốc Cốc",
    items: [
      "Tải thư mục VietLensExtension về máy.",
      "Mở chrome://extensions (hoặc edge://extensions) và bật Developer mode.",
      "Bấm Load unpacked và chọn thư mục VietLensExtension."
    ]
  },
  {
    num: "02",
    title: "Lớp 1 Offline (Trung · Nhật · Anh) & 10 ảnh/ngày",
    items: [
      "Nhấn Alt + T để dịch trang web offline (ưu tiên Trung chính → Nhật phụ → Anh cơ bản).",
      "Dịch ảnh truyện miễn phí (10 ảnh/ngày) chạy ngay với bộ OCR WASM tích hợp sẵn trong tiện ích (tùy chọn chạy install-win-ocr.bat nếu muốn tăng tốc bằng Windows Native OCR)."
    ]
  },
  {
    num: "03",
    title: "Kích hoạt Pro BYOK mở khóa Lớp 2 AI (Alt + M)",
    items: [
      "Mua License Key 49k qua VietQR ở trên, dán vào mục Bản quyền Pro BYOK trong popup tiện ích.",
      "Dán Gemini / OpenRouter / Groq Key để bật Lớp 2 AI (nếu chưa dán Key, hệ thống tự Pass dùng Lớp 1 Offline).",
      "Nhấn Alt + M trên chap truyện để tự dịch lần lượt từng ảnh không giới hạn."
    ]
  }
];

export default function SetupGuideSection() {
  return (
    <section id="cai-dat" className="py-20 border-t border-slate-800 bg-[#0c0e14]">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-12">
          <p className="text-xs font-medium text-blue-400 mb-2">
            Bắt đầu nhanh · Không cần cài đặt phức tạp
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-100 text-balance">
            Cài đặt và sử dụng trong 2 phút
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {STEPS.map((step) => (
            <div key={step.num} className="rounded-xl bg-[#141925] border border-slate-800 p-6 flex flex-col">
              <div className="font-mono text-xs font-semibold text-blue-400 mb-2">BƯỚC {step.num}</div>
              <h3 className="text-base font-bold text-slate-100 mb-3">{step.title}</h3>
              <ul className="space-y-2.5 text-sm text-slate-400 leading-relaxed list-disc list-inside">
                {step.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
