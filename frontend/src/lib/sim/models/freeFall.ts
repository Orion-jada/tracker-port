import { graph } from "../quantities";
import { drawGround } from "../scene/draw";
import type { ModelOf, PhysicsModel } from "../types";
import {
  drawBallBody,
  F,
  gravityParam,
  groundParam,
  HALF,
  linearDragParam,
  massParam,
  moveHandle,
  N,
  O,
  quadraticDragParam,
  restitutionParam,
  SQ,
  uniformTime,
  V,
  velocityHandle,
} from "./common";
import type { EquationLine, ModelView } from "./types";

type M = ModelOf<"free_fall">;
const m = (x: PhysicsModel) => x as M;

export const freeFallView: ModelView = {
  type: "free_fall",
  title: "Free fall",
  blurb: "Drop or toss a ball straight up. Add air drag to reach terminal velocity, or a floor to bounce.",
  group: "Motion",
  axis: "y",
  defaultConfig: () => ({
    name: "Free fall",
    model: {
      type: "free_fall",
      mass_kg: 0.2,
      x0_m: 0,
      y0_m: 2,
      vy0_m_s: 0,
      gravity_m_s2: 9.80665,
      linear_drag_kg_s: 0,
      quadratic_drag_kg_m: 0,
      drag_medium: null,
      ground_y_m: 0,
      restitution: 0.75,
    },
    time: uniformTime(3, 0.005),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Ball", kind: "ball", sizeM: 0.06, minPx: 9, slot: 1 }],
  initialPosition: (x) => ({ x: m(x).x0_m ?? 0, y: m(x).y0_m }),
  sections: () => [
    { id: "object", title: "Object", params: [massParam()] },
    {
      id: "environment",
      title: "Environment",
      params: [gravityParam(), linearDragParam(), quadraticDragParam(), groundParam(), restitutionParam("restitution", "Bounce restitution")],
    },
  ],
  vectors: () => [
    { id: "position", label: "Initial height", sym: { base: "y", sub: "0" }, unit: "m", xPath: "y0_m", yPath: null, range: 20, digits: 2, components: ["y"] },
    { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vy0_m_s", yPath: null, range: 20, digits: 2, components: ["y"] },
  ],
  graphs: () => [graph("y"), graph("vy")],
  readouts: () => ["t", "y", "vy", "ay", "K", "U", "E", "sys_Q"],
  extent(x, b) {
    const p = m(x);
    const cx = p.x0_m ?? 0;
    b.minX = Math.min(b.minX, cx - 1.2);
    b.maxX = Math.max(b.maxX, cx + 1.2);
    if (p.ground_y_m !== null && p.ground_y_m !== undefined) b.minY = Math.min(b.minY, p.ground_y_m - 0.05);
  },
  drawEnvironment(d) {
    const g = m(d.model).ground_y_m;
    if (g === null || g === undefined) return;
    drawGround(d.ctx, -20, d.width + 20, d.px(0, g).y, d.th);
  },
  drawBody: drawBallBody,
  handles: () => [
    moveHandle(0, null, "y0_m", (d) => ({ x: m(d.model).x0_m ?? 0, y: m(d.model).y0_m })),
    velocityHandle(0, null, "vy0_m_s", (d) => ({ x: m(d.model).x0_m ?? 0, y: m(d.model).y0_m })),
  ],
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    const t = s?.t_s ?? e.t;
    const drag = (p.linear_drag_kg_s ?? 0) > 0 || (p.quadratic_drag_kg_m ?? 0) > 0 || !!p.drag_medium;
    const lines: EquationLine[] = [];
    if (!drag) {
      lines.push({
        caption: "Position (until the first bounce)",
        symbolic: [V("y"), O("="), V("y", "0"), O("+"), V("v", "0"), V("t"), O("−"), HALF, V("g"), SQ([V("t")])],
        substituted: [N(p.y0_m), O("+"), N(p.vy0_m_s, 2, true), N(t, 3, true), O("−"), HALF, N(p.gravity_m_s2, 2, true), SQ([N(t, 3, true)])],
        result: { value: s?.position_m.y, unit: "m", digits: 3 },
      });
      lines.push({
        caption: "Velocity",
        symbolic: [V("v", "y"), O("="), V("v", "0"), O("−"), V("g"), V("t")],
        substituted: [N(p.vy0_m_s), O("−"), N(p.gravity_m_s2, 2, true), N(t, 3, true)],
        result: { value: s?.velocity_m_s.y, unit: "m/s", digits: 3 },
      });
    } else {
      lines.push({
        caption: "Acceleration with drag",
        symbolic: [V("a", "y"), O("="), O("−"), V("g"), O("−"), F([V("b")], [V("m")]), V("v", "y"), O("−"), F([V("c", "2")], [V("m")]), O("|"), V("v", "y"), O("|"), V("v", "y")],
        substituted: [O("−"), N(p.gravity_m_s2), O("−"), F([N(p.linear_drag_kg_s ?? 0, 3)], [N(p.mass_kg, 3)]), N(s?.velocity_m_s.y, 2, true), O("−"), F([N(p.quadratic_drag_kg_m ?? 0, 4)], [N(p.mass_kg, 3)]), N(Math.abs(s?.velocity_m_s.y ?? 0), 2, true), N(s?.velocity_m_s.y, 2, true)],
        result: { value: s?.acceleration_m_s2.y, unit: "m/s²", digits: 3 },
      });
      if (e.metrics.terminal_velocity_m_s !== undefined) {
        lines.push({ caption: "Terminal speed", symbolic: [V("v", "T")], result: { value: e.metrics.terminal_velocity_m_s, unit: "m/s", digits: 3 } });
      }
    }
    if (s) {
      lines.push({
        caption: "Energy",
        symbolic: [V("E"), O("="), HALF, V("m"), SQ([V("v")]), O("+"), V("m"), V("g"), V("y")],
        substituted: [HALF, N(p.mass_kg, 3, true), SQ([N(s.speed_m_s, 2, true)]), O("+"), N(p.mass_kg, 3, true), N(p.gravity_m_s2, 2, true), N(s.position_m.y - (e.config.energy_reference_y_m ?? 0), 3, true)],
        result: { value: s.total_energy_j, unit: "J", digits: 3 },
      });
    }
    if (e.system && e.system.dissipated_energy_j > 1e-9) {
      lines.push({ caption: "Energy lost in bounces and drag", symbolic: [V("E", "th")], result: { value: e.system.dissipated_energy_j, unit: "J", digits: 3 } });
    }
    return lines;
  },
};
