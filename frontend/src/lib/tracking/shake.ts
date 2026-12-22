import type { CameraRegion, Point, Track } from "../adapter/types";

/**
 * Share of details that must move together. This does not grade accuracy: checked
 * against parked carts in real labs, whole pictures at 0.55 did as well as boxes at
 * 0.97. Areas full of people scored below 0.45 and were off by several pixels.
 */
const STEADY = 0.45;
/** A box much shorter than the motion lets small rotations grow at the far ends. */
const COVERED = 0.6;

/** Whole pixels between two corners, inside the picture. */
export function regionBetween(a: Point, b: Point, width: number, height: number): CameraRegion {
  const clamp = (v: number, max: number) => Math.round(Math.max(0, Math.min(max, v)));
  const x = clamp(Math.min(a.x, b.x), width);
  const y = clamp(Math.min(a.y, b.y), height);
  return {
    x,
    y,
    width: clamp(Math.max(a.x, b.x), width) - x,
    height: clamp(Math.max(a.y, b.y), height) - y,
  };
}

/** Share of the marked motion, along its longer direction, that lies beside the box. */
export function motionCovered(region: CameraRegion, tracks: readonly Track[]): number | null {
  const marks = tracks.flatMap((t) => t.marks);
  if (marks.length < 2) return null;
  const range = (pick: (p: Point) => number): [number, number] =>
    marks.reduce<[number, number]>(
      ([lo, hi], m) => [Math.min(lo, pick(m.pixel)), Math.max(hi, pick(m.pixel))],
      [Infinity, -Infinity]
    );
  const x = range((p) => p.x);
  const y = range((p) => p.y);
  const across = x[1] - x[0] >= y[1] - y[0];
  const [lo, hi] = across ? x : y;
  const from = across ? region.x : region.y;
  const to = from + (across ? region.width : region.height);
  // Motion smaller than the box cannot be extrapolated far
  if (hi - lo <= to - from) return 1;
  return Math.max(0, Math.min(hi, to) - Math.max(lo, from)) / (hi - lo);
}

/** A warning for the student after a scan, or null when nothing looks wrong. */
export function shakeWarning(
  steady: number,
  region: CameraRegion | null,
  tracks: readonly Track[]
): string | null {
  if (steady < STEADY) {
    return region
      ? "Shake corrected, but most of that area moved on its own. Try a box without people."
      : "Shake corrected, but most of the picture moved on its own. Try a box around something fixed.";
  }
  const covered = region && motionCovered(region, tracks);
  if (covered !== null && covered < COVERED) {
    return "Shake corrected, but the box covers only part of the motion. Make it as wide as the motion to keep the far ends accurate.";
  }
  return null;
}
