/**
 * VietLens 2.0 — Production Cloudflare Worker + D1 (SQLite) API
 *
 * Routes:
 *   POST /api/orders              -> Creates pending VietQR order (PayOS API v2 when configured, or static VietQR)
 *   GET  /api/orders/:orderCode   -> Polls order status (requires ?token=<statusToken>)
 *   POST /webhook/payos           -> Verifies PayOS HMAC-SHA256 signature -> issues License Key in D1
 *   POST /webhook/sepay           -> Verifies SePay/Casso webhook secret -> issues License Key in D1
 *   POST /api/verify-license      -> Validates licenseKey + binds deviceId (anti-share max 3 devices)
 *   POST /api/reset-devices       -> Resets bound devices (max 1 time per 30 days)
 */

import {
  BankConfig,
  LicenseDeviceRecord,
  LicenseRecord,
  LicenseStore,
  OrderRecord,
  PLANS,
  PlanCode,
  createVietQrOrder,
  issueLicenseForPaidOrder,
  processSepayWebhook,
  randomToken,
  resetLicenseDevices,
  timingSafeStringEqual,
  verifyAndBindLicense,
  verifySepayAuthHeader,
  verifyVipKeyHash
} from "./license-core";
import {
  generatePayosNumericOrderCode,
  signPayosPaymentRequest,
  verifyPayosWebhookSignature
} from "./payos";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS?: string;
  PUBLIC_WEB_URL?: string;
  PAYOS_CLIENT_ID?: string;
  PAYOS_API_KEY?: string;
  PAYOS_CHECKSUM_KEY?: string;
  SEPAY_WEBHOOK_SECRET?: string;
  VIETQR_BANK_BIN?: string;
  VIETQR_BANK_NAME?: string;
  VIETQR_ACCOUNT_NO?: string;
  VIETQR_ACCOUNT_NAME?: string;
  VIP_LICENSE_HASHES?: string;
}

class D1LicenseStore implements LicenseStore {
  constructor(private db: D1Database) {}

  async createOrder(order: OrderRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO orders (order_code, status_token, plan_code, amount_vnd, buyer_email, status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
      )
      .bind(
        order.orderCode,
        order.statusToken,
        order.planCode,
        order.amountVnd,
        order.buyerEmail,
        order.status,
        order.createdAt
      )
      .run();
  }

  async getOrderByCode(orderCode: string): Promise<OrderRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM orders WHERE order_code = ?1 LIMIT 1`)
      .bind(orderCode)
      .first<Record<string, unknown>>();
    return row ? this.mapOrder(row) : null;
  }

  async getOrderBySepayTxId(txId: string): Promise<OrderRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM orders WHERE sepay_tx_id = ?1 LIMIT 1`)
      .bind(txId)
      .first<Record<string, unknown>>();
    return row ? this.mapOrder(row) : null;
  }

  async markOrderPaid(
    orderCode: string,
    sepayTxId: string,
    licenseKey: string,
    paidAt: number
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE orders
         SET status = 'paid', sepay_tx_id = ?1, license_key = ?2, paid_at = ?3
         WHERE order_code = ?4`
      )
      .bind(sepayTxId, licenseKey, paidAt, orderCode)
      .run();
  }

  async createLicense(license: LicenseRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO licenses
          (license_key, order_code, plan_code, buyer_email, status, max_devices, daily_quota, expires_at, reset_count, last_reset_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
      )
      .bind(
        license.licenseKey,
        license.orderCode,
        license.planCode,
        license.buyerEmail,
        license.status,
        license.maxDevices,
        license.dailyQuota,
        license.expiresAt,
        license.resetCount,
        license.lastResetAt,
        license.createdAt
      )
      .run();
  }

  async getLicense(licenseKey: string): Promise<LicenseRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM licenses WHERE license_key = ?1 LIMIT 1`)
      .bind(licenseKey)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      licenseKey: String(row.license_key),
      orderCode: row.order_code ? String(row.order_code) : null,
      planCode: String(row.plan_code) as PlanCode,
      buyerEmail: String(row.buyer_email),
      status: String(row.status) as LicenseRecord["status"],
      maxDevices: Number(row.max_devices),
      dailyQuota: Number(row.daily_quota),
      expiresAt: row.expires_at != null ? Number(row.expires_at) : null,
      resetCount: Number(row.reset_count || 0),
      lastResetAt: row.last_reset_at != null ? Number(row.last_reset_at) : null,
      createdAt: Number(row.created_at)
    };
  }

  async getDevices(licenseKey: string): Promise<LicenseDeviceRecord[]> {
    const res = await this.db
      .prepare(
        `SELECT license_key, device_id, device_label, first_seen_at, last_seen_at
         FROM license_devices
         WHERE license_key = ?1
         ORDER BY first_seen_at ASC`
      )
      .bind(licenseKey)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      licenseKey: String(r.license_key),
      deviceId: String(r.device_id),
      deviceLabel: String(r.device_label),
      firstSeenAt: Number(r.first_seen_at),
      lastSeenAt: Number(r.last_seen_at)
    }));
  }

  async upsertDevice(device: LicenseDeviceRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO license_devices (license_key, device_id, device_label, first_seen_at, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(license_key, device_id) DO UPDATE SET
           device_label = excluded.device_label,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(
        device.licenseKey,
        device.deviceId,
        device.deviceLabel,
        device.firstSeenAt,
        device.lastSeenAt
      )
      .run();
  }

  async clearDevicesAndRecordReset(licenseKey: string, resetAt: number): Promise<void> {
    await this.db
      .prepare(`DELETE FROM license_devices WHERE license_key = ?1`)
      .bind(licenseKey)
      .run();
    await this.db
      .prepare(
        `UPDATE licenses SET reset_count = reset_count + 1, last_reset_at = ?1 WHERE license_key = ?2`
      )
      .bind(resetAt, licenseKey)
      .run();
  }

  async getDailyUsage(licenseKey: string, usageDate: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT calls_used FROM daily_usage WHERE license_key = ?1 AND usage_date = ?2 LIMIT 1`
      )
      .bind(licenseKey, usageDate)
      .first<Record<string, unknown>>();
    return row ? Number(row.calls_used || 0) : 0;
  }

  async incrementDailyUsage(licenseKey: string, usageDate: string): Promise<number> {
    await this.db
      .prepare(
        `INSERT INTO daily_usage (license_key, usage_date, calls_used)
         VALUES (?1, ?2, 1)
         ON CONFLICT(license_key, usage_date) DO UPDATE SET calls_used = calls_used + 1`
      )
      .bind(licenseKey, usageDate)
      .run();
    return this.getDailyUsage(licenseKey, usageDate);
  }

  private mapOrder(row: Record<string, unknown>): OrderRecord {
    return {
      orderCode: String(row.order_code),
      statusToken: String(row.status_token),
      planCode: String(row.plan_code) as PlanCode,
      amountVnd: Number(row.amount_vnd),
      buyerEmail: String(row.buyer_email),
      status: String(row.status) as OrderRecord["status"],
      sepayTxId: row.sepay_tx_id ? String(row.sepay_tx_id) : null,
      licenseKey: row.license_key ? String(row.license_key) : null,
      createdAt: Number(row.created_at),
      paidAt: row.paid_at != null ? Number(row.paid_at) : null
    };
  }
}

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") || "";
  const allowedList = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const isAllowedOrigin =
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("moz-extension://") ||
    allowedList.includes(origin);

  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    Vary: "Origin"
  };

  if (isAllowedOrigin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(data: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders
    }
  });
}

function getBankConfig(env: Env): BankConfig {
  return {
    bankBin: env.VIETQR_BANK_BIN || "970422",
    bankName: env.VIETQR_BANK_NAME || "MB Bank",
    accountNo: env.VIETQR_ACCOUNT_NO || "0988888888",
    accountName: env.VIETQR_ACCOUNT_NAME || "VIETLENS STUDIO"
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const corsHeaders = getCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const store = new D1LicenseStore(env.DB);

    try {
      // 1. Create VietQR Order (PayOS API v2 when PayOS secrets are set; otherwise static VietQR)
      if (request.method === "POST" && path === "/api/orders") {
        const body = (await request.json().catch(() => ({}))) as {
          planCode?: string;
          buyerEmail?: string;
        };
        const plan = PLANS[String(body.planCode || "") as PlanCode];
        const buyerEmail = String(body.buyerEmail || "").trim().toLowerCase();

        if (env.PAYOS_CLIENT_ID && env.PAYOS_API_KEY && env.PAYOS_CHECKSUM_KEY) {
          if (!plan) {
            return jsonResponse({ ok: false, error: "Gói dịch vụ không hợp lệ." }, 400, corsHeaders);
          }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(buyerEmail)) {
            return jsonResponse({ ok: false, error: "Vui lòng nhập địa chỉ email hợp lệ để nhận License Key." }, 400, corsHeaders);
          }

          const numericOrderCode = generatePayosNumericOrderCode();
          const orderCode = String(numericOrderCode);
          const statusToken = randomToken(24, "abcdefghijklmnopqrstuvwxyz0123456789");
          const webOrigin = (env.PUBLIC_WEB_URL || request.headers.get("Origin") || "https://vietlens.pages.dev").replace(/\/+$/, "");
          const returnUrl = `${webOrigin}/#thanh-toan-vietqr`;
          const cancelUrl = `${webOrigin}/#thanh-toan-vietqr`;
          const description = `VietLens ${orderCode}`.slice(0, 25);

          const signature = await signPayosPaymentRequest(
            {
              amount: plan.priceVnd,
              cancelUrl,
              description,
              orderCode: numericOrderCode,
              returnUrl
            },
            env.PAYOS_CHECKSUM_KEY
          );

          const payosResp = await fetch("https://api-merchant.payos.vn/v2/payment-requests", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-client-id": env.PAYOS_CLIENT_ID,
              "x-api-key": env.PAYOS_API_KEY
            },
            body: JSON.stringify({
              orderCode: numericOrderCode,
              amount: plan.priceVnd,
              description,
              buyerEmail,
              returnUrl,
              cancelUrl,
              signature
            })
          });

          const payosJson = (await payosResp.json().catch(() => ({}))) as {
            code?: string;
            desc?: string;
            data?: {
              bin?: string;
              accountNumber?: string;
              accountName?: string;
              amount?: number;
              description?: string;
              orderCode?: number;
              qrCode?: string;
              checkoutUrl?: string;
            };
          };

          if (!payosResp.ok || payosJson.code !== "00" || !payosJson.data?.qrCode) {
            return jsonResponse(
              { ok: false, error: payosJson.desc || `Lỗi tạo mã PayOS (HTTP ${payosResp.status}).` },
              502,
              corsHeaders
            );
          }

          await store.createOrder({
            orderCode,
            statusToken,
            planCode: plan.code,
            amountVnd: plan.priceVnd,
            buyerEmail,
            status: "pending",
            sepayTxId: null,
            licenseKey: null,
            createdAt: Date.now(),
            paidAt: null
          });

          return jsonResponse(
            {
              ok: true,
              order: {
                provider: "payos",
                orderCode,
                statusToken,
                planCode: plan.code,
                planName: plan.name,
                amountVnd: plan.priceVnd,
                buyerEmail,
                status: "pending",
                bankName: `PayOS VietQR (${payosJson.data.bin || "NAPAS"})`,
                bankBin: payosJson.data.bin || "",
                accountNo: payosJson.data.accountNumber || "",
                accountName: payosJson.data.accountName || "",
                transferMemo: payosJson.data.description || description,
                vietQrPayload: payosJson.data.qrCode,
                checkoutUrl: payosJson.data.checkoutUrl || ""
              }
            },
            201,
            corsHeaders
          );
        }

        const result = await createVietQrOrder(store, getBankConfig(env), {
          planCode: String(body.planCode || ""),
          buyerEmail
        });
        return jsonResponse(result, result.status, corsHeaders);
      }

      // 2. Poll Order Status (authenticated by per-order statusToken)
      if (request.method === "GET" && path.startsWith("/api/orders/")) {
        const orderCode = decodeURIComponent(path.slice("/api/orders/".length)).toUpperCase();
        const token = url.searchParams.get("token") || "";
        const order = await store.getOrderByCode(orderCode);
        if (!order || !token || !timingSafeStringEqual(token, order.statusToken)) {
          return jsonResponse({ ok: false, error: "Không tìm thấy đơn hàng hoặc token không hợp lệ." }, 404, corsHeaders);
        }
        return jsonResponse(
          {
            ok: true,
            orderCode: order.orderCode,
            planCode: order.planCode,
            amountVnd: order.amountVnd,
            status: order.status,
            licenseKey: order.status === "paid" ? order.licenseKey : null,
            paidAt: order.paidAt
          },
          200,
          corsHeaders
        );
      }

      // 3a. PayOS Webhook -> Verify HMAC-SHA256 signature -> Auto-generate License Key in D1
      if (request.method === "POST" && path === "/webhook/payos") {
        const checksumKey = env.PAYOS_CHECKSUM_KEY || "";
        if (!checksumKey) {
          return jsonResponse({ error: -1, message: "PAYOS_CHECKSUM_KEY chưa được cấu hình." }, 500, corsHeaders);
        }
        const body = (await request.json().catch(() => ({}))) as {
          code?: string;
          desc?: string;
          success?: boolean;
          data?: Record<string, unknown>;
          signature?: string;
        };

        const validSig = await verifyPayosWebhookSignature(body, checksumKey);
        if (!validSig) {
          return jsonResponse({ error: -1, message: "Invalid PayOS signature" }, 401, corsHeaders);
        }

        const dataObj = body.data || {};
        const orderCodeNum = Number(dataObj.orderCode);
        // PayOS sends a test ping with orderCode=123 when confirming webhook URL in dashboard
        if (orderCodeNum === 123) {
          return jsonResponse({ error: 0, message: "Webhook verified", data: null }, 200, corsHeaders);
        }

        if (body.code !== "00" || body.success === false) {
          return jsonResponse({ error: 0, message: "Ignored non-success status", data: null }, 200, corsHeaders);
        }

        const orderCode = String(dataObj.orderCode || "").trim();
        const order = await store.getOrderByCode(orderCode);
        if (!order) {
          return jsonResponse({ error: 0, message: "Order not found, ignored", data: null }, 200, corsHeaders);
        }

        const txId = String(dataObj.reference || dataObj.paymentLinkId || `PAYOS-${orderCode}`).trim();
        const transferAmount = Number(dataObj.amount || 0);
        const issued = await issueLicenseForPaidOrder(store, order, txId, transferAmount);
        if (!issued.ok) {
          return jsonResponse({ error: -1, message: issued.error, data: null }, issued.status, corsHeaders);
        }
        return jsonResponse({ error: 0, message: "Ok", data: { licenseKey: issued.licenseKey } }, 200, corsHeaders);
      }

      // 3b. SePay / Casso Webhook -> Auto-generate License Key in D1
      if (request.method === "POST" && path === "/webhook/sepay") {
        const secret = env.SEPAY_WEBHOOK_SECRET || "";
        if (!secret) {
          return jsonResponse({ ok: false, error: "SEPAY_WEBHOOK_SECRET chưa được cấu hình." }, 500, corsHeaders);
        }
        const authHeader = request.headers.get("Authorization");
        if (!verifySepayAuthHeader(authHeader, secret)) {
          return jsonResponse({ ok: false, error: "Unauthorized webhook signature." }, 401, corsHeaders);
        }
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const result = await processSepayWebhook(store, body);
        return jsonResponse(result, result.status, corsHeaders);
      }

      // 4. Verify License + Bind Device (Anti-Share)
      if (request.method === "POST" && path === "/api/verify-license") {
        const body = (await request.json().catch(() => ({}))) as {
          licenseKey?: string;
          deviceId?: string;
          deviceLabel?: string;
        };
        const rawKey = String(body.licenseKey || "");
        if (await verifyVipKeyHash(rawKey, env.VIP_LICENSE_HASHES)) {
          return jsonResponse(
            {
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
            },
            200,
            corsHeaders
          );
        }
        const result = await verifyAndBindLicense(store, {
          licenseKey: rawKey,
          deviceId: String(body.deviceId || ""),
          deviceLabel: body.deviceLabel
        });
        return jsonResponse(result, result.status, corsHeaders);
      }

      // 5. Reset Bound Devices (1x per 30 days)
      if (request.method === "POST" && path === "/api/reset-devices") {
        const body = (await request.json().catch(() => ({}))) as {
          licenseKey?: string;
          deviceId?: string;
          deviceLabel?: string;
        };
        const rawKey = String(body.licenseKey || "");
        if (await verifyVipKeyHash(rawKey, env.VIP_LICENSE_HASHES)) {
          return jsonResponse(
            {
              ok: true,
              devicesUsed: 1,
              maxDevices: 99,
              message: "Khóa VIP Owner không giới hạn thiết bị."
            },
            200,
            corsHeaders
          );
        }
        const result = await resetLicenseDevices(store, {
          licenseKey: rawKey,
          deviceId: String(body.deviceId || ""),
          deviceLabel: body.deviceLabel
        });
        return jsonResponse(result, result.status, corsHeaders);
      }

      return jsonResponse({ ok: false, error: "Not found" }, 404, corsHeaders);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : "Internal Worker error" },
        500,
        corsHeaders
      );
    }
  }
};
