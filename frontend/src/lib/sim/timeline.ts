/**
 * Time lookup over sample arrays returned by Rust. Display-only: positions between two
 * returned samples are blended linearly so animation stays smooth at any playback speed,
 * while every number shown to the student is an exact returned sample (see `nearestIndex`).
 */
import type { BodySample, Point } from "./types";

export function sampleTimes(samples: { t_s: number }[]): Float64Array {
  const out = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]!.t_s;
  return out;
}

/** Largest index i with times[i] <= t (clamped to the array). */
export function floorIndex(times: Float64Array, t: number): number {
  const n = times.length;
  if (n === 0) return -1;
  if (t <= times[0]!) return 0;
  if (t >= times[n - 1]!) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function nearestIndex(times: Float64Array, t: number): number {
  const i = floorIndex(times, t);
  if (i < 0 || i >= times.length - 1) return i;
  return t - times[i]! <= times[i + 1]! - t ? i : i + 1;
}

/** Blend weight between floorIndex(t) and the next sample, for drawing only. */
export function blend(times: Float64Array, t: number): { i: number; f: number } {
  const i = floorIndex(times, t);
  if (i < 0) return { i: -1, f: 0 };
  if (i >= times.length - 1) return { i, f: 0 };
  const span = times[i + 1]! - times[i]!;
  return { i, f: span > 0 ? Math.max(0, Math.min(1, (t - times[i]!) / span)) : 0 };
}

export function lerpPoint(a: Point, b: Point, f: number): Point {
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/** Drawn position of a body at time t (blended between returned samples). */
export function drawnPosition(samples: BodySample[], times: Float64Array, t: number): Point | null {
  const { i, f } = blend(times, t);
  if (i < 0) return null;
  const a = samples[i]!;
  const b = samples[Math.min(samples.length - 1, i + 1)]!;
  return f > 0 ? lerpPoint(a.position_m, b.position_m, f) : a.position_m;
}

/** Drawn scalar (angle, incline s, …) blended the same way; null when absent. */
export function drawnScalar(
  samples: BodySample[],
  times: Float64Array,
  t: number,
  get: (s: BodySample) => number | null | undefined
): number | null {
  const { i, f } = blend(times, t);
  if (i < 0) return null;
  const a = get(samples[i]!);
  if (a === null || a === undefined) return null;
  if (f === 0) return a;
  const b = get(samples[Math.min(samples.length - 1, i + 1)]!);
  if (b === null || b === undefined) return a;
  return a + (b - a) * f;
}
