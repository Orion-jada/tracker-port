/**
 * Assisted tracking of one or more objects: eligibility, request options and
 * plain-language results. The tracking itself happens in Rust (`lab_track` for one
 * object, a single `lab_track_many` call for several).
 */
import type { Clip, Track, TrackedBatch, TrackingOptions } from "../adapter/types";
import { clipIncludes } from "../utils/format";

export const MAX_BATCH_TRACKS = 16;

export const RADIUS_RANGE = { min: 2, max: 48 } as const;
export const SEARCH_RANGE = { min: 2, max: 128 } as const;
export const MINIMUM_RANGE = { min: 0.01, max: 1 } as const;

/** Shared settings used by every selected object unless it has its own value. */
export interface SharedTrackingSettings {
  radius: number;
  search: number;
  minimum: number;
  /** Inclusive last frame; null = clip end. */
  endFrame: number | null;
}

/** Optional per-object values; an absent field follows the shared setting. */
export interface TrackingOverride {
  radius?: number;
  search?: number;
  minimum?: number;
  endFrame?: number | null;
}

export type BatchRun = TrackedBatch["runs"][number];
export type BatchStop = BatchRun["stop"];

export interface TrackingBatchSummary {
  /** Increases with every run so views can tell runs apart. */
  id: number;
  startFrame: number;
  /** Requested objects in request order. */
  tracks: number[];
  runs: BatchRun[];
  /** True when the run used `lab_track_many`. */
  batch: boolean;
  /** Revision after the run; equal to the revision before when nothing was added. */
  revision: number;
}

export type SeedStatus =
  /** A mark on this frame: can start here. */
  | "ready"
  /** No mark on this frame. */
  | "needs-mark"
  /** The frame is outside the clip or at its end, so nothing can follow. */
  | "no-room";

export interface SeedInfo {
  status: SeedStatus;
  /**
   * The previous clip step also has a manual mark, so Rust predicts initial motion
   * from the pair (a hint for students; the prediction itself happens in Rust).
   */
  twoMarkStart: boolean;
}

export function seedInfo(track: Track | undefined, frame: number, clip: Clip, endFrame: number): SeedInfo {
  // The next clip step must still be inside the end, otherwise a run cannot add anything.
  if (!track || !clipIncludes(clip, frame) || frame + clip.stride > endFrame) {
    return { status: "no-room", twoMarkStart: false };
  }
  const here = track.marks.find((m) => m.frame === frame);
  if (!here) return { status: "needs-mark", twoMarkStart: false };
  const prevFrame = frame - clip.stride;
  const isManual = (f: number) => track.automatic[String(f)] === undefined;
  const prev = prevFrame >= clip.start ? track.marks.find((m) => m.frame === prevFrame) : undefined;
  return { status: "ready", twoMarkStart: !!prev && isManual(frame) && isManual(prevFrame) };
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

/** Last frame a run may reach: the override or shared end, clamped to the clip. */
export function resolvedEnd(
  shared: SharedTrackingSettings,
  override: TrackingOverride | undefined,
  clip: Clip
): number {
  const end = override?.endFrame !== undefined ? override.endFrame : shared.endFrame;
  return Math.min(clip.end, end ?? clip.end);
}

export function resolvedSettings(
  shared: SharedTrackingSettings,
  override: TrackingOverride | undefined,
  clip: Clip
): { radius: number; search: number; minimum: number; end: number } {
  return {
    radius: clampInt(override?.radius ?? shared.radius, RADIUS_RANGE.min, RADIUS_RANGE.max),
    search: clampInt(override?.search ?? shared.search, SEARCH_RANGE.min, SEARCH_RANGE.max),
    minimum: Math.max(MINIMUM_RANGE.min, Math.min(MINIMUM_RANGE.max, override?.minimum ?? shared.minimum)),
    end: resolvedEnd(shared, override, clip),
  };
}

export function hasOverride(override: TrackingOverride | undefined): boolean {
  return (
    !!override &&
    (override.radius !== undefined ||
      override.search !== undefined ||
      override.minimum !== undefined ||
      override.endFrame !== undefined)
  );
}

/** One options object per object, in the given order, all starting on `start`. */
export function buildTrackingOptions(
  trackIds: readonly number[],
  start: number,
  shared: SharedTrackingSettings,
  overrides: Readonly<Record<number, TrackingOverride>>,
  clip: Clip
): TrackingOptions[] {
  return trackIds.map((track) => {
    const r = resolvedSettings(shared, overrides[track], clip);
    return { track, start, end: r.end, radius: r.radius, search: r.search, minimum: r.minimum };
  });
}

export type StopTone = "ok" | "info" | "warn" | "err" | "muted";

export interface StopDescription {
  tone: StopTone;
  /** Short status, e.g. "Lost at frame 39". */
  title: string;
  /** Plain explanation and the next step. */
  detail: string;
  /** Frame to review, when there is one. */
  frame: number | null;
  /** The run needs the student's attention. */
  needsReview: boolean;
}

/** Other runs in the batch that stopped with a conflict on the same frame. */
export function conflictPartners(runs: readonly BatchRun[], run: BatchRun): number[] {
  if (run.stop.reason !== "conflict") return [];
  const frame = run.stop.frame;
  return runs
    .filter((r) => r.track !== run.track && r.stop.reason === "conflict" && r.stop.frame === frame)
    .map((r) => r.track);
}

export function describeStop(
  run: BatchRun,
  runs: readonly BatchRun[],
  nameOf: (id: number) => string
): StopDescription {
  const stop = run.stop;
  switch (stop.reason) {
    case "complete":
      return {
        tone: "ok",
        title: "Complete",
        detail: "Tracked through the last frame.",
        frame: null,
        needsReview: false,
      };
    case "cancelled":
      return {
        tone: "muted",
        title: "Cancelled",
        detail: "Stopped before finishing. No points were added.",
        frame: null,
        needsReview: false,
      };
    case "existing":
      return {
        tone: "info",
        title: `Reached a mark at frame ${stop.frame}`,
        detail: "Stopped before an existing mark, which was left unchanged.",
        frame: stop.frame,
        needsReview: false,
      };
    case "lost":
      return {
        tone: "warn",
        title: `Lost at frame ${stop.frame}`,
        detail: `No confident match (best ${Math.round(stop.score * 100)}%). Mark the object on this frame, then track again.`,
        frame: stop.frame,
        needsReview: true,
      };
    case "conflict": {
      const partners = conflictPartners(runs, run).map(nameOf);
      const withText = partners.length ? `with ${partners.join(" and ")} ` : "with another object ";
      return {
        tone: "err",
        title: `Converged at frame ${stop.frame}`,
        detail: `Both trackers found the same spot ${withText}within one pixel. Check which object each mark belongs to.`,
        frame: stop.frame,
        needsReview: true,
      };
    }
  }
}

export function totalAccepted(runs: readonly BatchRun[]): number {
  return runs.reduce((n, r) => n + r.accepted, 0);
}

export function wasCancelled(runs: readonly BatchRun[]): boolean {
  return runs.length > 0 && runs.every((r) => r.stop.reason === "cancelled");
}

/** The earliest frame that needs review, if any. */
export function firstReviewFrame(runs: readonly BatchRun[]): number | null {
  let best: number | null = null;
  for (const r of runs) {
    if (r.stop.reason === "lost" || r.stop.reason === "conflict") {
      if (best === null || r.stop.frame < best) best = r.stop.frame;
    }
  }
  return best;
}
