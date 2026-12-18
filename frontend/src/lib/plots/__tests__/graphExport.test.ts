import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CurveFit, Measurements, Point, Sample } from "../../adapter/types";
import ballTossSigmaJson from "../../measure/__tests__/fixtures/ball-toss-sigma.json";
import clip3PxJson from "../../measure/__tests__/fixtures/clip3-px-excerpt.json";
import orangeAutoJson from "../../measure/__tests__/fixtures/tutorial-orange-auto.json";
import orangeBreakJson from "../../measure/__tests__/fixtures/tutorial-orange-break39.json";
import {
  heldRawFrames,
  measureSpec,
  measurementSeries,
  rowsToSamples,
  trackRows,
  withLengthUnit,
  type MeasurementView,
  type PointDetail,
  type SigmaXY,
} from "../../measure/measurements";
import { buildGraphSvg, type GraphExportPayload } from "../graphExport";
import {
  bandRuns,
  boundaryTime,
  connectedRuns,
  detailStatusText,
  drawOrder,
  GraphRenderer,
  legendSeries,
  seriesPoints,
  sigmaKeyLabel,
  type GraphRenderState,
  type PlotSeries,
} from "../graphRenderer";
import { QUANTITY_MAP, type QuantityId } from "../metrics";
import { formatMinus } from "../../utils/format";

const ORANGE_AUTO = orangeAutoJson as unknown as Measurements;
const ORANGE_BREAK39 = orangeBreakJson as unknown as Measurements;
const BALL_TOSS_SIGMA = ballTossSigmaJson as unknown as Measurements;
const CLIP3_PX = clip3PxJson as unknown as Measurements;

const ORANGE = "#f47230";
const BLUE = "#257de0";

function sample(frame: number, t: number, y: number | null, vy: number | null = null): Sample {
  const p = (v: number | null): Point | null => (v === null ? null : { x: frame * 0.1, y: v });
  return {
    frame,
    t_s: t,
    position_m: p(y),
    velocity_m_s: p(vy),
    acceleration_m_s2: null,
    speed_m_s: null,
    momentum_kg_m_s: null,
    kinetic_j: null,
    angular_momentum_kg_m2_s: null,
    angle_rad: null,
    omega_rad_s: null,
    alpha_rad_s2: null,
  };
}

/** y = 1 − 2t² on frames 0…n−1, 0.1 s apart; `nulls` have no mark. */
function parabola(n: number, nulls: number[] = []): Sample[] {
  return Array.from({ length: n }, (_, i) => {
    const t = i * 0.1;
    return sample(i, t, nulls.includes(i) ? null : 1 - 2 * t * t, nulls.includes(i) ? null : -4 * t);
  });
}

function payload(series: PlotSeries[], extra: Partial<GraphExportPayload> = {}): GraphExportPayload {
  return {
    experimentTitle: "Ball Toss",
    subtitle: "Ball",
    quantity: QUANTITY_MAP.y_t,
    series,
    fit: null,
    fitRange: null,
    ...extra,
  };
}

const count = (svg: string, re: RegExp) => (svg.match(re) ?? []).length;
const polylines = (svg: string) => count(svg, /<polyline /g);
const barFrames = (svg: string) =>
  [...svg.matchAll(/class="sigma-bar" data-frame="(\d+)"/g)].map((m) => Number(m[1]));
const heldFrames = (svg: string) => [...svg.matchAll(/class="held" data-frame="(\d+)"/g)].map((m) => Number(m[1]));
/** "± 0" or "±0" (but not "± 0.012"): an uncertainty must never be shown as zero. */
const ZERO_SIGMA = /±\s?0(?![.,]\d)/;

/** Measurement-view series for every track of a fixture, as the graph would request them. */
function fixtureSeries(
  m: Measurements,
  quantity: QuantityId,
  view: MeasurementView,
  showSigma: boolean,
  breaks: number[] = []
): PlotSeries[] {
  return m.tracks.flatMap((t, i) =>
    measurementSeries({
      rows: t.samples,
      quantity,
      view,
      showSigma,
      id: String(t.track),
      label: i === 0 ? "Orange" : "Blue",
      color: i === 0 ? ORANGE : BLUE,
      breaks,
    })
  );
}

describe("graph export: segments", () => {
  it("splits a polyline at a null sample", () => {
    const svg = buildGraphSvg(payload([{ id: "1", label: "Ball", color: ORANGE, samples: parabola(10, [4]) }]));
    expect(polylines(svg)).toBe(2);
  });

  it("splits a polyline at a breakBefore frame, for data and smoothed series alike", () => {
    const samples = parabola(10);
    const whole = buildGraphSvg(payload([{ id: "1", label: "Ball", color: ORANGE, samples }]));
    expect(polylines(whole)).toBe(1);

    const data = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, breakBefore: new Set([5]) }])
    );
    expect(polylines(data)).toBe(2);

    const smoothed = buildGraphSvg(
      payload([{ id: "1:smoothed", label: "Ball", color: ORANGE, samples, role: "smoothed", breakBefore: new Set([5]) }])
    );
    expect(polylines(smoothed)).toBe(2);
    // Neither run contains both sides of the break
    const runs = [...smoothed.matchAll(/points="([^"]+)"/g)].map((m) => m[1]!.split(" ").length);
    expect(runs.sort()).toEqual([5, 5]);
  });

  it("never joins across a break or a null in the shared point helpers", () => {
    const ser: PlotSeries = {
      id: "s",
      label: "S",
      color: ORANGE,
      samples: parabola(8, [2]),
      breakBefore: new Set([5]),
      sigma: new Map<number, SigmaXY>([
        [0, { x: null, y: 0.1 }],
        [1, { x: null, y: 0.1 }],
        [3, { x: null, y: 0.1 }],
        [4, { x: null, y: 0 }], // non-positive: treated as unavailable, never zero
        [5, { x: null, y: 0.1 }],
        [6, { x: null, y: 0.1 }],
      ]),
    };
    const pts = seriesPoints(ser, QUANTITY_MAP.y_t);
    expect(pts.map((p) => p.frame)).toEqual([0, 1, 3, 4, 5, 6, 7]);
    expect(pts.filter((p) => p.segStart).map((p) => p.frame)).toEqual([0, 3, 5]);
    expect(pts.find((p) => p.frame === 4)!.sy).toBeNull();
    expect(connectedRuns(pts).map((r) => r.map((p) => p.frame))).toEqual([[0, 1], [3, 4], [5, 6, 7]]);
    expect(bandRuns(pts).map((r) => r.map((p) => p.frame))).toEqual([[0, 1], [3], [5, 6]]);
    // Cached per series object: the same array comes back while nothing changed
    expect(seriesPoints(ser, QUANTITY_MAP.y_t)).toBe(pts);
  });

  it("draws dashed boundary lines between segments on time plots only", () => {
    const samples = parabola(10);
    const boundaries = [{ frame: 5, t_s: 0.5 }];
    const svg = buildGraphSvg(payload([{ id: "1", label: "Ball", color: ORANGE, samples }], { boundaries }));
    expect(svg).toMatch(/<path class="boundary" d="M[\d.]+ \d+V\d+" [^>]*stroke-dasharray="4 4"/);
    expect(svg).toContain(">break</text>");
    // Halfway between frame 4 and the break frame
    expect(boundaryTime(boundaries[0]!, samples)).toBeCloseTo(0.45, 9);

    const traj = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples }], { quantity: QUANTITY_MAP.y_x, boundaries })
    );
    expect(traj).not.toContain('class="boundary"');
  });
});

describe("graph export: uncertainty", () => {
  const samples = parabola(8);
  const sigma = new Map<number, SigmaXY>([
    [0, { x: null, y: 0.08 }],
    [1, { x: null, y: 0.08 }],
    [2, { x: null, y: 0.08 }],
    // 3: no uncertainty from Rust
    [4, { x: null, y: 0.08 }],
    [5, { x: null, y: 0.08 }],
    [6, { x: null, y: 0.08 }],
    [7, { x: null, y: 0.08 }],
  ]);

  it("draws error bars only where sigma exists and never prints ± 0", () => {
    const svg = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma }], { uncertainty: "bars", styleKey: ["sigma"] })
    );
    expect(barFrames(svg)).toEqual([0, 1, 2, 4, 5, 6, 7]);
    expect(svg).not.toContain('data-frame="3"');
    expect(svg).not.toMatch(ZERO_SIGMA);
    // Caps (H segments) on bars longer than the marker
    expect(svg).toMatch(/class="sigma-bar" data-frame="0" d="M[\d.]+ [\d.]+V[\d.]+M[\d.]+ [\d.]+H/);
    expect(svg).toContain(">±1σ</text>");
  });

  it("hides uncertainty when the payload does not ask for it", () => {
    const svg = buildGraphSvg(payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma }]));
    expect(svg).not.toContain("sigma-bar");
    expect(svg).not.toContain("sigma-band");
  });

  it("renders a band as a path split where sigma is missing", () => {
    const svg = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma }], { uncertainty: "band" })
    );
    const band = /<path class="sigma-band" d="([^"]+)"/.exec(svg);
    expect(band).not.toBeNull();
    // Frames 0–2 and 4–7: two closed shapes, no bars needed
    expect(count(band![1]!, /Z/g)).toBe(2);
    expect(barFrames(svg)).toEqual([]);
  });

  it("gives a lone point of a band an error bar instead", () => {
    const lone = new Map<number, SigmaXY>([
      [0, { x: null, y: 0.08 }],
      [1, { x: null, y: 0.08 }],
      [3, { x: null, y: 0.08 }],
    ]);
    const svg = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma: lone }], { uncertainty: "band" })
    );
    expect(count(/<path class="sigma-band" d="([^"]+)"/.exec(svg)![1]!, /Z/g)).toBe(1);
    expect(barFrames(svg)).toEqual([3]);
  });

  it("widens the y range so error bars are not clipped", () => {
    const big = new Map<number, SigmaXY>(samples.map((s) => [s.frame, { x: null, y: 2 }]));
    const plain = buildGraphSvg(payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma: big }]));
    const withBars = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma: big }], { uncertainty: "bars" })
    );
    const ticks = (svg: string) =>
      [...svg.matchAll(/text-anchor="end" font-size="11" fill="#76767d">([^<]+)</g)].map((m) =>
        Number(m[1]!.replace("−", "-"))
      );
    expect(Math.max(...ticks(withBars))).toBeGreaterThan(Math.max(...ticks(plain)));
    expect(Math.min(...ticks(withBars))).toBeLessThan(Math.min(...ticks(plain)));
  });

  it("says so in the key when every bar hides under its marker or none exists", () => {
    const tiny = new Map<number, SigmaXY>(samples.map((s) => [s.frame, { x: null, y: 1e-6 }]));
    const hidden = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma: tiny }], { uncertainty: "bars", styleKey: ["sigma"] })
    );
    expect(hidden).toContain(">±1σ smaller than markers</text>");
    const none = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples, sigma: new Map() }], {
        uncertainty: "bars",
        styleKey: ["sigma"],
      })
    );
    expect(none).toContain(">±1σ not available</text>");
    expect(sigmaKeyLabel("visible")).toBe("±1σ");
  });
});

describe("graph export: measurement view styles", () => {
  it("draws kept raw values as hollow markers and overlays beneath the estimate", () => {
    const raw = parabola(8);
    const est = parabola(8);
    const series: PlotSeries[] = [
      { id: "1:raw", label: "Ball (raw)", color: ORANGE, samples: raw, role: "raw-overlay" },
      { id: "1:smoothed", label: "Ball", color: ORANGE, samples: est, role: "smoothed", heldRaw: new Set([3, 4]) },
    ];
    expect(drawOrder([...series].reverse()).map((s) => s.role)).toEqual(["raw-overlay", "smoothed"]);
    expect(legendSeries(series).map((s) => s.id)).toEqual(["1:smoothed"]);

    const svg = buildGraphSvg(payload(series, { styleKey: ["raw", "smoothed", "held"] }));
    expect(heldFrames(svg)).toEqual([3, 4]);
    expect(svg).toMatch(/<circle class="held" data-frame="3" [^>]*fill="#ffffff" stroke="#f47230"/);
    // Overlay first (beneath), smoothed dots after; the legend is not shown for one object
    expect(svg.indexOf('class="raw-overlay"')).toBeLessThan(svg.indexOf('class="smoothed"'));
    expect(svg).not.toContain("Ball (raw)");
    expect(svg).toContain(">Kept raw</text>");
    // 7 smoothed dots minus 2 kept raw
    const smoothedGroup = /<g class="smoothed"[^>]*>(.*?)<\/g>/.exec(svg)![1]!;
    expect(count(smoothedGroup, /<circle /g)).toBe(6);
  });

  it("renders provenance notes escaped, under the subtitle", () => {
    const svg = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples: parabola(6) }], {
        notes: ['Fits use the <original> measurements & "raw" marks', "", "Smoothed · window ≤ 11"],
      })
    );
    expect(svg).toContain(
      '<text class="note" x="48" y="87" font-size="11" fill="#76767d">Fits use the &lt;original&gt; measurements &amp; &quot;raw&quot; marks</text>'
    );
    expect(svg).toContain(">Smoothed · window ≤ 11</text>");
    expect(svg).not.toContain("<original>");
    // Blank notes are dropped; the plot moves down one line per note
    expect(count(svg, /class="note"/g)).toBe(2);
  });

  it("labels pixel quantities in px on both axes", () => {
    const vy = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples: parabola(6) }], {
        quantity: withLengthUnit(QUANTITY_MAP.vy_t, "px"),
      })
    );
    expect(vy).toContain(">px/s</tspan>");
    expect(vy).not.toContain(">m/s</tspan>");
    const traj = buildGraphSvg(
      payload([{ id: "1", label: "Ball", color: ORANGE, samples: parabola(6) }], {
        quantity: withLengthUnit(QUANTITY_MAP.y_x, "px"),
      })
    );
    expect(count(traj, />px<\/tspan>/g)).toBe(2);
    expect(traj).not.toContain(">m</tspan>");
  });

  it("draws the fit from the original measurements, not the plotted estimate", () => {
    const fit: CurveFit = {
      target: "Vy",
      model: "Linear",
      count: 6,
      reference_s: 0,
      c0: 0,
      c1: -4,
      c2: 0,
      rms: 0.01,
      unit: "m/s",
      slope_unit: "m/s²",
      curvature_unit: "m/s³",
      degrees_of_freedom: 4,
      r_squared: 0.999,
      slope_se: 0.01,
      second_derivative: null,
      second_derivative_se: null,
    };
    const estimate = parabola(10);
    // The original measurement has no velocity at frame 2, so the fit starts at frame 3
    const original = parabola(10).map((s) => (s.frame === 2 ? { ...s, velocity_m_s: null } : s));
    const series: PlotSeries[] = [{ id: "1:smoothed", label: "Ball", color: ORANGE, samples: estimate, role: "smoothed" }];
    const base = { quantity: QUANTITY_MAP.vy_t, curveFit: fit, fitRange: { first: 2, last: 8 } };
    const fitStart = (svg: string) =>
      Number(/<polyline fill="none" stroke="#1d1d1f"[^>]*points="([\d.]+),/.exec(svg)![1]);
    const withBase = buildGraphSvg(payload(series, { ...base, baseSamples: original }));
    const withoutBase = buildGraphSvg(payload(series, base));
    expect(fitStart(withBase)).toBeGreaterThan(fitStart(withoutBase));
  });
});

describe("graph export with real engine rows", () => {
  const orangeRows = trackRows(ORANGE_AUTO, 1)!;

  it("tutorial ay(t), both views with ±1σ bars: held bounce frames, no bars without sigma", () => {
    const series = fixtureSeries(ORANGE_AUTO, "ay_t", "both", true);
    expect(series.map((s) => s.role)).toEqual(["raw-overlay", "smoothed"]);
    const svg = buildGraphSvg(
      payload(series, {
        quantity: QUANTITY_MAP.ay_t,
        uncertainty: "bars",
        styleKey: ["raw", "smoothed", "held", "sigma"],
        baseSamples: rowsToSamples(orangeRows, "raw"),
      })
    );
    // Rust withheld smoothing at the bounce (poor_fit 37–40): kept raw, hollow
    const held = heldFrames(svg);
    expect(held).toEqual([...heldRawFrames(orangeRows, measureSpec("ay_t")!)].sort((a, b) => a - b));
    expect(held).toEqual(expect.arrayContaining([37, 38, 39, 40]));

    // Bars exactly where Rust gave an acceleration sigma
    const withSigma = orangeRows.filter((r) => r.acceleration_sigma !== null).map((r) => r.frame);
    expect(barFrames(svg)).toEqual(withSigma);
    for (const f of [5, 6, 37, 38, 39, 40, 58, 59]) expect(barFrames(svg)).not.toContain(f);
    expect(svg).not.toMatch(ZERO_SIGMA);
    // The bounce spike sets the range, so the ~0.015 m/s² bars hide under the dots
    expect(svg).toContain(">±1σ smaller than markers</text>");
    expect(svg).not.toContain("Orange (raw)");
  });

  it("tutorial with a break at 39: dashed boundary and lines split there", () => {
    const rows = trackRows(ORANGE_BREAK39, 1)!;
    const boundaries = [{ frame: 39, t_s: rows.find((r) => r.frame === 39)!.t_s }];
    const unbroken = buildGraphSvg(payload(fixtureSeries(ORANGE_BREAK39, "y_t", "raw", false)));
    const broken = buildGraphSvg(
      payload(fixtureSeries(ORANGE_BREAK39, "y_t", "raw", false, [39]), { boundaries })
    );
    // Positions exist on both sides of the break, so only the break splits the line
    expect(polylines(unbroken)).toBe(1);
    expect(polylines(broken)).toBe(2);
    expect(broken).toContain('class="boundary"');

    const vy = buildGraphSvg(
      payload(fixtureSeries(ORANGE_BREAK39, "vy_t", "smoothed", true, [39]), {
        quantity: QUANTITY_MAP.vy_t,
        uncertainty: "band",
        boundaries,
      })
    );
    const band = /<path class="sigma-band" d="([^"]+)"/.exec(vy)![1]!;
    // One band per segment: the null velocities at 38 and 39 and the break split it
    expect(count(band, /Z/g)).toBe(2);
    expect(vy).not.toMatch(ZERO_SIGMA);
  });

  it("uncalibrated clip: px units, one legend entry per object, a band per object", () => {
    expect(CLIP3_PX.length_unit).toBe("px");
    const series = fixtureSeries(CLIP3_PX, "vx_t", "both", true);
    expect(series).toHaveLength(4);
    const svg = buildGraphSvg(
      payload(series, {
        quantity: withLengthUnit(QUANTITY_MAP.vx_t, CLIP3_PX.length_unit),
        uncertainty: "band",
        styleKey: ["raw", "smoothed", "held", "sigma"],
      })
    );
    expect(svg).toContain(">px/s</tspan>");
    expect(svg).not.toContain(">m/s</tspan>");
    expect(count(svg, /class="sigma-band"/g)).toBe(2);
    // Legend: Orange and Blue once each, never their raw overlays
    expect(count(svg, />Orange<\/text>/g)).toBe(1);
    expect(count(svg, />Blue<\/text>/g)).toBe(1);
    expect(svg).not.toContain("(raw)");
  });

  it("trajectory with ±1σ: always bars, x and y", () => {
    const svg = buildGraphSvg(
      payload(fixtureSeries(BALL_TOSS_SIGMA, "y_x", "raw", true), {
        quantity: QUANTITY_MAP.y_x,
        uncertainty: "band",
      })
    );
    expect(svg).not.toContain("sigma-band");
    const marked = trackRows(BALL_TOSS_SIGMA, 1)!.filter((r) => r.position !== null).map((r) => r.frame);
    expect(barFrames(svg)).toEqual(marked);
    // Horizontal (x) bars are part of each trajectory bar
    expect(svg).toMatch(/class="sigma-bar" data-frame="\d+" d="M[^"]*V[^"]*M[\d.]+ [\d.]+H/);
  });
});

describe("graph renderer readout", () => {
  /** A 2D context that records drawn text, enough for the renderer in Node. */
  function textContext(texts: string[]) {
    const state: Record<string, unknown> = { font: "10px sans-serif" };
    return new Proxy(state, {
      get(_t, prop: string) {
        if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
        if (prop === "fillText" || prop === "strokeText") return (t: string) => texts.push(t);
        if (prop in state) return state[prop];
        return () => {};
      },
      set(_t, prop: string, v) {
        state[prop] = v;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  }

  function renderTexts(state: GraphRenderState): string[] {
    const texts: string[] = [];
    const ctx = textContext(texts);
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const r = new GraphRenderer(canvas);
    r.resize(640, 360);
    r.render(state);
    return texts;
  }

  beforeEach(() => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const orangeRows = trackRows(ORANGE_AUTO, 1)!;
  const state = (series: PlotSeries[], hoveredFrame: number, extra: Partial<GraphRenderState> = {}): GraphRenderState => ({
    quantity: QUANTITY_MAP.ay_t,
    series,
    currentFrame: 20,
    hoveredFrame,
    fit: null,
    fitRange: null,
    showResiduals: false,
    dragSelectX: null,
    pointerCanvas: null,
    ...extra,
  });

  it("reads out a smoothed frame as value ± σ with its window", () => {
    const texts = renderTexts(state(fixtureSeries(ORANGE_AUTO, "ay_t", "both", true), 30, { uncertainty: "bars" }));
    const row = orangeRows.find((r) => r.frame === 30)!;
    expect(texts).toContain(`Frame 30 · t = ${row.t_s.toFixed(3)} s`);
    expect(texts).toContain("Smoothed");
    expect(texts).toContain(`${row.window_used}-point fit`);
    expect(texts.some((t) => /^−9\.\d+ ± 0\.0\d+$/.test(t))).toBe(true);
    // One combined entry: the frame title appears once although two series share the frame
    expect(texts.filter((t) => t.startsWith("Frame 30"))).toHaveLength(1);
  });

  it("reads out a kept raw frame with no uncertainty as not available, never ± 0", () => {
    const texts = renderTexts(state(fixtureSeries(ORANGE_AUTO, "ay_t", "smoothed", true), 38, { uncertainty: "bars" }));
    expect(texts).toContain("Raw");
    expect(texts).not.toContain("Smoothed");
    expect(texts).toContain("±1σ");
    expect(texts).toContain("not available");
    expect(texts).toContain("Smoothing withheld · poor fit");
    expect(texts.join("\n")).not.toMatch(ZERO_SIGMA);
  });

  it("keeps the existing readout for series without measurement details", () => {
    const texts = renderTexts(
      state([{ id: "1", label: "Ball", color: ORANGE, samples: parabola(10) }], 4, { quantity: QUANTITY_MAP.y_t })
    );
    expect(texts).toContain("Frame 4 · Ball");
    expect(texts).not.toContain("not available");
  });

  it("names statuses in plain words", () => {
    const d = (status: PointDetail["status"], kind: PointDetail["kind"] = "velocity"): PointDetail => ({
      frame: 1,
      t_s: 0.1,
      raw: 1,
      estimate: 1,
      sigma: null,
      status,
      windowUsed: status === "fit" ? 9 : 0,
      kind,
    });
    expect(detailStatusText(d("fit"))).toBe("9-point fit");
    expect(detailStatusText(d("poor_fit"))).toBe("Smoothing withheld · poor fit");
    expect(detailStatusText(d("edge"))).toBe("Raw · segment edge");
    expect(detailStatusText(d("unverified"))).toBe("Raw · noise not verified");
    expect(detailStatusText(d("edge", "position"))).toBe("Original mark");
  });
});

describe("graph renderer layout around the measurement key and caption", () => {
  interface Drawn {
    t: string;
    x: number;
    y: number;
  }

  /** Records drawn text with its position; text is 6 px a character wide. */
  function placedContext(drawn: Drawn[]) {
    const state: Record<string, unknown> = { font: "10px sans-serif" };
    return new Proxy(state, {
      get(_t, prop: string) {
        if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
        if (prop === "fillText") return (t: string, x: number, y: number) => drawn.push({ t, x, y });
        if (prop in state) return state[prop];
        return () => {};
      },
      set(_t, prop: string, v) {
        state[prop] = v;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  }

  function render(state: GraphRenderState, w: number, h: number) {
    const drawn: Drawn[] = [];
    const ctx = placedContext(drawn);
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const r = new GraphRenderer(canvas);
    r.resize(w, h);
    r.render(state);
    return { drawn, bounds: r.getMainBounds()! };
  }

  beforeEach(() => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const base = (series: PlotSeries[], quantity: QuantityId, extra: Partial<GraphRenderState> = {}): GraphRenderState => ({
    quantity: QUANTITY_MAP[quantity],
    series,
    currentFrame: 20,
    hoveredFrame: null,
    fit: null,
    fitRange: null,
    showResiduals: false,
    dragSelectX: null,
    pointerCanvas: null,
    ...extra,
  });

  const KEY = ["raw", "smoothed", "held", "sigma"] as const;
  const KEY_LABELS = ["Raw", "Smoothed", "Kept raw", "±1σ", "±1σ smaller than markers", "±1σ not available"];

  it("raises the y range so the bounce spike clears a wrapped key", () => {
    const series = fixtureSeries(ORANGE_AUTO, "ay_t", "both", true);
    const plain = render(base(series, "ay_t", { uncertainty: "bars" }), 360, 260);
    const keyed = render(base(series, "ay_t", { uncertainty: "bars", styleKey: [...KEY] }), 360, 260);
    expect(keyed.bounds.yMax).toBeGreaterThan(plain.bounds.yMax);

    // The key wrapped (labels on two rows), and the spike's top sits below its last row
    const keyTexts = keyed.drawn.filter((d) => KEY_LABELS.includes(d.t));
    const rows = new Set(keyTexts.map((d) => d.y));
    expect(rows.size).toBe(2);
    const keyBottom = Math.max(...rows) + 7;
    const b = keyed.bounds;
    const peak = Math.max(
      ...trackRows(ORANGE_AUTO, 1)!
        .map((r) => r.raw_acceleration?.y ?? null)
        .filter((v): v is number => v !== null)
    );
    const peakY = b.top + (1 - (peak - b.yMin) / (b.yMax - b.yMin)) * b.height;
    expect(peakY).toBeGreaterThan(keyBottom + 4);
  });

  it("leaves the y range alone when nothing runs under the key", () => {
    // vy falls steadily, so the key's corner (upper right) is empty
    const series = fixtureSeries(ORANGE_AUTO, "vy_t", "both", true);
    const plain = render(base(series, "vy_t", { uncertainty: "bars" }), 640, 300);
    const keyed = render(base(series, "vy_t", { uncertainty: "bars", styleKey: [...KEY] }), 640, 300);
    expect(keyed.bounds.yMax).toBe(plain.bounds.yMax);
  });

  it("puts the caption on its own row under the tick labels", () => {
    const series = fixtureSeries(ORANGE_AUTO, "ay_t", "smoothed", false);
    const caption = "4 points kept raw · smoothing withheld (poor fit)";
    const plain = render(base(series, "ay_t"), 480, 280);
    const captioned = render(base(series, "ay_t", { caption }), 480, 280);
    const drawnCaption = captioned.drawn.find((d) => d.t === caption)!;
    expect(drawnCaption).toBeDefined();
    const b = captioned.bounds;
    // Below the plot and below every x tick label
    expect(drawnCaption.y).toBeGreaterThan(b.top + b.height + 15);
    const tickYs = captioned.drawn.filter((d) => /^[\d.−-]+$/.test(d.t) && d.y > b.top + b.height).map((d) => d.y);
    expect(tickYs.length).toBeGreaterThan(0);
    expect(drawnCaption.y).toBeGreaterThan(Math.max(...tickYs) + 8);
    // The plot gives up one caption row of height for it
    expect(b.height).toBeLessThan(plain.bounds.height);
  });
});

describe("graph renderer readout residual (compare scope)", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function recorder(texts: string[]) {
    const state: Record<string, unknown> = { font: "10px sans-serif" };
    return new Proxy(state, {
      get(_t, prop: string) {
        if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
        if (prop === "fillText") return (t: string) => texts.push(t);
        if (prop in state) return state[prop];
        return () => {};
      },
      set(_t, prop: string, v) {
        state[prop] = v;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  }

  const flatFit: CurveFit = {
    target: "Vy",
    model: "Linear",
    count: 60,
    reference_s: 0,
    c0: 0,
    c1: 0,
    c2: 0,
    rms: 1,
    unit: "px/s",
    slope_unit: "px/s²",
    curvature_unit: "px/s³",
    degrees_of_freedom: 58,
    r_squared: 0.5,
    slope_se: 0.1,
    second_derivative: null,
    second_derivative_se: null,
  };

  const residualText = (v: number) => (Math.abs(v) < 1e-3 ? v.toFixed(5).replace("-", "−") : formatMinus(v, 4));

  it("uses the hovered object's own original measurements", () => {
    const quantity = withLengthUnit(QUANTITY_MAP.vy_t, CLIP3_PX.length_unit);
    const series = fixtureSeries(CLIP3_PX, "vy_t", "smoothed", true);
    const rows1 = trackRows(CLIP3_PX, 1)!;
    const rows2 = trackRows(CLIP3_PX, 2)!;
    const originals = new Map([
      ["1", rowsToSamples(rows1, "raw")],
      ["2", rowsToSamples(rows2, "raw")],
    ]);
    const frame = 150;
    const raw1 = rows1.find((r) => r.frame === frame)!.raw_velocity!.y;
    const raw2 = rows2.find((r) => r.frame === frame)!.raw_velocity!.y;
    expect(residualText(raw1)).not.toBe(residualText(raw2));

    const texts: string[] = [];
    const canvas = { width: 0, height: 0, getContext: () => recorder(texts) } as unknown as HTMLCanvasElement;
    const r = new GraphRenderer(canvas);
    r.resize(640, 360);
    const state: GraphRenderState = {
      quantity,
      series,
      currentFrame: 120,
      hoveredFrame: null,
      fit: null,
      curveFit: flatFit,
      fitRange: null,
      showResiduals: false,
      dragSelectX: null,
      pointerCanvas: null,
      baseSamples: originals.get("1"),
      originalByObject: originals,
      uncertainty: "bars",
    };
    r.render(state);
    // Point at Blue's (object 2) smoothed point on that frame
    const b = r.getMainBounds()!;
    const row2 = rows2.find((x) => x.frame === frame)!;
    const px = b.left + ((row2.t_s - b.xMin) / (b.xMax - b.xMin)) * b.width;
    const py = b.top + (1 - (row2.velocity!.y - b.yMin) / (b.yMax - b.yMin)) * b.height;
    texts.length = 0;
    r.render({ ...state, hoveredFrame: frame, pointerCanvas: { x: px, y: py } });
    expect(texts.some((t) => t.startsWith(`Frame ${frame} · Blue`))).toBe(true);
    expect(texts).toContain("Residual");
    expect(texts).toContain(residualText(raw2 - 0));
    expect(texts).not.toContain(residualText(raw1));

    // An object without original measurements gets no residual rather than another's
    texts.length = 0;
    r.render({
      ...state,
      hoveredFrame: frame,
      pointerCanvas: { x: px, y: py },
      originalByObject: new Map([["1", originals.get("1")!]]),
    });
    expect(texts).not.toContain("Residual");
  });
});
