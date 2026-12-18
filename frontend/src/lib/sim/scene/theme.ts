/**
 * Scene palette for the simulation stage. Chrome stays graphite; hue marks data:
 * bodies use the track palette (shared with Video Analysis), vectors use a fixed
 * per-quantity palette and always carry a symbol so color is never the only cue.
 */
import { TRACK_PALETTE, isDarkActive } from "../../utils/palette";

export interface SceneTheme {
  dark: boolean;
  paper: string;
  gridMinor: string;
  gridMajor: string;
  axis: string;
  axisText: string;
  ink: string;
  inkSoft: string;
  inkFaint: string;
  halo: string;
  surface: string;
  surfaceEdge: string;
  hatch: string;
  steel: string;
  steelDark: string;
  string: string;
  rubber: string;
  hub: string;
  hudBg: string;
  hudBorder: string;
  hudText: string;
  hudMuted: string;
  selection: string;
  focus: string;
  warn: string;
  vector: Record<VectorKind, string>;
  fontSans: string;
  fontMath: string;
}

export type VectorKind =
  | "velocity"
  | "acceleration"
  | "force"
  | "gravity"
  | "normal"
  | "friction"
  | "tension"
  | "spring"
  | "drag"
  | "applied"
  | "electric"
  | "magnetic"
  | "momentum";

const FONT_SANS = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif`;
const FONT_MATH = `"New York", "Iowan Old Style", ui-serif, Georgia, serif`;

const LIGHT: SceneTheme = {
  dark: false,
  paper: "#fbfbfc",
  gridMinor: "rgba(0, 0, 0, 0.04)",
  gridMajor: "rgba(0, 0, 0, 0.085)",
  axis: "rgba(29, 29, 31, 0.55)",
  axisText: "#76767d",
  ink: "#1d1d1f",
  inkSoft: "rgba(29, 29, 31, 0.5)",
  inkFaint: "rgba(29, 29, 31, 0.16)",
  halo: "rgba(251, 251, 252, 0.92)",
  surface: "#e7e7ea",
  surfaceEdge: "#a9a9b0",
  hatch: "rgba(29, 29, 31, 0.28)",
  steel: "#6e6e76",
  steelDark: "#45454b",
  string: "#3a3a3f",
  rubber: "#2b2b2f",
  hub: "#c9c9ce",
  hudBg: "rgba(255, 255, 255, 0.94)",
  hudBorder: "rgba(0, 0, 0, 0.12)",
  hudText: "#1d1d1f",
  hudMuted: "#6e6e75",
  selection: "#1d1d1f",
  focus: "#0a6cdb",
  warn: "#a86a00",
  vector: {
    velocity: "#14883a",
    acceleration: "#8a3fd1",
    force: "#d0342c",
    gravity: "#2a64c8",
    normal: "#7451e0",
    friction: "#d66512",
    tension: "#3a3a3f",
    spring: "#0d8f7f",
    drag: "#2c8fb3",
    applied: "#c8312f",
    electric: "#b7791f",
    magnetic: "#c03b8a",
    momentum: "#5f5f66",
  },
  fontSans: FONT_SANS,
  fontMath: FONT_MATH,
};

const DARK: SceneTheme = {
  dark: true,
  paper: "#19191b",
  gridMinor: "rgba(255, 255, 255, 0.035)",
  gridMajor: "rgba(255, 255, 255, 0.075)",
  axis: "rgba(242, 242, 244, 0.5)",
  axisText: "#8e8e95",
  ink: "#f2f2f4",
  inkSoft: "rgba(242, 242, 244, 0.5)",
  inkFaint: "rgba(242, 242, 244, 0.16)",
  halo: "rgba(25, 25, 27, 0.9)",
  surface: "#2c2c30",
  surfaceEdge: "#5a5a61",
  hatch: "rgba(242, 242, 244, 0.25)",
  steel: "#a3a3ab",
  steelDark: "#d0d0d6",
  string: "#c9c9cf",
  rubber: "#0e0e10",
  hub: "#8a8a92",
  hudBg: "rgba(34, 34, 37, 0.94)",
  hudBorder: "rgba(255, 255, 255, 0.12)",
  hudText: "#ececee",
  hudMuted: "#9a9aa1",
  selection: "#f2f2f4",
  focus: "#4c9dff",
  warn: "#f2b33d",
  vector: {
    velocity: "#3fbf5a",
    acceleration: "#b28cf5",
    force: "#f0625f",
    gravity: "#5b9cff",
    normal: "#a48bff",
    friction: "#f08a3c",
    tension: "#d6d6dc",
    spring: "#2fc2ae",
    drag: "#5ab8d8",
    applied: "#f0625f",
    electric: "#f2b33d",
    magnetic: "#ef7ab8",
    momentum: "#b0b0b8",
  },
  fontSans: FONT_SANS,
  fontMath: FONT_MATH,
};

export function readSceneTheme(): SceneTheme {
  return isDarkActive() ? DARK : LIGHT;
}

/** Body color by 1-based palette slot, matching Video Analysis object colors. */
export function bodyColor(slot: number, dark: boolean): string {
  const sw = TRACK_PALETTE[Math.abs(slot - 1) % TRACK_PALETTE.length]!;
  return dark ? sw.dark : sw.light;
}

export const VECTOR_SYMBOL: Record<VectorKind, { base: string; sub?: string }> = {
  velocity: { base: "v" },
  acceleration: { base: "a" },
  force: { base: "F", sub: "net" },
  gravity: { base: "F", sub: "g" },
  normal: { base: "N" },
  friction: { base: "f" },
  tension: { base: "T" },
  spring: { base: "F", sub: "s" },
  drag: { base: "F", sub: "d" },
  applied: { base: "F", sub: "a" },
  electric: { base: "F", sub: "E" },
  magnetic: { base: "F", sub: "B" },
  momentum: { base: "p" },
};
