/**
 * VietLens Translation Pipeline & Context Module
 * Pure, dependency-free UMD module for:
 *  1. Reading-order sorting (RTL Manga vs TTB Webtoon) & strict 1:1 numeric ID mapping
 *  2. Two-tier prompt construction (Tier 1 locked JSON contract + Tier 2 dynamic context/glossary/style)
 *  3. Safe JSON parsing & per-ID partial fallback recovery
 *  4. Rolling Context Memory (8–12 pair sliding window, auto-reset on story/domain change)
 *  5. Custom Glossary normalization & matching
 *  6. Translation Waterfall failover (primary -> secondary -> Google Free -> offline)
 *  7. LRU+TTL local cache & in-flight request deduplication
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VietLensTranslationPipeline = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ============================================================================
  // 1. READING ORDER SORTING & STRICT 1:1 NUMERIC ID MAPPING
  // ============================================================================

  function normalizeReadingDirection(mode) {
    const raw = String(mode || "").trim().toLowerCase();
    if (
      raw === "rtl" ||
      raw === "manga" ||
      raw === "ja" ||
      raw === "vertical" ||
      raw === "right-to-left"
    ) {
      return "rtl";
    }
    return "ttb";
  }

  function extractBoxBounds(block) {
    if (!block || typeof block !== "object") {
      return null;
    }
    const bb = block.bbox || block.box;
    if (Array.isArray(bb) && bb.length >= 4) {
      const y1 = Number(bb[0]);
      const x1 = Number(bb[1]);
      const y2 = Number(bb[2]);
      const x2 = Number(bb[3]);
      if (
        Number.isFinite(y1) &&
        Number.isFinite(x1) &&
        Number.isFinite(y2) &&
        Number.isFinite(x2)
      ) {
        return {
          y1: Math.min(y1, y2),
          x1: Math.min(x1, x2),
          y2: Math.max(y1, y2),
          x2: Math.max(x1, x2),
          cx: (x1 + x2) / 2,
          cy: (y1 + y2) / 2,
          h: Math.max(1, Math.abs(y2 - y1)),
          w: Math.max(1, Math.abs(x2 - x1))
        };
      }
    }
    if (
      Number.isFinite(Number(block.x)) &&
      Number.isFinite(Number(block.y)) &&
      Number.isFinite(Number(block.w)) &&
      Number.isFinite(Number(block.h))
    ) {
      const x1 = Number(block.x);
      const y1 = Number(block.y);
      const w = Math.max(1, Number(block.w));
      const h = Math.max(1, Number(block.h));
      return {
        y1,
        x1,
        y2: y1 + h,
        x2: x1 + w,
        cx: x1 + w / 2,
        cy: y1 + h / 2,
        h,
        w
      };
    }
    return null;
  }

  /**
   * Sort bubbles according to reading order:
   *  - "rtl" (Manga): top-to-bottom horizontal tiers, right-to-left within each tier.
   *  - "ttb" (Webtoon/Manhua): top-to-bottom, left-to-right within each row.
   * Assigns strict 1-based numeric `id` (1..N) while preserving `origIndex` and `origId`.
   */
  function sortBubblesByReadingOrder(bubbles, mode) {
    if (!Array.isArray(bubbles) || bubbles.length === 0) {
      return [];
    }
    const dir = normalizeReadingDirection(mode);
    const items = bubbles.map((b, origIndex) => {
      const bounds = extractBoxBounds(b);
      const fallbackOrder = Number.isFinite(Number(b && b.order))
        ? Number(b.order)
        : origIndex + 1;
      return {
        bubble: b,
        origIndex,
        origId: b && b.id != null ? String(b.id) : `box-${origIndex + 1}`,
        bounds,
        fallbackOrder
      };
    });

    const hasAllBounds = items.every((it) => it.bounds !== null);
    if (!hasAllBounds) {
      items.sort((a, b) => {
        if (a.fallbackOrder !== b.fallbackOrder) {
          return a.fallbackOrder - b.fallbackOrder;
        }
        return a.origIndex - b.origIndex;
      });
    } else if (dir === "rtl") {
      // Manga RTL: group into horizontal reading bands using vertical overlap/tolerance,
      // then order right-to-left inside each band.
      const heights = items.map((it) => it.bounds.h).sort((a, b) => a - b);
      const medianH = heights[Math.floor(heights.length / 2)] || 40;
      const tierTolerance = Math.max(24, medianH * 0.65);

      const byTop = items.slice().sort((a, b) => a.bounds.cy - b.bounds.cy);
      const bands = [];
      for (const it of byTop) {
        let placed = false;
        for (const band of bands) {
          const overlapsVertically =
            it.bounds.y1 < band.maxY2 - Math.min(it.bounds.h, band.avgH) * 0.2 &&
            it.bounds.y2 > band.minY1 + Math.min(it.bounds.h, band.avgH) * 0.2;
          const closeCenter = Math.abs(it.bounds.cy - band.avgCy) <= tierTolerance;
          if (overlapsVertically || closeCenter) {
            band.items.push(it);
            band.minY1 = Math.min(band.minY1, it.bounds.y1);
            band.maxY2 = Math.max(band.maxY2, it.bounds.y2);
            band.sumCy += it.bounds.cy;
            band.sumH += it.bounds.h;
            band.avgCy = band.sumCy / band.items.length;
            band.avgH = band.sumH / band.items.length;
            placed = true;
            break;
          }
        }
        if (!placed) {
          bands.push({
            items: [it],
            minY1: it.bounds.y1,
            maxY2: it.bounds.y2,
            sumCy: it.bounds.cy,
            sumH: it.bounds.h,
            avgCy: it.bounds.cy,
            avgH: it.bounds.h
          });
        }
      }

      bands.sort((a, b) => a.avgCy - b.avgCy);
      items.length = 0;
      for (const band of bands) {
        band.items.sort((a, b) => {
          const dx = b.bounds.cx - a.bounds.cx;
          if (Math.abs(dx) > 4) return dx;
          return a.bounds.cy - b.bounds.cy;
        });
        for (const it of band.items) items.push(it);
      }
    } else {
      // Webtoon / Manhua TTB: strictly top-to-bottom; left-to-right only when nearly same line.
      const heights = items.map((it) => it.bounds.h).sort((a, b) => a - b);
      const medianH = heights[Math.floor(heights.length / 2)] || 36;
      const rowTolerance = Math.max(12, Math.min(60, medianH * 0.45));

      items.sort((a, b) => {
        const dy = a.bounds.y1 - b.bounds.y1;
        if (Math.abs(dy) > rowTolerance) {
          return dy;
        }
        const dx = a.bounds.x1 - b.bounds.x1;
        if (Math.abs(dx) > 4) {
          return dx;
        }
        return a.origIndex - b.origIndex;
      });
    }

    return items.map((it, idx) => ({
      id: idx + 1,
      origIndex: it.origIndex,
      origId: it.origId,
      boxType: (it.bubble && it.bubble.boxType) || "normal",
      sourceText: String((it.bubble && it.bubble.sourceText) || ""),
      layer1Text: String((it.bubble && it.bubble.translatedText) || ""),
      bubble: it.bubble
    }));
  }

  // ============================================================================
  // 2. CUSTOM GLOSSARY NORMALIZATION & MATCHING
  // ============================================================================

  function normalizeGlossaryEntries(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== "object") continue;
      const source = String(item.source || "").trim();
      const target = String(item.target || "").trim();
      const note = item.note != null ? String(item.note).trim() : "";
      if (!source || !target) continue;
      const key = source.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(note ? { source, target, note } : { source, target });
    }
    return out;
  }

  function formatGlossaryBlock(glossary, sourceTexts, options) {
    const opts = options || {};
    const maxEntries = Number.isFinite(opts.maxEntries) ? Math.max(1, opts.maxEntries) : 40;
    const includeUnmatched = Boolean(opts.includeUnmatched);
    const normalized = normalizeGlossaryEntries(glossary);
    if (normalized.length === 0) return "";

    const joined = Array.isArray(sourceTexts)
      ? sourceTexts.map((t) => String(t || "")).join("\n")
      : "";
    const joinedLower = joined.toLowerCase();

    const matched = [];
    const unmatched = [];
    for (const g of normalized) {
      if (joined && joinedLower.includes(g.source.toLowerCase())) {
        matched.push(g);
      } else {
        unmatched.push(g);
      }
    }

    const selected = matched.slice(0, maxEntries);
    if (includeUnmatched && selected.length < maxEntries) {
      for (const g of unmatched) {
        if (selected.length >= maxEntries) break;
        selected.push(g);
      }
    }
    if (selected.length === 0) return "";

    const heading = opts.header || "[TỪ ĐIỂN & QUY TẮC XƯNG HÔ]";
    const lines = selected.map((g) =>
      g.note ? `- ${g.source} => ${g.target} (${g.note})` : `- ${g.source} => ${g.target}`
    );
    return `${heading}\n${lines.join("\n")}`;
  }

  // ============================================================================
  // 3. TWO-TIER PROMPT BUILDER
  // ============================================================================

  function sanitizePlainDialogue(raw) {
    let s = String(raw == null ? "" : raw).trim();
    if (!s) return "";
    s = s
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
      .filter(Boolean)
      .join(" ");
    s = s
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/__(.*?)__/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?;:])/g, "$1$2")
      .replace(/\s{2,}/g, " ")
      .trim();
    return s;
  }

  function buildTwoTierPrompt(options) {
    const opts = options || {};
    const bubbles = Array.isArray(opts.bubbles) ? opts.bubbles : [];
    const imageSceneMode = opts.imageSceneMode === "comic" ? "comic" : "ecommerce";
    const isEcommerce = imageSceneMode === "ecommerce";
    // E-commerce product images / spec tables MUST ALWAYS use TTB/LTR order (never Manga RTL)
    const direction = isEcommerce
      ? "ttb"
      : normalizeReadingDirection(
          opts.readingDirection || opts.direction || (opts.sourceLang === "ja" ? "rtl" : "ttb")
        );
    const orderedBubbles = sortBubblesByReadingOrder(bubbles, direction);
    const expectedIds = orderedBubbles.map((b) => b.id);
    const idToOrigIndex = new Map();
    const idToOrigId = new Map();
    for (const item of orderedBubbles) {
      idToOrigIndex.set(item.id, item.origIndex);
      idToOrigId.set(item.id, item.origId);
    }

    const readingMode = String(opts.readingMode || "thuanviet").toLowerCase();
    const isThuanViet = readingMode === "thuanviet";
    const sourceLang = String(opts.sourceLang || "auto").toUpperCase();

    // --- TIER 1: Locked Output Schema & 1:1 ID Integrity Contract ---
    const unitLabel = isEcommerce ? "khung chữ / banner / ô thông số" : "bóng thoại";
    const tier1Lines = [
      "[TẦNG 1 - QUY TẮC ĐẦU RA CỨNG]",
      'Bạn CHỈ được trả về duy nhất một JSON hợp lệ đúng cấu trúc: {"translations":[{"id": number, "text": string}]}.',
      'Có thể đính kèm tùy chọn "sceneSummary" (string) ở cấp root và "boxType" (string) trong từng item.',
      `Mỗi phần tử đầu vào có số nguyên \`id\` tăng dần theo đúng thứ tự đọc (${isEcommerce ? "Trên -> Dưới, Trái -> Phải cho bảng thông số & banner" : direction === "rtl" ? "Phải -> Trái, Trên -> Dưới" : "Trên -> Dưới, Trái -> Phải"}). Bạn PHẢI trả về đủ 1:1 mọi \`id\`, không bỏ sót, không gộp, không tách, không đổi kiểu số của \`id\`.`,
      "KHÔNG bao bọc JSON bằng markdown (```json), KHÔNG viết thêm giải thích ngoài JSON.",
      isEcommerce
        ? "Trong `text`, KHÔNG dùng markdown (**, *, `) hoặc xuống dòng thừa. Giữ nguyên thương hiệu tiếng Anh, mã SKU/model, kích thước, đơn vị đo lường và con số."
        : "Trong `text`, KHÔNG dùng markdown (**, *, `) hoặc xuống dòng thừa. Giữ nguyên số, mã sản phẩm, thương hiệu tiếng Anh và ký tự cảm xúc (~, ♡, ♥, …, ♪)."
    ];

    // --- TIER 2: Distinct Preset for E-Commerce vs Comic ---
    const tier2Lines = isEcommerce
      ? ["[TẦNG 2 - PRESET DỊCH ẢNH TMĐT / SẢN PHẨM]"]
      : ["[TẦNG 2 - PHONG CÁCH & NGỮ CẢNH ĐỘNG]"];

    if (sourceLang === "AUTO") {
      tier2Lines.push("Ngôn ngữ nguồn: Tự nhận diện (ưu tiên Trung / Nhật / Hàn / Anh) và dịch sang tiếng Việt.");
    } else {
      tier2Lines.push(`Ngôn ngữ nguồn ưu tiên: ${sourceLang} -> tiếng Việt.`);
    }

    let userPrompt;
    if (isEcommerce) {
      tier2Lines.push(
        "Vai trò: Chuyên gia dịch nhãn sản phẩm & thông số kỹ thuật cho sàn TMĐT (Taobao, 1688, Tmall, Shopee, Lazada, JD, Pinduoduo, AliExpress)."
      );
      tier2Lines.push(
        "1. Soi trực tiếp chữ gốc (`s`) đối chiếu bản dịch thô (`l1`) để dịch chuẩn xác thuật ngữ mua sắm, chất liệu, kích thước, bảng size, công suất, xuất xứ, công dụng và khuyến mãi."
      );
      tier2Lines.push(
        "2. Loại bỏ từ Hán-Việt cứng nhắc/ghép chữ máy móc còn sót trong `l1` (ví dụ: \"烘被\" -> \"sấy chăn\", \"孕婴可用\" -> \"an toàn cho mẹ & bé\", \"大号被夹\" -> \"kẹp chăn cỡ lớn\")."
      );
      tier2Lines.push(
        "3. Viết tiếng Việt thương mại ngắn gọn, rõ ràng, súc tích để vừa khít khung banner/bảng thông số. TUYỆT ĐỐI KHÔNG dùng văn phong truyện tranh hay xưng hô nhân vật."
      );
      tier2Lines.push(
        'Nếu trả `boxType`, dùng một trong: "normal", "narration", "banner", "skip".'
      );

      const ecomGlossaryBlock = formatGlossaryBlock(
        opts.glossary,
        orderedBubbles.map((b) => b.sourceText),
        {
          maxEntries: 40,
          includeUnmatched: false,
          header: "[THUẬT NGỮ SẢN PHẨM BẮT BUỘC]"
        }
      );
      if (ecomGlossaryBlock) {
        tier2Lines.push(ecomGlossaryBlock);
      }

      // E-commerce intentionally DOES NOT inject rollingContextPairs, chapterContextPrompt, storyGenre, or comic customStylePrompt.
      userPrompt = `Hãy dịch chính xác ${orderedBubbles.length} ${unitLabel} sản phẩm TMĐT dưới đây (đã sắp xếp Trên -> Dưới, Trái -> Phải) và trả về JSON {"translations":[{"id": number, "text": string}]} khớp đủ các id [${expectedIds.join(", ")}]:\n${JSON.stringify(
        orderedBubbles.map((b) => {
          const item = { id: b.id, boxType: b.boxType, s: b.sourceText };
          if (b.layer1Text) item.l1 = b.layer1Text;
          return item;
        })
      )}`;
    } else {
      if (isThuanViet) {
        tier2Lines.push(
          "Chế độ Thuần Việt: Soi trực tiếp `s` (chữ gốc) đối chiếu `l1` (bản dịch thô offline), loại bỏ từ Hán-Việt cứng nhắc/máy móc, viết lời thoại đời thường súc tích vừa khít bóng thoại."
        );
      } else if (readingMode === "hanviet") {
        tier2Lines.push(
          "Chế độ Hán-Việt: Ưu tiên sắc thái cổ trang / kiếm hiệp rõ ràng, giữ thuật ngữ Hán-Việt chuẩn xác."
        );
      } else {
        tier2Lines.push(
          "Chế độ Đọc Truyện / VietPhrase: Giữ xưng hô nhất quán (ta/ngươi, sư huynh/muội, anh/em...), câu thoại mượt mà, súc tích vừa bóng thoại."
        );
      }

      tier2Lines.push(
        "Thứ tự đọc hiện tại: " +
          (direction === "rtl"
            ? "Phải -> Trái, Trên -> Dưới (Manga Nhật)."
            : "Trên -> Dưới, Trái -> Phải (Webtoon/Manhua).")
      );
      tier2Lines.push(
        'Nếu trả `boxType`, dùng một trong: "normal", "scream", "whisper", "narration", "sfx", "skip".'
      );

      const genre = String(opts.storyGenre || opts.genre || "").trim();
      if (genre) {
        tier2Lines.push(`Thể loại: ${genre}`);
      }

      const customStyle = String(opts.customStylePrompt || "").trim();
      if (customStyle) {
        tier2Lines.push(`Chỉ dẫn phong cách tùy chỉnh: ${customStyle}`);
      }

      const sourceTexts = orderedBubbles.map((b) => b.sourceText);
      const glossaryBlock = formatGlossaryBlock(opts.glossary, sourceTexts, {
        maxEntries: 40,
        includeUnmatched: !isThuanViet
      });
      if (glossaryBlock) {
        tier2Lines.push(glossaryBlock);
      }

      const rollingPairs = Array.isArray(opts.rollingContextPairs)
        ? opts.rollingContextPairs
        : [];
      if (rollingPairs.length > 0) {
        const ctxLines = rollingPairs
          .slice(-12)
          .filter((p) => p && p.source && p.target)
          .map((p) => `- "${String(p.source).trim()}" => "${String(p.target).trim()}"`);
        if (ctxLines.length > 0) {
          tier2Lines.push(
            `[NGỮ CẢNH TRANG TRƯỚC]\nGiữ nhất quán xưng hô, giọng điệu và tên nhân vật theo các cặp thoại gần nhất sau:\n${ctxLines.join("\n")}`
          );
        }
      }

      const extraContextPrompt = String(opts.chapterContextPrompt || "").trim();
      if (extraContextPrompt) {
        tier2Lines.push(extraContextPrompt);
      }

      userPrompt = `Hãy dịch/biên tập chính xác ${orderedBubbles.length} ${unitLabel} theo đúng thứ tự đọc dưới đây và trả về JSON {"translations":[{"id": number, "text": string}]} khớp đủ các id [${expectedIds.join(", ")}]:\n${JSON.stringify(
        orderedBubbles.map((b) => {
          const item = { id: b.id, boxType: b.boxType, s: b.sourceText };
          if (b.layer1Text) item.l1 = b.layer1Text;
          return item;
        })
      )}`;
    }

    const systemInstruction = `${tier1Lines.join("\n")}\n\n${tier2Lines.join("\n")}`;

    return {
      systemInstruction,
      userPrompt,
      direction,
      imageSceneMode,
      orderedBubbles,
      expectedIds,
      idToOrigIndex,
      idToOrigId
    };
  }

  // ============================================================================
  // 4. SAFE JSON PARSER & PER-ID PARTIAL FALLBACK
  // ============================================================================

  function stripMarkdownCodeFences(rawText) {
    let text = String(rawText == null ? "" : rawText).trim();
    if (!text) return "";
    // Remove BOM
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1).trim();
    }
    const fenceMatch = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
    if (fenceMatch && fenceMatch[1]) {
      return fenceMatch[1].trim();
    }
    // Also handle unclosed starting fence
    if (/^```(?:json|JSON)?\s*/i.test(text)) {
      text = text.replace(/^```(?:json|JSON)?\s*/i, "").replace(/```\s*$/, "").trim();
    }
    return text;
  }

  function extractOuterJsonSnippet(text) {
    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    const firstBracket = text.indexOf("[");
    const lastBracket = text.lastIndexOf("]");

    const hasObj = firstBrace !== -1 && lastBrace > firstBrace;
    const hasArr = firstBracket !== -1 && lastBracket > firstBracket;

    if (hasObj && (!hasArr || firstBrace < firstBracket)) {
      return text.slice(firstBrace, lastBrace + 1);
    }
    if (hasArr) {
      return text.slice(firstBracket, lastBracket + 1);
    }
    return text;
  }

  function repairCommonJsonIssues(text) {
    return String(text || "")
      // Strip trailing commas before closing } or ]
      .replace(/,\s*([}\]])/g, "$1")
      // Replace smart quotes occasionally emitted by LLMs around keys/strings? Only safe on outer fences, skip to avoid breaking dialogue quotes.
      .trim();
  }

  function parseJsonObjectSafe(rawOutput) {
    if (rawOutput && typeof rawOutput === "object") {
      return { value: rawOutput, repaired: false, error: "" };
    }
    const stripped = stripMarkdownCodeFences(rawOutput);
    if (!stripped) {
      return { value: null, repaired: false, error: "Empty output" };
    }

    const hadFence = stripped !== String(rawOutput || "").trim();
    try {
      return { value: JSON.parse(stripped), repaired: hadFence, error: "" };
    } catch {
      // Try outer JSON extraction + trailing-comma repair
    }

    const extracted = extractOuterJsonSnippet(stripped);
    try {
      return { value: JSON.parse(extracted), repaired: true, error: "" };
    } catch {
      // Continue to trailing-comma repair
    }

    const repaired = repairCommonJsonIssues(extracted);
    try {
      return { value: JSON.parse(repaired), repaired: true, error: "" };
    } catch (err) {
      return {
        value: null,
        repaired: false,
        error: err instanceof Error ? err.message : "Invalid JSON"
      };
    }
  }

  function lookupFallbackValue(fallbackMapOrArr, id, idx) {
    if (!fallbackMapOrArr) return "";
    if (fallbackMapOrArr instanceof Map) {
      if (fallbackMapOrArr.has(id)) return String(fallbackMapOrArr.get(id) || "").trim();
      if (fallbackMapOrArr.has(String(id))) return String(fallbackMapOrArr.get(String(id)) || "").trim();
      return "";
    }
    if (Array.isArray(fallbackMapOrArr)) {
      if (idx >= 0 && idx < fallbackMapOrArr.length && fallbackMapOrArr[idx] != null) {
        return String(fallbackMapOrArr[idx]).trim();
      }
      return "";
    }
    if (typeof fallbackMapOrArr === "object") {
      if (Object.prototype.hasOwnProperty.call(fallbackMapOrArr, id)) {
        return String(fallbackMapOrArr[id] || "").trim();
      }
      if (Object.prototype.hasOwnProperty.call(fallbackMapOrArr, String(id))) {
        return String(fallbackMapOrArr[String(id)] || "").trim();
      }
    }
    return "";
  }

  /**
   * Parse LLM JSON output and validate every expected numeric ID 1:1.
   * Any missing, empty, or invalid ID falls back ONLY for that ID, keeping all valid IDs intact.
   */
  function parseAndValidateTranslations(rawOutput, expectedIds, fallbackMapOrArr, aliasIdMap) {
    const expected = Array.isArray(expectedIds)
      ? expectedIds.map((id) => Number(id)).filter((n) => Number.isFinite(n))
      : [];
    const expectedSet = new Set(expected);

    const parsedRes = parseJsonObjectSafe(rawOutput);
    const parsed = parsedRes.value;

    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed && parsed.translations)
      ? parsed.translations
      : Array.isArray(parsed && parsed.items)
      ? parsed.items
      : Array.isArray(parsed && parsed.boxes)
      ? parsed.boxes
      : Array.isArray(parsed && parsed.data)
      ? parsed.data
      : [];

    const extractedById = new Map();
    const boxTypesById = new Map();

    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (!entry || typeof entry !== "object") continue;
      let numericId = Number(entry.id);
      if ((!Number.isFinite(numericId) || !expectedSet.has(numericId)) && aliasIdMap && entry.id != null) {
        const mapped = aliasIdMap.get(String(entry.id).trim());
        if (Number.isFinite(mapped)) {
          numericId = mapped;
        }
      }
      if (!Number.isFinite(numericId) || !expectedSet.has(numericId)) {
        continue;
      }
      const rawText =
        entry.text != null
          ? entry.text
          : entry.t != null
          ? entry.t
          : entry.translatedText != null
          ? entry.translatedText
          : "";
      const cleanText = sanitizePlainDialogue(rawText);
      const rawBoxType = entry.boxType != null ? String(entry.boxType).trim() : "";

      if (cleanText) {
        extractedById.set(numericId, cleanText);
      }
      if (rawBoxType) {
        boxTypesById.set(numericId, rawBoxType);
      }
    }

    const translationsById = new Map();
    const validIds = [];
    const missingIds = [];
    const usedFallbackIds = [];

    for (let i = 0; i < expected.length; i++) {
      const id = expected[i];
      const val = extractedById.get(id);
      if (val) {
        translationsById.set(id, val);
        validIds.push(id);
      } else {
        missingIds.push(id);
        const fb = lookupFallbackValue(fallbackMapOrArr, id, i);
        if (fb) {
          translationsById.set(id, fb);
          usedFallbackIds.push(id);
        }
      }
    }

    const sceneSummary =
      parsed && typeof parsed.sceneSummary === "string" ? parsed.sceneSummary.trim() : "";

    return {
      ok: missingIds.length === 0 && !parsedRes.error,
      repaired: parsedRes.repaired,
      parseError: parsedRes.error,
      translationsById,
      boxTypesById,
      sceneSummary,
      validIds,
      missingIds,
      usedFallbackIds
    };
  }

  // ============================================================================
  // 5. ROLLING CONTEXT MEMORY (8–12 RECENT PAIRS, AUTO-RESET ON STORY/DOMAIN)
  // ============================================================================

  const CHAPTER_SEGMENT_RE =
    /^(?:ch(?:ap(?:ter)?)?|chuong|chap|ep(?:isode)?|tap|vol(?:ume)?|page|trang|p|c|v)[-_]?\d+.*$/i;

  /**
   * Build a story key representing origin + series path prefix (stripping chapter/page segments)
   * so flipping pages within the same manga/webtoon keeps context, while switching domain/story resets it.
   */
  function deriveStoryKey(pageUrl) {
    const raw = String(pageUrl || "").trim();
    if (!raw) return "";
    try {
      const u = new URL(raw);
      const segments = u.pathname
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = [];
      for (const seg of segments) {
        const cleanSeg = seg.replace(/\.(?:html?|php|aspx?|jsp)$/i, "");
        if (
          CHAPTER_SEGMENT_RE.test(cleanSeg) ||
          /^\d+(?:[-_]\d+)?$/.test(cleanSeg)
        ) {
          break;
        }
        kept.push(cleanSeg.toLowerCase());
        if (kept.length >= 3) break;
      }
      return `${u.origin.toLowerCase()}/${kept.join("/")}`;
    } catch {
      return raw.split(/[?#]/)[0].toLowerCase().slice(0, 120);
    }
  }

  function deriveStoryScopeKey(tabId, pageUrl) {
    const storyKey = deriveStoryKey(pageUrl);
    const tid = tabId != null && Number(tabId) > 0 ? Number(tabId) : 0;
    return {
      scopeKey: tid > 0 ? `tab:${tid}` : `story:${storyKey || "default"}`,
      storyKey
    };
  }

  class RollingContextMemory {
    constructor(options) {
      const opts = options || {};
      const requested = Number.isFinite(opts.maxPairs) ? Math.floor(opts.maxPairs) : 10;
      // Keep sliding window compact between 8 and 12 pairs unless caller explicitly asks smaller
      this.maxPairs = Math.max(1, Math.min(12, requested));
      this.maxScopes = Number.isFinite(opts.maxScopes) ? Math.max(1, opts.maxScopes) : 64;
      this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : Date.now;
      this._scopes = new Map(); // scopeKey -> { storyKey, pairs: [{ source, target, ts }], updatedAt }
    }

    ensureScope(scopeKey, storyKey) {
      const key = String(scopeKey || "default");
      const nextStory = String(storyKey || "");
      const existing = this._scopes.get(key);
      if (existing) {
        // Auto-reset whenever story or domain changes
        if (nextStory && existing.storyKey && existing.storyKey !== nextStory) {
          const fresh = { storyKey: nextStory, pairs: [], updatedAt: this.nowFn() };
          this._scopes.set(key, fresh);
          return { entry: fresh, reset: true };
        }
        if (nextStory && !existing.storyKey) {
          existing.storyKey = nextStory;
        }
        existing.updatedAt = this.nowFn();
        // Refresh LRU position
        this._scopes.delete(key);
        this._scopes.set(key, existing);
        return { entry: existing, reset: false };
      }

      const fresh = { storyKey: nextStory, pairs: [], updatedAt: this.nowFn() };
      this._scopes.set(key, fresh);
      while (this._scopes.size > this.maxScopes) {
        const oldestKey = this._scopes.keys().next().value;
        this._scopes.delete(oldestKey);
      }
      return { entry: fresh, reset: false };
    }

    getPairs(scopeKey, storyKey) {
      const key = String(scopeKey || "default");
      const existing = this._scopes.get(key);
      if (!existing) return [];
      const nextStory = String(storyKey || "");
      if (nextStory && existing.storyKey && existing.storyKey !== nextStory) {
        this._scopes.delete(key);
        return [];
      }
      return existing.pairs.map((p) => ({ source: p.source, target: p.target, ts: p.ts }));
    }

    pushPairs(scopeKey, pairs, storyKey) {
      if (!Array.isArray(pairs) || pairs.length === 0) {
        return { added: 0, reset: false, size: this.getPairs(scopeKey, storyKey).length };
      }
      const { entry, reset } = this.ensureScope(scopeKey, storyKey);
      const now = this.nowFn();
      let added = 0;

      for (let i = 0; i < pairs.length; i++) {
        const p = pairs[i];
        if (!p || typeof p !== "object") continue;
        const source = String(p.source || "").replace(/\s+/g, " ").trim().slice(0, 140);
        const target = String(p.target || "").replace(/\s+/g, " ").trim().slice(0, 180);
        if (!source || !target) continue;
        // Skip trivial numeric/punctuation-only pairs
        if (!/[\p{L}]/u.test(source)) continue;
        const last = entry.pairs[entry.pairs.length - 1];
        if (last && last.source === source && last.target === target) continue;
        entry.pairs.push({ source, target, ts: now });
        added++;
      }

      if (entry.pairs.length > this.maxPairs) {
        entry.pairs = entry.pairs.slice(entry.pairs.length - this.maxPairs);
      }
      entry.updatedAt = now;
      return { added, reset, size: entry.pairs.length };
    }

    formatPromptBlock(scopeKey, storyKey) {
      const pairs = this.getPairs(scopeKey, storyKey);
      if (pairs.length === 0) return "";
      const lines = pairs.map((p) => `- "${p.source}" => "${p.target}"`);
      return `[NGỮ CẢNH TRANG TRƯỚC]\n${lines.join("\n")}`;
    }

    reset(scopeKey) {
      if (scopeKey == null) {
        this._scopes.clear();
        return;
      }
      this._scopes.delete(String(scopeKey));
    }

    toJSON() {
      const out = [];
      for (const [k, v] of this._scopes.entries()) {
        out.push({ key: k, storyKey: v.storyKey, pairs: v.pairs, updatedAt: v.updatedAt });
      }
      return out;
    }

    fromJSON(list) {
      this._scopes.clear();
      if (!Array.isArray(list)) return;
      for (const item of list.slice(-this.maxScopes)) {
        if (!item || typeof item.key !== "string") continue;
        const pairs = Array.isArray(item.pairs) ? item.pairs.slice(-this.maxPairs) : [];
        this._scopes.set(item.key, {
          storyKey: String(item.storyKey || ""),
          pairs,
          updatedAt: Number(item.updatedAt) || this.nowFn()
        });
      }
    }
  }

  // ============================================================================
  // 6. TRANSLATION WATERFALL FAILOVER & GOOGLE FREE HELPERS
  // ============================================================================

  function isTransientTranslationError(errOrStatus) {
    if (typeof errOrStatus === "number") {
      return (
        errOrStatus === 408 ||
        errOrStatus === 429 ||
        errOrStatus === 500 ||
        errOrStatus === 502 ||
        errOrStatus === 503 ||
        errOrStatus === 504
      );
    }
    const msg = errOrStatus instanceof Error ? errOrStatus.message : String(errOrStatus || "");
    const status = errOrStatus && Number(errOrStatus.status);
    if (Number.isFinite(status) && isTransientTranslationError(status)) {
      return true;
    }
    if (errOrStatus && errOrStatus.name === "AbortError") {
      return true;
    }
    return /timeout|aborted|429|rate limit|high demand|overloaded|temporarily|network|fetch failed|mất kết nối|quá tải|502|503|504|500|json/i.test(
      msg
    );
  }

  function runWithTimeout(promiseFactory, timeoutMs) {
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 18000;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(`Provider timeout after ${ms}ms`);
        err.name = "AbortError";
        reject(err);
      }, ms);

      let p;
      try {
        p = Promise.resolve(promiseFactory());
      } catch (syncErr) {
        clearTimeout(timer);
        reject(syncErr);
        return;
      }

      p.then(
        (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  /**
   * Execute an ordered list of providers [{ name, timeoutMs?, run(payload) }].
   * Automatically falls over on timeout, 429, network failure, or invalid result.
   */
  async function runTranslationWaterfall(providers, payload, options) {
    const opts = options || {};
    const defaultTimeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 18000;
    const isValidResult =
      typeof opts.isValidResult === "function"
        ? opts.isValidResult
        : (res) => res != null;
    const list = Array.isArray(providers)
      ? providers.filter((p) => p && typeof p.run === "function")
      : [];

    const attempts = [];
    for (let i = 0; i < list.length; i++) {
      const provider = list[i];
      const pName = String(provider.name || `provider-${i + 1}`);
      const pTimeout = Number.isFinite(provider.timeoutMs)
        ? provider.timeoutMs
        : defaultTimeoutMs;
      const t0 = Date.now();
      try {
        const res = await runWithTimeout(() => provider.run(payload), pTimeout);
        if (!isValidResult(res)) {
          attempts.push({
            provider: pName,
            ok: false,
            error: "Empty or invalid provider result",
            transient: true,
            latencyMs: Date.now() - t0
          });
          continue;
        }
        attempts.push({
          provider: pName,
          ok: true,
          latencyMs: Date.now() - t0
        });
        return {
          ok: true,
          result: res,
          providerUsed: pName,
          fellBack: i > 0,
          attempts
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        attempts.push({
          provider: pName,
          ok: false,
          error: msg,
          transient: isTransientTranslationError(err),
          latencyMs: Date.now() - t0
        });
      }
    }

    return {
      ok: false,
      result: null,
      providerUsed: "",
      fellBack: attempts.length > 1,
      attempts
    };
  }

  function mapLangForGoogleFree(sourceLang) {
    const raw = String(sourceLang || "auto").trim().toLowerCase();
    if (!raw || raw === "auto") return "auto";
    if (raw === "zh" || raw === "zh-cn" || raw === "zh-hans") return "zh-CN";
    if (raw === "zh-tw" || raw === "zh-hant") return "zh-TW";
    if (raw === "ja" || raw === "jp") return "ja";
    if (raw === "ko" || raw === "kr") return "ko";
    if (raw === "en") return "en";
    return raw;
  }

  function buildGoogleFreeTranslateUrl(text, sourceLang, targetLang) {
    const sl = encodeURIComponent(mapLangForGoogleFree(sourceLang));
    const tl = encodeURIComponent(String(targetLang || "vi"));
    const q = encodeURIComponent(String(text || ""));
    return `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${q}`;
  }

  function parseGoogleFreeTranslateResponse(data) {
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      return "";
    }
    const parts = [];
    for (let i = 0; i < data[0].length; i++) {
      const seg = data[0][i];
      if (Array.isArray(seg) && typeof seg[0] === "string") {
        parts.push(seg[0]);
      }
    }
    return parts.join("").trim();
  }

  // ============================================================================
  // 7. LRU + TTL CACHE & IN-FLIGHT REQUEST DEDUPLICATOR
  // ============================================================================

  function hashStringFnv1a(str) {
    const s = String(str || "");
    let hash = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
  }

  class LruTtlCache {
    constructor(options) {
      const opts = options || {};
      this.maxEntries = Number.isFinite(opts.maxEntries) ? Math.max(1, opts.maxEntries) : 150;
      this.ttlMs = Number.isFinite(opts.ttlMs) ? Math.max(0, opts.ttlMs) : 24 * 60 * 60 * 1000;
      this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : Date.now;
      this._map = new Map(); // key -> { value, expiresAt }
    }

    get size() {
      return this._map.size;
    }

    get(key) {
      const entry = this._map.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt > 0 && this.nowFn() >= entry.expiresAt) {
        this._map.delete(key);
        return undefined;
      }
      // Refresh LRU recency
      this._map.delete(key);
      this._map.set(key, entry);
      return entry.value;
    }

    has(key) {
      return this.get(key) !== undefined;
    }

    set(key, value, customTtlMs) {
      const ttl = Number.isFinite(customTtlMs) ? Math.max(0, customTtlMs) : this.ttlMs;
      const expiresAt = ttl > 0 ? this.nowFn() + ttl : 0;
      if (this._map.has(key)) {
        this._map.delete(key);
      }
      this._map.set(key, { value, expiresAt });
      while (this._map.size > this.maxEntries) {
        const oldestKey = this._map.keys().next().value;
        this._map.delete(oldestKey);
      }
    }

    delete(key) {
      return this._map.delete(key);
    }

    clear() {
      this._map.clear();
    }

    pruneExpired() {
      const now = this.nowFn();
      let removed = 0;
      for (const [k, entry] of this._map.entries()) {
        if (entry.expiresAt > 0 && now >= entry.expiresAt) {
          this._map.delete(k);
          removed++;
        }
      }
      return removed;
    }

    toJSON() {
      this.pruneExpired();
      const out = [];
      for (const [key, entry] of this._map.entries()) {
        out.push({ key, value: entry.value, expiresAt: entry.expiresAt });
      }
      return out;
    }

    fromJSON(entries) {
      this._map.clear();
      if (!Array.isArray(entries)) return;
      const now = this.nowFn();
      for (const item of entries.slice(-this.maxEntries)) {
        if (!item || typeof item.key !== "string") continue;
        const exp = Number(item.expiresAt) || 0;
        if (exp > 0 && now >= exp) continue;
        this._map.set(item.key, { value: item.value, expiresAt: exp });
      }
    }
  }

  class InFlightDeduplicator {
    constructor() {
      this._pending = new Map();
      this.dedupedCount = 0;
    }

    get pendingCount() {
      return this._pending.size;
    }

    has(key) {
      return this._pending.has(key);
    }

    run(key, factoryFn) {
      const existing = this._pending.get(key);
      if (existing) {
        this.dedupedCount++;
        return existing;
      }
      const promise = Promise.resolve()
        .then(() => factoryFn())
        .finally(() => {
          if (this._pending.get(key) === promise) {
            this._pending.delete(key);
          }
        });
      this._pending.set(key, promise);
      return promise;
    }

    clear() {
      this._pending.clear();
    }
  }

  // ============================================================================
  // 8. STRICT INTEGER-ID JP -> VI MANGA POLISH (LAYER 2 OPTIONAL TOGGLE)
  // ============================================================================

  const MANGA_JP_VI_POLISH_SYSTEM_PROMPT = [
    "Bạn là biên tập viên lời thoại truyện tranh Nhật → Việt.",
    "Đầu vào là JSON array gồm `{\"id\": <số>, \"jp_text\": \"<câu gốc nếu có>\", \"draft_vi\": \"<bản dịch thô offline>\", \"needs_polish\": <true tùy chọn>}`.",
    "",
    "Nhiệm vụ: Biên tập làm mượt `draft_vi` cho tự nhiên đúng văn phong thoại truyện tranh (bám sát nghĩa `jp_text` nếu được cung cấp, xưng hô nhất quán theo ngữ cảnh cả trang như anh/em, tôi/cậu, ta/ngươi, ngắn gọn để vừa bóng thoại).",
    "",
    "YÊU CẦU BẮT BUỘC:",
    "1. Chỉ trả về JSON array hợp lệ theo đúng schema `[{\"id\": <số>, \"polished_vi\": \"<bản đã làm mượt>\"}]`, không thêm giải thích hay markdown.",
    "2. GIỮ NGUYÊN chính xác mọi `id` và ĐÚNG số lượng phần tử như đầu vào:",
    "   - KHÔNG gộp 2 phần tử thành 1.",
    "   - KHÔNG tách 1 phần tử thành 2.",
    "   - KHÔNG bỏ sót hoặc đảo vị trí `id`.",
    "   - Nếu `draft_vi` rỗng/nhiễu và `jp_text` cũng vô nghĩa, giữ nguyên `id` và trả `\"polished_vi\": \"\"`.",
    "3. Với mọi mục có `draft_vi` rỗng/nhiễu trong khi `jp_text` có nghĩa, hoặc `draft_vi` còn sót ký tự Nhật kana/kanji, phiên âm Hán-Việt cứng hoặc dịch sai: PHẢI dịch lại mượt mà trực tiếp từ `jp_text` theo ngữ cảnh cả trang.",
    "4. Giữ nguyên dấu cảm xúc (`...`, `!`, `?`, `♡`) phù hợp ngữ cảnh; không tự bịa thêm ý mới.",
    "5. Không kéo dài câu quá mức cần thiết (để tránh tràn bóng thoại khi render)."
  ].join("\n");

  const DIRTY_KANA_REGEX = /[\u3040-\u30FF]/;
  const DIRTY_HANZI_REGEX = /[\u4E00-\u9FFF]/;
  const DIRTY_GARBLED_JP_FRAG_REGEX = /(?:ども|れき|せすか|すか|すり|だぞ|だよ|でしょ|ます|です)/;

  /**
   * Detect flawed offline draft translations that still contain untranslated Japanese
   * kana/kanji, garbled kana tails, or verbatim CJK source text.
   */
  function detectDirtyOfflineTranslation(draftVi, sourceText) {
    const draft = String(draftVi == null ? "" : draftVi).trim();
    const src = String(sourceText == null ? "" : sourceText).trim();
    if (!draft) {
      return Boolean(src && /[\p{L}\p{N}]/u.test(src));
    }
    if (DIRTY_KANA_REGEX.test(draft)) return true;
    if (DIRTY_GARBLED_JP_FRAG_REGEX.test(draft)) return true;
    if (DIRTY_HANZI_REGEX.test(draft)) return true;
    if (src && (DIRTY_KANA_REGEX.test(src) || DIRTY_HANZI_REGEX.test(src)) && draft === src) return true;
    return false;
  }

  function parseJsonArraySafe(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === "object") return null;
    const stripped = stripMarkdownCodeFences(raw);
    if (!stripped) return null;
    const tryParse = (str) => {
      try {
        const parsed = JSON.parse(str);
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };
    const direct = tryParse(stripped);
    if (direct) return direct;
    const firstBracket = stripped.indexOf("[");
    const lastBracket = stripped.lastIndexOf("]");
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      const sliced = stripped.slice(firstBracket, lastBracket + 1);
      const fromSlice = tryParse(sliced);
      if (fromSlice) return fromSlice;
      const repaired = sliced.replace(/,\s*([}\]])/g, "$1");
      return tryParse(repaired);
    }
    return null;
  }

  function buildMangaPolishRequest(blocks) {
    const list = Array.isArray(blocks) ? blocks : [];
    const payloadItems = [];
    const expectedIds = [];
    const seenIds = new Set();
    const idToBlockIndex = new Map();
    const fallbackById = new Map();
    const dirtyIds = [];

    for (let i = 0; i < list.length; i++) {
      const b = list[i] || {};
      const candidateId =
        typeof b.id === "number" && Number.isInteger(b.id) && b.id >= 0
          ? b.id
          : typeof b.polishId === "number" && Number.isInteger(b.polishId) && b.polishId >= 0
          ? b.polishId
          : i;
      let intId = candidateId;
      while (seenIds.has(intId)) intId++;
      seenIds.add(intId);

      const jpText = String(b.jp_text != null ? b.jp_text : b.sourceText || "").trim();
      const draftVi = String(b.raw_vi_text != null ? b.raw_vi_text : b.translatedText || "").trim();
      if (detectDirtyOfflineTranslation(draftVi, jpText)) {
        dirtyIds.push(intId);
      }

      payloadItems.push({
        id: intId,
        jp_text: jpText,
        draft_vi: draftVi
      });
      expectedIds.push(intId);
      idToBlockIndex.set(intId, i);
      fallbackById.set(intId, draftVi);
    }

    const userPrompt = JSON.stringify(payloadItems);
    return {
      systemInstruction: MANGA_JP_VI_POLISH_SYSTEM_PROMPT,
      userPrompt,
      payloadItems,
      expectedIds,
      dirtyIds,
      idToBlockIndex,
      fallbackById
    };
  }

  function parseMangaPolishResponse(raw, expectedBlocksOrIds, fallbackMapOpt) {
    const expectedList = Array.isArray(expectedBlocksOrIds) ? expectedBlocksOrIds : [];
    const expectedIds = [];
    const fallbackById = new Map();

    if (fallbackMapOpt instanceof Map) {
      for (const [k, v] of fallbackMapOpt.entries()) {
        fallbackById.set(Number(k), String(v == null ? "" : v));
      }
    }

    for (let i = 0; i < expectedList.length; i++) {
      const entry = expectedList[i];
      if (typeof entry === "number" && Number.isInteger(entry)) {
        expectedIds.push(entry);
        if (!fallbackById.has(entry)) fallbackById.set(entry, "");
      } else if (entry && typeof entry === "object") {
        const id =
          typeof entry.id === "number" && Number.isInteger(entry.id)
            ? entry.id
            : i;
        expectedIds.push(id);
        if (!fallbackById.has(id)) {
          fallbackById.set(
            id,
            String(entry.draft_vi != null ? entry.draft_vi : entry.raw_vi_text != null ? entry.raw_vi_text : entry.translatedText || "")
          );
        }
      }
    }

    const expectedSet = new Set(expectedIds);
    const rawText = typeof raw === "string" ? raw : (() => { try { return JSON.stringify(raw); } catch { return String(raw); } })();
    const parsedArr = parseJsonArraySafe(raw);
    const errors = [];
    const duplicateIds = [];
    const extraIds = [];
    const invalidItems = [];
    const polishedById = new Map();
    const validIds = [];

    if (!parsedArr) {
      errors.push("INVALID_JSON_ARRAY");
      return {
        ok: false,
        exactMatch: false,
        byId: new Map(),
        resolvedById: new Map(fallbackById),
        validIds: [],
        missingIds: expectedIds.slice(),
        duplicateIds,
        extraIds,
        invalidItems,
        rawText,
        errors
      };
    }

    const counts = new Map();
    for (let i = 0; i < parsedArr.length; i++) {
      const item = parsedArr[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalidItems.push({ index: i, reason: "NOT_OBJECT" });
        continue;
      }
      const rawId = item.id;
      if (typeof rawId !== "number" || !Number.isInteger(rawId)) {
        invalidItems.push({ index: i, id: rawId, reason: "INVALID_ID_TYPE" });
        continue;
      }
      if (!expectedSet.has(rawId)) {
        extraIds.push(rawId);
        continue;
      }
      counts.set(rawId, (counts.get(rawId) || 0) + 1);
      if (typeof item.polished_vi !== "string") {
        invalidItems.push({ index: i, id: rawId, reason: "MISSING_POLISHED_VI" });
      }
    }

    for (const [id, cnt] of counts.entries()) {
      if (cnt > 1) {
        duplicateIds.push(id);
      }
    }
    const dupSet = new Set(duplicateIds);

    // NEVER shift array indices: ONLY accept unique, exact-ID items with valid string `polished_vi`
    for (let i = 0; i < parsedArr.length; i++) {
      const item = parsedArr[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = item.id;
      if (typeof id !== "number" || !Number.isInteger(id)) continue;
      if (!expectedSet.has(id) || dupSet.has(id)) continue;
      if (typeof item.polished_vi !== "string") continue;
      const cleaned = sanitizePlainDialogue(item.polished_vi);
      const origDraft = String(fallbackById.get(id) || "").trim();
      if (cleaned === "" && origDraft !== "") {
        invalidItems.push({ index: i, id, reason: "EMPTY_OVERWRITE_OF_NONEMPTY_DRAFT" });
        continue;
      }
      polishedById.set(id, cleaned);
      validIds.push(id);
    }

    const missingIds = expectedIds.filter((id) => !polishedById.has(id));
    if (duplicateIds.length > 0) errors.push(`DUPLICATE_IDS:${duplicateIds.join(",")}`);
    if (extraIds.length > 0) errors.push(`EXTRA_IDS:${extraIds.join(",")}`);
    if (missingIds.length > 0) errors.push(`MISSING_IDS:${missingIds.join(",")}`);
    if (invalidItems.length > 0) errors.push(`INVALID_ITEMS:${invalidItems.length}`);
    if (parsedArr.length !== expectedIds.length) {
      errors.push(`COUNT_MISMATCH:${parsedArr.length}!=${expectedIds.length}`);
    }

    const resolvedById = new Map();
    for (const id of expectedIds) {
      if (polishedById.has(id)) {
        const val = polishedById.get(id);
        resolvedById.set(id, val === "" ? "" : val);
      } else {
        resolvedById.set(id, fallbackById.get(id) || "");
      }
    }

    const exactMatch =
      errors.length === 0 &&
      parsedArr.length === expectedIds.length &&
      validIds.length === expectedIds.length;

    return {
      ok: exactMatch || validIds.length > 0,
      exactMatch,
      byId: polishedById,
      resolvedById,
      validIds,
      missingIds,
      duplicateIds,
      extraIds,
      invalidItems,
      rawText,
      errors
    };
  }

  return {
    normalizeReadingDirection,
    extractBoxBounds,
    sortBubblesByReadingOrder,
    normalizeGlossaryEntries,
    formatGlossaryBlock,
    sanitizePlainDialogue,
    buildTwoTierPrompt,
    stripMarkdownCodeFences,
    parseJsonObjectSafe,
    parseJsonArraySafe,
    parseAndValidateTranslations,
    MANGA_JP_VI_POLISH_SYSTEM_PROMPT,
    detectDirtyOfflineTranslation,
    buildMangaPolishRequest,
    parseMangaPolishResponse,
    deriveStoryKey,
    deriveStoryScopeKey,
    RollingContextMemory,
    isTransientTranslationError,
    runTranslationWaterfall,
    mapLangForGoogleFree,
    buildGoogleFreeTranslateUrl,
    parseGoogleFreeTranslateResponse,
    hashStringFnv1a,
    LruTtlCache,
    InFlightDeduplicator
  };
});
