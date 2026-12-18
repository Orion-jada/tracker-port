import { afterEach, describe, expect, it, vi } from "vitest";
import { setSimHostForTests } from "../../sim/host";
import { fixture, flush, testHost } from "../../sim/__tests__/fixtures";
import type { DerivedInitialConditions, ExperimentComparison } from "../../sim/types";
import type { LabSession } from "../../state/store.svelte";
import { CompareDoc } from "../compareDoc.svelte";
import { availableCompareQuantities, COMPARE_QUANTITY } from "../quantities";
import { buildCompareSeries } from "../series";

const comparison = fixture<ExperimentComparison>("ball_toss_comparison.json");
const derived = fixture<DerivedInitialConditions>("ball_toss_derived_ic.json");
const colors = { measured: "#3b82f6", model: "#fff" };

afterEach(() => {
  setSimHostForTests(null);
  vi.useRealTimers();
});

/** The parts of a LabSession that Compare reads, shaped like the Ball Toss example. */
function fakeLab(opts: { calibrated?: boolean; marks?: number[]; revision?: { value: number } } = {}): LabSession {
  const marks = (opts.marks ?? [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map((frame) => ({ frame, pixel: { x: frame, y: frame } }));
  const revision = opts.revision ?? { value: 4 };
  return {
    session: 1,
    title: "Ball Toss",
    currentFrame: 2,
    currentTimeS: 0.132,
    snapshot: {
      get history() {
        return { revision: revision.value };
      },
      clip: { start: 0, end: 12, stride: 1, t0_s: 0, capture_fps: null },
      calibration: opts.calibrated === false ? null : { kind: "two_point" },
      tracks: [{ id: 1, name: "Ball", mass_kg: null, marks }],
    },
  } as unknown as LabSession;
}

describe("Compare quantities and series (from the Rust comparison fixture)", () => {
  it("offers only quantities the comparison carries", () => {
    const ids = availableCompareQuantities(comparison).map((q) => q.id);
    expect(ids).toEqual(expect.arrayContaining(["y", "x", "path", "vy", "vx", "ay", "ax"]));
    expect(ids).not.toContain("theta"); // a projectile has no angle
  });

  it("plots measured values as dots and the dense model as a line over the measured range", () => {
    const s = buildCompareSeries(comparison, COMPARE_QUANTITY.y, colors);
    expect(s.measured.style).toBe("dots");
    expect(s.measuredCount).toBe(comparison.samples.length);
    expect(s.measured.ys[3]).toBe(comparison.samples[3]!.observed_position_m!.y);
    expect(s.model.style).toBe("line");
    expect(s.model.ys.length).toBe(comparison.dense_simulation!.bodies[0]!.samples.length);
    const [t0, t1] = s.xRange!;
    expect(t0).toBeLessThan(comparison.samples[0]!.t_s);
    expect(t1).toBeGreaterThan(comparison.samples.at(-1)!.t_s);
    // residuals are Rust's measured − predicted, untouched
    expect(s.residuals?.rs[5]).toBe(comparison.samples[5]!.residual_position_m!.y);
  });

  it("leaves gaps where Rust has no measured value (finite-difference edges)", () => {
    const s = buildCompareSeries(comparison, COMPARE_QUANTITY.vy, colors);
    expect(s.measured.ys[0]).toBeNull();
    expect(s.measuredCount).toBeLessThan(comparison.samples.length);
  });

  it("draws the trajectory against x for the path view", () => {
    const s = buildCompareSeries(comparison, COMPARE_QUANTITY.path, colors);
    expect(s.xRange).toBeNull();
    expect(s.measured.xs[4]).toBe(comparison.samples[4]!.observed_position_m!.x);
  });
});

describe("CompareDoc against the comparison contract", () => {
  function setup(lab = fakeLab(), compare = () => comparison) {
    const host = testHost({
      sim_derive_initial_conditions: () => derived,
      sim_compare_experiment: compare,
      sim_export_comparison_csv: () => true,
    });
    setSimHostForTests(host);
    const notes: string[] = [];
    const cmp = new CompareDoc(lab, (kind, text) => notes.push(`${kind}: ${text}`));
    return { host, cmp, notes };
  }

  it("fits initial conditions, then compares at the video's frames", async () => {
    const { host, cmp } = setup();
    await cmp.derive("projectile");
    await flush();
    expect(host.calls.map((c) => c.command)).toEqual(["sim_derive_initial_conditions", "sim_compare_experiment"]);
    const args = host.calls[1]!.args as Record<string, unknown>;
    expect(args).toMatchObject({ session: 1, revision: 4, tracks: [1], first: 2, last: 12 });
    expect(args.options).toMatchObject({ body_id: "body_1", dense_sample_count: 400 });
    expect(cmp.status).toBe("idle");
    expect(cmp.comparison).toBe(comparison);
    expect(cmp.model.result).toBe(comparison.dense_simulation);
    expect(cmp.model.canUndo).toBe(true);
  });

  it("explains what is missing before anything runs", () => {
    expect(setup(fakeLab({ calibrated: false })).cmp.blocker?.kind).toBe("calibration");
    expect(setup(fakeLab({ marks: [2, 3] })).cmp.blocker?.kind).toBe("marks");
    expect(setup().cmp.blocker).toBeNull();
  });

  it("shows only jointly measured frames and never displays old statistics for an invalid system", async () => {
    const lab = fakeLab();
    const ball = lab.snapshot.tracks[0]!;
    lab.snapshot.tracks.push({ ...ball, id: 2, marks: ball.marks.slice(2, 8) });
    const { cmp } = setup(lab);
    await cmp.derive();
    await flush();
    expect(cmp.comparison).not.toBeNull();
    cmp.setTracks([1, 2]);
    expect(cmp.range).toEqual({ first: 4, last: 9 });
    expect(cmp.blocker?.kind).toBe("mass");
    expect(cmp.comparison).toBeNull();
    cmp.setTracks([1]);
    cmp.setRange(8, 9);
    await flush();
    expect(cmp.blocker?.kind).toBe("marks");
    expect(cmp.comparison).toBeNull();
  });

  it("selects a real body when switching models with different body IDs", async () => {
    const { host, cmp } = setup();
    cmp.choose("coupled_springs");
    await flush();
    expect(host.calls.at(-1)?.args).toMatchObject({ options: { body_id: "mass_1" } });
    cmp.setBody("mass_2");
    cmp.choose("collision");
    await flush();
    expect(host.calls.at(-1)?.args).toMatchObject({ options: { body_id: "cart_1" } });
  });

  it("compares the chosen frame range and uncertainty", async () => {
    const { host, cmp } = setup();
    await cmp.derive("projectile");
    await flush();
    cmp.setRange(9, 4);
    cmp.setUncertainty(0.004);
    await flush();
    const last = host.calls.at(-1)!.args as { first: number; last: number; options: { position_uncertainty_m: number } };
    expect([last.first, last.last]).toEqual([4, 9]);
    expect(last.options.position_uncertainty_m).toBe(0.004);
  });

  it("retries on a stale revision after the video was edited", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const revision = { value: 4 };
    let calls = 0;
    const { cmp } = setup(fakeLab({ revision }), () => {
      calls++;
      if (calls === 1) {
        revision.value = 5;
        throw "stale_revision";
      }
      return comparison;
    });
    cmp.choose("projectile");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    expect(cmp.error).toBeNull();
    expect(cmp.comparison).toBe(comparison);
  });

  it("maps scrubbing to the nearest compared frame", async () => {
    const { cmp } = setup();
    await cmp.derive("projectile");
    await flush();
    const s = comparison.samples[6]!;
    expect(cmp.frameNearTime(s.t_s + 0.001)).toBe(s.frame);
    expect(cmp.sampleAtFrame(s.frame)).toBe(s);
  });

  it("exports through the native save dialog", async () => {
    const { host, cmp, notes } = setup();
    await cmp.derive("projectile");
    await flush();
    await cmp.exportCsv();
    const call = host.calls.find((c) => c.command === "sim_export_comparison_csv")!;
    expect((call.args as { suggestedName: string }).suggestedName).toMatch(/comparison\.csv$/);
    expect(notes).toContain("success: Comparison exported.");
  });
});
