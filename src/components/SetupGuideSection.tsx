import React, { useState } from "react";
import { Check, Copy } from "lucide-react";

const WORKER_DEPLOY_CMD = `cd cloudflare-worker
npx wrangler d1 create vietlens_db
# Dán database_id vào cloudflare-worker/wrangler.toml
npx wrangler d1 execute vietlens_db --remote --file=./schema.sql
npx wrangler secret put PAYOS_CLIENT_ID
npx wrangler secret put PAYOS_API_KEY
npx wrangler secret put PAYOS_CHECKSUM_KEY
npx wrangler deploy`;

export default function SetupGuideSection() {
  const [copied, setCopied] = useState(false);

  function copyCmd() {
    navigator.clipboard?.writeText(WORKER_DEPLOY_CMD).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <section id="cai-dat" className="py-20 border-t border-slate-200 bg-slate-50">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-12">
          <p className="text-xs font-medium text-blue-700 mb-2">
            Triển khai thực tế · Không cần thuê VPS hay Render
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Đưa lên Cloudflare Workers + D1 + Pages trong 5 phút
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
          {/* Left: Cloudflare Worker + D1 */}
          <div className="lg:col-span-7 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">
              01. Triển khai API &amp; CSDL SQLite (Cloudflare Workers + D1)
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Thư mục <code className="font-mono text-slate-800">cloudflare-worker/</code> đã cấu hình sẵn schema D1, xác thực webhook SePay và khóa tối đa 3 thiết bị. Bạn chỉ tốn 0đ tiền server và 0đ tiền API AI; gói free Cloudflare đạt 100.000 request/ngày và không bị cold start.
            </p>

            <div className="relative rounded-xl bg-slate-900 text-slate-100 p-4 overflow-x-auto">
              <button
                type="button"
                onClick={copyCmd}
                className="absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Đã chép" : "Sao chép"}</span>
              </button>
              <pre className="font-mono text-xs leading-6 pr-20">{WORKER_DEPLOY_CMD}</pre>
            </div>
          </div>

          {/* Right: Extension 2.0 Install */}
          <div className="lg:col-span-5 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">
              02. Cài VietLens Extension 2.0 lên trình duyệt
            </h3>
            <ol className="space-y-3 text-sm text-slate-600 list-decimal list-inside leading-relaxed">
              <li>
                Mở <code className="font-mono text-slate-800">chrome://extensions</code> (hoặc Edge / Cốc Cốc) và bật <strong>Developer mode</strong>.
              </li>
              <li>
                Bấm <strong>Load unpacked</strong> và chọn thư mục <code className="font-mono text-slate-800">VietLensExtension/</code> trong repo.
              </li>
              <li>
                Mở popup VietLens → kích hoạt <strong>License Key Pro BYOK</strong>, chọn chất lượng AI (<em>Flash-Lite</em> hoặc <em>Hydrogen</em>) và dán API Key Gemini / OpenRouter / Groq của bạn.
              </li>
              <li>
                Nhấn <code className="font-mono text-slate-800">Alt + M</code> trên trang truyện tranh để tự dịch lần lượt từng trang với bộ nhớ ngữ cảnh chap.
              </li>
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}
