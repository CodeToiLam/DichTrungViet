export type ContentMode = "game" | "manga" | "app";
export type SourceLang = "auto" | "ja" | "zh" | "en" | "ko";
export type OverlayDisplayMode = "inplace" | "subtitle" | "boxes";
export type WorkspaceTab = "studio" | "memory" | "blueprint";
export type PlatformTarget = "csharp-wpf" | "rust-egui" | "android-kotlin";
export type ThemeMode = "system" | "light" | "dark";

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Normalized coordinates in [0..1000]: [ymin, xmin, ymax, xmax] */
export type NormalizedBBox = [number, number, number, number];

export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface TextBlock {
  id: string;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
  bbox: NormalizedBBox;
  fromCache?: boolean;
  sampledBg?: RGBColor;
  sampledTextColor?: string;
}

export interface RoiRect {
  /** Normalized 0..1 coordinates on the canvas */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CacheEntry {
  key: string;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
  mode: ContentMode;
  hits: number;
  updatedAt: number;
}

export interface GlossaryItem {
  id: string;
  source: string;
  target: string;
  mode: ContentMode | "all";
  note?: string;
}

export interface SceneBubble {
  id: string;
  style: "jrpg-box" | "jrpg-hud" | "manga-bubble" | "manga-caption" | "app-window" | "app-header";
  bbox: NormalizedBBox;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
  speaker?: string;
  speakerVi?: string;
}

export interface DemoSceneFrame {
  label: string;
  bubbles: SceneBubble[];
}

export interface DemoScene {
  id: string;
  title: string;
  shortLabel: string;
  mode: ContentMode;
  sourceLang: SourceLang;
  imageUrl: string;
  description: string;
  frames: DemoSceneFrame[];
}

export interface FrameDiffConfig {
  hammingThreshold: number;
  debounceMs: number;
}

export interface FrameDiffState {
  lastStableHash: string | null;
  pendingHash: string | null;
  pendingSinceMs: number | null;
  lastDistance: number;
}

export type TranslationStyleProfile = "vietphrase" | "google-smooth";

export interface OverlaySettings {
  displayMode: OverlayDisplayMode;
  styleProfile: TranslationStyleProfile;
  maskOpacity: number;
  maskRadius: number;
  autoFitFont: boolean;
  fontScale: number;
  hammingThreshold: number;
  debounceMs: number;
  scrollTolerancePct: number;
  clickThroughPreview: boolean;
  showBBoxOutline: boolean;
}
