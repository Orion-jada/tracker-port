import { graph } from "../quantities";
import { drawAngleArc, drawBall, drawMount } from "../scene/draw";
import type { ModelOf, PhysicsModel } from "../types";
import { DEG, F, fmt, gravityParam, HALF, massParam, N, O, round, SQ, uniformTime, V } from "./common";
import type { DrawContext, EquationLine, Handle, ModelView } from "./types";

type M = ModelOf<"pendulum">;
const m = (x: PhysicsModel) => x as M;

function pivot(p: M) {
  return { x: p.pivot_x_m ?? 0, y: p.pivot_y_m ?? 0 };
}

function thetaAt(d: DrawContext, t: number): number {
  return d.scalar(0, t, (s) => s.angle_rad) ?? m(d.model).theta0_rad;
}

function bobAt(p: M, theta: number) {
  const pv = pivot(p);
  return { x: pv.x + p.length_m * Math.sin(theta), y: pv.y - p.length_m * Math.cos(theta) };
}

const bobHandle: Handle = {
  id: "move-0",
  body: 0,
  kind: "angle",
  cursor: "grab",
  at: (d) => bobAt(m(d.model), m(d.model).theta0_rad),
  drag(model, world, start) {
    const p = m(model);
    const pv = pivot(p);
    const w = { x: world.x - start.offset.x, y: world.y - start.offset.y };
    // Angle from straight down, counterclockwise positive (SIMULATION_API.md convention)
    const theta = Math.atan2(w.x - pv.x, -(w.y - pv.y));
    return { ...p, theta0_rad: round(theta / DEG, 1) * DEG, omega0_rad_s: p.omega0_rad_s };
  },
  hud: (model) => `θ₀ = ${fmt(m(model).theta0_rad / DEG, 1)}°`,
};

export const pendulumView: ModelView = {
  type: "pendulum",
  title: "Pendulum",
  blurb: "A bob on a string. Compare the exact motion with the small-angle model and add damping.",
  group: "Oscillations",
  axis: "free",
  defaultConfig: () => ({
    name: "Pendulum",
    model: {
      type: "pendulum",
      mass_kg: 0.5,
      length_m: 1,
      gravity_m_s2: 9.80665,
      damping_n_m_s: 0,
      pivot_x_m: 0,
      pivot_y_m: 0,
      theta0_rad: 30 * DEG,
      omega0_rad_s: 0,
      small_angle_approximation: false,
    },
    time: uniformTime(6, 0.005),
    energy_reference_y_m: -1,
  }),
  // Zero of potential energy at the bob's lowest point, so U = mgL(1 − cos θ) as written
  normalize: (c) => {
    const p = m(c.model);
    return { ...c, energy_reference_y_m: (p.pivot_y_m ?? 0) - p.length_m };
  },
  bodies: () => [{ index: 0, id: "body_1", name: "Bob", kind: "bob", sizeM: 0.06, minPx: 10, slot: 5 }],
  initialPosition: (x) => bobAt(m(x), m(x).theta0_rad),
  sections: () => [
    { id: "object", title: "Bob", params: [massParam()] },
    {
      id: "pendulum",
      title: "Pendulum",
      params: [
        { kind: "number", path: "length_m", label: "Length", sym: { base: "L" }, unit: "m", min: 0.1, max: 5, step: 0.01, digits: 2, hardMin: 1e-4 },
        { kind: "number", path: "damping_n_m_s", label: "Damping", sym: { base: "c" }, unit: "N·m·s", min: 0, max: 0.5, step: 0.001, digits: 3, hardMin: 0 },
        { kind: "toggle", path: "small_angle_approximation", label: "Small-angle model", hint: "Replace sin θ with θ (exact only for small swings)" },
      ],
    },
    {
      id: "initial",
      title: "Release",
      params: [
        { kind: "number", path: "theta0_rad", label: "Release angle", sym: { base: "θ", sub: "0" }, unit: "°", min: -170, max: 170, step: 0.5, digits: 1 },
        { kind: "number", path: "omega0_rad_s", label: "Initial angular velocity", sym: { base: "ω", sub: "0" }, unit: "rad/s", min: -10, max: 10, step: 0.05, digits: 2 },
      ],
    },
    { id: "environment", title: "Environment", params: [gravityParam()] },
  ],
  vectors: () => [],
  graphs: () => [graph("theta"), graph(["K", "U", "E"], "t", "Energy")],
  readouts: () => ["t", "theta", "omega", "alpha", "speed", "K", "U", "E"],
  extent(x, b) {
    const p = m(x);
    const pv = pivot(p);
    b.minX = Math.min(b.minX, pv.x - p.length_m);
    b.maxX = Math.max(b.maxX, pv.x + p.length_m);
    b.minY = Math.min(b.minY, pv.y - p.length_m - 0.1);
    b.maxY = Math.max(b.maxY, pv.y + 0.15);
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const pv = pivot(p);
    const a = d.px(pv.x, pv.y);
    drawMount(d.ctx, a.x, a.y, 30, "up", d.th);
    // Vertical reference
    const down = d.px(pv.x, pv.y - p.length_m * 1.08);
    d.ctx.save();
    d.ctx.strokeStyle = d.th.inkFaint;
    d.ctx.setLineDash([3, 4]);
    d.ctx.lineWidth = 1;
    d.ctx.beginPath();
    d.ctx.moveTo(a.x, a.y);
    d.ctx.lineTo(down.x, down.y);
    d.ctx.stroke();
    d.ctx.restore();
  },
  drawConnectors(d, t, style) {
    const p = m(d.model);
    const pv = d.px(pivot(p).x, pivot(p).y);
    const bob = bobAt(p, thetaAt(d, t));
    const b = d.px(bob.x, bob.y);
    d.ctx.save();
    d.ctx.globalAlpha *= style.ghost ? 0.22 : 1;
    d.ctx.strokeStyle = d.th.string;
    d.ctx.lineWidth = 1.25;
    d.ctx.beginPath();
    d.ctx.moveTo(pv.x, pv.y);
    d.ctx.lineTo(b.x, b.y);
    d.ctx.stroke();
    // Pivot pin
    d.ctx.fillStyle = d.th.steelDark;
    d.ctx.beginPath();
    d.ctx.arc(pv.x, pv.y, 2.5, 0, Math.PI * 2);
    d.ctx.fill();
    d.ctx.restore();
  },
  drawBody(d, body, t, style) {
    const p = m(d.model);
    // The string is rigid: draw the bob at exactly L from the pivot using the returned angle
    const bob = bobAt(p, thetaAt(d, t));
    const c = d.px(bob.x, bob.y);
    drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
  },
  vectorOrigin: (d, _b, t) => bobAt(m(d.model), thetaAt(d, t)),
  drawAnnotations(d) {
    const p = m(d.model);
    const th = thetaAt(d, d.t);
    if (Math.abs(th) < 0.5 * DEG) return;
    const a = d.px(pivot(p).x, pivot(p).y);
    const r = Math.min(56, d.len(p.length_m) * 0.42);
    // Canvas angles: straight down is +π/2; CCW world θ moves toward +x (smaller canvas angle)
    const down = Math.PI / 2;
    drawAngleArc(d.ctx, a.x, a.y, r, down, down - th, `${fmt(th / DEG, 1)}°`, d.th);
  },
  handles: () => [bobHandle],
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    const small = !!p.small_angle_approximation;
    const lines: EquationLine[] = [
      {
        caption: small ? "Equation of motion (small-angle model)" : "Equation of motion",
        symbolic: [V("α"), O("="), O("−"), F([V("g")], [V("L")]), ...(small ? [V("θ")] : [O("sin"), V("θ")]), ...((p.damping_n_m_s ?? 0) > 0 ? [O("−"), F([V("c")], [V("m"), SQ([V("L")])]), V("ω")] : [])],
        substituted: [O("−"), F([N(p.gravity_m_s2)], [N(p.length_m)]), ...(small ? [N(s?.angle_rad, 3, true)] : [O("sin"), O(`(${fmt(((s?.angle_rad ?? p.theta0_rad) / DEG), 1)}°)`)])],
        result: { value: s?.alpha_rad_s2, unit: "rad/s²", digits: 3 },
      },
      {
        caption: "Small-angle period",
        symbolic: [V("T", "0"), O("="), O("2π"), { k: "sqrt", body: [F([V("L")], [V("g")])] }],
        substituted: [O("2π"), { k: "sqrt", body: [F([N(p.length_m)], [N(p.gravity_m_s2)])] }],
        result: { value: e.metrics.small_angle_period_s, unit: "s", digits: 4 },
      },
    ];
    if (e.metrics.exact_nonlinear_period_s !== undefined) {
      lines.push({ caption: `Exact period at θ₀ = ${fmt(Math.abs(p.theta0_rad) / DEG, 1)}°`, symbolic: [V("T")], result: { value: e.metrics.exact_nonlinear_period_s, unit: "s", digits: 4 } });
    }
    if (s) {
      lines.push({
        caption: "Energy",
        symbolic: [V("E"), O("="), HALF, V("m"), SQ([V("v")]), O("+"), V("m"), V("g"), V("L"), O("(1 − cos"), V("θ"), O(")")],
        substituted: [HALF, N(p.mass_kg, 2, true), SQ([N(s.speed_m_s, 3, true)]), O("+"), N(p.mass_kg, 2, true), N(p.gravity_m_s2, 2, true), N(p.length_m, 2, true), O(`(1 − cos ${fmt((s.angle_rad ?? 0) / DEG, 1)}°)`)],
        result: { value: s.total_energy_j, unit: "J", digits: 4 },
      });
    }
    return lines;
  },
};
