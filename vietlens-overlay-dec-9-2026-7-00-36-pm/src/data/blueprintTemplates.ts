import type { ContentMode, PlatformTarget } from "../types/translator";

export interface ReferenceRepo {
  name: string;
  author: string;
  stack: string;
  highlight: string;
  lesson: string;
}

export const REFERENCE_REPOS: ReferenceRepo[] = [
  {
    name: "OverTranslate",
    author: "Hon-Lu",
    stack: "C# · Windows",
    highlight: "Dịch thời gian thực cho game, manga và video",
    lesson: "Kỹ thuật vẽ đè chữ dịch trực tiếp đúng tọa độ chữ gốc mượt mà.",
  },
  {
    name: "Translumo",
    author: "ramjke",
    stack: "C# · Windows",
    highlight: "Chuẩn mực hiệu năng dịch phụ đề game",
    lesson: "Tối ưu đa luồng chụp màn hình + lọc khung hình trùng chống tụt FPS.",
  },
  {
    name: "Screen-Translator",
    author: "Kushisusumita",
    stack: "Rust · egui",
    highlight: "Siêu nhẹ, chạy mượt cả trong game toàn màn hình",
    lesson: "Bấm phím tắt khoanh vùng nhanh, chiếm RAM cực thấp (~20–60MB).",
  },
  {
    name: "Overlay-Translator",
    author: "ciddwd",
    stack: "Kotlin · Android",
    highlight: "Chạy không cần root trên điện thoại",
    lesson: "Kết hợp MediaProjection + OCR trên thiết bị + lớp phủ WindowManager.",
  },
  {
    name: "RapidOCR",
    author: "RapidAI",
    stack: "ONNX · Đa nền tảng",
    highlight: "Chuyển đổi PP-OCRv4/v5 sang ONNX siêu gọn",
    lesson: "Nhận diện Trung, Nhật, Anh chỉ 15–30ms kèm sẵn Bounding Box tọa độ.",
  },
];

export interface TechStackRow {
  criterion: string;
  csharp: string;
  rust: string;
  python: string;
  android: string;
}

export const TECH_STACK_MATRIX: TechStackRow[] = [
  {
    criterion: "Mức tiêu thụ RAM",
    csharp: "Thấp (~50–100 MB)",
    rust: "Siêu thấp (~20–60 MB)",
    python: "Rất cao (500 MB–1.5 GB)",
    android: "Nhẹ (~60–110 MB)",
  },
  {
    criterion: "Độ khó triển khai",
    csharp: "Trung bình, sẵn Win32/WPF",
    rust: "Cao, kiểm soát bộ nhớ chặt",
    python: "Dễ code nhưng đóng gói nặng",
    android: "Trung bình (quyền Overlay)",
  },
  {
    criterion: "Độ mượt lớp phủ",
    csharp: "Rất mượt, xuyên chuột gốc",
    rust: "Tuyệt đối mượt, ~0% CPU khi nghỉ",
    python: "Dễ giật nếu quét liên tục",
    android: "Mượt (FLAG_NOT_TOUCHABLE)",
  },
  {
    criterion: "Thư viện OCR chuẩn",
    csharp: "RapidOcrNet (NuGet + DirectML)",
    rust: "ort (ONNX Runtime trực tiếp)",
    python: "rapidocr-onnxruntime",
    android: "RapidOCR Android / ML Kit",
  },
];

export interface PhaseChecklistItem {
  id: string;
  phase: string;
  title: string;
  detail: string;
}

export const ROADMAP_PHASES: PhaseChecklistItem[] = [
  {
    id: "phase-1-tray",
    phase: "Giai đoạn 1",
    title: "Dựng khung chụp & Cửa sổ Overlay xuyên chuột",
    detail: "Chạy ngầm System Tray, bắt phím tắt toàn cục Alt + Q và tạo lớp kính trong suốt Topmost xuyên chuột.",
  },
  {
    id: "phase-2-ocr",
    phase: "Giai đoạn 2",
    title: "Gắn mắt thần RapidOCR (PP-OCRv4/v5 ONNX)",
    detail: "Đưa vùng ảnh chụp qua ONNX Runtime DirectML để lấy tọa độ khung chữ (x, y, w, h) Trung – Nhật – Anh.",
  },
  {
    id: "phase-3-translate",
    phase: "Giai đoạn 3",
    title: "Tự phát hiện ngôn ngữ, Dịch ngữ cảnh & Cache 0ms",
    detail: "Gọi Gemini Flash kèm Từ điển cố định, lưu bộ nhớ đệm cục bộ để câu lặp lại hiện ra trong 0ms.",
  },
  {
    id: "phase-4-mask",
    phase: "Giai đoạn 4",
    title: "Chống lag Frame Diffing, Che nền viền & Auto-fit chữ",
    detail: "So sánh dHash + chờ đứng yên 150ms, lấy màu trung vị viền che chữ gốc và tự co giãn cỡ chữ tiếng Việt.",
  },
];

export interface StarterCodeFile {
  filename: string;
  language: string;
  summary: string;
  code: string;
}

export interface PlatformBlueprint {
  id: PlatformTarget;
  label: string;
  subtitle: string;
  ramBudget: string;
  recommendedFor: string;
  folderTree: string;
  files: StarterCodeFile[];
}

export function getBlueprintForSelection(
  platform: PlatformTarget,
  content: ContentMode
): PlatformBlueprint {
  const modeNote =
    content === "game"
      ? "Tối ưu cho Game toàn màn hình (Borderless Windowed + DirectX Desktop Duplication + Debounce 150ms)"
      : content === "manga"
      ? "Tối ưu cho Manga/Manhua (Nhận diện bóng thoại dọc/ngang + Che nền trắng kem + Từ điển kiếm hiệp)"
      : "Tối ưu cho Web/App Desktop (Khoanh vùng linh hoạt Alt+Q + Cache nhãn UI 0ms)";

  if (platform === "csharp-wpf") {
    return {
      id: "csharp-wpf",
      label: "C# (.NET 8 + WPF + Win32)",
      subtitle: modeNote,
      ramBudget: "~55–95 MB RAM",
      recommendedFor: "Cân bằng nhất cho PC Windows: code nhanh, xuyên chuột gốc, sẵn NuGet RapidOcrNet.",
      folderTree: `VietLens.Windows/
├── VietLens.csproj          # .NET 8 WPF + Direct3D11 + RapidOcrNet
├── App.xaml.cs              # System Tray + phím tắt Alt + Q
├── Core/
│   ├── Capture/
│   │   └── DxgiCapture.cs   # Desktop Duplication API
│   ├── Diffing/
│   │   └── FrameDiffGate.cs # dHash 64-bit + debounce 150ms
│   ├── Ocr/
│   │   └── RapidOcrNet.cs   # PP-OCRv4/v5 ONNX (DirectML)
│   └── Translate/
│       ├── GeminiClient.cs  # Dịch mượt ngữ cảnh ${content === "game" ? "Game" : content === "manga" ? "Manhua" : "App"}
│       └── MemoryCache.cs   # Bộ nhớ đệm 0ms cục bộ
└── Overlay/
    ├── OverlayWindow.xaml   # Cửa sổ Topmost trong suốt
    ├── Win32Interop.cs      # WS_EX_TRANSPARENT | LAYERED
    └── MaskRenderer.cs      # Che nền viền + Auto-fit chữ`,
      files: [
        {
          filename: "Overlay/Win32Interop.cs",
          language: "csharp",
          summary: "Bí quyết 1: Gắn cờ Win32 để cửa sổ lớp phủ tàng hình và xuyên chuột 100% xuống game/app bên dưới.",
          code: `using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace VietLens.Overlay;

public static class Win32Interop
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
    private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")]
    private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    public static void EnableClickThrough(Window window)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        var exStyle = GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64();
        exStyle |= WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW;
        SetWindowLongPtr64(hwnd, GWL_EXSTYLE, new IntPtr(exStyle));
    }
}`,
        },
        {
          filename: "Core/Diffing/PerceptualHash.cs",
          language: "csharp",
          summary: "Bí quyết 2: Tính mã băm dHash 64-bit và chỉ kích hoạt OCR khi khung hình đổi và đứng yên >= 150ms.",
          code: `using System;
using System.Numerics;

namespace VietLens.Core.Diffing;

public sealed class FrameDiffGate
{
    private ulong _lastStableHash;
    private ulong _pendingHash;
    private DateTime _pendingSince;
    private readonly int _threshold;
    private readonly TimeSpan _debounce = TimeSpan.FromMilliseconds(150);

    public FrameDiffGate(int hammingThreshold = 6) => _threshold = hammingThreshold;

    public static ulong ComputeDHash(ReadOnlySpan<byte> gray9x8)
    {
        ulong hash = 0;
        for (int row = 0; row < 8; row++)
        {
            int offset = row * 9;
            for (int col = 0; col < 8; col++)
            {
                hash <<= 1;
                if (gray9x8[offset + col] > gray9x8[offset + col + 1]) hash |= 1UL;
            }
        }
        return hash;
    }

    public bool ShouldTriggerOcr(ulong currentHash, DateTime utcNow)
    {
        int dist = BitOperations.PopCount(_lastStableHash ^ currentHash);
        if (dist < _threshold) { _pendingHash = 0; return false; }

        if (_pendingHash != 0 && BitOperations.PopCount(_pendingHash ^ currentHash) <= 2)
        {
            if (utcNow - _pendingSince >= _debounce)
            {
                _lastStableHash = currentHash;
                _pendingHash = 0;
                return true;
            }
            return false;
        }

        _pendingHash = currentHash;
        _pendingSince = utcNow;
        return false;
    }
}`,
        },
        {
          filename: "Overlay/MaskRenderer.cs",
          language: "csharp",
          summary: "Bí quyết 3 & 4: Lấy màu trung vị các pixel viền quanh khung OCR để che chữ cũ và tự động co cỡ chữ Việt.",
          code: `using System.Windows;
using System.Windows.Media;

namespace VietLens.Overlay;

public static class MaskRenderer
{
    public static Color PickContrastTextColor(Color bg)
    {
        double luminance = (0.2126 * bg.R + 0.7152 * bg.G + 0.0722 * bg.B) / 255.0;
        return luminance > 0.45 ? Color.FromRgb(15, 23, 42) : Color.FromRgb(248, 250, 252);
    }

    public static double FitFontSize(string vietnameseText, double boxWidth, double boxHeight, Typeface face)
    {
        double low = 11, high = 32, best = 12;
        while (low <= high)
        {
            double mid = (low + high) / 2.0;
            var ft = new FormattedText(
                vietnameseText,
                System.Globalization.CultureInfo.CurrentUICulture,
                FlowDirection.LeftToRight,
                face,
                mid,
                Brushes.White,
                1.0) { MaxTextWidth = Math.Max(20, boxWidth - 12) };

            if (ft.Height <= boxHeight - 8) { best = mid; low = mid + 1; }
            else { high = mid - 1; }
        }
        return best;
    }
}`,
        },
      ],
    };
  }

  if (platform === "rust-egui") {
    return {
      id: "rust-egui",
      label: "Rust (egui + Win32 + ONNX)",
      subtitle: modeNote,
      ramBudget: "~22–58 MB RAM",
      recommendedFor: "Siêu nhẹ cho máy yếu hoặc game nặng GPU: gần như 0% CPU khi màn hình đứng yên.",
      folderTree: `vietlens-rs/
├── Cargo.toml                   # eframe/egui, windows-rs, ort (DirectML), reqwest
├── src/
│   ├── main.rs                  # Khởi chạy Tray icon + Hotkey Alt+Q + Overlay loop
│   ├── capture/
│   │   └── dxgi.rs              # DirectX Desktop Duplication không copy dư bộ nhớ
│   ├── diff/
│   │   └── dhash.rs             # So sánh 64-bit dHash & debounce 150ms
│   ├── ocr/
│   │   └── rapid_onnx.rs        # Chạy thẳng PP-OCRv4/v5 Mobile qua crate ort
│   ├── translate/
│   │   └── cache_client.rs      # Cache DashMap 0ms + gọi dịch ${content === "game" ? "Game" : content === "manga" ? "Manhua" : "App"}
│   └── overlay/
│       ├── win32_clickthrough.rs# Gắn WS_EX_TRANSPARENT | WS_EX_LAYERED
│       └── painter.rs           # Vẽ bo góc màu nền viền + chữ Việt auto-fit`,
      files: [
        {
          filename: "src/overlay/win32_clickthrough.rs",
          language: "rust",
          summary: "Gắn cờ xuyên chuột trực tiếp trên HWND bằng windows-rs để không chặn chuột trong game.",
          code: `use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE,
    WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

pub unsafe fn enable_click_through(hwnd: HWND) {
    let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    let flags = (WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW).0 as isize;
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | flags);
}`,
        },
        {
          filename: "src/diff/dhash.rs",
          language: "rust",
          summary: "Thuật toán dHash 64-bit siêu tốc không cấp phát heap, chỉ đánh thức OCR sau 150ms ổn định.",
          code: `use std::time::{Duration, Instant};

pub fn compute_dhash(gray_9x8: &[u8; 72]) -> u64 {
    let mut hash = 0u64;
    for row in 0..8 {
        let base = row * 9;
        for col in 0..8 {
            hash <<= 1;
            if gray_9x8[base + col] > gray_9x8[base + col + 1] {
                hash |= 1;
            }
        }
    }
    hash
}

pub struct FrameDiffGate {
    last_stable: u64,
    pending: Option<(u64, Instant)>,
    threshold: u32,
    debounce: Duration,
}

impl FrameDiffGate {
    pub fn new(threshold: u32) -> Self {
        Self { last_stable: 0, pending: None, threshold, debounce: Duration::from_millis(150) }
    }

    pub fn check(&mut self, current: u64, now: Instant) -> bool {
        if (self.last_stable ^ current).count_ones() < self.threshold {
            self.pending = None;
            return false;
        }
        match self.pending {
            Some((h, since)) if (h ^ current).count_ones() <= 2 => {
                if now.duration_since(since) >= self.debounce {
                    self.last_stable = current;
                    self.pending = None;
                    return true;
                }
                false
            }
            _ => {
                self.pending = Some((current, now));
                false
            }
        }
    }
}`,
        },
      ],
    };
  }

  return {
    id: "android-kotlin",
    label: "Kotlin (Android Không Root)",
    subtitle: modeNote,
    ramBudget: "~65–110 MB RAM",
    recommendedFor: "Đọc manhua/manga hoặc chơi game mobile trực tiếp trên điện thoại mà không cần root máy.",
    folderTree: `VietLensAndroid/
├── app/src/main/
│   ├── AndroidManifest.xml          # SYSTEM_ALERT_WINDOW + FOREGROUND_SERVICE_MEDIA_PROJECTION
│   └── java/com/vietlens/overlay/
│       ├── service/
│       │   └── ScreenCaptureService.kt # MediaProjection + ImageReader lấy khung hình nhẹ
│       ├── ocr/
│       │   └── RapidOcrOnnx.kt      # ONNX Runtime Mobile (PP-OCRv4 int8) chạy offline
│       ├── translate/
│       │   └── CacheTranslator.kt   # Room DB cache 0ms + API dịch ngữ cảnh
│       └── ui/
│           ├── OverlayCanvasView.kt # Vẽ khung bo góc lấy màu viền + chữ Việt auto-fit
│           └── FloatingBubble.kt    # Nút nổi bật/tắt dịch & khoanh vùng nhanh`,
    files: [
      {
        filename: "ui/OverlayCanvasView.kt",
        language: "kotlin",
        summary: "Tạo lớp phủ WindowManager xuyên chạm (FLAG_NOT_TOUCHABLE) không cần quyền root trên Android.",
        code: `package com.vietlens.overlay.ui

import android.graphics.PixelFormat
import android.view.Gravity
import android.view.WindowManager

fun createClickThroughParams(): WindowManager.LayoutParams {
    return WindowManager.LayoutParams(
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT
    ).apply {
        gravity = Gravity.TOP or Gravity.START
    }
}`,
      },
      {
        filename: "service/ScreenCaptureService.kt",
        language: "kotlin",
        summary: "Chụp ảnh màn hình bằng MediaProjection kết hợp kiểm tra dHash trước khi gọi OCR.",
        code: `package com.vietlens.overlay.service

import android.graphics.Bitmap

fun computeDHash64(bitmap: Bitmap): Long {
    val tiny = Bitmap.createScaledBitmap(bitmap, 9, 8, true)
    var hash = 0L
    for (y in 0 until 8) {
        for (x in 0 until 8) {
            val left = luma(tiny.getPixel(x, y))
            val right = luma(tiny.getPixel(x + 1, y))
            hash = (hash shl 1) or if (left > right) 1L else 0L
        }
    }
    tiny.recycle()
    return hash
}

private fun luma(pixel: Int): Int {
    val r = (pixel shr 16) and 0xFF
    val g = (pixel shr 8) and 0xFF
    val b = pixel and 0xFF
    return (r * 77 + g * 150 + b * 29) shr 8
}`,
      },
    ],
  };
}
