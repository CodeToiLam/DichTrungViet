# VietLens 2.0 — Engineering Handoff & Debug Prompt

> File này tổng hợp toàn bộ hiện trạng lỗi tồn đọng, bối cảnh codebase (`VietLensExtension/`), những thay đổi gần nhất, và **Prompt đầy đủ** để đưa sang một model AI cao cấp hơn xử lý dứt điểm (tránh lặp lại các vòng vá không trúng gốc rễ).
> Tài liệu kiến trúc chi tiết có sẵn trong [`VIETLENS_OVERVIEW.md`](./VIETLENS_OVERVIEW.md).

---

## Phần 1: Copy-Paste Prompt cho Model AI cao cấp

```markdown
Bạn đang tiếp quản debug và sửa lỗi cho extension dịch web & truyện tranh/ảnh thương mại **VietLens 2.0** tại thư mục `VietLensExtension/` (hãy đọc `VIETLENS_OVERVIEW.md` trước để nắm luồng end-to-end từ `content.js` -> `background.js` -> `offscreen.js` -> `manga-utils.js` -> `content.js`).

Hiện unit test (`npm.cmd --prefix web test`) đang pass 52/52 và `node --check` đều pass, nhưng khi chạy thực tế trên Chrome (Taobao, Pixiv/Manga ở cả Lớp 1 Offline và Lớp 2 AI), vẫn còn **4 lỗi nghiêm trọng** lặp đi lặp lại chưa được giải quyết dứt điểm:

### Lỗi 1 (CRITICAL — Bug nặng nhất): Nền mask bị tô ĐEN / XANH TỐI đè lên bóng thoại TRẮNG hoặc card sản phẩm TRẮNG, kèm chữ MÀU TỐI không đọc được
- **Biểu hiện thực tế:**
  1. **Trên Manga/Comic (`Lớp 1 - Offline`):** Các bóng thoại hình bầu dục nền trắng rất sáng (ví dụ đoạn chữ dọc `1.対象を全裸で...` hoặc 2 bóng thoại lớn đối xứng) bị `.vl-ext-bubble-mask` tô đặc màu đen/xám đen (`#1e1e1e`) hoặc nâu tối/xanh tối, trong khi chữ dịch bên trong lại có màu tối (`#111827`) -> gần như tàng hình hoàn toàn trên nền đen.
  2. **Trên Taobao product grid:** Trên thẻ sản phẩm sách giáo khoa `物理` (bìa trắng có tiêu đề xanh lá trên cùng và góc nâu đỏ `沪粤` dưới đáy), phần chữ trắng ở giữa được dịch thành `"Vật lý chín năm cấp hạ sách"` nhưng hộp che nền bị tô màu xanh rêu tối (`#122b29`) với chữ đen `#111827`, trong khi các thẻ khác có hộp trắng bình thường.
- **Những gì đã thử trước đó nhưng VẪN BỊ:**
  - Đã thêm lọc độ sáng (`lum >= 0.72` / `isBrightBubble`) trong `manga-utils.js`, clamp nền sáng trong `background.js`, và runtime clamp `cssColorLuminance` trong `content.js`. Tuy nhiên ảnh chụp thực tế sau đó **vẫn bị tô đen `#1e1e1e` và `#122b29`**.
- **Hướng điều tra gốc rễ cần làm ngay (đừng đoán mò, hãy kiểm tra đường đi dữ liệu thực tế):**
  1. Kiểm tra toàn bộ đường truyền màu sắc từ `offscreen.js` (`sampleBubbleColorsFromRgba` hoặc hàm sample màu tại vùng pixel) -> `background.js` (`finalizeBlocksGeometryAndColors`, cache `IMAGE_CACHE` hoặc `localStorage`/`chrome.storage`) -> `content.js` (`renderImageBubbles`, `buildPolygonMaskClipPath`, `.vl-ext-bubble-mask`) -> `content.css`.
  2. Kiểm tra trường hợp **Chrome Dark Mode / Dark Reader / Force Dark / CSS `color-scheme` hoặc CSS kế thừa từ trang web gốc** có đang đảo màu hoặc áp filter lên `.vl-ext-bubble-mask` / `canvas` / `div` overlay hay không (đặc biệt Taobao trong ảnh test có giao diện nền tối).
  3. Kiểm tra logic phân biệt **nền chữ (background inside glyph box) vs màu viền/header/nền xung quanh (border/outer ring)** trong `sampleBubbleColorsFromRgba` (trên bìa sách `物理` có viền xanh lá + đỏ; trên bóng thoại có đường viền đen rất dày hoặc gần chữ đen): có đang lấy nhầm pixel của chữ/viền/kênh alpha hoặc nhầm tọa độ crop không?
  4. Kiểm tra tại sao `textColor` lại là `#111827` (màu chữ cho nền sáng) trong khi `bgColor` của mask lại ra `#1e1e1e` / `#122b29` (màu tối) -> có 2 chỗ tính màu không đồng bộ (`maskDiv` lấy `detectedBubble` color hoặc fallback khác với `textDiv` lấy `block.textColor`), hoặc `isDarkBg` / `isDarkBubble` đang lệch pha giữa lúc vẽ polygon mask và lúc chọn màu chữ!
  5. **Yêu cầu bất biến về tương phản (Contrast Invariant):** Ở bước render cuối cùng (`content.js` / `manga-utils.js`), trước khi gán style cho bất kỳ hộp/mask nào, tính độ sáng thực tế `L_bg` của `maskBgColor` cuối cùng và đảm bảo contrast WCAG với `textColor` luôn >= 4.5:1 (nếu nền tối thật thì chữ bắt buộc phải sáng `#f8fafc`; nếu trong bóng thoại manga nền trắng hoặc `L_bubble >= 0.7`, tuyệt đối cưỡng chế nền mask trắng `#ffffff` và chữ tối `#111827`). Đồng thời bổ sung log/data-attribute debug (`data-bg`, `data-fg`, `data-mask-source`) để kiểm chứng ngay trên DOM.

---

### Lỗi 2: Khối thẻ chữ tối gradient trong truyện/minh họa (white handwritten text on dark gradient card) bị BỎ QUA 100% (`0` block)
- **Biểu hiện thực tế:**
  - Trong ảnh minh họa/manga có một khung chữ nhật nền gradient đen/xám tối chứa chữ Nhật viết tay màu trắng phát sáng (ví dụ: `にゅる〜♡`, `素手厳禁 / かゆみ・感度上昇`, `超強力 / 媚薬粘液♥`).
  - Ở `Lớp 1 - Offline`, khung này **không hề được nhận diện hoặc dịch bất kỳ chữ nào** (`0` block), dù các banner nền tối tương tự trên Taobao lại dịch khá tốt.
- **Hướng điều tra gốc rễ cần làm:**
  1. Kiểm tra trong `offscreen.js` (luồng PP-OCRv4 + Tesseract `jpn_vert` + inverted pass cho dark region) và `manga-utils.js` (`detectSpeechBubblesFromRgba` với `kind === 2` dark box / `imageSceneMode === "comic"`): tại sao các dòng chữ trắng trên nền tối ở mode `comic` lại bị rơi rớt hết?
  2. Kiểm tra: (a) Inverted/dark-card OCR pass có thực sự chạy trên ảnh này không hay chỉ kích hoạt trong điều kiện hẹp? (b) Sau khi OCR đọc ra từ inverted pass, có bị `detectSpeechBubblesFromRgba`, `filterOcrLines`, `clusterOcrLinesToBubbles`, hoặc `isOcrGarbageBlock` loại bỏ vì `!inBubble` / `boxFill` / `conf` thấp không? (c) Ở mode `comic` + `Lớp 2 AI`, tile chứa thẻ tối đó có kích hoạt Vision AI / collage fallback đúng không?

---

### Lỗi 3: Chữ viết tay ngoáy / bóng thoại gai góc (`おおおおおん!!`, `ヒュッ`) lúc bắt được lúc bỏ sót (`có cái được cái không`), và chữ dọc lặp nền (`かゆいかゆい`) vẫn có nguy cơ lọt nhiễu OCR
- **Biểu hiện thực tế:**
  - Các bóng thoại gai góc hoặc chạm 1-2 cạnh panel chứa chữ viết tay lớn (`おおおおおん!!`, `ヒュッ`) hoạt động không ổn định qua các lần test.
  - Nền tường chữ Nhật lặp dọc `かゆいかゆい` trước đây từng tạo ra các ô rác (`?`, `?? Bên trong`, `Vn Ln nn tốt[`, `"Á a a a a"`), dù đã thêm `isOcrGarbageBlock` và `isRepetitiveOcrGarbage`, cần kiểm tra lại ngưỡng ở `offscreen.js` (`recognizeSingleDetRegionWithTesseract`) để không vừa chặn oan bóng thoại thật vừa lọt chữ rác ngoài bóng thoại.
- **Hướng điều tra:**
  1. Kiểm tra lại ngưỡng `inkDensity`, `boxFill`, `touchesBorder`, và logic tạo `visionFallbackRegions` / `missedBubbles` trong `manga-utils.js` & `background.js` khi bóng thoại gai góc có chữ nét to ít ký tự (`ヒュッ`).
  2. Đảm bảo ở chế độ `comic` + bật `Lớp 2 AI`, những bóng thoại trắng có ink thật nhưng OCR offline trả rỗng/thấp được đưa qua Vision collage chắc chắn, còn tile trống hoặc tường chữ lặp ngoài bóng thoại bị lọc sạch.

---

### Lỗi 4: Dịch văn bản tiếng Anh (`Lớp 1 - Offline` / Web Text / Image `en -> vi`) & chất lượng dịch Nhật-Việt Offline
- **Biểu hiện thực tế:**
  - Người dùng báo luồng dịch tiếng Anh ở tool dịch vẫn còn lỗi hiển thị/kết quả trên một số giao diện (ví dụ header/nút điều hướng dọc chữ cái `G-i-ỏ h-à-n-g` hoặc text vỡ/không dịch hết ở chế độ offline), và dịch Nhật-Việt ở `Lớp 1 - Offline` khi Chrome Built-in `Translator` API không khả dụng vẫn rơi về từ điển thô (`JapaneseOfflineEngine`) nên câu bị lủng củng, sót Kana/Romaji.
- **Hướng điều tra:**
  1. Kiểm tra `content.js` phần dịch DOM Web Text (xử lý `display: flex`, inline elements, chữ bị tách từng ký tự dọc ở menu/header như `Giỏ hàng` / `Yêu thích`) và `offscreen.js` -> Chrome Built-in `Translator` API cho `en -> vi` và `ja -> vi`.
  2. Kiểm tra `background.js` (`translateLayer1Offline` và luồng web translation) để đảm bảo fallback sạch, không để lọt chuỗi rác hoặc vỡ layout CSS gốc của trang web.

---

### Quy tắc làm việc bắt buộc khi sửa
1. **Không sửa bằng phỏng đoán cảm tính lặp đi lặp lại:** Trước tiên đọc kỹ code tại `VietLensExtension/manga-utils.js`, `VietLensExtension/offscreen.js`, `VietLensExtension/background.js`, `VietLensExtension/content.js`, `VietLensExtension/content.css`. Trace rõ từng bước dữ liệu biến đổi ra sao.
2. **Xác định chính xác nguyên nhân lỗi màu đen `#1e1e1e` / `#122b29` trên nền trắng** bằng cách đối chiếu giữa tính toán màu pixel (`offscreen.js`), clamp (`background.js`), render CSS/DOM (`content.js` / `content.css`), và khả năng cache cũ (`IMAGE_CACHE`).
3. **Mọi bản sửa logic thuần phải đi kèm unit test** trong `web/tests/*.test.ts` (đặc biệt test cho color sampling / contrast invariant, dark-card OCR filtering, và spiky/border bubble preservation).
4. **Verification trước khi kết thúc:** Chạy `node --check` cho tất cả các file `.js` trong `VietLensExtension/` và `npm.cmd --prefix web test`, đảm bảo pass 100%, không làm hỏng luồng Taobao lẫn Manga/Pixiv.
```

---

## Phần 2: Tóm tắt kỹ thuật các file đã sửa & trạng thái Repo trước khi bàn giao

- **Commit gốc trước đợt sửa này:** `09f5c4c` (`Improve Taobao & manga OCR pipeline, tight box overlay, Layer 2 batch prompt, and offline Japanese translation`) trên nhánh `main`, remote `origin` (`https://github.com/CodeToiLam/DichTrungViet.git`).
- **Tài liệu kiến trúc đã tạo:** [`VIETLENS_OVERVIEW.md`](./VIETLENS_OVERVIEW.md) (trình bày cấu trúc thư mục, `DEFAULT_SETTINGS`, thứ tự từ điển, luồng Web Text, luồng dịch ảnh, prompt AI, và các điểm nghẽn đã phân tích).
- **Các file code chính đã chỉnh sửa trong `VietLensExtension/`:**
  - `VietLensExtension/manga-utils.js` — `detectSpeechBubblesFromRgba`, `isLikelySfxText`, `isRepetitiveOcrGarbage`, `isOcrGarbageBlock`, `expandVerticalBubbleBox`, `finalizeBlocksGeometryAndColors`, lọc `isBrightBubble`.
  - `VietLensExtension/offscreen.js` — `detectImageTextWithPpocr`, `recognizeSingleDetRegionWithTesseract`, probe `jpn_vert`, `lowConfRegions`, color sampling, tích hợp Chrome Built-in `Translator` API.
  - `VietLensExtension/background.js` — `translateMangaImagePipeline`, `runOfflineOcrOnTile`, `cropRegionsAndRecognizeWithVision`, `translateLayer1Offline`, safety settings cho Gemini, debug stats `[VietLens Image]`.
  - `VietLensExtension/content.js` & `VietLensExtension/content.css` — `renderImageBubbles`, `fitBubbleTypography`, `.vl-ext-bubble-mask`, `.vl-box-normal` / `.vl-box-scream` / `.vl-box-whisper` / `.vl-box-sfx`, runtime `cssColorLuminance` clamp.
  - `VietLensExtension/popup.html`, `VietLensExtension/popup.js`, `VietLensExtension/popup.css` — chế độ dịch ảnh (`ecommerce` vs `comic`), toggle `translateSFX`, cảnh báo trạng thái Lớp 2 khi chọn `styleProfile === "vietphrase"`.
  - `VietLensExtension/multi-lang-engine.js`, `VietLensExtension/vietphrase-engine.js`, bộ từ điển `VietLensExtension/dict/*` và script `scripts/*`.
- **Kiểm tra trước khi push:**
  - `node --check` pass trên `manga-utils.js`, `multi-lang-engine.js`, `background.js`, `offscreen.js`, `content.js`.
  - `npm.cmd --prefix web test` pass `52/52` test cases (`web/tests/manga-utils.test.ts`, `web/tests/multi-lang-engine.test.ts`, `web/tests/vietphrase-engine.test.ts`).
