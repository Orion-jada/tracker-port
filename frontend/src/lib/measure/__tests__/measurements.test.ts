/**
 * The measurement view only converts settings into request options and reshapes the
 * rows Rust returns. These tests run on real engine output (fixtures/*.json) so the
 * reshaping is checked against what the app will actually receive.
 */
import { describe, expect, it } from "vitest";
import type { Clip, MeasurementRow, Measurements } from "../../adapter/types";
import { QUANTITY_MAP } from "../../plots/metrics";
import {
  clampWindow,
  DEFAULT_MEASUREMENT_SETTINGS,
  defaultMeasurementSettings,
  detailMap,
  heldRawFrames,
  quantityStatus,
  isDefaultSettings,
  isMeasurementQuantity,
  lengthUnitLabel,
  measurementRequestKey,
  measurementSeries,
  measureSpec,
  percentToFraction,
  resolveUncertaintyStyle,
  rowsToSamples,
  sigmaMap,
  sigmaValue,
  STATUS_HELP,
  statusCounts,
  statusText,
  toMeasurementOptions,
  trackRows,
  validBreaks,
  WINDOW_DEFAULT,
  WINDOW_MAX,
  WINDOW_MIN,
  withLengthUnit,
  type MeasurementSettings,
  type MeasurementStatus,
} from "../measurements";
import { formatWithSigma } from "../uncertaintyFormat";

const FIXTURES = import.meta.glob<unknown>("./fixtures/*.json", { eager: true, import: "default" });

function fixture(name: string): Measurements {
  const data = FIXTURES[`./fixtures/${name}.json`];
  if (data === undefined) throw new Error(`No measurement fixture named ${name}`);
  return structuredClone(data) as Measurements;
}

function rowsOf(name: string, track = 1): MeasurementRow[] {
  const rows = trackRows(fixture(name), track);
  if (!rows) throw new Error(`Fixture ${name} has no track ${track}`);
  return rows;
}

function row(rows: readonly MeasurementRow[], frame: number): MeasurementRow {
  const r = rows.find((x) => x.frame === frame);
  if (!r) throw new Error(`No row for frame ${frame}`);
  return r;
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

const CLIP: Clip = { start: 2, end: 40, stride: 2, t0_s: 0, capture_fps: null };

function settings(patch: Partial<MeasurementSettings> = {}): MeasurementSettings {
  return { ...defaultMeasurementSettings(), ...patch };
}

describe("settings → measurement request options", () => {
  it("converts percent to a fraction and ignores invalid or negative input", () => {
    expect(percentToFraction(1)).toBe(0.01);
    expect(percentToFraction(0.1)).toBeCloseTo(0.001, 15);
    expect(percentToFraction(2.5)).toBeCloseTo(0.025, 15);
    expect(percentToFraction(0)).toBe(0);
    expect(percentToFraction(-3)).toBe(0);
    expect(percentToFraction(Number.NaN)).toBe(0);
    expect(percentToFraction(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("sends only the window for default settings (zero terms are omitted)", () => {
    const opts = toMeasurementOptions(settings(), CLIP, true);
    expect(opts).toEqual({ window: WINDOW_DEFAULT });
    expect(Object.keys(opts)).toEqual(["window"]);
  });

  it("sends every term as Rust expects it: fractions, pixels and valid breaks", () => {
    const opts = toMeasurementOptions(
      settings({
        sigmaMode: "manual",
        positionSigmaPx: 0.5,
        scalePct: 1,
        timePct: 0.1,
        breaks: [12, 4, 4, 0, 7.5, 99, 3],
      }),
      CLIP,
      true
    );
    expect(opts.window).toBe(11);
    expect(opts.position_sigma_px).toBe(0.5);
    expect(opts.scale_sigma_fraction).toBe(0.01);
    expect(opts.time_sigma_fraction).toBeCloseTo(0.001, 15);
    expect(opts.break_before).toEqual([4, 12]);
  });

  it("omits the scale term without a distance calibration but keeps the time term", () => {
    const opts = toMeasurementOptions(settings({ scalePct: 2, timePct: 0.5 }), CLIP, false);
    expect(opts).not.toHaveProperty("scale_sigma_fraction");
    expect(opts.time_sigma_fraction).toBeCloseTo(0.005, 15);
  });

  it("sends a manual position sigma only in Manual mode and only when positive", () => {
    expect(toMeasurementOptions(settings({ positionSigmaPx: 0.8 }), CLIP, true)).not.toHaveProperty(
      "position_sigma_px"
    );
    for (const bad of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const opts = toMeasurementOptions(settings({ sigmaMode: "manual", positionSigmaPx: bad }), CLIP, true);
      expect(opts).not.toHaveProperty("position_sigma_px");
    }
    expect(
      toMeasurementOptions(settings({ sigmaMode: "manual", positionSigmaPx: 1.25 }), CLIP, true)
        .position_sigma_px
    ).toBe(1.25);
  });

  it("always sends an odd window inside 5–31", () => {
    expect(toMeasurementOptions(settings({ window: 4 }), CLIP, true).window).toBe(5);
    expect(toMeasurementOptions(settings({ window: 12 }), CLIP, true).window).toBe(13);
    expect(toMeasurementOptions(settings({ window: 40 }), CLIP, true).window).toBe(31);
  });
});

describe("clampWindow", () => {
  it("rounds even values up and clamps to 5–31", () => {
    expect(clampWindow(4)).toBe(5);
    expect(clampWindow(12)).toBe(13);
    expect(clampWindow(40)).toBe(31);
    expect(clampWindow(3)).toBe(5);
    expect(clampWindow(32)).toBe(31);
    expect(clampWindow(11)).toBe(11);
    expect(clampWindow(9.4)).toBe(9);
    expect(clampWindow(-7)).toBe(WINDOW_MIN);
  });

  it("falls back to the default for non-numbers", () => {
    expect(clampWindow(Number.NaN)).toBe(WINDOW_DEFAULT);
    expect(clampWindow(Number.POSITIVE_INFINITY)).toBe(WINDOW_DEFAULT);
  });

  it("only ever produces odd windows in range", () => {
    for (let n = -4; n <= 50; n += 0.5) {
      const w = clampWindow(n);
      expect(w % 2).toBe(1);
      expect(w).toBeGreaterThanOrEqual(WINDOW_MIN);
      expect(w).toBeLessThanOrEqual(WINDOW_MAX);
    }
  });
});

describe("validBreaks", () => {
  it("keeps included frames after the clip start, sorted and unique", () => {
    // Clip 2–40 step 2: 2 is the start (no segment can start there), odd frames are not included
    expect(validBreaks([30, 2, 0, 41, 42, 7, 6.5, 10, 30, 10], CLIP)).toEqual([10, 30]);
  });

  it("accepts the last included frame and rejects frames past the end", () => {
    expect(validBreaks([40, 44], CLIP)).toEqual([40]);
  });

  it("does not modify its input", () => {
    const input = [20, 4];
    validBreaks(input, CLIP);
    expect(input).toEqual([20, 4]);
  });
});

describe("default settings", () => {
  it("returns an independent copy each time", () => {
    const a = defaultMeasurementSettings();
    a.breaks.push(10);
    a.window = 21;
    expect(defaultMeasurementSettings().breaks).toEqual([]);
    expect(DEFAULT_MEASUREMENT_SETTINGS.breaks).toEqual([]);
    expect(Object.isFrozen(DEFAULT_MEASUREMENT_SETTINGS)).toBe(true);
  });

  it("detects any change that alters the request", () => {
    expect(isDefaultSettings(settings())).toBe(true);
    // The manual value is remembered but unused in Auto mode
    expect(isDefaultSettings(settings({ positionSigmaPx: 2 }))).toBe(true);
    expect(isDefaultSettings(settings({ window: 15 }))).toBe(false);
    expect(isDefaultSettings(settings({ sigmaMode: "manual" }))).toBe(false);
    expect(isDefaultSettings(settings({ scalePct: 1 }))).toBe(false);
    expect(isDefaultSettings(settings({ timePct: 0.2 }))).toBe(false);
    expect(isDefaultSettings(settings({ breaks: [10] }))).toBe(false);
  });
});

describe("measurementRequestKey", () => {
  const base = toMeasurementOptions(settings(), CLIP, true);

  it("is stable for identical requests", () => {
    expect(measurementRequestKey(3, [1, 2], base)).toBe(measurementRequestKey(3, [1, 2], { ...base }));
  });

  it("treats an omitted fraction like zero (same request to Rust)", () => {
    expect(measurementRequestKey(3, [1], { window: 11 })).toBe(
      measurementRequestKey(3, [1], { window: 11, scale_sigma_fraction: 0, time_sigma_fraction: 0 })
    );
  });

  it("changes with the revision, the objects and every option", () => {
    const key = measurementRequestKey(3, [1, 2], base);
    const variants = [
      measurementRequestKey(4, [1, 2], base),
      measurementRequestKey(3, [1], base),
      measurementRequestKey(3, [1, 3], base),
      measurementRequestKey(3, [1, 2], { ...base, window: 13 }),
      measurementRequestKey(3, [1, 2], { ...base, position_sigma_px: 0.5 }),
      measurementRequestKey(3, [1, 2], { ...base, scale_sigma_fraction: 0.01 }),
      measurementRequestKey(3, [1, 2], { ...base, time_sigma_fraction: 0.001 }),
      measurementRequestKey(3, [1, 2], { ...base, break_before: [10] }),
    ];
    for (const v of variants) expect(v).not.toBe(key);
    expect(new Set(variants).size).toBe(variants.length);
  });
});

describe("units", () => {
  it("labels lengths and their derivatives", () => {
    expect(lengthUnitLabel("m", 0)).toBe("m");
    expect(lengthUnitLabel("m", 1)).toBe("m/s");
    expect(lengthUnitLabel("m", 2)).toBe("m/s²");
    expect(lengthUnitLabel("px", 0)).toBe("px");
    expect(lengthUnitLabel("px", 1)).toBe("px/s");
    expect(lengthUnitLabel("px", 2)).toBe("px/s²");
  });

  it("switches kinematic quantities to pixels without touching the original", () => {
    const vy = withLengthUnit(QUANTITY_MAP.vy_t, "px");
    expect(vy.yUnit).toBe("px/s");
    expect(vy.xUnit).toBe("s");
    expect(vy.getY).toBe(QUANTITY_MAP.vy_t.getY);
    expect(QUANTITY_MAP.vy_t.yUnit).toBe("m/s");

    expect(withLengthUnit(QUANTITY_MAP.ay_t, "px").yUnit).toBe("px/s²");
    expect(withLengthUnit(QUANTITY_MAP.ax_t, "px").yUnit).toBe("px/s²");
    expect(withLengthUnit(QUANTITY_MAP.y_t, "px").yUnit).toBe("px");
    const traj = withLengthUnit(QUANTITY_MAP.y_x, "px");
    expect([traj.xUnit, traj.yUnit]).toEqual(["px", "px"]);
  });

  it("leaves quantities that are not lengths alone, and meters unchanged", () => {
    expect(withLengthUnit(QUANTITY_MAP.kinetic_t, "px").yUnit).toBe("J");
    expect(withLengthUnit(QUANTITY_MAP.py_t, "px").yUnit).toBe("kg·m/s");
    expect(withLengthUnit(QUANTITY_MAP.omega_t, "px").yUnit).toBe("rad/s");
    expect(withLengthUnit(QUANTITY_MAP.vy_t, "m")).toBe(QUANTITY_MAP.vy_t);
  });

  it("offers positions and their derivatives only", () => {
    expect(isMeasurementQuantity("ay_t")).toBe(true);
    expect(isMeasurementQuantity("y_x")).toBe(true);
    expect(isMeasurementQuantity("speed_t")).toBe(false);
    expect(isMeasurementQuantity("kinetic_t")).toBe(false);
    expect(measureSpec("speed_t")).toBeNull();
    expect(measureSpec("y_x")).toEqual({ kind: "position", axis: "y", trajectory: true });
    expect(measureSpec("ax_t")).toEqual({ kind: "acceleration", axis: "x", trajectory: false });
  });
});

describe("row access", () => {
  const rows = rowsOf("tutorial-orange-auto");
  const ay = measureSpec("ay_t")!;

  it("treats a zero, negative or non-finite sigma as unavailable", () => {
    const base = row(rows, 30);
    expect(sigmaValue(base, ay)).toBeCloseTo(0.011830772605528493, 15);
    expect(sigmaValue({ ...base, acceleration_sigma: { x: 0.01, y: 0 } }, ay)).toBeNull();
    expect(sigmaValue({ ...base, acceleration_sigma: { x: 0.01, y: -0.2 } }, ay)).toBeNull();
    expect(sigmaValue({ ...base, acceleration_sigma: { x: 0.01, y: Number.NaN } }, ay)).toBeNull();
    expect(sigmaValue({ ...base, acceleration_sigma: null }, ay)).toBeNull();
  });

  it("fills only kinematic fields; the rest stay null, never zero", () => {
    for (const s of rowsToSamples(rows, "estimate")) {
      expect(s.speed_m_s).toBeNull();
      expect(s.momentum_kg_m_s).toBeNull();
      expect(s.kinetic_j).toBeNull();
      expect(s.angle_rad).toBeNull();
      expect(s.omega_rad_s).toBeNull();
      expect(s.alpha_rad_s2).toBeNull();
    }
  });

  it("finds a track's rows and reports unrequested tracks as null", () => {
    const px = fixture("clip3-px-excerpt");
    expect(trackRows(px, 2)?.length).toBe(70);
    expect(trackRows(px, 3)).toBeNull();
    expect(trackRows(null, 1)).toBeNull();
  });
});

describe("measurementSeries on real engine output", () => {
  const rows = rowsOf("tutorial-orange-auto");
  const base = { rows, id: "t1", label: "Orange", color: "#f80", breaks: [] as number[] };
  const ayOf = (s: { acceleration_m_s2: { y: number } | null }) => s.acceleration_m_s2?.y ?? null;

  it("raw view shows exactly the raw acceleration and no uncertainty", () => {
    const series = measurementSeries({ ...base, quantity: "ay_t", view: "raw", showSigma: true });
    expect(series).toHaveLength(1);
    const [raw] = series;
    expect(raw!.role).toBe("data");
    expect(raw!.label).toBe("Orange");
    expect(raw!.sigma).toBeUndefined();
    expect(raw!.heldRaw).toBeUndefined();
    expect(raw!.samples).toHaveLength(rows.length);
    raw!.samples.forEach((s, i) => {
      expect(s.frame).toBe(rows[i]!.frame);
      expect(s.t_s).toBe(rows[i]!.t_s);
      expect(s.acceleration_m_s2).toEqual(rows[i]!.raw_acceleration);
      expect(QUANTITY_MAP.ay_t.getY(s)).toBe(rows[i]!.raw_acceleration?.y ?? null);
    });
    // The bounce is visible in the raw data
    expect(ayOf(raw!.samples.find((s) => s.frame === 38)!)).toBeCloseTo(104.17, 2);
  });

  it("smoothed view shows the estimate, marks kept raw values and attaches sigma", () => {
    const [smoothed, ...rest] = measurementSeries({ ...base, quantity: "ay_t", view: "smoothed", showSigma: true });
    expect(rest).toHaveLength(0);
    expect(smoothed!.role).toBe("smoothed");
    smoothed!.samples.forEach((s, i) => {
      expect(s.acceleration_m_s2).toEqual(rows[i]!.acceleration);
      expect(s.velocity_m_s).toEqual(rows[i]!.velocity);
      // Positions are never smoothed
      expect(s.position_m).toEqual(rows[i]!.position);
    });
    // Frames 37–40 failed the residual check (the bounce): Rust kept the raw values
    expect([...smoothed!.heldRaw!].sort((a, b) => a - b)).toEqual([37, 38, 39, 40]);
    for (const f of [37, 38, 39, 40]) {
      const r = row(rows, f);
      expect(r.status).toBe("poor_fit");
      expect(r.acceleration).toEqual(r.raw_acceleration);
    }
  });

  it("sigma map has an entry exactly where Rust gave one, and never a zero", () => {
    const [smoothed] = measurementSeries({ ...base, quantity: "ay_t", view: "smoothed", showSigma: true });
    const sigma = smoothed!.sigma!;
    expect([...sigma.keys()]).toEqual([...range(7, 36), ...range(41, 57)]);
    for (const f of [5, 6, 37, 38, 39, 40, 58, 59]) expect(sigma.has(f)).toBe(false);
    for (const v of sigma.values()) {
      expect(v.y).not.toBeNull();
      expect(v.y!).toBeGreaterThan(0);
      // Not a trajectory: no horizontal uncertainty
      expect(v.x).toBeNull();
    }
    expect(sigma.get(30)!.y).toBeCloseTo(0.011830772605528493, 15);
  });

  it("omits sigma when the uncertainty display is off", () => {
    const [smoothed] = measurementSeries({ ...base, quantity: "ay_t", view: "smoothed", showSigma: false });
    expect(smoothed!.sigma).toBeUndefined();
    expect(smoothed!.heldRaw?.size).toBe(4);
  });

  it("both view draws a faint raw overlay beneath the estimate", () => {
    const series = measurementSeries({ ...base, quantity: "ay_t", view: "both", showSigma: true });
    expect(series.map((s) => s.role)).toEqual(["raw-overlay", "smoothed"]);
    expect(series.map((s) => s.id)).toEqual(["t1:raw", "t1:smoothed"]);
    expect(series[0]!.label).toBe("Orange (raw)");
    expect(series[1]!.label).toBe("Orange");
    // Raw derivatives carry no uncertainty; only the estimate does
    expect(series[0]!.sigma).toBeUndefined();
    expect(series[1]!.sigma?.size).toBe(47);
    expect(series.every((s) => s.color === "#f80")).toBe(true);
  });

  it("keeps the frame details for the hover readout", () => {
    const [smoothed] = measurementSeries({ ...base, quantity: "ay_t", view: "smoothed", showSigma: true });
    const d37 = smoothed!.details!.get(37)!;
    expect(d37.status).toBe("poor_fit");
    expect(d37.windowUsed).toBe(0);
    expect(d37.sigma).toBeNull();
    expect(d37.raw).toBeCloseTo(61.805, 3);
    expect(d37.estimate).toBe(d37.raw);
    expect(d37.kind).toBe("acceleration");

    const d30 = smoothed!.details!.get(30)!;
    expect(d30.status).toBe("fit");
    expect(d30.windowUsed).toBe(11);
    expect(d30.raw).not.toBe(d30.estimate);
    // What the readout prints for this frame
    expect(formatWithSigma(d30.estimate, d30.sigma)?.text).toBe("−9.789 ± 0.012");
    expect(formatWithSigma(d37.estimate, d37.sigma)?.text).not.toContain("±");
  });

  it("velocity holds raw values at the edges and at the bounce", () => {
    const [v] = measurementSeries({ ...base, quantity: "vy_t", view: "smoothed", showSigma: true });
    expect([...v!.heldRaw!].sort((a, b) => a - b)).toEqual([6, 37, 38, 39, 40, 58]);
    // No velocity at all for the first and last frame: a gap, not a held value
    expect(v!.samples.find((s) => s.frame === 5)!.velocity_m_s).toBeNull();
    expect(v!.samples.find((s) => s.frame === 59)!.velocity_m_s).toBeNull();
  });

  it("positions always show the original marks, even in the smoothed view", () => {
    for (const view of ["raw", "smoothed", "both"] as const) {
      const series = measurementSeries({ ...base, quantity: "y_t", view, showSigma: true });
      expect(series).toHaveLength(1);
      expect(series[0]!.role).toBe("data");
      expect(series[0]!.id).toBe("t1");
      expect(series[0]!.heldRaw).toBeUndefined();
      series[0]!.samples.forEach((s, i) => expect(s.position_m).toEqual(rows[i]!.position));
      // Every marked frame has a position uncertainty
      expect(series[0]!.sigma?.size).toBe(rows.length);
    }
  });

  it("trajectory plots carry both horizontal and vertical uncertainty", () => {
    const [traj] = measurementSeries({ ...base, quantity: "y_x", view: "raw", showSigma: true });
    const s = traj!.sigma!.get(20)!;
    expect(s.x).toBeGreaterThan(0);
    expect(s.y).toBeGreaterThan(0);
  });

  it("missing marks stay as null samples so lines are not joined across them", () => {
    const tossRows = rowsOf("ball-toss-auto");
    const [pos] = measurementSeries({
      rows: tossRows,
      quantity: "y_t",
      view: "raw",
      showSigma: true,
      id: "toss",
      label: "Ball",
      color: "#00f",
      breaks: [],
    });
    expect(pos!.samples.map((s) => s.frame)).toEqual(range(0, 12));
    expect(pos!.samples[0]!.position_m).toBeNull();
    expect(pos!.samples[1]!.position_m).toBeNull();
    expect(pos!.samples[1]!.t_s).toBeCloseTo(0.066, 10);
    expect(pos!.sigma!.has(0)).toBe(false);
    expect(pos!.sigma!.has(1)).toBe(false);
    expect([...pos!.sigma!.keys()]).toEqual(range(2, 12));

    const [acc] = measurementSeries({
      rows: tossRows,
      quantity: "ay_t",
      view: "smoothed",
      showSigma: true,
      id: "toss",
      label: "Ball",
      color: "#00f",
      breaks: [],
    });
    const nullFrames = acc!.samples.filter((s) => s.acceleration_m_s2 === null).map((s) => s.frame);
    expect(nullFrames).toEqual([0, 1, 2, 3, 11, 12]);
    expect([...acc!.heldRaw!]).toEqual([10]);
    expect([...acc!.sigma!.keys()]).toEqual(range(4, 9));
  });

  it("segment breaks become breakBefore and leave Rust's gaps in place", () => {
    const broken = rowsOf("tutorial-orange-break39");
    const series = measurementSeries({
      rows: broken,
      quantity: "ay_t",
      view: "both",
      showSigma: true,
      id: "t1",
      label: "Orange",
      color: "#f80",
      breaks: [39],
    });
    for (const s of series) expect([...s.breakBefore!]).toEqual([39]);
    const smoothed = series[1]!;
    for (const f of [37, 38, 39, 40]) {
      expect(smoothed.samples.find((s) => s.frame === f)!.acceleration_m_s2).toBeNull();
      expect(smoothed.details!.get(f)!.status).toBe("edge");
    }
    // Nothing is held raw for acceleration: the edges simply have no value
    expect(smoothed.heldRaw!.size).toBe(0);
    // Clean again after the break
    expect(smoothed.details!.get(41)!.status).toBe("fit");
    expect(smoothed.sigma!.has(41)).toBe(true);
  });

  it("a looser manual sigma smooths across the bounce (the estimate differs from raw)", () => {
    const manual = rowsOf("tutorial-orange-manual-0p5");
    const [smoothed] = measurementSeries({
      rows: manual,
      quantity: "ay_t",
      view: "smoothed",
      showSigma: true,
      id: "t1",
      label: "Orange",
      color: "#f80",
      breaks: [],
    });
    expect([...smoothed!.heldRaw!].sort((a, b) => a - b)).toEqual([37, 38, 39]);
    const ay40 = smoothed!.samples.find((s) => s.frame === 40)!.acceleration_m_s2!.y;
    expect(ay40).toBeCloseTo(-3.47, 2);
    expect(smoothed!.details!.get(40)!.status).toBe("fit");
    expect(smoothed!.sigma!.get(40)!.y).toBeCloseTo(1.2027, 4);
  });

  it("returns nothing for quantities the measurement view does not provide", () => {
    expect(measurementSeries({ ...base, quantity: "kinetic_t", view: "smoothed", showSigma: true })).toEqual([]);
  });

  it("works the same on uncalibrated pixel data", () => {
    const px = fixture("clip3-px-excerpt");
    expect(px.length_unit).toBe("px");
    const pxRows = trackRows(px, 1)!;
    const [smoothed] = measurementSeries({
      rows: pxRows,
      quantity: "ax_t",
      view: "smoothed",
      showSigma: true,
      id: "cart",
      label: "Cart",
      color: "#0a0",
      breaks: [],
    });
    expect(smoothed!.heldRaw!.size).toBe(15);
    expect(smoothed!.sigma!.size).toBe(55);
    expect(smoothed!.heldRaw!.has(120)).toBe(true);
    expect(smoothed!.sigma!.get(122)!.y).toBeCloseTo(651.4066878501161, 9);
  });
});

describe("heldRawFrames, sigmaMap and detailMap", () => {
  it("treats velocity as an estimate wherever it used the marks", () => {
    const rows = rowsOf("ball-toss-auto");
    const held = (id: "vy_t" | "ay_t") => [...heldRawFrames(rows, measureSpec(id)!)];
    // The last frame has no raw velocity and no acceleration window, but a velocity
    const last = row(rows, 12);
    expect(last.raw_velocity).toBeNull();
    expect(last.velocity_sigma!.y).toBeGreaterThan(0);
    expect(statusText(last)).toBe("Smoothed · 11-point fit");
    expect(statusText(last, "acceleration")).toBe("Raw · near a segment edge");
    expect(held("vy_t")).toEqual([]);
    expect(held("ay_t")).toContain(10);
    expect(detailMap(rows, measureSpec("vy_t")!).get(10)).toMatchObject({ status: "fit", windowUsed: 11 });
    expect(detailMap(rows, measureSpec("ay_t")!).get(10)).toMatchObject({ status: "poor_fit" });
    // Older results describe both derivatives with one status
    expect(quantityStatus({ ...row(rows, 10), velocity_marks: undefined }, "velocity")).toBe("poor_fit");
  });

  const rows = rowsOf("ball-toss-sigma");

  it("never marks positions as held raw", () => {
    expect(heldRawFrames(rows, measureSpec("y_t")!).size).toBe(0);
  });

  it("reports one detail per row, including missing frames", () => {
    const details = detailMap(rows, measureSpec("vy_t")!);
    expect(details.size).toBe(rows.length);
    expect(details.get(0)).toMatchObject({ status: "missing", raw: null, estimate: null, sigma: null });
  });

  it("uses the requested sigma terms from Rust (no zero entries)", () => {
    const map = sigmaMap(rows, measureSpec("ay_t")!);
    expect([...map.keys()]).toEqual(range(4, 10));
    for (const v of map.values()) expect(v.y!).toBeGreaterThan(0);
  });
});

describe("status text and counts", () => {
  const rows = rowsOf("tutorial-orange-auto");

  it("describes each status in plain words", () => {
    expect(statusText(row(rows, 30))).toBe("Smoothed · 11-point fit");
    expect(statusText(row(rows, 7), "acceleration")).toBe("Smoothed · 5-point fit");
    expect(statusText(row(rows, 37))).toBe("Smoothing withheld · poor fit");
    expect(statusText(row(rows, 5))).toBe("Raw · near a segment edge");
    const r = row(rows, 30);
    expect(statusText({ ...r, status: "unverified", window_used: 0 })).toBe("Raw · noise not verified");
    expect(statusText({ ...r, status: "missing" })).toBe("No mark");
  });

  it("calls positions original marks", () => {
    expect(statusText(row(rows, 37), "position")).toBe("Original mark");
    expect(statusText({ ...row(rows, 37), status: "missing" }, "position")).toBe("No mark");
  });

  it("never talks about error or accuracy", () => {
    const statuses: MeasurementStatus[] = ["fit", "poor_fit", "edge", "unverified", "missing"];
    for (const s of statuses) {
      expect(STATUS_HELP[s].length).toBeGreaterThan(0);
      expect(STATUS_HELP[s]).not.toMatch(/\berror|accura/i);
      expect(statusText({ ...row(rows, 30), status: s })).not.toMatch(/\berror|accura/i);
    }
  });

  it("counts every status", () => {
    expect(statusCounts(rows)).toEqual({ fit: 47, poor_fit: 4, edge: 4, unverified: 0, missing: 0 });
    expect(statusCounts(rowsOf("ball-toss-auto"))).toEqual({
      fit: 6,
      poor_fit: 1,
      edge: 4,
      unverified: 0,
      missing: 2,
    });
    expect(statusCounts(rowsOf("clip3-px-excerpt", 2))).toEqual({
      fit: 57,
      poor_fit: 13,
      edge: 0,
      unverified: 0,
      missing: 0,
    });
    expect(statusCounts([])).toEqual({ fit: 0, poor_fit: 0, edge: 0, unverified: 0, missing: 0 });
  });
});

describe("resolveUncertaintyStyle", () => {
  it("uses bars for sparse plots and a band once bars would crowd", () => {
    expect(resolveUncertaintyStyle("auto", 13)).toBe("bars");
    expect(resolveUncertaintyStyle("auto", 120)).toBe("bars");
    expect(resolveUncertaintyStyle("auto", 121)).toBe("band");
    expect(resolveUncertaintyStyle("auto", 491)).toBe("band");
  });

  it("respects an explicit choice", () => {
    expect(resolveUncertaintyStyle("bars", 491)).toBe("bars");
    expect(resolveUncertaintyStyle("band", 3)).toBe("band");
  });
});
