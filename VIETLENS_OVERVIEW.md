# VIETLENS 2.0 — TÀI LIỆU KIẾN TRÚC & REVIEW CODEBASE

> Tài liệu tổng hợp trực tiếp từ mã nguồn thực tế trong `VietLensExtension/` (và các thành phần phụ trợ `web/`, `cloudflare-worker/`, `scripts/`) để phục vụ review kiến trúc và bắt lỗi.

---

## 1. Cấu trúc thư mục & Vai trò từng file

### Cây thư mục chính
```text
Dich/
├── VietLensExtension/                  # Chrome / Edge / Cốc Cốc Extension (Manifest V3)
│   ├── manifest.json                   # Khai báo MV3, permissions, content_scripts, commands
│   ├── background.js                   # Service Worker: điều phối dịch Web/Ảnh, WinOCR, AI Layer 2, Cache, License
│   ├── content.js                      # Content Script: quét DOM/Tooltip/Shadow DOM, overlay ảnh, toolbar, auto-fit
│   ├── content.css                     # Style song ngữ DOM, layer ảnh, .vl-box-normal / scream / whisper / sfx
│   ├── manga-utils.js                  # Pure JS utils: tile ảnh dài, dò bóng thoại RGBA, ink density, cluster, wrap/fit, SFX placement
│   ├── vietphrase-engine.js            # Engine Trung → Việt (T2S, Names, ThuanViet, VietPhrase, LuatNhan, HanViet, Regex)
│   ├── multi-lang-engine.js            # Engine đa ngữ Lớp 1: Trung (chính), Nhật (phụ), Anh (cơ bản) + detectLanguage
│   ├── offscreen.html / offscreen.js   # Offscreen Document chạy TextDetector, Translator API, PP-OCRv4 ONNX, Tesseract WASM
│   ├── popup.html / popup.js / popup.css # Giao diện cấu hình Extension, chế độ dịch ảnh, BYOK API key, License Pro
│   ├── win-ocr-host/                   # Native Messaging Host (Windows.Media.Ocr qua PowerShell .ps1/.cmd/.bat)
│   ├── dict/                           # Từ điển nén .tsv.gz (vietphrase, names, names_override, thuanviet_override, luatnhan, hanviet, javi, envi)
│   └── ocr/                            # Runtime OCR bên thứ 3 (PP-OCRv4 ONNX + ORT WASM, Tesseract SIMD-LSTM + traineddata.gz)
├── web/                                # Landing page & thanh toán VietQR (React/Vite) + unit test Vitest/tsx (`web/tests/*.test.ts`)
├── cloudflare-worker/                  # API xác thực License Pro & Webhook PayOS/SePay trên Cloudflare Workers + D1
└── scripts/                            # Script build/import từ điển thuần Việt & override
```

### `VietLensExtension/manifest.json`
- **`manifest_version`**: `3` (`version`: `2.1.0`)
- **`permissions`**: `["storage", "activeTab", "contextMenus", "scripting", "offscreen", "nativeMessaging"]`
- **`host_permissions`**: `["<all_urls>"]`
- **`background`**: `{ "service_worker": "background.js" }`
- **`content_security_policy.extension_pages`**: `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"`
- **`content_scripts`**: nạp `["manga-utils.js", "content.js"]` và `"content.css"` trên `["http://*/*", "https://*/*"]` tại `"document_idle"`.
- **`commands`**: `Alt+T` (`toggle-page-translate`), `Alt+M` (`toggle-manga-mode`).
- **Offscreen Document**: tạo động qua `chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["DOM_PARSER", "BLOBS"] })` trong `background.js`.

### Vai trò ngắn gọn từng file code (`.js`, `.html`, `.css`)
- **`VietLensExtension/background.js`**: Service worker trung tâm; giữ `DEFAULT_SETTINGS`, LRU cache (`TEXT_CACHE`, `IMAGE_CACHE`, `IMAGE_LAYER1_CACHE`), `TAB_CHAPTER_CONTEXT`, giao tiếp persistent port với `win-ocr-host`, gọi `offscreen.js`, chạy pipeline dịch ảnh 2 lớp (`translateMangaImagePipeline`), gọi Gemini / OpenAI-Compatible.
- **`VietLensExtension/content.js`**: Quét `TextNode`, `TOOLTIP_ATTRS`, inline groups (`tryRegisterInlineBlockGroup`), Shadow DOM, `MutationObserver`, `IntersectionObserver`; dựng `#vl-ext-overlay-portal`, render overlay `renderImageBubbles` + `fitBubbleTypography`, hỗ trợ giữ `Alt` xem ảnh gốc.
- **`VietLensExtension/content.css`**: Định nghĩa style song ngữ (`.vl-ext-bilingual-block/inline`), bóng thoại (`.vl-ext-img-bubble`, `.vl-box-normal`, `.vl-box-scream`, `.vl-box-whisper`, `.vl-box-sfx` với `paint-order: stroke fill`), toolbar và toast.
- **`VietLensExtension/manga-utils.js`**: Thư viện pure JS (dùng chung cho Service Worker, Content Script và Node test): chia lát ảnh dài, dò bóng thoại sáng/tối bằng flood-fill lưới, kiểm tra mật độ nét mực `measureBubbleInkDensity`, lọc/gom cụm OCR, lấy mẫu màu WCAG `sampleBubbleColorsFromRgba`, xếp vị trí chú thích SFX `computeSfxAnnotationPlacement`, `wrapText`, `fitTextInBox`.
- **`VietLensExtension/vietphrase-engine.js`**: Bộ dịch offline Trung → Việt theo phân tầng ưu tiên, chuyển Phồn → Giản (`TRAD_TO_SIMP`), chuẩn hóa số/tiền/chương, áp `LuatNhan`, hậu xử lý regex tiếng Việt (`VN_POST_RULES`, `THUAN_VIET_POST_RULES`).
- **`VietLensExtension/multi-lang-engine.js`**: Bộ nhận diện ngôn ngữ `detectLanguage` và gom 3 engine Lớp 1 (`VietPhraseEngine`, `JapaneseOfflineEngine` với `Intl.Segmenter("ja")` + chia ngược động/tính từ + Hán-Việt + Romaji Katakana, `EnglishOfflineEngine` với lemmatizer + đảo Adj-Noun).
- **`VietLensExtension/offscreen.html` & `offscreen.js`**: Chạy `globalThis.TextDetector`, `globalThis.Translator` / `LanguageDetector`, và OCR WASM (`PP-OCRv4 ONNX` qua `esearch-ocr` + `Tesseract.js` SIMD-LSTM); trả thêm `lowConfRegions` về `background.js`.
- **`VietLensExtension/popup.html`, `popup.js`, `popup.css`**: UI chọn chế độ hiển thị, văn phong (`thuanviet` / `novel`), cơ chế 2 lớp (`vietphrase` / `google-smooth`), ngôn ngữ ưu tiên, chế độ dịch ảnh (`auto` / `ecommerce` / `comic`), toggle `includeSfx` (*Dịch SFX (chú thích cạnh nét vẽ gốc)*), từ điển riêng, BYOK API key và kích hoạt License.

---

## 2. Cấu hình mặc định (`DEFAULT_SETTINGS`) & Bộ từ điển offline

### Nguyên văn `DEFAULT_SETTINGS` (`VietLensExtension/background.js`)
```js
const DEFAULT_SETTINGS = {
  // AI Engine & Multi-Provider BYOK (Zero server AI cost)
  aiProvider: "gemini", // "gemini" | "openai-compatible"
  aiQuality: "balanced", // "balanced" (gemini-3.5-flash-lite) | "pro" (gemini-4-hydrogen)
  geminiApiKey: "",
  openaiPreset: "openrouter", // "openrouter" | "groq" | "deepseek" | "custom"
  openaiBaseUrl: "https://openrouter.ai/api/v1",
  openaiApiKey: "",
  openaiModel: "google/gemini-2.5-flash",
  // License & Anti-Share Device Binding (Cloudflare Worker + D1)
  workerBaseUrl: DEFAULT_WORKER_URL,
  licenseKey: "",
  licenseState: null, // { valid, plan, devicesUsed, maxDevices, expiresAt, resetAvailable }
  // Page & Manga Translation Preferences
  themeMode: "dark",
  displayMode: "replace", // "replace" | "bilingual" | "original"
  styleProfile: "vietphrase", // "vietphrase" | "google-smooth"
  readingMode: "thuanviet", // "thuanviet" | "novel"
  imageMode: "auto", // "auto" | "ecommerce" | "comic"
  sourceLang: "auto", // "auto" | "zh" | "ja" | "ko" | "en"
  autoDomains: [],
  mangaAutoTranslate: false,
  showImageHoverButton: true,
  includeSfx: false,
  adaptiveBubbleColors: true,
  chapterContextEnabled: true,
  glossary: [
    { source: "宗门", target: "Tông môn" },
    { source: "筑基", target: "Trúc Cơ" },
    { source: "剑意", target: "Kiếm Ý" }
  ]
};
```

### Thứ tự nạp & độ ưu tiên các bộ từ điển (`MultiLangEngine.ensureLoaded` & `VietPhraseEngine`)
1. **Nạp song song từ `VietLensExtension/dict/*.tsv.gz`** (giải nén bằng `DecompressionStream("gzip")`):
   - `vietphrase.tsv.gz`, `luatnhan.tsv.gz`, `hanviet.tsv.gz`, `names.tsv.gz`, `names_override.tsv.gz`, `vietphrase_smooth.tsv.gz` *(tùy chọn, fallback sang `CORE_VP_SMOOTH`)*, `thuanviet_override.tsv.gz`, `javi.tsv.gz`, `envi.tsv.gz`.
2. **Độ ưu tiên tra cứu tiếng Trung (`VietPhraseEngine._matchBestAt` — longest-match từ dài → ngắn tại mỗi vị trí, sau khi đã `toSimplifiedChinese` + `_applySmoothGrammar` + `_applyLuatNhan`):**
   - **Tier 0**: `User Glossary` (từ điển người dùng tự thêm).
   - **Tier 1 (khi `thuanVietMode = true`)**: `thuanviet_override.tsv.gz` (thắng tên thần thoại/kiếm hiệp chung nếu cùng vị trí và không cắt ngang cụm dài hơn ở lookahead `_isLongestAtPosition`).
   - **Tier 1.5**: `Names Override` (`names_override.tsv.gz` + `CORE_NAMES_OVERRIDE` có sẵn trong code).
   - **Tier 2**: `Names` (`names.tsv.gz` — nếu cụm dài 1 ký tự trùng với Smooth/VietPhrase thì nhường cho VietPhrase).
   - **Tier 3**: `VietPhrase Smooth` (`CORE_VP_SMOOTH` + `vietphrase_smooth.tsv.gz` nếu có).
   - **Tier 4**: `VietPhrase` (`vietphrase.tsv.gz` gốc).
   - **Tier 5 (tiền xử lý trước khi tokenize)**: `LuatNhan` (`luatnhan.tsv.gz`, chạy tối đa 3 pass `_applyLuatNhan` cho arg dài 1–16 ký tự).
   - **Tier 6 (fallback ký tự lẻ)**: `Han-Viet / Phien Am` (`hanviet.tsv.gz`).
   - **Hậu xử lý (`postProcessVietnamese`)**: luôn chạy `VN_POST_RULES` (bỏ `(*...)`, `{}`/`|`, chuyển thán từ convert `Ân → Ừ`, `Nga → Ồ`, `Di → Ủa`, `Uy → Này`, `Ách → Ặc`, sửa cụm lặp/lỗi convert); nếu `thuanVietMode = true` chạy thêm `THUAN_VIET_POST_RULES` (`thanh âm → giọng nói`, `thân ảnh → bóng dáng`, `đại hiệu → cỡ lớn`...).
3. **Tiếng Nhật (`JapaneseOfflineEngine`) & Tiếng Anh (`EnglishOfflineEngine`):**
   - `JapaneseOfflineEngine`: `mangaPhrases` regex + mẫu `A は B だ` → khớp từ điển dài nhất (`User Glossary` → `javi.tsv.gz` + `JA_MANGA_CORE_MAP`) → `_deconjugateAndLookup` (tách chia động/tính từ) → `Intl.Segmenter("ja")` → đảo `A の B` thành `B của A` và `この/その/あの + N` → fallback Hán-Việt (`_kanjiCompoundToHanViet`) cho Kanji và `katakanaToRomaji` cho Katakana. (Khi `options.isOcr === true`, kể cả `sourceLang === "zh"`, chuỗi có Kana vẫn đi thẳng sang Nhật→Việt, không bị `skipped`).
   - `EnglishOfflineEngine`: `Glossary` → cụm đa từ / từ đơn trong `envi.tsv.gz` + lemmatizer → đảo cặp `[Adj] [Noun]` thành `[Noun] [Adj]`.

---

## 3. Luồng dịch Web Text (DOM & Hover Tooltip)

1. **Bắt DOM / Tooltip / Shadow DOM (`content.js`):**
   - `scanTextRoot(root, urgent)` quét các phần tử bỏ qua `SKIP_TAGS` (`SCRIPT`, `STYLE`, `TEXTAREA`, `INPUT`, `CODE`, `PRE`, `SVG`, `CANVAS`...), phần tử `contenteditable` và `[data-vl-skip]`.
   - `registerTooltipAttributes(el, urgent)` theo dõi 5 thuộc tính `TOOLTIP_ATTRS = ["title", "aria-label", "data-tooltip", "data-original-title", "data-title"]`, lưu bản gốc vào `data-orig-<attr>`.
   - `tryRegisterInlineBlockGroup(containerEl, urgent)` gom câu có Hanzi bị tách qua các thẻ inline (`SPAN`, `B`, `STRONG`, `I`, `EM`, `A`...) để không cắt đứt cụm `LuatNhan` / `VietPhrase`.
   - `registerTextNode(textNode, urgent)` bắt các `TextNode` còn lại sau khi lọc qua `shouldSkipText` (bỏ URL, email, `@user`, `#tag`, số/ký tự thuần; nếu `sourceLang === "zh"` thì bỏ chuỗi không có Hanzi hoặc có Kana).
   - **Theo dõi động & Hover Tooltip:**
     - `IntersectionObserver` (`rootMargin: "320px 0px 420px 0px"`) chỉ enqueue text gần viewport.
     - `MutationObserver` trên `document.body` và các `shadowRoot` mở (`observeShadowRoot`) theo dõi `childList`, `characterData`, `attributes`.
     - Listener `mouseover` (debounce `35ms`) + quét trễ `90ms` & `240ms` (`scanFloatingPortalsUrgent`) để bắt kịp tooltip React/Pixiv/Tippy/Popper mới mount vào `document.body` và gán `urgent = true` (`scheduleFlush(10)`).
2. **Gom batch & Dịch (`enqueueEntry` → `drainQueue` → `sendBatch`):**
   - Kiểm tra LRU memory cache `localCache` (max `4000`, đồng bộ từ IndexedDB `VietLensTranslationCache` TTL 7 ngày).
   - Gom batch tối đa `22` chuỗi hoặc `2800` ký tự, giới hạn `MAX_CONCURRENCY = 2`, gửi message `vl:translate-texts` sang `background.js`.
   - `background.js` kiểm tra `TEXT_CACHE` (max `3000`); nếu `Pro + API Key + styleProfile !== "vietphrase"` thì chạy Lớp 1 trước rồi tinh chỉnh bằng `translateBatchWithAI` (ở chế độ `thuanviet`, không gửi `l1` để tránh nhiễm Hán-Việt); ngược lại trả kết quả `translateLayer1Offline` (có tận dụng Chrome on-device `Translator` cho `ja`/`en`).
3. **Render lại DOM (`applyEntryDisplay`):**
   - Bọc bằng biến đếm `isApplyingTranslation++` để `MutationObserver` tự bỏ qua mutation do chính extension tạo ra.
   - `replace`: thay trực tiếp `node.nodeValue` (hoặc `setAttribute` cho tooltip) và gắn `.vl-ext-vn-wrap`.
   - `bilingual`: giữ nguyên text gốc và chèn `<span class="vl-ext-bilingual-inline|block" data-vl-skip="1">`.
   - `original`: khôi phục nguyên bản `originalRaw`.

---

## 4. Luồng dịch Ảnh chi tiết (End-to-End Pipeline)

### Sơ đồ luồng dữ liệu
```text
[content.js]
  (Alt+M / Hover nút "Dịch ảnh" / IntersectionObserver)
  captureImageAsJpegBase64(img) [nếu same-origin] + gửi vl:translate-image (kèm imageMode, pageUrl, sourceLang)
        │
        ▼
[background.js :: handleTranslateImage]
  Check IMAGE_CACHE -> Check quota Free (10 ảnh/ngày) -> Check IMAGE_LAYER1_CACHE
  Fetch ảnh gốc (nếu cross-origin; riêng pximg.net đặt Referrer pixiv.net)
  resolveImageSceneMode(imageMode, pageUrl, sourceLang, readingMode) -> "ecommerce" | "comic"
        │
        ▼
[background.js :: translateMangaImagePipeline]
  Cắt lát dọc ảnh dài > 2400px (computeVerticalTiles: max 1600px, overlap 160px)
  Encode tile (maxWidth 1280px, JPEG 0.9 + lấy tileRgba)
        │
        ├──► [manga-utils.js] detectSpeechBubblesFromRgba(tileRgba, tileW, tileH)
        │
        ├──► [background.js :: runOfflineOcrOnTile]
        │       1) [offscreen.js] TextDetector (Shape Detection API)
        │       2) [win-ocr-host] Windows Native OCR (nếu bước 1 rỗng & host có sẵn)
        │       3) [offscreen.js] WASM OCR (nếu bước 1-2 rỗng HOẶC forceWasmVerticalRetry):
        │             - PP-OCRv4 ONNX (det + rec) hoặc det + Tesseract jpn_vert/chi_sim_vert
        │             - Fallback Tesseract whole-page (PSM 11) + inverted pass + crop bubble bị sót
        │       4) [manga-utils.js] filterOcrLines -> clusterOcrLinesToBubbles -> classifyBlockBoxType
        │       5) [background.js] translateLayer1Offline (Kana ép đi JA->VI, KHÔNG qua preprocessChineseOcrText)
        │       6) Nếu comic + Layer 2: collectVisionFallbackRegions + measureBubbleInkDensity
        │
        ├──► [Nếu comic + Layer 2 + có visionFallbackRegions]
        │       cropRegionsAndRecognizeWithVision -> ghép tối đa 8 vùng thành 1 ảnh collage [ID: 1..N]
        │       -> gọi 1 request Vision AI (CROP_VISION_SCHEMA) -> gộp vào rawCollected
        │
        ├──► [manga-utils.js] deduplicateTiledBlocks -> mergeOverlappingAndAdjacentBoxes
        │       -> filterBlocksBySfx -> normalizeReadingOrder
        │       -> finalizeBlocksGeometryAndColors (expandVerticalBubbleBox, resolveBubbleOverlaps, sampleBubbleColorsFromRgba)
        │
        ├──► [Layer 2 AI - nếu Pro + Key + styleProfile !== "vietphrase"]
        │       - Nếu blocks.length > 0: refineImageBoxesWithLayer2AI (khóa 1-1 theo ID, chỉ sửa text & boxType)
        │       - Nếu blocks.length === 0: runVisionFallbackForTile (Vision AI đọc toàn tile)
        │
        ▼
[content.js :: renderImageBubbles + fitBubbleTypography]
  Áp class (.vl-box-normal / .vl-box-scream / .vl-box-whisper / .vl-box-sfx / .vl-bubble-narration / .vl-bubble-banner)
  Đo/đặt chú thích SFX ra mép/cạnh không đè bubble; binary-search auto-fit cỡ chữ vừa khung.
```

### Thứ tự OCR & xử lý chữ dọc (vertical CJK) vs chữ ngang
1. **Browser `TextDetector`** (`offscreen.js`).
2. **Windows Native OCR** (`com.vietlens.ocr` qua Persistent Port hoặc `sendNativeMessage`).
3. **Phát hiện cắt ngang cột dọc (`forceWasmVerticalRetry` trong `background.js`):** nếu `TextDetector` / `WinOCR` trả về dòng ngang (`lwPx > lhPx * 1.15`) nằm bên trong bóng thoại cao dọc (`bhPx >= bwPx * 1.05`), hoặc phát hiện `kanaLines >= 1` đi kèm dòng ngang → ép chạy lại bằng **WASM Vertical OCR**.
4. **WASM OCR (`offscreen.js`):**
   - Nếu `hasPpocrRuntime()` và `sourceLang === "ja"`: chỉ chạy `engine.det()` của PP-OCRv4 để lấy box, gom cụm cột dọc (`clusterDetBoxesIntoRegions`), rồi cắt từng vùng chạy **Tesseract `jpn_vert` (PSM 5)** (tự fallback sang PSM 6 hoặc `jpn` ngang nếu rỗng).
   - Nếu `hasPpocrRuntime()` và `sourceLang !== "ja"`: chạy `engine.ocr()` (PP-OCRv4 `det + rec`); nếu phát hiện cột dọc hoặc điểm `mean` thấp nghi tiếng Nhật (`shouldProbeJa` khi `sourceLang === "auto"`), tự probe 3 vùng bằng `jpn_vert` — nếu thấy `>= 3` ký tự Kana thì chuyển toàn bộ sang `ppocr-det+jpn-vert`.
   - Nếu không có PP-OCRv4 (hoặc lỗi): chạy Tesseract whole-page (`PSM 11`) + ảnh đảo độ sáng cao (`buildHighLumInvertedCanvas`) + `collectMissedBubbleLinesWithTesseract` (cắt riêng từng bóng thoại dọc bằng `jpn_vert` / `chi_sim_vert` PSM 5).
5. **Vision AI (Lớp 2):** chạy dạng **crop collage** cho các vùng sót/mờ trong chế độ `comic`, hoặc chạy **toàn tile** khi tổng số block OCR được là `0`.

---

## 5. Trích nguyên văn các logic lọc, dò bóng thoại & kích hoạt Vision Fallback

### Hằng số ngưỡng chính
- `VietLensExtension/manga-utils.js`:
  - `DEFAULT_TILE_TRIGGER_HEIGHT = 2400`
  - `DEFAULT_TILE_HEIGHT = 1600`
  - `DEFAULT_TILE_OVERLAP = 160`
  - `MIN_OCR_CONFIDENCE = 0.75`
- `VietLensExtension/offscreen.js`:
  - `MIN_OCR_SCORE = 0.75`
  - `MIN_OCR_CONF = 75`
  - `MIN_BUBBLE_OCR_CONF = 55`

### 5.1 `detectSpeechBubblesFromRgba` (`manga-utils.js`)
```js
const gridW = Math.min(260, Math.max(64, Math.round(imgW / 3)));
const gridH = Math.min(360, Math.max(64, Math.round(imgH / 3)));
// ...
if (lum >= 0.87 && sat <= 32) {
  mask[gy * gridW + gx] = 1; // bright paper
} else if (lum <= 0.14 && sat <= 26) {
  mask[gy * gridW + gx] = 2; // dark solid box
}
// ...
if (borderEdgesTouched >= 3) continue;
if (touchesBorder && (areaRatio > 0.06 || bw > gridW * 0.45 || bh > gridH * 0.45)) continue;
if (areaRatio < 0.004 || areaRatio > 0.58) continue;
if (bw < 4 || bh < 4 || boxFill < 0.50) continue;
if (kind === 2 && (boxFill < 0.86 || touchesBorder || areaRatio > 0.14 || bw > gridW * 0.55 || bh > gridH * 0.55)) continue;
```

### 5.2 `measureBubbleInkDensity` (`manga-utils.js`)
```js
if (bw < 14 || bh < 14) return empty;
const insetX = Math.max(3, Math.round(bw * 0.14));
const insetY = Math.max(3, Math.round(bh * 0.14));
// ...
if (ix2 - ix1 < 6 || iy2 - iy1 < 6) return empty;
// ...
const isInk = isDark ? lum > 0.42 : (lum < 0.68 || (lum < 0.78 && sat > 36));
// ...
if (Math.abs(lum - lumR) > 0.16 || Math.abs(lum - lumD) > 0.16) {
  edgeSamples++;
}
// ...
if (totalSamples < 16) return empty;
const hasTextLikeInk =
  inkSamples >= 8 &&
  inkRatio >= 0.012 &&
  inkRatio <= 0.72 &&
  edgeRatio >= 0.012 &&
  (spanW >= 4 || spanH >= 4);
```

### 5.3 `filterOcrLines` & `shouldTranslateOcrText` (`manga-utils.js`)
```js
function shouldTranslateOcrText(text, sourceLang) {
  const s = String(text || "").trim();
  if (!s) return false;
  const lang = String(sourceLang || "auto").toLowerCase();
  if (lang === "en") {
    const withoutDims = s.replace(DIMENSION_ONLY_RE, "").trim();
    return /[A-Za-z]{2,}/.test(withoutDims);
  }
  if (KANA_RE.test(s)) {
    return true;
  }
  if (lang === "zh") {
    return HANZI_RE.test(s);
  }
  if (lang === "ja") {
    return CJK_OR_KANA_RE.test(s);
  }
  return CJK_OR_KANA_RE.test(s);
}
```
```js
const conf = normalizeOcrConfidence(line);
if (conf !== null) {
  const cjkMatches = line.text.match(/[\u3040-\u30ff\u4e00-\u9fff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const effectiveMin = line.inBubble && cjkCount >= 2 ? Math.min(minConfidence, 0.55) : minConfidence;
  if (conf < effectiveMin) return false;
}
return shouldTranslateOcrText(line.text, sourceLang);
```

### 5.4 `clusterOcrLinesToBubbles` (`manga-utils.js` — các điều kiện gom/snap chính)
```js
// Gán mỗi line vào detectedBubble nhỏ nhất chứa tâm (tol = 0 cho nền tối, 3 cho bóng sáng; nền tối yêu cầu containment >= 0.72)
const tol = db.isDark ? 0 : 3;
if (cy >= bb[0] - tol && cy <= bb[2] + tol && cx >= bb[1] - tol && cx <= bb[3] + tol) {
  if (db.isDark && Array.isArray(lineBox)) {
    const ov = computeBoxOverlapMetrics(lineBox, bb);
    if (ov.containment < 0.72) continue;
  }
  // ...
}
// Không bao giờ gộp line từ 2 speech bubble khác nhau hoặc trộn bubble với banner tự do:
if (seedBubbleIdx >= 0 && cand._bubbleIdx !== seedBubbleIdx) continue;
if (seedBubbleIdx < 0 && cand._bubbleIdx >= 0) continue;

// Trong cùng speech bubble:
if (isVertGroup) {
  const maxHorizGap = Math.max(12, Math.min(22, avgColW * 0.6));
  const alignedTop = Math.abs(union[0] - b[0]) <= Math.max(unionH, candH) * 0.38;
  if (
    (alignedTop && vertOverlap > Math.min(unionH, candH) * 0.45 && horizGap <= maxHorizGap) ||
    (horizOverlap > Math.min(avgColW, candW) * 0.45 && vertGap <= 18)
  ) {
    shouldMerge = true;
  }
} else {
  const maxVertGap = Math.max(24, avgLineH * 1.05);
  const maxSameLineGap = Math.max(20, avgLineH * 0.95);
  if ((horizOverlap > Math.min(avgColW, candW) * 0.25 && vertGap <= maxVertGap) || (vertOverlap > 4 && horizGap <= maxSameLineGap)) {
    shouldMerge = true;
  }
}
```

### 5.5 Logic tạo `visionFallbackRegions` (`missedBubbles` / low-conf) & `cropRegionsAndRecognizeWithVision` (`background.js`)
```js
const isComicWithVision = imageSceneMode === "comic" && Boolean(useLayer2AI);
// ...
const collectVisionFallbackRegions = (acceptedBlocks) => {
  if (!isComicWithVision || !tileRgba || !tileW || !tileH) return [];
  // 1) lowConfRegionsFromWasm (conf < 60 / mean < 0.6) + rawOcrLines có conf < 0.6
  // 2) detectedBubbles chưa có acceptedBlock phủ (ov.iou > 0.14 || ov.containment >= 0.35)
  // 3) Loại vùng chồng acceptedBlock (ov.iou > 0.25 || ov.containment >= 0.5) & dedup (iou > 0.4 || containment >= 0.65)
  const ink = MangaUtils.measureBubbleInkDensity(tileRgba, tileW, tileH, cand.bbox, cand.isDark);
  if (!ink.hasTextLikeInk) continue;
  filtered.push(cand);
};
```
```js
// Trong cropRegionsAndRecognizeWithVision:
const capped = regions.slice(0, 8);
// Scale crop tối thiểu 220px (tối đa 2.5x) và tối đa 460px, pad 6% mỗi cạnh.
// Ghép thành collage 2 cột (nếu >= 2 ô) hoặc 1 cột (nếu 1 ô) trên OffscreenCanvas nền trắng,
// mỗi ô có header đen chữ trắng `[ID: 1]`, `[ID: 2]`..., gọi callVisionProviderForTile(..., CROP_VISION_SCHEMA).
```

### 5.6 Điều kiện gọi Lớp 1 vs Lớp 2 trong `translateMangaImagePipeline` (`background.js`)
```js
// Tại handleTranslateImage:
const useLayer2AI = isPro && hasAI && styleProfile !== "vietphrase";
// Tại translateMangaImagePipeline:
const offlineOcrReady = useLayer2AI ? await isOfflineOcrLikelyAvailable() : true;
if (!useLayer2AI || offlineOcrReady) {
  // Chạy runOfflineOcrOnTile cho từng tile -> gom rawCollected & tileFallbackBatches
}
if (!useLayer2AI && !anyOfflineOcrAvailable) { /* throw NO_OFFLINE_OCR */ }
if (useLayer2AI && imageSceneMode === "comic" && tileFallbackBatches.length > 0) {
  // Chạy cropRegionsAndRecognizeWithVision (1 request collage cho mỗi tile có vùng sót)
}
// ... dedup -> filterBlocksBySfx -> normalizeReadingOrder -> finalizeBlocksGeometryAndColors
if (useLayer2AI) {
  if (blocks.length > 0) {
    const l1NeedRefine = blocks.filter((b) => b.layer !== 2);
    if (l1NeedRefine.length > 0) {
      // Gọi refineImageBoxesWithLayer2AI (khóa 1-1 theo ID, chỉ cập nhật translatedText & boxType)
    }
  } else {
    // Vision AI fallback toàn tile (runVisionFallbackForTile) khi OCR = 0 box hoặc offlineOCR không khả dụng
  }
}
```

---

## 6. Trích nguyên văn tất cả System Prompt & User Prompt đang dùng cho AI

### 6.1 Dịch Text Batch (`buildTextBatchAIPrompts` — `background.js`)
- **Chế độ Thuần Việt (`readingMode === "thuanviet"`):**
  - `systemInstruction`:
    ```text
    Bạn là LỚP DỊCH THỨ 2 (AI dịch Thuần Việt 100%) đọc trực tiếp văn bản gốc để dịch tự nhiên cho người Việt.
    YÊU CẦU BẮT BUỘC (CHẾ ĐỘ THUẦN VIỆT):
    1. Dịch sang tiếng Việt đời thường, tự nhiên, dễ hiểu như cách viết trên Shopee, Facebook, game hoặc báo mạng Việt Nam.
    2. Tuyệt đối hạn chế từ Hán-Việt khó hiểu; chuyển toàn bộ sang từ thuần Việt tự nhiên (ví dụ: "烘被" -> "sấy chăn", "孕婴可用" -> "an toàn cho mẹ & bé", "大号被夹" -> "kẹp chăn cỡ lớn", "声音/thanh âm" -> "giọng nói", "身影/thân ảnh" -> "bóng dáng").
    3. Dựa vào toàn bộ mảng text trong cùng batch để hiểu đúng ngữ cảnh (TMĐT / truyện tranh / game / web), dịch súc tích tự nhiên, không dịch word-by-word.
    4. Giữ nguyên thương hiệu tiếng Anh, mã sản phẩm, con số và các tên riêng trong Glossary / Names Override.
    Đầu vào là mảng JSON N phần tử {id, s} (chỉ gồm chữ gốc). Trả về JSON {"translations": [...]} có ĐÚNG N phần tử theo đúng thứ tự.
    ${langHint}
    ${glossaryBlock}
    ```
  - `userPrompt`: ``Dịch đúng ${texts.length} đoạn gốc sau sang tiếng Việt thuần tự nhiên theo đúng thứ tự mảng:\n${JSON.stringify(payloadItems)}``
- **Chế độ Đọc truyện (`readingMode === "novel"`):**
  - `systemInstruction`:
    ```text
    Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh Đọc truyện / VietPhrase) đứng sau LỚP 1 (Engine từ điển offline).
    ${styleHint}
    ${langHint}
    Đầu vào gồm mảng JSON N đoạn gốc (`s`) và bản dịch thô VietPhrase từ Lớp 1 (`l1`). Hãy biên tập lại thành tiếng Việt mượt mà, giữ đúng xưng hô & thuật ngữ kiếm hiệp/tiên hiệp/truyện của Lớp 1. Trả về JSON {"translations": [...]} có ĐÚNG N phần tử theo đúng thứ tự.
    ${glossaryBlock}
    ```
  - `userPrompt`: ``Tinh chỉnh đúng ${texts.length} đoạn sau sang tiếng Việt theo đúng thứ tự mảng:\n${JSON.stringify(payloadItems)}``
- **Schema Gemini**: `{ translations: string[] }`.

### 6.2 Dịch Ảnh toàn Tile (`buildMangaPrompts` — `background.js`)
- `systemInstruction`: ghép từ:
  - Vai trò: `"Bạn là LỚP DỊCH THỨ 2 (AI dịch ảnh Thuần Việt 100%) đọc trực tiếp chữ trên ảnh."` (nếu `thuanviet`) hoặc `"Bạn là LỚP DỊCH THỨ 2 (AI tinh chỉnh văn bản truyện tranh trên ảnh) bổ trợ cho Lớp 1 VietPhrase."`
  - `Thứ tự đọc: ${readingDir}` + `styleRules` (4 điều Thuần Việt hoặc 3 điều VietPhrase).
  - `sfxRule`:
    - Nếu `isComicMode && includeSfx`: phân loại `"normal"`, `"scream"` (*"KỂ CẢ tiếng kêu la viết tay như とめでぇ!! nằm TRONG bóng thoại -> TUYỆT ĐỐI KHÔNG xếp vào sfx"*), `"whisper"`, `"narration"`, `"sfx"` (*"tràn TRÊN NỀN TRANH (ngoài bóng thoại)"*), `"skip"`.
    - Nếu `isComicMode && !includeSfx`: tương tự nhưng *"Hiệu ứng âm thanh vẽ nghệ thuật tràn TRÊN NỀN TRANH (ngoài bóng thoại), chữ trang trí, logo, watermark, chữ ký họa sĩ: BỎ QUA HOÀN TOÀN."*
    - Nếu `!isComicMode` (Thương mại): phân loại `"normal"`, `"narration"`, `"banner"`, `"skip"` (bỏ qua logo/watermark/mã số thuần).
  - Quy tắc tọa độ: gom cùng bóng thoại, trả `[y1, x1, y2, x2]` (`0..1000`), `boxType`, `order`, `sceneSummary`, `glossaryHints`, `tileHint`, `glossaryBlock`, `contextBlock`, `layer1HintBlock`.
- `userPrompt`:
  ```text
  Trả về JSON theo cấu trúc: {"sceneSummary":"...","glossaryHints":["..."],"blocks":[{"order":1,"type":"dialogue","boxType":"bubble","s":"chữ gốc","t":"bản dịch tiếng Việt","l":"ZH","y1":100,"x1":200,"y2":260,"x2":450,"lc":2}]}. Chỉ dịch chữ ngoại ngữ có ý nghĩa trên ảnh.
  ```
- **JSON Schema (`MANGA_RESPONSE_SCHEMA`)**:
  `{ sceneSummary?: string, glossaryHints?: string[], blocks: [{ order: integer, type: string, boxType: string, s: string, t: string, l?: string, y1: number, x1: number, y2: number, x2: number, lc: number }] }`

### 6.3 Tinh chỉnh Box Lớp 1 → Lớp 2 (`buildImageLayer2RefinePrompts` — `background.js`)
- `systemInstruction` (`thuanviet`):
  ```text
  Bạn là LỚP DỊCH THỨ 2 (AI biên tập Thuần Việt 100%) đứng sau LỚP 1 (OCR + Engine từ điển offline).
  Đầu vào là MẢNG JSON chứa toàn bộ các box chữ trích xuất từ CÙNG MỘT BỨC ẢNH theo đúng thứ tự đọc (mỗi phần tử gồm `id`, `order`, `boxType`, `s`: chữ gốc, `l1`: bản dịch từ engine offline).
  YÊU CẦU BẮT BUỘC (CHẾ ĐỘ THUẦN VIỆT):
  1. Soi trực tiếp chữ gốc (`s`) kết hợp đối chiếu bản dịch hiện tại (`l1`) để giữ chuẩn ngữ cảnh, tên riêng và thuật ngữ từ điển, rồi viết lại thành bản dịch hoàn chỉnh tự nhiên. Nếu `s` là tiếng Nhật (có Hiragana/Katakana), dịch trực tiếp Nhật->Việt.
  2. Loại bỏ hoàn toàn từ Hán-Việt khó hiểu hoặc ghép chữ máy móc còn sót trong `l1`, chuyển sang tiếng Việt đời thường dễ hiểu (ví dụ: "烘被" -> "sấy chăn", "孕婴可用" -> "an toàn cho mẹ & bé", "大号被夹" -> "kẹp chăn cỡ lớn", "声音/thanh âm" -> "giọng nói", "身影/thân ảnh" -> "bóng dáng").
  3. Dựa vào toàn bộ các box trong cùng bức ảnh để hiểu đúng mạch ngữ cảnh, dịch súc tích vừa khít đúng khung chữ của Lớp 1. TUYỆT ĐỐI không dùng markdown (**, *, - ) hay ký tự xuống dòng \n thừa.
  4. Giữ nguyên thương hiệu tiếng Anh, mã sản phẩm, con số và các tên riêng trong Glossary / Names Override.
  5. ${boxTypeRule}
  6. Trả về đúng cấu trúc mảng JSON theo từng ID box: {"sceneSummary":"...","items":[{"id":"...","t":"...","boxType":"..."}]}. TUYỆT ĐỐI giữ nguyên chính xác mọi `id` và thứ tự ban đầu, không gộp/tách/bỏ sót box.
  ${langHint}
  ${glossaryBlock}
  ${contextBlock}
  ```
- `systemInstruction` (`novel`): tương tự nhưng giữ xưng hô & thuật ngữ VietPhrase/truyện.
- `userPrompt`: ``Dựa vào toàn bộ ${boxesPayload.length} box chữ gốc (s) và bản dịch thô (l1) trong cùng bức ảnh dưới đây để hiệu đính và gán `boxType` theo ĐÚNG từng ID box:\n${JSON.stringify(boxesPayload)}``
- **JSON Schema (`IMAGE_BOX_REFINE_SCHEMA`)**:
  `{ sceneSummary?: string, items: [{ id: string, t: string, boxType?: string }] }`

### 6.4 Crop Collage Vision Fallback (`buildCropCollagePrompts` — `background.js`)
- `systemInstruction`:
  ```text
  Bạn là AI đọc & dịch chữ viết tay nguệch ngoạc / chữ dọc trong các ô bóng thoại truyện tranh được đánh số ID rõ ràng trên ảnh ghép (collage).
  Mỗi ô trên ảnh có nhãn tiêu đề `[ID: 1]`, `[ID: 2]`, ... ở phía trên. Hãy đọc CHÍNH XÁC chữ gốc (Hiragana, Katakana, Kanji, Hanzi) bên trong từng ô, kể cả chữ viết tay ngoáy nhiều nét chồng lên nhau (như とめでぇ!!).
  [Dịch Thuần Việt hoặc VietPhrase tùy readingMode]
  [Tự nhận diện Nhật/Trung — có Kana thì dịch Nhật->Việt, tuyệt đối không ghép âm Hán-Việt]
  Phân loại `boxType` cho từng ô: "normal" (thoại thường), "scream" (hét to/hoảng loạn/ngoáy tay/có !!, !? như とめでぇ!!), "whisper" (thì thầm/nhỏ), "narration" (dẫn chuyện), "sfx" (tiếng động vẽ tay), "skip" (ô không có chữ/logo).
  Trả về JSON: {"items":[{"id":"1","boxType":"scream","l":"JA","s":"とめでぇ!!","t":"Dừng lại điii!!"}]}. Mỗi id khớp đúng số ID của ô.
  ${glossaryBlock}
  ${contextBlock}
  ```
- `userPrompt`: ``Đọc và dịch ${regionsMeta.length} ô đã đánh số (${idsList}). Trả về JSON đúng từng id.``
- **JSON Schema (`CROP_VISION_SCHEMA`)**:
  `{ items: [{ id: string, boxType: string, l?: string, s: string, t: string }] }`

---

## 7. Cách Render Overlay & Các lỗi/điểm nghẽn hiện AI tự thấy

### Cơ chế Render Overlay (`content.js` :: `renderImageBubbles` + `fitBubbleTypography` & `content.css`)
- **Nền & Viền bóng thoại:**
  - `renderImageBubbles` tạo 1 `div.vl-ext-img-bubble` định vị theo `%` (`left`, `top`, `width`, `height` từ `bbox / 10`) bên trong `#vl-ext-overlay-portal`.
  - Màu nền `var(--vl-bubble-bg-css)` (đơn sắc hoặc linear-gradient lấy từ `sampleBubbleColorsFromRgba`) che sạch lòng bóng thoại.
  - `.vl-box-normal` / `.vl-bubble-dialogue`: font `"Be Vietnam Pro", "Nunito", "Comic Neue", ...`, `font-weight: 600`, `border-radius` động theo `Math.min(boxW, boxH) * 0.34`.
  - `.vl-box-scream`: `font-weight: 800; font-style: italic; text-transform: uppercase;`, viền mảnh `paint-order: stroke fill; -webkit-text-stroke: 1.5px var(--vl-bubble-bg)`, tăng `initialFont` +18% (`maxCapScale: 1.2`) nhưng vẫn qua binary-search của `fitBubbleTypography` (chữ được `toUpperCase()` trước khi đo `ctx.measureText` nên không bị tràn).
  - `.vl-box-whisper`: `font-weight: 500; font-style: italic; opacity: 0.92;`, cỡ chữ ~88%, màu `#374151` (nền sáng) hoặc `#cbd5e1` (nền tối).
  - `.vl-box-sfx`: `background: transparent; box-shadow: none;`, đặt tại cạnh/mép vùng `sfx` bằng `computeSfxAnnotationPlacement` (né mọi bubble khác và kẹp trong `[8..992]`), dùng `paint-order: stroke fill; -webkit-text-stroke: 3px var(--vl-sfx-stroke);` tự đảo màu chữ/viền theo `isDarkBg`.
  - `.vl-box-skip`: bỏ qua hoàn toàn (không che, không render).

### Các rủi ro & điểm nghẽn phát hiện trực tiếp trong code hiện tại

#### (a) Rủi ro bỏ sót bóng thoại viết tay không kích hoạt Vision fallback
1. **`detectSpeechBubblesFromRgba` bỏ lọt bóng thoại gai góc / chạm mép / nền hơi ngà:**
   - Ngưỡng `lum >= 0.87` + `boxFill >= 0.50` + điều kiện loại `touchesBorder && (areaRatio > 0.06 || bw > gridW * 0.45 || bh > gridH * 0.45)` làm rớt các bóng thoại hét có nhiều tia gai nhọn (`boxFill < 0.50`), bóng thoại xám/kem (`lum < 0.87`), hoặc bóng thoại lớn chạm cạnh panel. Khi `TextDetector`/`WinOCR` đọc được các bóng thoại bình thường khác trên cùng trang (không rơi vào `blocks.length === 0`), bóng thoại bị `detectSpeechBubblesFromRgba` bỏ sót này sẽ **không** có trong `visionFallbackRegions`.
2. **Nhánh `sourceLang === "ja"` trong `detectImageTextWithPpocr` (`offscreen.js` L1080–1092) return sớm không trả `lowConfRegions`:**
   - Khi người dùng chọn đích danh `sourceLang = "ja"`, PP-OCRv4 `det` + Tesseract `jpn_vert` trả về `{ ok: true, engine: "ppocr-det+jpn-vert", lines: jaLines }` mà không trả `lowConfRegions` (dù vẫn còn lớp bảo vệ thứ 2 là `detectedBubbles` chưa được phủ trong `background.js`).
3. **`TextDetector` / `WinOCR` thành công 1 phần khiến `lowConfRegionsFromWasm` không được tạo:**
   - Nếu `TextDetector` hoặc `WinOCR` đọc ra được các dòng khác nhưng trả về rác/rỗng ở một bóng thoại (và không kích hoạt `forceWasmVerticalRetry`), `offscreen.js` WASM không chạy; `collectVisionFallbackRegions` lúc này chỉ dựa được vào `detectedBubbles` chưa bị phủ và các dòng `rawOcrLines` có `score < 0.6` (nhưng `TextDetector` không trả `confidence/score`, nên dòng rác từ `TextDetector` có `conf === null` sẽ vượt qua check `conf < 0.6`!).
4. **`useLayer2AI` mặc định tắt khi `styleProfile === "vietphrase"`:**
   - Ở `DEFAULT_SETTINGS`, `styleProfile` mặc định là `"vietphrase"`. Nếu người dùng đã mua Pro + nhập API key nhưng quên đổi `styleProfile` sang `"google-smooth"`, `useLayer2AI` vẫn bằng `false` nên Vision fallback không bao giờ chạy.
5. **Giới hạn `regions.slice(0, 8)` và `catch` nuốt lỗi ở `cropRegionsAndRecognizeWithVision`:**
   - Tile nhiều hơn 8 vùng sót sẽ cắt bớt phần sau; nếu request collage lỗi (timeout/rate-limit), `catch (cropErr)` bỏ qua âm thầm thay vì thông báo hoặc fallback.

#### (b) Rủi ro đọc nhầm chữ dọc lặp trên nền thành `"Á a a a"`
1. **Nhận diện sai từ `ch_PP-OCRv4_rec_infer.onnx` + `CORE_VP_SMOOTH` (`["啊", "a"]`):**
   - Mô hình PP-OCRv4 đi kèm là mô hình **chữ Trung ngang**. Khi chạy trên trang truyện có nét vẽ dọc lặp, đường gạch tốc độ hoặc chữ Nhật dọc (`あああ`, nét sọc nền) mà không bị loại ở bước phát hiện, `rec` rất hay đoán thành ký tự đơn giản lặp như **`啊 啊 啊 啊`** hoặc **`阿 啊 啊`**.
   - Sau đó `preprocessChineseOcrText` gộp khoảng trắng giữa các chữ Hán thành `"啊啊啊啊"`, rồi `VietPhraseEngine` tra `CORE_VP_SMOOTH` (`["啊", "a"]` ở `vietphrase-engine.js` L171) + Hán-Việt `阿` → `"á"`, và `postProcessVietnamese` viết hoa chữ đầu → thành **`"Á a a a"`** / **`"A a a a"`**.
2. **Bộ lọc `isLikelySfxText` & `CJK_SFX_ONLY_RE` (`manga-utils.js` L365–388) để lọt biến thể `"Á a a a"`:**
   - `CJK_SFX_ONLY_RE` giới hạn tối đa `{1,4}` ký tự (`^[...啊...]{1,4}`) và `^(.)\1{2,}` đòi hỏi mọi ký tự giống hệt nhau → nếu OCR ra `>= 5` chữ (`"啊啊啊啊啊"`) hoặc lệch 1 chữ (`"阿啊啊啊"`) sẽ **không khớp**.
   - `VIETNAMESE_SFX_RE` dùng `a{3,}h*` (yêu cầu viết liền `aaa`, không có dấu cách và không có dấu sắc `Á`) nên chuỗi **`"Á a a a"`** lọt qua regex.
   - Logic lặp từ ở L384 (`new Set(words).size === 1`) cũng trượt vì `"á"` và `"a"` là 2 phần tử khác nhau (`Set` có size 2).
3. **Chưa probe tiếng Nhật khi `sourceLang === "zh"` (`offscreen.js` L1147):**
   - Nhánh tự phát hiện manga Nhật `shouldProbeJa` chỉ chạy khi `!sourceLang || sourceLang === "auto"`. Nếu người dùng để `sourceLang === "zh"` trên ảnh có chữ dọc tiếng Nhật, PP-OCRv4 tiếng Trung tiếp tục đoán chữ Kana dọc thành chữ Hán lặp như `啊`/`阿`.
