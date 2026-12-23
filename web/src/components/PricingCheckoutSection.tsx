import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, RefreshCw, ShieldCheck } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

export type PaidPlanCode = "byok_lifetime";

interface CreatedOrder {
  provider?: string;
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
  checkoutUrl?: string;
}

interface Props {
  onSelectLicenseForTest: (licenseKey: string) => void;
}

const PLAN_CARDS = [
  {
    code: "free" as const,
    name: "Miễn phí (Lớp 1 Offline)",
    priceLabel: "0đ",
    cadence: "Mãi mãi",
    summary: "Dịch web offline không giới hạn (Trung chính · Nhật phụ · Anh cơ bản) và 10 lượt dịch ảnh/ngày bằng dịch thô từ engine.",
    features: [
      "Dịch trang web offline 0ms (Trung · Nhật · Anh)",
      "10 lượt dịch ảnh miễn phí/ngày (chỉ dịch thô Lớp 1 Offline)",
      "Từ điển riêng giữ tên nhân vật + WinOCR / trình duyệt offline"
    ]
  },
  {
    code: "byok_lifetime" as const,
    name: "Pro BYOK Vĩnh viễn (Lớp 2 AI)",
    priceLabel: "49.000đ",
    cadence: "Thanh toán 1 lần",
    summary: "Mở khóa Lớp 2 AI tinh chỉnh không giới hạn lượt ảnh, nhớ ngữ cảnh chap (tự Pass về Lớp 1 nếu không dán API Key).",
    features: [
      "Dịch ảnh không giới hạn + Lớp 2 AI tinh chỉnh (Flash-Lite / Hydrogen)",
      "Cắt lát ảnh dài >1600px + chống đè bóng thoại + màu chuẩn WCAG",
      "Lọc SFX mặc định + Bộ nhớ ngữ cảnh liên trang",
      "Chống share key: tối đa 3 thiết bị (reset 1 lần/tháng)"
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
      setStatusMessage("Đang chờ xác nhận chuyển khoản — hệ thống tự kiểm tra mỗi 3 giây.");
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
    <section id="bang-gia" className="py-20 border-t border-slate-800 bg-[#0c0e14]">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-12">
          <p className="text-xs font-medium text-blue-400 mb-2">
            Bảng giá minh bạch · Thanh toán VietQR tự động
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-100 text-balance">
            Chọn gói phù hợp, nhận License Key ngay sau khi quét QR
          </h2>
          <p className="mt-3 text-slate-400 leading-relaxed">
            Thanh toán 1 lần duy nhất, nhận mã kích hoạt tự động qua VietQR trong vài giây và dùng trên tối đa 3 thiết bị.
          </p>
        </div>

        {/* 2-Column Pricing Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto mb-14">
          {PLAN_CARDS.map((card) => {
            const isSelected = card.code !== "free" && selectedPlan === card.code;
            return (
              <div
                key={card.code}
                className={`flex flex-col justify-between rounded-xl p-6 bg-[#141925] border transition-colors ${
                  isSelected ? "border-blue-500 ring-1 ring-blue-500/70" : "border-slate-800"
                }`}
              >
                <div>
                  <div className="text-sm font-semibold text-slate-100">{card.name}</div>
                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-3xl font-bold tracking-tight text-slate-100 tabular-nums">
                      {card.priceLabel}
                    </span>
                    <span className="text-xs text-slate-400">{card.cadence}</span>
                  </div>
                  <p className="mt-3 text-sm text-slate-400 leading-relaxed">{card.summary}</p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-300">
                    {card.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2.5">
                        <Check className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" aria-hidden="true" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6 pt-5 border-t border-slate-800">
                  {card.code === "free" ? (
                    <a
                      href="#cai-dat"
                      className="block w-full text-center px-4 py-2.5 text-sm font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Tải Extension miễn phí
                    </a>
                  ) : (
                    <a
                      href="#thanh-toan-vietqr"
                      onClick={() => {
                        setSelectedPlan(card.code);
                      }}
                      className="block w-full text-center px-4 py-2.5 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap bg-blue-600 text-white hover:bg-blue-500"
                    >
                      Mua {card.name} — {card.priceLabel}
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Live VietQR Checkout Panel */}
        <div id="thanh-toan-vietqr" className="rounded-xl bg-[#141925] border border-slate-800 p-6 sm:p-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left: Order Creation Form */}
            <div className="lg:col-span-5">
              <h3 className="text-xl font-bold text-slate-100">Tạo mã thanh toán VietQR</h3>
              <p className="mt-1.5 text-sm text-slate-400">
                Nhập email nhận mã bản quyền, tạo mã QR và quét chuyển khoản — License Key sẽ hiện ngay trên màn hình sau vài giây.
              </p>

              <form onSubmit={handleCreateOrder} noValidate className="mt-6 space-y-4">
                <div>
                  <div className="text-xs font-semibold text-slate-300 mb-1.5">
                    Gói License Key
                  </div>
                  <div className="px-3.5 py-2.5 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-100 font-medium flex items-center justify-between">
                    <span>Pro BYOK Vĩnh viễn (3 thiết bị)</span>
                    <span className="font-bold text-blue-400 tabular-nums">49.000đ</span>
                  </div>
                </div>

                <div>
                  <label htmlFor="checkout-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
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
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  {emailError && (
                    <p role="alert" className="mt-1.5 text-xs font-medium text-rose-400">
                      {emailError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {submitting ? "Đang tạo đơn VietQR..." : "Tạo mã VietQR ngay"}
                </button>
              </form>
            </div>

            {/* Right: Generated VietQR & Live Payment State */}
            <div className="lg:col-span-7 lg:border-l lg:border-slate-800 lg:pl-8">
              {!order ? (
                <div className="py-10 text-center sm:text-left">
                  <div className="text-sm font-semibold text-slate-100">
                    Nhận mã kích hoạt tự động trong 3 bước
                  </div>
                  <ol className="mt-4 space-y-2.5 text-sm text-slate-400 list-decimal list-inside">
                    <li>Nhập email của bạn và bấm <strong className="text-slate-200">Tạo mã VietQR ngay</strong>.</li>
                    <li>Mở ứng dụng ngân hàng quét mã QR với đúng số tiền &amp; nội dung chuyển khoản.</li>
                    <li>Chờ khoảng 3–5 giây, License Key sẽ tự động hiển thị ngay tại đây để bạn dán vào tiện ích.</li>
                  </ol>
                </div>
              ) : issuedKey ? (
                <div data-testid="issued-license-panel" className="space-y-4">
                  <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
                    <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                    <span>Thanh toán thành công — License Key đã sẵn sàng</span>
                  </div>
                  <p className="text-sm text-slate-400">{statusMessage}</p>

                  <div className="p-4 rounded-lg bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-400">License Key của bạn ({order.planName})</div>
                      <div
                        data-testid="issued-license-key"
                        className="mt-1 font-mono text-lg font-semibold text-slate-100 tracking-wide"
                      >
                        {issuedKey}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(issuedKey, "key")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-200 bg-slate-800 border border-slate-700 hover:bg-slate-700 rounded-lg cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{copiedField === "key" ? "Đã chép" : "Sao chép Key"}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => onSelectLicenseForTest(issuedKey)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
                    >
                      Kiểm tra trạng thái thiết bị của Key này
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOrder(null);
                        setIssuedKey(null);
                      }}
                      className="px-4 py-2 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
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
                        className="w-48 h-48 rounded-lg border border-slate-700 bg-white p-1"
                      />
                    ) : (
                      <div className="w-48 h-48 rounded-lg border border-slate-700 bg-slate-900 flex items-center justify-center text-xs text-slate-400">
                        Đang tạo QR...
                      </div>
                    )}
                    <span className="mt-2 text-xs text-slate-400">Chuẩn EMVCo / NAPAS VietQR</span>
                  </div>

                  <div className="sm:col-span-7 space-y-3 text-sm">
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <span className="text-slate-400">Ngân hàng</span>
                      <span className="font-semibold text-slate-100">{order.bankName}</span>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <span className="text-slate-400">Số tài khoản</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(order.accountNo, "acc")}
                        className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-100 hover:text-blue-400 cursor-pointer"
                      >
                        <span>{order.accountNo}</span>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        {copiedField === "acc" && <span className="text-[11px] text-emerald-400">Đã chép</span>}
                      </button>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <span className="text-slate-400">Số tiền</span>
                      <span className="font-semibold text-slate-100 tabular-nums">{formatVnd(order.amountVnd)}</span>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <span className="text-slate-400">Nội dung CK</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(order.transferMemo, "memo")}
                        className="inline-flex items-center gap-1.5 font-mono font-semibold text-blue-400 hover:underline cursor-pointer"
                      >
                        <span data-testid="order-memo">{order.transferMemo}</span>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        {copiedField === "memo" && <span className="text-[11px] text-emerald-400">Đã chép</span>}
                      </button>
                    </div>

                    <p className="text-xs text-slate-400 flex items-center gap-1.5 pt-1">
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{statusMessage}</span>
                    </p>

                    <div className="pt-2 flex flex-wrap items-center gap-2.5">
                      {order.checkoutUrl && (
                        <a
                          href={order.checkoutUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg"
                        >
                          Mở trang thanh toán PayOS
                        </a>
                      )}
                      {import.meta.env.DEV && order.provider !== "payos" && (
                        <button
                          type="button"
                          onClick={handleSandboxConfirm}
                          disabled={confirming}
                          className="px-4 py-2 text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-60 rounded-lg cursor-pointer"
                        >
                          {confirming ? "Đang giả lập..." : "Xác nhận chuyển khoản thử (Sandbox)"}
                        </button>
                      )}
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
