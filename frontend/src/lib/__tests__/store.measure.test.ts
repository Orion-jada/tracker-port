/**
 * LabSession's measurement view: request options, duplicate and stale-response
 * handling, debouncing, pixel mode and export, against a scripted backend that answers
 * with real engine output.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAdapterForTests } from "../adapter";
import type { HostAdapter, Measurements, Opened, Snapshot, Track } from "../adapter/types";
import { measurementRequestKey } from "../measure/measurements";
import { prefs } from "../state/prefs.svelte";
import { LabSession, MEASUREMENT_DEBOUNCE_MS } from "../state/store.svelte";
import { FRAME_HEADER_BYTES } from "../video/frameDecoder";

const FIXTURES = import.meta.glob<unknown>("../measure/__tests__/fixtures/*.json", {
  eager: true,
  import: "default",
});

function fixture(name: string): Measurements {
  const data = FIXTURES[`../measure/__tests__/fixtures/${name}.json`];
  if (data === undefined) throw new Error(`No measurement fixture named ${name}`);
  return structuredClone(data) as Measurements;
}

/** The tutorial rows, answered for whichever objects were requested. */
function tutorialFor(tracks: number[]): Measurements {
  const fx = fixture("tutorial-orange-auto");
  return { ...fx, tracks: tracks.map((track) => ({ ...fx.tracks[0]!, track })) };
}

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

/**
 * Installs a backend: frames always decode; `lab_query` measurements go to `measure`,
 * other queries return empty results; anything else goes to `handlers`.
 */
function installBackend(opts: { measure?: Handler; handlers?: Record<string, Handler> } = {}) {
  const calls: Call[] = [];
  const measure: Handler = opts.measure ?? ((args) => tutorialFor(args.tracks as number[]));
  const invoke = vi.fn(async (cmd: string, args: Args) => {
    calls.push({ cmd, args });
    if (cmd === "lab_frame") {
      return makeFrameBuf(args.session as number, args.request as number, args.frame as number);
    }
    if (cmd === "lab_query") {
      const type = (args.query as { type: string }).type;
      if (type === "measurements") return measure(args);
      if (type === "series") return { tracks: args.tracks, total_mass_kg: null, samples: [] };
      throw `unexpected query ${type}`;
    }
    const h = opts.handlers?.[cmd];
    if (!h) throw `unexpected command ${cmd}`;
    return h(args);
  });
  setAdapterForTests({
    isDesktop: true,
    invoke: invoke as unknown as HostAdapter["invoke"],
    window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
  });
  return {
    calls,
    measurementQueries: () => calls.filter((c) => c.cmd === "lab_query" && (c.args.query as { type: string }).type === "measurements"),
    commands: (name: string) => calls.filter((c) => c.cmd === name),
  };
}

/** Let pending promise callbacks run (independent of real or fake timers). */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const CAL = { origin_px: { x: 0, y: 480 }, pixels_per_meter: 200, angle_rad: 0 };

function makeTrack(id: number, name: string, frames: number[] = []): Track {
  return { id, name, mass_kg: null, marks: frames.map((frame) => ({ frame, pixel: { x: 10 * frame, y: 100 } })), automatic: {} };
}

function makeSnapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    session: 1,
    history: { revision: 0, dirty: false, can_undo: false, can_redo: false },
    filename: null,
    source: { name: "toss.mov", bytes: 1000, blake3: "0".repeat(64) },
    linked: true,
    clip: { start: 5, end: 59, stride: 1, t0_s: 0, capture_fps: null },
    calibration: CAL,
    tracks: [makeTrack(1, "Orange", [5]), makeTrack(2, "Blue", [5])],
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

interface Notice {
  kind: string;
  text: string;
}

function openSession(over: Partial<Snapshot> = {}): { doc: LabSession; notices: Notice[] } {
  const notices: Notice[] = [];
  const doc = new LabSession(makeOpened(over), false, (kind, text) => notices.push({ kind, text }));
  return { doc, notices };
}

beforeEach(() => {
  prefs.tableGroup = "kinematics";
});

afterEach(() => {
  vi.useRealTimers();
  prefs.tableGroup = "kinematics";
  setAdapterForTests(null);
});

// ---------------------------------------------------------------------------

describe("measurement request", () => {
  it("queries the objects on screen with the window and fractions", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    doc.updateMeasurementSettings({
      sigmaMode: "manual",
      positionSigmaPx: 0.5,
      scalePct: 1,
      timePct: 0.1,
    });
    doc.setAnalysisScope("compare");
    await flush();
    // Nothing on screen uses the measurement view yet
    expect(doc.measurementsWanted).toBe(false);
    expect(backend.measurementQueries()).toHaveLength(0);

    // A segment break splits even the raw derivatives, so it calls for the measurement rows
    doc.updateMeasurementSettings({ breaks: [39] });
    expect(doc.hasMeasurementBreaks).toBe(true);
    expect(doc.measurementsWanted).toBe(true);

    expect(doc.measurementTrackIds).toEqual([1, 2]);
    doc.setMeasurementView("smoothed");
    expect(doc.tutorialActivity.usedSmoothing).toBe(true);
    expect(doc.measurementsLoading).toBe(true);

    const queries = backend.measurementQueries();
    expect(queries).toHaveLength(1);
    const args = queries[0]!.args;
    expect(args.session).toBe(1);
    expect(args.revision).toBe(0);
    expect(args.tracks).toEqual([1, 2]);
    const query = args.query as Record<string, unknown>;
    expect(query.type).toBe("measurements");
    expect(query.window).toBe(11);
    expect(query.position_sigma_px).toBe(0.5);
    expect(query.scale_sigma_fraction).toBe(0.01);
    expect(query.time_sigma_fraction).toBeCloseTo(0.001, 15);
    expect(query.break_before).toEqual([39]);

    await flush();
    expect(doc.measurementsLoading).toBe(false);
    expect(doc.measurementsError).toBeNull();
    expect(doc.measurements?.tracks.map((t) => t.track)).toEqual([1, 2]);
    expect(doc.measurementsKey).toBe(measurementRequestKey(0, [1, 2], doc.measurementOptions));
    expect(doc.measurementsCurrent).toBe(true);
  });

  it("sends only the window for default settings", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    await doc.refreshMeasurements();
    expect(backend.measurementQueries()).toHaveLength(0);
    doc.setShowUncertainty(true);
    expect(doc.tutorialActivity.toggledUncertainty).toBe(true);
    expect(backend.measurementQueries()[0]!.args.query).toEqual({ type: "measurements", window: 11 });
    expect(backend.measurementQueries()[0]!.args.tracks).toEqual([1]);
  });

  it("follows the active object, and adds compared objects only in Compare", async () => {
    const backend = installBackend();
    const { doc } = openSession({
      tracks: [makeTrack(1, "Orange"), makeTrack(2, "Blue"), makeTrack(3, "Green")],
    });
    doc.setMeasurementView("smoothed");
    await flush();
    expect(backend.measurementQueries().at(-1)!.args.tracks).toEqual([1]);

    doc.setActiveTrack(3);
    await flush();
    expect(backend.measurementQueries().at(-1)!.args.tracks).toEqual([3]);

    doc.setAnalysisScope("system");
    await flush();
    // The system view still shows each object's own measurements: only the active one here
    expect(doc.measurementTrackIds).toEqual([3]);

    doc.setAnalysisScope("compare");
    doc.toggleSelectedTrack(2);
    await flush();
    expect(doc.measurementTrackIds).toEqual([1, 3]);
    expect(backend.measurementQueries().at(-1)!.args.tracks).toEqual([1, 3]);
  });

  it("does not query again for an identical request", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    await flush();
    expect(backend.measurementQueries()).toHaveLength(1);

    await doc.refreshMeasurements();
    // Showing sigma or switching views does not change the request
    doc.setShowUncertainty(true);
    doc.setMeasurementView("both");
    await flush();
    expect(backend.measurementQueries()).toHaveLength(1);
    expect(doc.measurementsLoading).toBe(false);

    await doc.refreshMeasurements(true);
    expect(backend.measurementQueries()).toHaveLength(2);

    doc.updateMeasurementSettings({ window: 15 }, true);
    await new Promise((r) => setTimeout(r, 0));
    await flush();
    expect(backend.measurementQueries()).toHaveLength(3);
    expect((backend.measurementQueries()[2]!.args.query as { window: number }).window).toBe(15);
  });

  it("waits for an identical request that is still running instead of sending another", async () => {
    const pending: Deferred<Measurements>[] = [];
    const backend = installBackend({
      measure: () => {
        const d = deferred<Measurements>();
        pending.push(d);
        return d.promise;
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    // Opening a document or switching objects refreshes the whole analysis right away
    const analysis = doc.refreshAnalysis();
    const again = doc.refreshMeasurements();
    expect(backend.measurementQueries()).toHaveLength(1);
    expect(doc.measurementsLoading).toBe(true);

    const result = tutorialFor([1]);
    pending[0]!.resolve(result);
    await again;
    await analysis;
    expect(doc.measurements).toBe(result);
    expect(doc.measurementsLoading).toBe(false);
    expect(doc.measurementsCurrent).toBe(true);
  });

  it("asks again when settings change and change back while a request is running", async () => {
    vi.useFakeTimers();
    const pending: Deferred<Measurements>[] = [];
    const backend = installBackend({
      measure: () => {
        const d = deferred<Measurements>();
        pending.push(d);
        return d.promise;
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    doc.updateMeasurementSettings({ window: 15 });
    doc.updateMeasurementSettings({ window: 11 });
    await vi.advanceTimersByTimeAsync(MEASUREMENT_DEBOUNCE_MS);
    // The first request was dropped by the change, so the same request is sent again
    expect(backend.measurementQueries()).toHaveLength(2);
    pending[0]!.resolve(tutorialFor([1]));
    await flush();
    expect(doc.measurements).toBeNull();
    expect(doc.measurementsLoading).toBe(true);

    const result = tutorialFor([1]);
    pending[1]!.resolve(result);
    await flush();
    expect(doc.measurements).toBe(result);
    expect(doc.measurementsLoading).toBe(false);
  });

  it("records a backend error and clears it on the next success", async () => {
    let fail = true;
    installBackend({
      measure: (args) => {
        if (fail) throw "no marks to analyze";
        return tutorialFor(args.tracks as number[]);
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    await flush();
    expect(doc.measurementsError).toBe("No marks to analyze");
    expect(doc.measurements).toBeNull();
    expect(doc.measurementsKey).toBeNull();
    expect(doc.measurementsLoading).toBe(false);
    expect(doc.measurementsCurrent).toBe(false);

    fail = false;
    await doc.refreshMeasurements();
    expect(doc.measurementsError).toBeNull();
    expect(doc.measurements).not.toBeNull();
    expect(doc.measurementsCurrent).toBe(true);
  });
});

describe("stale responses", () => {
  it("ignores a slow response for older settings once newer settings were requested", async () => {
    vi.useFakeTimers();
    const pending: { window: number; d: Deferred<Measurements> }[] = [];
    installBackend({
      measure: (args) => {
        const d = deferred<Measurements>();
        pending.push({ window: (args.query as { window: number }).window, d });
        return d.promise;
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    doc.updateMeasurementSettings({ window: 15 }, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.map((p) => p.window)).toEqual([11, 15]);

    const newer = { ...tutorialFor([1]), options: { ...tutorialFor([1]).options, window: 15 } };
    pending[1]!.d.resolve(newer);
    await flush();
    expect(doc.measurements).toBe(newer);
    expect(doc.measurementsLoading).toBe(false);

    // The response for window 11 arrives late: it must not replace the newer one
    pending[0]!.d.resolve(tutorialFor([1]));
    await flush();
    expect(doc.measurements).toBe(newer);
    expect(doc.measurementsCurrent).toBe(true);
    expect(doc.measurementsKey).toBe(measurementRequestKey(0, [1], { window: 15 }));
  });

  it("keeps waiting when the older response arrives first", async () => {
    vi.useFakeTimers();
    const pending: Deferred<Measurements>[] = [];
    installBackend({
      measure: () => {
        const d = deferred<Measurements>();
        pending.push(d);
        return d.promise;
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    doc.updateMeasurementSettings({ window: 21 }, true);
    await vi.advanceTimersByTimeAsync(0);

    pending[0]!.resolve(tutorialFor([1]));
    await flush();
    expect(doc.measurements).toBeNull();
    expect(doc.measurementsLoading).toBe(true);

    const newer = tutorialFor([1]);
    pending[1]!.resolve(newer);
    await flush();
    expect(doc.measurements).toBe(newer);
    expect(doc.measurementsLoading).toBe(false);
  });

  it("ignores a late failure for older settings", async () => {
    vi.useFakeTimers();
    const pending: Deferred<Measurements>[] = [];
    installBackend({
      measure: () => {
        const d = deferred<Measurements>();
        pending.push(d);
        return d.promise;
      },
    });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    doc.updateMeasurementSettings({ window: 7 }, true);
    await vi.advanceTimersByTimeAsync(0);
    pending[1]!.resolve(tutorialFor([1]));
    pending[0]!.reject("decoder failed");
    await flush();
    expect(doc.measurementsError).toBeNull();
    expect(doc.measurements).not.toBeNull();
  });

  it("ignores a response for a revision that has since changed", async () => {
    const pending: { revision: number; d: Deferred<Measurements> }[] = [];
    let revision = 0;
    installBackend({
      measure: (args) => {
        const d = deferred<Measurements>();
        pending.push({ revision: args.revision as number, d });
        return d.promise;
      },
      handlers: {
        lab_edit: (args) => {
          const edit = args.edit as { frame: number; pixel: { x: number; y: number } };
          revision += 1;
          const snap = makeSnapshot();
          return {
            ...snap,
            history: { revision, dirty: true, can_undo: true, can_redo: false },
            tracks: [
              { ...snap.tracks[0]!, marks: [...snap.tracks[0]!.marks, { frame: edit.frame, pixel: edit.pixel }] },
              snap.tracks[1]!,
            ],
          } satisfies Snapshot;
        },
      },
    });
    const { doc } = openSession();
    await doc.requestFrame(6, "full");
    doc.setShowUncertainty(true);
    expect(pending.map((p) => p.revision)).toEqual([0]);

    // A new mark changes the revision while the first request is still running
    expect(await doc.placeMark({ x: 60, y: 100 }, false)).toBe(true);
    expect(doc.snapshot.history.revision).toBe(1);
    expect(pending.map((p) => p.revision)).toEqual([0, 1]);

    pending[0]!.d.resolve(tutorialFor([1]));
    await flush();
    expect(doc.measurements).toBeNull();

    const current = tutorialFor([1]);
    pending[1]!.d.resolve(current);
    await flush();
    expect(doc.measurements).toBe(current);
    expect(doc.measurementsKey).toBe(measurementRequestKey(1, [1], { window: 11 }));
    expect(doc.measurementsCurrent).toBe(true);
  });

  it("never stores a response whose revision is no longer current", async () => {
    const d = deferred<Measurements>();
    installBackend({ measure: () => d.promise });
    const { doc } = openSession();
    const request = doc.refreshMeasurements(true);
    doc.setShowUncertainty(true);
    // Revision moves on without a new request reaching the backend yet
    doc.snapshot = { ...doc.snapshot, history: { ...doc.snapshot.history, revision: 7 } };
    d.resolve(tutorialFor([1]));
    await request;
    await flush();
    expect(doc.measurements).toBeNull();
    expect(doc.measurementsCurrent).toBe(false);
  });

  it("drops a pending response when the view no longer needs it", async () => {
    const d = deferred<Measurements>();
    installBackend({ measure: () => d.promise });
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    doc.setMeasurementView("raw");
    expect(doc.measurementsLoading).toBe(false);
    d.resolve(tutorialFor([1]));
    await flush();
    expect(doc.measurements).toBeNull();
    expect(doc.measurementsLoading).toBe(false);
  });
});

describe("debounced settings", () => {
  it("sends one query after a burst of changes", async () => {
    vi.useFakeTimers();
    const backend = installBackend();
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    await flush();
    expect(backend.measurementQueries()).toHaveLength(1);

    doc.updateMeasurementSettings({ window: 13 });
    await vi.advanceTimersByTimeAsync(100);
    doc.updateMeasurementSettings({ window: 15 });
    await vi.advanceTimersByTimeAsync(100);
    doc.updateMeasurementSettings({ timePct: 0.2 });
    expect(doc.measurementsLoading).toBe(true);
    // The stored result is for the old settings now
    expect(doc.measurementsCurrent).toBe(false);

    await vi.advanceTimersByTimeAsync(MEASUREMENT_DEBOUNCE_MS - 1);
    expect(backend.measurementQueries()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.measurementQueries()).toHaveLength(2);
    const query = backend.measurementQueries()[1]!.args.query as Record<string, number>;
    expect(query.window).toBe(15);
    expect(query.time_sigma_fraction).toBeCloseTo(0.002, 15);

    await flush();
    expect(doc.measurementsLoading).toBe(false);
    expect(doc.measurementsCurrent).toBe(true);
    await vi.advanceTimersByTimeAsync(MEASUREMENT_DEBOUNCE_MS * 4);
    expect(backend.measurementQueries()).toHaveLength(2);
  });

  it("applies immediate changes on the next tick", async () => {
    vi.useFakeTimers();
    const backend = installBackend();
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    await flush();
    doc.updateMeasurementSettings({ sigmaMode: "manual", positionSigmaPx: 0.5 }, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.measurementQueries()).toHaveLength(2);
    expect((backend.measurementQueries()[1]!.args.query as Record<string, number>).position_sigma_px).toBe(0.5);
  });

  it("resets to the defaults right away", async () => {
    vi.useFakeTimers();
    const backend = installBackend();
    const { doc } = openSession();
    doc.updateMeasurementSettings({ window: 21, scalePct: 2, breaks: [30] });
    doc.setMeasurementView("smoothed");
    await flush();
    doc.resetMeasurementSettings();
    expect(doc.measurementSettings.window).toBe(11);
    expect(doc.measurementSettings.breaks).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.measurementQueries().at(-1)!.args.query).toEqual({ type: "measurements", window: 11 });
  });

  it("does not schedule anything while nothing needs measurements", async () => {
    vi.useFakeTimers();
    const backend = installBackend();
    const { doc } = openSession();
    doc.updateMeasurementSettings({ window: 9 });
    expect(doc.measurementsLoading).toBe(false);
    await vi.advanceTimersByTimeAsync(MEASUREMENT_DEBOUNCE_MS * 2);
    expect(backend.measurementQueries()).toHaveLength(0);
  });
});

describe("when the measurement view is needed", () => {
  it("skips the query in the raw view without uncertainty", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    expect(doc.measurementsWanted).toBe(false);
    await doc.refreshMeasurements();
    await doc.refreshMeasurements(true);
    expect(backend.measurementQueries()).toHaveLength(0);
    expect(doc.measurementsLoading).toBe(false);
  });

  it("runs for the smoothed table group", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    prefs.tableGroup = "smoothed";
    expect(doc.measurementsWanted).toBe(true);
    await doc.refreshMeasurements();
    expect(backend.measurementQueries()).toHaveLength(1);
  });

  it("loads pixel measurements without a calibration while the mechanics stay empty", async () => {
    const backend = installBackend({ measure: () => fixture("clip3-px-excerpt") });
    const { doc } = openSession({ calibration: null });
    // A scale uncertainty needs a distance calibration: it must not be sent
    doc.updateMeasurementSettings({ scalePct: 2, timePct: 0.1 }, true);
    expect(doc.pixelMode).toBe(true);
    expect(doc.measurementsWanted).toBe(true);
    expect(doc.measurementView).toBe("raw");

    await doc.refreshAnalysis();
    await flush();
    const queries = backend.commands("lab_query");
    expect(queries).toHaveLength(1);
    const query = queries[0]!.args.query as Record<string, unknown>;
    expect(query.type).toBe("measurements");
    expect(query).not.toHaveProperty("scale_sigma_fraction");
    expect(query.time_sigma_fraction).toBeCloseTo(0.001, 15);

    expect(doc.measurements?.length_unit).toBe("px");
    expect(doc.measurements?.tracks).toHaveLength(2);
    expect(doc.primarySeries).toBeNull();
    expect(doc.trackSeries).toEqual({});
    expect(doc.curveFitResult).toBeNull();
    expect(doc.intervalResult).toBeNull();
  });

  it("calibrated analysis still queries the original mechanics separately", async () => {
    const backend = installBackend();
    const { doc } = openSession();
    doc.setMeasurementView("smoothed");
    await doc.refreshAnalysis();
    await flush();
    const types = backend.commands("lab_query").map((c) => (c.args.query as { type: string }).type);
    expect(types.filter((t) => t === "series")).toHaveLength(2);
    expect(types.filter((t) => t === "measurements")).toHaveLength(1);
    expect(doc.primarySeries).not.toBeNull();
  });
});

describe("segment breaks", () => {
  it("accepts included frames after the clip start, sorted and unique", async () => {
    vi.useFakeTimers();
    const backend = installBackend();
    const { doc, notices } = openSession();
    doc.setMeasurementView("smoothed");
    await flush();

    expect(doc.addMeasurementBreak(39)).toBe(true);
    expect(doc.addMeasurementBreak(20)).toBe(true);
    expect(doc.addMeasurementBreak(39)).toBe(true);
    expect(doc.measurementSettings.breaks).toEqual([20, 39]);
    expect(notices).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(0);
    expect(backend.measurementQueries().at(-1)!.args.query).toEqual({
      type: "measurements",
      window: 11,
      break_before: [20, 39],
    });

    doc.removeMeasurementBreak(39);
    expect(doc.measurementSettings.breaks).toEqual([20]);
    await vi.advanceTimersByTimeAsync(0);
    expect((backend.measurementQueries().at(-1)!.args.query as { break_before: number[] }).break_before).toEqual([20]);
  });

  it("rejects the clip start, frames before it and frames outside the clip", () => {
    installBackend();
    const { doc, notices } = openSession();
    for (const frame of [5, 3, 0, 60, 80]) {
      expect(doc.addMeasurementBreak(frame)).toBe(false);
    }
    expect(doc.measurementSettings.breaks).toEqual([]);
    expect(notices).toHaveLength(5);
    expect(notices.every((n) => n.kind === "warning")).toBe(true);
  });

  it("rejects frames off the clip stride", () => {
    installBackend();
    const { doc } = openSession({ clip: { start: 5, end: 59, stride: 2, t0_s: 0, capture_fps: null } });
    expect(doc.addMeasurementBreak(8)).toBe(false);
    expect(doc.addMeasurementBreak(9)).toBe(true);
    expect(doc.measurementSettings.breaks).toEqual([9]);
  });
});

describe("export with uncertainty", () => {
  it("writes the measurement view for the selected objects with the current options", async () => {
    const backend = installBackend({ handlers: { lab_export: () => true } });
    const { doc, notices } = openSession();
    doc.updateMeasurementSettings({ sigmaMode: "manual", positionSigmaPx: 0.5, scalePct: 1, breaks: [39] });
    doc.setAnalysisScope("compare");

    expect(await doc.exportCsv(true)).toBe(true);
    const [call] = backend.commands("lab_export");
    expect(call!.args).toEqual({
      session: 1,
      revision: 0,
      tracks: [1, 2],
      measurements: { window: 11, position_sigma_px: 0.5, scale_sigma_fraction: 0.01, break_before: [39] },
    });
    expect(notices.at(-1)).toEqual({
      kind: "success",
      text: "Exported measurements with smoothing and uncertainty to CSV.",
    });
    expect(doc.tutorialActivity.exportedOrCopied).toBe(true);
  });

  it("keeps the original mechanics export when uncertainty is not requested", async () => {
    const backend = installBackend({ handlers: { lab_export: () => true } });
    const { doc, notices } = openSession();
    expect(await doc.exportCsv()).toBe(true);
    const [call] = backend.commands("lab_export");
    expect(call!.args).toEqual({ session: 1, revision: 0, tracks: [1] });
    expect(call!.args).not.toHaveProperty("measurements");
    expect(notices.at(-1)?.text).toBe("Exported measurements to CSV.");
  });

  it("exports the active object alone in the single-object view", async () => {
    const backend = installBackend({ handlers: { lab_export: () => true } });
    const { doc } = openSession();
    doc.setActiveTrack(2);
    await doc.exportCsv(true);
    expect(backend.commands("lab_export")[0]!.args.tracks).toEqual([2]);
    expect(backend.commands("lab_export")[0]!.args.measurements).toEqual({ window: 11 });
  });

  it("exports pixel measurements without a scale term", async () => {
    const backend = installBackend({ handlers: { lab_export: () => true } });
    const { doc } = openSession({ calibration: null });
    doc.updateMeasurementSettings({ scalePct: 3 });
    await doc.exportCsv(true);
    expect(backend.commands("lab_export")[0]!.args.measurements).toEqual({ window: 11 });
  });

  it("stays quiet when the save dialog is cancelled and reports failures", async () => {
    let result: unknown = false;
    installBackend({
      handlers: {
        lab_export: () => {
          if (result instanceof Error) throw result.message;
          return result;
        },
      },
    });
    const { doc, notices } = openSession();
    expect(await doc.exportCsv(true)).toBe(false);
    expect(notices).toHaveLength(0);
    expect(doc.tutorialActivity.exportedOrCopied).toBe(false);

    result = new Error("disk full");
    expect(await doc.exportCsv(true)).toBe(false);
    expect(notices).toEqual([{ kind: "error", text: "Disk full" }]);
  });
});
