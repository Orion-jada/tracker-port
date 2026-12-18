import { describe, expect, it } from "vitest";
import { ConfigHistory } from "../history";
import { forceComponents } from "../forces";
import { Coalescer, simErrorMessage } from "../host";
import { getNumber, getPath, setPath, setPaths } from "../paths";
import { blend, drawnPosition, drawnScalar, floorIndex, nearestIndex, sampleTimes } from "../timeline";
import type { BodySample, SimulationConfig, SimulationResult } from "../types";
import { fixture } from "./fixtures";

const cfg = (name: string) => ({ name }) as unknown as SimulationConfig;

it("keeps all three forces visible when a block sticks on a ramp", () => {
  const result = fixture<SimulationResult>("inclined_plane_stick_slip.json");
  const stopped = result.bodies[0]!.samples.at(-1)!;
  expect(stopped.force_n.x).toBeCloseTo(0);
  expect(stopped.force_n.y).toBeCloseTo(0);
  const components = forceComponents(cfg("Ramp").model, stopped, {});
  expect(components.map((f) => [f.kind, f.at])).toEqual([
    ["gravity", "center"], ["normal", "contact"], ["friction", "contact"],
  ]);
});

describe("ConfigHistory", () => {
  it("undoes and redoes in order and clears redo on a new edit", () => {
    const h = new ConfigHistory();
    h.push(cfg("a"), "Edit 1");
    h.push(cfg("b"), "Edit 2");
    expect(h.undoLabel).toBe("Edit 2");
    expect(h.undo(cfg("c"))?.config).toEqual(cfg("b"));
    expect(h.redoLabel).toBe("Edit 2");
    expect(h.redo(cfg("b"))?.config).toEqual(cfg("c"));
    h.undo(cfg("c"));
    h.push(cfg("b"), "Edit 3");
    expect(h.canRedo).toBe(false);
  });

  it("drops the oldest entry past its limit", () => {
    const h = new ConfigHistory(2);
    h.push(cfg("a"), "1");
    h.push(cfg("b"), "2");
    h.push(cfg("c"), "3");
    expect(h.undo(cfg("d"))?.label).toBe("3");
    expect(h.undo(cfg("c"))?.label).toBe("2");
    expect(h.undo(cfg("b"))).toBeNull();
  });
});

describe("paths", () => {
  const model = { type: "collision", bodies: [{ vx0_m_s: 1 }, { vx0_m_s: -2 }], gravity_m_s2: 9.8 };

  it("reads nested fields and array indices", () => {
    expect(getPath(model, "bodies.1.vx0_m_s")).toBe(-2);
    expect(getNumber(model, "missing.field", 7)).toBe(7);
  });

  it("sets immutably, copying only the edited branch", () => {
    const next = setPath(model, "bodies.1.vx0_m_s", 3);
    expect(next.bodies[1]!.vx0_m_s).toBe(3);
    expect(model.bodies[1]!.vx0_m_s).toBe(-2);
    expect(next.bodies[0]).toBe(model.bodies[0]);
    expect(Array.isArray(next.bodies)).toBe(true);
    const both = setPaths(model, [
      ["gravity_m_s2", 1.62],
      ["bodies.0.vx0_m_s", 0],
    ]);
    expect(both.gravity_m_s2).toBe(1.62);
    expect(both.bodies[0]!.vx0_m_s).toBe(0);
  });
});

describe("timeline over a real engine run", () => {
  const run = fixture<SimulationResult>("projectile_drag.json");
  const samples = run.bodies[0]!.samples;
  const times = sampleTimes(samples);

  it("finds the floor and nearest returned sample", () => {
    const t = (times[3]! + times[4]!) / 2;
    expect(floorIndex(times, t)).toBe(3);
    expect(nearestIndex(times, times[4]! - 1e-6)).toBe(4);
    expect(floorIndex(times, -1)).toBe(0);
    expect(floorIndex(times, 1e9)).toBe(times.length - 1);
    expect(floorIndex(new Float64Array(), 0)).toBe(-1);
  });

  it("blends drawn positions between samples and lands exactly on returned samples", () => {
    expect(drawnPosition(samples, times, times[5]!)).toEqual(samples[5]!.position_m);
    const mid = drawnPosition(samples, times, (times[5]! + times[6]!) / 2)!;
    expect(mid.x).toBeCloseTo((samples[5]!.position_m.x + samples[6]!.position_m.x) / 2, 12);
    expect(blend(times, times.at(-1)! + 1)).toEqual({ i: times.length - 1, f: 0 });
    const ke = (s: BodySample) => s.kinetic_j;
    expect(drawnScalar(samples, times, times[2]!, ke)).toBe(samples[2]!.kinetic_j);
  });
});

describe("Coalescer", () => {
  it("keeps one request in flight and delivers only the latest input", async () => {
    const started: number[] = [];
    const delivered: number[] = [];
    const resolvers: (() => void)[] = [];
    const c = new Coalescer<number, number>(
      (n) => {
        started.push(n);
        return new Promise((r) => resolvers.push(() => r(n * 10)));
      },
      (out) => delivered.push(out),
      () => {}
    );
    c.push(1);
    c.push(2);
    c.push(3);
    expect(started).toEqual([1]);
    resolvers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toEqual([]); // 1 was superseded while computing
    expect(started).toEqual([1, 3]);
    resolvers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toEqual([30]);
    expect(c.busy).toBe(false);
  });

  it("ignores cancelled and superseded rejections", async () => {
    const errors: unknown[] = [];
    const c = new Coalescer<number, number>(
      () => Promise.reject("superseded"),
      () => {},
      (e) => errors.push(e)
    );
    c.push(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual([]);
  });
});

describe("simErrorMessage", () => {
  it("turns contract error codes into student-facing sentences", () => {
    expect(simErrorMessage("invalid_config: spring_constant_must_be_positive")).toBe("Spring constant must be positive");
    expect(simErrorMessage("stale_revision")).toMatch(/Refreshing/);
    expect(simErrorMessage("insufficient_data")).toMatch(/marked frames/);
    expect(simErrorMessage("numerical_instability: reduce the step")).toBe("The solver became unstable. Reduce the step");
  });
});
