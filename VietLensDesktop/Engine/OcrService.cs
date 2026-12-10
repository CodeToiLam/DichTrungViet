using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using RapidOcrNet;
using SkiaSharp;

namespace VietLensDesktop.Engine;

public sealed class OcrBoxResult
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N")[..8];
    public required string SourceText { get; init; }
    public string TranslatedText { get; set; } = string.Empty;
    public int X { get; set; }
    public int Y { get; set; }
    public int Width { get; set; }
    public int Height { get; set; }
    /// <summary>
    /// Median pixel height of individual OCR lines inside this merged block,
    /// used to match rendered Vietnamese font size closely to the original source text.
    /// </summary>
    public int SourceLineHeight { get; init; }
    public int LineCount { get; init; } = 1;
    public byte BgR { get; init; }
    public byte BgG { get; init; }
    public byte BgB { get; init; }
    public bool UseDarkText { get; init; }
    public bool IsAiUpgraded { get; set; }
    public bool FromMemory { get; set; }

    /// <summary>
    /// Virtual document Y coordinate (relative to scroll accumulator) for instant scroll-back restoration.
    /// </summary>
    public double VirtualY { get; set; }

    public OcrBoxResult CloneAtY(int newY) => new()
    {
        Id = Id,
        SourceText = SourceText,
        TranslatedText = TranslatedText,
        X = X,
        Y = newY,
        Width = Width,
        Height = Height,
        SourceLineHeight = SourceLineHeight > 0 ? SourceLineHeight : Height,
        LineCount = Math.Max(1, LineCount),
        BgR = BgR,
        BgG = BgG,
        BgB = BgB,
        UseDarkText = UseDarkText,
        IsAiUpgraded = IsAiUpgraded,
        FromMemory = FromMemory,
        VirtualY = VirtualY,
    };
}

public readonly record struct ScrollShiftResult(bool Matched, int DeltaYPx, double MeanAbsDiff, double ZeroDiff);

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

    /// <summary>
    /// Extracts a compact grayscale grid (default 48x96) for high-precision real-time vertical scroll tracking.
    /// Runs in ~1-2ms so overlays can glide smoothly with mouse-wheel scrolling.
    /// </summary>
    public static byte[] ExtractLumaGrid(Bitmap bmp, int gridW = 48, int gridH = 96)
    {
        using var small = new Bitmap(gridW, gridH, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(small))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
            g.DrawImage(bmp, 0, 0, gridW, gridH);
        }

        var outGrid = new byte[gridW * gridH];
        var data = small.LockBits(new Rectangle(0, 0, gridW, gridH), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            byte[] buf = new byte[data.Stride * gridH];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);

            for (int y = 0; y < gridH; y++)
            {
                int rowOff = y * data.Stride;
                int dstOff = y * gridW;
                for (int x = 0; x < gridW; x++)
                {
                    int idx = rowOff + x * 4;
                    outGrid[dstOff + x] = (byte)((buf[idx + 2] * 77 + buf[idx + 1] * 150 + buf[idx] * 29) >> 8);
                }
            }
        }
        finally
        {
            small.UnlockBits(data);
        }
        return outGrid;
    }

    /// <summary>
    /// Estimates exact vertical pixel shift between two consecutive region captures using
    /// 2D block-matching SAD with parabolic sub-row refinement.
    /// Positive DeltaYPx means content moved downward on screen (user scrolled UP).
    /// Negative DeltaYPx means content moved upward on screen (user scrolled DOWN).
    /// </summary>
    public static ScrollShiftResult EstimateVerticalScrollShift(
        byte[] prevGrid,
        byte[] currGrid,
        int gridW,
        int gridH,
        int regionHeightPx,
        int maxShiftRows = 36)
    {
        int expected = gridW * gridH;
        if (prevGrid.Length < expected || currGrid.Length < expected || regionHeightPx <= 0)
        {
            return new ScrollShiftResult(false, 0, 255, 255);
        }

        // Ignore outer 10% horizontal margins (scrollbars / fixed borders)
        int colStart = Math.Max(1, gridW / 10);
        int colEnd = Math.Min(gridW - 1, gridW - colStart);

        double ComputeMad(int dy)
        {
            int rStart = Math.Max(0, -dy);
            int rEnd = Math.Min(gridH, gridH - dy);
            int rows = rEnd - rStart;
            if (rows < gridH * 0.45) return 255.0;

            long sum = 0;
            int count = 0;
            for (int r = rStart; r < rEnd; r++)
            {
                int prevOff = r * gridW;
                int currOff = (r + dy) * gridW;
                for (int c = colStart; c < colEnd; c++)
                {
                    int diff = prevGrid[prevOff + c] - currGrid[currOff + c];
                    sum += diff < 0 ? -diff : diff;
                    count++;
                }
            }
            return count > 0 ? (double)sum / count : 255.0;
        }

        double zeroMad = ComputeMad(0);
        if (zeroMad < 1.2)
        {
            // Virtually identical static frame
            return new ScrollShiftResult(false, 0, zeroMad, zeroMad);
        }

        int clampedMax = Math.Min(maxShiftRows, gridH / 2 - 2);
        var madTable = new double[clampedMax * 2 + 1];
        madTable[clampedMax] = zeroMad;

        int bestDy = 0;
        double bestMad = zeroMad;

        for (int dy = -clampedMax; dy <= clampedMax; dy++)
        {
            if (dy == 0) continue;
            double mad = ComputeMad(dy);
            madTable[dy + clampedMax] = mad;
            if (mad < bestMad)
            {
                bestMad = mad;
                bestDy = dy;
            }
        }

        bool isScroll = bestDy != 0 && bestMad <= 14.5 && bestMad < zeroMad * 0.68;
        if (!isScroll)
        {
            return new ScrollShiftResult(false, 0, bestMad, zeroMad);
        }

        // Parabolic sub-row interpolation for smooth sub-grid pixel accuracy
        double refinedDy = bestDy;
        int idxBest = bestDy + clampedMax;
        if (idxBest > 0 && idxBest < madTable.Length - 1)
        {
            double left = madTable[idxBest - 1];
            double center = madTable[idxBest];
            double right = madTable[idxBest + 1];
            double denom = left - 2.0 * center + right;
            if (Math.Abs(denom) > 0.001)
            {
                double offset = Math.Clamp(0.5 * (left - right) / denom, -0.5, 0.5);
                refinedDy += offset;
            }
        }

        int deltaPx = (int)Math.Round(refinedDy * regionHeightPx / gridH);
        return new ScrollShiftResult(deltaPx != 0, deltaPx, bestMad, zeroMad);
    }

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
            TextScore = 0.48f,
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

            // Skip single isolated punctuation/symbol noise from OCR
            if (text.Length == 1 && !char.IsLetterOrDigit(text[0])) continue;

            var pts = block.BoxPoints;
            if (pts == null || pts.Length < 4) continue;

            int minX = Math.Max(0, pts.Min(p => (int)p.X));
            int minY = Math.Max(0, pts.Min(p => (int)p.Y));
            int maxX = Math.Min(bmp.Width, pts.Max(p => (int)p.X));
            int maxY = Math.Min(bmp.Height, pts.Max(p => (int)p.Y));

            int boxW = Math.Max(14, maxX - minX);
            int boxH = Math.Max(12, maxY - minY);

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
                SourceLineHeight = boxH,
                LineCount = 1,
                BgR = r,
                BgG = g,
                BgB = b,
                UseDarkText = useDarkText,
            });
        }

        return MergeNearbyTextBlocks(results);
    }

    private sealed class ParagraphCluster
    {
        public int X;
        public int Y;
        public int MaxX;
        public int MaxY;
        public byte BgR;
        public byte BgG;
        public byte BgB;
        public bool UseDarkText;
        public List<int> LineHeights = new();
        public List<string> Lines = new();

        public int Width => MaxX - X;
        public int Height => MaxY - Y;

        public int MedianLineHeight
        {
            get
            {
                if (LineHeights.Count == 0) return Height;
                var sorted = LineHeights.OrderBy(h => h).ToList();
                return sorted[sorted.Count / 2];
            }
        }
    }

    /// <summary>
    /// Two-pass spatial merger:
    /// 1) Merges horizontal fragments on the same visual line (e.g., split sentences in web/game UI).
    /// 2) Merges stacked lines into unified paragraphs even in multi-column layouts, using single-line
    ///    height rather than growing box height so 4 consecutive lines merge into 1 consistent block
    ///    with uniform source-matched font size.
    /// </summary>
    public static List<OcrBoxResult> MergeNearbyTextBlocks(List<OcrBoxResult> rawLines)
    {
        if (rawLines.Count <= 1) return rawLines;

        // Pass 1: Horizontal same-line merge
        var byRow = rawLines.OrderBy(l => l.Y + l.Height / 2).ThenBy(l => l.X).ToList();
        var lineMerged = new List<OcrBoxResult>(byRow.Count);

        foreach (var cur in byRow)
        {
            int mergeIdx = -1;
            int bestGap = int.MaxValue;

            for (int i = lineMerged.Count - 1; i >= 0; i--)
            {
                var cand = lineMerged[i];
                // Stop searching once we're clearly on a much earlier row
                if ((cur.Y + cur.Height / 2) - (cand.Y + cand.Height / 2) > Math.Max(cur.Height, cand.Height) * 1.2)
                {
                    break;
                }

                int overlapY = Math.Min(cand.Y + cand.Height, cur.Y + cur.Height) - Math.Max(cand.Y, cur.Y);
                int minH = Math.Min(cand.Height, cur.Height);
                int maxH = Math.Max(cand.Height, cur.Height);
                if (overlapY < minH * 0.50) continue;
                if ((double)minH / maxH < 0.65) continue;

                int horizGap = cur.X - (cand.X + cand.Width);
                // Allow slight overlap (-6px) up to ~1.35x line height gap on the same line
                if (horizGap < -6 || horizGap > maxH * 1.35) continue;

                int colorDiff = Math.Abs(cand.BgR - cur.BgR) + Math.Abs(cand.BgG - cur.BgG) + Math.Abs(cand.BgB - cur.BgB);
                if (colorDiff > 75) continue;

                if (horizGap < bestGap)
                {
                    bestGap = horizGap;
                    mergeIdx = i;
                }
            }

            if (mergeIdx >= 0)
            {
                var prev = lineMerged[mergeIdx];
                int nx = Math.Min(prev.X, cur.X);
                int ny = Math.Min(prev.Y, cur.Y);
                int nMaxX = Math.Max(prev.X + prev.Width, cur.X + cur.Width);
                int nMaxY = Math.Max(prev.Y + prev.Height, cur.Y + cur.Height);
                bool joinTight = VietPhraseEngine.ContainsCjk(prev.SourceText) && VietPhraseEngine.ContainsCjk(cur.SourceText) && bestGap < prev.SourceLineHeight * 0.45;

                lineMerged[mergeIdx] = new OcrBoxResult
                {
                    SourceText = prev.SourceText + (joinTight ? "" : " ") + cur.SourceText,
                    X = nx,
                    Y = ny,
                    Width = nMaxX - nx,
                    Height = nMaxY - ny,
                    SourceLineHeight = (prev.SourceLineHeight + cur.SourceLineHeight) / 2,
                    LineCount = 1,
                    BgR = prev.BgR,
                    BgG = prev.BgG,
                    BgB = prev.BgB,
                    UseDarkText = prev.UseDarkText,
                };
            }
            else
            {
                lineMerged.Add(cur);
            }
        }

        // Pass 2: Column-aware vertical paragraph merge (searches ALL open clusters above cur)
        var sorted = lineMerged.OrderBy(l => l.Y).ThenBy(l => l.X).ToList();
        var clusters = new List<ParagraphCluster>();

        foreach (var cur in sorted)
        {
            ParagraphCluster? bestCluster = null;
            int bestGap = int.MaxValue;

            for (int i = clusters.Count - 1; i >= 0; i--)
            {
                var c = clusters[i];
                int singleLineH = c.MedianLineHeight;
                int avgLineH = Math.Max(10, (singleLineH + cur.SourceLineHeight) / 2);

                int verticalGap = cur.Y - c.MaxY;
                // Must sit directly below the cluster within normal paragraph line-spacing (web line-height up to ~1.9)
                if (verticalGap < -Math.Max(6, avgLineH * 0.25) || verticalGap > avgLineH * 1.15)
                {
                    continue;
                }

                // Keep headings and body paragraphs separate if font sizes differ significantly
                double heightRatio = (double)Math.Min(singleLineH, cur.SourceLineHeight) / Math.Max(singleLineH, cur.SourceLineHeight);
                if (heightRatio < 0.65)
                {
                    continue;
                }

                // Similar background surface
                int colorDiff = Math.Abs(c.BgR - cur.BgR) + Math.Abs(c.BgG - cur.BgG) + Math.Abs(c.BgB - cur.BgB);
                if (colorDiff > 78)
                {
                    continue;
                }

                // Horizontal column/alignment compatibility (supports full lines, short trailing lines, and centered bubbles)
                int overlapX = Math.Min(c.MaxX, cur.X + cur.Width) - Math.Max(c.X, cur.X);
                int minW = Math.Max(1, Math.Min(c.Width, cur.Width));
                double overlapRatio = (double)overlapX / minW;

                bool leftAligned = Math.Abs(cur.X - c.X) <= avgLineH * 2.2 && cur.X + cur.Width <= c.MaxX + avgLineH * 3.5;
                int cCenter = (c.X + c.MaxX) / 2;
                int curCenter = cur.X + cur.Width / 2;
                bool centerAligned = Math.Abs(curCenter - cCenter) <= avgLineH * 2.2 && overlapX > 0;
                bool rightAligned = Math.Abs((cur.X + cur.Width) - c.MaxX) <= avgLineH * 1.8 && overlapX > 0;

                // Prevent accidentally merging two separate side-by-side columns
                bool sameColumn = (overlapRatio >= 0.35) || (overlapX > 0 && (leftAligned || centerAligned || rightAligned));
                if (!sameColumn)
                {
                    continue;
                }

                // Avoid merging unrelated tiny labels that are far apart horizontally
                if (cur.X > c.MaxX || cur.X + cur.Width < c.X)
                {
                    continue;
                }

                if (verticalGap < bestGap)
                {
                    bestGap = verticalGap;
                    bestCluster = c;
                }
            }

            if (bestCluster != null)
            {
                bestCluster.X = Math.Min(bestCluster.X, cur.X);
                bestCluster.Y = Math.Min(bestCluster.Y, cur.Y);
                bestCluster.MaxX = Math.Max(bestCluster.MaxX, cur.X + cur.Width);
                bestCluster.MaxY = Math.Max(bestCluster.MaxY, cur.Y + cur.Height);
                bestCluster.LineHeights.Add(cur.SourceLineHeight);
                bestCluster.Lines.Add(cur.SourceText);
            }
            else
            {
                clusters.Add(new ParagraphCluster
                {
                    X = cur.X,
                    Y = cur.Y,
                    MaxX = cur.X + cur.Width,
                    MaxY = cur.Y + cur.Height,
                    BgR = cur.BgR,
                    BgG = cur.BgG,
                    BgB = cur.BgB,
                    UseDarkText = cur.UseDarkText,
                    LineHeights = [cur.SourceLineHeight],
                    Lines = [cur.SourceText],
                });
            }
        }

        var merged = new List<OcrBoxResult>(clusters.Count);
        foreach (var c in clusters)
        {
            // Join CJK lines seamlessly without injecting extra spaces; join Latin lines with spaces
            string combinedText = c.Lines[0];
            for (int i = 1; i < c.Lines.Count; i++)
            {
                string nextLine = c.Lines[i];
                bool bothCjk = VietPhraseEngine.ContainsCjk(combinedText) && VietPhraseEngine.ContainsCjk(nextLine);
                combinedText += (bothCjk ? "" : " ") + nextLine;
            }

            merged.Add(new OcrBoxResult
            {
                SourceText = combinedText,
                X = c.X,
                Y = c.Y,
                Width = c.Width,
                Height = c.Height,
                SourceLineHeight = c.MedianLineHeight,
                LineCount = c.Lines.Count,
                BgR = c.BgR,
                BgG = c.BgG,
                BgB = c.BgB,
                UseDarkText = c.UseDarkText,
            });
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
