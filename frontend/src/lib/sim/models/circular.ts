import { graph } from "../quantities";
import { drawBall, drawPivot } from "../scene/draw";
import type { ModelOf, PhysicsModel } from "../types";
import { DEG, F, fmt, massParam, N, O, round, SQ, uniformTime, V } from "./common";
import type { Handle, ModelView } from "./types";

type M = ModelOf<"uniform_circular_motion">;
const m = (x: PhysicsModel) => x as M;
const center = (p: M) => ({ x: p.center_x_m ?? 0, y: p.center_y_m ?? 0 });

const radiusHandle: Handle = {
  id: "move-0",
  body: 0,
  kind: "move",
  cursor: "grab",
  at: (d) => {
    const p = m(d.model);
    const c = center(p);
    return { x: c.x + p.radius_m * Math.cos(p.theta0_rad), y: c.y + p.radius_m * Math.sin(p.theta0_rad) };
  },
  drag(model, world, start) {
    const p = m(model);
    const c = center(p);
    const w = { x: world.x - start.offset.x - c.x, y: world.y - start.offset.y - c.y };
    const r = Math.max(0.05, Math.hypot(w.x, w.y));
    return { ...p, radius_m: round(r, 3), theta0_rad: round(Math.atan2(w.y, w.x) / DEG, 1) * DEG };
  },
  hud: (model) => `R = ${fmt(m(model).radius_m, 2)} m   θ₀ = ${fmt(m(model).theta0_rad / DEG, 1)}°`,
};

export const circularView: ModelView = {
  type: "uniform_circular_motion",
  title: "Circular motion",
  blurb: "An object on a string moving at constant speed. See why the acceleration points to the center.",
  group: "Motion",
  axis: "free",
  defaultConfig: () => ({
    name: "Circular motion",
    model: { type: "uniform_circular_motion", mass_kg: 0.5, center_x_m: 0, center_y_m: 0, radius_m: 1, theta0_rad: 0, omega_rad_s: 2 },
    time: uniformTime(6, 0.005),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Puck", kind: "ball", sizeM: 0.07, minPx: 9, slot: 6 }],
  initialPosition: (x) => {
    const p = m(x);
    const c = center(p);
    return { x: c.x + p.radius_m * Math.cos(p.theta0_rad), y: c.y + p.radius_m * Math.sin(p.theta0_rad) };
  },
  sections: () => [
    { id: "object", title: "Object", params: [massParam()] },
    {
      id: "motion",
      title: "Motion",
      params: [
        { kind: "number", path: "radius_m", label: "Radius", sym: { base: "R" }, unit: "m", min: 0.1, max: 5, step: 0.01, digits: 2, hardMin: 1e-6 },
        { kind: "number", path: "omega_rad_s", label: "Angular velocity", sym: { base: "ω" }, unit: "rad/s", min: -10, max: 10, step: 0.05, digits: 2, hint: "Positive is counterclockwise" },
        { kind: "number", path: "theta0_rad", label: "Starting angle", sym: { base: "θ", sub: "0" }, unit: "°", min: -180, max: 180, step: 1, digits: 0 },
      ],
    },
  ],
  vectors: () => [],
  graphs: () => [graph(["x", "y"], "t", "Position"), graph(["vx", "vy"], "t", "Velocity")],
  readouts: () => ["t", "theta", "x", "y", "speed", "ax", "ay", "K", "L"],
  extent(x, b) {
    const p = m(x);
    const c = center(p);
    b.minX = Math.min(b.minX, c.x - p.radius_m);
    b.maxX = Math.max(b.maxX, c.x + p.radius_m);
    b.minY = Math.min(b.minY, c.y - p.radius_m);
    b.maxY = Math.max(b.maxY, c.y + p.radius_m);
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const c = d.px(center(p).x, center(p).y);
    d.ctx.save();
    d.ctx.strokeStyle = d.th.inkFaint;
    d.ctx.setLineDash([4, 5]);
    d.ctx.lineWidth = 1;
    d.ctx.beginPath();
    d.ctx.arc(c.x, c.y, d.len(p.radius_m), 0, Math.PI * 2);
    d.ctx.stroke();
    d.ctx.restore();
  },
  drawConnectors(d, t, style) {
    const p = m(d.model);
    const pos = d.pos(0, t);
    if (!pos) return;
    const c = d.px(center(p).x, center(p).y);
    const b = d.px(pos.x, pos.y);
    d.ctx.save();
    d.ctx.globalAlpha *= style.ghost ? 0.2 : 1;
    d.ctx.strokeStyle = d.th.string;
    d.ctx.lineWidth = 1.25;
    d.ctx.beginPath();
    d.ctx.moveTo(c.x, c.y);
    d.ctx.lineTo(b.x, b.y);
    d.ctx.stroke();
    d.ctx.restore();
    if (!style.ghost) drawPivot(d.ctx, c.x, c.y, d.th);
  },
  drawBody(d, body, t, style) {
    const pos = d.pos(0, t);
    if (!pos) return;
    const c = d.px(pos.x, pos.y);
    drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
  },
  handles: () => [radiusHandle],
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    return [
      { caption: "Speed", symbolic: [V("v"), O("="), V("ω"), V("R")], substituted: [N(Math.abs(p.omega_rad_s), 2, true), N(p.radius_m, 2, true)], result: { value: s?.speed_m_s ?? e.metrics.speed_m_s, unit: "m/s", digits: 3 } },
      { caption: "Centripetal acceleration", symbolic: [V("a", "c"), O("="), F([SQ([V("v")])], [V("R")]), O("="), SQ([V("ω")]), V("R")], substituted: [SQ([N(Math.abs(p.omega_rad_s), 2, true)]), N(p.radius_m, 2, true)], result: { value: e.metrics.centripetal_accel_m_s2, unit: "m/s²", digits: 3 } },
      { caption: "Net (centripetal) force", symbolic: [V("F", "c"), O("="), V("m"), V("a", "c")], substituted: [N(p.mass_kg, 2, true), N(e.metrics.centripetal_accel_m_s2, 3, true)], result: { value: e.metrics.centripetal_force_n, unit: "N", digits: 3 } },
      { caption: "Period", symbolic: [V("T"), O("="), F([O("2π")], [O("|"), V("ω"), O("|")])], substituted: [F([O("2π")], [N(Math.abs(p.omega_rad_s), 2)])], result: { value: e.metrics.period_s, unit: "s", digits: 3 } },
    ];
  },
};
