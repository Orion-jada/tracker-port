import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CurveFit, Measurements, Sample } from "../../adapter/types";
import orangeAutoJson from "../../measure/__tests__/fixtures/tutorial-orange-auto.json";
import { measurementSeries, rowsToSamples, trackRows } from "../../measure/measurements";
import { PlotRenderer } from "../../sim/plot/plotRenderer";
import { buildGraphSvg, type GraphExportPayload } from "../graphExport";
import {
  formatTick,
  GraphRenderer,
  type GraphRenderState,
  type PlotSeries,
} from "../graphRenderer";
import {
  buildSimInspectedPoints,
  buildVideoInspectedPoints,
  compareInspectedPoints,
  deriveSlopeUnit,
  detectMissingDataAtTime,
  extractImpactMarkers,
  findNearestSnapPoint,
  formatComparisonClipboard,
  formatPointClipboard,
  stepInspectedPoint,
  type InspectedPoint,
} from "../inspection";
import { QUANTITY_MAP } from "../metrics";
import { graphInspector } from "../inspectorState.svelte";
import {
  boxZoomViewport,
  canvasToData,
  canvasToDataX,
  canvasToDataY,
  classifyWheelGesture,
  computeTooltipPosition,
  dataToCanvas,
  dataToCanvasX,
  dataToCanvasY,
  hitTestPlotZone,
  panViewportByPixels,
  resetAxisBounds,
  ViewportHistory,
  zoomAxisAt,
  zoomViewportAt,
  type PlotRect,
  type ViewportBounds,
} from "../viewport";

const ORANGE_AUTO = orangeAutoJson as unknown as Measurements;

function makeSample(
  frame: number,
  t: number,
  x: number | null,
  y: number | null,
  vy: number | null = null,
  ay: number | null = null
): Sample {
  return {
    frame,
    t_s: t,
    position_m: x !== null && y !== null ? { x, y } : null,
    velocity_m_s: vy !== null ? { x: 0, y: vy } : null,
    acceleration_m_s2: ay !== null ? { x: 0, y: ay } : null,
    speed_m_s: vy !== null ? Math.abs(vy) : null,
    momentum_kg_m_s: null,
    kinetic_j: null,
    angular_momentum_kg_m2_s: null,
    angle_rad: null,
    omega_rad_s: null,
    alpha_rad_s2: null,
  };
}

function mockCanvasContext(recorded: { texts: string[]; lineDashes: number[][]; arcs: number; rects: number }) {
  const state: Record<string, unknown> = {
    font: "10px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
  };
  return new Proxy(state, {
    get(_t, prop: string) {
      if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
      if (prop === "fillText") return (t: string) => recorded.texts.push(t);
      if (prop === "setLineDash") return (d: number[]) => recorded.lineDashes.push([...d]);
      if (prop === "arc") return () => { recorded.arcs += 1; };
      if (prop === "fillRect" || prop === "strokeRect") return () => { recorded.rects += 1; };
      if (prop in state) return state[prop];
      return () => {};
    },
    set(_t, prop: string, v) {
      state[prop] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

describe("viewport: coordinate transforms and inverses", () => {
  const rect: PlotRect = { left: 56, top: 20, width: 640, height: 360 };
  const vp: ViewportBounds = { xMin: -2.5, xMax: 7.5, yMin: -12.4, yMax: 18.6 };

  it("round-trips data → canvas → data accurately across positive, negative, and fine domains", () => {
    const cases: { x: number; y: number }[] = [
      { x: -2.5, y: -12.4 },
      { x: 7.5, y: 18.6 },
      { x: 0, y: 0 },
      { x: 1.234567, y: -5.987654 },
      { x: 4.111, y: 9.81 },
    ];
    for (const pt of cases) {
      const c = dataToCanvas(pt.x, pt.y, rect, vp);
      const back = canvasToData(c.x, c.y, rect, vp);
      expect(back.x).toBeCloseTo(pt.x, 10);
      expect(back.y).toBeCloseTo(pt.y, 10);
    }

    // Also test millisecond-scale zoomed viewport
    const microVp: ViewportBounds = { xMin: 0.412, xMax: 0.418, yMin: -9.815, yMax: -9.805 };
    const c = dataToCanvas(0.41525, -9.8112, rect, microVp);
    const back = canvasToData(c.x, c.y, rect, microVp);
    expect(back.x).toBeCloseTo(0.41525, 10);
    expect(back.y).toBeCloseTo(-9.8112, 10);
  });

  it("maps corners to exact plot rect edges", () => {
    expect(dataToCanvasX(vp.xMin, rect, vp)).toBeCloseTo(rect.left, 10);
    expect(dataToCanvasX(vp.xMax, rect, vp)).toBeCloseTo(rect.left + rect.width, 10);
    expect(dataToCanvasY(vp.yMin, rect, vp)).toBeCloseTo(rect.top + rect.height, 10);
    expect(dataToCanvasY(vp.yMax, rect, vp)).toBeCloseTo(rect.top, 10);

    expect(canvasToDataX(rect.left, rect, vp)).toBeCloseTo(vp.xMin, 10);
    expect(canvasToDataY(rect.top, rect, vp)).toBeCloseTo(vp.yMax, 10);
  });
});

describe("viewport: cursor-anchored zoom & axis-specific zoom", () => {
  const rect: PlotRect = { left: 50, top: 20, width: 500, height: 400 };
  const vp: ViewportBounds = { xMin: 0, xMax: 10, yMin: -5, yMax: 15 };

  it("keeps the data point directly under the cursor pinned to the exact same pixel during zoom in and out", () => {
    const cursorX = rect.left + 175; // 35% across
    const cursorY = rect.top + 100; // 25% down (75% up)
    const before = canvasToData(cursorX, cursorY, rect, vp);

    const zoomedIn = zoomViewportAt(vp, rect, cursorX, cursorY, 2.5, 2.5);
    const afterIn = canvasToData(cursorX, cursorY, rect, zoomedIn);
    expect(afterIn.x).toBeCloseTo(before.x, 10);
    expect(afterIn.y).toBeCloseTo(before.y, 10);
    expect(zoomedIn.xMax - zoomedIn.xMin).toBeCloseTo((vp.xMax - vp.xMin) / 2.5, 10);
    expect(zoomedIn.yMax - zoomedIn.yMin).toBeCloseTo((vp.yMax - vp.yMin) / 2.5, 10);

    const zoomedOut = zoomViewportAt(zoomedIn, rect, cursorX, cursorY, 0.4, 0.4);
    const afterOut = canvasToData(cursorX, cursorY, rect, zoomedOut);
    expect(afterOut.x).toBeCloseTo(before.x, 10);
    expect(afterOut.y).toBeCloseTo(before.y, 10);
    expect(zoomedOut.xMin).toBeCloseTo(vp.xMin, 9);
    expect(zoomedOut.xMax).toBeCloseTo(vp.xMax, 9);
    expect(zoomedOut.yMin).toBeCloseTo(vp.yMin, 9);
    expect(zoomedOut.yMax).toBeCloseTo(vp.yMax, 9);
  });

  it("supports independent X-axis and Y-axis zoom and respects axis locks", () => {
    const [xMin, xMax] = zoomAxisAt(0, 10, 0.2, 2);
    // Anchor at 2.0 stays at fraction 0.2
    expect((2 - xMin) / (xMax - xMin)).toBeCloseTo(0.2, 10);
    expect(xMax - xMin).toBeCloseTo(5, 10);

    const xOnly = zoomViewportAt(vp, rect, rect.left + 250, rect.top + 200, 2, 2, { x: false, y: true });
    expect(xOnly.xMax - xOnly.xMin).toBeCloseTo(5, 10);
    expect(xOnly.yMin).toBe(vp.yMin);
    expect(xOnly.yMax).toBe(vp.yMax);

    const yOnly = zoomViewportAt(vp, rect, rect.left + 250, rect.top + 200, 2, 2, { x: true, y: false });
    expect(yOnly.xMin).toBe(vp.xMin);
    expect(yOnly.xMax).toBe(vp.xMax);
    expect(yOnly.yMax - yOnly.yMin).toBeCloseTo(10, 10);
  });

  it("resets a single axis without disturbing the other", () => {
    const auto: ViewportBounds = { xMin: 0, xMax: 10, yMin: -5, yMax: 15 };
    const zoomed: ViewportBounds = { xMin: 2, xMax: 4, yMin: 1, yMax: 5 };
    expect(resetAxisBounds(zoomed, auto, "x")).toEqual({ xMin: 0, xMax: 10, yMin: 1, yMax: 5 });
    expect(resetAxisBounds(zoomed, auto, "y")).toEqual({ xMin: 2, xMax: 4, yMin: -5, yMax: 15 });
  });

  it("pans accurately by pixel delta and respects axis locks", () => {
    // Dragging right by 50 px (10% of 500 px width) shifts data window left by 1.0 unit
    const panned = panViewportByPixels(vp, rect, 50, 40);
    expect(panned.xMin).toBeCloseTo(-1, 10);
    expect(panned.xMax).toBeCloseTo(9, 10);
    // Dragging down by 40 px (10% of 400 px height) shifts data window UP by 2.0 units
    expect(panned.yMin).toBeCloseTo(-3, 10);
    expect(panned.yMax).toBeCloseTo(17, 10);

    const lockedX = panViewportByPixels(vp, rect, 50, 40, { x: true, y: false });
    expect(lockedX.xMin).toBe(vp.xMin);
    expect(lockedX.yMin).toBeCloseTo(-3, 10);
  });

  it("hit-tests plot, x-axis, y-axis, and outside zones accurately", () => {
    expect(hitTestPlotZone(100, 100, rect, 600, 460)).toBe("plot");
    expect(hitTestPlotZone(100, 430, rect, 600, 460)).toBe("x-axis");
    expect(hitTestPlotZone(20, 100, rect, 600, 460)).toBe("y-axis");
    expect(hitTestPlotZone(20, 430, rect, 600, 460)).toBe("outside");
    expect(hitTestPlotZone(590, 100, rect, 600, 460)).toBe("outside");
    expect(hitTestPlotZone(-5, 100, rect, 600, 460)).toBe("outside");
  });

  it("classifies trackpad pinch, mouse wheel zoom, and two-finger pan gestures", () => {
    expect(classifyWheelGesture({ ctrlKey: true, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: -4 })).toBe("pinch");
    expect(classifyWheelGesture({ ctrlKey: false, metaKey: false, deltaMode: 1, deltaX: 0, deltaY: 3 })).toBe("wheel-zoom");
    expect(classifyWheelGesture({ ctrlKey: false, metaKey: true, deltaMode: 0, deltaX: 0, deltaY: -12 })).toBe("wheel-zoom");
    expect(classifyWheelGesture({ ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: 120, wheelDeltaY: -120 })).toBe("wheel-zoom");
    expect(classifyWheelGesture({ ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 5, deltaY: -8 })).toBe("pan");
    expect(classifyWheelGesture({ ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: -14, wheelDeltaY: 42 })).toBe("pan");
  });
});

describe("viewport: box zoom in all 4 drag directions", () => {
  const rect: PlotRect = { left: 40, top: 20, width: 400, height: 200 };
  const vp: ViewportBounds = { xMin: 0, xMax: 4, yMin: 0, yMax: 20 };

  it("produces identical normalized bounds for TL→BR, BR→TL, TR→BL, and BL→TR drags", () => {
    const xA = rect.left + 100; // data x = 1.0
    const xB = rect.left + 300; // data x = 3.0
    const yTop = rect.top + 50; // data y = 15.0
    const yBot = rect.top + 150; // data y = 5.0

    const tlBr = boxZoomViewport(vp, rect, { x: xA, y: yTop }, { x: xB, y: yBot })!;
    const brTl = boxZoomViewport(vp, rect, { x: xB, y: yBot }, { x: xA, y: yTop })!;
    const trBl = boxZoomViewport(vp, rect, { x: xB, y: yTop }, { x: xA, y: yBot })!;
    const blTr = boxZoomViewport(vp, rect, { x: xA, y: yBot }, { x: xB, y: yTop })!;

    for (const res of [tlBr, brTl, trBl, blTr]) {
      expect(res.xMin).toBeCloseTo(1, 10);
      expect(res.xMax).toBeCloseTo(3, 10);
      expect(res.yMin).toBeCloseTo(5, 10);
      expect(res.yMax).toBeCloseTo(15, 10);
    }
  });

  it("clamps box drags that extend outside the plot area and ignores tiny clicks", () => {
    const clamped = boxZoomViewport(vp, rect, { x: 0, y: 0 }, { x: 240, y: 120 })!;
    expect(clamped.xMin).toBeCloseTo(0, 10);
    expect(clamped.xMax).toBeCloseTo(2, 10);
    expect(clamped.yMin).toBeCloseTo(10, 10);
    expect(clamped.yMax).toBeCloseTo(20, 10);

    expect(boxZoomViewport(vp, rect, { x: 100, y: 100 }, { x: 103, y: 102 })).toBeNull();
  });

  it("respects axis locks during box zoom", () => {
    const lockedY = boxZoomViewport(
      vp,
      rect,
      { x: rect.left + 100, y: rect.top + 50 },
      { x: rect.left + 300, y: rect.top + 150 },
      { x: false, y: true }
    )!;
    expect(lockedY.xMin).toBeCloseTo(1, 10);
    expect(lockedY.xMax).toBeCloseTo(3, 10);
    expect(lockedY.yMin).toBe(0);
    expect(lockedY.yMax).toBe(20);
  });
});

describe("viewport: history navigation", () => {
  const v0: ViewportBounds = { xMin: 0, xMax: 10, yMin: 0, yMax: 10 };
  const v1: ViewportBounds = { xMin: 2, xMax: 8, yMin: 2, yMax: 8 };
  const v2: ViewportBounds = { xMin: 4, xMax: 6, yMin: 4, yMax: 6 };
  const v3: ViewportBounds = { xMin: 1, xMax: 5, yMin: 1, yMax: 5 };

  it("navigates back and forward, deduplicates identical entries, and truncates forward stack on new push", () => {
    const h = new ViewportHistory();
    expect(h.canBack).toBe(false);
    expect(h.canForward).toBe(false);

    h.push(v0);
    h.push(v0); // duplicate ignored
    expect(h.length).toBe(1);

    h.push(v1);
    h.push(v2);
    expect(h.canBack).toBe(true);
    expect(h.canForward).toBe(false);

    expect(h.back()).toEqual(v1);
    expect(h.canForward).toBe(true);
    expect(h.back()).toEqual(v0);
    expect(h.canBack).toBe(false);
    expect(h.back()).toBeNull();

    expect(h.forward()).toEqual(v1);
    h.push(v3); // discards v2
    expect(h.canForward).toBe(false);
    expect(h.current).toEqual(v3);
    expect(h.back()).toEqual(v1);

    // Snapshot round-trip
    const snap = h.snapshot();
    const restored = ViewportHistory.fromSnapshot(snap);
    expect(restored.current).toEqual(v1);
    expect(restored.forward()).toEqual(v3);
  });

  it("caps history length cleanly", () => {
    const h = new ViewportHistory(undefined, 3);
    h.push(v0);
    h.push(v1);
    h.push(v2);
    h.push(v3);
    expect(h.length).toBe(3);
    expect(h.current).toEqual(v3);
    expect(h.back()).toEqual(v2);
    expect(h.back()).toEqual(v1);
    expect(h.back()).toBeNull();
  });
});

describe("inspection: point snapping, stepping, Δ/slope, and missing data", () => {
  const rect: PlotRect = { left: 50, top: 20, width: 400, height: 200 };
  const vp: ViewportBounds = { xMin: 0, xMax: 1, yMin: 0, yMax: 10 };

  // Frame 2 is intentionally missing a mark (gap)
  const samples: Sample[] = [
    makeSample(0, 0.0, 0, 1.0, 2.0),
    makeSample(1, 0.25, 0.5, 3.0, 4.0),
    makeSample(2, 0.5, null, null, null),
    makeSample(3, 0.75, 1.5, 7.0, 8.0),
    makeSample(4, 1.0, 2.0, 9.0, 10.0),
  ];

  const series: PlotSeries[] = [
    { id: "1", label: "Ball A", color: "#f47230", samples },
  ];

  it("snaps to nearest real measurement without inventing points across missing frames", () => {
    const pts = buildVideoInspectedPoints({
      quantity: QUANTITY_MAP.y_t,
      series,
      rect,
      viewport: vp,
      baseSamples: samples,
      impactFramesByObject: new Map([["1", new Set([3])]]),
    });

    // Only 4 measured points exist; frame 2 is omitted, never interpolated
    expect(pts.map((p) => p.frame)).toEqual([0, 1, 3, 4]);
    expect(pts.find((p) => p.frame === 3)?.isImpactCandidate).toBe(true);
    expect(pts.find((p) => p.frame === 1)?.isImpactCandidate).toBe(false);

    // Snap near frame 1 (x = 0.25 -> cx = 150, y = 3 -> cy = 160)
    const snapped = findNearestSnapPoint(pts, 154, 157, 20);
    expect(snapped?.frame).toBe(1);

    // Far away from any real point returns null
    expect(findNearestSnapPoint(pts, 250, 120, 20)).toBeNull();

    // Missing data detection reports frame 2 accurately instead of interpolating
    const notice = detectMissingDataAtTime(samples, QUANTITY_MAP.y_t, 0.51);
    expect(notice).not.toBeNull();
    expect(notice?.frame).toBe(2);
    expect(notice?.kind).toBe("missing-frame");
    expect(notice?.message).toMatch(/Frame 2.*No mark/i);

    // Stepping with arrow keys skips missing frame 2 cleanly
    const f1 = pts.find((p) => p.frame === 1)!;
    expect(stepInspectedPoint(pts, f1, 1)?.frame).toBe(3);
    expect(stepInspectedPoint(pts, pts.find((p) => p.frame === 3)!, -1)?.frame).toBe(1);
  });

  it("computes Δt, Δx, Δy, secant slopes, derived units, and gap warnings accurately", () => {
    const pts = buildVideoInspectedPoints({
      quantity: QUANTITY_MAP.y_t,
      series,
      rect,
      viewport: vp,
      baseSamples: samples,
    });
    const a = pts[0]!; // frame 0: t=0, y=1
    const b = pts[3]!; // frame 4: t=1, y=9

    const cmp = compareInspectedPoints(a, b, samples);
    expect(cmp.dt).toBeCloseTo(1.0, 10);
    expect(cmp.dx).toBeCloseTo(1.0, 10);
    expect(cmp.dy).toBeCloseTo(8.0, 10);
    expect(cmp.meaningfulSlope).toBe(true);
    expect(cmp.slope).toBeCloseTo(8.0, 10);
    expect(cmp.slopeUnit).toBe("m/s");
    expect(cmp.slopeLabel).toBe("Δy / Δt");
    expect(cmp.hasGapBetween).toBe(true); // frame 2 missing between 0 and 4

    // Clipboard text includes values, Δ, slope, and gap note
    const ptText = formatPointClipboard(a);
    expect(ptText).toContain("Frame 0");
    expect(ptText).toContain("Ball A");
    const cmpText = formatComparisonClipboard(cmp);
    expect(cmpText).toContain("Δy / Δt");
    expect(cmpText).toContain("m/s");
    expect(cmpText).toMatch(/missing/i);

    // Zero Δx produces null slope instead of Infinity/NaN
    const sameX: InspectedPoint = { ...a, key: "1:same", y: 5.0 };
    const vertical = compareInspectedPoints(a, sameX);
    expect(vertical.meaningfulSlope).toBe(false);
    expect(vertical.slope).toBeNull();
  });

  it("derives physical secant slope units cleanly", () => {
    expect(deriveSlopeUnit("m", "s")).toBe("m/s");
    expect(deriveSlopeUnit("m/s", "s")).toBe("m/s²");
    expect(deriveSlopeUnit("px/s", "s")).toBe("px/s²");
    expect(deriveSlopeUnit("kg·m/s", "s")).toBe("N");
    expect(deriveSlopeUnit("m", "m")).toBe("");
    expect(deriveSlopeUnit("rad/s", "s")).toBe("rad/s²");
  });

  it("preserves raw values for fit residuals and never silently substitutes smoothed estimates", () => {
    const rows = trackRows(ORANGE_AUTO, 1)!;
    const rawSamples = rowsToSamples(rows, "raw");
    const smoothedSeries = measurementSeries({
      rows,
      quantity: "vy_t",
      view: "smoothed",
      showSigma: true,
      id: "1",
      label: "Orange",
      color: "#f47230",
      breaks: [],
    });

    const flatFit: CurveFit = {
      target: "Vy",
      model: "Linear",
      count: 20,
      reference_s: 0,
      c0: 0,
      c1: 0,
      c2: 0,
      rms: 0.1,
      unit: "m/s",
      slope_unit: "m/s²",
      curvature_unit: "m/s³",
      degrees_of_freedom: 18,
      r_squared: 0.9,
      slope_se: 0.01,
      second_derivative: null,
      second_derivative_se: null,
    };

    const bigVp: ViewportBounds = { xMin: -1, xMax: 10, yMin: -50, yMax: 50 };
    const pts = buildVideoInspectedPoints({
      quantity: QUANTITY_MAP.vy_t,
      series: smoothedSeries,
      rect,
      viewport: bigVp,
      curveFit: flatFit,
      baseSamples: rawSamples,
      originalByObject: new Map([["1", rawSamples]]),
    });

    // Pick a point where smoothed vy differs from raw vy
    const diffPt = pts.find(
      (p) => p.rawY !== null && p.smoothedY !== null && Math.abs(p.rawY - p.smoothedY) > 1e-4
    );
    expect(diffPt).toBeDefined();
    // Residual must be raw - fit(t) = raw - 0 = raw, NEVER smoothed - fit(t)
    expect(diffPt!.residual).toBeCloseTo(diffPt!.rawY!, 10);
    expect(Math.abs(diffPt!.residual! - diffPt!.smoothedY!)).toBeGreaterThan(1e-4);
    expect(diffPt!.sigmaY).not.toBeNull();
  });

  it("builds simulation points cleanly with viewport filtering", () => {
    const pts = buildSimInspectedPoints({
      input: {
        series: [
          {
            id: "y",
            label: "Height y",
            color: "#f47230",
            style: "line",
            ts: [0, 0.5, 1.0, 1.5],
            xs: [0, 0.5, 1.0, 1.5],
            ys: [1, 2, 3, 4],
          },
        ],
        x: { sym: { base: "t" }, unit: "s" },
        y: { sym: { base: "y" }, unit: "m" },
        cursorT: null,
        hoverT: null,
        dataVersion: 1,
      },
      rect,
      viewport: { xMin: 0.4, xMax: 1.1, yMin: 0, yMax: 5 },
    });
    expect(pts.map((p) => p.t)).toEqual([0.5, 1.0]);
  });
});

describe("impact markers, zoomed rendering, and zoomed graph export", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { devicePixelRatio: 2 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const samples: Sample[] = Array.from({ length: 21 }, (_, i) => {
    const t = i * 0.05;
    // Bounce at frame 10 (t = 0.5 s)
    const y = i <= 10 ? 1 - 2 * t : 2 * (t - 0.5);
    const vy = i < 10 ? -2 : i > 10 ? 2 : 0;
    return makeSample(i, t, t, y, vy);
  });

  it("extracts impact markers from tracks[].impact_frames cleanly", () => {
    const syntheticMeasurements = {
      tracks: [
        {
          track: 1,
          impact_frames: [10],
          samples: samples.map((s) => ({
            frame: s.frame,
            t_s: s.t_s,
            position: s.position_m,
            position_sigma: null,
            raw_velocity: s.velocity_m_s,
            velocity: s.velocity_m_s,
            velocity_sigma: null,
            raw_acceleration: null,
            acceleration: null,
            acceleration_sigma: null,
            status: "fit" as const,
            window_used: 5,
          })),
        },
      ],
    } as unknown as Measurements;

    const extracted = extractImpactMarkers(
      syntheticMeasurements,
      [1],
      new Map([[1, "Ball"]])
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0]).toMatchObject({ frame: 10, t_s: 0.5, trackId: 1, trackLabel: "Ball" });
  });

  it("renders impact markers on time plots, omits them on y(x), and preserves fit selection under zoom", () => {
    const rec = { texts: [] as string[], lineDashes: [] as number[][], arcs: 0, rects: 0 };
    const canvas = { width: 0, height: 0, getContext: () => mockCanvasContext(rec) } as unknown as HTMLCanvasElement;
    const renderer = new GraphRenderer(canvas);
    renderer.resize(640, 360);

    const curveFit: CurveFit = {
      target: "Y",
      model: "Linear",
      count: 10,
      reference_s: 0,
      c0: 1,
      c1: -2,
      c2: 0,
      rms: 0.01,
      unit: "m",
      slope_unit: "m/s",
      curvature_unit: "m/s²",
      degrees_of_freedom: 8,
      r_squared: 0.999,
      slope_se: 0.001,
      second_derivative: null,
      second_derivative_se: null,
    };

    const baseState: GraphRenderState = {
      quantity: QUANTITY_MAP.y_t,
      series: [{ id: "1", label: "Ball", color: "#f47230", samples }],
      currentFrame: 5,
      hoveredFrame: null,
      fit: null,
      curveFit,
      fitRange: { first: 0, last: 9 },
      showResiduals: true,
      dragSelectX: null,
      pointerCanvas: null,
      baseSamples: samples,
      impactMarkers: [{ frame: 10, t_s: 0.5, trackLabel: "Ball" }],
      viewport: { xMin: 0.2, xMax: 0.8, yMin: -0.2, yMax: 1.0 },
    };

    renderer.render(baseState);
    const bounds = renderer.getMainBounds()!;
    expect(bounds.xMin).toBeCloseTo(0.2, 10);
    expect(bounds.xMax).toBeCloseTo(0.8, 10);
    expect(bounds.yMin).toBeCloseTo(-0.2, 10);
    expect(bounds.yMax).toBeCloseTo(1.0, 10);

    // Auto bounds remain full data range despite local inspector viewport
    const auto = renderer.getAutoBounds()!;
    expect(auto.xMin).toBeLessThan(0.1);
    expect(auto.xMax).toBeGreaterThan(0.9);

    // Impact marker label and dashed stroke drawn on time plot
    expect(rec.texts).toContain("Δv?");
    expect(rec.lineDashes.some((d) => d.length === 2 && d[0] === 3 && d[1] === 3)).toBe(true);

    // On y(x) trajectory plot, time-based impact markers must NOT be drawn
    rec.texts.length = 0;
    renderer.render({ ...baseState, quantity: QUANTITY_MAP.y_x, curveFit: null, showResiduals: false });
    expect(rec.texts).not.toContain("Δv?");
  });

  it("exports SVG honoring custom zoomed viewport bounds, grid/marker toggles, and impact markers", () => {
    const basePayload: GraphExportPayload = {
      experimentTitle: "Collision Lab",
      subtitle: "Ball",
      quantity: QUANTITY_MAP.y_t,
      series: [{ id: "1", label: "Ball", color: "#f47230", samples }],
      fit: null,
      fitRange: { first: 0, last: 9 },
      viewport: { xMin: 0.45, xMax: 0.55, yMin: -0.05, yMax: 0.25 },
      impactMarkers: [
        { frame: 10, t_s: 0.5, trackLabel: "Ball" },
        { frame: 2, t_s: 0.1, trackLabel: "Ball" }, // outside zoomed viewport
      ],
    };

    const zoomedSvg = buildGraphSvg(basePayload);
    // Only the visible impact marker (frame 10 at t=0.5) is emitted
    const impactPath = zoomedSvg.match(/<path class="impact-marker" d="([^"]+)"/)?.[1] ?? "";
    const impactSegments = impactPath.match(/M[\d.]+/g) ?? [];
    expect(impactSegments).toHaveLength(1);
    expect(zoomedSvg).toContain('<text class="impact-label"');
    // Zoomed range ticks include fine precision (0.48 / 0.50 / 0.52) matching step 0.02
    expect(zoomedSvg).toContain(">0.50<");
    expect(zoomedSvg).toContain("clip-path");

    // Toggling off grid and markers removes gridlines and data circles
    const minimalSvg = buildGraphSvg({ ...basePayload, showGrid: false, showMarkers: false });
    expect(minimalSvg).not.toContain('stroke-opacity="0.06"');
    expect(minimalSvg.match(/<circle /g)).toBeNull();
  });

  it("formats zoomed high-precision ticks without colliding labels", () => {
    expect(formatTick(0.4125, 0.0005)).toBe("0.4125");
    expect(formatTick(-0.00025, 0.00005)).toBe("−0.00025");
    expect(formatTick(0.0000123, 0.000001)).not.toBe(formatTick(0.0000133, 0.000001));
  });

  it("supports custom viewport bounds and coordinate inverse on simulation PlotRenderer", () => {
    const rec = { texts: [] as string[], lineDashes: [] as number[][], arcs: 0, rects: 0 };
    const layerCanvas = { width: 0, height: 0, getContext: () => mockCanvasContext(rec) };
    vi.stubGlobal("document", {
      createElement: () => layerCanvas,
      querySelector: () => null,
      documentElement: {},
    });
    const canvas = { width: 0, height: 0, getContext: () => mockCanvasContext(rec) } as unknown as HTMLCanvasElement;
    const renderer = new PlotRenderer(canvas);
    renderer.resize(600, 320);

    renderer.render({
      series: [
        {
          id: "y",
          label: "y",
          color: "#f47230",
          style: "line",
          ts: [0, 1, 2, 3],
          xs: [0, 1, 2, 3],
          ys: [0, 2, 8, 18],
        },
      ],
      x: { sym: { base: "t" }, unit: "s" },
      y: { sym: { base: "y" }, unit: "m" },
      xRange: [0, 3],
      cursorT: null,
      hoverT: null,
      dataVersion: 1,
      viewport: { xMin: 0.5, xMax: 1.5, yMin: 0, yMax: 5 },
      showGrid: true,
      showMarkers: true,
    });

    expect(renderer.layout?.xMin).toBeCloseTo(0.5, 10);
    expect(renderer.layout?.xMax).toBeCloseTo(1.5, 10);
    expect(renderer.getAutoBounds()?.xMax).toBeCloseTo(3, 10);

    const pt = renderer.dataToCanvas(1.0, 2.5)!;
    const back = renderer.canvasToData(pt.x, pt.y)!;
    expect(back.x).toBeCloseTo(1.0, 10);
    expect(back.y).toBeCloseTo(2.5, 10);
  });

  it("repositions tooltips away from container edges so they never clip", () => {
    const container = { width: 600, height: 400 };
    const tip = { width: 200, height: 100 };

    // Near top-left: places right & below anchor
    const tl = computeTooltipPosition({ x: 80, y: 80 }, tip, container, 10, 14);
    expect(tl.left).toBe(94);
    expect(tl.top).toBe(94);

    // Near bottom-right: flips left & above anchor, stays inside bounds
    const br = computeTooltipPosition({ x: 560, y: 370 }, tip, container, 10, 14);
    expect(br.left).toBeLessThan(560 - tip.width);
    expect(br.top).toBeLessThan(370 - tip.height);
    expect(br.left).toBeGreaterThanOrEqual(10);
    expect(br.top).toBeGreaterThanOrEqual(10);
  });
});

describe("inspectorState: session persistence and incompatible state clearing", () => {
  afterEach(() => {
    graphInspector.clearAll();
  });

  it("remembers navigation per graph, clears on incompatible compatKey, and clears on session close", () => {
    const vp: ViewportBounds = { xMin: 0.2, xMax: 0.6, yMin: -2, yMax: 4 };
    graphInspector.open({ kind: "video", sessionId: 42, slot: "primary" });
    expect(graphInspector.isOpen).toBe(true);

    graphInspector.saveState("video:42:primary:y_t", {
      viewport: vp,
      historyEntries: [vp],
      historyIndex: 0,
      mode: "box-zoom",
      snapToPoints: false,
      axisLock: { x: false, y: true },
      showGrid: true,
      showMarkers: false,
      sidebarOpen: true,
      compatKey: "m:y_t",
    });

    const loaded = graphInspector.loadState("video:42:primary:y_t", "m:y_t");
    expect(loaded?.viewport).toEqual(vp);
    expect(loaded?.mode).toBe("box-zoom");
    expect(loaded?.axisLock.y).toBe(true);

    // Calibration / unit change invalidates saved viewport
    expect(graphInspector.loadState("video:42:primary:y_t", "px:y_t")).toBeNull();

    // Closing session clears both cache and open modal for that session
    graphInspector.saveState("video:42:secondary:vy_t", {
      viewport: vp,
      historyEntries: [vp],
      historyIndex: 0,
      mode: "inspect",
      snapToPoints: true,
      axisLock: { x: false, y: false },
      showGrid: true,
      showMarkers: true,
      sidebarOpen: true,
      compatKey: "m:vy_t",
    });
    graphInspector.clearSession(42);
    expect(graphInspector.isOpen).toBe(false);
    expect(graphInspector.loadState("video:42:secondary:vy_t", "m:vy_t")).toBeNull();
  });
});
