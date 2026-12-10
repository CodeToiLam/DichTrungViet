import React, { useEffect, useState } from "react";
import { RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

interface BoundDevice {
  deviceId: string;
  deviceLabel: string;
  lastSeenAt: number;
}

interface VerifyResult {
  ok: boolean;
  plan?: string;
  devicesUsed?: number;
  maxDevices?: number;
  devices?: BoundDevice[];
  code?: string;
  error?: string;
}

interface Props {
  externalLicenseKey: string;
}

function getBrowserDeviceId() {
  try {
    const key = "vietlens_web_check_id";
    let id = window.localStorage.getItem(key);
    if (!id) {
      id = `vl-web-${Math.random().toString(36).slice(2, 12)}`;
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "vl-web-check01";
  }
}

export default function LicenseVerifierSection({ externalLicenseKey }: Props) {
  const [licenseKey, setLicenseKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [actionMsg, setActionMsg] = useState("");

  useEffect(() => {
    if (externalLicenseKey) {
      setLicenseKey(externalLicenseKey);
      setResult(null);
      setActionMsg("Đã điền License Key của bạn — bấm Kiểm tra để xem danh sách thiết bị.");
    }
  }, [externalLicenseKey]);

  async function handleVerify(preserveMsg = false) {
    const trimmed = licenseKey.trim();
    if (!trimmed) {
      setActionMsg("Vui lòng nhập License Key cần kiểm tra.");
      return;
    }
    setLoading(true);
    if (!preserveMsg) setActionMsg("");
    try {
      const resp = await fetch(`${API_BASE}/api/verify-license`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          licenseKey: trimmed,
          deviceId: getBrowserDeviceId(),
          deviceLabel: "Trình duyệt kiểm tra"
        })
      });
      const data: VerifyResult = await resp.json();
      setResult(data);
    } catch {
      setResult({ ok: false, error: "Không kết nối được hệ thống kiểm tra License." });
    } finally {
      setLoading(false);
    }
  }

  async function handleResetDevices() {
    const trimmed = licenseKey.trim();
    if (!trimmed) {
      setActionMsg("Vui lòng nhập License Key trước khi reset thiết bị.");
      return;
    }
    setLoading(true);
    setActionMsg("");
    try {
      const resp = await fetch(`${API_BASE}/api/reset-devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          licenseKey: trimmed,
          deviceId: getBrowserDeviceId(),
          deviceLabel: "Trình duyệt kiểm tra"
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setActionMsg(data.error || "Không thể reset thiết bị lúc này.");
        return;
      }
      setActionMsg(data.message || "Đã xóa các thiết bị cũ thành công.");
      await handleVerify(true);
    } catch {
      setActionMsg("Lỗi kết nối khi reset thiết bị.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section id="chong-share" className="py-20 border-t border-slate-200 bg-white">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-10">
          <p className="text-xs font-medium text-blue-700 mb-2">
            Quản lý bản quyền · Tối đa 3 thiết bị
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Kiểm tra License Key &amp; chuyển đổi thiết bị
          </h2>
          <p className="mt-3 text-slate-600 leading-relaxed">
            Mỗi License Key dùng được trên tối đa 3 trình duyệt/máy tính. Khi đổi máy mới, bạn có thể tự xóa các thiết bị cũ tại đây (tối đa 1 lần mỗi 30 ngày).
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Form */}
          <div className="lg:col-span-6 space-y-5">
            <div>
              <label htmlFor="verify-key-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                License Key của bạn
              </label>
              <input
                id="verify-key-input"
                type="text"
                value={licenseKey}
                onChange={(e) => setLicenseKey(e.target.value)}
                placeholder="VL-XXXX-XXXX-XXXX-XXXX"
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => handleVerify()}
                className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {loading ? "Đang kiểm tra..." : "Kiểm tra bản quyền"}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleResetDevices}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>Reset thiết bị (1 lần/30 ngày)</span>
              </button>
            </div>

            {actionMsg && (
              <p data-testid="license-action-msg" className="text-xs font-medium text-slate-700">
                {actionMsg}
              </p>
            )}
          </div>

          {/* Right Response & Bound Devices Table */}
          <div className="lg:col-span-6 rounded-xl bg-slate-50 border border-slate-200 p-6">
            {!result ? (
              <div className="text-sm text-slate-600">
                Nhập License Key và bấm <strong className="text-slate-900">Kiểm tra bản quyền</strong> để xem tình trạng gói và số thiết bị đã kích hoạt.
              </div>
            ) : result.ok ? (
              <div data-testid="verify-result-ok" className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-700 font-semibold text-sm">
                    <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                    <span>Hợp lệ · {result.plan}</span>
                  </div>
                  <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                    {result.devicesUsed}/{result.maxDevices} thiết bị
                  </span>
                </div>

                {Array.isArray(result.devices) && result.devices.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-3 font-medium">Thiết bị đã gắn</th>
                          <th className="py-2 font-medium">Mã thiết bị</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/70">
                        {result.devices.map((dev) => (
                          <tr key={dev.deviceId}>
                            <td className="py-2 pr-3 font-medium text-slate-800">{dev.deviceLabel}</td>
                            <td className="py-2 font-mono text-slate-600">{dev.deviceId}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="text-xs text-slate-600 pt-1">
                  Gói Pro BYOK Vĩnh viễn: không giới hạn lượt khi dùng API Key riêng (Gemini / OpenRouter / Groq / DeepSeek).
                </div>
              </div>
            ) : (
              <div data-testid="verify-result-error" className="space-y-3">
                <div className="flex items-center gap-2 text-rose-700 font-semibold text-sm">
                  <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Không hợp lệ ({result.code || "ERROR"})</span>
                </div>
                <p className="text-sm text-slate-700 leading-relaxed">{result.error}</p>
                {result.devicesUsed != null && result.maxDevices != null && (
                  <div className="font-mono text-xs text-slate-500 tabular-nums">
                    Đang sử dụng: {result.devicesUsed}/{result.maxDevices} thiết bị
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
