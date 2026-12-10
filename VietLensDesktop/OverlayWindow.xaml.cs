using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using VietLensDesktop.Engine;
using WpfColor = System.Windows.Media.Color;
using WpfBrushes = System.Windows.Media.Brushes;
using WpfFontFamily = System.Windows.Media.FontFamily;

namespace VietLensDesktop;

public partial class OverlayWindow : Window
{
    private static readonly WpfFontFamily OverlayFont = new("Be Vietnam Pro, Segoe UI, Arial");

    private Canvas? _regionClipCanvas;
    private readonly List<(Border Card, double TopDip, double HeightDip)> _renderedCards = new();
    private double _lastRegHeightDip;

    public OverlayWindow()
    {
        InitializeComponent();
        Loaded += (_, _) =>
        {
            PositionToVirtualScreen();
            Win32Helper.MakeClickThroughOverlay(this);
        };
    }

    public void PositionToVirtualScreen()
    {
        Left = SystemParameters.VirtualScreenLeft;
        Top = SystemParameters.VirtualScreenTop;
        Width = SystemParameters.VirtualScreenWidth;
        Height = SystemParameters.VirtualScreenHeight;
    }

    private sealed class PlannedCard
    {
        public required OcrBoxResult Block { get; init; }
        public double Left { get; set; }
        public double Top { get; set; }
        public double Width { get; set; }
        public double Height { get; set; }
        public double FontSize { get; set; }
        public FontWeight FontWeight { get; set; }
    }

    public void RenderOverlay(
        int regionPxX,
        int regionPxY,
        int regionPxW,
        int regionPxH,
        IReadOnlyList<OcrBoxResult> blocks,
        double opacity,
        double fontScale,
        bool showRegionBorder)
    {
        OverlayCanvas.Children.Clear();
        _renderedCards.Clear();
        PositionToVirtualScreen();

        var source = PresentationSource.FromVisual(this);
        double invScaleX = source?.CompositionTarget?.TransformFromDevice.M11 ?? 1.0;
        double invScaleY = source?.CompositionTarget?.TransformFromDevice.M22 ?? 1.0;
        double pixelsPerDip = VisualTreeHelper.GetDpi(this).PixelsPerDip;

        double virtLeftDip = SystemParameters.VirtualScreenLeft;
        double virtTopDip = SystemParameters.VirtualScreenTop;

        double regLeft = regionPxX * invScaleX - virtLeftDip;
        double regTop = regionPxY * invScaleY - virtTopDip;
        double regWidth = Math.Max(32, regionPxW * invScaleX);
        double regHeight = Math.Max(32, regionPxH * invScaleY);
        _lastRegHeightDip = regHeight;

        if (showRegionBorder)
        {
            var regionFrame = new Border
            {
                Width = regWidth,
                Height = regHeight,
                BorderBrush = new SolidColorBrush(WpfColor.FromArgb(145, 56, 189, 248)),
                BorderThickness = new Thickness(1.2),
                CornerRadius = new CornerRadius(4),
                Background = WpfBrushes.Transparent,
                IsHitTestVisible = false,
            };
            Canvas.SetLeft(regionFrame, regLeft);
            Canvas.SetTop(regionFrame, regTop);
            OverlayCanvas.Children.Add(regionFrame);
        }

        // Clipped container guarantees scrolled blocks glide smoothly off the top/bottom edge
        // without ever overflowing outside the selected capture region.
        _regionClipCanvas = new Canvas
        {
            Width = regWidth,
            Height = regHeight,
            ClipToBounds = true,
            IsHitTestVisible = false,
        };
        Canvas.SetLeft(_regionClipCanvas, regLeft);
        Canvas.SetTop(_regionClipCanvas, regTop);
        OverlayCanvas.Children.Add(_regionClipCanvas);

        if (blocks.Count == 0) return;

        // Plan every card's exact geometry and source-matched typography first
        var planned = new List<PlannedCard>(blocks.Count);

        foreach (var block in blocks)
        {
            if (string.IsNullOrWhiteSpace(block.TranslatedText)) continue;

            double localX = block.X * invScaleX;
            double localY = block.Y * invScaleY;
            double bw = Math.Max(22, block.Width * invScaleX);
            double bh = Math.Max(14, block.Height * invScaleY);

            // Skip cards completely outside the clipped region
            if (localY + bh < -8 || localY > regHeight + 8) continue;

            // Match font size closely to the ORIGINAL single-line text height (not total multi-line box height!)
            double singleLineDip = (block.SourceLineHeight > 0 ? block.SourceLineHeight : block.Height) * invScaleY;
            // OCR bounding boxes wrap ascenders+descenders/CJK full em-box, so ~0.74x equals visual font size
            double matchedFontSize = Math.Clamp(singleLineDip * 0.74 * fontScale, 10.0, 26.0);
            FontWeight weight = matchedFontSize >= 17.5 ? FontWeights.SemiBold : FontWeights.Normal;

            // Tight padding that covers original glyphs cleanly without sprawling over adjacent UI
            double padX = Math.Clamp(matchedFontSize * 0.28, 3.0, 6.0);
            double padY = Math.Clamp(matchedFontSize * 0.14, 1.5, 4.0);

            double maxAllowedW = Math.Max(28, regWidth - Math.Max(0, localX - padX) - 2);
            // Allow at most slight horizontal expansion (+14%) for longer Vietnamese phrasing, never ballooning to 260px
            double targetW = Math.Min(maxAllowedW, Math.Max(bw + padX * 2, bw * 1.12 + 8));
            double innerW = Math.Max(20, targetW - padX * 2);

            double maxAllowedH = bh * (block.LineCount <= 1 ? 1.38 : 1.18) + padY * 2;
            var (fittedFont, measuredW, measuredH) = FitFontToBox(
                block.TranslatedText,
                innerW,
                Math.Max(14, maxAllowedH - padY * 2),
                matchedFontSize,
                weight,
                pixelsPerDip);

            // Keep width snug to cover original text without hanging excess empty space
            double finalW = Math.Clamp(Math.Max(bw + padX * 2, measuredW + padX * 2 + 4), bw + 4, targetW);
            double finalH = Math.Max(bh + padY * 2, measuredH + padY * 2 + 2);

            double clampedLeft = Math.Clamp(localX - padX, 0, Math.Max(0, regWidth - finalW));

            planned.Add(new PlannedCard
            {
                Block = block,
                Left = clampedLeft,
                Top = localY - padY,
                Width = finalW,
                Height = finalH,
                FontSize = fittedFont,
                FontWeight = weight,
            });
        }

        // Prevent vertical overlap between stacked cards so nothing covers the paragraph below it
        ResolveVerticalOverlaps(planned);

        byte alpha = (byte)Math.Clamp((int)(opacity * 255), 110, 255);

        foreach (var item in planned)
        {
            var block = item.Block;
            var bgColor = WpfColor.FromArgb(alpha, block.BgR, block.BgG, block.BgB);
            var fgColor = block.UseDarkText
                ? WpfColor.FromRgb(15, 23, 42)
                : WpfColor.FromRgb(248, 250, 252);

            // Clean, ultra-subtle border so paragraphs read like native page text instead of noisy floating boxes
            var borderColor = block.IsAiUpgraded
                ? WpfColor.FromArgb(65, 56, 189, 248)
                : WpfColor.FromArgb(32, 148, 163, 184);

            double lineHeight = Math.Round(item.FontSize * 1.28, 1);

            var tb = new TextBlock
            {
                Text = block.TranslatedText,
                Foreground = new SolidColorBrush(fgColor),
                FontFamily = OverlayFont,
                FontSize = item.FontSize,
                FontWeight = item.FontWeight,
                TextWrapping = TextWrapping.Wrap,
                TextTrimming = TextTrimming.CharacterEllipsis,
                LineHeight = lineHeight,
                LineStackingStrategy = LineStackingStrategy.BlockLineHeight,
                VerticalAlignment = VerticalAlignment.Center,
            };

            var card = new Border
            {
                Width = item.Width,
                Height = item.Height,
                Background = new SolidColorBrush(bgColor),
                BorderBrush = new SolidColorBrush(borderColor),
                BorderThickness = new Thickness(0.6),
                CornerRadius = new CornerRadius(3),
                Padding = new Thickness(4, 1.5, 4, 1.5),
                Child = tb,
                IsHitTestVisible = false,
            };

            Canvas.SetLeft(card, item.Left);
            Canvas.SetTop(card, item.Top);
            _regionClipCanvas.Children.Add(card);
            _renderedCards.Add((card, item.Top, item.Height));
        }
    }

    /// <summary>
    /// Fast visual-only vertical shift during active scrolling (updates existing Borders in-place
    /// without recreating the WPF visual tree for silky 60fps smoothness).
    /// </summary>
    public void NudgeRenderedCards(double deltaYDip)
    {
        if (_regionClipCanvas == null || _renderedCards.Count == 0 || Math.Abs(deltaYDip) < 0.1) return;

        for (int i = 0; i < _renderedCards.Count; i++)
        {
            var (card, oldTop, h) = _renderedCards[i];
            double nextTop = oldTop + deltaYDip;
            Canvas.SetTop(card, nextTop);
            card.Visibility = (nextTop + h < -10 || nextTop > _lastRegHeightDip + 10)
                ? Visibility.Collapsed
                : Visibility.Visible;
            _renderedCards[i] = (card, nextTop, h);
        }
    }

    private static (double fontSize, double width, double height) FitFontToBox(
        string text,
        double maxWidth,
        double maxHeight,
        double targetFontSize,
        FontWeight weight,
        double pixelsPerDip)
    {
        var typeface = new Typeface(OverlayFont, FontStyles.Normal, weight, FontStretches.Normal);
        double minFont = Math.Min(9.5, targetFontSize);
        double size = targetFontSize;

        for (int attempt = 0; attempt < 8; attempt++)
        {
            var ft = new FormattedText(
                text,
                CultureInfo.CurrentUICulture,
                System.Windows.FlowDirection.LeftToRight,
                typeface,
                size,
                WpfBrushes.Black,
                pixelsPerDip)
            {
                MaxTextWidth = Math.Max(16, maxWidth),
                LineHeight = size * 1.28,
                Trimming = TextTrimming.None,
            };

            double h = ft.Height;
            double w = Math.Min(maxWidth, ft.WidthIncludingTrailingWhitespace);

            if (h <= maxHeight * 1.04 || size <= minFont + 0.3)
            {
                return (Math.Round(size, 1), w, h);
            }

            // Shrink smoothly toward the height ratio needed to fit without overflowing
            double ratio = Math.Sqrt(Math.Max(0.45, maxHeight / Math.Max(1, h)));
            size = Math.Max(minFont, Math.Min(size - 0.8, size * ratio));
        }

        return (Math.Round(size, 1), maxWidth, maxHeight);
    }

    private static void ResolveVerticalOverlaps(List<PlannedCard> cards)
    {
        if (cards.Count <= 1) return;
        cards.Sort((a, b) => a.Top.CompareTo(b.Top));

        for (int i = 0; i < cards.Count; i++)
        {
            var upper = cards[i];
            for (int j = i + 1; j < cards.Count; j++)
            {
                var lower = cards[j];
                // Only check horizontally overlapping cards
                double overlapX = Math.Min(upper.Left + upper.Width, lower.Left + lower.Width) - Math.Max(upper.Left, lower.Left);
                if (overlapX <= 4) continue;

                double upperBottom = upper.Top + upper.Height;
                if (upperBottom > lower.Top - 1)
                {
                    // Trim upper card's extra height first so it stays anchored over its own source text
                    double minUpperH = Math.Max(16, upper.Block.Height * 0.72);
                    double trimmedH = Math.Max(minUpperH, lower.Top - upper.Top - 1.5);
                    if (trimmedH < upper.Height)
                    {
                        upper.Height = trimmedH;
                    }
                    else
                    {
                        // Push lower card down slightly only if trimming wasn't enough
                        lower.Top = upper.Top + upper.Height + 1.5;
                    }
                }
            }
        }
    }

    public void ClearOverlay()
    {
        OverlayCanvas.Children.Clear();
        _renderedCards.Clear();
        _regionClipCanvas = null;
    }
}
