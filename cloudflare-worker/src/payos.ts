/**
 * VietLens 2.0 — PayOS API v2 & Webhook HMAC-SHA256 Utilities (Cloudflare Workers Web Crypto)
 */
import { timingSafeStringEqual } from "./license-core";

export function buildPayosCanonicalData(data: Record<string, unknown>): string {
  const sortedKeys = Object.keys(data).sort();
  return sortedKeys
    .map((key) => {
      let value = data[key];
      if (value === undefined || value === null) {
        value = "";
      } else if (typeof value === "object") {
        value = JSON.stringify(value);
      }
      return `${key}=${value}`;
    })
    .join("&");
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signPayosPaymentRequest(
  params: {
    amount: number;
    cancelUrl: string;
    description: string;
    orderCode: number;
    returnUrl: string;
  },
  checksumKey: string
): Promise<string> {
  const canonical = buildPayosCanonicalData({
    amount: params.amount,
    cancelUrl: params.cancelUrl,
    description: params.description,
    orderCode: params.orderCode,
    returnUrl: params.returnUrl
  });
  return hmacSha256Hex(checksumKey, canonical);
}

export async function verifyPayosWebhookSignature(
  payload: { data?: Record<string, unknown>; signature?: string } | null | undefined,
  checksumKey: string
): Promise<boolean> {
  if (!payload || !payload.data || typeof payload.data !== "object") return false;
  if (!payload.signature || typeof payload.signature !== "string" || !checksumKey) return false;

  const canonical = buildPayosCanonicalData(payload.data);
  const expected = await hmacSha256Hex(checksumKey, canonical);
  return timingSafeStringEqual(expected.toLowerCase(), payload.signature.trim().toLowerCase());
}

export function generatePayosNumericOrderCode(nowMs: number = Date.now()): number {
  const suffix = Math.floor(100 + Math.random() * 900);
  const base = String(nowMs).slice(-9);
  return Number(`${base}${suffix}`);
}
