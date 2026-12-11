/**
 * VietLens 2.0 — Core License, VietQR Order, SePay Webhook & Anti-Share Business Logic.
 * Storage-agnostic: runs identically on Cloudflare D1 (production) and local in-memory store (tests/dev).
 */
import { buildVietQrPayload } from "./vietqr";

export type PlanCode = "byok_lifetime";

export interface PlanDefinition {
  code: PlanCode;
  name: string;
  priceVnd: number;
  maxDevices: number;
  dailyQuota: number; // 0 = BYOK (user's own key, unlimited)
  durationDays: number | null; // null = lifetime
}

export const PLANS: Record<PlanCode, PlanDefinition> = {
  byok_lifetime: {
    code: "byok_lifetime",
    name: "VietLens Pro BYOK (Vĩnh viễn)",
    priceVnd: 49000,
    maxDevices: 3,
    dailyQuota: 0,
    durationDays: null
  }
};

export const RESET_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface OrderRecord {
  orderCode: string;
  statusToken: string;
  planCode: PlanCode;
  amountVnd: number;
  buyerEmail: string;
  status: "pending" | "paid" | "expired";
  sepayTxId: string | null;
  licenseKey: string | null;
  createdAt: number;
  paidAt: number | null;
}

export interface LicenseRecord {
  licenseKey: string;
  orderCode: string | null;
  planCode: PlanCode;
  buyerEmail: string;
  status: "active" | "revoked" | "expired";
  maxDevices: number;
  dailyQuota: number;
  expiresAt: number | null;
  resetCount: number;
  lastResetAt: number | null;
  createdAt: number;
}

export interface LicenseDeviceRecord {
  licenseKey: string;
  deviceId: string;
  deviceLabel: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface LicenseStore {
  createOrder(order: OrderRecord): Promise<void>;
  getOrderByCode(orderCode: string): Promise<OrderRecord | null>;
  getOrderBySepayTxId(txId: string): Promise<OrderRecord | null>;
  markOrderPaid(orderCode: string, sepayTxId: string, licenseKey: string, paidAt: number): Promise<void>;
  createLicense(license: LicenseRecord): Promise<void>;
  getLicense(licenseKey: string): Promise<LicenseRecord | null>;
  getDevices(licenseKey: string): Promise<LicenseDeviceRecord[]>;
  upsertDevice(device: LicenseDeviceRecord): Promise<void>;
  clearDevicesAndRecordReset(licenseKey: string, resetAt: number): Promise<void>;
  getDailyUsage(licenseKey: string, usageDate: string): Promise<number>;
  incrementDailyUsage(licenseKey: string, usageDate: string): Promise<number>;
}

export interface BankConfig {
  bankBin: string;
  bankName: string;
  accountNo: string;
  accountName: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ORDER_CODE_RE = /\b(VL[A-Z0-9]{8})\b/i;

export function randomToken(length: number, alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function generateOrderCode(): string {
  return `VL${randomToken(8)}`;
}

export function generateLicenseKey(): string {
  return `VL-${randomToken(4)}-${randomToken(4)}-${randomToken(4)}-${randomToken(4)}`;
}

export function getVietnamDateKey(nowMs: number = Date.now()): string {
  // UTC+7 Vietnam local date YYYY-MM-DD
  const vnDate = new Date(nowMs + 7 * 60 * 60 * 1000);
  return vnDate.toISOString().slice(0, 10);
}

/**
 * Constant-time string comparison to avoid timing leaks on webhook secret validation.
 */
export const VIP_KEY_SALT = "vietlens-owner-v2-9f3a";

export async function verifyVipKeyHash(
  licenseKey: string,
  vipHashesCsv?: string,
  salt: string = VIP_KEY_SALT
): Promise<boolean> {
  const csv = String(vipHashesCsv || "").trim();
  const normalized = String(licenseKey || "").trim().toUpperCase();
  if (!csv || !normalized || normalized.length < 16) return false;

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt}:${normalized}`)
  );
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

  const candidates = csv
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[0-9a-f]{64}$/.test(s));

  for (const expected of candidates) {
    if (timingSafeStringEqual(hex, expected)) {
      return true;
    }
  }
  return false;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export function verifySepayAuthHeader(authHeader: string | null, expectedSecret: string): boolean {
  if (!expectedSecret || !authHeader) return false;
  const trimmed = authHeader.trim();
  let provided = "";
  if (/^Apikey\s+/i.test(trimmed)) {
    provided = trimmed.replace(/^Apikey\s+/i, "").trim();
  } else if (/^Bearer\s+/i.test(trimmed)) {
    provided = trimmed.replace(/^Bearer\s+/i, "").trim();
  } else {
    return false;
  }
  return provided.length > 0 && timingSafeStringEqual(provided, expectedSecret);
}

export function extractOrderCodeFromContent(content: string): string | null {
  const match = String(content || "").toUpperCase().match(ORDER_CODE_RE);
  return match ? match[1] : null;
}

export async function createVietQrOrder(
  store: LicenseStore,
  bank: BankConfig,
  input: { planCode: string; buyerEmail: string },
  nowMs: number = Date.now()
) {
  const plan = PLANS[input.planCode as PlanCode];
  if (!plan) {
    return { ok: false as const, status: 400, error: "Gói dịch vụ không hợp lệ." };
  }

  const email = String(input.buyerEmail || "").trim().toLowerCase();
  if (!email || email.length > 120 || !EMAIL_RE.test(email)) {
    return { ok: false as const, status: 400, error: "Vui lòng nhập địa chỉ email hợp lệ để nhận License Key." };
  }

  const orderCode = generateOrderCode();
  const statusToken = randomToken(24, "abcdefghijklmnopqrstuvwxyz0123456789");

  const order: OrderRecord = {
    orderCode,
    statusToken,
    planCode: plan.code,
    amountVnd: plan.priceVnd,
    buyerEmail: email,
    status: "pending",
    sepayTxId: null,
    licenseKey: null,
    createdAt: nowMs,
    paidAt: null
  };
  await store.createOrder(order);

  const vietQrPayload = buildVietQrPayload({
    bankBin: bank.bankBin,
    accountNo: bank.accountNo,
    amountVnd: plan.priceVnd,
    memo: orderCode
  });

  return {
    ok: true as const,
    status: 201,
    order: {
      orderCode,
      statusToken,
      planCode: plan.code,
      planName: plan.name,
      amountVnd: plan.priceVnd,
      buyerEmail: email,
      status: order.status,
      bankName: bank.bankName,
      bankBin: bank.bankBin,
      accountNo: bank.accountNo,
      accountName: bank.accountName,
      transferMemo: orderCode,
      vietQrPayload
    }
  };
}

export interface SepayWebhookPayload {
  id?: string | number;
  referenceCode?: string;
  transferType?: string;
  transferAmount?: number;
  content?: string;
  description?: string;
}

export async function issueLicenseForPaidOrder(
  store: LicenseStore,
  order: OrderRecord,
  txId: string,
  transferAmount: number,
  nowMs: number = Date.now()
) {
  const existingByTx = await store.getOrderBySepayTxId(txId);
  if (existingByTx) {
    return {
      ok: true as const,
      status: 200,
      duplicate: true,
      orderCode: existingByTx.orderCode,
      licenseKey: existingByTx.licenseKey
    };
  }

  if (order.status === "paid" && order.licenseKey) {
    return {
      ok: true as const,
      status: 200,
      duplicate: true,
      orderCode: order.orderCode,
      licenseKey: order.licenseKey
    };
  }

  if (!Number.isFinite(transferAmount) || transferAmount < order.amountVnd) {
    return {
      ok: false as const,
      status: 422,
      error: `Số tiền chuyển (${transferAmount}đ) nhỏ hơn giá trị đơn (${order.amountVnd}đ).`
    };
  }

  const plan = PLANS[order.planCode];
  const licenseKey = generateLicenseKey();
  const expiresAt = plan.durationDays ? nowMs + plan.durationDays * 24 * 60 * 60 * 1000 : null;

  await store.createLicense({
    licenseKey,
    orderCode: order.orderCode,
    planCode: plan.code,
    buyerEmail: order.buyerEmail,
    status: "active",
    maxDevices: plan.maxDevices,
    dailyQuota: plan.dailyQuota,
    expiresAt,
    resetCount: 0,
    lastResetAt: null,
    createdAt: nowMs
  });

  await store.markOrderPaid(order.orderCode, txId, licenseKey, nowMs);

  return {
    ok: true as const,
    status: 200,
    orderCode: order.orderCode,
    licenseKey,
    planCode: plan.code
  };
}

export async function processSepayWebhook(
  store: LicenseStore,
  payload: SepayWebhookPayload,
  nowMs: number = Date.now()
) {
  if (!payload || typeof payload !== "object") {
    return { ok: false as const, status: 400, error: "Payload webhook không hợp lệ." };
  }

  // Only process incoming credits
  if (payload.transferType && String(payload.transferType).toLowerCase() !== "in") {
    return { ok: true as const, status: 200, ignored: true, reason: "OUTGOING_TRANSFER" };
  }

  const txId = String(payload.id ?? payload.referenceCode ?? "").trim();
  if (!txId) {
    return { ok: false as const, status: 400, error: "Thiếu mã giao dịch SePay." };
  }

  // Idempotency: if this SePay transaction already issued a license, return it cleanly
  const existingByTx = await store.getOrderBySepayTxId(txId);
  if (existingByTx) {
    return {
      ok: true as const,
      status: 200,
      duplicate: true,
      orderCode: existingByTx.orderCode,
      licenseKey: existingByTx.licenseKey
    };
  }

  const memoText = `${payload.content || ""} ${payload.description || ""}`;
  const orderCode = extractOrderCodeFromContent(memoText);
  if (!orderCode) {
    return { ok: true as const, status: 200, ignored: true, reason: "NO_ORDER_CODE_IN_MEMO" };
  }

  const order = await store.getOrderByCode(orderCode);
  if (!order) {
    return { ok: false as const, status: 404, error: `Không tìm thấy đơn hàng ${orderCode}.` };
  }

  if (order.status === "paid" && order.licenseKey) {
    return {
      ok: true as const,
      status: 200,
      duplicate: true,
      orderCode: order.orderCode,
      licenseKey: order.licenseKey
    };
  }

  const transferAmount = Number(payload.transferAmount || 0);
  if (!Number.isFinite(transferAmount) || transferAmount < order.amountVnd) {
    return {
      ok: false as const,
      status: 422,
      error: `Số tiền chuyển (${transferAmount}đ) nhỏ hơn giá trị đơn (${order.amountVnd}đ).`
    };
  }

  const plan = PLANS[order.planCode];
  const licenseKey = generateLicenseKey();
  const expiresAt = plan.durationDays ? nowMs + plan.durationDays * 24 * 60 * 60 * 1000 : null;

  await store.createLicense({
    licenseKey,
    orderCode: order.orderCode,
    planCode: plan.code,
    buyerEmail: order.buyerEmail,
    status: "active",
    maxDevices: plan.maxDevices,
    dailyQuota: plan.dailyQuota,
    expiresAt,
    resetCount: 0,
    lastResetAt: null,
    createdAt: nowMs
  });

  await store.markOrderPaid(order.orderCode, txId, licenseKey, nowMs);

  return {
    ok: true as const,
    status: 200,
    orderCode: order.orderCode,
    licenseKey,
    planCode: plan.code
  };
}

export async function verifyAndBindLicense(
  store: LicenseStore,
  input: { licenseKey: string; deviceId: string; deviceLabel?: string },
  nowMs: number = Date.now()
) {
  const key = String(input.licenseKey || "").trim().toUpperCase();
  const deviceId = String(input.deviceId || "").trim();
  const deviceLabel = String(input.deviceLabel || "Browser").trim().slice(0, 64);

  if (!key || key.length < 8 || key.length > 64) {
    return { ok: false as const, status: 400, code: "INVALID_FORMAT", error: "License Key không đúng định dạng." };
  }
  if (!deviceId || deviceId.length < 6 || deviceId.length > 80) {
    return { ok: false as const, status: 400, code: "INVALID_DEVICE", error: "Thiếu mã định danh thiết bị (deviceId)." };
  }

  const lic = await store.getLicense(key);
  if (!lic) {
    return { ok: false as const, status: 404, code: "NOT_FOUND", error: "License Key không tồn tại." };
  }
  if (lic.status !== "active") {
    return { ok: false as const, status: 403, code: "REVOKED", error: "License Key đã bị khóa hoặc thu hồi." };
  }
  if (lic.expiresAt && nowMs > lic.expiresAt) {
    return { ok: false as const, status: 403, code: "EXPIRED", error: "License Key đã hết hạn sử dụng." };
  }

  const devices = await store.getDevices(key);
  const existingDevice = devices.find((d) => d.deviceId === deviceId);

  if (existingDevice) {
    await store.upsertDevice({
      licenseKey: key,
      deviceId,
      deviceLabel: deviceLabel || existingDevice.deviceLabel,
      firstSeenAt: existingDevice.firstSeenAt,
      lastSeenAt: nowMs
    });
  } else {
    if (devices.length >= lic.maxDevices) {
      const canReset = !lic.lastResetAt || nowMs - lic.lastResetAt >= RESET_COOLDOWN_MS;
      return {
        ok: false as const,
        status: 403,
        code: "DEVICE_LIMIT_REACHED",
        devicesUsed: devices.length,
        maxDevices: lic.maxDevices,
        resetAvailable: canReset,
        error: `Key đã đạt giới hạn ${lic.maxDevices}/${lic.maxDevices} thiết bị chống share key.${
          canReset
            ? " Bạn có thể bấm 'Reset thiết bị' (tối đa 1 lần/30 ngày)."
            : " Bạn đã dùng lượt reset thiết bị trong 30 ngày gần đây."
        }`
      };
    }
    await store.upsertDevice({
      licenseKey: key,
      deviceId,
      deviceLabel,
      firstSeenAt: nowMs,
      lastSeenAt: nowMs
    });
  }

  const updatedDevices = await store.getDevices(key);
  const resetAvailable = !lic.lastResetAt || nowMs - lic.lastResetAt >= RESET_COOLDOWN_MS;

  return {
    ok: true as const,
    status: 200,
    plan: PLANS[lic.planCode]?.name || lic.planCode,
    planCode: lic.planCode,
    devicesUsed: updatedDevices.length,
    maxDevices: lic.maxDevices,
    devices: updatedDevices.map((d) => ({
      deviceId: d.deviceId,
      deviceLabel: d.deviceLabel,
      lastSeenAt: d.lastSeenAt
    })),
    dailyQuota: 0,
    remainingToday: null,
    expiresAt: lic.expiresAt,
    resetAvailable
  };
}

export async function resetLicenseDevices(
  store: LicenseStore,
  input: { licenseKey: string; deviceId: string; deviceLabel?: string },
  nowMs: number = Date.now()
) {
  const key = String(input.licenseKey || "").trim().toUpperCase();
  const deviceId = String(input.deviceId || "").trim();
  const deviceLabel = String(input.deviceLabel || "Browser").trim().slice(0, 64);

  if (!key || !deviceId) {
    return { ok: false as const, status: 400, code: "INVALID_INPUT", error: "Thiếu License Key hoặc deviceId." };
  }

  const lic = await store.getLicense(key);
  if (!lic || lic.status !== "active") {
    return { ok: false as const, status: 404, code: "NOT_FOUND", error: "License Key không hợp lệ." };
  }

  if (lic.lastResetAt && nowMs - lic.lastResetAt < RESET_COOLDOWN_MS) {
    const daysLeft = Math.ceil((RESET_COOLDOWN_MS - (nowMs - lic.lastResetAt)) / (24 * 60 * 60 * 1000));
    return {
      ok: false as const,
      status: 429,
      code: "RESET_COOLDOWN",
      daysLeft,
      error: `Mỗi License chỉ được reset thiết bị 1 lần mỗi 30 ngày (còn ${daysLeft} ngày nữa).`
    };
  }

  await store.clearDevicesAndRecordReset(key, nowMs);
  await store.upsertDevice({
    licenseKey: key,
    deviceId,
    deviceLabel,
    firstSeenAt: nowMs,
    lastSeenAt: nowMs
  });

  return {
    ok: true as const,
    status: 200,
    devicesUsed: 1,
    maxDevices: lic.maxDevices,
    message: "Đã xóa các thiết bị cũ và gắn thiết bị hiện tại thành công."
  };
}

export async function checkAndConsumeProQuota(
  store: LicenseStore,
  input: { licenseKey: string; deviceId: string; deviceLabel?: string },
  nowMs: number = Date.now()
) {
  const verified = await verifyAndBindLicense(store, input, nowMs);
  if (!verified.ok) return verified;

  if (verified.dailyQuota <= 0) {
    return {
      ok: false as const,
      status: 403,
      code: "PLAN_NOT_PRO",
      error: "Key của bạn là gói BYOK (tự dùng API Key riêng), không bao gồm Pro Proxy."
    };
  }

  const key = String(input.licenseKey || "").trim().toUpperCase();
  const dateKey = getVietnamDateKey(nowMs);
  const currentUsed = await store.getDailyUsage(key, dateKey);
  if (currentUsed >= verified.dailyQuota) {
    return {
      ok: false as const,
      status: 429,
      code: "DAILY_QUOTA_EXCEEDED",
      error: `Bạn đã dùng hết ${verified.dailyQuota}/${verified.dailyQuota} lượt Pro trong hôm nay (tự làm mới 00:00 giờ VN).`
    };
  }

  const nextUsed = await store.incrementDailyUsage(key, dateKey);
  return {
    ok: true as const,
    status: 200,
    dailyQuota: verified.dailyQuota,
    remainingToday: Math.max(0, verified.dailyQuota - nextUsed)
  };
}

/**
 * In-memory LicenseStore implementation used by unit tests and local dev preview server.
 */
export class InMemoryLicenseStore implements LicenseStore {
  orders = new Map<string, OrderRecord>();
  licenses = new Map<string, LicenseRecord>();
  devices = new Map<string, LicenseDeviceRecord[]>();
  usage = new Map<string, number>();

  async createOrder(order: OrderRecord) {
    this.orders.set(order.orderCode, { ...order });
  }
  async getOrderByCode(orderCode: string) {
    const o = this.orders.get(orderCode);
    return o ? { ...o } : null;
  }
  async getOrderBySepayTxId(txId: string) {
    for (const o of this.orders.values()) {
      if (o.sepayTxId === txId) return { ...o };
    }
    return null;
  }
  async markOrderPaid(orderCode: string, sepayTxId: string, licenseKey: string, paidAt: number) {
    const o = this.orders.get(orderCode);
    if (o) {
      o.status = "paid";
      o.sepayTxId = sepayTxId;
      o.licenseKey = licenseKey;
      o.paidAt = paidAt;
    }
  }
  async createLicense(license: LicenseRecord) {
    this.licenses.set(license.licenseKey, { ...license });
  }
  async getLicense(licenseKey: string) {
    const l = this.licenses.get(licenseKey);
    return l ? { ...l } : null;
  }
  async getDevices(licenseKey: string) {
    return (this.devices.get(licenseKey) || []).map((d) => ({ ...d }));
  }
  async upsertDevice(device: LicenseDeviceRecord) {
    const list = this.devices.get(device.licenseKey) || [];
    const idx = list.findIndex((d) => d.deviceId === device.deviceId);
    if (idx >= 0) {
      list[idx] = { ...device };
    } else {
      list.push({ ...device });
    }
    this.devices.set(device.licenseKey, list);
  }
  async clearDevicesAndRecordReset(licenseKey: string, resetAt: number) {
    this.devices.set(licenseKey, []);
    const l = this.licenses.get(licenseKey);
    if (l) {
      l.resetCount += 1;
      l.lastResetAt = resetAt;
    }
  }
  async getDailyUsage(licenseKey: string, usageDate: string) {
    return this.usage.get(`${licenseKey}|${usageDate}`) || 0;
  }
  async incrementDailyUsage(licenseKey: string, usageDate: string) {
    const k = `${licenseKey}|${usageDate}`;
    const next = (this.usage.get(k) || 0) + 1;
    this.usage.set(k, next);
    return next;
  }
}
