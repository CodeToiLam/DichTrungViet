using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using RapidOcrNet;
using SkiaSharp;

namespace VietLensDesktop.Engine;

public sealed class OcrBoxResult
{
    public required string SourceText { get; init; }
    public string TranslatedText { get; set; } = string.Empty;
    public int X { get; init; }
    public int Y { get; init; }
    public int Width { get; init; }
    public int Height { get; init; }
    public byte BgR { get; init; }
    public byte BgG { get; init; }
    public byte BgB { get; init; }
    public bool UseDarkText { get; init; }
    public bool IsAiUpgraded { get; set; }
}

public sealed class OcrService : IDisposable
{
    private readonly RapidOcr _ocr = new();
    private bool _initialized;

    public bool UsingChineseModel { get; private set; }
    public string ModelStatusText { get; private set; } = "Chưa khởi tạo OCR";

    public void Initialize()
    {
        if (_initialized) return;

        string modelsV5Dir = Path.Combine(AppContext.BaseDirectory, "models", "v5");
        string detPath = Path.Combine(modelsV5Dir, "ch_PP-OCRv5_mobile_det.onnx");
        string clsPath = Path.Combine(modelsV5Dir, "ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx");
        string chRecPath = Path.Combine(modelsV5Dir, "ch_PP-OCRv5_rec_mobile.onnx");
        string chDictPath = Path.Combine(modelsV5Dir, "ppocrv5_dict.txt");

        if (File.Exists(detPath) && File.Exists(clsPath) && File.Exists(chRecPath) && File.Exists(chDictPath))
        {
            using var sessionOpts = RapidOcr.GetDefaultSessionOptions();
            _ocr.InitModels(detPath, clsPath, chRecPath, chDictPath, sessionOpts);
            UsingChineseModel = true;
            ModelStatusText = "PP-OCRv5 Trung/Anh (Offline)";
        }
        else
        {
            _ocr.InitModels(RapidOcrModelSet.PPOCRv5Latin);
            UsingChineseModel = false;
            ModelStatusText = "PP-OCRv5 Latin (Thiếu model Trung)";
        }

        // Warm up ONNX inference graph once so the first user F8 scan is fast
        using (var warm = new SKBitmap(64, 32, SKColorType.Bgra8888, SKAlphaType.Premul))
        {
            _ocr.Detect(warm, RapidOcrOptions.Default with { DoAngle = false, ImgResize = 640 });
        }

        _initialized = true;
    }

    public static Bitmap CaptureRegion(int x, int y, int width, int height)
    {
        int safeW = Math.Max(32, width);
        int safeH = Math.Max(32, height);
        var bmp = new Bitmap(safeW, safeH, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(bmp);
        g.CopyFromScreen(x, y, 0, 0, new Size(safeW, safeH), CopyPixelOperation.SourceCopy);
        return bmp;
    }

    public static ulong ComputeDHash(Bitmap bmp)
    {
        // Downsample to 9x8 grayscale for fast perceptual frame diff
        using var small = new Bitmap(9, 8, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(small))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
            g.DrawImage(bmp, 0, 0, 9, 8);
        }

        var data = small.LockBits(new Rectangle(0, 0, 9, 8), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            byte[] buf = new byte[data.Stride * 8];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);

            ulong hash = 0;
            int bit = 0;
            for (int row = 0; row < 8; row++)
            {
                int rowOffset = row * data.Stride;
                for (int col = 0; col < 8; col++)
                {
                    int idxA = rowOffset + col * 4;
                    int idxB = rowOffset + (col + 1) * 4;
                    int lumA = buf[idxA + 2] * 30 + buf[idxA + 1] * 59 + buf[idxA] * 11;
                    int lumB = buf[idxB + 2] * 30 + buf[idxB + 1] * 59 + buf[idxB] * 11;
                    if (lumA > lumB)
                    {
                        hash |= (1UL << bit);
                    }
                    bit++;
                }
            }
            return hash;
        }
        finally
        {
            small.UnlockBits(data);
        }
    }

    public static int HammingDistance(ulong a, ulong b)
        => System.Numerics.BitOperations.PopCount(a ^ b);

    public List<OcrBoxResult> RecognizeBitmap(Bitmap bmp)
    {
        if (!_initialized) Initialize();

        var results = new List<OcrBoxResult>();
        var bmpData = bmp.LockBits(
            new Rectangle(0, 0, bmp.Width, bmp.Height),
            ImageLockMode.ReadOnly,
            PixelFormat.Format32bppArgb);

        byte[] rawPixels;
        int stride = bmpData.Stride;
        try
        {
            rawPixels = new byte[stride * bmp.Height];
            Marshal.Copy(bmpData.Scan0, rawPixels, 0, rawPixels.Length);
        }
        finally
        {
            bmp.UnlockBits(bmpData);
        }

        using var skBmp = new SKBitmap(bmp.Width, bmp.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
        IntPtr skPtr = skBmp.GetPixels();
        Marshal.Copy(rawPixels, 0, skPtr, rawPixels.Length);

        var options = RapidOcrOptions.Default with
        {
            DoAngle = false,
            TextScore = 0.45f,
            ImgResize = 1280,
        };

        OcrResult ocrResult = _ocr.Detect(skBmp, options);
        if (ocrResult.TextBlocks == null || ocrResult.TextBlocks.Length == 0)
        {
            return results;
        }

        foreach (var block in ocrResult.TextBlocks)
        {
            string text = (block.Text ?? string.Empty).Trim();
            if (text.Length == 0) continue;

            var pts = block.BoxPoints;
            if (pts == null || pts.Length < 4) continue;

            int minX = Math.Max(0, pts.Min(p => (int)p.X));
            int minY = Math.Max(0, pts.Min(p => (int)p.Y));
            int maxX = Math.Min(bmp.Width, pts.Max(p => (int)p.X));
            int maxY = Math.Min(bmp.Height, pts.Max(p => (int)p.Y));

            int boxW = Math.Max(16, maxX - minX);
            int boxH = Math.Max(14, maxY - minY);

            var (r, g, b) = SampleBorderMedianColor(rawPixels, stride, bmp.Width, bmp.Height, minX, minY, boxW, boxH);
            double luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
            bool useDarkText = luminance > 0.56;

            results.Add(new OcrBoxResult
            {
                SourceText = text,
                X = minX,
                Y = minY,
                Width = boxW,
                Height = boxH,
                BgR = r,
                BgG = g,
                BgB = b,
                UseDarkText = useDarkText,
            });
        }

        return MergeAdjacentDialogueLines(results);
    }

    /// <summary>
    /// Merges stacked dialogue lines that share similar horizontal bounds and background color
    /// so multi-line game/manga bubbles translate as one coherent sentence.
    /// </summary>
    private static List<OcrBoxResult> MergeAdjacentDialogueLines(List<OcrBoxResult> lines)
    {
        if (lines.Count <= 1) return lines;

        var sorted = lines.OrderBy(l => l.Y).ThenBy(l => l.X).ToList();
        var merged = new List<OcrBoxResult>();

        foreach (var cur in sorted)
        {
            if (merged.Count == 0)
            {
                merged.Add(cur);
                continue;
            }

            var prev = merged[^1];
            int verticalGap = cur.Y - (prev.Y + prev.Height);
            int maxLineH = Math.Max(prev.Height, cur.Height);
            int overlapX = Math.Min(prev.X + prev.Width, cur.X + cur.Width) - Math.Max(prev.X, cur.X);
            int minW = Math.Min(prev.Width, cur.Width);
            int colorDiff = Math.Abs(prev.BgR - cur.BgR) + Math.Abs(prev.BgG - cur.BgG) + Math.Abs(prev.BgB - cur.BgB);

            bool sameParagraph =
                verticalGap >= -6 &&
                verticalGap <= maxLineH * 0.75 &&
                overlapX > minW * 0.45 &&
                colorDiff < 65;

            if (sameParagraph)
            {
                int nx = Math.Min(prev.X, cur.X);
                int ny = Math.Min(prev.Y, cur.Y);
                int nMaxX = Math.Max(prev.X + prev.Width, cur.X + cur.Width);
                int nMaxY = Math.Max(prev.Y + prev.Height, cur.Y + cur.Height);

                merged[^1] = new OcrBoxResult
                {
                    SourceText = prev.SourceText + (VietPhraseEngine.ContainsCjk(cur.SourceText) ? "" : " ") + cur.SourceText,
                    X = nx,
                    Y = ny,
                    Width = nMaxX - nx,
                    Height = nMaxY - ny,
                    BgR = prev.BgR,
                    BgG = prev.BgG,
                    BgB = prev.BgB,
                    UseDarkText = prev.UseDarkText,
                };
            }
            else
            {
                merged.Add(cur);
            }
        }

        return merged;
    }

    private static (byte r, byte g, byte b) SampleBorderMedianColor(
        byte[] bgra, int stride, int imgW, int imgH, int x, int y, int w, int h)
    {
        var rs = new List<byte>(48);
        var gs = new List<byte>(48);
        var bs = new List<byte>(48);

        int pad = 2;
        int x0 = Math.Max(0, x - pad);
        int y0 = Math.Max(0, y - pad);
        int x1 = Math.Min(imgW - 1, x + w + pad);
        int y1 = Math.Min(imgH - 1, y + h + pad);

        int stepX = Math.Max(1, (x1 - x0) / 10);
        int stepY = Math.Max(1, (y1 - y0) / 6);

        void SamplePoint(int px, int py)
        {
            int idx = py * stride + px * 4;
            if (idx < 0 || idx + 2 >= bgra.Length) return;
            bs.Add(bgra[idx]);
            gs.Add(bgra[idx + 1]);
            rs.Add(bgra[idx + 2]);
        }

        for (int px = x0; px <= x1; px += stepX)
        {
            SamplePoint(px, y0);
            SamplePoint(px, y1);
        }
        for (int py = y0; py <= y1; py += stepY)
        {
            SamplePoint(x0, py);
            SamplePoint(x1, py);
        }

        if (rs.Count == 0) return (18, 24, 38);
        rs.Sort();
        gs.Sort();
        bs.Sort();
        int mid = rs.Count / 2;
        return (rs[mid], gs[mid], bs[mid]);
    }

    public void Dispose()
    {
        _ocr.Dispose();
    }
}
