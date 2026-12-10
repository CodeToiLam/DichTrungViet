using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;
using VietLensDesktop.Engine;
using WpfClipboard = System.Windows.Clipboard;
using WpfColor = System.Windows.Media.Color;
using WpfSolidColorBrush = System.Windows.Media.SolidColorBrush;

namespace VietLensDesktop;

public partial class MainWindow : Window
{
    private const int ScrollGridW = 48;
    private const int ScrollGridH = 96;

    private readonly AppSettings _settings;
    private readonly VietPhraseEngine _vpEngine = new();
    private readonly OcrService _ocrService = new();
    private readonly GeminiTextTranslator _gemini = new();
    private readonly ScrollTranslationMemory _scrollMemory = new();
    private readonly OverlayWindow _overlay = new();
    private readonly DispatcherTimer _autoTimer = new();
    private readonly DispatcherTimer _scrollTrackTimer = new();
    private readonly DispatcherTimer _scrollSettleTimer = new();
    private Win32Helper.GlobalMouseWheelHook? _wheelHook;

    private bool _isReady;
    private bool _isScanning;
    private bool _isTrackingScroll;
    private bool _autoEnabled;
    private bool _overlayVisible = true;
    private ulong? _lastFrameHash;
    private byte[]? _lastLumaGrid;
    private DateTime _lastWheelUtc = DateTime.MinValue;
    private List<OcrBoxResult> _currentBlocks = new();
    private CancellationTokenSource? _aiCts;

    private string DictDir => Path.Combine(AppContext.BaseDirectory, "dict");

    public MainWindow()
    {
        InitializeComponent();
        _settings = AppSettings.Load();
        ApplyDefaultRegionIfUnset();

        _autoTimer.Interval = TimeSpan.FromMilliseconds(Math.Clamp(_settings.AutoScanIntervalMs, 160, 1500));
        _autoTimer.Tick += async (_, _) => await RunScanCycleAsync(isAuto: true);

        // Fast 33ms (~30fps) lightweight scroll-shift tracker active while user rolls mouse wheel
        _scrollTrackTimer.Interval = TimeSpan.FromMilliseconds(33);
        _scrollTrackTimer.Tick += async (_, _) => await RunFastScrollTrackTickAsync();

        // Once scrolling settles for 170ms, run one clean OCR pass to translate newly revealed text
        _scrollSettleTimer.Interval = TimeSpan.FromMilliseconds(170);
        _scrollSettleTimer.Tick += async (_, _) =>
        {
            _scrollSettleTimer.Stop();
            _scrollTrackTimer.Stop();
            await RunScanCycleAsync(isAuto: true, forceOcrAfterScroll: true);
        };

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        var area = SystemParameters.WorkArea;
        Left = area.Left + Math.Max(20, (area.Width - Width) / 2);
        Top = area.Top + 16;

        Win32Helper.ExcludeFromCapture(this);
        RegisterGlobalHotkeys();

        // Passive mouse-wheel observer: glides translated text smoothly along with webpage scrolling
        _wheelHook = new Win32Helper.GlobalMouseWheelHook(OnGlobalMouseWheel);
        _wheelHook.Start();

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
        _scrollTrackTimer.Stop();
        _scrollSettleTimer.Stop();
        _wheelHook?.Dispose();
        _aiCts?.Cancel();
        UnregisterGlobalHotkeys();
        _settings.Save();
        _overlay.Close();
        _ocrService.Dispose();
    }

    private void OnGlobalMouseWheel(int wheelDelta, int screenX, int screenY)
    {
        if (!_isReady || !_overlayVisible) return;
        // Track scrolling whenever AutoScan is active OR we already have translated blocks in the region
        if (!_autoEnabled && _currentBlocks.Count == 0) return;

        // Only react if mouse cursor is inside or close to the selected capture region
        const int margin = 120;
        bool nearRegion =
            screenX >= _settings.RegionX - margin &&
            screenX <= _settings.RegionX + _settings.RegionWidth + margin &&
            screenY >= _settings.RegionY - margin &&
            screenY <= _settings.RegionY + _settings.RegionHeight + margin;
        if (!nearRegion) return;

        _lastWheelUtc = DateTime.UtcNow;

        Dispatcher.BeginInvoke(DispatcherPriority.Send, () =>
        {
            if (!_scrollTrackTimer.IsEnabled)
            {
                _scrollTrackTimer.Start();
            }
            // Restart settle debounce: wait until wheel stops before triggering fresh OCR
            _scrollSettleTimer.Stop();
            _scrollSettleTimer.Start();
        });
    }

    /// <summary>
    /// Ultra-lightweight (~3-6ms) scroll tracking loop without OCR:
    /// Measures exact vertical pixel displacement of the webpage, glides active overlays 1:1,
    /// hides blocks scrolled out of view into short-term memory, and instantly restores
    /// previously translated blocks when scrolling back up!
    /// </summary>
    private async Task RunFastScrollTrackTickAsync()
    {
        if (_isTrackingScroll || _isScanning || !_isReady || !_overlayVisible) return;
        if (_lastLumaGrid == null)
        {
            return;
        }

        // Auto-stop fast loop if wheel has been idle for > 450ms
        if ((DateTime.UtcNow - _lastWheelUtc).TotalMilliseconds > 450)
        {
            _scrollTrackTimer.Stop();
            return;
        }

        _isTrackingScroll = true;
        try
        {
            var prevGrid = _lastLumaGrid;
            int rx = _settings.RegionX;
            int ry = _settings.RegionY;
            int rw = _settings.RegionWidth;
            int rh = _settings.RegionHeight;

            var (currGrid, shift) = await Task.Run(() =>
            {
                using var bmp = OcrService.CaptureRegion(rx, ry, rw, rh);
                var grid = OcrService.ExtractLumaGrid(bmp, ScrollGridW, ScrollGridH);
                var res = OcrService.EstimateVerticalScrollShift(prevGrid, grid, ScrollGridW, ScrollGridH, rh, maxShiftRows: 38);
                return (grid, res);
            });

            if (shift.Matched && shift.DeltaYPx != 0)
            {
                _lastLumaGrid = currGrid;
                _currentBlocks = _scrollMemory.ApplyScrollDelta(
                    _currentBlocks,
                    shift.DeltaYPx,
                    rh,
                    out int restoredCount);

                RefreshOverlayDisplay();

                if (restoredCount > 0)
                {
                    UpdateReadyStatus($"Cuộn mượt · Khôi phục {restoredCount} khối từ bộ nhớ tạm");
                }
                else
                {
                    UpdateReadyStatus($"Đang cuộn theo chữ gốc ({_currentBlocks.Count} khối)");
                }
            }
        }
        catch
        {
            // Ignore transient desktop capture lock errors during fast scrolling
        }
        finally
        {
            _isTrackingScroll = false;
        }
    }

    private void RegisterGlobalHotkeys()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        var source = HwndSource.FromHwnd(hwnd);
        source?.AddHook(WndProc);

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

    private async Task RunScanCycleAsync(bool isAuto, bool forceOcrAfterScroll = false)
    {
        if (!_isReady || _isScanning) return;
        // While mouse wheel is actively spinning, let the fast 33ms scroll tracker handle smooth motion
        if (isAuto && !forceOcrAfterScroll && (DateTime.UtcNow - _lastWheelUtc).TotalMilliseconds < 180)
        {
            return;
        }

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
            byte[] currLumaGrid = OcrService.ExtractLumaGrid(bmp, ScrollGridW, ScrollGridH);

            if (isAuto && !forceOcrAfterScroll && _lastFrameHash.HasValue)
            {
                int dist = OcrService.HammingDistance(hash, _lastFrameHash.Value);
                if (dist <= _settings.HammingThreshold)
                {
                    return;
                }
            }

            // Detect whether frame changed due to vertical scrolling (e.g. scrollbar/arrow keys) or full page change
            bool wasVerticalScroll = forceOcrAfterScroll;
            if (_lastLumaGrid != null && _currentBlocks.Count > 0)
            {
                var shift = OcrService.EstimateVerticalScrollShift(
                    _lastLumaGrid,
                    currLumaGrid,
                    ScrollGridW,
                    ScrollGridH,
                    _settings.RegionHeight,
                    maxShiftRows: 38);

                if (shift.Matched && shift.DeltaYPx != 0)
                {
                    wasVerticalScroll = true;
                    _currentBlocks = _scrollMemory.ApplyScrollDelta(
                        _currentBlocks,
                        shift.DeltaYPx,
                        _settings.RegionHeight,
                        out _);
                    RefreshOverlayDisplay();
                }
                else if (!forceOcrAfterScroll && shift.ZeroDiff > 24.0)
                {
                    // Major non-scroll scene/page transition -> reset spatial scroll coordinates (keep text cache!)
                    _scrollMemory.ResetSpatialAnchor();
                }
            }

            _lastFrameHash = hash;
            _lastLumaGrid = currLumaGrid;

            var sw = Stopwatch.StartNew();
            List<OcrBoxResult> detected = await Task.Run(() => _ocrService.RecognizeBitmap(bmp));

            if (detected.Count == 0)
            {
                _currentBlocks.Clear();
                RefreshOverlayDisplay();
                UpdateReadyStatus("Không thấy chữ trong vùng chọn");
                return;
            }

            // Reconcile with short-term memory: instant 0ms hit for previously seen paragraphs,
            // offline VietPhrase fallback for brand-new text, and track only cache misses for AI upgrade!
            List<int> needAiIndices = _scrollMemory.ReconcileWithOcr(
                detected,
                _settings.ContentProfile,
                _vpEngine.Translate,
                out int memoryHits);

            sw.Stop();

            _currentBlocks = detected;
            RefreshOverlayDisplay();
            UpdateHistoryList(detected);

            long ms = sw.ElapsedMilliseconds;
            string memNote = memoryHits > 0 ? $" · {memoryHits} từ bộ nhớ tạm" : "";
            UpdateReadyStatus(
                wasVerticalScroll
                    ? $"Đã cập nhật {detected.Count} khối{memNote} ({ms}ms)"
                    : $"Đã dịch {detected.Count} khối{memNote} ({ms}ms)");

            // Upgrade ONLY cache-missed new blocks with Gemini AI (never re-translating scrolled-back text!)
            bool wantAi = _settings.EngineMode is TranslationEngineMode.GeminiSmoothText or TranslationEngineMode.HybridInstantPlusAi;
            if (wantAi && needAiIndices.Count > 0)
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

                    var sourceLines = needAiIndices.Select(idx => detected[idx].SourceText).ToList();
                    var aiLines = await _gemini.TranslateLinesAsync(
                        sourceLines,
                        _settings.GeminiApiKey,
                        _settings.ContentProfile,
                        token);

                    if (aiLines != null && !token.IsCancellationRequested && ReferenceEquals(_currentBlocks, detected))
                    {
                        for (int k = 0; k < needAiIndices.Count; k++)
                        {
                            int targetIdx = needAiIndices[k];
                            if (!string.IsNullOrWhiteSpace(aiLines[k]))
                            {
                                detected[targetIdx].TranslatedText = aiLines[k];
                                detected[targetIdx].IsAiUpgraded = true;
                                _scrollMemory.StoreAiTranslation(
                                    detected[targetIdx].SourceText,
                                    aiLines[k],
                                    _settings.ContentProfile);
                            }
                        }
                        RefreshOverlayDisplay();
                        UpdateHistoryList(detected);
                        UpdateReadyStatus($"Đã làm mượt AI ({needAiIndices.Count} mới · {memoryHits} bộ nhớ tạm)");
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
            string tag = b.FromMemory ? "[Nhớ]" : b.IsAiUpgraded ? "[AI]" : "[VP]";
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
        _scrollTrackTimer.Stop();
        _scrollSettleTimer.Stop();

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
            _lastLumaGrid = null;
            _scrollMemory.ResetSpatialAnchor();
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
            _scrollTrackTimer.Stop();
            _scrollSettleTimer.Stop();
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
        _lastLumaGrid = null;
        _scrollMemory.ClearAll();
        RefreshOverlayDisplay();
        UpdateReadyStatus("Đã xóa chữ & bộ nhớ tạm");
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
