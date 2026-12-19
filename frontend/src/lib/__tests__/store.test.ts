import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAdapterForTests } from "../adapter";
import type { HostAdapter, Opened, Snapshot } from "../adapter/types";
import { prefs } from "../state/prefs.svelte";
import { LabSession } from "../state/store.svelte";
import { FRAME_HEADER_BYTES } from "../video/frameDecoder";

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

function makeOpened(overrides?: Partial<Snapshot>): Opened {
  return {
    media: {
      width: 640,
      height: 480,
      timestamps: Array.from({ length: 10 }, (_, i) => ({ ticks: i * 33, scale: 1000 })),
    },
    state: {
      session: 1,
      history: { revision: 0, dirty: false, can_undo: false, can_redo: false },
      filename: null,
      source: { name: "clip.mp4", bytes: 1000, blake3: "0".repeat(64) },
      linked: true,
      clip: { start: 0, end: 8, stride: 2, t0_s: 0, capture_fps: null },
      calibration: null,
      tracks: [{ id: 1, name: "Object 1", mass_kg: null, marks: [], automatic: {} }],
      ...overrides,
    },
  };
}

describe("LabSession frame safety and revision serialization", () => {
  beforeEach(() => {
    prefs.autoAdvance = true;
  });

  it("keeps the playhead with a slow decoder and verifies the visible frame on pause", async () => {
    let tick!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { tick = fn; return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const close = vi.fn();
    const drawThrough = vi.fn()
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({ frame: 0, canvas: {} })
      .mockReturnValueOnce({ frame: 2, canvas: {} });
    const startPlayback = vi.fn(() => ({ close, drawThrough }));
    const invoke = vi.fn(async (_cmd, args) => makeFrameBuf(1, args.request, args.frame));
    setAdapterForTests({
      isDesktop: false, startPlayback, invoke: invoke as HostAdapter["invoke"],
      window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
    });
    try {
      const doc = new LabSession(makeOpened(), false, () => {});
      await doc.requestFrame(0, "full");
      expect(doc.canMarkCurrentFrame).toBe(true);
      doc.play();
      expect(startPlayback).toHaveBeenCalledWith(1, 0, 8, 2);
      const start = performance.now();
      tick(start + 90);
      expect(doc.currentFrame).toBe(0);
      expect(doc.canMarkCurrentFrame).toBe(false);
      tick(start + 160);
      expect(drawThrough).toHaveBeenLastCalledWith(0);
      tick(start + 240);
      expect(drawThrough).toHaveBeenLastCalledWith(2);
      expect(doc.currentFrame).toBe(2);
      expect(doc.canMarkCurrentFrame).toBe(false);
      doc.pause();
      expect(close).toHaveBeenCalledOnce();
      expect(doc.canMarkCurrentFrame).toBe(false);
      await Promise.resolve();
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(invoke).toHaveBeenLastCalledWith("lab_frame", expect.objectContaining({ frame: 2, size: "full" }));
      expect(doc.canMarkCurrentFrame).toBe(true);
      doc.dispose();
    } finally {
      vi.unstubAllGlobals();
      setAdapterForTests(null);
    }
  });

  it.each([120, 240])("shows each selected frame from a native %i fps movie after a stall", (fps) => {
    let tick!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { tick = fn; return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    let shown = -1;
    const drawThrough = (frame: number) => {
      if (frame <= shown) return null;
      shown = frame;
      return { frame, canvas: {} as HTMLCanvasElement };
    };
    setAdapterForTests({
      isDesktop: false, startPlayback: () => ({ drawThrough, close: vi.fn() }),
      invoke: vi.fn(), window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
    });
    try {
      const opened = makeOpened();
      opened.media.timestamps = Array.from({ length: 10 }, (_, ticks) => ({ ticks, scale: fps }));
      const doc = new LabSession(opened, false, () => {});
      expect(doc.playbackSpeed).toBe("slow");
      doc.play();
      const start = performance.now();
      tick(start + 100);
      expect(doc.currentFrame).toBe(0);
      tick(start + 134);
      expect(doc.currentFrame).toBe(0); // stride two at 30 displayed frames per second
      tick(start + 167);
      expect(doc.currentFrame).toBe(2);
      tick(start + 400);
      expect(doc.currentFrame).toBe(4);
      expect(doc.currentTimeS).toBeCloseTo(4 / fps);
      doc.playbackSpeed = 1;
      expect(doc.currentTimeS).toBeCloseTo(4 / fps);
      expect(new LabSession(makeOpened(), false, () => {}).hasSlowMotion).toBe(false);
      doc.dispose();
    } finally {
      vi.unstubAllGlobals();
      setAdapterForTests(null);
    }
  });

  it("blocks marking on proxy frames and discards out-of-order stale frames", async () => {
    const resolvers = new Map<number, (buf: ArrayBuffer) => void>();
    const invoke = vi.fn((cmd: string, args: Record<string, unknown>) => {
      if (cmd === "lab_frame") {
        const req = args.request as number;
        return new Promise<ArrayBuffer>((resolve) => {
          resolvers.set(req, resolve);
        });
      }
      return Promise.reject("unexpected command");
    });

    setAdapterForTests({
      isDesktop: true,
      invoke: invoke as unknown as HostAdapter["invoke"],
      window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
    });

    const doc = new LabSession(makeOpened(), false, () => {});
    expect(doc.canMarkCurrentFrame).toBe(false);

    // Issue request 1 (proxy for frame 2), then request 2 (full for frame 4)
    const p1 = doc.requestFrame(2, "proxy");
    expect(doc.canMarkCurrentFrame).toBe(false);
    const p2 = doc.requestFrame(4, "full");
    expect(doc.canMarkCurrentFrame).toBe(false);

    // Resolve request 2 first (newer full frame)
    resolvers.get(2)!(makeFrameBuf(1, 2, 4));
    await p2;
    expect(doc.displayedRequestId).toBe(2);
    expect(doc.displayedFrame).toBe(4);
    expect(doc.canMarkCurrentFrame).toBe(true);

    // Now stale request 1 arrives late -> must be discarded without clobbering frame 4!
    resolvers.get(1)!(makeFrameBuf(1, 1, 2));
    await p1;
    expect(doc.displayedRequestId).toBe(2);
    expect(doc.displayedFrame).toBe(4);
    expect(doc.canMarkCurrentFrame).toBe(true);

    // Requesting a proxy frame immediately disables marking
    const p3 = doc.requestFrame(6, "proxy");
    expect(doc.canMarkCurrentFrame).toBe(false);
    resolvers.get(3)!(makeFrameBuf(1, 3, 6));
    await p3;
    expect(doc.displayedSize).toBe("proxy");
    expect(doc.canMarkCurrentFrame).toBe(false);
  });

  it("advances by stride after successful place edit and never retries silently on stale_revision", async () => {
    const opened = makeOpened();
    let rev = 0;
    const notices: string[] = [];

    const invoke = vi.fn(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "lab_frame") {
        return makeFrameBuf(1, args.request as number, args.frame as number);
      }
      if (cmd === "lab_edit") {
        const edit = args.edit as { type: string; frame?: number; pixel?: { x: number; y: number } };
        if (rev === 1) {
          throw "stale_revision";
        }
        rev += 1;
        return {
          ...opened.state,
          history: { revision: rev, dirty: true, can_undo: true, can_redo: false },
          tracks: [
            {
              id: 1,
              name: "Object 1",
              mass_kg: null,
              marks: [{ frame: edit.frame ?? 0, pixel: edit.pixel ?? { x: 10, y: 10 } }],
              automatic: {},
            },
          ],
        } satisfies Snapshot;
      }
      if (cmd === "lab_state") {
        return {
          ...opened.state,
          history: { revision: 5, dirty: true, can_undo: true, can_redo: false },
        } satisfies Snapshot;
      }
      return null;
    });

    setAdapterForTests({
      isDesktop: true,
      invoke: invoke as unknown as HostAdapter["invoke"],
      window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
    });

    const doc = new LabSession(opened, false, (_kind, msg) => notices.push(msg));
    await doc.requestFrame(0, "full");
    expect(doc.canMarkCurrentFrame).toBe(true);

    // First mark succeeds and advances by stride = 2 to frame 2
    const ok1 = await doc.placeMark({ x: 100, y: 120 }, true);
    expect(ok1).toBe(true);
    expect(doc.currentFrame).toBe(2);

    // Settle frame 2 full
    await doc.requestFrame(2, "full");
    // Second mark hits stale_revision -> refreshes via lab_state, does NOT auto-advance or retry
    const ok2 = await doc.placeMark({ x: 120, y: 130 }, true);
    expect(ok2).toBe(false);
    expect(doc.snapshot.history.revision).toBe(5);
    expect(doc.currentFrame).toBe(2);
    expect(notices.some((m) => m.includes("refreshed"))).toBe(true);
    expect(invoke.mock.calls.filter(([c]) => c === "lab_edit").length).toBe(2);
  });

  it("restores persisted ruler endpoints from Snapshot.ruler on open and edits", () => {
    const opened = makeOpened({
      calibration: {
        origin_px: { x: 110, y: 420 },
        pixels_per_meter: 200,
        angle_rad: 0,
      },
      ruler: {
        a: { x: 120, y: 478 },
        b: { x: 320, y: 478 },
        length_m: 1.0,
      },
    });
    const doc = new LabSession(opened, false, () => {}, true);
    expect(doc.isTutorial).toBe(true);
    expect(doc.tutorialOpen).toBe(true);
    expect(doc.title).toBe("Ball Toss Tutorial");
    expect(doc.ruler.a).toEqual({ x: 120, y: 478 });
    expect(doc.ruler.b).toEqual({ x: 320, y: 478 });
    expect(doc.ruler.length_m).toBe(1.0);
  });
});
