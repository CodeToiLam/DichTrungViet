import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import {
  BankConfig,
  InMemoryLicenseStore,
  createVietQrOrder,
  processSepayWebhook,
  resetLicenseDevices,
  timingSafeStringEqual,
  verifyAndBindLicense,
  verifySepayAuthHeader,
  verifyVipKeyHash
} from "../cloudflare-worker/src/license-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

const BANK_CONFIG: BankConfig = {
  bankBin: process.env.VIETQR_BANK_BIN || "970422",
  bankName: process.env.VIETQR_BANK_NAME || "MB Bank",
  accountNo: process.env.VIETQR_ACCOUNT_NO || "0988888888",
  accountName: process.env.VIETQR_ACCOUNT_NAME || "VIETLENS STUDIO"
};

// Local in-memory D1 mirror for dev/preview; production uses Cloudflare Worker + D1 (cloudflare-worker/src/index.ts)
const store = new InMemoryLicenseStore();

// Seed one demo license so visitors can immediately test device binding & 3-device anti-share rules
await store.createLicense({
  licenseKey: "VL-DEMO-2026-BYOK-FREE",
  orderCode: "VLDEMO0001",
  planCode: "byok_lifetime",
  buyerEmail: "demo@vietlens.vn",
  status: "active",
  maxDevices: 3,
  dailyQuota: 0,
  expiresAt: null,
  resetCount: 0,
  lastResetAt: null,
  createdAt: Date.now()
});

const app = express();
app.use(express.json({ limit: "2mb" }));

// 1. Create VietQR Order
app.post("/api/orders", async (req, res) => {
  const { planCode, buyerEmail } = req.body || {};
  const result = await createVietQrOrder(store, BANK_CONFIG, {
    planCode: String(planCode || ""),
    buyerEmail: String(buyerEmail || "")
  });
  res.status(result.status).json(result);
});

// 2. Poll Order Status (requires per-order statusToken)
app.get("/api/orders/:orderCode", async (req, res) => {
  const orderCode = String(req.params.orderCode || "").toUpperCase();
  const token = String(req.query.token || "");
  const order = await store.getOrderByCode(orderCode);
  if (!order || !token || !timingSafeStringEqual(token, order.statusToken)) {
    res.status(404).json({ ok: false, error: "Không tìm thấy đơn hàng hoặc token không hợp lệ." });
    return;
  }
  res.json({
    ok: true,
    orderCode: order.orderCode,
    planCode: order.planCode,
    amountVnd: order.amountVnd,
    status: order.status,
    licenseKey: order.status === "paid" ? order.licenseKey : null,
    paidAt: order.paidAt
  });
});

// 3. SePay Webhook Endpoint (requires SEPAY_WEBHOOK_SECRET in Authorization header)
app.post("/webhook/sepay", async (req, res) => {
  const secret = process.env.SEPAY_WEBHOOK_SECRET || "";
  if (!secret) {
    res.status(503).json({ ok: false, error: "SEPAY_WEBHOOK_SECRET chưa được cấu hình." });
    return;
  }
  if (!verifySepayAuthHeader(req.headers.authorization || null, secret)) {
    res.status(401).json({ ok: false, error: "Unauthorized webhook signature." });
    return;
  }
  const result = await processSepayWebhook(store, req.body || {});
  res.status(result.status).json(result);
});

// 4. Dev/Sandbox Webhook Trigger (requires matching per-order statusToken; disabled when real SEPAY_WEBHOOK_SECRET is set in prod)
app.post("/api/sandbox/confirm-order", async (req, res) => {
  if (IS_PROD && process.env.SEPAY_WEBHOOK_SECRET) {
    res.status(403).json({ ok: false, error: "Chế độ sandbox đã tắt ở môi trường production." });
    return;
  }
  const orderCode = String(req.body?.orderCode || "").toUpperCase();
  const statusToken = String(req.body?.statusToken || "");
  const order = await store.getOrderByCode(orderCode);
  if (!order || !statusToken || !timingSafeStringEqual(statusToken, order.statusToken)) {
    res.status(404).json({ ok: false, error: "Đơn hàng không tồn tại hoặc token không khớp." });
    return;
  }
  const result = await processSepayWebhook(store, {
    id: `SEPAY-SANDBOX-${order.orderCode}`,
    transferType: "in",
    transferAmount: order.amountVnd,
    content: `VIETQR ${order.orderCode} THANH TOAN VIETLENS`
  });
  res.status(result.status).json(result);
});

// 5. Verify License + Anti-Share Device Binding
app.post("/api/verify-license", async (req, res) => {
  const { licenseKey, deviceId, deviceLabel } = req.body || {};
  const rawKey = String(licenseKey || "");
  if (await verifyVipKeyHash(rawKey, process.env.VIP_LICENSE_HASHES)) {
    res.json({
      ok: true,
      plan: "VIP Owner",
      planCode: "byok_lifetime",
      devicesUsed: 1,
      maxDevices: 99,
      devices: [],
      dailyQuota: 0,
      remainingToday: null,
      expiresAt: null,
      resetAvailable: true
    });
    return;
  }
  const result = await verifyAndBindLicense(store, {
    licenseKey: rawKey,
    deviceId: String(deviceId || ""),
    deviceLabel: deviceLabel ? String(deviceLabel) : undefined
  });
  res.status(result.status).json(result);
});

// 6. Reset Bound Devices (1x per 30 days)
app.post("/api/reset-devices", async (req, res) => {
  const { licenseKey, deviceId, deviceLabel } = req.body || {};
  const rawKey = String(licenseKey || "");
  if (await verifyVipKeyHash(rawKey, process.env.VIP_LICENSE_HASHES)) {
    res.json({
      ok: true,
      devicesUsed: 1,
      maxDevices: 99,
      message: "Khóa VIP Owner không giới hạn thiết bị."
    });
    return;
  }
  const result = await resetLicenseDevices(store, {
    licenseKey: rawKey,
    deviceId: String(deviceId || ""),
    deviceLabel: deviceLabel ? String(deviceLabel) : undefined
  });
  res.status(result.status).json(result);
});

if (!IS_PROD) {
  const vite = await createViteServer({
    root: __dirname,
    configFile: path.resolve(__dirname, "vite.config.ts"),
    server: { middlewareMode: true, hmr: false, allowedHosts: true },
    appType: "spa"
  });
  app.use(vite.middlewares);
} else {
  const distDir = path.resolve(__dirname, "dist");
  app.use(express.static(distDir));
  app.use((_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VietLens web & API listening on http://localhost:${PORT}`);
});
