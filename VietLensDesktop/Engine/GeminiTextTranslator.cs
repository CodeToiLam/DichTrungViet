using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace VietLensDesktop.Engine;

/// <summary>
/// Fast text-only Gemini translator (uses OCR-extracted text instead of heavy image uploads).
/// </summary>
public sealed class GeminiTextTranslator
{
    private static readonly HttpClient Http = new()
    {
        Timeout = TimeSpan.FromSeconds(15),
    };

    public async Task<List<string>?> TranslateLinesAsync(
        IReadOnlyList<string> lines,
        string apiKey,
        string contentProfile,
        CancellationToken ct = default)
    {
        if (lines.Count == 0 || string.IsNullOrWhiteSpace(apiKey)) return null;

        string modeHint = contentProfile switch
        {
            "manga" => "Truyện tranh (manga/manhua): dịch tự nhiên, đúng ngữ khí nhân vật, ngắn gọn.",
            "app" => "Giao diện phần mềm/web: dịch rõ ràng, chuẩn thuật ngữ phổ thông.",
            _ => "Game: dịch tự nhiên theo thoại game Việt, ưu tiên sắc thái Hán-Việt mượt với tên riêng/chiêu thức Trung.",
        };

        string prompt = $$"""
            Dịch danh sách các dòng thoại sau sang tiếng Việt mượt mà, tự nhiên ({{modeHint}}).
            Trả về JSON đúng dạng: {"translations": ["...", "..."]} với đúng {{lines.Count}} phần tử theo đúng thứ tự.
            Đầu vào:
            {{JsonSerializer.Serialize(lines)}}
            """;

        string[] models = ["gemini-3.1-flash-lite", "gemini-4-hydrogen"];

        foreach (string model in models)
        {
            try
            {
                string url = $"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={Uri.EscapeDataString(apiKey.Trim())}";
                var payload = new
                {
                    contents = new[]
                    {
                        new { parts = new[] { new { text = prompt } } }
                    },
                    generationConfig = new
                    {
                        responseMimeType = "application/json",
                        temperature = 0.2,
                    }
                };

                using var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
                };

                using var res = await Http.SendAsync(req, ct);
                if (!res.IsSuccessStatusCode) continue;

                string body = await res.Content.ReadAsStringAsync(ct);
                using var doc = JsonDocument.Parse(body);
                if (!doc.RootElement.TryGetProperty("candidates", out var candidates) || candidates.GetArrayLength() == 0)
                    continue;

                string? text = candidates[0]
                    .GetProperty("content")
                    .GetProperty("parts")[0]
                    .GetProperty("text")
                    .GetString();

                if (string.IsNullOrWhiteSpace(text)) continue;

                using var outDoc = JsonDocument.Parse(text);
                if (!outDoc.RootElement.TryGetProperty("translations", out var arr)) continue;

                var translated = new List<string>(lines.Count);
                foreach (var el in arr.EnumerateArray())
                {
                    translated.Add((el.GetString() ?? "").Trim());
                }

                if (translated.Count == lines.Count)
                {
                    return translated;
                }
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch
            {
                // Fallback to next model
            }
        }

        return null;
    }
}
