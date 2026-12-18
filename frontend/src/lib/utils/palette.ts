export interface TrackSwatch {
  light: string;
  dark: string;
  label: string;
}

/**
 * Object track colors. Fixed order, never cycled by rank: a track keeps its
 * color for life. The order passes adjacent-pair color-vision-deficiency
 * separation in both modes (validated against #ffffff and #1b1b1d).
 */
export const TRACK_PALETTE: TrackSwatch[] = [
  { light: "#257de0", dark: "#338ced", label: "Blue" },
  { light: "#f47230", dark: "#e76624", label: "Orange" },
  { light: "#00b894", dark: "#00a888", label: "Aqua" },
  { light: "#f2a600", dark: "#d28e05", label: "Yellow" },
  { light: "#ee7fac", dark: "#e24d8b", label: "Magenta" },
  { light: "#008a17", dark: "#0aac23", label: "Green" },
  { light: "#6a4ce2", dark: "#9887ef", label: "Violet" },
  { light: "#ec4647", dark: "#eb6263", label: "Red" },
];

export function isDarkActive(): boolean {
  if (typeof document === "undefined") return false;
  const meta = document.querySelector('meta[name="color-scheme"]')?.getAttribute("content");
  if (meta === "dark") return true;
  if (meta === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function trackColor(trackId: number, dark: boolean): string {
  const idx = Math.abs(trackId - 1) % TRACK_PALETTE.length;
  const swatch = TRACK_PALETTE[idx]!;
  return dark ? swatch.dark : swatch.light;
}

/** Assisted-tracking match quality, in the status palette (always paired with a number). */
export function confidenceColor(score: number, dark: boolean): string {
  if (score >= 0.8) return dark ? "#3fbf5a" : "#1d8a34";
  if (score >= 0.6) return dark ? "#f2b33d" : "#a86a00";
  return dark ? "#f0625f" : "#c8312f";
}

export interface CanvasTheme {
  dark: boolean;
  /** Video well around the frame */
  stageBg: string;
  /** Offline stage paper (no linked video) */
  stagePaper: string;
  stagePaperGrid: string;
  surfaceBg: string;
  plotBg: string;
  /** Hairline gridlines */
  gridLine: string;
  /** Zero line / baseline */
  gridZero: string;
  /** Tick labels, secondary text */
  axisText: string;
  /** Titles, primary text */
  labelText: string;
  /** Strongest foreground (fit curve, playhead, selection) */
  ink: string;
  inkSoft: string;
  /** Overlay geometry drawn over video (ruler, axes, loupe crosshair) */
  overlayInk: string;
  overlayHalo: string;
  /** Kept for callers that still read these names */
  ruler: string;
  axes: string;
  fit: string;
  accent: string;
  com: string;
  border: string;
  /** Floating label / tooltip */
  hudBg: string;
  hudText: string;
  hudMuted: string;
  hudBorder: string;
  /** Status */
  ok: string;
  warn: string;
  err: string;
  fontSans: string;
  fontMono: string;
}

const FONT_SANS = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif`;
const FONT_MONO = `ui-monospace, "SF Mono", Menlo, monospace`;

const DARK: CanvasTheme = {
  dark: true,
  stageBg: "#111112",
  stagePaper: "#19191b",
  stagePaperGrid: "rgba(255, 255, 255, 0.045)",
  surfaceBg: "#1b1b1d",
  plotBg: "#1b1b1d",
  gridLine: "rgba(255, 255, 255, 0.06)",
  gridZero: "rgba(255, 255, 255, 0.24)",
  axisText: "#8e8e95",
  labelText: "#ececee",
  ink: "#f2f2f4",
  inkSoft: "rgba(242, 242, 244, 0.5)",
  overlayInk: "#ffffff",
  overlayHalo: "rgba(0, 0, 0, 0.62)",
  ruler: "#ffffff",
  axes: "#ffffff",
  fit: "#f2f2f4",
  accent: "#f2f2f4",
  com: "#f2f2f4",
  border: "rgba(255, 255, 255, 0.1)",
  hudBg: "rgba(34, 34, 37, 0.94)",
  hudText: "#ececee",
  hudMuted: "#9a9aa1",
  hudBorder: "rgba(255, 255, 255, 0.12)",
  ok: "#3fbf5a",
  warn: "#f2b33d",
  err: "#f0625f",
  fontSans: FONT_SANS,
  fontMono: FONT_MONO,
};

const LIGHT: CanvasTheme = {
  dark: false,
  stageBg: "#e3e3e6",
  stagePaper: "#fbfbfc",
  stagePaperGrid: "rgba(0, 0, 0, 0.05)",
  surfaceBg: "#ffffff",
  plotBg: "#ffffff",
  gridLine: "rgba(0, 0, 0, 0.065)",
  gridZero: "rgba(0, 0, 0, 0.28)",
  axisText: "#76767d",
  labelText: "#1d1d1f",
  ink: "#1d1d1f",
  inkSoft: "rgba(29, 29, 31, 0.45)",
  overlayInk: "#ffffff",
  overlayHalo: "rgba(0, 0, 0, 0.58)",
  ruler: "#ffffff",
  axes: "#ffffff",
  fit: "#1d1d1f",
  accent: "#1d1d1f",
  com: "#1d1d1f",
  border: "rgba(0, 0, 0, 0.1)",
  hudBg: "rgba(255, 255, 255, 0.96)",
  hudText: "#1d1d1f",
  hudMuted: "#6e6e75",
  hudBorder: "rgba(0, 0, 0, 0.12)",
  ok: "#1d8a34",
  warn: "#a86a00",
  err: "#c8312f",
  fontSans: FONT_SANS,
  fontMono: FONT_MONO,
};

export function readCanvasTheme(): CanvasTheme {
  return isDarkActive() ? DARK : LIGHT;
}
