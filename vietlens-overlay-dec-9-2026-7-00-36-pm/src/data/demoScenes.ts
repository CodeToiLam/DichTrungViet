import type { DemoScene } from "../types/translator";

export const DEMO_SCENES: DemoScene[] = [
  {
    id: "jrpg-ja",
    title: "Game RPG — Thành cổ hoàng hôn (Nhật)",
    shortLabel: "Game JRPG (Nhật)",
    mode: "game",
    sourceLang: "ja",
    imageUrl: "/src/assets/images/scene_jrpg_castle_1796813509406.jpg",
    description:
      "Khung thoại game tối màu + bảng nhiệm vụ góc trên. Kiểm thử kỹ thuật lấy màu nền tối và tự đổi chữ tiếng Việt sáng màu.",
    frames: [
      {
        label: "Cảnh 1 — Cổng thành cổ",
        bubbles: [
          {
            id: "jrpg-f1-hud",
            style: "jrpg-hud",
            bbox: [48, 668, 170, 962],
            sourceText: "クエスト：霧の城門を突破せよ\n残り時間 04:30",
            translatedText: "Nhiệm vụ: Đột phá Cổng Thành Sương Mù\nThời gian còn lại 04:30",
            detectedLang: "JA",
          },
          {
            id: "jrpg-f1-dlg",
            style: "jrpg-box",
            bbox: [730, 88, 938, 912],
            speaker: "銀髪の騎士アリア",
            speakerVi: "Kỵ sĩ tóc bạc Aria",
            sourceText:
              "この先の玉座の間には強大な魔気が満ちている。回復アイテムを確認してから進もう。",
            translatedText:
              "Phía trước đại điện tràn ngập ma khí cực mạnh. Hãy kiểm tra vật phẩm hồi máu rồi hẵng tiến lên.",
            detectedLang: "JA",
          },
        ],
      },
      {
        label: "Cảnh 2 — Chuẩn bị giao chiến",
        bubbles: [
          {
            id: "jrpg-f2-hud",
            style: "jrpg-hud",
            bbox: [48, 668, 170, 962],
            sourceText: "ボス戦準備：スキルを装備\nHP 1240 / MP 320",
            translatedText: "Chuẩn bị đánh trùm: Trang bị kỹ năng\nSinh lực 1240 / Nội lực 320",
            detectedLang: "JA",
          },
          {
            id: "jrpg-f2-dlg",
            style: "jrpg-box",
            bbox: [730, 88, 938, 912],
            speaker: "銀髪の騎士アリア",
            speakerVi: "Kỵ sĩ tóc bạc Aria",
            sourceText:
              "敵の結界が弱まった今が好機だ！合図と同時に奥義を放つぞ！",
            translatedText:
              "Kết giới của địch vừa suy yếu, cơ hội đến rồi! Ngay khi ta ra hiệu, hãy tung tuyệt kỹ!",
            detectedLang: "JA",
          },
        ],
      },
    ],
  },
  {
    id: "manhua-zh",
    title: "Truyện Manhua — Kiếm khách dưới trăng (Trung)",
    shortLabel: "Manhua (Trung)",
    mode: "manga",
    sourceLang: "zh",
    imageUrl: "/src/assets/images/scene_manhua_wuxia_1796813507288.jpg",
    description:
      "Bóng thoại truyện tranh nền sáng + khung dẫn chuyện. Kiểm thử che nền trắng kem và co giãn cỡ chữ tiếng Việt không tràn bóng.",
    frames: [
      {
        label: "Trang 1 — Phục kích đỉnh núi",
        bubbles: [
          {
            id: "manhua-f1-cap",
            style: "manga-caption",
            bbox: [56, 56, 176, 396],
            sourceText: "青云山巅 · 子时三刻\n月冷风急，杀意暗涌",
            translatedText: "Đỉnh Thanh Vân · Canh ba\nTrăng lạnh gió gắt, sát khí ngầm dâng",
            detectedLang: "ZH",
          },
          {
            id: "manhua-f1-b1",
            style: "manga-bubble",
            bbox: [152, 412, 344, 676],
            sourceText: "区区魔教宵小，也敢在此阻我剑路？",
            translatedText: "Lũ tiểu nhân Ma Giáo cũng dám cản đường kiếm của ta sao?",
            detectedLang: "ZH",
          },
          {
            id: "manhua-f1-b2",
            style: "manga-bubble",
            bbox: [678, 568, 868, 924],
            sourceText: "这一剑名为「落樱断月」，接招吧！",
            translatedText: "Chiêu này gọi là \"Lạc Anh Đoạn Nguyệt\", tiếp chiêu đi!",
            detectedLang: "ZH",
          },
        ],
      },
      {
        label: "Trang 2 — Tung tuyệt chiêu",
        bubbles: [
          {
            id: "manhua-f2-cap",
            style: "manga-caption",
            bbox: [56, 56, 176, 396],
            sourceText: "剑气纵横三百步\n漫天落花皆为利刃",
            translatedText: "Kiếm khí tung hoành ba trăm bước\nCánh hoa rơi đầy trời đều hóa lưỡi dao",
            detectedLang: "ZH",
          },
          {
            id: "manhua-f2-b1",
            style: "manga-bubble",
            bbox: [152, 412, 344, 676],
            sourceText: "前辈的境界……竟然已经突破宗师！",
            translatedText: "Cảnh giới của tiền bối... hóa ra đã đột phá Tông Sư rồi sao!",
            detectedLang: "ZH",
          },
          {
            id: "manhua-f2-b2",
            style: "manga-bubble",
            bbox: [678, 568, 868, 924],
            sourceText: "今日饶你们一命，速速滚回总坛！",
            translatedText: "Hôm nay tha cho các ngươi một mạng, mau cút về tổng đàn!",
            detectedLang: "ZH",
          },
        ],
      },
    ],
  },
  {
    id: "app-en",
    title: "Phần mềm Desktop — Bảng cấu hình (Anh)",
    shortLabel: "Ứng dụng (Anh)",
    mode: "app",
    sourceLang: "en",
    imageUrl: "/src/assets/images/scene_desktop_workspace_1796813510184.jpg",
    description:
      "Cửa sổ phần mềm nền sáng kèm mô tả kỹ thuật tiếng Anh. Kiểm thử dịch UI gọn gàng, bám đúng bố cục nút và tiêu đề.",
    frames: [
      {
        label: "Cửa sổ 1 — Thiết lập hiệu năng",
        bubbles: [
          {
            id: "app-f1-header",
            style: "app-header",
            bbox: [130, 120, 232, 830],
            sourceText: "Hardware Acceleration & DirectML Pipeline Settings",
            translatedText: "Cài đặt Tăng tốc Phần cứng & Luồng DirectML",
            detectedLang: "EN",
          },
          {
            id: "app-f1-body",
            style: "app-window",
            bbox: [262, 120, 520, 830],
            sourceText:
              "Enable Desktop Duplication API to capture screen regions with minimal CPU overhead. Frame diffing skips OCR automatically while the viewport stays static.",
            translatedText:
              "Bật Desktop Duplication API để chụp vùng màn hình với mức CPU thấp nhất. So sánh khung hình tự bỏ qua OCR khi màn hình đứng yên.",
            detectedLang: "EN",
          },
          {
            id: "app-f1-footer",
            style: "app-window",
            bbox: [560, 120, 706, 830],
            sourceText:
              "Tip: Press Alt + Q at any time to lock a subtitle capture zone above fullscreen games.",
            translatedText:
              "Mẹo: Nhấn Alt + Q bất kỳ lúc nào để khóa vùng bắt phụ đề phía trên game toàn màn hình.",
            detectedLang: "EN",
          },
        ],
      },
      {
        label: "Cửa sổ 2 — Bộ nhớ đệm dịch",
        bubbles: [
          {
            id: "app-f2-header",
            style: "app-header",
            bbox: [130, 120, 232, 830],
            sourceText: "Zero-Latency Translation Cache & Glossary Sync",
            translatedText: "Bộ nhớ đệm dịch 0ms & Đồng bộ Từ điển",
            detectedLang: "EN",
          },
          {
            id: "app-f2-body",
            style: "app-window",
            bbox: [262, 120, 520, 830],
            sourceText:
              "Previously translated UI labels and dialogue lines are served locally in under 1 millisecond without sending duplicate network requests.",
            translatedText:
              "Các nhãn giao diện và câu thoại từng dịch sẽ hiển thị cục bộ dưới 1 mili-giây mà không gửi trùng yêu cầu mạng.",
            detectedLang: "EN",
          },
          {
            id: "app-f2-footer",
            style: "app-window",
            bbox: [560, 120, 706, 830],
            sourceText:
              "Export your glossary as JSON to keep character names and skill terms consistent across sessions.",
            translatedText:
              "Xuất từ điển ra tệp JSON để giữ tên nhân vật và thuật ngữ kỹ năng nhất quán qua từng phiên.",
            detectedLang: "EN",
          },
        ],
      },
    ],
  },
];
