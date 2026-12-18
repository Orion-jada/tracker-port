
import { graph } from "../quantities";
import { drawAngleArc, drawBlock, drawGround, drawHud, drawWedge } from "../scene/draw";
import type { ModelOf, PhysicsModel, Point } from "../types";
import { DEG, fmt, gravityParam, massParam, N, O, round, uniformTime, V } from "./common";
import type { DrawContext, EquationLine, Handle, ModelView } from "./types";

type M = ModelOf<"inclined_plane">;
const m = (x: PhysicsModel) => x as M;

const BLOCK_W = 0.32;
const BLOCK_H = 0.2;

function frame(p: M) {
  const th = p.incline_angle_rad;
  return { ox: p.origin_x_m ?? 0, oy: p.origin_y_m ?? 0, ux: Math.cos(th), uy: Math.sin(th), nx: -Math.sin(th), ny: Math.cos(th) };
}

function at(p: M, s: number): Point {
  const f = frame(p);
  return { x: f.ox + s * f.ux, y: f.oy + s * f.uy };
}

/** Ramp span along s, covering the start, any stops and the run's travel. */
function span(p: M, d?: DrawContext): [number, number] {
  let lo = Math.min(0, p.s0_m, p.min_s_m ?? Infinity);
  let hi = Math.max(p.s0_m, p.max_s_m ?? -Infinity, 1.6);
  const tr = d?.track(0);
  if (tr) {
    for (const s of tr.samples) {
      const v = s.incline_s_m;
      if (v === null || v === undefined) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return [lo - 0.3, hi + BLOCK_W + 0.35];
}

function blockSize(d: DrawContext) {
  return { w: Math.max(26, d.len(BLOCK_W)), h: Math.max(16, d.len(BLOCK_H)) };
}

function center(d: DrawContext, s: number): Point {
  const p = m(d.model);
  const f = frame(p);
  const { h } = blockSize(d);
  const base = at(p, s);
  const hm = h / d.view.scale / 2;
  return { x: base.x + f.nx * hm, y: base.y + f.ny * hm };
}

function sAt(d: DrawContext, t: number): number {
  return d.scalar(0, t, (x) => x.incline_s_m) ?? m(d.model).s0_m;
}

const blockHandle: Handle = {
  id: "move-0",
  body: 0,
  kind: "move",
  cursor: "grab",
  at: (d) => center(d, m(d.model).s0_m),
  drag(model, world, start) {
    const p = m(model);
    const f = frame(p);
    const target = { x: world.x - start.offset.x, y: world.y - start.offset.y };
    // Project the pointer onto the ramp surface
    const s = (target.x - f.ox) * f.ux + (target.y - f.oy) * f.uy;
    return { ...p, s0_m: round(s, 3) };
  },
  hud: (model) => `s₀ = ${fmt(m(model).s0_m, 2)} m`,
};

const velocityHandleIncline: Handle = {
  id: "velocity-0",
  body: 0,
  kind: "velocity",
  color: "velocity",
  cursor: "crosshair",
  origin: (d) => center(d, m(d.model).s0_m),
  at(d) {
    const p = m(d.model);
    const f = frame(p);
    const c = center(d, p.s0_m);
    return { x: c.x + f.ux * p.vs0_m_s * d.velocityScale, y: c.y + f.uy * p.vs0_m_s * d.velocityScale };
  },
  drag(model, world, start, d) {
    const p = m(model);
    const f = frame(p);
    const c = center({ ...d, model: start.model }, p.s0_m);
    const tip = { x: world.x - start.offset.x, y: world.y - start.offset.y };
    const along = ((tip.x - c.x) * f.ux + (tip.y - c.y) * f.uy) / Math.max(1e-9, d.velocityScale);
    return { ...p, vs0_m_s: round(along, 2) };
  },
  hud: (model) => `v₀ = ${fmt(m(model).vs0_m_s, 2)} m/s along the ramp`,
};

const angleHandle: Handle = {
  id: "angle",
  body: null,
  kind: "angle",
  cursor: "ns-resize",
  at(d) {
    const p = m(d.model);
    return at(p, span(p, d)[1]);
  },
  drag(model, world) {
    const p = m(model);
    const f = frame(p);
    const a = Math.atan2(world.y - f.oy, Math.max(1e-6, world.x - f.ox));
    const clamped = Math.max(-80 * DEG, Math.min(80 * DEG, a));
    return { ...p, incline_angle_rad: round(clamped / DEG, 1) * DEG };
  },
  hud: (model) => `θ = ${fmt(m(model).incline_angle_rad / DEG, 1)}°`,
};

export const inclineView: ModelView = {
  type: "inclined_plane",
  title: "Inclined plane",
  blurb: "A block on an adjustable ramp with static and kinetic friction. Watch it slide, stop or stick.",
  group: "Forces",
  axis: "incline",
  defaultConfig: () => ({
    name: "Inclined plane",
    model: {
      type: "inclined_plane",
      mass_kg: 1,
      incline_angle_rad: 30 * DEG,
      origin_x_m: 0,
      origin_y_m: 0,
      s0_m: 0.1,
      vs0_m_s: 4,
      gravity_m_s2: 9.80665,
      mu_static: 0.65,
      mu_kinetic: 0.3,
      applied_force_n: 0,
      min_s_m: null,
      max_s_m: null,
    },
    time: uniformTime(1.6, 0.005),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Block", kind: "block", sizeM: BLOCK_W / 2, minPx: 13, slot: 2 }],
  initialPosition: (x) => at(m(x), m(x).s0_m),
  sections: () => [
    { id: "object", title: "Object", params: [massParam()] },
    {
      id: "incline",
      title: "Incline & friction",
      params: [
        { kind: "number", path: "incline_angle_rad", label: "Angle", sym: { base: "θ" }, unit: "°", min: -60, max: 60, step: 0.5, digits: 1, hardMin: -1.55, hardMax: 1.55 },
        { kind: "number", path: "mu_static", label: "Static friction", sym: { base: "μ", sub: "s" }, unit: "", min: 0, max: 1.5, step: 0.01, digits: 2, hardMin: 0 },
        { kind: "number", path: "mu_kinetic", label: "Kinetic friction", sym: { base: "μ", sub: "k" }, unit: "", min: 0, max: 1.5, step: 0.01, digits: 2, hardMin: 0 },
        { kind: "number", path: "applied_force_n", label: "Applied force", sym: { base: "F", sub: "a" }, unit: "N", min: -30, max: 30, step: 0.1, digits: 1, hint: "Positive pushes up the ramp (+s)" },
      ],
    },
    {
      id: "environment",
      title: "Environment",
      params: [
        gravityParam(),
        { kind: "optional", path: "min_s_m", label: "Lower stop", sym: { base: "s", sub: "min" }, unit: "m", min: -3, max: 3, step: 0.01, digits: 2, defaultValue: 0, hint: "A bumper that stops the block" },
        { kind: "optional", path: "max_s_m", label: "Upper stop", sym: { base: "s", sub: "max" }, unit: "m", min: -3, max: 5, step: 0.01, digits: 2, defaultValue: 2 },
      ],
    },
  ],
  vectors: () => [
    { id: "position", label: "Start along ramp", sym: { base: "s", sub: "0" }, unit: "m", xPath: "s0_m", yPath: null, range: 4, digits: 2, components: ["s"] },
    { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vs0_m_s", yPath: null, range: 10, digits: 2, components: ["s"] },
  ],
  graphs: () => [graph("s"), graph("vs")],
  readouts: () => ["t", "s", "vs", "as", "K", "U", "E", "sys_Q"],
  extent(x, b) {
    const p = m(x);
    const [lo, hi] = span(p);
    for (const s of [lo, hi]) {
      const q = at(p, s);
      b.minX = Math.min(b.minX, q.x);
      b.maxX = Math.max(b.maxX, q.x);
      b.minY = Math.min(b.minY, q.y);
      b.maxY = Math.max(b.maxY, q.y + 0.4);
    }
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const [lo, hi] = span(p, d);
    const a = d.px(at(p, lo).x, at(p, lo).y);
    const b = d.px(at(p, hi).x, at(p, hi).y);
    const low = a.y >= b.y ? a : b;
    const high = a.y >= b.y ? b : a;
    const corner = { x: high.x, y: low.y };
    drawGround(d.ctx, -20, d.width + 20, low.y, d.th);
    drawWedge(d.ctx, [low, high, corner], [low, high], d.th);
    // Stops
    const f = frame(p);
    for (const s of [p.min_s_m, p.max_s_m]) {
      if (s === null || s === undefined) continue;
      const q = d.px(at(p, s).x, at(p, s).y);
      const n = { x: f.nx, y: -f.ny };
      d.ctx.save();
      d.ctx.strokeStyle = d.th.steelDark;
      d.ctx.lineWidth = 3;
      d.ctx.lineCap = "round";
      d.ctx.beginPath();
      d.ctx.moveTo(q.x, q.y);
      d.ctx.lineTo(q.x + n.x * 14, q.y + n.y * 14);
      d.ctx.stroke();
      d.ctx.restore();
    }
  },
  drawBody(d, body, t, style) {
    const p = m(d.model);
    const s = sAt(d, t);
    const base = at(p, s);
    const c = d.px(base.x, base.y);
    const { w, h } = blockSize(d);
    drawBlock(d.ctx, c.x, c.y, w, h, p.incline_angle_rad, d.color(body), d.th, style);
  },
  vectorOrigin: (d, _b, t) => center(d, sAt(d, t)),
  drawAnnotations(d) {
    const p = m(d.model);
    const [lo, hi] = span(p, d);
    const a = d.px(at(p, lo).x, at(p, lo).y);
    const b = d.px(at(p, hi).x, at(p, hi).y);
    const low = a.y >= b.y ? a : b;
    const high = a.y >= b.y ? b : a;
    if (Math.abs(p.incline_angle_rad) > 0.5 * DEG) {
      const toward = high.x >= low.x ? 0 : Math.PI;
      const ramp = Math.atan2(high.y - low.y, high.x - low.x);
      drawAngleArc(d.ctx, low.x, low.y, 40, toward, ramp, `${fmt(Math.abs(p.incline_angle_rad) / DEG, 1)}°`, d.th);
    }
    // Friction regime at the playhead
    const tr = d.track(0);
    if (tr && tr.samples.length) {
      let idx = 0;
      for (let i = 0; i < tr.times.length; i++) {
        if (tr.times[i]! <= d.t + 1e-12) idx = i;
        else break;
      }
      const state = tr.samples[idx]?.friction_state;
      if (state === "static" || state === "kinetic") {
        const c = center(d, sAt(d, d.t));
        const cp = d.px(c.x, c.y);
        drawHud(d.ctx, state === "static" ? "At rest · static friction" : "Sliding · kinetic friction", cp.x, cp.y - blockSize(d).h - 18, d.th);
      }
    }
  },
  handles: () => [blockHandle, velocityHandleIncline, angleHandle],
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    const deg = p.incline_angle_rad / DEG;
    const lines: EquationLine[] = [
      {
        caption: "Normal force",
        symbolic: [V("N"), O("="), V("m"), V("g"), O("cos"), V("θ")],
        substituted: [N(p.mass_kg, 2, true), N(p.gravity_m_s2, 2, true), O("cos"), O(`${fmt(deg, 1)}°`)],
        result: { value: e.metrics.normal_force_n, unit: "N", digits: 3 },
      },
      {
        caption: "Kinetic friction while sliding",
        symbolic: [V("f", "k"), O("="), V("μ", "k"), V("N")],
        substituted: [N(p.mu_kinetic, 2, true), N(e.metrics.normal_force_n, 3, true)],
        result: { value: e.metrics.kinetic_friction_n, unit: "N", digits: 3 },
      },
      {
        caption: "Largest static friction",
        symbolic: [V("f", "s,max"), O("="), V("μ", "s"), V("N")],
        substituted: [N(p.mu_static, 2, true), N(e.metrics.normal_force_n, 3, true)],
        result: { value: e.metrics.max_static_friction_n, unit: "N", digits: 3 },
      },
      {
        caption: "Gravity along the ramp",
        symbolic: [V("F", "∥"), O("="), O("−"), V("m"), V("g"), O("sin"), V("θ"), O("+"), V("F", "a")],
        substituted: [O("−"), N(p.mass_kg, 2, true), N(p.gravity_m_s2, 2, true), O("sin"), O(`${fmt(deg, 1)}°`), O("+"), N(p.applied_force_n ?? 0, 1, true)],
        result: { value: e.metrics.driving_force_n, unit: "N", digits: 3 },
      },
      {
        caption: "Acceleration along the ramp now",
        symbolic: [V("a", "s"), O("="), V("F", "net,s"), O("/"), V("m")],
        result: { value: s?.incline_a_m_s2, unit: "m/s²", digits: 3 },
      },
      {
        caption: "Slips on its own above",
        symbolic: [O("tan"), V("θ", "c"), O("="), V("μ", "s")],
        substituted: [V("θ", "c"), O("="), O("arctan"), N(p.mu_static, 2, true)],
        result: { value: e.metrics.critical_slip_angle_rad === undefined ? undefined : e.metrics.critical_slip_angle_rad / DEG, unit: "°", digits: 1 },
      },
    ];

    return lines;
  },
};
