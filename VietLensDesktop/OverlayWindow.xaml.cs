using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using VietLensDesktop.Engine;
using WpfColor = System.Windows.Media.Color;
using WpfBrushes = System.Windows.Media.Brushes;

namespace VietLensDesktop;

public partial class OverlayWindow : Window
{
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
        PositionToVirtualScreen();

        var source = PresentationSource.FromVisual(this);
        double invScaleX = source?.CompositionTarget?.TransformFromDevice.M11 ?? 1.0;
        double invScaleY = source?.CompositionTarget?.TransformFromDevice.M22 ?? 1.0;

        double virtLeftDip = SystemParameters.VirtualScreenLeft;
        double virtTopDip = SystemParameters.VirtualScreenTop;

        double regLeft = regionPxX * invScaleX - virtLeftDip;
        double regTop = regionPxY * invScaleY - virtTopDip;
        double regWidth = regionPxW * invScaleX;
        double regHeight = regionPxH * invScaleY;

        if (showRegionBorder)
        {
            var regionFrame = new Border
            {
                Width = Math.Max(4, regWidth),
                Height = Math.Max(4, regHeight),
                BorderBrush = new SolidColorBrush(WpfColor.FromArgb(170, 56, 189, 248)),
                BorderThickness = new Thickness(1.5),
                CornerRadius = new CornerRadius(4),
                Background = WpfBrushes.Transparent,
                IsHitTestVisible = false,
            };
            Canvas.SetLeft(regionFrame, regLeft);
            Canvas.SetTop(regionFrame, regTop);
            OverlayCanvas.Children.Add(regionFrame);
        }

        byte alpha = (byte)Math.Clamp((int)(opacity * 255), 80, 255);

        foreach (var block in blocks)
        {
            if (string.IsNullOrWhiteSpace(block.TranslatedText)) continue;

            double bx = (regionPxX + block.X) * invScaleX - virtLeftDip;
            double by = (regionPxY + block.Y) * invScaleY - virtTopDip;
            double bw = Math.Max(32, block.Width * invScaleX);
            double bh = Math.Max(18, block.Height * invScaleY);

            // Slight padding so Vietnamese diacritics fit comfortably inside the mask
            double padX = 5;
            double padY = 3;
            double boxW = bw + padX * 2;
            double boxH = bh + padY * 2;

            var bgColor = WpfColor.FromArgb(alpha, block.BgR, block.BgG, block.BgB);
            var fgColor = block.UseDarkText
                ? WpfColor.FromRgb(15, 23, 42)
                : WpfColor.FromRgb(248, 250, 252);
            var borderColor = block.IsAiUpgraded
                ? WpfColor.FromArgb(140, 56, 189, 248)
                : WpfColor.FromArgb(90, 148, 163, 184);

            double estFont = Math.Clamp((bh * 0.62) * fontScale, 11, 22);
            // Shrink font gently if translated text is longer than single line box
            if (block.TranslatedText.Length > 28 && boxH < 44)
            {
                estFont = Math.Max(11, estFont * 0.85);
            }

            var tb = new TextBlock
            {
                Text = block.TranslatedText,
                Foreground = new SolidColorBrush(fgColor),
                FontFamily = new System.Windows.Media.FontFamily("Segoe UI, Be Vietnam Pro, Arial"),
                FontSize = estFont,
                FontWeight = FontWeights.SemiBold,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = estFont * 1.24,
                VerticalAlignment = VerticalAlignment.Center,
            };

            var card = new Border
            {
                MinWidth = boxW,
                MaxWidth = Math.Max(boxW * 1.45, 260),
                MinHeight = boxH,
                Background = new SolidColorBrush(bgColor),
                BorderBrush = new SolidColorBrush(borderColor),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(6, 2, 6, 2),
                Child = tb,
                IsHitTestVisible = false,
            };

            Canvas.SetLeft(card, bx - padX);
            Canvas.SetTop(card, by - padY);
            OverlayCanvas.Children.Add(card);
        }
    }

    public void ClearOverlay()
    {
        OverlayCanvas.Children.Clear();
    }
}
