export type ContentMode = "game" | "manga" | "app";
export type SourceLang = "auto" | "ja" | "zh" | "en" | "ko";
export type OverlayDisplayMode = "inplace" | "subtitle" | "boxes";
export type WorkspaceTab = "studio" | "web-reader" | "memory" | "blueprint";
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
  /** Number of original lines merged into this unified paragraph block */
  lineCount?: number;
  /** Estimated original single-line font size in canvas pixels so Vietnamese matches source scale */
  sourceFontPx?: number;
  fromCache?: boolean;
  /** True when restored in 0ms from short-term scroll memory on scroll-back */
  fromShortTermMemory?: boolean;
  sampledBg?: RGBColor;
  sampledTextColor?: string;
}

export interface ArchivedScrollBlock {
  block: TextBlock;
  /** Virtual document Y bounds in normalized 0..1000 units (relative to virtualScrollOffset) */
  virtualYmin: number;
  virtualYmax: number;
  archivedAt: number;
}

export interface ShortTermTextEntry {
  key: string;
  normalized: string;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
  mode: ContentMode;
  updatedAt: number;
}

export interface ShortTermScrollMemoryState {
  virtualScrollOffset: number;
  visibleBlocks: TextBlock[];
  archivedBlocks: ArchivedScrollBlock[];
  textMemory: ShortTermTextEntry[];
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
  style:
    | "jrpg-box"
    | "jrpg-hud"
    | "manga-bubble"
    | "manga-caption"
    | "app-window"
    | "app-header"
    | "web-heading"
    | "web-paragraph"
    | "web-card";
  bbox: NormalizedBBox;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
  /** Original font size in canvas pixels for exact source-matched overlay sizing */
  sourceFontPx?: number;
  /** Number of source lines in this block */
  lineCount?: number;
  speaker?: string;
  speakerVi?: string;
}

export interface ScrollableWebBlock {
  id: string;
  kind: "heading" | "subheading" | "paragraph" | "callout";
  /** Document-space pixel coordinates inside a 1080px-wide virtual webpage */
  docX: number;
  docY: number;
  width: number;
  height: number;
  sourceFontPx: number;
  lineCount: number;
  sourceText: string;
  translatedText: string;
  detectedLang: string;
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
  /** When true, renders an interactive mouse-wheel scrollable foreign webpage */
  scrollableWeb?: {
    url: string;
    pageTitle: string;
    docHeight: number;
    blocks: ScrollableWebBlock[];
  };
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
