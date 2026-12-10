using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;
using VietLensDesktop.Engine;
using WpfClipboard = System.Windows.Clipboard;
using WpfBrushes = System.Windows.Media.Brushes;
using WpfColor = System.Windows.Media.Color;
using WpfSolidColorBrush = System.Windows.Media.SolidColorBrush;

namespace VietLensDesktop;

public partial class MainWindow : Window
{
    private readonly AppSettings _settings;
    private readonly VietPhraseEngine _vpEngine = new();
    private readonly OcrService _ocrService = new();
    private readonly GeminiTextTranslator _gemini = new();
    private readonly OverlayWindow _overlay = new();
    private readonly DispatcherTimer _autoTimer = new();

    private bool _isReady;
    private bool _isScanning;
    private bool _autoEnabled;
    private bool _overlayVisible = true;
    private ulong? _lastFrameHash;
    private List<OcrBoxResult> _currentBlocks = new();
    private CancellationTokenSource? _aiCts;

    private string DictDir => Path.Combine(AppContext.BaseDirectory, "dict");

    public MainWindow()
    {
        InitializeComponent();
        _settings = AppSettings.Load();
        ApplyDefaultRegionIfUnset();

        _autoTimer.Interval = TimeSpan.FromMilliseconds(Math.Clamp(_settings.AutoScanIntervalMs, 200, 2000));
        _autoTimer.Tick += async (_, _) => await RunScanCycleAsync(isAuto: true);

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        // Position floating bar near top-center of primary work area
        var area = SystemParameters.WorkArea;
        Left = area.Left + Math.Max(20, (area.Width - Width) / 2);
        Top = area.Top + 16;

        Win32Helper.ExcludeFromCapture(this);
        RegisterGlobalHotkeys();

        _overlay.Show();
        SyncControlsFromSettings();

        StatusText.Text = "Đang nạp OCR & VietPhrase...";
        await Task.Run(() =>
        {
            _ocrService.Initialize();
            _vpEngine.LoadFromDirectory(DictDir);
        });

        _isReady = true;
        UpdateReadyStatus();
        RefreshOverlayDisplay();
    }

    private void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        _autoTimer.Stop();
        _aiCts?.Cancel();
        UnregisterGlobalHotkeys();
        _settings.Save();
        _overlay.Close();
        _ocrService.Dispose();
    }

    private void RegisterGlobalHotkeys()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        var source = HwndSource.FromHwnd(hwnd);
        source?.AddHook(WndProc);

        // F7 = Select region, F8 = Scan now, F9 = Toggle overlay
        Win32Helper.RegisterHotKey(hwnd, Win32Helper.HOTKEY_SELECT_REGION, Win32Helper.MOD_NONE, 0x76); // VK_F7
        Win32Helper.RegisterHotKey(hwnd, Win32Helper.HOTKEY_SCAN, Win32Helper.MOD_NONE, 0x77);          // VK_F8
        Win32Helper.RegisterHotKey(hwnd, Win32Helper.HOTKEY_TOGGLE_OVERLAY, Win32Helper.MOD_NONE, 0x78); // VK_F9
    }

    private void UnregisterGlobalHotkeys()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        Win32Helper.UnregisterHotKey(hwnd, Win32Helper.HOTKEY_SELECT_REGION);
        Win32Helper.UnregisterHotKey(hwnd, Win32Helper.HOTKEY_SCAN);
        Win32Helper.UnregisterHotKey(hwnd, Win32Helper.HOTKEY_TOGGLE_OVERLAY);
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == Win32Helper.WM_HOTKEY)
        {
            int id = wParam.ToInt32();
            if (id == Win32Helper.HOTKEY_SELECT_REGION)
            {
                handled = true;
                SelectRegion_Click(this, new RoutedEventArgs());
            }
            else if (id == Win32Helper.HOTKEY_SCAN)
            {
                handled = true;
                _ = RunScanCycleAsync(isAuto: false);
            }
            else if (id == Win32Helper.HOTKEY_TOGGLE_OVERLAY)
            {
                handled = true;
                ToggleOverlay_Click(this, new RoutedEventArgs());
            }
        }
        return IntPtr.Zero;
    }

    private void ApplyDefaultRegionIfUnset()
    {
        if (_settings.RegionWidth > 40 && _settings.RegionHeight > 40) return;
        var primary = System.Windows.Forms.Screen.PrimaryScreen?.Bounds ?? new System.Drawing.Rectangle(0, 0, 1920, 1080);
        _settings.RegionWidth = (int)(primary.Width * 0.65);
        _settings.RegionHeight = (int)(primary.Height * 0.55);
        _settings.RegionX = primary.Left + (primary.Width - _settings.RegionWidth) / 2;
        _settings.RegionY = primary.Top + (primary.Height - _settings.RegionHeight) / 2;
    }

    private void SyncControlsFromSettings()
    {
        foreach (ComboBoxItem item in EngineModeCombo.Items)
        {
            if (item.Tag?.ToString() == _settings.EngineMode.ToString())
            {
                EngineModeCombo.SelectedItem = item;
                break;
            }
        }
        foreach (ComboBoxItem item in ProfileCombo.Items)
        {
            if (item.Tag?.ToString() == _settings.ContentProfile)
            {
                ProfileCombo.SelectedItem = item;
                break;
            }
        }
        ApiKeyBox.Text = _settings.GeminiApiKey;
        OpacitySlider.Value = _settings.OverlayOpacity;
        FontScaleSlider.Value = _settings.FontScale;
        ShowBorderCheck.IsChecked = _settings.ShowRegionBorder;
        TopMostCheck.IsChecked = _settings.KeepTopMost;
        Topmost = _settings.KeepTopMost;
    }

    private void UpdateReadyStatus(string? suffix = null)
    {
        string vpCount = _vpEngine.VietPhraseCount >= 1000
            ? $"{_vpEngine.VietPhraseCount / 1000}k từ VP"
            : $"{_vpEngine.VietPhraseCount} từ VP";
        string ocrState = _ocrService.UsingChineseModel ? "OCR Trung" : "OCR Latin";
        StatusText.Text = string.IsNullOrWhiteSpace(suffix)
            ? $"Sẵn sàng · {ocrState} · {vpCount}"
            : suffix;
    }

    private void RefreshOverlayDisplay()
    {
        if (!_overlayVisible)
        {
            _overlay.Hide();
            return;
        }
        if (!_overlay.IsVisible) _overlay.Show();
        _overlay.RenderOverlay(
            _settings.RegionX,
            _settings.RegionY,
            _settings.RegionWidth,
            _settings.RegionHeight,
            _currentBlocks,
            _settings.OverlayOpacity,
            _settings.FontScale,
            _settings.ShowRegionBorder);
    }

    private async Task RunScanCycleAsync(bool isAuto)
    {
        if (!_isReady || _isScanning) return;
        _isScanning = true;
        if (!isAuto) StatusText.Text = "Đang quét màn hình...";

        try
        {
            using var bmp = OcrService.CaptureRegion(
                _settings.RegionX,
                _settings.RegionY,
                _settings.RegionWidth,
                _settings.RegionHeight);

            ulong hash = OcrService.ComputeDHash(bmp);
            if (isAuto && _lastFrameHash.HasValue)
            {
                int dist = OcrService.HammingDistance(hash, _lastFrameHash.Value);
                if (dist <= _settings.HammingThreshold)
                {
                    return;
                }
            }
            _lastFrameHash = hash;

            var sw = Stopwatch.StartNew();
            List<OcrBoxResult> detected = await Task.Run(() => _ocrService.RecognizeBitmap(bmp));

            if (detected.Count == 0)
            {
                _currentBlocks.Clear();
                RefreshOverlayDisplay();
                UpdateReadyStatus("Không thấy chữ trong vùng chọn");
                return;
            }

            // Always fill instant offline VietPhrase first (< 1ms)
            foreach (var box in detected)
            {
                box.TranslatedText = _vpEngine.Translate(box.SourceText);
            }
            sw.Stop();

            _currentBlocks = detected;
            RefreshOverlayDisplay();
            UpdateHistoryList(detected);

            long ms = sw.ElapsedMilliseconds;
            UpdateReadyStatus($"Đã dịch {detected.Count} khối ({ms}ms)");

            // Upgrade with Gemini text-only if selected & API key is set
            bool wantAi = _settings.EngineMode is TranslationEngineMode.GeminiSmoothText or TranslationEngineMode.HybridInstantPlusAi;
            if (wantAi)
            {
                if (string.IsNullOrWhiteSpace(_settings.GeminiApiKey))
                {
                    UpdateReadyStatus($"Chưa nhập Gemini Key · đang dùng Offline ({ms}ms)");
                }
                else
                {
                    _aiCts?.Cancel();
                    _aiCts = new CancellationTokenSource();
                    var token = _aiCts.Token;
                    var sourceLines = detected.Select(b => b.SourceText).ToList();
                    var aiLines = await _gemini.TranslateLinesAsync(
                        sourceLines,
                        _settings.GeminiApiKey,
                        _settings.ContentProfile,
                        token);

                    if (aiLines != null && !token.IsCancellationRequested && ReferenceEquals(_currentBlocks, detected))
                    {
                        for (int i = 0; i < detected.Count; i++)
                        {
                            if (!string.IsNullOrWhiteSpace(aiLines[i]))
                            {
                                detected[i].TranslatedText = aiLines[i];
                                detected[i].IsAiUpgraded = true;
                            }
                        }
                        RefreshOverlayDisplay();
                        UpdateHistoryList(detected);
                        UpdateReadyStatus($"Đã làm mượt AI ({detected.Count} khối)");
                    }
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Superseded by newer scan
        }
        catch (Exception ex)
        {
            StatusText.Text = $"Lỗi quét: {ex.Message}";
        }
        finally
        {
            _isScanning = false;
        }
    }

    private void UpdateHistoryList(IReadOnlyList<OcrBoxResult> blocks)
    {
        HistoryList.Items.Clear();
        foreach (var b in blocks.Take(12))
        {
            string tag = b.IsAiUpgraded ? "[AI]" : "[VP]";
            HistoryList.Items.Add($"{tag} {b.SourceText}  →  {b.TranslatedText}");
        }
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private void SelectRegion_Click(object sender, RoutedEventArgs e)
    {
        bool wasAuto = _autoEnabled;
        if (wasAuto) _autoTimer.Stop();

        _overlay.Hide();
        var selector = new RegionSelectorWindow();
        bool? ok = selector.ShowDialog();
        if (ok == true && selector.HasSelection)
        {
            _settings.RegionX = selector.SelectedPxX;
            _settings.RegionY = selector.SelectedPxY;
            _settings.RegionWidth = selector.SelectedPxWidth;
            _settings.RegionHeight = selector.SelectedPxHeight;
            _settings.Save();
            _lastFrameHash = null;
            _currentBlocks.Clear();
        }

        RefreshOverlayDisplay();
        if (wasAuto) _autoTimer.Start();
    }

    private async void ScanNow_Click(object sender, RoutedEventArgs e)
    {
        _lastFrameHash = null;
        await RunScanCycleAsync(isAuto: false);
    }

    private void ToggleAutoScan_Click(object sender, RoutedEventArgs e)
    {
        _autoEnabled = !_autoEnabled;
        if (_autoEnabled)
        {
            AutoScanBtn.Content = "Tự động quét: BẬT";
            AutoScanBtn.Background = new WpfSolidColorBrush(WpfColor.FromRgb(5, 150, 105));
            _lastFrameHash = null;
            _autoTimer.Start();
            _ = RunScanCycleAsync(isAuto: false);
        }
        else
        {
            AutoScanBtn.Content = "Tự động quét: TẮT";
            AutoScanBtn.ClearValue(BackgroundProperty);
            _autoTimer.Stop();
        }
    }

    private void ToggleOverlay_Click(object sender, RoutedEventArgs e)
    {
        _overlayVisible = !_overlayVisible;
        ToggleOverlayBtn.Content = _overlayVisible ? "Ẩn phủ (F9)" : "Hiện phủ (F9)";
        RefreshOverlayDisplay();
    }

    private void ClearOverlay_Click(object sender, RoutedEventArgs e)
    {
        _currentBlocks.Clear();
        RefreshOverlayDisplay();
    }

    private void ToggleSettings_Click(object sender, RoutedEventArgs e)
    {
        bool show = DetailsPanel.Visibility != Visibility.Visible;
        DetailsPanel.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        SettingsToggleBtn.Content = show ? "Cài đặt ▴" : "Cài đặt ▾";
    }

    private void EngineModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_isReady) return;
        if (EngineModeCombo.SelectedItem is ComboBoxItem item &&
            Enum.TryParse<TranslationEngineMode>(item.Tag?.ToString(), out var mode))
        {
            _settings.EngineMode = mode;
            _settings.Save();
        }
    }

    private void ProfileCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_isReady) return;
        if (ProfileCombo.SelectedItem is ComboBoxItem item && item.Tag is string profile)
        {
            _settings.ContentProfile = profile;
            _settings.Save();
        }
    }

    private void ApiKeyBox_LostFocus(object sender, RoutedEventArgs e)
    {
        _settings.GeminiApiKey = ApiKeyBox.Text.Trim();
        _settings.Save();
    }

    private void AppearanceSlider_ValueChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (!_isReady) return;
        _settings.OverlayOpacity = OpacitySlider.Value;
        _settings.FontScale = FontScaleSlider.Value;
        _settings.Save();
        RefreshOverlayDisplay();
    }

    private void CheckBox_Changed(object sender, RoutedEventArgs e)
    {
        if (!_isReady) return;
        _settings.ShowRegionBorder = ShowBorderCheck.IsChecked == true;
        _settings.KeepTopMost = TopMostCheck.IsChecked == true;
        Topmost = _settings.KeepTopMost;
        _settings.Save();
        RefreshOverlayDisplay();
    }

    private void OpenNamesDict_Click(object sender, RoutedEventArgs e)
    {
        string namesPath = Path.Combine(DictDir, "Names.txt");
        if (!File.Exists(namesPath)) _vpEngine.LoadFromDirectory(DictDir);
        Process.Start(new ProcessStartInfo("notepad.exe", $"\"{namesPath}\"") { UseShellExecute = true });
    }

    private async void ReloadDict_Click(object sender, RoutedEventArgs e)
    {
        StatusText.Text = "Đang nạp lại từ điển...";
        await Task.Run(() => _vpEngine.ReloadNames(DictDir));
        UpdateReadyStatus($"Đã nạp lại {_vpEngine.NamesCount} từ riêng");
    }

    private void HistoryList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (HistoryList.SelectedItem is string line)
        {
            int arrow = line.IndexOf("  →  ", StringComparison.Ordinal);
            string toCopy = arrow >= 0 ? line[(arrow + 5)..] : line;
            try
            {
                WpfClipboard.SetText(toCopy);
                UpdateReadyStatus("Đã sao chép bản dịch");
            }
            catch
            {
                // Ignore clipboard lock errors
            }
        }
    }
}
