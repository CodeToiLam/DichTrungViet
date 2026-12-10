import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
  // Ordered by lowest latency first: gemini-3.1-flash-lite (MINIMAL thinking = instant),
  // retry once after short backoff, then automatic fallback to gemini-4-hydrogen (LOW thinking).
  const attempts: Array<{
    model: string;
    thinkingLevel: ThinkingLevel;
    delayBeforeMs: number;
    label: string;
  }> = [
    {
      model: "gemini-3.1-flash-lite",
      thinkingLevel: ThinkingLevel.MINIMAL,
      delayBeforeMs: 0,
      label: "Flash Lite",
    },
    {
      model: "gemini-3.1-flash-lite",
      thinkingLevel: ThinkingLevel.MINIMAL,
      delayBeforeMs: 450,
      label: "Flash Lite",
    },
    {
      model: "gemini-4-hydrogen",
      thinkingLevel: ThinkingLevel.LOW,
      delayBeforeMs: 300,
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
      if (!isTransientOverloadError(err)) {
        throw err;
      }
      console.warn(`[translate-frame] ${attempt.model} transient error, switching fallback...`);
    }
  }

  throw lastError;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasApiKey: Boolean(process.env.GEMINI_API_KEY) });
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
