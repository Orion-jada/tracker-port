import { afterEach, describe, expect, it } from "vitest";
import { setSimHostForTests } from "../host";
import { viewFor } from "../models";
import { setPath } from "../paths";
import { SimDocument } from "../simDoc.svelte";
import type { SimulationConfig, SimulationResult } from "../types";
import { fixture, flush, testHost } from "./fixtures";

const run = fixture<SimulationResult>("projectile_drag.json");
const quiet = () => {};

afterEach(() => setSimHostForTests(null));

function doc(handlers: Parameters<typeof testHost>[0]) {
  const host = testHost(handlers);
  setSimHostForTests(host);
  const d = new SimDocument(quiet, { autosaveKey: null, initial: viewFor("projectile").defaultConfig() });
  return { host, d };
}

describe("SimDocument against the simulation contract", () => {
  it("runs through sim_run with a latest-wins request id and shows the returned samples", async () => {
    const { host, d } = doc({ sim_run: () => run });
    await flush();
    expect(host.calls[0]?.command).toBe("sim_run");
    const args = host.calls[0]!.args as { requestId: number; channel: string; config: SimulationConfig };
    expect(args.requestId).toBe(1);
    expect(args.channel).toMatch(/^standalone:/);
    expect(d.status).toBe("idle");
    expect(d.tracks[0]!.samples).toBe(run.bodies[0]!.samples);
    expect(d.sampleAt(0, 0)?.position_m).toEqual(run.bodies[0]!.samples[0]!.position_m);
  });

  it("records one undo step per edit and one per gesture, however many previews", async () => {
    const { host, d } = doc({ sim_run: () => run });
    await flush();
    const start = d.config;
    d.apply(setPath(d.config, "model.gravity_m_s2", 1.62), "Gravity");
    d.beginGesture("Initial velocity");
    for (let v = 1; v <= 5; v++) d.preview(setPath(d.config, "model.vx0_m_s", v));
    d.endGesture();
    await flush();
    expect(d.canUndo).toBe(true);
    expect(d.undoLabel).toBe("Initial velocity");
    d.undo();
    expect(d.undoLabel).toBe("Gravity");
    d.undo();
    expect(d.config).toEqual(start);
    expect(d.canUndo).toBe(false);
    d.redo();
    expect((d.config.model as { gravity_m_s2: number }).gravity_m_s2).toBe(1.62);
    // previews coalesce: far fewer engine calls than edits
    expect(host.calls.length).toBeLessThan(9);
  });

  it("cancelling a gesture restores the configuration without an undo step", async () => {
    const { d } = doc({ sim_run: () => run });
    await flush();
    const start = d.config;
    d.beginGesture("Drag");
    d.preview(setPath(d.config, "model.vx0_m_s", 42));
    d.cancelGesture();
    expect(d.config).toBe(start);
    expect(d.canUndo).toBe(false);
  });

  it("reports engine rejections in plain language", async () => {
    const { d } = doc({
      sim_run: () => {
        throw "invalid_config: mass_must_be_positive";
      },
    });
    await flush();
    expect(d.status).toBe("error");
    expect(d.error).toBe("Mass must be positive");
  });

  it("can route runs through another command (used by Compare)", async () => {
    const seen: number[] = [];
    const host = testHost({});
    setSimHostForTests(host);
    const d = new SimDocument(quiet, {
      autosaveKey: null,
      initial: viewFor("projectile").defaultConfig(),
      channel: "compare:1",
      runner: async (_config, id) => {
        seen.push(id);
        return run;
      },
    });
    await flush();
    expect(seen).toEqual([1]);
    expect(host.calls).toEqual([]);
    expect(d.result).toBe(run);
  });
});
