import type { CacheEntry, GlossaryItem, OverlaySettings, ThemeMode } from "../types/translator";
import { buildCacheKey } from "./overlayEngine";

const CACHE_KEY = "vietlens_translation_cache_v1";
const GLOSSARY_KEY = "vietlens_glossary_v1";
const SETTINGS_KEY = "vietlens_overlay_settings_v1";
const CHECKLIST_KEY = "vietlens_blueprint_checklist_v1";
const THEME_KEY = "vietlens_theme_v1";

export const DEFAULT_SETTINGS: OverlaySettings = {
  displayMode: "inplace",
  styleProfile: "vietphrase",
  maskOpacity: 0.96,
  maskRadius: 8,
  autoFitFont: true,
  fontScale: 1,
  hammingThreshold: 6,
  debounceMs: 150,
  scrollTolerancePct: 8,
  clickThroughPreview: false,
  showBBoxOutline: false,
};

export const SEED_GLOSSARY: GlossaryItem[] = [
  {
    id: "gloss-1",
    source: "HP",
    target: "Sinh lực",
    mode: "game",
    note: "Chỉ số máu nhân vật trong game RPG",
  },
  {
    id: "gloss-2",
    source: "スキル",
    target: "Kỹ năng",
    mode: "game",
    note: "Thuật ngữ JRPG tiếng Nhật",
  },
  {
    id: "gloss-3",
    source: "魔教",
    target: "Ma Giáo",
    mode: "manga",
    note: "Danh từ riêng truyện kiếm hiệp Trung Quốc",
  },
  {
    id: "gloss-4",
    source: "宗师",
    target: "Tông Sư",
    mode: "manga",
    note: "Cảnh giới võ học manhua",
  },
  {
    id: "gloss-5",
    source: "Desktop Duplication API",
    target: "Desktop Duplication API",
    mode: "app",
    note: "Giữ nguyên thuật ngữ kỹ thuật Windows",
  },
];

export const SEED_CACHE: CacheEntry[] = [
  {
    key: buildCacheKey(
      "この先の玉座の間には強大な魔気が満ちている。回復アイテムを確認してから進もう。",
      "game"
    ),
    sourceText:
      "この先の玉座の間には強大な魔気が満ちている。回復アイテムを確認してから進もう。",
    translatedText:
      "Phía trước đại điện tràn ngập ma khí cực mạnh. Hãy kiểm tra vật phẩm hồi máu rồi hẵng tiến lên.",
    detectedLang: "JA",
    mode: "game",
    hits: 4,
    updatedAt: Date.now() - 1000 * 60 * 18,
  },
  {
    key: buildCacheKey("区区魔教宵小，也敢在此阻我剑路？", "manga"),
    sourceText: "区区魔教宵小，也敢在此阻我剑路？",
    translatedText: "Lũ tiểu nhân Ma Giáo cũng dám cản đường kiếm của ta sao?",
    detectedLang: "ZH",
    mode: "manga",
    hits: 7,
    updatedAt: Date.now() - 1000 * 60 * 9,
  },
  {
    key: buildCacheKey("Hardware Acceleration & DirectML Pipeline Settings", "app"),
    sourceText: "Hardware Acceleration & DirectML Pipeline Settings",
    translatedText: "Cài đặt Tăng tốc Phần cứng & Luồng DirectML",
    detectedLang: "EN",
    mode: "app",
    hits: 2,
    updatedAt: Date.now() - 1000 * 60 * 3,
  },
];

export function loadTranslationCache(): CacheEntry[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return SEED_CACHE;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : SEED_CACHE;
  } catch {
    return SEED_CACHE;
  }
}

export function saveTranslationCache(entries: CacheEntry[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entries.slice(0, 500)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadGlossary(): GlossaryItem[] {
  try {
    const raw = localStorage.getItem(GLOSSARY_KEY);
    if (!raw) return SEED_GLOSSARY;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : SEED_GLOSSARY;
  } catch {
    return SEED_GLOSSARY;
  }
}

export function saveGlossary(items: GlossaryItem[]): void {
  try {
    localStorage.setItem(GLOSSARY_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOverlaySettings(): OverlaySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveOverlaySettings(settings: OverlaySettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCompletedPhases(): string[] {
  try {
    const raw = localStorage.getItem(CHECKLIST_KEY);
    if (!raw) return ["phase-1-tray"];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : ["phase-1-tray"];
  } catch {
    return ["phase-1-tray"];
  }
}

export function saveCompletedPhases(ids: string[]): void {
  try {
    localStorage.setItem(CHECKLIST_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
    return "system";
  } catch {
    return "system";
  }
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Ignore storage quota errors
  }
}
