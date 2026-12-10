/**
 * VietLens 2.0 — Production Cloudflare Worker + D1 (SQLite) API
 *
 * Routes:
 *   POST /api/orders              -> Creates pending VietQR order (returns QR payload + statusToken)
 *   GET  /api/orders/:orderCode   -> Polls order status (requires ?token=<statusToken>)
 *   POST /webhook/sepay           -> Verifies SePay/Casso webhook secret -> issues License Key in D1
 *   POST /api/verify-license      -> Validates licenseKey + binds deviceId (anti-share max 3 devices)
 *   POST /api/reset-devices       -> Resets bound devices (max 1 time per 30 days)
 *   POST /api/proxy/translate     -> Pro Plan proxy: hides Worker GEMINI_API_KEY + enforces daily quota
 */

import {
  BankConfig,
  LicenseDeviceRecord,
  LicenseRecord,
  LicenseStore,
  OrderRecord,
  PlanCode,
  checkAndConsumeProQuota,
  createVietQrOrder,
  processSepayWebhook,
  resetLicenseDevices,
  timingSafeStringEqual,
  verifyAndBindLicense,
  verifySepayAuthHeader
} from "./license-core";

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
  SEPAY_WEBHOOK_SECRET?: string;
  GEMINI_API_KEY?: string;
  VIETQR_BANK_BIN?: string;
  VIETQR_BANK_NAME?: string;
  VIETQR_ACCOUNT_NO?: string;
  VIETQR_ACCOUNT_NAME?: string;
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

function pickGeminiModels(aiQuality?: string): string[] {
  if (aiQuality === "pro") {
    return ["gemini-4-hydrogen", "gemini-3.5-flash-lite"];
  }
  return ["gemini-3.5-flash-lite", "gemini-4-hydrogen"];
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
      // 1. Create VietQR Order
      if (request.method === "POST" && path === "/api/orders") {
        const body = (await request.json().catch(() => ({}))) as {
          planCode?: string;
          buyerEmail?: string;
        };
        const result = await createVietQrOrder(store, getBankConfig(env), {
          planCode: String(body.planCode || ""),
          buyerEmail: String(body.buyerEmail || "")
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

      // 3. SePay / Casso Webhook -> Auto-generate License Key in D1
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
        const result = await verifyAndBindLicense(store, {
          licenseKey: String(body.licenseKey || ""),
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
        const result = await resetLicenseDevices(store, {
          licenseKey: String(body.licenseKey || ""),
          deviceId: String(body.deviceId || ""),
          deviceLabel: body.deviceLabel
        });
        return jsonResponse(result, result.status, corsHeaders);
      }

      // 6. Pro Plan Translation Proxy (Hides GEMINI_API_KEY on Worker + Daily Quota)
      if (request.method === "POST" && path === "/api/proxy/translate") {
        if (!env.GEMINI_API_KEY) {
          return jsonResponse({ ok: false, error: "Pro Proxy chưa cấu hình GEMINI_API_KEY." }, 503, corsHeaders);
        }
        const body = (await request.json().catch(() => ({}))) as {
          licenseKey?: string;
          deviceId?: string;
          deviceLabel?: string;
          task?: "text" | "manga-image";
          systemInstruction?: string;
          userPrompt?: string;
          imageBase64?: string;
          mimeType?: string;
          aiQuality?: string;
        };

        if (body.imageBase64 && body.imageBase64.length > 5_500_000) {
          return jsonResponse({ ok: false, error: "Ảnh vượt quá giới hạn 4MB cho mỗi mảnh cắt." }, 413, corsHeaders);
        }

        const quotaCheck = await checkAndConsumeProQuota(store, {
          licenseKey: String(body.licenseKey || ""),
          deviceId: String(body.deviceId || ""),
          deviceLabel: body.deviceLabel
        });
        if (!quotaCheck.ok) {
          return jsonResponse(quotaCheck, quotaCheck.status, corsHeaders);
        }

        const models = pickGeminiModels(body.aiQuality);
        const parts: Array<Record<string, unknown>> = [];
        if (body.task === "manga-image" && body.imageBase64) {
          parts.push({
            inlineData: {
              mimeType: body.mimeType || "image/jpeg",
              data: body.imageBase64
            }
          });
        }
        parts.push({ text: String(body.userPrompt || "") });

        let usedModel = models[0];
        let parsedResult: unknown = null;
        let lastErrorMsg = "Upstream Gemini error";

        for (const model of models) {
          usedModel = model;
          const geminiResp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: body.systemInstruction
                  ? { parts: [{ text: body.systemInstruction }] }
                  : undefined,
                contents: [{ role: "user", parts }],
                generationConfig: { responseMimeType: "application/json" }
              })
            }
          );

          const geminiData = (await geminiResp.json().catch(() => ({}))) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            error?: { message?: string };
          };

          if (!geminiResp.ok) {
            lastErrorMsg = geminiData.error?.message || `Upstream Gemini error ${geminiResp.status}`;
            continue;
          }

          const rawText = (geminiData.candidates?.[0]?.content?.parts || [])
            .map((p) => p.text || "")
            .join("")
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/```\s*$/i, "")
            .trim();

          try {
            parsedResult = JSON.parse(rawText || "{}");
            break;
          } catch {
            lastErrorMsg = "AI trả về dữ liệu JSON không hợp lệ.";
          }
        }

        if (parsedResult === null) {
          return jsonResponse({ ok: false, error: lastErrorMsg }, 502, corsHeaders);
        }

        return jsonResponse(
          {
            ok: true,
            model: usedModel,
            result: parsedResult,
            remainingToday: quotaCheck.remainingToday,
            dailyQuota: quotaCheck.dailyQuota
          },
          200,
          corsHeaders
        );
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
