/**
 * LabSession's assisted tracking: one object through `lab_track`, several through one
 * `lab_track_many` call, the result summary, review navigation and the selection and
 * per-object settings, against a scripted backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAdapterForTests } from "../adapter";
import type { HostAdapter, Measurements, Opened, Snapshot, Track, TrackedBatch } from "../adapter/types";
import { prefs } from "../state/prefs.svelte";
import { LabSession } from "../state/store.svelte";
import type { BatchRun } from "../tracking/batch";
import { FRAME_HEADER_BYTES } from "../video/frameDecoder";

// ---------------------------------------------------------------------------
// Scripted backend
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

interface Call {
  cmd: string;
  args: Args;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFrameBuf(session: number, request: number, frame: number, w = 4, h = 4): ArrayBuffer {
  const buf = new ArrayBuffer(FRAME_HEADER_BYTES + w * h * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, session, true);
  dv.setUint32(4, request, true);
  dv.setUint32(8, frame, true);
  dv.setUint32(12, w, true);
  dv.setUint32(16, h, true);
  return buf;
}

/** Pixel-mode measurement answer: the analysis refresh after every applied state asks for it. */
function emptyMeasurements(args: Args): Measurements {
  return {
    length_unit: "px",
    options: { window: 11, position_sigma_px: null, scale_sigma_fraction: 0, time_sigma_fraction: 0, break_before: [] },
    tracks: (args.tracks as number[]).map((track) => ({ track, position_sigma_px: null, samples: [] })),
  };
}

function installBackend(handlers: Record<string, Handler> = {}) {
  const calls: Call[] = [];
  const invoke = vi.fn(async (cmd: string, args: Args) => {
    calls.push({ cmd, args });
    if (cmd === "lab_frame") {
      return makeFrameBuf(args.session as number, args.request as number, args.frame as number);
    }
    const h = handlers[cmd];
    if (h) return h(args);
    if (cmd === "lab_query" && (args.query as { type: string }).type === "measurements") {
      return emptyMeasurements(args);
    }
    throw `unexpected command ${cmd}`;
  });
  setAdapterForTests({
    isDesktop: true,
    invoke: invoke as unknown as HostAdapter["invoke"],
    window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
  });
  return {
    calls,
    commands: (name: string) => calls.filter((c) => c.cmd === name),
    framesRequested: () => calls.filter((c) => c.cmd === "lab_frame").map((c) => c.args.frame as number),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// ---------------------------------------------------------------------------
// Experiment: frames 5–59, Orange and Blue marked on frame 5, Green unmarked
// ---------------------------------------------------------------------------

function makeTrack(id: number, name: string, frames: number[] = [], automatic: number[] = []): Track {
  return {
    id,
    name,
    mass_kg: null,
    marks: frames.map((frame) => ({ frame, pixel: { x: 10 * id + frame, y: 100 } })),
    automatic: Object.fromEntries(automatic.map((f) => [String(f), 0.9])),
  };
}

function makeSnapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    session: 1,
    history: { revision: 0, dirty: false, can_undo: false, can_redo: false },
    filename: null,
    source: { name: "tutorial.mov", bytes: 1000, blake3: "0".repeat(64) },
    linked: true,
    clip: { start: 5, end: 59, stride: 1, t0_s: 0, capture_fps: null },
    calibration: null,
    tracks: [makeTrack(1, "Orange", [5]), makeTrack(2, "Blue", [5]), makeTrack(3, "Green")],
    ...over,
  };
}

function makeOpened(over: Partial<Snapshot> = {}): Opened {
  return {
    media: {
      width: 640,
      height: 480,
      timestamps: Array.from({ length: 64 }, (_, i) => ({ ticks: i * 1000, scale: 30000 })),
    },
    state: makeSnapshot(over),
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** The state after a run: tracked frames become automatic marks; the revision moves on if anything was added. */
function trackedState(added: Record<number, number[]>, base: Snapshot = makeSnapshot()): Snapshot {
  const any = Object.values(added).some((frames) => frames.length > 0);
  const revision = base.history.revision + (any ? 1 : 0);
  return {
    ...base,
    history: { revision, dirty: any, can_undo: any, can_redo: false },
    tracks: base.tracks.map((t) => {
      const frames = added[t.id] ?? [];
      return makeTrack(
        t.id,
        t.name,
        [...t.marks.map((m) => m.frame), ...frames].sort((a, b) => a - b),
        frames
      );
    }),
  };
}

interface Notice {
  kind: string;
  text: string;
}

/** An open session showing the full frame 5, ready to track. */
async function openReady(over: Partial<Snapshot> = {}): Promise<{ doc: LabSession; notices: Notice[] }> {
  const notices: Notice[] = [];
  const doc = new LabSession(makeOpened(over), false, (kind, text) => notices.push({ kind, text }));
  await doc.requestFrame(doc.currentFrame, "full");
  return { doc, notices };
}

function spyApply(doc: LabSession) {
  return vi.spyOn(doc as unknown as { applySnapshot(next: Snapshot): void }, "applySnapshot");
}

beforeEach(() => {
  prefs.tableGroup = "kinematics";
  prefs.autoAdvance = true;
});

afterEach(() => {
  setAdapterForTests(null);
});

// ---------------------------------------------------------------------------

describe("one object", () => {
  it("uses lab_track, not a batch, and summarizes the run", async () => {
    const state = trackedState({ 1: range(6, 59) });
    const backend = installBackend({
      lab_track: () => ({ state, run: { accepted: 54, stop: { reason: "complete" } } }),
    });
    const { doc, notices } = await openReady();
    expect(doc.currentFrame).toBe(5);
    expect(doc.trackingTargets).toEqual([1]);
    expect(doc.trackingConfig).toEqual({ radius: 7, search: 48, minimum: 0.6, endFrame: null });
    doc.setTrackingOverride(1, { search: 68 });

    expect(await doc.runTracking()).toBe(true);
    expect(backend.commands("lab_track_many")).toHaveLength(0);
    const [call] = backend.commands("lab_track");
    expect(call!.args).toEqual({
      session: 1,
      revision: 0,
      display: 1,
      options: { track: 1, start: 5, end: 59, radius: 7, search: 68, minimum: 0.6 },
    });
    expect(doc.lastTrackingBatch).toEqual({
      id: 1,
      startFrame: 5,
      tracks: [1],
      runs: [{ track: 1, accepted: 54, stop: { reason: "complete" } }],
      batch: false,
      revision: 1,
    });
    expect(notices.at(-1)).toEqual({ kind: "success", text: "Auto-tracked 54 frames." });
    // Shows the last tracked frame for review
    expect(doc.currentFrame).toBe(59);
    expect(doc.snapshot.history.revision).toBe(1);
    expect(doc.tutorialActivity.ranMultiTrack).toBe(false);
  });

  it("tracks only the selected objects that can start here", async () => {
    const backend = installBackend({
      lab_track: () => ({ state: trackedState({ 1: [6, 7] }), run: { accepted: 2, stop: { reason: "complete" } } }),
    });
    const { doc } = await openReady();
    // Green has no mark on frame 5, so only Orange runs (alone, through lab_track)
    doc.setTrackingSelected(3, true);
    expect(doc.trackingSelectionIds).toEqual([1, 3]);
    expect(doc.trackingTargets).toEqual([1]);
    await doc.runTracking();
    expect(backend.commands("lab_track")).toHaveLength(1);
    expect(backend.commands("lab_track_many")).toHaveLength(0);
  });
});

describe("several objects in one pass", () => {
  it("makes exactly one lab_track_many call and applies its state once", async () => {
    const d = deferred<TrackedBatch>();
    const backend = installBackend({ lab_track_many: () => d.promise });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.setTrackingOverride(2, { search: 68, endFrame: 40 });
    expect(doc.trackingTargets).toEqual([1, 2]);
    const apply = spyApply(doc);
    const queriesBefore = backend.commands("lab_query").length;

    const running = doc.runTracking();
    await flush();
    // While the pass runs: both objects show as running and marking is blocked
    expect(doc.trackingActive).toBe(true);
    expect(doc.trackingRunIds).toEqual([1, 2]);
    expect(doc.canMarkCurrentFrame).toBe(false);
    expect(doc.lastTrackingBatch).toBeNull();

    const calls = backend.commands("lab_track_many");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual({
      session: 1,
      revision: 0,
      display: doc.displayedRequestId,
      options: [
        { track: 1, start: 5, end: 59, radius: 7, search: 48, minimum: 0.6 },
        { track: 2, start: 5, end: 40, radius: 7, search: 68, minimum: 0.6 },
      ],
    });
    expect(backend.commands("lab_track")).toHaveLength(0);

    // Tutorial: Orange with search 48 is lost at the bounce; Blue (search 68) completes
    const state = trackedState({ 1: range(6, 38), 2: range(6, 40) });
    const runs: BatchRun[] = [
      { track: 1, accepted: 33, stop: { reason: "lost", frame: 39, score: 0 } },
      { track: 2, accepted: 35, stop: { reason: "complete" } },
    ];
    d.resolve({ state, runs });
    expect(await running).toBe(true);
    await flush();

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(state);
    // One state applied → one analysis refresh
    expect(backend.commands("lab_query").length - queriesBefore).toBe(1);
    expect(doc.snapshot.history.revision).toBe(1);
    expect(doc.trackingActive).toBe(false);
    expect(doc.trackingRunIds).toEqual([]);
    expect(doc.lastTrackingBatch).toEqual({
      id: 1,
      startFrame: 5,
      tracks: [1, 2],
      runs,
      batch: true,
      revision: 1,
    });
    expect(doc.tutorialActivity.ranMultiTrack).toBe(true);
    expect(notices.at(-1)).toEqual({ kind: "warning", text: "Added 68 points for 2 objects. 1 needs review." });
    // Opens the frame that needs review
    expect(doc.currentFrame).toBe(39);
    expect(backend.framesRequested().at(-1)).toBe(39);
  });

  it("starts on the current frame with the current revision and display", async () => {
    const backend = installBackend({
      lab_track_many: () => ({ state: makeSnapshot(), runs: [] }),
    });
    const { doc } = await openReady();
    // Another edit added marks on frame 12 (revision 1)
    doc.snapshot = trackedState({ 1: [12], 2: [12] });
    doc.setTrackingSelected(2, true);
    await doc.requestFrame(12, "full");
    await doc.runTracking();
    const args = backend.commands("lab_track_many")[0]!.args;
    expect(args.revision).toBe(1);
    expect(args.display).toBe(2);
    expect((args.options as { start: number }[]).map((o) => o.start)).toEqual([12, 12]);
  });

  it("opens the earliest converged frame", async () => {
    installBackend({
      lab_track_many: () => ({
        state: trackedState({}),
        runs: [
          { track: 1, accepted: 0, stop: { reason: "conflict", frame: 6 } },
          { track: 2, accepted: 0, stop: { reason: "conflict", frame: 6 } },
        ],
      }),
    });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    expect(await doc.runTracking()).toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "warning", text: "Added 0 points for 2 objects. 2 need review." });
    expect(doc.currentFrame).toBe(6);
    expect(doc.lastTrackingBatch?.runs.map((r) => r.stop.reason)).toEqual(["conflict", "conflict"]);
  });

  it("shows the furthest tracked frame when everything completed", async () => {
    installBackend({
      lab_track_many: () => ({
        state: trackedState({ 1: range(6, 59), 2: range(6, 40) }),
        runs: [
          { track: 1, accepted: 54, stop: { reason: "complete" } },
          { track: 2, accepted: 35, stop: { reason: "complete" } },
        ],
      }),
    });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.setTrackingOverride(2, { endFrame: 40 });
    expect(await doc.runTracking()).toBe(true);
    expect(notices.at(-1)).toEqual({
      kind: "success",
      text: "Added 89 points for 2 objects. ⌘Z undoes the whole run.",
    });
    expect(doc.currentFrame).toBe(59);
  });

  it("reports a cancelled pass without moving", async () => {
    const d = deferred<TrackedBatch>();
    const backend = installBackend({ lab_track_many: () => d.promise });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    const running = doc.runTracking();
    await flush();

    // Cancelling requests the current frame, which stops the native pass
    const framesBefore = backend.framesRequested().length;
    doc.cancelAutoTrack();
    expect(backend.framesRequested().slice(framesBefore)).toEqual([5]);

    d.resolve({
      state: makeSnapshot(),
      runs: [
        { track: 1, accepted: 0, stop: { reason: "cancelled" } },
        { track: 2, accepted: 0, stop: { reason: "cancelled" } },
      ],
    });
    expect(await running).toBe(false);
    await flush();
    expect(notices.at(-1)).toEqual({ kind: "info", text: "Tracking cancelled. No points were added." });
    expect(doc.currentFrame).toBe(5);
    // No extra frame was requested after the cancelled result
    expect(backend.framesRequested().slice(framesBefore)).toEqual([5]);
    expect(doc.tutorialActivity.ranMultiTrack).toBe(false);
    expect(doc.lastTrackingBatch?.runs.every((r) => r.stop.reason === "cancelled")).toBe(true);
    expect(doc.snapshot.history.revision).toBe(0);
    expect(doc.trackingActive).toBe(false);
  });

  it("does nothing when cancel is pressed with no pass running", async () => {
    const backend = installBackend();
    const { doc } = await openReady();
    const before = backend.framesRequested().length;
    doc.cancelAutoTrack();
    expect(backend.framesRequested()).toHaveLength(before);
  });

  it("explains a frame change before tracking started without throwing", async () => {
    const backend = installBackend({
      lab_track_many: () => {
        throw "stale_frame";
      },
    });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    const before = backend.framesRequested().length;
    await expect(doc.runTracking()).resolves.toBe(false);
    expect(notices.at(-1)).toEqual({
      kind: "warning",
      text: "The frame changed before tracking started. Nothing was added.",
    });
    expect(doc.trackingActive).toBe(false);
    expect(doc.trackingRunIds).toEqual([]);
    expect(doc.lastTrackingBatch).toBeNull();
    // The exact frame is loaded again so the student can retry
    expect(backend.framesRequested().slice(before)).toEqual([5]);
  });

  it("refreshes the state after a revision conflict", async () => {
    const fresh = trackedState({ 1: [6] });
    const backend = installBackend({
      lab_track_many: () => {
        throw "stale_revision";
      },
      lab_state: () => fresh,
    });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    await expect(doc.runTracking()).resolves.toBe(false);
    await flush();
    expect(backend.commands("lab_state")).toHaveLength(1);
    expect(doc.snapshot.history.revision).toBe(1);
    expect(notices.at(-1)?.kind).toBe("warning");
  });

  it("reports other failures as errors", async () => {
    installBackend({
      lab_track_many: () => {
        throw "decoder failed";
      },
    });
    const { doc, notices } = await openReady();
    doc.setTrackingSelected(2, true);
    await expect(doc.runTracking()).resolves.toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "error", text: "Decoder failed" });
  });

  it("accepts sixteen objects and rejects more", async () => {
    const tracks = range(1, 17).map((id) => makeTrack(id, `Object ${id}`, [5]));
    const backend = installBackend({
      lab_track_many: (args) => ({
        state: makeSnapshot({ tracks }),
        runs: (args.options as { track: number }[]).map((o) => ({
          track: o.track,
          accepted: 0,
          stop: { reason: "complete" },
        })),
      }),
    });
    const { doc, notices } = await openReady({ tracks });

    expect(await doc.runAutoTrackMany(range(1, 17))).toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "warning", text: "Track at most 16 objects at once." });
    expect(backend.commands("lab_track_many")).toHaveLength(0);

    await doc.runAutoTrackMany(range(1, 16));
    expect(backend.commands("lab_track_many")).toHaveLength(1);
    expect(backend.commands("lab_track_many")[0]!.args.options as unknown[]).toHaveLength(16);
  });

  it("ignores duplicates and objects that no longer exist", async () => {
    const backend = installBackend({
      lab_track_many: () => ({ state: makeSnapshot(), runs: [] }),
    });
    const { doc } = await openReady();
    await doc.runAutoTrackMany([2, 1, 2, 99]);
    const options = backend.commands("lab_track_many")[0]!.args.options as { track: number }[];
    expect(options.map((o) => o.track)).toEqual([2, 1]);
    expect(await doc.runAutoTrackMany([98, 99])).toBe(false);
    expect(backend.commands("lab_track_many")).toHaveLength(1);
  });

  it("names the objects that still need a starting mark", async () => {
    const backend = installBackend();
    const { doc, notices } = await openReady({
      tracks: [makeTrack(1, "Orange", [5]), makeTrack(2, "Blue", [5]), makeTrack(3, "Green"), makeTrack(4, "Red")],
    });
    expect(await doc.runAutoTrackMany([1, 3])).toBe(false);
    expect(notices.at(-1)).toEqual({
      kind: "warning",
      text: "Green needs a starting mark on frame 5 (and a later end frame).",
    });
    expect(await doc.runAutoTrackMany([1, 3, 4])).toBe(false);
    expect(notices.at(-1)?.text).toBe("Green, Red need a starting mark on frame 5 (and a later end frame).");
    expect(backend.commands("lab_track_many")).toHaveLength(0);
  });

  it("needs the exact full frame on screen", async () => {
    const backend = installBackend();
    const notices: Notice[] = [];
    const doc = new LabSession(makeOpened(), false, (kind, text) => notices.push({ kind, text }));
    expect(doc.canMarkCurrentFrame).toBe(false);
    expect(await doc.runAutoTrackMany([1, 2])).toBe(false);
    expect(notices.at(-1)?.text).toContain("full-resolution frame");
    expect(backend.commands("lab_track_many")).toHaveLength(0);
  });
});

describe("when nothing can be tracked", () => {
  it("asks for a starting mark", async () => {
    const backend = installBackend();
    const { doc, notices } = await openReady();
    doc.setActiveTrack(3);
    expect(doc.trackingSelectionIds).toEqual([3]);
    expect(doc.trackingTargets).toEqual([]);
    expect(await doc.runTracking()).toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "warning", text: "Place a starting mark on the current frame first." });
    expect(backend.commands("lab_track")).toHaveLength(0);
    expect(backend.commands("lab_track_many")).toHaveLength(0);
  });

  it("says when the end frame leaves no room", async () => {
    const backend = installBackend();
    const { doc, notices } = await openReady({
      tracks: [makeTrack(1, "Orange", [59]), makeTrack(2, "Blue", [5])],
    });
    expect(doc.currentFrame).toBe(59);
    expect(await doc.runTracking()).toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "warning", text: "No frames left to track before the end frame." });

    // An end frame at or before the current frame for one object removes it from the run
    await doc.requestFrame(5, "full");
    doc.setActiveTrack(2);
    doc.setTrackingOverride(2, { endFrame: 5 });
    expect(doc.trackingTargets).toEqual([]);
    expect(await doc.runTracking()).toBe(false);
    expect(notices.at(-1)?.text).toBe("No frames left to track before the end frame.");
    expect(backend.commands("lab_track")).toHaveLength(0);
  });
});

describe("review", () => {
  it("makes the object active and opens the frame", async () => {
    const backend = installBackend();
    const { doc } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.reviewTrackingStop(2, 39);
    expect(doc.activeTrackId).toBe(2);
    expect(doc.currentFrame).toBe(39);
    expect(backend.framesRequested().at(-1)).toBe(39);
    expect(doc.tutorialActivity.reviewedTrackingIssue).toBe(true);
    // The batch selection is kept so the student can re-mark and run both again
    expect(doc.trackingSelectionIds).toEqual([1, 2]);
    await flush();
    // Clicking now places a mark for the reviewed object on the exact frame
    expect(doc.canMarkCurrentFrame).toBe(true);
  });

  it("moves a single-object selection to the reviewed object", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.reviewTrackingStop(2, 20);
    expect(doc.trackingSelectionIds).toEqual([2]);
  });

  it("still opens the frame for an object that was deleted", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.reviewTrackingStop(42, 20);
    expect(doc.activeTrackId).toBe(1);
    expect(doc.currentFrame).toBe(20);
  });

  it("clears the result when dismissed", async () => {
    installBackend({
      lab_track: () => ({ state: trackedState({ 1: [6] }), run: { accepted: 1, stop: { reason: "complete" } } }),
    });
    const { doc } = await openReady();
    await doc.runTracking();
    expect(doc.lastTrackingBatch).not.toBeNull();
    doc.dismissTrackingResult();
    expect(doc.lastTrackingBatch).toBeNull();
  });

  it("numbers runs so views can tell them apart", async () => {
    installBackend({
      lab_track: (args) => ({
        state: makeSnapshot({ history: { revision: args.revision as number, dirty: false, can_undo: false, can_redo: false } }),
        run: { accepted: 0, stop: { reason: "existing", frame: 6 } },
      }),
    });
    const { doc } = await openReady();
    await doc.runTracking();
    const first = doc.lastTrackingBatch!.id;
    await doc.requestFrame(5, "full");
    await doc.runTracking();
    expect(doc.lastTrackingBatch!.id).toBe(first + 1);
  });
});

describe("selection", () => {
  it("follows the active object while it has at most one entry", async () => {
    installBackend();
    const { doc } = await openReady();
    expect(doc.trackingSelection).toEqual([1]);
    doc.setActiveTrack(2);
    expect(doc.trackingSelection).toEqual([2]);

    doc.setTrackingSelected(3, true);
    expect(doc.trackingSelectionIds).toEqual([2, 3]);
    // With two objects chosen, switching the active object keeps the choice
    doc.setActiveTrack(1);
    expect(doc.trackingSelectionIds).toEqual([2, 3]);

    doc.setTrackingSelected(2, false);
    expect(doc.trackingSelectionIds).toEqual([3]);
    doc.setActiveTrack(2);
    expect(doc.trackingSelectionIds).toEqual([2]);
  });

  it("falls back to the active object when nothing is selected", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.setTrackingSelected(1, false);
    expect(doc.trackingSelection).toEqual([]);
    expect(doc.trackingSelectionIds).toEqual([1]);
    expect(doc.trackingTargets).toEqual([1]);
  });

  it("does not add an object twice", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.setTrackingSelected(2, true);
    expect(doc.trackingSelectionIds).toEqual([1, 2]);
  });

  it("drops deleted objects from the selection and their settings", async () => {
    let next = makeSnapshot();
    installBackend({ lab_edit: () => next });
    const { doc } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.setTrackingSelected(3, true);
    doc.setTrackingOverride(2, { search: 68 });
    doc.setTrackingOverride(3, { radius: 9 });

    next = {
      ...makeSnapshot(),
      history: { revision: 1, dirty: true, can_undo: true, can_redo: false },
      tracks: [makeTrack(1, "Orange", [5]), makeTrack(3, "Green")],
    };
    expect(await doc.deleteTrack(2)).toBe(true);
    expect(doc.trackingSelection).toEqual([1, 3]);
    expect(doc.trackingOverrides).toEqual({ 3: { radius: 9 } });

    next = {
      ...makeSnapshot(),
      history: { revision: 2, dirty: true, can_undo: true, can_redo: false },
      tracks: [makeTrack(1, "Orange", [5])],
    };
    expect(await doc.deleteTrack(3)).toBe(true);
    expect(doc.trackingSelection).toEqual([1]);
    expect(doc.trackingOverrides).toEqual({});
  });

  it("moves to the remaining object when the selected active object is deleted", async () => {
    let next = makeSnapshot();
    installBackend({ lab_edit: () => next });
    const { doc } = await openReady();
    doc.setActiveTrack(2);
    expect(doc.trackingSelection).toEqual([2]);
    next = {
      ...makeSnapshot(),
      history: { revision: 1, dirty: true, can_undo: true, can_redo: false },
      tracks: [makeTrack(1, "Orange", [5]), makeTrack(3, "Green")],
    };
    await doc.deleteTrack(2);
    expect(doc.activeTrackId).toBe(1);
    expect(doc.trackingSelection).toEqual([1]);
  });

  it("selects a newly added object in the single-object workflow", async () => {
    installBackend({
      lab_edit: (args) => {
        const edit = args.edit as { id: number; name: string };
        const snap = makeSnapshot();
        return {
          ...snap,
          history: { revision: 1, dirty: true, can_undo: true, can_redo: false },
          tracks: [...snap.tracks, makeTrack(edit.id, edit.name)],
        };
      },
    });
    const { doc } = await openReady();
    expect(await doc.addTrack("Purple", null)).toBe(true);
    expect(doc.activeTrackId).toBe(4);
    expect(doc.trackingSelectionIds).toEqual([4]);
  });
});

describe("per-object settings", () => {
  it("merges patches and clears fields set to undefined", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.setTrackingOverride(2, { search: 68 });
    doc.setTrackingOverride(2, { radius: 9 });
    expect(doc.trackingOverrides).toEqual({ 2: { search: 68, radius: 9 } });

    doc.setTrackingOverride(2, { search: undefined });
    expect(doc.trackingOverrides).toEqual({ 2: { radius: 9 } });

    // Removing the last field removes the object's entry entirely
    doc.setTrackingOverride(2, { radius: undefined });
    expect(doc.trackingOverrides).toEqual({});
    expect(2 in doc.trackingOverrides).toBe(false);
  });

  it("keeps an explicit clip-end override and clears everything with null", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.trackingConfig = { ...doc.trackingConfig, endFrame: 30 };
    doc.setTrackingOverride(1, { endFrame: null, minimum: 0.4 });
    expect(doc.trackingOverrides).toEqual({ 1: { endFrame: null, minimum: 0.4 } });
    expect(doc.trackingEndFor(1)).toBe(59);
    expect(doc.trackingEndFor(2)).toBe(30);

    doc.setTrackingOverride(1, null);
    expect(doc.trackingOverrides).toEqual({});
    expect(doc.trackingEndFor(1)).toBe(30);
  });

  it("keeps other objects' settings when one is changed", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.setTrackingOverride(1, { radius: 5 });
    doc.setTrackingOverride(2, { radius: 12 });
    doc.setTrackingOverride(1, null);
    expect(doc.trackingOverrides).toEqual({ 2: { radius: 12 } });
  });

  it("clamps an object's end to the clip", async () => {
    installBackend();
    const { doc } = await openReady();
    doc.setTrackingOverride(2, { endFrame: 120 });
    expect(doc.trackingEndFor(2)).toBe(59);
    expect(doc.trackingEndFor(1)).toBe(59);
  });
});

describe("after a run (review findings)", () => {
  it("makes the object that needs review active before opening its frame", async () => {
    installBackend({
      lab_track_many: () => ({
        state: trackedState({ 1: range(6, 59), 2: range(6, 29) }),
        runs: [
          { track: 1, accepted: 54, stop: { reason: "complete" } },
          { track: 2, accepted: 24, stop: { reason: "lost", frame: 30, score: 0.2 } },
        ],
      }),
    });
    const { doc } = await openReady();
    doc.setTrackingSelected(2, true);
    expect(doc.activeTrackId).toBe(1);
    await doc.runTracking();
    // A click on the video now marks Blue, the object that was lost, not Orange
    expect(doc.activeTrackId).toBe(2);
    expect(doc.currentFrame).toBe(30);
    // The selection for the next run is unchanged
    expect(doc.trackingSelectionIds).toEqual([1, 2]);
  });

  it("makes a lost single object active even when it was not the active one", async () => {
    installBackend({
      lab_track: (args) => {
        const track = (args.options as { track: number }).track;
        return { state: trackedState({ [track]: range(6, 15) }), run: { accepted: 10, stop: { reason: "lost", frame: 16, score: 0.3 } } };
      },
    });
    const { doc } = await openReady();
    doc.setTrackingSelected(2, true);
    doc.setTrackingSelected(1, false);
    expect(doc.trackingSelectionIds).toEqual([2]);
    expect(doc.activeTrackId).toBe(1);
    await doc.runTracking();
    expect(doc.activeTrackId).toBe(2);
    expect(doc.currentFrame).toBe(16);
  });

  it("never offers ⌘Z when a pass added nothing", async () => {
    const base = makeSnapshot({ history: { revision: 3, dirty: true, can_undo: true, can_redo: false } });
    installBackend({
      lab_track_many: () => ({
        state: base,
        runs: [
          { track: 1, accepted: 0, stop: { reason: "existing", frame: 6 } },
          { track: 2, accepted: 0, stop: { reason: "existing", frame: 6 } },
        ],
      }),
    });
    const { doc, notices } = await openReady({ history: base.history });
    doc.setTrackingSelected(2, true);
    expect(await doc.runTracking()).toBe(false);
    expect(notices.at(-1)).toEqual({ kind: "info", text: "No points added. Each object stopped at an existing mark." });
    expect(notices.some((n) => n.text.includes("⌘Z"))).toBe(false);
    expect(doc.snapshot.history.revision).toBe(3);
  });

  it("refreshes the measurement view for a newly added object", async () => {
    const backend = installBackend({
      lab_edit: (args) => {
        const edit = args.edit as { id: number; name: string };
        const snap = makeSnapshot();
        return {
          ...snap,
          history: { revision: 1, dirty: true, can_undo: true, can_redo: false },
          tracks: [...snap.tracks, makeTrack(edit.id, edit.name)],
        };
      },
    });
    const { doc } = await openReady();
    // Uncalibrated: the measurement view is always in use
    doc.setAnalysisScope("compare");
    await flush();
    expect(await doc.addTrack("Purple", null)).toBe(true);
    await flush();
    const measureQueries = backend
      .commands("lab_query")
      .filter((c) => (c.args.query as { type: string }).type === "measurements");
    expect(measureQueries.at(-1)!.args.tracks).toContain(4);
    expect(doc.measurementsCurrent).toBe(true);
  });
});
