import React, { useEffect, useState } from "react";
import { Laptop, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";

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
  dailyQuota?: number;
  remainingToday?: number | null;
  resetAvailable?: boolean;
  code?: string;
  error?: string;
}

const PRESET_DEVICES = [
  { id: "vl-dev-laptop-01", label: "Thiết bị 1 · Laptop cá nhân" },
  { id: "vl-dev-homepc-02", label: "Thiết bị 2 · PC ở nhà" },
  { id: "vl-dev-office-03", label: "Thiết bị 3 · Máy văn phòng" },
  { id: "vl-dev-stranger-04", label: "Thiết bị 4 · Máy share lậu" }
];

interface Props {
  externalLicenseKey: string;
}

export default function LicenseVerifierSection({ externalLicenseKey }: Props) {
  const [licenseKey, setLicenseKey] = useState("VL-DEMO-2026-BYOK-FREE");
  const [deviceId, setDeviceId] = useState(PRESET_DEVICES[0].id);
  const [deviceLabel, setDeviceLabel] = useState(PRESET_DEVICES[0].label);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [actionMsg, setActionMsg] = useState("");

  useEffect(() => {
    if (externalLicenseKey) {
      setLicenseKey(externalLicenseKey);
      setResult(null);
      setActionMsg("Đã điền License Key vừa tạo — bấm Kích hoạt để kiểm tra gắn thiết bị.");
    }
  }, [externalLicenseKey]);

  async function handleVerify(customId?: string, customLabel?: string, preserveMsg = false) {
    const targetId = customId ?? deviceId;
    const targetLabel = customLabel ?? deviceLabel;
    setLoading(true);
    if (!preserveMsg) setActionMsg("");
    try {
      const resp = await fetch(`${API_BASE}/api/verify-license`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          licenseKey: licenseKey.trim(),
          deviceId: targetId.trim(),
          deviceLabel: targetLabel
        })
      });
      const data: VerifyResult = await resp.json();
      setResult(data);
    } catch {
      setResult({ ok: false, error: "Không kết nối được API xác thực License." });
    } finally {
      setLoading(false);
    }
  }

  async function handleResetDevices() {
    setLoading(true);
    setActionMsg("");
    try {
      const resp = await fetch(`${API_BASE}/api/reset-devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          licenseKey: licenseKey.trim(),
          deviceId: deviceId.trim(),
          deviceLabel
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setActionMsg(data.error || "Không thể reset thiết bị lúc này.");
        return;
      }
      setActionMsg(data.message || "Đã reset danh sách thiết bị thành công.");
      await handleVerify(undefined, undefined, true);
    } catch {
      setActionMsg("Lỗi gọi API reset thiết bị.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section id="chong-share" className="py-20 border-t border-slate-200 bg-white">
      <div className="max-w-6xl mx-auto px-6">
        <div className="max-w-2xl mb-10">
          <p className="text-xs font-medium text-blue-700 mb-2">
            Bảo vệ doanh thu · POST /api/verify-license &amp; /api/reset-devices
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
            Chống share License Key bằng định danh thiết bị
          </h2>
          <p className="mt-3 text-slate-600 leading-relaxed">
            Mỗi extension tự sinh một <code className="font-mono text-slate-800">deviceId</code> lưu trong <code className="font-mono text-slate-800">chrome.storage.local</code>. Thử kích hoạt lần lượt 4 thiết bị ngay bên dưới để kiểm chứng giới hạn 3 máy và cơ chế reset 1 lần / 30 ngày.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Form */}
          <div className="lg:col-span-6 space-y-5">
            <div>
              <label htmlFor="verify-key-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                License Key cần kiểm tra
              </label>
              <input
                id="verify-key-input"
                type="text"
                value={licenseKey}
                onChange={(e) => setLicenseKey(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-2">
                Chọn nhanh thiết bị giả lập gửi lên Worker
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PRESET_DEVICES.map((d) => {
                  const active = deviceId === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setDeviceId(d.id);
                        setDeviceLabel(d.label);
                      }}
                      className={`flex items-center gap-2 px-3 py-2 text-left text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                        active
                          ? "bg-blue-50 border-blue-700 text-blue-900"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <Laptop className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{d.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => handleVerify()}
                className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {loading ? "Đang kiểm tra..." : "Gửi POST /api/verify-license"}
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
                Bấm <strong className="text-slate-900">Gửi POST /api/verify-license</strong> để xem phản hồi thực từ API kiểm tra thiết bị. Key demo <code className="font-mono text-slate-800">VL-DEMO-2026-BYOK-FREE</code> đã được nạp sẵn.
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
                          <th className="py-2 font-medium">Device ID</th>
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
                  {result.dailyQuota && result.dailyQuota > 0
                    ? `Hạn mức Pro Proxy hôm nay: còn ${result.remainingToday}/${result.dailyQuota} lượt.`
                    : "Gói BYOK: không giới hạn lượt khi dùng API Key riêng (Gemini / OpenRouter / Groq / DeepSeek)."}
                </div>
              </div>
            ) : (
              <div data-testid="verify-result-error" className="space-y-3">
                <div className="flex items-center gap-2 text-rose-700 font-semibold text-sm">
                  <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Bị từ chối ({result.code || "ERROR"})</span>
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
