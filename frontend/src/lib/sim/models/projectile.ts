import { graph } from "../quantities";
import { drawBlock, drawGround } from "../scene/draw";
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
  positionVector,
  quadraticDragParam,
  restitutionParam,
  SQ,
  uniformTime,
  V,
  velocityHandle,
  velocityVector,
} from "./common";
import type { EquationLine, ModelView } from "./types";

type M = ModelOf<"projectile">;
const m = (x: PhysicsModel) => x as M;
const hasDrag = (x: M) => (x.linear_drag_kg_s ?? 0) > 0 || (x.quadratic_drag_kg_m ?? 0) > 0 || !!x.drag_medium;

export const projectileView: ModelView = {
  type: "projectile",
  title: "Projectile motion",
  blurb: "Launch a ball at any speed and angle, with optional air drag and a bouncing floor.",
  group: "Motion",
  axis: "free",
  defaultConfig: () => ({
    name: "Projectile motion",
    model: {
      type: "projectile",
      mass_kg: 0.2,
      x0_m: 0,
      y0_m: 1,
      vx0_m_s: 6,
      vy0_m_s: 7,
      gravity_m_s2: 9.80665,
      linear_drag_kg_s: 0,
      quadratic_drag_kg_m: 0,
      drag_medium: null,
      wind_vx_m_s: 0,
      wind_vy_m_s: 0,
      ground_y_m: 0,
      restitution: 0,
    },
    time: uniformTime(2, 0.005),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Ball", kind: "ball", sizeM: 0.06, minPx: 8, slot: 1 }],
  initialPosition: (x) => ({ x: m(x).x0_m, y: m(x).y0_m }),
  sections: () => [
    { id: "object", title: "Object", params: [massParam()] },
    {
      id: "environment",
      title: "Environment",
      params: [
        gravityParam(),
        linearDragParam(),
        quadraticDragParam(),
        { kind: "number", path: "wind_vx_m_s", label: "Wind", sym: { base: "w", sub: "x" }, unit: "m/s", min: -20, max: 20, step: 0.1, digits: 1, hint: "Drag acts relative to the moving air" },
        groundParam(),
        restitutionParam("restitution", "Bounce restitution"),
      ],
    },
  ],
  vectors: () => [positionVector("x0_m", "y0_m", 20), velocityVector("vx0_m_s", "vy0_m_s", 30)],
  graphs: () => [graph("y"), graph(["vx", "vy"], "t", "Velocity")],
  readouts: () => ["t", "x", "y", "vx", "vy", "speed", "ax", "ay", "K", "U", "E"],
  extent(x, b) {
    const p = m(x);
    if (p.ground_y_m !== null && p.ground_y_m !== undefined) {
      b.minY = Math.min(b.minY, p.ground_y_m - 0.05);
    }
    b.minX = Math.min(b.minX, p.x0_m - 0.3);
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const g = p.ground_y_m;
    if (g === null || g === undefined) return;
    const gy = d.px(0, g).y;
    drawGround(d.ctx, -20, d.width + 20, gy, d.th);
    // A launch pedestal when the ball starts above the floor
    const h = p.y0_m - g - 0.06;
    if (h > 0.05) {
      const base = d.px(p.x0_m, g);
      const w = Math.max(14, Math.min(40, d.len(0.18)));
      drawBlock(d.ctx, base.x, base.y, w, d.len(h), 0, d.th.surface, d.th);
      d.ctx.save();
      d.ctx.strokeStyle = d.th.surfaceEdge;
      d.ctx.lineWidth = 1;
      d.ctx.strokeRect(base.x - w / 2 + 0.5, base.y - d.len(h) + 0.5, w - 1, d.len(h) - 1);
      d.ctx.restore();
    }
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
    const lines: EquationLine[] = [];
    if (!hasDrag(p)) {
      lines.push({
        caption: "Horizontal position",
        symbolic: [V("x"), O("="), V("x", "0"), O("+"), V("v", "0x"), V("t")],
        substituted: [N(p.x0_m), O("+"), N(p.vx0_m_s, 2, true), N(t, 3, true)],
        result: { value: s?.position_m.x, unit: "m", digits: 3 },
      });
      lines.push({
        caption: "Vertical position",
        symbolic: [V("y"), O("="), V("y", "0"), O("+"), V("v", "0y"), V("t"), O("−"), HALF, V("g"), SQ([V("t")])],
        substituted: [N(p.y0_m), O("+"), N(p.vy0_m_s, 2, true), N(t, 3, true), O("−"), HALF, N(p.gravity_m_s2, 2, true), SQ([N(t, 3, true)])],
        result: { value: s?.position_m.y, unit: "m", digits: 3 },
      });
      lines.push({
        caption: "Vertical velocity",
        symbolic: [V("v", "y"), O("="), V("v", "0y"), O("−"), V("g"), V("t")],
        substituted: [N(p.vy0_m_s), O("−"), N(p.gravity_m_s2, 2, true), N(t, 3, true)],
        result: { value: s?.velocity_m_s.y, unit: "m/s", digits: 3 },
      });
    } else {
      lines.push({
        caption: "Newton's second law with drag",
        symbolic: [V("m"), V("a", "", true), O("="), V("m"), V("g", "", true), O("−"), V("b"), V("v", "", true), O("−"), V("c", "2"), O("|"), V("v", "", true), O("|"), V("v", "", true)],
      });
      lines.push({
        caption: "Vertical acceleration",
        symbolic: [V("a", "y"), O("="), O("−"), V("g"), O("−"), F([V("b")], [V("m")]), V("v", "y"), O("−"), F([V("c", "2")], [V("m")]), V("v"), V("v", "y")],
        substituted: [O("−"), N(p.gravity_m_s2), O("−"), F([N(p.linear_drag_kg_s ?? 0, 3)], [N(p.mass_kg, 3)]), N(s?.velocity_m_s.y, 2, true), O("−"), F([N(p.quadratic_drag_kg_m ?? 0, 4)], [N(p.mass_kg, 3)]), N(s?.speed_m_s, 2, true), N(s?.velocity_m_s.y, 2, true)],
        result: { value: s?.acceleration_m_s2.y, unit: "m/s²", digits: 3 },
      });
      if (e.metrics.terminal_velocity_m_s !== undefined) {
        lines.push({
          caption: "Terminal speed",
          symbolic: [V("v", "T")],
          result: { value: e.metrics.terminal_velocity_m_s, unit: "m/s", digits: 2 },
        });
      }
    }
    if (s) {
      lines.push({
        caption: "Mechanical energy",
        symbolic: [V("E"), O("="), HALF, V("m"), SQ([V("v")]), O("+"), V("m"), V("g"), V("y")],
        substituted: [HALF, N(p.mass_kg, 3, true), SQ([N(s.speed_m_s, 2, true)]), O("+"), N(p.mass_kg, 3, true), N(p.gravity_m_s2, 2, true), N(s.position_m.y - (e.config.energy_reference_y_m ?? 0), 3, true)],
        result: { value: s.total_energy_j, unit: "J", digits: 3 },
      });
    }
    if (e.metrics.range_at_y0_m !== undefined) {
      lines.push({ caption: "Range back to launch height", symbolic: [V("R")], result: { value: e.metrics.range_at_y0_m, unit: "m", digits: 3 } });
    }
    if (e.metrics.apex_y_m !== undefined) {
      lines.push({ caption: "Highest point", symbolic: [V("y", "max")], result: { value: e.metrics.apex_y_m, unit: "m", digits: 3 } });
    }
    return lines;
  },
};
