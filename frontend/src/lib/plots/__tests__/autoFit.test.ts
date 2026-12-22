import { describe, expect, it } from "vitest";
import type { AutoFit, AutoSegment, CurveFit, FitTarget, Sample } from "../../adapter/types";
import {
  autoFitColor,
  autoFitLines,
  evaluateAutoFit,
  jumpText,
  segmentFacts,
  straddlesBreak,
} from "../autoFit";
import { buildGraphSvg, type GraphExportPayload } from "../graphExport";
import { QUANTITY_MAP } from "../metrics";
import { pngDimensions, PNG_WIDTHS, pngSizeLabel } from "../pngSize";

function line(target: FitTarget, reference_s: number, c0: number, c1: number, se: number | null = null): CurveFit {
  return {
    target, count: 20, reference_s, rms: 0.01, unit: "m/s", slope_unit: "m/s²", curvature_unit: "m/s³",
    model: "Linear", c0, c1, c2: 0, degrees_of_freedom: 18, r_squared: 0.9, slope_se: se,
    second_derivative: null, second_derivative_se: null,
  };
}
const seg = (
  first: number, last: number, start_s: number, end_s: number,
  motion: AutoSegment["motion"], fit: CurveFit, jump: number | null = null
): AutoSegment => ({ first, last, start_s, end_s, motion, jump, fit });

/** Rest, a push, a slow decline, then a collision. */
const CART: AutoFit = {
  tracks: [1], target: "Vx", unit: "m/s", count: 100, rms: 0.02, r_squared: 0.99,
  segments: [
    seg(0, 24, 0, 0.25, "rest", line("Vx", 0.125, 0, 0)),
    seg(25, 30, 0.25, 0.35, "constant_acceleration", line("Vx", 0.3, 0.3, 6, 0.2)),
    seg(31, 99, 0.35, 1, "constant_acceleration", line("Vx", 0.35, 0.6, -0.1, 0.004)),
    seg(100, 200, 1, 2, "constant_velocity", line("Vx", 1.5, 0.25, 0), -0.285),
  ],
};

function samples(from: number, to: number, y: (t: number) => number): Sample[] {
  return Array.from({ length: to - from }, (_, i) => {
    const t = (from + i) / 100;
    return {
      frame: from + i, t_s: t, position_m: { x: t, y: 0 }, velocity_m_s: { x: y(t), y: 0 },
      acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null,
      angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null,
    };
  });
}

function payload(): GraphExportPayload {
  const b: AutoFit = { ...CART, tracks: [2], segments: [seg(0, 200, 0, 2, "constant_velocity", line("Vx", 1, 0.3, 0))] };
  return {
    experimentTitle: "Carts & <collisions>",
    subtitle: "Object comparison",
    quantity: QUANTITY_MAP.vx_t,
    series: [
      { id: "1", label: "Object 1", color: "#257de0", samples: samples(0, 200, (t) => evaluateAutoFit(CART, t) ?? 0) },
      { id: "2", label: "Object 2", color: "#f47230", samples: samples(0, 200, () => 0.3) },
    ],
    fit: null,
    autoFits: [{ key: "1", label: "Object 1", fit: CART }, { key: "2", label: "Object 2", fit: b }],
    fitRange: null,
    uncertainty: null,
  } as GraphExportPayload;
}

describe("automatic fits", () => {
  it("draws connected motions as one line and breaks at a collision", () => {
    const { curves, steps } = autoFitLines(CART, -1, 5);
    expect(curves).toHaveLength(2);
    expect(curves[0]!.at(-1)!.y).toBeCloseTo(0.535);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.map((p) => p.x)).toEqual([1, 1]);
    // Zoomed past the collision: nothing outside the view, and no stray points
    const zoom = autoFitLines(CART, 1.2, 1.4);
    expect(zoom).toEqual({ curves: [[{ x: 1.2, y: 0.25 }, { x: 1.4, y: 0.25 }]], steps: [] });
  });

  it("is silent outside the fitted times and in gaps", () => {
    const gap = { ...CART, segments: [CART.segments[0]!, CART.segments[3]!] };
    expect(evaluateAutoFit(gap, 0.6)).toBeNull();
    expect(evaluateAutoFit(gap, 3)).toBeNull();
    expect(autoFitLines(gap, 0, 2)).toMatchObject({ curves: [{ length: 2 }, { length: 2 }], steps: [] });
    expect(evaluateAutoFit(CART, 1)).toBe(0.25);
  });

  it("leaves out velocities measured across a break", () => {
    expect(straddlesBreak(CART, 99)).toBe(true);
    expect(straddlesBreak(CART, 100)).toBe(true);
    expect(straddlesBreak(CART, 60)).toBe(false);
    expect(straddlesBreak({ ...CART, target: "X" }, 100)).toBe(false);
  });

  it("describes position and velocity fits in the same terms", () => {
    expect(segmentFacts(CART.segments[2]!)).toBe("a_x = −0.100 ± 0.004 m/s², v_x 0.600 → 0.535 m/s");
    const x = {
      ...line("X", 0.35, 1, 0.6), model: "Quadratic", unit: "m", slope_unit: "m/s", curvature_unit: "m/s²",
      c2: -0.05, second_derivative: -0.1, second_derivative_se: 0.004,
    } as CurveFit;
    expect(segmentFacts({ ...CART.segments[2]!, fit: x })).toBe(segmentFacts(CART.segments[2]!));
    expect(jumpText(CART.segments[3]!)).toBe("Δv_x = −0.285 m/s");
    expect(jumpText(CART.segments[1]!)).toBeNull();
  });

  it("uses ink for one object and a deeper shade of each object when comparing", () => {
    expect(autoFitColor("#257de0", "#1d1d1f", true)).toBe("#1d1d1f");
    expect(autoFitColor("#257de0", "#1d1d1f", false)).toBe("#215289");
  });
});

describe("graph files", () => {
  it("exports every object's fit in an SVG the Mac app accepts", async () => {
    const svg = buildGraphSvg(payload());
    expect(svg.match(/class="auto-fit"/g)).toHaveLength(3);
    expect(svg).toContain("then constant velocity");
    // crates/lab/tests/graph.rs checks this same file with the app's save rules
    await expect(svg).toMatchFileSnapshot("../../../../../crates/lab/tests/graph-export.svg");
  });

  it("offers real sizes that keep the graph's shape", () => {
    expect(PNG_WIDTHS.map(pngSizeLabel)).toEqual(["1920 × 1200", "2880 × 1800", "3840 × 2400", "5760 × 3600"]);
    // The save rules allow 32 megapixels
    for (const w of PNG_WIDTHS) expect(w * w * 0.625).toBeLessThan(32e6);
    const bytes = new Uint8Array(40);
    new DataView(bytes.buffer, 8).setUint32(16, 3840);
    new DataView(bytes.buffer, 8).setUint32(20, 2400);
    expect(pngDimensions(bytes.subarray(8))).toBe("3840 × 2400");
  });
});
