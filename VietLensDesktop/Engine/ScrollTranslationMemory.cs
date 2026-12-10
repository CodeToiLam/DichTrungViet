using System.Text;

namespace VietLensDesktop.Engine;

/// <summary>
/// Short-term session memory for smooth web/document scrolling:
/// 1) Spatial Scroll Archive: archives blocks that scroll out of view using a virtual Y offset,
///    and immediately restores them in 0ms when the user scrolls back up.
/// 2) Fuzzy Text LRU Cache: prevents re-translating or re-calling Gemini API for text
///    seen recently even if OCR jitters by 1-2 punctuation characters.
/// </summary>
public sealed class ScrollTranslationMemory
{
    private const int MaxTextEntries = 500;
    private const int MaxSpatialEntries = 180;
    private static readonly TimeSpan TextTtl = TimeSpan.FromMinutes(20);
    private static readonly TimeSpan SpatialTtl = TimeSpan.FromMinutes(8);

    private sealed class TextMemoryEntry
    {
        public required string Key { get; init; }
        public required string Normalized { get; init; }
        public required string SourceText { get; init; }
        public required string TranslatedText { get; set; }
        public bool IsAiUpgraded { get; set; }
        public required string Profile { get; init; }
        public DateTime UpdatedUtc { get; set; }
    }

    private sealed class SpatialArchiveEntry
    {
        public required OcrBoxResult Block { get; init; }
        public double VirtualY { get; init; }
        public DateTime ArchivedUtc { get; set; }
    }

    private readonly object _lock = new();
    private readonly List<TextMemoryEntry> _textCache = new();
    private readonly List<SpatialArchiveEntry> _spatialArchive = new();
    private double _virtualScrollY;

    public int CachedTextCount
    {
        get { lock (_lock) return _textCache.Count; }
    }

    public int ArchivedSpatialCount
    {
        get { lock (_lock) return _spatialArchive.Count; }
    }

    public void ClearAll()
    {
        lock (_lock)
        {
            _textCache.Clear();
            _spatialArchive.Clear();
            _virtualScrollY = 0;
        }
    }

    /// <summary>
    /// Clears only spatial scroll positions (e.g., when navigating to a completely different screen/page)
    /// while preserving the short-term text translation cache.
    /// </summary>
    public void ResetSpatialAnchor()
    {
        lock (_lock)
        {
            _spatialArchive.Clear();
            _virtualScrollY = 0;
        }
    }

    /// <summary>
    /// Shifts all active visible blocks by deltaYPx in real time:
    /// - Blocks that leave [0, regionHeightPx] are hidden and archived with their virtual document Y.
    /// - Archived blocks whose virtual Y re-enters [0, regionHeightPx] are restored immediately in 0ms.
    /// </summary>
    public List<OcrBoxResult> ApplyScrollDelta(
        List<OcrBoxResult> activeBlocks,
        int deltaYPx,
        int regionHeightPx,
        out int restoredCount)
    {
        restoredCount = 0;
        if (deltaYPx == 0) return activeBlocks;

        lock (_lock)
        {
            // Positive deltaYPx means content moved down (user scrolled up -> virtualScrollY decreases)
            _virtualScrollY -= deltaYPx;
            var now = DateTime.UtcNow;
            PruneExpiredLocked(now);

            var nextVisible = new List<OcrBoxResult>(activeBlocks.Count + 8);
            const int exitMargin = 14;

            foreach (var block in activeBlocks)
            {
                int newY = block.Y + deltaYPx;
                int bottom = newY + block.Height;

                if (bottom < -exitMargin || newY > regionHeightPx + exitMargin)
                {
                    // Scrolled completely out of view -> archive in short-term spatial memory
                    ArchiveBlockLocked(block, newY + _virtualScrollY, now);
                }
                else
                {
                    block.Y = newY;
                    block.VirtualY = newY + _virtualScrollY;
                    nextVisible.Add(block);
                }
            }

            // Restore any archived blocks that just scrolled back into the visible viewport
            for (int i = _spatialArchive.Count - 1; i >= 0; i--)
            {
                var entry = _spatialArchive[i];
                int screenY = (int)Math.Round(entry.VirtualY - _virtualScrollY);
                int bottom = screenY + entry.Block.Height;

                if (bottom >= 0 && screenY <= regionHeightPx)
                {
                    if (!OverlapsAny(nextVisible, entry.Block.X, screenY, entry.Block.Width, entry.Block.Height))
                    {
                        var restored = entry.Block.CloneAtY(screenY);
                        restored.VirtualY = entry.VirtualY;
                        restored.FromMemory = true;
                        nextVisible.Add(restored);
                        restoredCount++;
                    }
                    _spatialArchive.RemoveAt(i);
                }
            }

            return nextVisible;
        }
    }

    /// <summary>
    /// Reconciles freshly OCR'd blocks with short-term memory:
    /// - Reuses cached translations in 0ms (exact or fuzzy >= 0.88).
    /// - Returns indices of blocks that still need AI translation (cache misses).
    /// - Records current VirtualY on every active block so subsequent scrolls track seamlessly.
    /// </summary>
    public List<int> ReconcileWithOcr(
        List<OcrBoxResult> detected,
        string profile,
        Func<string, string> offlineTranslate,
        out int memoryHits)
    {
        memoryHits = 0;
        var needAiIndices = new List<int>();
        var now = DateTime.UtcNow;

        lock (_lock)
        {
            PruneExpiredLocked(now);

            for (int i = 0; i < detected.Count; i++)
            {
                var box = detected[i];
                box.VirtualY = box.Y + _virtualScrollY;

                var cached = FindTextMatchLocked(box.SourceText, profile);
                if (cached != null)
                {
                    box.TranslatedText = cached.TranslatedText;
                    box.IsAiUpgraded = cached.IsAiUpgraded;
                    box.FromMemory = true;
                    cached.UpdatedUtc = now;
                    memoryHits++;
                    if (!cached.IsAiUpgraded)
                    {
                        needAiIndices.Add(i);
                    }
                }
                else
                {
                    box.TranslatedText = offlineTranslate(box.SourceText);
                    box.IsAiUpgraded = false;
                    box.FromMemory = false;
                    StoreTextLocked(box.SourceText, box.TranslatedText, isAiUpgraded: false, profile, now);
                    needAiIndices.Add(i);
                }
            }

            // Remove archived spatial entries that are already visible again on screen to avoid duplicates
            for (int i = _spatialArchive.Count - 1; i >= 0; i--)
            {
                int screenY = (int)Math.Round(_spatialArchive[i].VirtualY - _virtualScrollY);
                if (OverlapsAny(detected, _spatialArchive[i].Block.X, screenY, _spatialArchive[i].Block.Width, _spatialArchive[i].Block.Height))
                {
                    _spatialArchive.RemoveAt(i);
                }
            }
        }

        return needAiIndices;
    }

    public void StoreAiTranslation(string sourceText, string translatedText, string profile)
    {
        if (string.IsNullOrWhiteSpace(sourceText) || string.IsNullOrWhiteSpace(translatedText)) return;
        lock (_lock)
        {
            StoreTextLocked(sourceText, translatedText.Trim(), isAiUpgraded: true, profile, DateTime.UtcNow);
        }
    }

    private void ArchiveBlockLocked(OcrBoxResult block, double virtualY, DateTime now)
    {
        if (string.IsNullOrWhiteSpace(block.TranslatedText)) return;

        // Avoid duplicate archive entries at the same virtual position
        for (int i = _spatialArchive.Count - 1; i >= 0; i--)
        {
            var e = _spatialArchive[i];
            if (Math.Abs(e.VirtualY - virtualY) < Math.Max(14, block.Height * 0.45) &&
                Math.Abs(e.Block.X - block.X) < 30)
            {
                _spatialArchive.RemoveAt(i);
            }
        }

        _spatialArchive.Add(new SpatialArchiveEntry
        {
            Block = block.CloneAtY(block.Y),
            VirtualY = virtualY,
            ArchivedUtc = now,
        });

        if (_spatialArchive.Count > MaxSpatialEntries)
        {
            _spatialArchive.RemoveRange(0, _spatialArchive.Count - MaxSpatialEntries);
        }
    }

    private void StoreTextLocked(string sourceText, string translatedText, bool isAiUpgraded, string profile, DateTime now)
    {
        string norm = NormalizeForFuzzy(sourceText);
        if (norm.Length == 0) return;
        string key = $"{profile}::{norm}";

        for (int i = 0; i < _textCache.Count; i++)
        {
            if (_textCache[i].Key == key)
            {
                if (isAiUpgraded || !_textCache[i].IsAiUpgraded)
                {
                    _textCache[i].TranslatedText = translatedText;
                    _textCache[i].IsAiUpgraded = isAiUpgraded;
                }
                _textCache[i].UpdatedUtc = now;
                return;
            }
        }

        _textCache.Add(new TextMemoryEntry
        {
            Key = key,
            Normalized = norm,
            SourceText = sourceText,
            TranslatedText = translatedText,
            IsAiUpgraded = isAiUpgraded,
            Profile = profile,
            UpdatedUtc = now,
        });

        if (_textCache.Count > MaxTextEntries)
        {
            _textCache.Sort((a, b) => a.UpdatedUtc.CompareTo(b.UpdatedUtc));
            _textCache.RemoveRange(0, _textCache.Count - MaxTextEntries);
        }
    }

    private TextMemoryEntry? FindTextMatchLocked(string sourceText, string profile)
    {
        string norm = NormalizeForFuzzy(sourceText);
        if (norm.Length == 0) return null;
        string exactKey = $"{profile}::{norm}";

        foreach (var entry in _textCache)
        {
            if (entry.Key == exactKey) return entry;
        }

        if (norm.Length < 4) return null;

        TextMemoryEntry? best = null;
        double bestScore = 0.88;

        foreach (var entry in _textCache)
        {
            double sim = DiceSimilarity(norm, entry.Normalized);
            double threshold = entry.Profile == profile ? bestScore : Math.Max(bestScore, 0.94);
            if (sim >= threshold)
            {
                bestScore = sim;
                best = entry;
            }
        }

        return best;
    }

    private void PruneExpiredLocked(DateTime now)
    {
        _textCache.RemoveAll(e => now - e.UpdatedUtc > TextTtl);
        _spatialArchive.RemoveAll(e => now - e.ArchivedUtc > SpatialTtl);
    }

    private static bool OverlapsAny(List<OcrBoxResult> blocks, int x, int y, int w, int h)
    {
        foreach (var b in blocks)
        {
            int ox = Math.Min(b.X + b.Width, x + w) - Math.Max(b.X, x);
            int oy = Math.Min(b.Y + b.Height, y + h) - Math.Max(b.Y, y);
            if (ox > Math.Min(b.Width, w) * 0.4 && oy > Math.Min(b.Height, h) * 0.4)
            {
                return true;
            }
        }
        return false;
    }

    public static string NormalizeForFuzzy(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return string.Empty;
        var sb = new StringBuilder(text.Length);
        foreach (char c in text.ToLowerInvariant())
        {
            if (char.IsLetterOrDigit(c) || VietPhraseEngine.IsCjk(c))
            {
                sb.Append(c);
            }
        }
        return sb.ToString();
    }

    private static double DiceSimilarity(string a, string b)
    {
        if (a == b) return 1.0;
        if (a.Length < 2 || b.Length < 2) return 0.0;

        var counts = new Dictionary<string, int>(a.Length);
        for (int i = 0; i < a.Length - 1; i++)
        {
            string bg = a.Substring(i, 2);
            counts[bg] = counts.TryGetValue(bg, out int c) ? c + 1 : 1;
        }

        int overlap = 0;
        for (int i = 0; i < b.Length - 1; i++)
        {
            string bg = b.Substring(i, 2);
            if (counts.TryGetValue(bg, out int c) && c > 0)
            {
                overlap++;
                counts[bg] = c - 1;
            }
        }

        return (2.0 * overlap) / ((a.Length - 1) + (b.Length - 1));
    }
}
