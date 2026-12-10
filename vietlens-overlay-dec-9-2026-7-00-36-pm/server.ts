import "dotenv/config";
import dns from "dns/promises";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  detectCharsetFromHeadersAndHtml,
  escapeHtmlAttr,
  isPrivateOrReservedIp,
  rewriteHtmlForProxy,
  validateProxyUrl,
  type WebTranslateDisplayMode,
} from "./src/utils/webProxyUtils.ts";
import { WEB_TRANSLATOR_CLIENT_JS } from "./src/server/webTranslatorClientScript.ts";
import {
  renderSampleMangaListHtml,
  renderSampleNovelChapterHtml,
} from "./src/server/webSamplePages.ts";
import {
  buildZipArchive,
  isAllowedExtensionOrigin,
  type ZipInputFile,
} from "./src/utils/zipBuilder.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_DIR = path.resolve(__dirname, "..", "VietLensExtension");

function collectExtensionFiles(rootDir: string, currentRel = ""): ZipInputFile[] {
  const result: ZipInputFile[] = [];
  const fullDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  if (!fs.existsSync(fullDir)) return result;

  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    const fullPath = path.join(rootDir, relPath);
    if (entry.isDirectory()) {
      result.push(...collectExtensionFiles(rootDir, relPath));
    } else if (entry.isFile()) {
      result.push({
        name: `VietLensExtension/${relPath}`,
        data: new Uint8Array(fs.readFileSync(fullPath)),
      });
    }
  }
  return result;
}

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

interface GlossaryTerm {
  source: string;
  target: string;
}

interface TranslateFrameBody {
  imageBase64?: string;
  mimeType?: string;
  mode?: "game" | "manga" | "app";
  sourceLang?: "auto" | "zh" | "ja" | "en" | "ko";
  styleProfile?: "vietphrase" | "google-smooth";
  glossary?: GlossaryTerm[];
}

function buildFastSystemInstruction(
  mode: "game" | "manga" | "app",
  sourceLang: string,
  styleProfile: "vietphrase" | "google-smooth",
  glossary: GlossaryTerm[]
): string {
  const modeHint: Record<"game" | "manga" | "app", string> = {
    game: "Ảnh game/phụ đề: dịch gọn, mượt, tự nhiên theo thoại game Việt.",
    manga: "Ảnh truyện tranh (manga/manhua): dịch tự nhiên, đúng ngữ khí nhân vật, ngắn gọn vừa bóng thoại.",
    app: "Ảnh ứng dụng/web: dịch rõ ràng, chuẩn thuật ngữ phần mềm phổ thông.",
  };

  const styleHint =
    styleProfile === "vietphrase"
      ? [
          "Phong cách dịch:",
          "- Tiếng Trung (ZH): dịch mượt kiểu VietPhrase tinh chỉnh (giữ sắc thái Hán-Việt tự nhiên như ta/ngươi/đạo hữu/tiền bối/chiêu thức khi hợp ngữ cảnh, câu tiếng Việt trôi chảy tuyệt đối không dịch thô từng chữ).",
          "- Tiếng Anh (EN): dịch tự nhiên, dễ hiểu, sát nghĩa kiểu Google Dịch hiện đại.",
          "- Tiếng Nhật/Hàn (JA/KO): dịch tự nhiên, thoáng nghĩa, ngắn gọn.",
        ].join("\n")
      : "Phong cách dịch: tự nhiên, sát nghĩa, dễ đọc kiểu Google Dịch hiện đại, không thô cứng.";

  const langHint =
    sourceLang === "auto"
      ? "Tự phát hiện ngôn ngữ gốc (ZH, JA, EN, KO)."
      : `Ưu tiên nhận diện ngôn ngữ: ${sourceLang.toUpperCase()}.`;

  const glossaryBlock =
    glossary.length > 0
      ? `\nTừ điển bắt buộc:\n${glossary
          .slice(0, 35)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  return [
    "Bạn là bộ máy OCR + dịch phủ siêu tốc sang tiếng Việt.",
    modeHint[mode],
    styleHint,
    langHint,
    "QUAN TRỌNG VỀ GOM KHỐI: Bắt buộc gom các dòng chữ liền kề trong cùng một đoạn văn, hộp thoại hoặc bóng thoại thành DUY NHẤT 1 khối thống nhất (KHÔNG tách 3–4 dòng liền nhau của cùng 1 đoạn thành 3–4 ô rời rạc). Chỉ tách riêng khi là tiêu đề khác cỡ chữ, cột riêng biệt hoặc ô giao diện cách xa nhau.",
    "Tọa độ khung chữ chuẩn hóa 0..1000: ymin, xmin, ymax, xmax bám thật sát vùng chữ gốc (không mở rộng thừa sang vùng trống xung quanh). Trả về thêm `lc` là số dòng chữ gốc nằm trong khối đó.",
    "Bỏ qua ký tự nhiễu hoặc văn bản đã là tiếng Việt.",
    glossaryBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

function isTransientOverloadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("500") ||
    msg.includes("DEADLINE_EXCEEDED") ||
    msg.includes("ECONNRESET")
  );
}

function formatFriendlyVietnameseError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (raw.includes("PERMISSION_DENIED") || raw.includes("API_KEY_INVALID")) {
    return {
      status: 403,
      message: "Khóa API Gemini không hợp lệ. Vui lòng kiểm tra mục Settings > Secrets.",
    };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429")) {
    return {
      status: 429,
      message: "Đang chạm giới hạn lượt gọi nhanh. Hệ thống sẽ thử lại sau vài giây.",
    };
  }
  if (isTransientOverloadError(err)) {
    return {
      status: 503,
      message: "Máy chủ AI đang quá tải tạm thời (đã tự động thử mô hình dự phòng). Vui lòng bấm quét lại sau 2–3 giây.",
    };
  }
  return {
    status: 500,
    message: "Không thể dịch khung hình lúc này. Vui lòng thử lại.",
  };
}

const OCR_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    blocks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          s: { type: Type.STRING, description: "Nguyên văn gốc của cả đoạn đã gom" },
          t: { type: Type.STRING, description: "Bản dịch tiếng Việt mượt, gọn" },
          l: { type: Type.STRING, description: "Mã ngôn ngữ: ZH, JA, EN, KO" },
          lc: { type: Type.INTEGER, description: "Số dòng chữ gốc trong khối này (>= 1)" },
          y1: { type: Type.INTEGER, description: "ymin 0..1000" },
          x1: { type: Type.INTEGER, description: "xmin 0..1000" },
          y2: { type: Type.INTEGER, description: "ymax 0..1000" },
          x2: { type: Type.INTEGER, description: "xmax 0..1000" },
        },
        required: ["s", "t", "l", "y1", "x1", "y2", "x2"],
      },
    },
  },
  required: ["blocks"],
};

async function callFastVisionOcr(params: {
  cleanedBase64: string;
  mimeType: string;
  systemInstruction: string;
}) {
  // Ordered by lowest latency first: gemini-3.5-flash-lite (MINIMAL thinking = instant),
  // automatic fallback to gemini-4-hydrogen (LOW thinking).
  const attempts: Array<{
    model: string;
    thinkingLevel: ThinkingLevel;
    delayBeforeMs: number;
    label: string;
  }> = [
    {
      model: "gemini-3.5-flash-lite",
      thinkingLevel: ThinkingLevel.MINIMAL,
      delayBeforeMs: 0,
      label: "Flash Lite",
    },
    {
      model: "gemini-4-hydrogen",
      thinkingLevel: ThinkingLevel.LOW,
      delayBeforeMs: 250,
      label: "Flash 4",
    },
  ];

  let lastError: unknown = null;

  for (const attempt of attempts) {
    if (attempt.delayBeforeMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, attempt.delayBeforeMs));
    }
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.cleanedBase64,
              },
            },
            {
              text: "OCR mọi khối chữ ngoại ngữ kèm tọa độ 0..1000 và dịch nhanh mượt sang tiếng Việt.",
            },
          ],
        },
        config: {
          systemInstruction: params.systemInstruction,
          thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
          responseMimeType: "application/json",
          responseSchema: OCR_RESPONSE_SCHEMA,
        },
      });

      return { response, engineLabel: attempt.label };
    } catch (err) {
      lastError = err;
      console.warn(
        `[translate-frame] ${attempt.model} failed (${err instanceof Error ? err.message.slice(0, 120) : err}), trying fallback...`
      );
    }
  }

  throw lastError;
}

const TEXT_BATCH_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    translations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Danh sách bản dịch tiếng Việt tương ứng đúng thứ tự và số lượng phần tử đầu vào.",
    },
  },
  required: ["translations"],
};

interface CachedTextTranslation {
  value: string;
  expiresAt: number;
}

const SERVER_TEXT_CACHE = new Map<string, CachedTextTranslation>();
const SERVER_TEXT_CACHE_MAX = 2500;
const SERVER_TEXT_CACHE_TTL_MS = 30 * 60 * 1000;

function getCachedText(key: string): string | null {
  const entry = SERVER_TEXT_CACHE.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    SERVER_TEXT_CACHE.delete(key);
    return null;
  }
  // Refresh LRU recency
  SERVER_TEXT_CACHE.delete(key);
  SERVER_TEXT_CACHE.set(key, entry);
  return entry.value;
}

function setCachedText(key: string, value: string): void {
  if (SERVER_TEXT_CACHE.size >= SERVER_TEXT_CACHE_MAX) {
    const oldestKey = SERVER_TEXT_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      SERVER_TEXT_CACHE.delete(oldestKey);
    }
  }
  SERVER_TEXT_CACHE.set(key, {
    value,
    expiresAt: Date.now() + SERVER_TEXT_CACHE_TTL_MS,
  });
}

function buildWebTextSystemInstruction(
  sourceLang: string,
  styleProfile: "vietphrase" | "google-smooth",
  glossary: GlossaryTerm[]
): string {
  const styleHint =
    styleProfile === "vietphrase"
      ? [
          "Phong cách dịch web/truyện:",
          "- Tiếng Trung (ZH): dịch mượt kiểu VietPhrase tinh chỉnh (giữ tên riêng Hán-Việt chuẩn, văn phong tự nhiên như bản dịch truyện chuyên nghiệp, không dịch thô từng từ).",
          "- Tiếng Nhật/Hàn/Anh (JA/KO/EN): dịch tự nhiên, gọn gàng, sát nghĩa, đúng sắc thái truyện và giao diện web.",
        ].join("\n")
      : "Phong cách dịch: tự nhiên, trong sáng, sát nghĩa kiểu Google Dịch hiện đại.";

  const langHint =
    sourceLang === "auto"
      ? "Tự động nhận diện ngôn ngữ gốc của từng đoạn (ZH, JA, EN, KO)."
      : `Ưu tiên ngôn ngữ gốc: ${sourceLang.toUpperCase()}.`;

  const glossaryBlock =
    glossary.length > 0
      ? `\nTừ điển bắt buộc (ưu tiên giữ đúng tên/thuật ngữ):\n${glossary
          .slice(0, 40)
          .map((g) => `${g.source} => ${g.target}`)
          .join("\n")}`
      : "";

  return [
    "Bạn là bộ máy dịch nội dung trang web và truyện chữ/truyện tranh trực tiếp sang tiếng Việt.",
    styleHint,
    langHint,
    "QUY TẮC BẮT BUỘC:",
    "1. Đầu vào là mảng JSON gồm N đoạn chữ tách từ DOM trang web. Bắt buộc trả về mảng `translations` có ĐÚNG N phần tử theo ĐÚNG thứ tự.",
    "2. Giữ độ dài gọn hợp lý cho tiêu đề, nút bấm, nhãn danh mục để không làm vỡ bố cục thẻ web.",
    "3. Không thêm lời giải thích, không ghép nhiều phần tử lại với nhau. Nếu phần tử nào đã là tiếng Việt hoặc chỉ là ký hiệu, giữ nguyên.",
    glossaryBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

async function callFastBatchTextTranslate(params: {
  texts: string[];
  systemInstruction: string;
}): Promise<string[]> {
  const attempts: Array<{
    model: string;
    thinkingLevel: ThinkingLevel;
    delayBeforeMs: number;
  }> = [
    { model: "gemini-3.5-flash-lite", thinkingLevel: ThinkingLevel.MINIMAL, delayBeforeMs: 0 },
    { model: "gemini-4-hydrogen", thinkingLevel: ThinkingLevel.LOW, delayBeforeMs: 200 },
  ];

  const payloadPrompt = `Dịch đúng ${params.texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(params.texts)}`;
  let lastError: unknown = null;

  for (const attempt of attempts) {
    if (attempt.delayBeforeMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, attempt.delayBeforeMs));
    }
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: payloadPrompt,
        config: {
          systemInstruction: params.systemInstruction,
          thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
          responseMimeType: "application/json",
          responseSchema: TEXT_BATCH_RESPONSE_SCHEMA,
        },
      });

      const raw = (response.text ?? "{}").trim();
      const parsed = JSON.parse(raw) as { translations?: unknown };
      if (!Array.isArray(parsed.translations)) {
        throw new Error("Invalid translations array");
      }
      const translatedList: unknown[] = parsed.translations;
      return params.texts.map((src, idx) => {
        const item = translatedList[idx];
        return typeof item === "string" && item.trim().length > 0 ? item.trim() : src;
      });
    } catch (err) {
      lastError = err;
      console.warn(
        `[translate-texts] ${attempt.model} failed (${err instanceof Error ? err.message.slice(0, 120) : err}), trying fallback...`
      );
    }
  }

  throw lastError;
}

async function assertPublicHostDns(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // If literal IP, validate directly without DNS lookup
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("Không thể truy cập địa chỉ IP nội bộ hoặc riêng tư.");
    }
    return;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Không tìm thấy tên miền "${host}". Vui lòng kiểm tra lại địa chỉ trang web.`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`Tên miền "${host}" không phân giải được địa chỉ máy chủ.`);
  }

  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("Trang web trỏ tới địa chỉ nội bộ bị chặn vì lý do an toàn.");
    }
  }
}

const MAX_PROXY_REDIRECTS = 5;
const MAX_PROXY_BODY_BYTES = 5 * 1024 * 1024; // 5MB cap

async function fetchPublicHtmlWithRedirects(initialUrl: URL): Promise<{
  finalUrl: string;
  contentType: string;
  status: number;
  bodyBytes: Uint8Array;
}> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_PROXY_REDIRECTS; hop++) {
    await assertPublicHostDns(currentUrl);

    const response = await fetch(currentUrl.href, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7,vi;q=0.6",
        "Cache-Control": "no-cache",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Trang web chuyển hướng không có địa chỉ đích.");
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(location, currentUrl).href;
      } catch {
        throw new Error("Địa chỉ chuyển hướng không hợp lệ.");
      }
      const checked = validateProxyUrl(nextRaw);
      if (!checked.ok) {
        throw new Error(checked.error);
      }
      currentUrl = checked.url;
      continue;
    }

    const contentType = response.headers.get("content-type") ?? "";
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_PROXY_BODY_BYTES) {
      throw new Error("Trang web vượt quá giới hạn dung lượng 5MB.");
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_PROXY_BODY_BYTES) {
            reader.cancel().catch(() => {});
            throw new Error("Trang web vượt quá giới hạn dung lượng 5MB.");
          }
          chunks.push(value);
        }
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      finalUrl: currentUrl.href,
      contentType,
      status: response.status,
      bodyBytes: merged,
    };
  }

  throw new Error("Trang web chuyển hướng quá nhiều lần.");
}

function renderProxyErrorHtml(title: string, detail: string, rawUrl?: string): string {
  const safeTitle = escapeHtmlAttr(title);
  const safeDetail = escapeHtmlAttr(detail);
  const safeUrl = rawUrl ? escapeHtmlAttr(rawUrl) : "";

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #f8fafc;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 24px;
    }
    .box {
      max-width: 520px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 24px;
    }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0 0 12px; font-size: 14px; color: #475569; line-height: 1.55; }
    .url {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #64748b;
      word-break: break-all;
      background: #f1f5f9;
      padding: 8px 10px;
      border-radius: 6px;
      margin-bottom: 14px;
    }
    .tip {
      font-size: 12.5px;
      color: #334155;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      padding: 10px 12px;
      border-radius: 8px;
    }
  </style>
</head>
<body>
  <div class="box">
    <h1>${safeTitle}</h1>
    <p>${safeDetail}</p>
    ${safeUrl ? `<div class="url">${safeUrl}</div>` : ""}
    <div class="tip">
      Gợi ý: Một số trang web bật chống bot (Cloudflare) hoặc yêu cầu đăng nhập trình duyệt sẽ chặn máy chủ đọc trực tiếp. Bạn có thể thử các trang web đọc truyện/tin tức mở công khai hoặc dùng mục <strong>Dịch màn hình</strong> cho trang yêu cầu đăng nhập.
    </div>
  </div>
</body>
</html>`;
}

function parseQueryDisplayMode(val: unknown): WebTranslateDisplayMode {
  if (val === "bilingual" || val === "original" || val === "replace") return val;
  return "replace";
}

function parseQueryStyleProfile(val: unknown): "vietphrase" | "google-smooth" {
  return val === "google-smooth" ? "google-smooth" : "vietphrase";
}

function parseQuerySourceLang(val: unknown): "auto" | "zh" | "ja" | "en" | "ko" {
  if (val === "zh" || val === "ja" || val === "en" || val === "ko" || val === "auto") return val;
  return "auto";
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));

  // Allow requests strictly from Chrome/Edge/Firefox extensions and localhost
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (isAllowedExtensionOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin!);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasApiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.get("/api/extension/download", (_req, res) => {
    const files = collectExtensionFiles(EXTENSION_DIR);
    if (files.length === 0) {
      res.status(404).json({ error: "Không tìm thấy thư mục VietLensExtension." });
      return;
    }
    const zipBytes = buildZipArchive(files);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="VietLens-Chrome-Extension.zip"'
    );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(zipBytes));
  });

  app.get("/api/extension/info", (_req, res) => {
    const files = collectExtensionFiles(EXTENSION_DIR);
    res.json({
      available: files.length > 0,
      version: "1.0.0",
      fileCount: files.length,
      files: files.map((f) => f.name),
    });
  });

  app.get("/api/web-translator-client.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(WEB_TRANSLATOR_CLIENT_JS);
  });

  app.get("/api/web-sample/:slug", (req, res) => {
    const slug = String(req.params.slug || "");
    const displayMode = parseQueryDisplayMode(req.query.displayMode);
    const styleProfile = parseQueryStyleProfile(req.query.styleProfile);
    const sourceLang = parseQuerySourceLang(req.query.sourceLang);
    const book = typeof req.query.book === "string" ? req.query.book : undefined;

    let rawHtml = "";
    if (slug === "manga-list") {
      rawHtml = renderSampleMangaListHtml();
    } else if (slug === "novel-chapter") {
      rawHtml = renderSampleNovelChapterHtml(book);
    } else {
      res.status(404).send("Không tìm thấy trang mẫu.");
      return;
    }

    const originBase = `${req.protocol}://${req.get("host") || `localhost:${PORT}`}`;
    const targetUrl = `${originBase}${req.originalUrl}`;
    const rewritten = rewriteHtmlForProxy(rawHtml, targetUrl, {
      targetUrl: req.originalUrl,
      displayMode,
      styleProfile,
      sourceLang,
      isSample: true,
      sampleSlug: slug,
    });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "script-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'self';"
    );
    res.send(rewritten);
  });

  app.get("/api/web-proxy", async (req, res) => {
    const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
    const displayMode = parseQueryDisplayMode(req.query.displayMode);
    const styleProfile = parseQueryStyleProfile(req.query.styleProfile);
    const sourceLang = parseQuerySourceLang(req.query.sourceLang);

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "script-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'self';"
    );

    const validated = validateProxyUrl(rawUrl);
    if (!validated.ok) {
      res.status(400).send(renderProxyErrorHtml("Liên kết không hợp lệ", validated.error, rawUrl));
      return;
    }

    try {
      const fetched = await fetchPublicHtmlWithRedirects(validated.url);
      const lowerCt = fetched.contentType.toLowerCase();
      const isHtml =
        lowerCt.includes("text/html") ||
        lowerCt.includes("application/xhtml+xml") ||
        lowerCt === "";

      if (!isHtml) {
        res
          .status(415)
          .send(
            renderProxyErrorHtml(
              "Không phải trang web HTML",
              `Liên kết này trả về định dạng "${fetched.contentType || "không xác định"}" thay vì trang web HTML để chèn bản dịch.`,
              fetched.finalUrl
            )
          );
        return;
      }

      const charset = detectCharsetFromHeadersAndHtml(fetched.contentType, fetched.bodyBytes);
      let decodedHtml: string;
      try {
        decodedHtml = new TextDecoder(charset, { fatal: false }).decode(fetched.bodyBytes);
      } catch {
        decodedHtml = new TextDecoder("utf-8", { fatal: false }).decode(fetched.bodyBytes);
      }

      if (fetched.status === 403 || fetched.status === 503) {
        const lowerHtml = decodedHtml.toLowerCase();
        if (
          lowerHtml.includes("just a moment") ||
          lowerHtml.includes("cf-browser-verification") ||
          lowerHtml.includes("challenge-platform")
        ) {
          res
            .status(502)
            .send(
              renderProxyErrorHtml(
                "Trang web bật bảo vệ chống bot (Cloudflare)",
                "Trang này yêu cầu xác minh trình duyệt trực tiếp nên máy chủ proxy không thể lấy mã HTML tự động.",
                fetched.finalUrl
              )
            );
          return;
        }
      }

      const rewritten = rewriteHtmlForProxy(decodedHtml, fetched.finalUrl, {
        targetUrl: fetched.finalUrl,
        displayMode,
        styleProfile,
        sourceLang,
        isSample: false,
      });

      res.status(200).send(rewritten);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.name === "TimeoutError"
          ? "Trang web phản hồi quá chậm (quá 12 giây). Vui lòng thử lại."
          : err instanceof Error
          ? err.message
          : "Không thể tải nội dung trang web này.";
      res.status(502).send(renderProxyErrorHtml("Không thể mở trang web", msg, validated.url.href));
    }
  });

  app.post("/api/translate-texts", async (req, res) => {
    try {
      const body = req.body as {
        texts?: unknown;
        sourceLang?: unknown;
        styleProfile?: unknown;
        glossary?: unknown;
      };

      if (!Array.isArray(body.texts) || body.texts.length === 0) {
        return res.status(400).json({ error: "Thiếu danh sách văn bản cần dịch." });
      }
      if (body.texts.length > 40) {
        return res.status(400).json({ error: "Mỗi lượt chỉ hỗ trợ tối đa 40 đoạn văn bản." });
      }

      const sourceLang = parseQuerySourceLang(body.sourceLang);
      const styleProfile = parseQueryStyleProfile(body.styleProfile);
      const glossary: GlossaryTerm[] = Array.isArray(body.glossary)
        ? body.glossary
            .filter(
              (g): g is GlossaryTerm =>
                Boolean(g) &&
                typeof g.source === "string" &&
                typeof g.target === "string" &&
                g.source.trim().length > 0 &&
                g.target.trim().length > 0
            )
            .slice(0, 40)
        : [];

      const cleanedTexts: string[] = [];
      let totalChars = 0;
      for (const raw of body.texts) {
        const s = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 1400) : "";
        totalChars += s.length;
        if (totalChars > 16000) {
          return res.status(400).json({ error: "Tổng dung lượng văn bản trong một lượt quá lớn." });
        }
        cleanedTexts.push(s);
      }

      const glossarySig = glossary.map((g) => `${g.source}=${g.target}`).join(";");
      const startedAt = Date.now();
      const results: string[] = new Array(cleanedTexts.length).fill("");
      const uncachedTexts: string[] = [];
      const uncachedIndices: number[] = [];
      let cacheHits = 0;

      for (let i = 0; i < cleanedTexts.length; i++) {
        const text = cleanedTexts[i];
        if (!text) {
          results[i] = "";
          continue;
        }
        const cacheKey = `${styleProfile}|${sourceLang}|${glossarySig}|${text}`;
        const hit = getCachedText(cacheKey);
        if (hit !== null) {
          results[i] = hit;
          cacheHits++;
        } else {
          uncachedTexts.push(text);
          uncachedIndices.push(i);
        }
      }

      if (uncachedTexts.length > 0) {
        if (!process.env.GEMINI_API_KEY) {
          return res.status(503).json({
            error: "Chưa cấu hình khóa API Gemini trên máy chủ.",
          });
        }

        const systemInstruction = buildWebTextSystemInstruction(sourceLang, styleProfile, glossary);
        const translatedUncached = await callFastBatchTextTranslate({
          texts: uncachedTexts,
          systemInstruction,
        });

        for (let k = 0; k < uncachedIndices.length; k++) {
          const originalIdx = uncachedIndices[k];
          const src = uncachedTexts[k];
          const tr = translatedUncached[k] || src;
          results[originalIdx] = tr;
          const cacheKey = `${styleProfile}|${sourceLang}|${glossarySig}|${src}`;
          setCachedText(cacheKey, tr);
        }
      }

      return res.json({
        translations: results,
        cacheHits,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err: unknown) {
      const friendly = formatFriendlyVietnameseError(err);
      console.error("[/api/translate-texts] failed:", err instanceof Error ? err.message : err);
      return res.status(friendly.status).json({ error: friendly.message });
    }
  });

  app.post("/api/translate-frame", async (req, res) => {
    try {
      const body = req.body as TranslateFrameBody;
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.trim() : "";
      const mimeType =
        typeof body.mimeType === "string" && body.mimeType.startsWith("image/")
          ? body.mimeType
          : "image/jpeg";
      const mode: "game" | "manga" | "app" =
        body.mode === "game" || body.mode === "manga" || body.mode === "app"
          ? body.mode
          : "game";
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang : "auto";
      const styleProfile: "vietphrase" | "google-smooth" =
        body.styleProfile === "google-smooth" ? "google-smooth" : "vietphrase";
      const glossary = Array.isArray(body.glossary)
        ? body.glossary.filter(
            (g): g is GlossaryTerm =>
              Boolean(g) &&
              typeof g.source === "string" &&
              typeof g.target === "string" &&
              g.source.trim().length > 0 &&
              g.target.trim().length > 0
          )
        : [];

      if (!imageBase64) {
        return res.status(400).json({ error: "Thiếu dữ liệu ảnh đầu vào." });
      }

      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: "Chưa cấu hình khóa API Gemini trên máy chủ. Hãy kiểm tra mục Settings > Secrets.",
        });
      }

      const cleanedBase64 = imageBase64.includes(",")
        ? imageBase64.split(",")[1]
        : imageBase64;

      const startedAt = Date.now();
      const systemInstruction = buildFastSystemInstruction(
        mode,
        sourceLang,
        styleProfile,
        glossary
      );

      const { response, engineLabel } = await callFastVisionOcr({
        cleanedBase64,
        mimeType,
        systemInstruction,
      });

      const latencyMs = Date.now() - startedAt;
      const rawJson = (response.text ?? "{}").trim();
      let parsed: { blocks?: Array<Record<string, unknown>> } = { blocks: [] };
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        return res.status(502).json({
          error: "Dữ liệu trả về từ bộ dịch không đầy đủ. Vui lòng thử quét lại.",
        });
      }

      const blocks = Array.isArray(parsed.blocks)
        ? parsed.blocks
            .map((item, idx) => {
              const ymin = Math.max(0, Math.min(1000, Number(item.y1) || 0));
              const xmin = Math.max(0, Math.min(1000, Number(item.x1) || 0));
              const ymax = Math.max(ymin + 8, Math.min(1000, Number(item.y2) || ymin + 40));
              const xmax = Math.max(xmin + 8, Math.min(1000, Number(item.x2) || xmin + 80));
              const lc = Math.max(1, Math.min(20, Math.round(Number(item.lc) || 1)));
              return {
                id: `ocr-${Date.now()}-${idx}`,
                sourceText: String(item.s ?? "").trim(),
                translatedText: String(item.t ?? "").trim(),
                detectedLang: String(item.l ?? "AUTO").toUpperCase().slice(0, 6),
                bbox: [ymin, xmin, ymax, xmax] as [number, number, number, number],
                lineCount: lc,
                fromCache: false,
              };
            })
            .filter((b) => b.sourceText.length > 0 && b.translatedText.length > 0)
        : [];

      return res.json({ blocks, latencyMs, engineLabel });
    } catch (err: unknown) {
      const friendly = formatFriendlyVietnameseError(err);
      console.error("[/api/translate-frame] failed:", err instanceof Error ? err.message : err);
      return res.status(friendly.status).json({ error: friendly.message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      root: __dirname,
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*path}", (_req, res) => {
      const indexFile = path.join(distPath, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build not found");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`VietLens Overlay server running on http://localhost:${PORT}`);
  });
}

startServer();
