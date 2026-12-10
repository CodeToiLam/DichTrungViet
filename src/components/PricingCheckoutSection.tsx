import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, RefreshCw, ShieldCheck } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

export type PaidPlanCode = "byok_lifetime" | "pro_monthly" | "pro_yearly";

interface CreatedOrder {
  orderCode: string;
  statusToken: string;
  planCode: PaidPlanCode;
  planName: string;
  amountVnd: number;
  buyerEmail: string;
  status: "pending" | "paid" | "expired";
  bankName: string;
  accountNo: string;
  accountName: string;
  transferMemo: string;
  vietQrPayload: string;
}

interface Props {
  onSelectLicenseForTest: (licenseKey: string) => void;
}

const PLAN_CARDS = [
  {
    code: "free" as const,
    name: "Miễn phí",
    priceLabel: "0đ",
    cadence: "Mãi mãi",
    summary: "Dịch trang web, đọc truyện chữ và dùng từ điển cá nhân không cần API Key.",
    features: [
      "Dịch trang web không giới hạn (Thay chữ / Song ngữ)",
      "Từ điển riêng giữ tên nhân vật, tông môn",
      "Tự động dịch theo tên miền & phím tắt Alt+T"
    ]
  },
  {
    code: "byok_lifetime" as const,
    name: "BYOK Vĩnh viễn",
    priceLabel: "49.000đ",
    cadence: "Thanh toán 1 lần",
    summary: "Mở khóa trọn bộ dịch ảnh truyện 2.0 dùng API Key đa nhà cung cấp (Gemini, OpenRouter, Groq, DeepSeek).",
    features: [
      "Cắt lát ảnh dài >1600px + tự khớp màu bóng thoại",
      "Lọc SFX mặc định + Bộ nhớ ngữ cảnh liên trang",
      "Đa nhà cung cấp BYOK: Gemini, OpenRouter, Groq, DeepSeek",
      "Chống share key: tối đa 3 thiết bị (reset 1 lần/tháng)"
    ]
  },
  {
    code: "pro_monthly" as const,
    name: "Pro Trọn gói",
    priceLabel: "99.000đ",
    cadence: "Mỗi tháng · hoặc 890k/năm",
    summary: "Không cần tự tạo API Key. Chạy qua Cloudflare Worker Proxy ổn định, không lo Google đổi model hay hết quota.",
    features: [
      "Toàn bộ tính năng dịch ảnh truyện tranh 2.0",
      "Không cần tự lấy Gemini Key — dùng ngay sau 10 giây",
      "200 trang truyện/ngày (chọn Nhanh hoặc Chuẩn mạch truyện)",
      "Tối đa 3 thiết bị, tự reset 1 lần mỗi 30 ngày"
    ]
  }
];

function formatVnd(n: number) {
  return `${n.toLocaleString("vi-VN")}đ`;
}

export default function PricingCheckoutSection({ onSelectLicenseForTest }: Props) {
  const [selectedPlan, setSelectedPlan] = useState<PaidPlanCode>("byok_lifetime");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [order, setOrder] = useState<CreatedOrder | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    if (!order?.vietQrPayload) {
      setQrDataUrl("");
      return;
    }
    QRCode.toDataURL(order.vietQrPayload, {
      width: 240,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" }
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(""));
  }, [order?.vietQrPayload]);

  // Poll order status automatically while pending
  useEffect(() => {
    if (!order || issuedKey) return;
    const timer = window.setInterval(async () => {
      try {
        const resp = await fetch(
          `${API_BASE}/api/orders/${encodeURIComponent(order.orderCode)}?token=${encodeURIComponent(order.statusToken)}`
        );
        const data = await resp.json();
        if (data.ok && data.status === "paid" && data.licenseKey) {
          setIssuedKey(data.licenseKey);
          setStatusMessage("Đã nhận tiền từ SePay Webhook và kích hoạt License Key tự động.");
        }
      } catch {
        // Silent retry next tick
      }
    }, 3500);
    return () => window.clearInterval(timer);
  }, [order, issuedKey]);

  async function handleCreateOrder(e: React.FormEvent) {
    e.preventDefault();
    setEmailError("");
    setStatusMessage("");

    const trimmed = buyerEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setEmailError("Vui lòng nhập email hợp lệ (ví dụ: ban@gmail.com) để nhận License Key.");
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch(`${API_BASE}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planCode: selectedPlan, buyerEmail: trimmed })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setEmailError(data.error || "Không tạo được đơn VietQR lúc này.");
        return;
      }
      setOrder(data.order);
      setIssuedKey(null);
      setStatusMessage("Đang chờ SePay báo tiền vào — hệ thống tự kiểm tra mỗi 3 giây.");
    } catch {
      setEmailError("Lỗi kết nối máy chủ thanh toán.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSandboxConfirm() {
    if (!order) return;
    setConfirming(true);
    try {
      const resp = await fetch(`${API_BASE}/api/sandbox/confirm-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderCode: order.orderCode,
          statusToken: order.statusToken
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setStatusMessage(data.error || "Không thể xác nhận giao dịch thử.");
        return;
      }
      if (data.licenseKey) {
        setIssuedKey(data.licenseKey);
        setStatusMessage("Webhook SePay đã khớp số tiền & sinh License Key thành công.");
      }
    } catch {
      setStatusMessage("Lỗi gọi webhook thử nghiệm.");
    } finally {
      setConfirming(false);
    }
  }

  function handleCopy(value: string, field: string) {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedField(field);
    window.setTimeout(() => setCopiedField(null), 1800);
  }

  return (
    <section id="bang-gia" className="py-20 border-t border-slate-200 bg-slate-50">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-12">
          <p className="text-xs font-medium text-blue-700 mb-2">
            Bảng giá minh bạch · Thanh toán VietQR tự động
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Chọn gói phù hợp, nhận License Key ngay sau khi quét QR
          </h2>
          <p className="mt-3 text-slate-600 leading-relaxed">
            Chạy hoàn toàn trên Cloudflare Pages + Workers + D1 miễn phí, không ngủ đông như Render và khóa tối đa 3 thiết bị chống share key.
          </p>
        </div>

        {/* 3-Column Pricing Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-14">
          {PLAN_CARDS.map((card) => {
            const isSelected = card.code !== "free" && selectedPlan === card.code;
            return (
              <div
                key={card.code}
                className={`flex flex-col justify-between rounded-xl p-6 bg-white border transition-colors ${
                  isSelected ? "border-blue-700 ring-1 ring-blue-700" : "border-slate-200"
                }`}
              >
                <div>
                  <div className="text-sm font-semibold text-slate-900">{card.name}</div>
                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-3xl font-bold tracking-tight text-slate-900 tabular-nums">
                      {card.priceLabel}
                    </span>
                    <span className="text-xs text-slate-500">{card.cadence}</span>
                  </div>
                  <p className="mt-3 text-sm text-slate-600 leading-relaxed">{card.summary}</p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                    {card.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2.5">
                        <Check className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" aria-hidden="true" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6 pt-5 border-t border-slate-100">
                  {card.code === "free" ? (
                    <a
                      href="#cai-dat"
                      className="block w-full text-center px-4 py-2.5 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Tải Extension miễn phí
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPlan(card.code);
                        setOrder(null);
                        setIssuedKey(null);
                      }}
                      className={`w-full px-4 py-2.5 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                        isSelected
                          ? "bg-blue-700 text-white hover:bg-blue-800"
                          : "bg-slate-900 text-white hover:bg-slate-800"
                      }`}
                    >
                      {isSelected ? `Đang chọn ${card.name}` : `Chọn gói ${card.name}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Live VietQR Checkout Panel */}
        <div id="thanh-toan-vietqr" className="rounded-xl bg-white border border-slate-200 p-6 sm:p-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left: Order Creation Form */}
            <div className="lg:col-span-5">
              <h3 className="text-xl font-bold text-slate-900">Tạo mã thanh toán VietQR</h3>
              <p className="mt-1.5 text-sm text-slate-600">
                Điền email nhận License Key, chọn gói rồi tạo mã QR động chuẩn NAPAS. Khi SePay báo tiền vào, Worker tự sinh key vào Cloudflare D1.
              </p>

              <form onSubmit={handleCreateOrder} noValidate className="mt-6 space-y-4">
                <div>
                  <label htmlFor="checkout-plan" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Gói License Key
                  </label>
                  <select
                    id="checkout-plan"
                    value={selectedPlan}
                    onChange={(e) => {
                      setSelectedPlan(e.target.value as PaidPlanCode);
                      setOrder(null);
                      setIssuedKey(null);
                    }}
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    <option value="byok_lifetime">BYOK Vĩnh viễn — 49.000đ (trả 1 lần)</option>
                    <option value="pro_monthly">Pro Trọn gói 1 tháng — 99.000đ (200 trang/ngày)</option>
                    <option value="pro_yearly">Pro Trọn gói 1 năm — 890.000đ (300 trang/ngày)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="checkout-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email nhận License Key
                  </label>
                  <input
                    id="checkout-email"
                    type="email"
                    value={buyerEmail}
                    onChange={(e) => {
                      setBuyerEmail(e.target.value);
                      if (emailError) setEmailError("");
                    }}
                    placeholder="vd: docgia@gmail.com"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                  {emailError && (
                    <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                      {emailError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {submitting ? "Đang tạo đơn VietQR..." : "Tạo mã VietQR ngay"}
                </button>
              </form>
            </div>

            {/* Right: Generated VietQR & Live Payment State */}
            <div className="lg:col-span-7 lg:border-l lg:border-slate-200 lg:pl-8">
              {!order ? (
                <div className="py-10 text-center sm:text-left">
                  <div className="text-sm font-semibold text-slate-900">
                    Quy trình tự động hóa 100% với SePay + Cloudflare D1
                  </div>
                  <ol className="mt-4 space-y-2.5 text-sm text-slate-600 list-decimal list-inside">
                    <li>Khách bấm tạo đơn → Worker tạo mã nội dung duy nhất dạng <code className="font-mono text-slate-800">VLxxxxxxxx</code>.</li>
                    <li>Khách quét mã VietQR trên ứng dụng ngân hàng với đúng số tiền &amp; nội dung.</li>
                    <li>SePay gửi <code className="font-mono text-slate-800">POST /webhook/sepay</code> kèm API Key bảo mật.</li>
                    <li>Worker sinh License Key vào D1 và màn hình tự hiển thị Key trong 3 giây.</li>
                  </ol>
                </div>
              ) : issuedKey ? (
                <div data-testid="issued-license-panel" className="space-y-4">
                  <div className="flex items-center gap-2 text-emerald-700 font-semibold text-sm">
                    <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                    <span>Thanh toán thành công — License Key đã sẵn sàng</span>
                  </div>
                  <p className="text-sm text-slate-600">{statusMessage}</p>

                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-500">License Key của bạn ({order.planName})</div>
                      <div
                        data-testid="issued-license-key"
                        className="mt-1 font-mono text-lg font-semibold text-slate-900 tracking-wide"
                      >
                        {issuedKey}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(issuedKey, "key")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{copiedField === "key" ? "Đã chép" : "Sao chép Key"}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => onSelectLicenseForTest(issuedKey)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                    >
                      Thử chống share 3 thiết bị với Key này
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOrder(null);
                        setIssuedKey(null);
                      }}
                      className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                    >
                      Tạo đơn mới
                    </button>
                  </div>
                </div>
              ) : (
                <div data-testid="pending-vietqr-panel" className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
                  <div className="sm:col-span-5 flex flex-col items-center">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt={`Mã VietQR cho đơn hàng ${order.orderCode}`}
                        className="w-48 h-48 rounded-lg border border-slate-200 bg-white p-1"
                      />
                    ) : (
                      <div className="w-48 h-48 rounded-lg border border-slate-200 flex items-center justify-center text-xs text-slate-500">
                        Đang tạo QR...
                      </div>
                    )}
                    <span className="mt-2 text-xs text-slate-500">Chuẩn EMVCo / NAPAS VietQR</span>
                  </div>

                  <div className="sm:col-span-7 space-y-3 text-sm">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Ngân hàng</span>
                      <span className="font-semibold text-slate-900">{order.bankName}</span>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Số tài khoản</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(order.accountNo, "acc")}
                        className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-900 hover:text-blue-700 cursor-pointer"
                      >
                        <span>{order.accountNo}</span>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        {copiedField === "acc" && <span className="text-[11px] text-emerald-700">Đã chép</span>}
                      </button>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Số tiền</span>
                      <span className="font-semibold text-slate-900 tabular-nums">{formatVnd(order.amountVnd)}</span>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Nội dung CK</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(order.transferMemo, "memo")}
                        className="inline-flex items-center gap-1.5 font-mono font-semibold text-blue-700 hover:underline cursor-pointer"
                      >
                        <span data-testid="order-memo">{order.transferMemo}</span>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        {copiedField === "memo" && <span className="text-[11px] text-emerald-700">Đã chép</span>}
                      </button>
                    </div>

                    <p className="text-xs text-slate-500 flex items-center gap-1.5 pt-1">
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{statusMessage}</span>
                    </p>

                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={handleSandboxConfirm}
                        disabled={confirming}
                        className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg cursor-pointer"
                      >
                        {confirming ? "Đang giả lập SePay..." : "Xác nhận chuyển khoản thử (Sandbox SePay)"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
