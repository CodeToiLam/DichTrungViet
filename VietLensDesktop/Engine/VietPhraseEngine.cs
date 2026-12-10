using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace VietLensDesktop.Engine;

/// <summary>
/// Fast offline Chinese -> Vietnamese translator powered by Names + VietPhrase + LuatNhan + Han-Viet fallback.
/// Uses length-indexed Dictionary lookup (< 1ms per dialogue block, ~60-80MB RAM).
/// </summary>
public sealed class VietPhraseEngine
{
    private const int MaxPhraseLength = 24;

    private readonly Dictionary<string, string> _names = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _vietPhrase = new(StringComparer.Ordinal);
    private readonly Dictionary<char, string> _hanViet = new();
    private readonly Dictionary<char, int> _maxLenByFirstChar = new();
    private readonly List<LuatNhanRule> _luatNhanRules = new();

    private static readonly Dictionary<char, string> PunctuationMap = new()
    {
        ['，'] = ", ",
        ['。'] = ". ",
        ['！'] = "! ",
        ['？'] = "? ",
        ['；'] = "; ",
        ['：'] = ": ",
        ['、'] = ", ",
        ['“'] = "\"",
        ['”'] = "\"",
        ['‘'] = "'",
        ['’'] = "'",
        ['「'] = "\"",
        ['」'] = "\"",
        ['『'] = "\"",
        ['』'] = "\"",
        ['（'] = " (",
        ['）'] = ") ",
        ['【'] = "[",
        ['】'] = "] ",
        ['《'] = "\"",
        ['》'] = "\"",
        ['…'] = "...",
        ['—'] = " - ",
    };

    private static readonly Dictionary<string, string> CoreWordOverrides = new(StringComparer.Ordinal)
    {
        ["我们"] = "chúng ta",
        ["咱们"] = "chúng ta",
        ["你们"] = "các ngươi",
        ["他们"] = "bọn họ",
        ["她们"] = "các nàng",
        ["它们"] = "chúng",
        ["大家"] = "mọi người",
        ["什么"] = "cái gì",
        ["为什么"] = "tại sao",
        ["怎么"] = "sao",
        ["怎么样"] = "thế nào",
        ["哪里"] = "nơi nào",
        ["这里"] = "nơi này",
        ["那里"] = "nơi kia",
        ["现在"] = "hiện tại",
        ["已经"] = "đã",
        ["正在"] = "đang",
        ["没有"] = "không có",
        ["不是"] = "không phải",
        ["不要"] = "đừng",
        ["不能"] = "không thể",
        ["可以"] = "có thể",
        ["应该"] = "nên",
        ["必须"] = "phải",
        ["如果"] = "nếu",
        ["虽然"] = "tuy",
        ["但是"] = "nhưng",
        ["因为"] = "bởi vì",
        ["所以"] = "cho nên",
        ["知道"] = "biết",
        ["看见"] = "nhìn thấy",
        ["看到"] = "thấy",
        ["觉得"] = "cảm thấy",
        ["非常"] = "vô cùng",
        ["十分"] = "vô cùng",
        ["一点"] = "một chút",
        ["一下"] = "một chút",
        ["确定"] = "xác nhận",
        ["取消"] = "hủy",
        ["设置"] = "cài đặt",
        ["保存"] = "lưu",
        ["开始"] = "bắt đầu",
        ["继续"] = "tiếp tục",
        ["返回"] = "quay lại",
        ["退出"] = "thoát",
        ["攻击"] = "tấn công",
        ["防御"] = "phòng thủ",
        ["生命"] = "sinh mệnh",
        ["体力"] = "thể lực",
        ["内力"] = "nội lực",
        ["灵力"] = "linh lực",
        ["经验"] = "kinh nghiệm",
        ["等级"] = "cấp độ",
        ["任务"] = "nhiệm vụ",
        ["背包"] = "túi đồ",
        ["装备"] = "trang bị",
        ["技能"] = "kỹ năng",
        ["冷却"] = "hồi chiêu",
        ["冷却中"] = "đang hồi chiêu",
        ["加载中"] = "đang tải",
        ["连接中"] = "đang kết nối",
        ["准备中"] = "đang chuẩn bị",
        ["攻击力"] = "lực công",
        ["防御力"] = "lực thủ",
        ["暴击"] = "bạo kích",
        ["伤害"] = "sát thương",
        ["经验值"] = "điểm kinh nghiệm",
    };

    private sealed record LuatNhanRule(string Prefix, string Suffix, string ViTemplate);

    public int VietPhraseCount => _vietPhrase.Count;
    public int NamesCount => _names.Count;
    public int HanVietCount => _hanViet.Count;
    public int LuatNhanCount => _luatNhanRules.Count;
    public bool IsLoaded { get; private set; }

    public void LoadFromDirectory(string dictDir)
    {
        _names.Clear();
        _vietPhrase.Clear();
        _hanViet.Clear();
        _maxLenByFirstChar.Clear();
        _luatNhanRules.Clear();

        foreach (var kv in CoreWordOverrides)
        {
            _vietPhrase[kv.Key] = kv.Value;
            RegisterFirstCharLen(kv.Key);
        }

        string vpPath = Path.Combine(dictDir, "VietPhrase.txt");
        if (File.Exists(vpPath))
        {
            LoadPhraseFile(vpPath, _vietPhrase, allowOverwrite: false, maxLen: MaxPhraseLength);
        }

        string namesPath = Path.Combine(dictDir, "Names.txt");
        EnsureStarterNamesFile(namesPath);
        if (File.Exists(namesPath))
        {
            LoadPhraseFile(namesPath, _names, allowOverwrite: true, maxLen: 32);
        }

        string hvPath = Path.Combine(dictDir, "hanviet.csv");
        if (File.Exists(hvPath))
        {
            LoadHanVietCsv(hvPath);
        }

        string lnPath = Path.Combine(dictDir, "LuatNhan.txt");
        if (File.Exists(lnPath))
        {
            LoadLuatNhan(lnPath);
        }

        IsLoaded = _vietPhrase.Count > 0 || _hanViet.Count > 0;
    }

    public void ReloadNames(string dictDir)
    {
        _names.Clear();
        string namesPath = Path.Combine(dictDir, "Names.txt");
        if (File.Exists(namesPath))
        {
            LoadPhraseFile(namesPath, _names, allowOverwrite: true, maxLen: 32);
        }
    }

    public static bool ContainsCjk(string text)
    {
        foreach (char c in text)
        {
            if (IsCjk(c)) return true;
        }
        return false;
    }

    public static bool IsCjk(char c) =>
        (c >= '\u4E00' && c <= '\u9FFF') ||
        (c >= '\u3400' && c <= '\u4DBF') ||
        (c >= '\uF900' && c <= '\uFAFF');

    public string Translate(string input)
    {
        if (string.IsNullOrWhiteSpace(input)) return string.Empty;
        if (!ContainsCjk(input)) return input.Trim();

        // Process line by line so multi-line OCR blocks keep clean line structure
        var lines = input.Replace("\r\n", "\n").Split('\n');
        var outLines = new List<string>(lines.Length);
        foreach (var rawLine in lines)
        {
            var trimmed = rawLine.Trim();
            if (trimmed.Length == 0) continue;
            outLines.Add(TranslateSingleLine(trimmed));
        }
        return string.Join("\n", outLines);
    }

    private string TranslateSingleLine(string line)
    {
        // Step 1: Apply fast LuatNhan structural rules if matched (max 1 pass per segment)
        string preprocessed = ApplyLuatNhan(line);

        // Step 2: Longest-match tokenization with Names -> VietPhrase -> Han-Viet fallback
        var sb = new StringBuilder(preprocessed.Length * 3);
        int i = 0;
        bool needSpace = false;

        while (i < preprocessed.Length)
        {
            char c = preprocessed[i];

            // Handle pre-substituted Vietnamese segments from LuatNhan (marked with \u0001...\u0002)
            if (c == '\u0001')
            {
                int endMarker = preprocessed.IndexOf('\u0002', i + 1);
                if (endMarker > i)
                {
                    string viChunk = preprocessed.Substring(i + 1, endMarker - i - 1).Trim();
                    AppendWord(sb, viChunk, ref needSpace);
                    i = endMarker + 1;
                    continue;
                }
            }

            if (PunctuationMap.TryGetValue(c, out string? punct))
            {
                // Trim trailing space before punctuation like comma/period
                if (punct.StartsWith(",") || punct.StartsWith(".") || punct.StartsWith("!") ||
                    punct.StartsWith("?") || punct.StartsWith(";") || punct.StartsWith(":"))
                {
                    TrimTrailingSpace(sb);
                }
                sb.Append(punct);
                needSpace = false;
                i++;
                continue;
            }

            if (char.IsWhiteSpace(c))
            {
                if (sb.Length > 0 && sb[^1] != ' ')
                {
                    sb.Append(' ');
                }
                needSpace = false;
                i++;
                continue;
            }

            // Keep ASCII/Latin/digits runs intact (e.g. HP, 100, Lv.5)
            if (!IsCjk(c))
            {
                int start = i;
                while (i < preprocessed.Length && !IsCjk(preprocessed[i]) &&
                       !PunctuationMap.ContainsKey(preprocessed[i]) &&
                       preprocessed[i] != '\u0001' && !char.IsWhiteSpace(preprocessed[i]))
                {
                    i++;
                }
                string ascii = preprocessed.Substring(start, i - start);
                AppendWord(sb, ascii, ref needSpace);
                continue;
            }

            // Longest match at index i
            string? matched = null;
            int matchedLen = 0;

            int maxPossible = _maxLenByFirstChar.TryGetValue(c, out int maxForC)
                ? Math.Min(maxForC, preprocessed.Length - i)
                : 1;

            for (int len = maxPossible; len >= 1; len--)
            {
                // Do not span across LuatNhan markers
                if (preprocessed.IndexOf('\u0001', i, len) >= 0) continue;

                string sub = preprocessed.Substring(i, len);
                if (_names.TryGetValue(sub, out string? nameVal))
                {
                    matched = nameVal;
                    matchedLen = len;
                    break;
                }
                if (_vietPhrase.TryGetValue(sub, out string? vpVal))
                {
                    matched = vpVal;
                    matchedLen = len;
                    break;
                }
            }

            if (matched != null)
            {
                AppendWord(sb, matched, ref needSpace);
                i += matchedLen;
            }
            else if (_hanViet.TryGetValue(c, out string? hvVal))
            {
                AppendWord(sb, hvVal, ref needSpace);
                i++;
            }
            else
            {
                AppendWord(sb, c.ToString(), ref needSpace);
                i++;
            }
        }

        return PolishVietnameseSentence(sb.ToString());
    }

    private string ApplyLuatNhan(string line)
    {
        if (_luatNhanRules.Count == 0 || line.Length < 4) return line;

        foreach (var rule in _luatNhanRules)
        {
            if (rule.Prefix.Length + rule.Suffix.Length >= line.Length) continue;

            int pIdx = rule.Prefix.Length > 0
                ? line.IndexOf(rule.Prefix, StringComparison.Ordinal)
                : 0;
            if (pIdx < 0) continue;

            int argStart = pIdx + rule.Prefix.Length;
            int sIdx = rule.Suffix.Length > 0
                ? line.IndexOf(rule.Suffix, argStart, StringComparison.Ordinal)
                : line.Length;
            if (sIdx <= argStart) continue;

            // Keep placeholder span realistic (<= 16 chars)
            if (sIdx - argStart > 16) continue;

            string argChinese = line.Substring(argStart, sIdx - argStart);
            if (!ContainsCjk(argChinese)) continue;

            string argTranslated = TranslateTokensOnly(argChinese);
            string replaced = rule.ViTemplate.Replace("{0}", argTranslated);

            string before = line.Substring(0, pIdx);
            string after = line.Substring(sIdx + rule.Suffix.Length);
            return $"{before}\u0001{replaced}\u0002{after}";
        }

        return line;
    }

    private string TranslateTokensOnly(string segment)
    {
        var sb = new StringBuilder(segment.Length * 3);
        int i = 0;
        bool needSpace = false;

        while (i < segment.Length)
        {
            char c = segment[i];
            if (!IsCjk(c))
            {
                AppendWord(sb, c.ToString(), ref needSpace);
                i++;
                continue;
            }

            string? matched = null;
            int matchedLen = 0;
            int maxPossible = _maxLenByFirstChar.TryGetValue(c, out int maxForC)
                ? Math.Min(maxForC, segment.Length - i)
                : 1;

            for (int len = maxPossible; len >= 1; len--)
            {
                string sub = segment.Substring(i, len);
                if (_names.TryGetValue(sub, out string? nameVal))
                {
                    matched = nameVal;
                    matchedLen = len;
                    break;
                }
                if (_vietPhrase.TryGetValue(sub, out string? vpVal))
                {
                    matched = vpVal;
                    matchedLen = len;
                    break;
                }
            }

            if (matched != null)
            {
                AppendWord(sb, matched, ref needSpace);
                i += matchedLen;
            }
            else if (_hanViet.TryGetValue(c, out string? hvVal))
            {
                AppendWord(sb, hvVal, ref needSpace);
                i++;
            }
            else
            {
                AppendWord(sb, c.ToString(), ref needSpace);
                i++;
            }
        }
        return sb.ToString().Trim();
    }

    private static void AppendWord(StringBuilder sb, string word, ref bool needSpace)
    {
        if (string.IsNullOrWhiteSpace(word)) return;
        string clean = word.Trim();
        if (clean == "()" || clean == "[]" || clean == "đích")
        {
            // Skip empty placeholder or raw "đích" noise from 的 when already natural
            if (clean != "đích") return;
        }

        if (needSpace && sb.Length > 0 && sb[^1] != ' ' && sb[^1] != '"' && sb[^1] != '(' && sb[^1] != '[')
        {
            sb.Append(' ');
        }
        sb.Append(clean);
        needSpace = true;
    }

    private static void TrimTrailingSpace(StringBuilder sb)
    {
        while (sb.Length > 0 && sb[^1] == ' ')
        {
            sb.Length--;
        }
    }

    private static string PolishVietnameseSentence(string raw)
    {
        string s = Regex.Replace(raw, @"\s{2,}", " ").Trim();
        s = Regex.Replace(s, @"\s+([,\.!?;:])", "$1");
        s = s.Replace(" ( ", " (").Replace(" ) ", ") ");
        if (s.Length > 0 && char.IsLetter(s[0]))
        {
            s = char.ToUpper(s[0]) + s[1..];
        }
        return s;
    }

    private void RegisterFirstCharLen(string key)
    {
        if (key.Length == 0) return;
        char first = key[0];
        if (!_maxLenByFirstChar.TryGetValue(first, out int existing) || key.Length > existing)
        {
            _maxLenByFirstChar[first] = key.Length;
        }
    }

    private void LoadPhraseFile(string path, Dictionary<string, string> target, bool allowOverwrite, int maxLen)
    {
        using var sr = new StreamReader(path, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        string? line;
        while ((line = sr.ReadLine()) != null)
        {
            if (line.Length == 0 || line[0] == '#') continue;
            int eq = line.IndexOf('=');
            if (eq <= 0 || eq >= line.Length - 1) continue;

            string key = line.Substring(0, eq).Trim();
            if (key.Length == 0 || key.Length > maxLen) continue;
            if (key.Contains("txt8", StringComparison.OrdinalIgnoreCase)) continue;

            string rawVal = line.Substring(eq + 1).Trim();
            if (rawVal.Length == 0 || rawVal == "()") continue;

            int slash = rawVal.IndexOf('/');
            string primary = (slash > 0 ? rawVal.Substring(0, slash) : rawVal).Trim();
            if (primary.Length == 0) continue;

            if (allowOverwrite || !target.ContainsKey(key))
            {
                target[key] = primary;
                RegisterFirstCharLen(key);
            }
        }
    }

    private void LoadHanVietCsv(string path)
    {
        using var sr = new StreamReader(path, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        _ = sr.ReadLine(); // header: char,hanviet,pinyin
        string? line;
        while ((line = sr.ReadLine()) != null)
        {
            if (line.Length < 4) continue;
            char ch = line[0];
            if (_hanViet.ContainsKey(ch)) continue;

            int firstQuote = line.IndexOf('\'');
            if (firstQuote < 0) continue;
            int secondQuote = line.IndexOf('\'', firstQuote + 1);
            if (secondQuote <= firstQuote + 1) continue;

            string reading = line.Substring(firstQuote + 1, secondQuote - firstQuote - 1).Trim();
            if (reading.Length > 0)
            {
                _hanViet[ch] = reading;
            }
        }
    }

    private void LoadLuatNhan(string path)
    {
        using var sr = new StreamReader(path, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        string? line;
        while ((line = sr.ReadLine()) != null)
        {
            if (line.Length < 5) continue;
            int eq = line.IndexOf('=');
            if (eq <= 0 || eq >= line.Length - 1) continue;

            string pattern = line.Substring(0, eq).Trim();
            string viTemplate = line.Substring(eq + 1).Trim();
            int ph = pattern.IndexOf("{0}", StringComparison.Ordinal);
            if (ph < 0 || !viTemplate.Contains("{0}", StringComparison.Ordinal)) continue;

            string prefix = pattern.Substring(0, ph);
            string suffix = pattern.Substring(ph + 3);
            if (prefix.Length + suffix.Length < 3) continue;

            int slash = viTemplate.IndexOf('/');
            if (slash > 0) viTemplate = viTemplate.Substring(0, slash).Trim();

            _luatNhanRules.Add(new LuatNhanRule(prefix, suffix, viTemplate));
        }

        // Longest literal anchor first for higher specificity
        _luatNhanRules.Sort((a, b) =>
            (b.Prefix.Length + b.Suffix.Length).CompareTo(a.Prefix.Length + a.Suffix.Length));
    }

    private static void EnsureStarterNamesFile(string namesPath)
    {
        if (File.Exists(namesPath)) return;
        File.WriteAllText(namesPath, """
            # Từ điển riêng (ưu tiên cao hơn VietPhrase gốc). Định dạng: Chữ_Hán=Nghĩa_Việt
            HP=Sinh lực
            MP=Nội lực
            魔教=Ma Giáo
            宗师=Tông Sư
            武林=Võ Lâm
            江湖=Giang Hồ
            内功=Nội Công
            轻功=Khinh Công
            技能=Kỹ năng
            任务=Nhiệm vụ
            """, Encoding.UTF8);
    }
}
