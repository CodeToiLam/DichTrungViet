using System.IO;
using System.Text.Json;

namespace VietLensDesktop.Engine;

public enum TranslationEngineMode
{
    OfflineVietPhrase,
    GeminiSmoothText,
    HybridInstantPlusAi
}

public sealed class AppSettings
{
    public TranslationEngineMode EngineMode { get; set; } = TranslationEngineMode.OfflineVietPhrase;
    public string GeminiApiKey { get; set; } = "";
    public string ContentProfile { get; set; } = "game"; // game | manga | app
    public double OverlayOpacity { get; set; } = 0.95;
    public double FontScale { get; set; } = 1.0;
    public int AutoScanIntervalMs { get; set; } = 220;
    public int HammingThreshold { get; set; } = 5;
    public bool ShowRegionBorder { get; set; } = true;
    public bool KeepTopMost { get; set; } = true;

    // Capture rectangle in physical screen pixels (0 = auto default center region)
    public int RegionX { get; set; }
    public int RegionY { get; set; }
    public int RegionWidth { get; set; }
    public int RegionHeight { get; set; }

    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    public static string GetSettingsPath() =>
        Path.Combine(AppContext.BaseDirectory, "settings.json");

    public static AppSettings Load()
    {
        try
        {
            string path = GetSettingsPath();
            if (File.Exists(path))
            {
                string json = File.ReadAllText(path);
                var loaded = JsonSerializer.Deserialize<AppSettings>(json);
                if (loaded != null) return loaded;
            }
        }
        catch
        {
            // Ignore malformed settings file and use defaults
        }

        var defaults = new AppSettings();
        // Auto-pick GEMINI_API_KEY from environment if present
        string? envKey = Environment.GetEnvironmentVariable("GEMINI_API_KEY");
        if (!string.IsNullOrWhiteSpace(envKey))
        {
            defaults.GeminiApiKey = envKey.Trim();
        }
        return defaults;
    }

    public void Save()
    {
        try
        {
            File.WriteAllText(GetSettingsPath(), JsonSerializer.Serialize(this, JsonOpts));
        }
        catch
        {
            // Best-effort persistence
        }
    }
}
