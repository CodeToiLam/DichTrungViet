import assert from "node:assert/strict";
import test from "node:test";
import {
  detectCharsetFromHeadersAndHtml,
  isPrivateOrReservedIp,
  normalizeUserUrl,
  rewriteHtmlForProxy,
  safeJsonForScript,
  shouldSkipTranslationText,
  validateProxyUrl,
} from "./webProxyUtils.ts";

test("normalizeUserUrl adds https:// to bare domains but preserves explicit schemes", () => {
  assert.equal(normalizeUserUrl("asfaf.com"), "https://asfaf.com");
  assert.equal(normalizeUserUrl("  syosetu.com/n1234  "), "https://syosetu.com/n1234");
  assert.equal(normalizeUserUrl("http://example.com/list"), "http://example.com/list");
  assert.equal(normalizeUserUrl("javascript:alert(1)"), "javascript:alert(1)");
  assert.equal(normalizeUserUrl("file:///etc/passwd"), "file:///etc/passwd");
});

test("isPrivateOrReservedIp blocks loopback, RFC1918, metadata, CGNAT, and IPv6 private ranges", () => {
  const blocked = [
    "127.0.0.1",
    "127.10.20.30",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.5",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "fe80::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "ff02::1",
  ];

  for (const ip of blocked) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }

  const allowed = ["93.184.216.34", "1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:2800:220:1:248:1893:25c8:1946"];
  for (const ip of allowed) {
    assert.equal(isPrivateOrReservedIp(ip), false, `Expected ${ip} to be public`);
  }
});

test("validateProxyUrl rejects dangerous protocols, internal hosts, and private IPs", () => {
  const invalidUrls = [
    "",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    "http://localhost:3000/api/health",
    "http://127.0.0.1:8080/",
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://10.0.0.5/admin",
    "http://192.168.0.1/",
    "http://[::1]/",
    "http://2130706433/",
    "https://user:pass@example.com/",
    "https://example.com:22/",
    "http://intranet/",
  ];

  for (const url of invalidUrls) {
    const res = validateProxyUrl(url);
    assert.equal(res.ok, false, `Expected URL to be rejected: ${url}`);
  }

  const valid = validateProxyUrl("asfaf.com/truyen/list?page=2");
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.url.href, "https://asfaf.com/truyen/list?page=2");
  }
});

test("detectCharsetFromHeadersAndHtml detects GBK/GB18030 and Shift_JIS accurately", () => {
  const empty = new Uint8Array();
  assert.equal(detectCharsetFromHeadersAndHtml("text/html; charset=gbk", empty), "gb18030");
  assert.equal(detectCharsetFromHeadersAndHtml("text/html; charset=Shift_JIS", empty), "shift_jis");

  const metaHtml = new TextEncoder().encode(
    '<html><head><meta charset="gb2312"><title>Test</title></head></html>'
  );
  assert.equal(detectCharsetFromHeadersAndHtml("text/html", metaHtml), "gb18030");
});

test("safeJsonForScript neutralizes </script> breakout payloads", () => {
  const serialized = safeJsonForScript({ url: 'https://example.com/</script><script>alert(1)</script>' });
  assert.equal(serialized.includes("</script>"), false);
  assert.equal(serialized.includes("\\u003c/script\\u003e"), true);
});

test("rewriteHtmlForProxy strips CSP/base/upstream scripts, injects base href and translator runtime cleanly", () => {
  const rawHtml = `<!doctype html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'">
  <base href="https://old.example/">
  <script>alert('untrusted')</script>
  <title>Novel List</title>
</head>
<body>
  <h1>第一话 剑气冲霄</h1>
</body>
</html>`;

  const rewritten = rewriteHtmlForProxy(rawHtml, "https://novels.example.com/list/", {
    targetUrl: "https://novels.example.com/list/",
    displayMode: "replace",
    styleProfile: "vietphrase",
    sourceLang: "auto",
  });

  assert.equal(rewritten.includes("Content-Security-Policy"), false);
  assert.equal(rewritten.includes("alert('untrusted')"), false);
  assert.equal(rewritten.includes('href="https://old.example/"'), false);
  assert.equal(rewritten.includes('<base href="https://novels.example.com/list/" target="_self">'), true);
  assert.equal(rewritten.includes('src="/api/web-translator-client.js"'), true);
  assert.equal(rewritten.includes('id="vietlens-config"'), true);
});

test("shouldSkipTranslationText filters numbers, URLs, and Vietnamese text while keeping CJK/English", () => {
  assert.equal(shouldSkipTranslationText("123,456"), true);
  assert.equal(shouldSkipTranslationText("https://example.com/abc"), true);
  assert.equal(shouldSkipTranslationText("Chương 12: Kiếm khí xung thiên"), true);
  assert.equal(shouldSkipTranslationText("第12章 剑气冲霄"), false);
  assert.equal(shouldSkipTranslationText("異世界転生ファンタジー"), false);
  assert.equal(shouldSkipTranslationText("Latest Fantasy Releases"), false);
});
