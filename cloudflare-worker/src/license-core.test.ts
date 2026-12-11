import test from "node:test";
import assert from "node:assert/strict";
import { buildVietQrPayload, crc16CcittFalse } from "./vietqr";
import {
  InMemoryLicenseStore,
  RESET_COOLDOWN_MS,
  createVietQrOrder,
  processSepayWebhook,
  resetLicenseDevices,
  verifyAndBindLicense,
  verifySepayAuthHeader,
  verifyVipKeyHash,
  VIP_KEY_SALT
} from "./license-core";
import {
  buildPayosCanonicalData,
  signPayosPaymentRequest,
  verifyPayosWebhookSignature
} from "./payos";

const TEST_BANK = {
  bankBin: "970422",
  bankName: "MB Bank",
  accountNo: "0988888888",
  accountName: "VIETLENS STUDIO"
};

test("buildVietQrPayload produces valid EMVCo NAPAS VietQR string with valid CRC16", () => {
  const qr = buildVietQrPayload({
    bankBin: "970422",
    accountNo: "0988888888",
    amountVnd: 49000,
    memo: "VL1234ABCD"
  });
  assert.ok(qr.startsWith("000201010212"));
  assert.ok(qr.includes("A000000727"));
  assert.ok(qr.includes("5303704")); // VND
  assert.ok(qr.includes("540549000"));
  assert.ok(qr.includes("VL1234ABCD"));
  const body = qr.slice(0, -4);
  const crc = qr.slice(-4);
  assert.equal(crc, crc16CcittFalse(body));
});

test("SePay webhook auth header validation rejects missing or wrong secrets", () => {
  assert.equal(verifySepayAuthHeader(null, "secret123"), false);
  assert.equal(verifySepayAuthHeader("Apikey wrong", "secret123"), false);
  assert.equal(verifySepayAuthHeader("Apikey secret123", "secret123"), true);
  assert.equal(verifySepayAuthHeader("Bearer secret123", "secret123"), true);
});

test("End-to-end VietQR order -> SePay webhook -> License issue -> Idempotency -> Underpayment rejection", async () => {
  const store = new InMemoryLicenseStore();

  // Invalid email rejected
  const badEmail = await createVietQrOrder(store, TEST_BANK, {
    planCode: "byok_lifetime",
    buyerEmail: "not-an-email"
  });
  assert.equal(badEmail.ok, false);

  // Valid order
  const created = await createVietQrOrder(store, TEST_BANK, {
    planCode: "byok_lifetime",
    buyerEmail: "reader@vietlens.vn"
  });
  assert.equal(created.ok, true);
  const code = created.order.orderCode;

  // Underpayment must be rejected
  const underpaid = await processSepayWebhook(store, {
    id: "tx-underpaid",
    transferType: "in",
    transferAmount: 20000,
    content: `Thanh toan ${code}`
  });
  assert.equal(underpaid.ok, false);
  assert.equal(underpaid.status, 422);

  // Exact payment issues license
  const paid = await processSepayWebhook(store, {
    id: "tx-99001",
    transferType: "in",
    transferAmount: 49000,
    content: `MBVCB ${code} chuyen tien`
  });
  assert.equal(paid.ok, true);
  assert.match(paid.licenseKey!, /^VL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  // Replaying exact same SePay webhook txId is idempotent and returns same key
  const replay = await processSepayWebhook(store, {
    id: "tx-99001",
    transferType: "in",
    transferAmount: 49000,
    content: `MBVCB ${code}`
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.licenseKey, paid.licenseKey);
});

test("Anti-share device binding blocks 4th device and enforces 30-day reset cooldown", async () => {
  const store = new InMemoryLicenseStore();
  const baseTime = 1_760_000_000_000;

  const created = await createVietQrOrder(
    store,
    TEST_BANK,
    { planCode: "byok_lifetime", buyerEmail: "buyer@vietlens.vn" },
    baseTime
  );
  assert.equal(created.ok, true);

  const paid = await processSepayWebhook(
    store,
    {
      id: "tx-anti-share",
      transferType: "in",
      transferAmount: 49000,
      content: created.order.orderCode
    },
    baseTime
  );
  assert.equal(paid.ok, true);
  const key = paid.licenseKey!;

  // Bind 3 devices
  for (let i = 1; i <= 3; i++) {
    const res = await verifyAndBindLicense(
      store,
      { licenseKey: key, deviceId: `vl-dev-00000${i}`, deviceLabel: `Laptop ${i}` },
      baseTime + i * 1000
    );
    assert.equal(res.ok, true);
    assert.equal(res.devicesUsed, i);
  }

  // Re-verifying existing device #2 still succeeds and keeps count at 3
  const recheck = await verifyAndBindLicense(
    store,
    { licenseKey: key, deviceId: "vl-dev-000002", deviceLabel: "Laptop 2" },
    baseTime + 5000
  );
  assert.equal(recheck.ok, true);
  assert.equal(recheck.devicesUsed, 3);

  // 4th device MUST be blocked with DEVICE_LIMIT_REACHED
  const fourth = await verifyAndBindLicense(
    store,
    { licenseKey: key, deviceId: "vl-dev-000004", deviceLabel: "Shared Stranger PC" },
    baseTime + 6000
  );
  assert.equal(fourth.ok, false);
  assert.equal(fourth.status, 403);
  assert.equal(fourth.code, "DEVICE_LIMIT_REACHED");
  assert.equal(fourth.resetAvailable, true);

  // First reset clears old devices and binds device #4
  const reset1 = await resetLicenseDevices(
    store,
    { licenseKey: key, deviceId: "vl-dev-000004", deviceLabel: "New Main PC" },
    baseTime + 10_000
  );
  assert.equal(reset1.ok, true);
  assert.equal(reset1.devicesUsed, 1);

  // Second reset 2 days later MUST be blocked by 30-day cooldown
  const reset2 = await resetLicenseDevices(
    store,
    { licenseKey: key, deviceId: "vl-dev-000005" },
    baseTime + 2 * 24 * 60 * 60 * 1000
  );
  assert.equal(reset2.ok, false);
  assert.equal(reset2.status, 429);
  assert.equal(reset2.code, "RESET_COOLDOWN");

  // Reset after 31 days succeeds
  const reset3 = await resetLicenseDevices(
    store,
    { licenseKey: key, deviceId: "vl-dev-000005" },
    baseTime + RESET_COOLDOWN_MS + 60_000
  );
  assert.equal(reset3.ok, true);
});

test("BYOK Lifetime plan enforces 0đ API cost (dailyQuota = 0) and rejects unknown plan codes", async () => {
  const store = new InMemoryLicenseStore();
  const now = 1_760_000_000_000;

  const badPlan = await createVietQrOrder(
    store,
    TEST_BANK,
    { planCode: "pro_yearly", buyerEmail: "reader@vietlens.vn" },
    now
  );
  assert.equal(badPlan.ok, false);

  const byokOrder = await createVietQrOrder(
    store,
    TEST_BANK,
    { planCode: "byok_lifetime", buyerEmail: "byok@vietlens.vn" },
    now
  );
  assert.equal(byokOrder.ok, true);
  assert.equal(byokOrder.order.amountVnd, 49000);

  const byokPaid = await processSepayWebhook(
    store,
    { id: "tx-byok-1", transferType: "in", transferAmount: 49000, content: byokOrder.order.orderCode },
    now
  );
  assert.equal(byokPaid.ok, true);

  const check = await verifyAndBindLicense(
    store,
    { licenseKey: byokPaid.licenseKey!, deviceId: "vl-dev-byok-01" },
    now
  );
  assert.equal(check.ok, true);
  assert.equal(check.dailyQuota, 0);
  assert.equal(check.expiresAt, null);
});

test("PayOS HMAC-SHA256 request signing & webhook verification accept valid payloads and reject tampered data", async () => {
  const checksumKey = "test-payos-checksum-key-123";
  const reqSig = await signPayosPaymentRequest(
    {
      amount: 49000,
      cancelUrl: "https://vietlens.pages.dev/#thanh-toan-vietqr",
      description: "VietLens 123456789",
      orderCode: 123456789,
      returnUrl: "https://vietlens.pages.dev/#thanh-toan-vietqr"
    },
    checksumKey
  );
  assert.equal(reqSig.length, 64);

  const sampleData = {
    orderCode: 123456789,
    amount: 49000,
    description: "VietLens 123456789",
    reference: "FT263440001"
  };
  const validSig = await signPayosPaymentRequest(
    {
      amount: 49000,
      cancelUrl: "",
      description: "VietLens 123456789",
      orderCode: 123456789,
      returnUrl: ""
    },
    checksumKey
  );
  assert.ok(validSig.length === 64);

  // Compute exact webhook signature over sorted sampleData keys
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(checksumKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const canonical = buildPayosCanonicalData(sampleData);
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(canonical));
  const webhookSig = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");

  assert.equal(await verifyPayosWebhookSignature({ data: sampleData, signature: webhookSig }, checksumKey), true);
  assert.equal(
    await verifyPayosWebhookSignature({ data: { ...sampleData, amount: 1000 }, signature: webhookSig }, checksumKey),
    false
  );
});

test("verifyVipKeyHash validates salted SHA-256 VIP hashes and rejects wrong keys", async () => {
  const syntheticVip = "VL-VIP-TEST-0001-0002-0003-0004";
  const dig = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${VIP_KEY_SALT}:${syntheticVip}`)
  );
  const hashHex = Array.from(new Uint8Array(dig), (b) => b.toString(16).padStart(2, "0")).join("");

  assert.equal(await verifyVipKeyHash(syntheticVip.toLowerCase(), hashHex), true);
  assert.equal(await verifyVipKeyHash("VL-WRONG-KEY-1234-5678", hashHex), false);
  assert.equal(await verifyVipKeyHash(syntheticVip, ""), false);
});
