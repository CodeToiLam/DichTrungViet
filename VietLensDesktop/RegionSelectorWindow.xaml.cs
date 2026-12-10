using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using WpfPoint = System.Windows.Point;
using WpfKeyEventArgs = System.Windows.Input.KeyEventArgs;
using WpfMouseEventArgs = System.Windows.Input.MouseEventArgs;

namespace VietLensDesktop;

public partial class RegionSelectorWindow : Window
{
    private WpfPoint? _startDip;

    public int SelectedPxX { get; private set; }
    public int SelectedPxY { get; private set; }
    public int SelectedPxWidth { get; private set; }
    public int SelectedPxHeight { get; private set; }
    public bool HasSelection { get; private set; }

    public RegionSelectorWindow()
    {
        InitializeComponent();
        Left = SystemParameters.VirtualScreenLeft;
        Top = SystemParameters.VirtualScreenTop;
        Width = SystemParameters.VirtualScreenWidth;
        Height = SystemParameters.VirtualScreenHeight;

        KeyDown += OnKeyDown;
        MouseLeftButtonDown += OnMouseDown;
        MouseMove += OnMouseMove;
        MouseLeftButtonUp += OnMouseUp;
    }

    private void OnKeyDown(object sender, WpfKeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            HasSelection = false;
            DialogResult = false;
            Close();
        }
    }

    private void OnMouseDown(object sender, MouseButtonEventArgs e)
    {
        _startDip = e.GetPosition(SelectCanvas);
        SelectionRect.Visibility = Visibility.Visible;
        Canvas.SetLeft(SelectionRect, _startDip.Value.X);
        Canvas.SetTop(SelectionRect, _startDip.Value.Y);
        SelectionRect.Width = 0;
        SelectionRect.Height = 0;
        CaptureMouse();
    }

    private void OnMouseMove(object sender, WpfMouseEventArgs e)
    {
        if (_startDip == null) return;
        WpfPoint cur = e.GetPosition(SelectCanvas);
        double x = Math.Min(_startDip.Value.X, cur.X);
        double y = Math.Min(_startDip.Value.Y, cur.Y);
        double w = Math.Abs(cur.X - _startDip.Value.X);
        double h = Math.Abs(cur.Y - _startDip.Value.Y);
        Canvas.SetLeft(SelectionRect, x);
        Canvas.SetTop(SelectionRect, y);
        SelectionRect.Width = w;
        SelectionRect.Height = h;
    }

    private void OnMouseUp(object sender, MouseButtonEventArgs e)
    {
        if (_startDip == null) return;
        ReleaseMouseCapture();

        WpfPoint end = e.GetPosition(SelectCanvas);
        double dipX = Math.Min(_startDip.Value.X, end.X);
        double dipY = Math.Min(_startDip.Value.Y, end.Y);
        double dipW = Math.Abs(end.X - _startDip.Value.X);
        double dipH = Math.Abs(end.Y - _startDip.Value.Y);
        _startDip = null;

        if (dipW < 24 || dipH < 24)
        {
            SelectionRect.Visibility = Visibility.Collapsed;
            return;
        }

        // Convert DIP coordinates relative to virtual screen into physical screen pixels
        var source = PresentationSource.FromVisual(this);
        double scaleX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
        double scaleY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

        SelectedPxX = (int)Math.Round((SystemParameters.VirtualScreenLeft + dipX) * scaleX);
        SelectedPxY = (int)Math.Round((SystemParameters.VirtualScreenTop + dipY) * scaleY);
        SelectedPxWidth = (int)Math.Round(dipW * scaleX);
        SelectedPxHeight = (int)Math.Round(dipH * scaleY);
        HasSelection = true;
        DialogResult = true;
        Close();
    }
}
