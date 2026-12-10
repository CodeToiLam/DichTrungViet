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
    title: "Dịch trang web & truyện chữ miễn phí (0ms)",
    items: [
      "Mở trang truyện tiếng Trung bất kỳ rồi bấm icon VietLens → Dịch trang này (hoặc nhấn Alt + T).",
      "Chọn hiển thị Thay chữ gốc hoặc Song ngữ, thêm tên nhân vật vào Từ điển riêng để không bị dịch sai."
    ]
  },
  {
    num: "03",
    title: "Kích hoạt Pro BYOK & dịch ảnh truyện (Alt + M)",
    items: [
      "Mua License Key 49k qua VietQR ở trên, dán vào mục Bản quyền Pro BYOK trong popup tiện ích.",
      "Dán Gemini API Key miễn phí từ Google AI Studio (hoặc OpenRouter / Groq Key) vào mục API Key của bạn.",
      "Nhấn Alt + M trên chap truyện để tự dịch lần lượt từng ảnh, giữ đúng xưng hô cả chap."
    ]
  }
];

export default function SetupGuideSection() {
  return (
    <section id="cai-dat" className="py-20 border-t border-slate-200 bg-slate-50">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-12">
          <p className="text-xs font-medium text-blue-700 mb-2">
            Bắt đầu nhanh · Không cần cài đặt phức tạp
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Cài đặt và sử dụng trong 2 phút
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {STEPS.map((step) => (
            <div key={step.num} className="rounded-xl bg-white border border-slate-200 p-6 flex flex-col">
              <div className="font-mono text-xs font-semibold text-blue-700 mb-2">BƯỚC {step.num}</div>
              <h3 className="text-base font-bold text-slate-900 mb-3">{step.title}</h3>
              <ul className="space-y-2.5 text-sm text-slate-600 leading-relaxed list-disc list-inside">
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
