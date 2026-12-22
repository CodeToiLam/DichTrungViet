# VietLens 2.1 — Tiện ích Dịch Web & Truyện Tranh

Dự án được chia gọn thành 3 thư mục chính (+ `scripts/` build từ điển):

1. **`VietLensExtension/`** — Tiện ích trình duyệt (Chrome / Edge / Cốc Cốc, Manifest V3, v`2.1.0`):
   - **Engine v3 Offline-First (`engine/`):**
     - `trie.js` (`PrefixTrie` / `CompactTrie` CSR nhị phân), `dict-cache.js` (nạp lại nhanh không copy), `whitelist.js`, `name-detector.js` (nhận diện tên Bách Gia Tính / tông môn / chức danh), `grammar-engine.js` (đảo ngữ CJK→VI & parser Luật Nhân), `dom-chunker.js`, `sfx-normalizer.js` (chuẩn hóa thán từ / SFX Trung–Nhật).
     - **3 ngôn ngữ ưu tiên:**
       1. **Tiếng Trung (chính):** ~650k+ VietPhrase, ~203k+ Names, ~7.1k+ Luật Nhân, Hán-Việt, `thuanviet_override.tsv.gz`, `colloquial_ext.tsv.gz`, fallback Phồn thể.
       2. **Tiếng Nhật (phụ):** `javi.tsv.gz`, `javi_sfx_ext.tsv.gz`, tách từ `Intl.Segmenter("ja")`, deconjugation động/tính từ, Hán-Việt Shinjitai, Katakana & Chrome `Translator`.
       3. **Tiếng Anh (cơ bản):** `envi.tsv.gz`, lemmatizer & Chrome `Translator`.
     - **Offline Neural MT tùy chọn:** hỗ trợ `MoxhiMT-30` / `vp2vi` ONNX (khi đặt sẵn trong `models/yennguyen45/` và `mt/`).
   - **Pipeline Truyện Tranh & Ảnh (`manga/`):**
     - `bubble-merger.js` (gộp cột dọc RTL / dòng ngang TTB, chặn gộp xuyên tường đen bằng `hasDarkDividerWall`).
     - `inpainter.js` (Selective Ink Wipe + Otsu + dilation thích ứng theo `fontHeight`, phân nhánh Median vs Telea FMM).
     - `bubble-fitter.js` (ray-cast khôi phục lòng bóng thoại, bước 2px + tinh chỉnh lùi 1px).
     - `typesetter.js` (dàn chữ tiếng Việt theo đường bao contour DP, cubic badness, soft-hyphen cho scream token dài, `evaluateSharedBubbleRollback` bảo vệ khả năng đọc khi chia ô Voronoi).
     - `translation-pipeline.js` (`LruTtlCache` 24h + persist nhẹ trong `chrome.storage.local`, `InFlightDeduplicator`, `RollingContextMemory`, waterfall đa provider, sắp xếp thứ tự đọc RTL/TTB, validate JSON 1:1 theo ID, **chế độ JP→VI strict integer-ID polish** `MANGA_JP_VI_POLISH_SYSTEM_PROMPT`).
   - **Cơ chế 2 lớp dịch:**
     - **Lớp 1 (Engine nội bộ Offline):** Dịch web không giới hạn & **10 lượt dịch ảnh miễn phí/ngày**. OCR offline kết hợp Windows Native OCR (`win-ocr-host/`), PP-OCRv5 ONNX (ưu tiên WebGPU, fallback WASM) + YOLO11n bubble detection, và Tesseract WASM có timeout guard (giới hạn 2 worker). Xuất `cleanOverlays` cho **mọi trang comic** (kể cả Lớp 1 offline).
     - **Lớp 2 (AI Tinh chỉnh — chỉ Pro + có API Key; không có Key tự fallback):** Waterfall qua **Gemini** (`Flash-Lite` / `Hydrogen`), **OpenAI-compatible** (OpenRouter / Groq / DeepSeek), **Claude / Anthropic**, **Local LLM**, và fallback **Google Free**. Truyện tranh Nhật ưu tiên chạy Lớp 1 → Lớp 2 polish strict theo `id` số nguyên (không dịch lệch/gộp/tách bóng thoại).
     - **Cắt lát & Render:** Tiling mặc định cho ảnh dài `>2400px` (tile `1200px`, overlap `240px`); tách `text_bbox` (vùng xóa, dilation chữ dọc `r=3`) khỏi `bubble_bbox` (vùng dàn chữ); cỡ chữ tối thiểu `6.0`/`8.0`/`9.5px` (sàn cứng `5.5`/`7.0px`); thống nhất viền chữ qua `.vl-bubble-outline-stroke` (chỉ bật cho nền ảnh/tối) và `.vl-bubble-no-stroke` (bóng phẳng).
   - **Cô lập ảnh TMĐT & Truyện tranh:**
     - Tự động nhận diện các sàn TMĐT (Taobao, 1688, Tmall, Shopee, Lazada, Tiki, Sendo, JD, Pinduoduo, AliExpress, Amazon, eBay, Coupang, Rakuten, Shein, Temu...) và tách hẳn khỏi chế độ comic: ép thứ tự đọc `TTB/LTR`, dùng preset TMĐT riêng, bố cục khung chữ nhật và **chặn rò rỉ** rolling context / xưng hô / genre truyện tranh.
   - **Debug tùy chọn:** Cờ `debugMangaPipeline: false` trong settings; khi bật sẽ xuất 3 artifact (`01_detect_overlay.png`, `02_debug_map.json`, `03_polish_raw.txt`) vào `window.__VIETLENS_LAST_DEBUG__`.
   - **Chống share key:** gắn `deviceId` tối đa 3 thiết bị, hỗ trợ tự reset 1 lần / 30 ngày.

2. **`web/`** — Trang web giới thiệu & thanh toán VietQR tự động (deploy lên **Cloudflare Pages**):
   - Build command: `npm run build` (trong thư mục gốc `web`), Output directory: `dist`.
   - Chạy preview local từ root: `npm run dev` (hoặc `npm --prefix web run dev`).
   - Bộ kiểm thử đơn vị & tích hợp (`web/tests/`): `128/128` tests (`engine-v3`, `vietphrase-engine`, `multi-lang-engine`, `mt-utils`, `manga-utils`, `manga-pipeline`, `sfx-colloquial`, `translation-pipeline`, `manga-debug-polish`, `license-core`).

3. **`cloudflare-worker/`** — API xác thực License & Webhook PayOS/SePay (deploy lên **Cloudflare Workers + D1**):
   - `POST /api/orders` & `GET /api/orders/:orderCode` — tạo đơn VietQR qua PayOS API v2 (hoặc VietQR tĩnh).
   - `POST /webhook/payos` (và `/webhook/sepay`) — xác thực chữ ký HMAC-SHA256, sinh License Key lưu vào Cloudflare D1.
   - `POST /api/verify-license` & `POST /api/reset-devices` — kiểm tra bản quyền & khóa tối đa 3 thiết bị.

## Kiểm thử & Phát triển (từ thư mục gốc)

```bash
npm test       # Chạy toàn bộ 128 unit & integration tests (tsx --test)
npm run lint   # Kiểm tra TypeScript (tsc --noEmit)
npm run build  # Build giao diện web (vite build)
npm run dev    # Chạy server preview local
```

## Triển khai lên Cloudflare (0đ/tháng)

### 1. Deploy API lên Cloudflare Workers + D1
```bash
cd cloudflare-worker
npx wrangler login
npx wrangler d1 create vietlens_db
# Dán database_id nhận được vào cloudflare-worker/wrangler.toml
npx wrangler d1 execute vietlens_db --remote --file=./schema.sql
npx wrangler secret put PAYOS_CLIENT_ID
npx wrangler secret put PAYOS_API_KEY
npx wrangler secret put PAYOS_CHECKSUM_KEY
npx wrangler deploy
```

### 2. Deploy Web lên Cloudflare Pages
- Kết nối repo GitHub với **Cloudflare Pages**.
- **Root directory:** `web`
- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Environment variable:** `VITE_API_BASE_URL=https://<worker-cua-ban>.workers.dev`
