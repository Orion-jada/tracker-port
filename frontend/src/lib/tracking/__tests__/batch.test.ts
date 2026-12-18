import { describe, expect, it } from "vitest";
import type { Clip, Track } from "../../adapter/types";
import {
  buildTrackingOptions,
  conflictPartners,
  describeStop,
  firstReviewFrame,
  hasOverride,
  MAX_BATCH_TRACKS,
  resolvedEnd,
  resolvedSettings,
  seedInfo,
  totalAccepted,
  wasCancelled,
  type BatchRun,
  type SharedTrackingSettings,
  type TrackingOverride,
} from "../batch";

const CLIP: Clip = { start: 5, end: 59, stride: 1, t0_s: 0, capture_fps: null };

/** A track with manual marks and automatic marks (frame → match score). */
function track(id: number, manual: number[], automatic: Record<number, number> = {}): Track {
  const frames = [...manual, ...Object.keys(automatic).map(Number)].sort((a, b) => a - b);
  return {
    id,
    name: `Object ${id}`,
    mass_kg: null,
    marks: frames.map((frame) => ({ frame, pixel: { x: 100 + frame, y: 200 } })),
    automatic: Object.fromEntries(Object.entries(automatic).map(([f, s]) => [String(f), s])),
  };
}

const SHARED: SharedTrackingSettings = { radius: 7, search: 48, minimum: 0.6, endFrame: null };

const NAMES: Record<number, string> = { 1: "Orange", 2: "Blue", 3: "Green", 4: "Red" };
const nameOf = (id: number) => NAMES[id] ?? `Object ${id}`;

describe("seedInfo", () => {
  const t = track(1, [5, 6, 11, 12, 30], { 10: 0.93, 20: 0.88, 21: 0.91, 31: 0.95 });

  it("is ready on a marked frame with room to continue", () => {
    expect(seedInfo(t, 5, CLIP, 59).status).toBe("ready");
    expect(seedInfo(t, 10, CLIP, 59).status).toBe("ready");
  });

  it("needs a mark on an unmarked frame", () => {
    expect(seedInfo(t, 7, CLIP, 59)).toEqual({ status: "needs-mark", twoMarkStart: false });
  });

  it("has no room outside the clip, without a track, or at the end", () => {
    expect(seedInfo(undefined, 5, CLIP, 59).status).toBe("no-room");
    expect(seedInfo(t, 4, CLIP, 59).status).toBe("no-room");
    expect(seedInfo(t, 60, CLIP, 59).status).toBe("no-room");
    // The end frame is the start frame or before it
    expect(seedInfo(t, 30, CLIP, 30).status).toBe("no-room");
    expect(seedInfo(t, 30, CLIP, 20).status).toBe("no-room");
    // One step of room is enough
    expect(seedInfo(t, 30, CLIP, 31).status).toBe("ready");
  });

  it("respects the stride: off-grid frames and a last step past the end have no room", () => {
    const strided: Clip = { start: 0, end: 59, stride: 2, t0_s: 0, capture_fps: null };
    const s = track(1, [56, 57, 58]);
    expect(seedInfo(s, 57, strided, 59).status).toBe("no-room");
    // 58 is the last included frame: the next step (60) is past the clip end
    expect(seedInfo(s, 58, strided, 59).status).toBe("no-room");
    expect(seedInfo(s, 56, strided, 59).status).toBe("ready");
    // An end frame between steps leaves nothing to track either
    expect(seedInfo(s, 56, strided, 57).status).toBe("no-room");
  });

  it("reports a two-mark start only when this and the previous step are manual marks", () => {
    // 5 is the clip start: no previous step
    expect(seedInfo(t, 5, CLIP, 59).twoMarkStart).toBe(false);
    // 6 and 5 are manual
    expect(seedInfo(t, 6, CLIP, 59).twoMarkStart).toBe(true);
    expect(seedInfo(t, 12, CLIP, 59).twoMarkStart).toBe(true);
    // 11 is manual but 10 was tracked automatically
    expect(seedInfo(t, 11, CLIP, 59).twoMarkStart).toBe(false);
    // 31 was tracked automatically, 30 is manual
    expect(seedInfo(t, 31, CLIP, 59).twoMarkStart).toBe(false);
    // Both automatic
    expect(seedInfo(t, 21, CLIP, 59).twoMarkStart).toBe(false);
    // No previous mark at all
    expect(seedInfo(t, 30, CLIP, 59).twoMarkStart).toBe(false);
  });

  it("treats a zero match score as an automatic mark", () => {
    const z = track(1, [5], { 6: 0 });
    expect(seedInfo(z, 6, CLIP, 59)).toEqual({ status: "ready", twoMarkStart: false });
  });

  it("uses the previous clip step with a stride", () => {
    const strided: Clip = { start: 5, end: 59, stride: 2, t0_s: 0, capture_fps: null };
    expect(seedInfo(track(1, [7, 9]), 9, strided, 59).twoMarkStart).toBe(true);
    // A mark on 8 is not the previous step of 9
    expect(seedInfo(track(1, [8, 9]), 9, strided, 59).twoMarkStart).toBe(false);
  });
});

describe("settings per object", () => {
  it("knows when an object has its own values", () => {
    expect(hasOverride(undefined)).toBe(false);
    expect(hasOverride({})).toBe(false);
    expect(hasOverride({ radius: undefined })).toBe(false);
    expect(hasOverride({ radius: 9 })).toBe(true);
    // "Clip end" explicitly chosen for one object is an override too
    expect(hasOverride({ endFrame: null })).toBe(true);
  });

  it("ends at the clip end by default and never past it", () => {
    expect(resolvedEnd(SHARED, undefined, CLIP)).toBe(59);
    expect(resolvedEnd({ ...SHARED, endFrame: 30 }, undefined, CLIP)).toBe(30);
    expect(resolvedEnd({ ...SHARED, endFrame: 30 }, { endFrame: 40 }, CLIP)).toBe(40);
    // An explicit null override means the clip end, whatever the shared end is
    expect(resolvedEnd({ ...SHARED, endFrame: 30 }, { endFrame: null }, CLIP)).toBe(59);
    // An absent override field follows the shared setting
    expect(resolvedEnd({ ...SHARED, endFrame: 30 }, { radius: 9 }, CLIP)).toBe(30);
    expect(resolvedEnd({ ...SHARED, endFrame: 99 }, undefined, CLIP)).toBe(59);
  });

  it("clamps to the ranges Rust accepts", () => {
    expect(resolvedSettings({ ...SHARED, radius: 1.4, search: 500, minimum: 1.5 }, undefined, CLIP)).toEqual({
      radius: 2,
      search: 128,
      minimum: 1,
      end: 59,
    });
    expect(resolvedSettings(SHARED, { radius: 99, search: 1, minimum: 0 }, CLIP)).toEqual({
      radius: 48,
      search: 2,
      minimum: 0.01,
      end: 59,
    });
    // Pixel sizes are whole numbers
    expect(resolvedSettings({ ...SHARED, radius: 7.6, search: 47.5 }, undefined, CLIP)).toMatchObject({
      radius: 8,
      search: 48,
    });
  });
});

describe("buildTrackingOptions", () => {
  const overrides: Record<number, TrackingOverride> = {
    2: { search: 68, endFrame: 40 },
    3: { radius: 100, minimum: 0 },
  };

  it("builds one option per object in request order, merging overrides", () => {
    expect(buildTrackingOptions([1, 2, 3], 5, SHARED, overrides, CLIP)).toEqual([
      { track: 1, start: 5, end: 59, radius: 7, search: 48, minimum: 0.6 },
      { track: 2, start: 5, end: 40, radius: 7, search: 68, minimum: 0.6 },
      { track: 3, start: 5, end: 59, radius: 48, search: 48, minimum: 0.01 },
    ]);
    expect(buildTrackingOptions([3, 1], 12, SHARED, overrides, CLIP).map((o) => [o.track, o.start])).toEqual([
      [3, 12],
      [1, 12],
    ]);
  });

  it("sends only the fields of the wire format", () => {
    const [opt] = buildTrackingOptions([2], 5, { ...SHARED, endFrame: 50 }, overrides, CLIP);
    expect(Object.keys(opt!).sort()).toEqual(["end", "minimum", "radius", "search", "start", "track"]);
  });

  it("uses the shared end when an object has none", () => {
    const opts = buildTrackingOptions([1, 2], 5, { ...SHARED, endFrame: 30 }, overrides, CLIP);
    expect(opts.map((o) => o.end)).toEqual([30, 40]);
  });

  it("allows up to sixteen objects in one batch", () => {
    expect(MAX_BATCH_TRACKS).toBe(16);
  });
});

function run(trackId: number, accepted: number, stop: BatchRun["stop"]): BatchRun {
  return { track: trackId, accepted, stop };
}

describe("describeStop", () => {
  it("complete", () => {
    const r = run(1, 54, { reason: "complete" });
    expect(describeStop(r, [r], nameOf)).toEqual({
      tone: "ok",
      title: "Complete",
      detail: "Tracked through the last frame.",
      frame: null,
      needsReview: false,
    });
  });

  it("cancelled", () => {
    const r = run(1, 0, { reason: "cancelled" });
    const d = describeStop(r, [r], nameOf);
    expect(d.tone).toBe("muted");
    expect(d.title).toBe("Cancelled");
    expect(d.detail).toContain("No points were added");
    expect(d.frame).toBeNull();
    expect(d.needsReview).toBe(false);
  });

  it("existing mark", () => {
    const r = run(1, 12, { reason: "existing", frame: 30 });
    const d = describeStop(r, [r], nameOf);
    expect(d).toMatchObject({ tone: "info", title: "Reached a mark at frame 30", frame: 30, needsReview: false });
    expect(d.detail).toContain("left unchanged");
  });

  it("lost, with the best match as a percentage", () => {
    // Tutorial: Orange with search 48 loses the ball at the bounce
    const r = run(1, 33, { reason: "lost", frame: 39, score: 0 });
    const d = describeStop(r, [r], nameOf);
    expect(d).toMatchObject({ tone: "warn", title: "Lost at frame 39", frame: 39, needsReview: true });
    expect(d.detail).toContain("best 0%");
    expect(d.detail).toContain("Mark the object on this frame");
    expect(describeStop(run(1, 3, { reason: "lost", frame: 9, score: 0.456 }), [], nameOf).detail).toContain(
      "best 46%"
    );
  });

  it("conflict names the partner that converged on the same frame", () => {
    // Tutorial: a second object seeded 0.36 px from the orange ball
    const orange = run(1, 0, { reason: "conflict", frame: 6 });
    const blue = run(2, 0, { reason: "conflict", frame: 6 });
    const green = run(3, 10, { reason: "conflict", frame: 16 });
    const red = run(4, 54, { reason: "complete" });
    const runs = [orange, blue, green, red];
    const d = describeStop(orange, runs, nameOf);
    expect(d).toMatchObject({ tone: "err", title: "Converged at frame 6", frame: 6, needsReview: true });
    expect(d.detail).toBe(
      "Both trackers found the same spot with Blue within one pixel. Check which object each mark belongs to."
    );
    expect(describeStop(blue, runs, nameOf).detail).toContain("with Orange within");
  });

  it("conflict lists several partners, or says another object when none is in the batch", () => {
    const runs = [
      run(1, 4, { reason: "conflict", frame: 9 }),
      run(2, 4, { reason: "conflict", frame: 9 }),
      run(3, 4, { reason: "conflict", frame: 9 }),
    ];
    expect(describeStop(runs[0]!, runs, nameOf).detail).toContain("with Blue and Green within");
    const alone = run(1, 2, { reason: "conflict", frame: 7 });
    expect(describeStop(alone, [alone], nameOf).detail).toContain("with another object within");
  });

  it("never calls a result an error or an accuracy", () => {
    const stops: BatchRun["stop"][] = [
      { reason: "complete" },
      { reason: "cancelled" },
      { reason: "existing", frame: 3 },
      { reason: "lost", frame: 3, score: 0.2 },
      { reason: "conflict", frame: 3 },
    ];
    for (const stop of stops) {
      const d = describeStop(run(1, 0, stop), [], nameOf);
      expect(`${d.title} ${d.detail}`).not.toMatch(/\berror|accura/i);
    }
  });
});

describe("batch results", () => {
  it("finds conflict partners on the same frame only", () => {
    const runs = [
      run(1, 0, { reason: "conflict", frame: 6 }),
      run(2, 0, { reason: "conflict", frame: 6 }),
      run(3, 0, { reason: "conflict", frame: 8 }),
      run(4, 0, { reason: "lost", frame: 6, score: 0.1 }),
    ];
    expect(conflictPartners(runs, runs[0]!)).toEqual([2]);
    expect(conflictPartners(runs, runs[2]!)).toEqual([]);
    expect(conflictPartners(runs, runs[3]!)).toEqual([]);
  });

  it("adds up accepted points", () => {
    expect(
      totalAccepted([run(1, 33, { reason: "lost", frame: 39, score: 0 }), run(2, 33, { reason: "lost", frame: 39, score: 0 })])
    ).toBe(66);
    expect(totalAccepted([])).toBe(0);
  });

  it("recognizes a cancelled batch", () => {
    expect(wasCancelled([run(1, 0, { reason: "cancelled" }), run(2, 0, { reason: "cancelled" })])).toBe(true);
    expect(wasCancelled([run(1, 0, { reason: "cancelled" }), run(2, 4, { reason: "complete" })])).toBe(false);
    // Converging on the first step also adds nothing, but it was not cancelled
    expect(wasCancelled([run(1, 0, { reason: "conflict", frame: 6 }), run(2, 0, { reason: "conflict", frame: 6 })])).toBe(
      false
    );
    expect(wasCancelled([])).toBe(false);
  });

  it("picks the earliest lost or converged frame to review", () => {
    expect(
      firstReviewFrame([
        run(1, 54, { reason: "complete" }),
        run(2, 33, { reason: "lost", frame: 39, score: 0 }),
        run(3, 6, { reason: "conflict", frame: 12 }),
        // An existing mark is not a problem to review
        run(4, 0, { reason: "existing", frame: 6 }),
      ])
    ).toBe(12);
    expect(firstReviewFrame([run(1, 54, { reason: "complete" }), run(2, 1, { reason: "existing", frame: 7 })])).toBeNull();
    expect(firstReviewFrame([])).toBeNull();
  });
});
