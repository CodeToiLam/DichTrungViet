export type WebTranslateDisplayMode = "replace" | "bilingual" | "original";

export interface WebProxyClientConfig {
  targetUrl: string;
  displayMode: WebTranslateDisplayMode;
  styleProfile: "vietphrase" | "google-smooth";
  sourceLang: "auto" | "zh" | "ja" | "en" | "ko";
  isSample?: boolean;
  sampleSlug?: string;
}

const ALLOWED_PORTS = new Set(["", "80", "443", "8080", "8443"]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "0.0.0.0",
]);

/**
 * Normalizes a user-entered website address by prepending https://
 * when no protocol scheme is provided, while preserving explicit schemes
 * so dangerous protocols (javascript:, file:, data:) can be rejected.
 */
export function normalizeUserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }
  return `https://${trimmed}`;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isPrivateIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0 - 255.255.255.255)
  return false;
}

/**
 * Returns true if the given IPv4 or IPv6 literal belongs to a private,
 * loopback, link-local, metadata, multicast, or otherwise non-public range.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx >= 0) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!ip) return true;

  // Direct IPv4 check
  const ipv4 = parseIpv4Octets(ip);
  if (ipv4) {
    return isPrivateIpv4Octets(ipv4);
  }

  // IPv6 check
  if (!ip.includes(":")) {
    return true;
  }

  if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:0" || ip === "0:0:0:0:0:0:0:1") {
    return true;
  }

  // IPv4-mapped IPv6 in dotted form (e.g. ::ffff:127.0.0.1)
  const v4MappedDotted = ip.match(/^(?:0:)*::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4MappedDotted) {
    const mapped = parseIpv4Octets(v4MappedDotted[1]);
    return mapped ? isPrivateIpv4Octets(mapped) : true;
  }

  // IPv4-mapped IPv6 in hex form (e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe)
  const v4MappedHex = ip.match(/^(?:0:)*::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    return isPrivateIpv4Octets([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
  }

  // Expand first hextet for prefix checks
  const firstSegment = ip.split(":")[0];
  if (firstSegment) {
    const firstVal = parseInt(firstSegment, 16);
    if (!Number.isNaN(firstVal)) {
      if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 (Unique Local)
      if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 (Link-local)
      if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 (Multicast)
      if (firstVal === 0x0100 && ip.startsWith("100::")) return true; // 100::/64 Discard
      if (firstVal === 0x2001 && ip.startsWith("2001:db8:")) return true; // Documentation
    }
  }

  // Catch ::0:0:0:1 or other all-zero loopback forms
  const stripped = ip.replace(/[:0]/g, "");
  if (stripped === "" || stripped === "1") {
    return true;
  }

  return false;
}

export type ProxyUrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; error: string };

/**
 * Validates that a user-supplied URL is a safe public HTTP(S) web address.
 * Note: Callers on the server MUST ALSO resolve DNS and validate every
 * returned IP through isPrivateOrReservedIp to prevent DNS rebinding.
 */
export function validateProxyUrl(rawUrl: string): ProxyUrlValidationResult {
  const normalized = normalizeUserUrl(rawUrl);
  if (!normalized) {
    return { ok: false, error: "Vui lòng nhập địa chỉ trang web cần dịch." };
  }
  if (normalized.length > 2048) {
    return { ok: false, error: "Địa chỉ URL quá dài." };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, error: "Địa chỉ URL không hợp lệ. Ví dụ: syosetu.com hoặc example.com" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Chỉ hỗ trợ liên kết trang web HTTP hoặc HTTPS." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "Không hỗ trợ URL chứa thông tin đăng nhập trực tiếp." };
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    return { ok: false, error: "Chỉ hỗ trợ cổng web tiêu chuẩn (80, 443, 8080, 8443)." };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) {
    return { ok: false, error: "Thiếu tên miền trong địa chỉ URL." };
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa")
  ) {
    return { ok: false, error: "Không thể truy cập địa chỉ nội bộ hoặc máy chủ cục bộ." };
  }

  // Block integer / octal / hex IP obfuscations (e.g. http://2130706433 or http://0x7f000001)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return { ok: false, error: "Địa chỉ máy chủ không hợp lệ." };
  }

  // Direct IP literal check (both IPv4 and bracketed/unbracketed IPv6)
  const unbracketedHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (parseIpv4Octets(unbracketedHost) || unbracketedHost.includes(":")) {
    if (isPrivateOrReservedIp(unbracketedHost)) {
      return { ok: false, error: "Không thể truy cập địa chỉ IP nội bộ hoặc riêng tư." };
    }
  } else if (!host.includes(".")) {
    return { ok: false, error: "Tên miền cần có phần mở rộng hợp lệ (ví dụ: .com, .net, .jp)." };
  }

  return { ok: true, url: parsed };
}

/**
 * Detects character encoding from HTTP Content-Type header or HTML <meta> tags
 * so Chinese (GBK/GB18030), Japanese (Shift_JIS/EUC-JP), and Korean pages decode cleanly.
 */
export function detectCharsetFromHeadersAndHtml(
  contentType: string,
  headBytes: Uint8Array
): string {
  const normalizeCharset = (raw: string): string => {
    const c = raw.trim().toLowerCase().replace(/['"]/g, "");
    if (!c) return "utf-8";
    if (c === "gb2312" || c === "gbk" || c === "gb_2312" || c === "gb18030") return "gb18030";
    if (c === "shift_jis" || c === "shift-jis" || c === "sjis" || c === "x-sjis") return "shift_jis";
    if (c === "euc-jp") return "euc-jp";
    if (c === "euc-kr" || c === "ks_c_5601-1987") return "euc-kr";
    if (c === "big5" || c === "big5-hkscs") return "big5";
    if (c === "utf8" || c === "utf-8") return "utf-8";
    return c;
  };

  const headerMatch = contentType.match(/charset\s*=\s*([^\s;]+)/i);
  if (headerMatch?.[1]) {
    return normalizeCharset(headerMatch[1]);
  }

  const probeLen = Math.min(headBytes.length, 4096);
  let asciiHead = "";
  for (let i = 0; i < probeLen; i++) {
    asciiHead += String.fromCharCode(headBytes[i] & 0x7f);
  }

  const metaCharset = asciiHead.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i);
  if (metaCharset?.[1]) {
    return normalizeCharset(metaCharset[1]);
  }

  return "utf-8";
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Safely serializes JSON for embedding inside a <script type="application/json"> tag
 * so untrusted URLs or titles cannot break out of the script tag.
 */
export function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/;
const CJK_OR_KANA_OR_HANGUL_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/;

/**
 * Returns true if a text snippet does not need translation (empty, pure numbers/symbols,
 * URLs, or already Vietnamese without foreign CJK characters).
 */
export function shouldSkipTranslationText(raw: string): boolean {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || text.length < 2) return true;
  if (/^https?:\/\/\S+$/i.test(text)) return true;
  if (/^[\d\s.,:/\-–—|+()[\]{}%$€£¥#@!?*~•·"'`<>_=\\]+$/.test(text)) return true;

  const hasCjk = CJK_OR_KANA_OR_HANGUL_RE.test(text);
  if (!hasCjk && VIETNAMESE_DIACRITIC_RE.test(text)) {
    return true;
  }

  if (!hasCjk && !LATIN_WORD_RE.test(text)) {
    return true;
  }

  return false;
}

const INJECTED_HELPER_CSS = `<style id="vietlens-injected-style">
.vl-bilingual-vi{display:block;margin-top:0.24em;padding-left:0.5em;border-left:2px solid currentColor;color:inherit;opacity:0.86;font-size:0.92em;line-height:1.45;font-weight:500;}
.vl-bilingual-inline{display:inline;margin-left:0.35em;color:inherit;opacity:0.84;font-weight:500;}
.vl-translating{opacity:0.78;transition:opacity 180ms ease;}
</style>`;

/**
 * Rewrites fetched HTML so relative assets resolve against targetUrl,
 * strips restrictive CSP meta tags, and injects the VietLens DOM translator runtime.
 */
export function rewriteHtmlForProxy(
  html: string,
  targetUrl: string,
  config: WebProxyClientConfig
): string {
  // Strip existing <base>, CSP/frame meta tags, and upstream <script> tags
  // so untrusted third-party JS/ads/frame-busters cannot execute on our origin.
  let cleaned = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<base\b[^>]*>/gi, "")
    .replace(
      /<meta\b[^>]*http-equiv\s*=\s*["']?\s*(?:content-security-policy|x-frame-options)\s*["']?[^>]*>/gi,
      ""
    );

  const headPrefix = [
    `<base href="${escapeHtmlAttr(targetUrl)}" target="_self">`,
    `<meta name="referrer" content="no-referrer">`,
    INJECTED_HELPER_CSS,
  ].join("\n");

  const runtimeScripts = [
    `<script id="vietlens-config" type="application/json">${safeJsonForScript(config)}</script>`,
    `<script src="/api/web-translator-client.js" defer></script>`,
  ].join("\n");

  if (/<head\b[^>]*>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<head\b[^>]*>/i, (match) => `${match}\n${headPrefix}`);
  } else if (/<html\b[^>]*>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>\n${headPrefix}\n</head>`);
  } else {
    cleaned = `<!doctype html><html><head>${headPrefix}</head><body>${cleaned}</body></html>`;
  }

  if (/<\/body>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<\/body>/i, () => `${runtimeScripts}\n</body>`);
  } else if (/<\/html>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<\/html>/i, () => `${runtimeScripts}\n</html>`);
  } else {
    cleaned = `${cleaned}\n${runtimeScripts}`;
  }

  return cleaned;
}
