import { graph } from "../quantities";
import type { ModelOf, PhysicsModel } from "../types";
import { drawBallBody, HALF, massParam, moveHandle, N, O, positionVector, SQ, uniformTime, V, velocityHandle, velocityVector } from "./common";
import type { ModelView } from "./types";

type M = ModelOf<"constant_acceleration">;
const m = (x: PhysicsModel) => x as M;

export const constantAccelView: ModelView = {
  type: "constant_acceleration",
  title: "Constant acceleration",
  blurb: "Kinematics in one or two dimensions with any constant acceleration vector.",
  group: "Motion",
  axis: "free",
  defaultConfig: () => ({
    name: "Constant acceleration",
    model: { type: "constant_acceleration", mass_kg: 1, x0_m: 0, y0_m: 0, vx0_m_s: 3, vy0_m_s: 0, ax_m_s2: -1, ay_m_s2: 0 },
    time: uniformTime(5, 0.005),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Object", kind: "ball", sizeM: 0.06, minPx: 9, slot: 1 }],
  initialPosition: (x) => ({ x: m(x).x0_m, y: m(x).y0_m }),
  sections: () => [{ id: "object", title: "Object", params: [massParam()] }],
  vectors: () => [
    positionVector("x0_m", "y0_m", 10),
    velocityVector("vx0_m_s", "vy0_m_s", 10),
    { id: "acceleration", label: "Acceleration", sym: { base: "a" }, unit: "m/s²", xPath: "ax_m_s2", yPath: "ay_m_s2", range: 10, digits: 2, components: ["x", "y"] },
  ],
  graphs: () => [graph("x"), graph("vx")],
  readouts: () => ["t", "x", "y", "vx", "vy", "ax", "ay", "K"],
  extent(x, b) {
    b.minX = Math.min(b.minX, m(x).x0_m - 0.5);
    b.maxX = Math.max(b.maxX, m(x).x0_m + 0.5);
    b.minY = Math.min(b.minY, m(x).y0_m - 0.5);
    b.maxY = Math.max(b.maxY, m(x).y0_m + 0.5);
  },
  drawBody: drawBallBody,
  handles: () => [
    moveHandle(0, "x0_m", "y0_m", (d) => ({ x: m(d.model).x0_m, y: m(d.model).y0_m })),
    velocityHandle(0, "vx0_m_s", "vy0_m_s", (d) => ({ x: m(d.model).x0_m, y: m(d.model).y0_m })),
  ],
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    const t = s?.t_s ?? e.t;
    return [
      {
        caption: "Position x",
        symbolic: [V("x"), O("="), V("x", "0"), O("+"), V("v", "0x"), V("t"), O("+"), HALF, V("a", "x"), SQ([V("t")])],
        substituted: [N(p.x0_m), O("+"), N(p.vx0_m_s, 2, true), N(t, 3, true), O("+"), HALF, N(p.ax_m_s2, 2, true), SQ([N(t, 3, true)])],
        result: { value: s?.position_m.x, unit: "m", digits: 3 },
      },
      {
        caption: "Position y",
        symbolic: [V("y"), O("="), V("y", "0"), O("+"), V("v", "0y"), V("t"), O("+"), HALF, V("a", "y"), SQ([V("t")])],
        substituted: [N(p.y0_m), O("+"), N(p.vy0_m_s, 2, true), N(t, 3, true), O("+"), HALF, N(p.ay_m_s2, 2, true), SQ([N(t, 3, true)])],
        result: { value: s?.position_m.y, unit: "m", digits: 3 },
      },
      {
        caption: "Velocity x",
        symbolic: [V("v", "x"), O("="), V("v", "0x"), O("+"), V("a", "x"), V("t")],
        substituted: [N(p.vx0_m_s), O("+"), N(p.ax_m_s2, 2, true), N(t, 3, true)],
        result: { value: s?.velocity_m_s.x, unit: "m/s", digits: 3 },
      },
    ];
  },
};
