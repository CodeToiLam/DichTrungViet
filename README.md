# VietLens 2.0 — Tiện ích Dịch Web & Truyện Tranh + Hệ thống bán License Cloudflare

Repository gồm 3 thành phần đồng bộ cùng ngôn ngữ JS/TS:

1. **`VietLensExtension/`** — Chrome / Edge / Cốc Cốc Extension (Manifest V3) phiên bản 2.0:
   - **Cắt lát ảnh dài tự động (Tile Slicing):** tự chia ảnh manhua/webtoon cao `>1600px` thành từng khúc `1320px` chồng lấn `140px` trên `OffscreenCanvas`, quy đổi tọa độ `0..1000` chính xác, chống cắt đứt bóng thoại ở mép và nới ngang nhẹ hộp chữ dọc CJK.
   - **Lọc SFX mặc định:** phân loại `dialogue` / `narration` / `sfx` ngay trong JSON schema; ẩn tiếng động & chữ rên la nền mặc định (có nút bật lại trong popup).
   - **Tự khớp màu nền bóng thoại & auto-fit chữ:** lấy mẫu pixel viền thật của từng bóng thoại (nền trắng, kem, đen...) ngay trong Service Worker (không bị lỗi CORS), bo góc mềm theo loại bóng thoại và co cỡ chữ bằng vòng lặp thực tế không bao giờ cắt cụt dòng.
   - **Nhớ ngữ cảnh liên trang (Chapter Context Memory):** tự động dịch theo thứ tự từ trên xuống, lưu 8 câu thoại gần nhất + tóm tắt cảnh + tên nhân vật/xưng hô của chap hiện tại, kết hợp chọn chất lượng AI (`Flash-Lite` mặc định / `Hydrogen` cao cấp).
   - **Đa nhà cung cấp AI (BYOK) & Chống share key:** hỗ trợ Gemini BYOK (`Flash-Lite` mặc định / `Hydrogen` cao cấp) hoặc OpenRouter / Groq / DeepSeek; gói **Pro BYOK (49k trọn đời)** mở khóa Dịch ảnh 2.0, gắn `deviceId` tối đa 3 thiết bị và hỗ trợ reset 1 lần / 30 ngày.
   - **Bản miễn phí (0đ):** dịch chữ trang web không giới hạn không cần License hay API Key.

2. **`cloudflare-worker/`** — API miễn phí trên Cloudflare Workers + Cloudflare D1 (SQLite):
   - `POST /api/orders` & `GET /api/orders/:orderCode` — tạo đơn VietQR & kiểm tra trạng thái thanh toán.
   - `POST /webhook/sepay` — xác thực SePay/Casso API Key (so sánh timing-safe), kiểm tra tiền vào + chống trùng giao dịch, tự sinh License Key lưu D1.
   - `POST /api/verify-license` & `POST /api/reset-devices` — kiểm tra bản quyền, khóa tối đa 3 thiết bị, cho phép reset 1 lần / 30 ngày.

3. **Landing Page + Thanh toán VietQR (Cloudflare Pages)** — nằm ở thư mục gốc (`src/`, `index.html`):
   - Build tĩnh vào `dist/` để đẩy trực tiếp lên **Cloudflare Pages** (`npm run build`).
   - Có sẵn demo tương tác 4 lỗi dịch truyện, bảng giá, tạo mã VietQR chuẩn EMVCo/NAPAS ngay trên trình duyệt và công cụ kiểm tra/reset thiết bị License.

## Cài đặt & Triển khai nhanh

### 1. Cài Extension lên Chrome / Edge / Cốc Cốc
1. Mở `chrome://extensions` (hoặc `edge://extensions`).
2. Bật **Developer mode** → bấm **Load unpacked** → chọn thư mục `VietLensExtension/`.

### 2. Triển khai Cloudflare Workers + D1 (0đ/tháng)
```bash
cd cloudflare-worker
npx wrangler d1 create vietlens_db
# Dán database_id nhận được vào cloudflare-worker/wrangler.toml
npx wrangler d1 execute vietlens_db --remote --file=./schema.sql
npx wrangler secret put SEPAY_WEBHOOK_SECRET
npx wrangler deploy
```

### 3. Triển khai Landing Page lên Cloudflare Pages
- Kết nối repo GitHub với Cloudflare Pages.
- Build command: `npm run build` · Build output directory: `dist`.
- Thêm biến môi trường `VITE_API_BASE_URL=https://<worker-cua-ban>.workers.dev`.
