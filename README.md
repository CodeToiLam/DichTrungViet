# VietLens 2.0 — Tiện ích Dịch Web & Truyện Tranh

Dự án được chia gọn thành 3 thư mục độc lập:

1. **`VietLensExtension/`** — Tiện ích trình duyệt (Chrome / Edge / Cốc Cốc, Manifest V3):
   - **Dịch web miễn phí (Offline VietPhrase):** tích hợp sẵn 679k+ từ điển VietPhrase, 7k+ quy tắc Luật Nhân và 10k+ âm Hán-Việt trong `dict/` (`< 1ms`, không phụ thuộc server ngoài).
   - **Dịch ảnh truyện tranh 2.0 (Pro BYOK):** cắt lát ảnh dài `>1600px` với vùng chồng lấn `140px`, lọc SFX mặc định, tự khớp màu nền bóng thoại, auto-fit chữ không cắt dòng, nhớ ngữ cảnh chap, hỗ trợ Gemini (`Flash-Lite` mặc định / `Hydrogen` cao cấp) hoặc OpenRouter / Groq / DeepSeek.
   - **Chống share key:** gắn `deviceId` tối đa 3 thiết bị, hỗ trợ tự reset 1 lần / 30 ngày.

2. **`web/`** — Trang web giới thiệu & thanh toán VietQR tự động (deploy lên **Cloudflare Pages**):
   - Build command: `npm run build` (trong thư mục gốc `web`), Output directory: `dist`.
   - Chạy preview local: `npm --prefix web run dev`.

3. **`cloudflare-worker/`** — API xác thực License & Webhook PayOS/SePay (deploy lên **Cloudflare Workers + D1**):
   - `POST /api/orders` & `GET /api/orders/:orderCode` — tạo đơn VietQR qua PayOS API v2 (hoặc VietQR tĩnh).
   - `POST /webhook/payos` (và `/webhook/sepay`) — xác thực chữ ký HMAC-SHA256, sinh License Key lưu vào Cloudflare D1.
   - `POST /api/verify-license` & `POST /api/reset-devices` — kiểm tra bản quyền & khóa tối đa 3 thiết bị.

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
