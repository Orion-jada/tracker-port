/**
 * Phase 2 and 3 model views. Inspector fields come from the Rust catalog metadata;
 * drawing is specific enough to make each system recognizable.
 */
import { getNumber } from "../paths";
import { graph } from "../quantities";
import { drawArrow, drawBall, drawCart, drawGround, drawHud, drawMount, drawSpring, drawSym, drawWedge, shade } from "../scene/draw";
import type { ModelOf, PhysicsModel, Point } from "../types";
import { catalogSections } from "./catalogParams";
import { DEG, drawBallBody, fmt, moveHandle, N, O, positionVector, uniformTime, V, velocityHandle, velocityVector, F, SQ, HALF } from "./common";
import type { BodyInfo, DrawContext, EquationLine, ModelView } from "./types";

/** A derived metric reported by Rust, captioned from its key ("natural_period_s" → "Natural period"). */
const UNIT_SUFFIX: [RegExp, string][] = [
  [/_m_s2$/, "m/s²"],
  [/_rad_s2$/, "rad/s²"],
  [/_rad_s$/, "rad/s"],
  [/_m_s$/, "m/s"],
  [/_kg_m2_s$/, "kg·m²/s"],
  [/_kg_m2$/, "kg·m²"],
  [/_hz$/, "Hz"],
  [/_rad$/, "rad"],
  [/_j$/, "J"],
  [/_n$/, "N"],
  [/_kg$/, "kg"],
  [/_m$/, "m"],
  [/_s$/, "s"],
  [/_v$/, "V"],
  [/_a$/, "A"],
  [/_t$/, "T"],
  [/_c$/, "C"],
];
export function metricLine(key: string, value: number): EquationLine {
  let unit = "";
  let name = key;
  for (const [re, u] of UNIT_SUFFIX) {
    if (re.test(key)) {
      unit = u;
      name = key.replace(re, "");
      break;
    }
  }
  const caption = name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  return { caption, symbolic: [], result: { value, unit, digits: 4 } };
}

const TAU = Math.PI * 2;

/* --- Rolling without slipping ------------------------------------------------ */

type Roll = ModelOf<"rolling_without_slipping">;
const roll = (x: PhysicsModel) => x as Roll;
const rollAt = (p: Roll, s: number): Point => ({ x: (p.origin_x_m ?? 0) + s * Math.cos(p.incline_angle_rad), y: (p.origin_y_m ?? 0) + s * Math.sin(p.incline_angle_rad) });

export const rollingView: ModelView = {
  type: "rolling_without_slipping",
  title: "Rolling down a ramp",
  blurb: "Disks, hoops and spheres rolling without slipping. Shape decides who wins the race.",
  group: "Rotation & gravitation",
  axis: "incline",
  defaultConfig: () => ({
    name: "Rolling down a ramp",
    model: { type: "rolling_without_slipping", mass_kg: 1, radius_m: 0.1, shape_factor: 0.5, incline_angle_rad: 20 * DEG, origin_x_m: 0, origin_y_m: 0, s0_m: 2, vs0_m_s: 0, gravity_m_s2: 9.80665, mu_static: 0.5 },
    time: uniformTime(1.4, 0.005),
  }),
  bodies: (x) => [{ index: 0, id: "body_1", name: "Wheel", kind: "wheel", sizeM: roll(x).radius_m, minPx: 9, slot: 2 }],
  initialPosition: (x) => rollAt(roll(x), roll(x).s0_m),
  sections: (x) => [
    ...catalogSections(x.type, "Object", ["incline_angle_rad"]),
    {
      id: "incline",
      title: "Ramp",
      params: [
        { kind: "number", path: "incline_angle_rad", label: "Angle", sym: { base: "θ" }, unit: "°", min: -60, max: 60, step: 0.5, digits: 1 },
        {
          kind: "choice",
          id: "shape",
          label: "Shape",
          options: [
            { value: "0.4", label: "Solid sphere" },
            { value: "0.5", label: "Solid disk" },
            { value: "0.6667", label: "Hollow sphere" },
            { value: "1", label: "Hoop" },
          ],
          get: (q) => String(roll(q).shape_factor),
          set: (q, v) => ({ ...roll(q), shape_factor: Number(v) }),
        },
      ],
    },
  ],
  vectors: () => [
    { id: "position", label: "Start along ramp", sym: { base: "s", sub: "0" }, unit: "m", xPath: "s0_m", yPath: null, range: 4, digits: 2, components: ["s"] },
    { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vs0_m_s", yPath: null, range: 5, digits: 2, components: ["s"] },
  ],
  graphs: () => [graph("vs"), graph(["K", "U", "E"], "t", "Energy")],
  readouts: () => ["t", "s", "vs", "as", "omega", "K", "U", "E"],
  extent(x, b) {
    const p = roll(x);
    for (const s of [-0.3, Math.max(p.s0_m, 0) + 0.6]) {
      const q = rollAt(p, s);
      b.minX = Math.min(b.minX, q.x);
      b.maxX = Math.max(b.maxX, q.x);
      b.minY = Math.min(b.minY, q.y);
      b.maxY = Math.max(b.maxY, q.y + p.radius_m * 2);
    }
  },
  drawEnvironment(d) {
    const p = roll(d.model);
    let lo = Math.min(0, p.s0_m);
    let hi = Math.max(p.s0_m, 0.5);
    const tr = d.track(0);
    for (const s of tr?.samples ?? []) {
      if (s.incline_s_m == null) continue;
      lo = Math.min(lo, s.incline_s_m);
      hi = Math.max(hi, s.incline_s_m);
    }
    const a = d.px(rollAt(p, lo - 0.4).x, rollAt(p, lo - 0.4).y);
    const b = d.px(rollAt(p, hi + 0.4).x, rollAt(p, hi + 0.4).y);
    const low = a.y >= b.y ? a : b;
    const high = a.y >= b.y ? b : a;
    drawGround(d.ctx, -20, d.width + 20, low.y, d.th);
    drawWedge(d.ctx, [low, high, { x: high.x, y: low.y }], [low, high], d.th);
  },
  drawBody(d, body, t, style) {
    const p = roll(d.model);
    const s = d.scalar(0, t, (q) => q.incline_s_m) ?? p.s0_m;
    const base = rollAt(p, s);
    const n = { x: -Math.sin(p.incline_angle_rad), y: Math.cos(p.incline_angle_rad) };
    const c = d.px(base.x + n.x * p.radius_m, base.y + n.y * p.radius_m);
    const r = Math.max(body.minPx, d.len(p.radius_m));
    // Visual spin from the returned rotation angle (or arc length when absent)
    const spin = d.scalar(0, t, (q) => q.angle_rad) ?? -(s - p.s0_m) / p.radius_m;
    const ctx = d.ctx;
    const color = d.color(body);
    ctx.save();
    ctx.globalAlpha *= style.ghost ? 0.35 : 1;
    ctx.fillStyle = p.shape_factor >= 0.99 ? d.th.paper : color;
    ctx.strokeStyle = shade(color, -0.3);
    ctx.lineWidth = p.shape_factor >= 0.99 ? Math.max(3, r * 0.22) : 1;
    ctx.beginPath();
    ctx.arc(c.x, c.y, p.shape_factor >= 0.99 ? r - ctx.lineWidth / 2 : r, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = p.shape_factor >= 0.99 ? color : "rgba(255,255,255,0.75)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let k = 0; k < 2; k++) {
      const ang = -spin + (k * Math.PI) / 2;
      ctx.moveTo(c.x - Math.cos(ang) * r * 0.8, c.y - Math.sin(ang) * r * 0.8);
      ctx.lineTo(c.x + Math.cos(ang) * r * 0.8, c.y + Math.sin(ang) * r * 0.8);
    }
    ctx.stroke();
    ctx.restore();
  },
  vectorOrigin(d, _b, t) {
    const p = roll(d.model);
    const s = d.scalar(0, t, (q) => q.incline_s_m) ?? p.s0_m;
    const base = rollAt(p, s);
    return { x: base.x - Math.sin(p.incline_angle_rad) * p.radius_m, y: base.y + Math.cos(p.incline_angle_rad) * p.radius_m };
  },
  handles: () => [],
  equations(e) {
    const p = roll(e.model);
    return [
      {
        caption: "Acceleration along the ramp",
        symbolic: [V("a"), O("="), F([V("g"), O("sin"), V("θ")], [O("1 +"), V("β")])],
        substituted: [F([N(p.gravity_m_s2), O(`sin ${fmt(p.incline_angle_rad / DEG, 1)}°`)], [O("1 +"), N(p.shape_factor, 3)])],
        result: { value: e.sample?.incline_a_m_s2, unit: "m/s²", digits: 3 },
      },
      { caption: "Kinetic energy (translation + rotation)", symbolic: [V("K"), O("="), HALF, V("m"), SQ([V("v")]), O("(1 +"), V("β"), O(")")], result: { value: e.sample?.kinetic_j, unit: "J", digits: 4 } },
    ];
  },
};

/* --- Coupled springs ------------------------------------------------------------ */

type Coup = ModelOf<"coupled_springs">;
const coup = (x: PhysicsModel) => x as Coup;
const CART = 0.14;

export const coupledView: ModelView = {
  type: "coupled_springs",
  title: "Coupled oscillators",
  blurb: "Carts joined by springs. Find the normal modes and watch energy slosh back and forth.",
  group: "Oscillations",
  axis: "x",
  ghostConnectors: false,
  defaultConfig: () => ({
    name: "Coupled oscillators",
    model: { type: "coupled_springs", masses_kg: [0.5, 0.5], stiffnesses_n_m: [20, 5, 20], damping_kg_s: [0, 0], equilibrium_x_m: [0.6, 1.2], initial_displacements_m: [0.12, 0], initial_velocities_m_s: [0, 0], y_m: 0 },
    time: uniformTime(12, 0.01),
  }),
  bodies: (x) => coup(x).masses_kg.map((_, i) => ({ index: i, id: `mass_${i + 1}`, name: `Cart ${String.fromCharCode(65 + i)}`, kind: "cart", sizeM: CART / 2, minPx: 10, slot: i + 1 })),
  initialPosition: (x, i) => {
    const p = coup(x);
    return { x: (p.equilibrium_x_m[i] ?? 0) + (p.initial_displacements_m[i] ?? 0), y: p.y_m ?? 0 };
  },
  sections: (x, i) => {
    const p = coup(x);
    const b = Math.max(0, Math.min(p.masses_kg.length - 1, i));
    return [
      {
        id: "body",
        title: `Cart ${String.fromCharCode(65 + b)}`,
        params: [
          { kind: "number", path: `masses_kg.${b}`, label: "Mass", sym: { base: "m" }, unit: "kg", min: 0.05, max: 5, step: 0.01, digits: 2, hardMin: 1e-6 },
          { kind: "number", path: `initial_displacements_m.${b}`, label: "Displacement", sym: { base: "x", sub: "0" }, unit: "m", min: -0.3, max: 0.3, step: 0.005, digits: 3 },
          { kind: "number", path: `initial_velocities_m_s.${b}`, label: "Velocity", sym: { base: "v", sub: "0" }, unit: "m/s", min: -2, max: 2, step: 0.01, digits: 2 },
        ],
      },
      {
        id: "springs",
        title: "Springs",
        params: p.stiffnesses_n_m.map((_, k) => ({ kind: "number" as const, path: `stiffnesses_n_m.${k}`, label: k === 0 ? "Left wall spring" : k === p.stiffnesses_n_m.length - 1 ? "Right wall spring" : "Coupling spring", sym: { base: "k", sub: String(k + 1) }, unit: "N/m", min: 0, max: 60, step: 0.5, digits: 1, hardMin: 0 })),
      },
    ];
  },
  vectors: () => [],
  graphs: () => [graph("x", "t", "Position"), graph(["sys_K", "sys_U", "sys_E"], "t", "Energy")],
  readouts: () => ["t", "x", "vx", "K", "sys_E"],
  extent(x, b) {
    const p = coup(x);
    const xs = p.equilibrium_x_m;
    const gap = xs.length > 1 ? xs[1]! - xs[0]! : 0.6;
    b.minX = Math.min(b.minX, xs[0]! - gap);
    b.maxX = Math.max(b.maxX, xs[xs.length - 1]! + gap);
    b.minY = Math.min(b.minY, (p.y_m ?? 0) - 0.35);
    b.maxY = Math.max(b.maxY, (p.y_m ?? 0) + 0.35);
  },
  drawEnvironment(d) {
    const p = coup(d.model);
    const xs = p.equilibrium_x_m;
    const gap = xs.length > 1 ? xs[1]! - xs[0]! : 0.6;
    const h = Math.max(16, d.len(CART * 0.6));
    const y = d.px(0, p.y_m ?? 0).y + h / 2;
    const left = d.px(xs[0]! - gap, 0).x;
    const right = d.px(xs[xs.length - 1]! + gap, 0).x;
    drawGround(d.ctx, left, right, y, d.th);
    if (p.stiffnesses_n_m[0]! > 0) drawMount(d.ctx, left, y - 22, 22, "left", d.th);
    if (p.stiffnesses_n_m[p.stiffnesses_n_m.length - 1]! > 0) drawMount(d.ctx, right, y - 22, 22, "right", d.th);
  },
  drawConnectors(d, t, style) {
    const p = coup(d.model);
    const xs = p.equilibrium_x_m;
    const gap = xs.length > 1 ? xs[1]! - xs[0]! : 0.6;
    const w = Math.max(22, d.len(CART));
    const y = d.px(0, p.y_m ?? 0).y;
    const pts: number[] = [d.px(xs[0]! - gap, 0).x];
    for (let i = 0; i < xs.length; i++) {
      const pos = d.pos(i, t);
      const cx = d.px(pos?.x ?? xs[i]!, 0).x;
      pts.push(cx - w / 2, cx + w / 2);
    }
    pts.push(d.px(xs[xs.length - 1]! + gap, 0).x);
    for (let k = 0; k < p.stiffnesses_n_m.length; k++) {
      if (p.stiffnesses_n_m[k]! <= 0) continue;
      drawSpring(d.ctx, pts[2 * k]!, y, pts[2 * k + 1]!, y, d.th, { coils: 10, width: 10, alpha: style.ghost ? 0.25 : 1 });
    }
  },
  drawBody(d, body, t, style) {
    const p = coup(d.model);
    const pos = d.pos(body.index, t);
    if (!pos) return;
    const c = d.px(pos.x, p.y_m ?? 0);
    const w = Math.max(22, d.len(CART));
    const h = Math.max(16, d.len(CART * 0.6));
    drawCart(d.ctx, c.x, c.y + h / 2, w, h, 0, (pos.x - (p.equilibrium_x_m[body.index] ?? 0)) / (CART * 0.2), d.color(body), d.th, style);
  },
  handles: () => [],
  equations: (e) => {
    const lines: EquationLine[] = [];
    if (e.metrics.mode_1_omega_rad_s !== undefined) lines.push({ caption: "Normal mode 1", symbolic: [V("ω", "1")], result: { value: e.metrics.mode_1_omega_rad_s, unit: "rad/s", digits: 3 } });
    if (e.metrics.mode_2_omega_rad_s !== undefined) lines.push({ caption: "Normal mode 2", symbolic: [V("ω", "2")], result: { value: e.metrics.mode_2_omega_rad_s, unit: "rad/s", digits: 3 } });
    for (const [k, v] of Object.entries(e.metrics)) if (!k.startsWith("mode_")) lines.push(metricLine(k, v));
    return lines;
  },
};

/* --- Driven oscillator -------------------------------------------------------------- */

type Drv = ModelOf<"driven_oscillator">;
const drv = (x: PhysicsModel) => x as Drv;

export const drivenView: ModelView = {
  type: "driven_oscillator",
  title: "Driven oscillator & resonance",
  blurb: "Shake a damped spring-mass at different frequencies and find resonance.",
  group: "Oscillations",
  axis: "x",
  ghostConnectors: false,
  defaultConfig: () => ({
    name: "Driven oscillator",
    model: { type: "driven_oscillator", mass_kg: 1, stiffness_n_m: 16, damping_kg_s: 0.8, drive_amplitude_n: 2, drive_omega_rad_s: 3.6, drive_phase_rad: 0, equilibrium_x_m: 0.8, x0_m: 0.8, vx0_m_s: 0, y_m: 0 },
    time: uniformTime(20, 0.01),
  }),
  bodies: () => [{ index: 0, id: "body_1", name: "Cart", kind: "cart", sizeM: 0.15, minPx: 12, slot: 4 }],
  initialPosition: (x) => ({ x: drv(x).x0_m, y: drv(x).y_m ?? 0 }),
  sections: (x) => catalogSections(x.type, "Oscillator & drive"),
  vectors: () => [],
  graphs: () => [graph("x"), graph(["K", "U", "E"], "t", "Energy")],
  readouts: () => ["t", "x", "vx", "Fx", "K", "U", "E"],
  extent(x, b) {
    const p = drv(x);
    b.minX = Math.min(b.minX, -0.05);
    b.maxX = Math.max(b.maxX, (p.equilibrium_x_m ?? 0) + 0.6);
    b.minY = Math.min(b.minY, (p.y_m ?? 0) - 0.4);
    b.maxY = Math.max(b.maxY, (p.y_m ?? 0) + 0.4);
  },
  drawEnvironment(d) {
    const p = drv(d.model);
    const h = Math.max(18, d.len(0.18));
    const y = d.px(0, p.y_m ?? 0).y + h / 2;
    drawGround(d.ctx, d.px(0, 0).x - 4, d.width + 20, y, d.th);
    drawMount(d.ctx, d.px(0, 0).x, y - 22, 22, "left", d.th);
  },
  drawConnectors(d, t, style) {
    const p = drv(d.model);
    const pos = d.pos(0, t);
    if (!pos) return;
    const w = Math.max(30, d.len(0.3));
    const y = d.px(0, p.y_m ?? 0).y;
    drawSpring(d.ctx, d.px(0, 0).x, y, d.px(pos.x, 0).x - w / 2, y, d.th, { coils: 14, width: 12, alpha: style.ghost ? 0.25 : 1 });
  },
  drawBody(d, body, t, style) {
    const p = drv(d.model);
    const pos = d.pos(0, t);
    if (!pos) return;
    const c = d.px(pos.x, p.y_m ?? 0);
    const w = Math.max(30, d.len(0.3));
    const h = Math.max(18, d.len(0.18));
    drawCart(d.ctx, c.x, c.y + h / 2, w, h, 0, (pos.x - p.x0_m) / 0.05, d.color(body), d.th, style);
  },
  handles: () => [moveHandle(0, "x0_m", null, (d) => ({ x: drv(d.model).x0_m, y: drv(d.model).y_m ?? 0 }))],
  equations(e) {
    const p = drv(e.model);
    const lines: EquationLine[] = [
      {
        caption: "Equation of motion",
        symbolic: [V("m"), V("a"), O("="), O("−"), V("k"), V("x"), O("−"), V("b"), V("v"), O("+"), V("F", "0"), O("cos"), O("("), V("ω", "d"), V("t"), O(")")],
        substituted: [N(p.mass_kg, 2, true), V("a"), O("="), O("−"), N(p.stiffness_n_m, 1, true), V("x"), O("−"), N(p.damping_kg_s, 2, true), V("v"), O("+"), N(p.drive_amplitude_n, 2, true), O("cos"), O("("), N(p.drive_omega_rad_s, 2), V("t"), O(")")],
      },
    ];
    for (const [k, v] of Object.entries(e.metrics)) lines.push(metricLine(k, v));
    return lines;
  },
};

/* --- Rotational dynamics ------------------------------------------------------------- */

type Rot = ModelOf<"rotational_dynamics">;
const rot = (x: PhysicsModel) => x as Rot;

export const rotationalView: ModelView = {
  type: "rotational_dynamics",
  title: "Torque & rotation",
  blurb: "A wheel on a fixed axle. Apply torque, add a torsion spring or friction, and watch α, ω and θ.",
  group: "Rotation & gravitation",
  axis: "free",
  defaultConfig: () => ({
    name: "Torque & rotation",
    model: { type: "rotational_dynamics", moment_of_inertia_kg_m2: 0.5, radius_m: 0.25, center_x_m: 0, center_y_m: 0, theta0_rad: 0, omega0_rad_s: 0, constant_torque_n_m: 1, viscous_damping_n_m_s: 0.2, torsion_stiffness_n_m_rad: 0, drive_torque_n_m: 0, drive_omega_rad_s: 0 },
    time: uniformTime(8, 0.01),
  }),
  bodies: (x) => [{ index: 0, id: "body_1", name: "Wheel", kind: "disk", sizeM: rot(x).radius_m, minPx: 30, slot: 7 }],
  initialPosition: (x) => ({ x: rot(x).center_x_m ?? 0, y: rot(x).center_y_m ?? 0 }),
  sections: (x) => catalogSections(x.type, "Wheel & torque"),
  vectors: () => [],
  graphs: () => [graph("omega"), graph("theta")],
  readouts: () => ["t", "theta", "omega", "alpha", "torque", "K", "L"],
  extent(x, b) {
    const p = rot(x);
    const r = p.radius_m * 1.6;
    b.minX = Math.min(b.minX, (p.center_x_m ?? 0) - r);
    b.maxX = Math.max(b.maxX, (p.center_x_m ?? 0) + r);
    b.minY = Math.min(b.minY, (p.center_y_m ?? 0) - r);
    b.maxY = Math.max(b.maxY, (p.center_y_m ?? 0) + r);
  },
  drawBody(d, body, t, style) {
    const p = rot(d.model);
    const c = d.px(p.center_x_m ?? 0, p.center_y_m ?? 0);
    const r = Math.max(body.minPx, d.len(p.radius_m));
    const th = d.scalar(0, t, (s) => s.angle_rad) ?? p.theta0_rad;
    const ctx = d.ctx;
    const color = d.color(body);
    ctx.save();
    ctx.globalAlpha *= style.ghost ? 0.3 : 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = shade(color, -0.3);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + Math.cos(-th) * r * 0.92, c.y + Math.sin(-th) * r * 0.92);
    ctx.stroke();
    ctx.fillStyle = d.th.paper;
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(3, r * 0.08), 0, TAU);
    ctx.fill();
    ctx.restore();
  },
  drawAnnotations(d) {
    const p = rot(d.model);
    const tau = d.track(0)?.samples[0]?.torque_n_m ?? p.constant_torque_n_m ?? 0;
    if (Math.abs(tau) < 1e-9) return;
    const c = d.px(p.center_x_m ?? 0, p.center_y_m ?? 0);
    const r = Math.max(30, d.len(p.radius_m)) + 14;
    const ctx = d.ctx;
    ctx.save();
    ctx.strokeStyle = d.th.vector.force;
    ctx.lineWidth = 2;
    const a0 = -Math.PI * 0.75;
    const a1 = -Math.PI * 0.25;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, tau > 0 ? a1 : a0, tau > 0 ? a0 : a1, tau > 0);
    ctx.stroke();
    ctx.restore();
    const end = tau > 0 ? a0 : a1;
    const tip = { x: c.x + Math.cos(end) * r, y: c.y + Math.sin(end) * r };
    const tangent = tau > 0 ? end - Math.PI / 2 : end + Math.PI / 2;
    drawArrow(ctx, tip.x - Math.cos(tangent) * 8, tip.y - Math.sin(tangent) * 8, tip.x + Math.cos(tangent) * 2, tip.y + Math.sin(tangent) * 2, d.th.vector.force, d.th, { width: 2 });
    drawSym(ctx, { base: "τ" }, c.x, c.y - r - 8, d.th.vector.force, d.th, { align: "center" });
  },
  handles: () => [],
  equations(e) {
    const p = rot(e.model);
    return [
      { caption: "Newton's second law for rotation", symbolic: [V("α"), O("="), F([V("τ", "net")], [V("I")])], substituted: [F([N(e.sample?.torque_n_m, 3)], [N(p.moment_of_inertia_kg_m2, 3)])], result: { value: e.sample?.alpha_rad_s2, unit: "rad/s²", digits: 3 } },
      { caption: "Rotational kinetic energy", symbolic: [V("K"), O("="), HALF, V("I"), SQ([V("ω")])], substituted: [HALF, N(p.moment_of_inertia_kg_m2, 3, true), SQ([N(e.sample?.omega_rad_s, 3, true)])], result: { value: e.sample?.kinetic_j, unit: "J", digits: 4 } },
      { caption: "Angular momentum", symbolic: [V("L"), O("="), V("I"), V("ω")], result: { value: e.sample?.angular_momentum_kg_m2_s, unit: "kg·m²/s", digits: 4 } },
    ];
  },
};

/* --- Generic particle systems (orbits, force fields, custom, charges) ----------------- */

function particleBodies(model: PhysicsModel): BodyInfo[] {
  switch (model.type) {
    case "orbital_nbody": {
      const max = Math.max(...model.bodies.map((b) => b.mass_kg));
      return model.bodies.map((b, i) => ({ index: i, id: b.id, name: b.name, kind: b.mass_kg >= max ? "star" : "planet", sizeM: 0, minPx: b.mass_kg >= max ? 12 : 6, slot: b.mass_kg >= max ? 4 : i + 1, fixed: b.fixed }));
    }
    case "coulomb_nbody":
      return model.charges.map((c, i) => ({ index: i, id: c.id, name: c.name, kind: "charge", sizeM: 0, minPx: 11, slot: i + 1, fixed: c.fixed, charge: c.charge_c }));
    case "charged_particle_em":
      return [{ index: 0, id: "body_1", name: "Particle", kind: "charge", sizeM: 0, minPx: 7, slot: 1, charge: model.charge_c }];
    default:
      return [{ index: 0, id: "body_1", name: "Particle", kind: "particle", sizeM: 0, minPx: 8, slot: 1 }];
  }
}

function drawCharge(d: DrawContext, body: BodyInfo, t: number, style: Parameters<ModelView["drawBody"]>[3]) {
  const pos = d.pos(body.index, t);
  if (!pos) return;
  const c = d.px(pos.x, pos.y);
  const q = body.charge ?? 0;
  // Convention: positive red, negative blue, always with the sign drawn
  const color = q >= 0 ? d.th.vector.force : d.th.vector.gravity;
  const r = d.bodyRadiusPx(body);
  drawBall(d.ctx, c.x, c.y, r, color, d.th, style);
  if (style.ghost || r < 6) return;
  d.ctx.save();
  d.ctx.strokeStyle = "#ffffff";
  d.ctx.lineWidth = Math.max(1.5, r * 0.16);
  d.ctx.lineCap = "round";
  d.ctx.beginPath();
  d.ctx.moveTo(c.x - r * 0.45, c.y);
  d.ctx.lineTo(c.x + r * 0.45, c.y);
  if (q >= 0) {
    d.ctx.moveTo(c.x, c.y - r * 0.45);
    d.ctx.lineTo(c.x, c.y + r * 0.45);
  }
  d.ctx.stroke();
  d.ctx.restore();
}

function genericExtent(model: PhysicsModel, b: { minX: number; maxX: number; minY: number; maxY: number }) {
  const pts: Point[] = [];
  if (model.type === "orbital_nbody") model.bodies.forEach((q) => pts.push({ x: q.x0_m, y: q.y0_m }));
  else if (model.type === "coulomb_nbody") model.charges.forEach((q) => pts.push({ x: q.x0_m, y: q.y0_m }));
  else if ("x0_m" in model && "y0_m" in model) pts.push({ x: getNumber(model, "x0_m"), y: getNumber(model, "y0_m") });
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x - 0.1);
    b.maxX = Math.max(b.maxX, p.x + 0.1);
    b.minY = Math.min(b.minY, p.y - 0.1);
    b.maxY = Math.max(b.maxY, p.y + 0.1);
  }
}

function makeParticleView(
  type: "orbital_nbody" | "force_field" | "custom_ode" | "coulomb_nbody" | "charged_particle_em",
  title: string,
  blurb: string,
  group: ModelView["group"],
  defaults: () => ReturnType<ModelView["defaultConfig"]>,
  extra: Partial<ModelView> = {}
): ModelView {
  return {
    type,
    title,
    blurb,
    group,
    axis: "free",
    defaultConfig: defaults,
    bodies: particleBodies,
    initialPosition(model, i) {
      if (model.type === "orbital_nbody") {
        const q = model.bodies[i];
        return q ? { x: q.x0_m, y: q.y0_m } : null;
      }
      if (model.type === "coulomb_nbody") {
        const q = model.charges[i];
        return q ? { x: q.x0_m, y: q.y0_m } : null;
      }
      return { x: getNumber(model, "x0_m"), y: getNumber(model, "y0_m") };
    },
    sections: (x) => catalogSections(x.type),
    vectors: (x) => ("x0_m" in x ? [positionVector("x0_m", "y0_m", 5), velocityVector("vx0_m_s", "vy0_m_s", 10)] : []),
    graphs: () => [graph(["x", "y"], "t", "Position"), graph(["K", "U", "E"], "t", "Energy")],
    readouts: () => ["t", "x", "y", "vx", "vy", "speed", "K", "U", "E"],
    extent: genericExtent,
    drawBody(d, body, t, style) {
      if (body.kind === "charge") return drawCharge(d, body, t, style);
      if (body.kind === "star") {
        const pos = d.pos(body.index, t);
        if (!pos) return;
        const c = d.px(pos.x, pos.y);
        drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
        return;
      }
      drawBallBody(d, body, t, style);
    },
    handles: (x) => ("x0_m" in x ? [moveHandle(0, "x0_m", "y0_m", (d) => ({ x: getNumber(d.model, "x0_m"), y: getNumber(d.model, "y0_m") })), velocityHandle(0, "vx0_m_s", "vy0_m_s", (d) => ({ x: getNumber(d.model, "x0_m"), y: getNumber(d.model, "y0_m") }))] : []),
    equations: (e) => Object.entries(e.metrics).map(([k, v]) => metricLine(k, v)),
    ...extra,
  };
}

export const orbitalView = makeParticleView(
  "orbital_nbody",
  "Orbits",
  "Newtonian gravity between two or more bodies. Kepler's laws from first principles.",
  "Rotation & gravitation",
  () => ({
    name: "Elliptical orbit",
    model: { type: "orbital_nbody", gravitational_constant: 1, softening_m: 0, bodies: [{ id: "star", name: "Star", mass_kg: 1, x0_m: 0, y0_m: 0, vx0_m_s: 0, vy0_m_s: 0, fixed: true }, { id: "planet", name: "Planet", mass_kg: 0.001, x0_m: 1, y0_m: 0, vx0_m_s: 0, vy0_m_s: 1.2 }] },
    time: uniformTime(20, 0.02),
  })
);

export const forceFieldView = makeParticleView(
  "force_field",
  "Force fields",
  "A particle in any combination of uniform, central, harmonic and drag forces.",
  "Forces",
  () => ({
    name: "Force fields",
    model: { type: "force_field", mass_kg: 1, x0_m: 1, y0_m: 0.5, vx0_m_s: 0, vy0_m_s: 2, fields: [{ type: "harmonic", center_x_m: 0, center_y_m: 0, stiffness_n_m: 10, rest_length_m: 0 }, { type: "gravity", g_m_s2: 9.80665 }, { type: "drag", linear_kg_s: 0.2, quadratic_kg_m: 0 }] },
    time: uniformTime(6, 0.01),
  })
);

export const customView = makeParticleView(
  "custom_ode",
  "Custom model",
  "Write your own force or acceleration law. Expressions are checked and run safely in the engine.",
  "Custom",
  () => ({
    name: "Custom model",
    model: { type: "custom_ode", mass_kg: 1, x0_m: 1.5, y0_m: 0, vx0_m_s: 0, vy0_m_s: 0, expression_mode: "force", ax_expr: "-k * x - beta * x^3 - b * vx", ay_expr: "0", potential_energy_expr: "0.5 * k * x^2 + 0.25 * beta * x^4", parameters: { k: 4, beta: 2, b: 0.15 } },
    time: uniformTime(10, 0.01),
  }),
  { graphs: () => [graph("x"), graph(["K", "U", "E"], "t", "Energy")] }
);

export const coulombView = makeParticleView(
  "coulomb_nbody",
  "Point charges",
  "Charges pushing and pulling through Coulomb's law. Watch potential energy become kinetic.",
  "Electricity & magnetism",
  () => ({
    name: "Point charges",
    model: { type: "coulomb_nbody", coulomb_constant: 8987551792.3, softening_m: 0, external_ex_v_m: 0, external_ey_v_m: 0, charges: [{ id: "q1", name: "Charge A", mass_kg: 0.01, charge_c: 1e-6, x0_m: -0.1, y0_m: 0, vx0_m_s: 0, vy0_m_s: 0, fixed: false }, { id: "q2", name: "Charge B", mass_kg: 0.01, charge_c: 1e-6, x0_m: 0.1, y0_m: 0, vx0_m_s: 0, vy0_m_s: 0, fixed: false }] },
    time: uniformTime(1, 0.005),
  }),
  { graphs: () => [graph("x"), graph(["sys_K", "sys_U", "sys_E"], "t", "System energy")] }
);

export const chargedParticleView = makeParticleView(
  "charged_particle_em",
  "Charge in E and B fields",
  "The Lorentz force: cyclotron circles and E × B drift, integrated with the Boris method.",
  "Electricity & magnetism",
  () => ({
    name: "Charge in E and B fields",
    model: { type: "charged_particle_em", mass_kg: 1, charge_c: 1, x0_m: 0, y0_m: 0, z0_m: 0, vx0_m_s: 0, vy0_m_s: 0, vz0_m_s: 0, ex_v_m: 0, ey_v_m: 2, ez_v_m: 0, bx_t: 0, by_t: 0, bz_t: 2, gravity_m_s2: 0, source_charges: [] },
    time: uniformTime(10, 0.02),
  }),
  {
    drawEnvironment(d) {
      const p = d.model as ModelOf<"charged_particle_em">;
      const bz = p.bz_t ?? 0;
      if (Math.abs(bz) < 1e-12) return;
      // Field symbols: dots (out of page) or crosses (into page)
      const ctx = d.ctx;
      ctx.save();
      ctx.strokeStyle = d.th.inkFaint;
      ctx.fillStyle = d.th.inkFaint;
      ctx.lineWidth = 1;
      const step = 48;
      for (let x = step / 2; x < d.width; x += step) {
        for (let y = step / 2; y < d.height; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, 5, 0, TAU);
          ctx.stroke();
          if (bz > 0) {
            ctx.beginPath();
            ctx.arc(x, y, 1.3, 0, TAU);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.moveTo(x - 3, y - 3);
            ctx.lineTo(x + 3, y + 3);
            ctx.moveTo(x + 3, y - 3);
            ctx.lineTo(x - 3, y + 3);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      drawHud(ctx, bz > 0 ? "B out of page" : "B into page", d.width - 12, d.height - 20, d.th, { align: "right", secondary: `${fmt(Math.abs(bz), 2)} T` });
    },
  }
);

/* --- Circuits --------------------------------------------------------------------------- */

type Circ = ModelOf<"circuit">;
const circ = (x: PhysicsModel) => x as Circ;

export const circuitView: ModelView = {
  type: "circuit",
  title: "RC, RL, LC & RLC circuits",
  blurb: "Charge, current and stored energy in series circuits with DC or AC sources.",
  group: "Electricity & magnetism",
  spatial: false,
  axis: "free",
  defaultConfig: () => ({
    name: "RC circuit",
    model: { type: "circuit", topology: "rc", resistance_ohm: 100, capacitance_f: 0.001, inductance_h: null, source_voltage_v: 5, source_frequency_hz: 0, source_phase_rad: 0, initial_charge_c: 0, initial_current_a: 0 },
    time: uniformTime(0.5, 0.001),
  }),
  bodies: () => [],
  initialPosition: () => null,
  sections: (x) => [
    {
      id: "topology",
      title: "Circuit",
      params: [
        {
          kind: "choice",
          id: "topology",
          label: "Elements",
          options: [
            { value: "rc", label: "RC" },
            { value: "rl", label: "RL" },
            { value: "lc", label: "LC" },
            { value: "rlc", label: "RLC" },
          ],
          get: (q) => circ(q).topology,
          set: (q, v) => {
            const p = circ(q);
            const hasC = v.includes("c");
            const hasL = v.includes("l");
            return { ...p, topology: v as Circ["topology"], capacitance_f: hasC ? (p.capacitance_f ?? 0.001) : null, inductance_h: hasL ? (p.inductance_h ?? 0.1) : null };
          },
        },
      ],
    },
    ...catalogSections(x.type, "Values").map((s) => ({ ...s, params: s.params.filter((p) => !(p.kind === "number" && ((p.path === "capacitance_f" && !circ(x).topology.includes("c")) || (p.path === "inductance_h" && !circ(x).topology.includes("l"))))) })),
  ],
  vectors: () => [],
  graphs: () => [graph(["vc", "vr", "vl"], "t", "Voltages"), graph("i")],
  readouts: () => ["t", "q", "i", "vsrc", "vr", "vc", "vl", "Ustored"],
  extent(_x, b) {
    b.minX = -1;
    b.maxX = 1;
    b.minY = -0.6;
    b.maxY = 0.6;
  },
  drawEnvironment(d) {
    drawCircuitSchematic(d);
  },
  drawBody: () => {},
  handles: () => [],
  equations(e) {
    const p = circ(e.model);
    const out: EquationLine[] = [];
    if (p.topology === "rc" && e.metrics.time_constant_s !== undefined) {
      out.push({ caption: "Time constant", symbolic: [V("τ"), O("="), V("R"), V("C")], substituted: [N(p.resistance_ohm, 1, true), N(p.capacitance_f, 4, true)], result: { value: e.metrics.time_constant_s, unit: "s", digits: 4 } });
    }
    out.push({ caption: "Kirchhoff's loop rule", symbolic: [V("V", "s"), O("="), V("V", "R"), O("+"), V("V", "C"), O("+"), V("V", "L")] });
    for (const [k, v] of Object.entries(e.metrics)) if (k !== "time_constant_s") out.push(metricLine(k, v));
    return out;
  },
};

/** Series circuit drawn as a schematic with the present values beside each element. */
function drawCircuitSchematic(d: DrawContext) {
  const p = circ(d.model);
  const ctx = d.ctx;
  const th = d.th;
  const w = Math.min(d.width - 120, 520);
  const h = Math.min(d.height - 160, 260);
  const x0 = (d.width - w) / 2;
  const y0 = (d.height - h) / 2 - 10;
  const elems: { kind: "R" | "C" | "L"; label: string }[] = [];
  if (p.topology.includes("r")) elems.push({ kind: "R", label: "R" });
  if (p.topology.includes("l")) elems.push({ kind: "L", label: "L" });
  if (p.topology.includes("c")) elems.push({ kind: "C", label: "C" });
  const c = d.result?.circuit;
  let s: (typeof c extends (infer T)[] | null | undefined ? T : never) | null = null;
  if (c && c.length) {
    let idx = 0;
    for (let i = 0; i < c.length; i++) {
      if (c[i]!.t_s <= d.t + 1e-12) idx = i;
      else break;
    }
    s = c[idx] ?? null;
  }
  ctx.save();
  ctx.strokeStyle = th.ink;
  ctx.lineWidth = 1.75;
  ctx.lineJoin = "round";
  // Loop wire
  ctx.beginPath();
  ctx.moveTo(x0, y0 + h / 2 - 22);
  ctx.lineTo(x0, y0);
  ctx.lineTo(x0 + w, y0);
  ctx.lineTo(x0 + w, y0 + h);
  ctx.lineTo(x0, y0 + h);
  ctx.lineTo(x0, y0 + h / 2 + 22);
  ctx.stroke();
  // Source on the left side
  ctx.fillStyle = th.paper;
  ctx.beginPath();
  ctx.arc(x0, y0 + h / 2, 22, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.font = `500 13px ${th.fontSans}`;
  ctx.fillStyle = th.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if ((p.source_frequency_hz ?? 0) > 0) {
    ctx.beginPath();
    for (let k = 0; k <= 20; k++) {
      const xx = x0 - 11 + (22 * k) / 20;
      const yy = y0 + h / 2 - Math.sin((k / 20) * TAU) * 6;
      if (k === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    }
    ctx.stroke();
  } else {
    ctx.fillText("+", x0, y0 + h / 2 - 8);
    ctx.fillText("−", x0, y0 + h / 2 + 9);
  }
  ctx.restore();
  // Elements along top and right
  const slots = [
    { x: x0 + w * 0.3, y: y0, horiz: true },
    { x: x0 + w * 0.72, y: y0, horiz: true },
    { x: x0 + w, y: y0 + h / 2, horiz: false },
  ];
  elems.forEach((el, i) => {
    const slot = slots[i]!;
    ctx.save();
    ctx.translate(slot.x, slot.y);
    if (!slot.horiz) ctx.rotate(Math.PI / 2);
    ctx.fillStyle = th.paper;
    ctx.fillRect(-30, -12, 60, 24);
    ctx.strokeStyle = th.ink;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    if (el.kind === "R") {
      ctx.moveTo(-30, 0);
      ctx.lineTo(-22, 0);
      for (let k = 0; k < 6; k++) ctx.lineTo(-22 + (k + 0.5) * (44 / 6), k % 2 ? 7 : -7);
      ctx.lineTo(22, 0);
      ctx.lineTo(30, 0);
    } else if (el.kind === "C") {
      ctx.moveTo(-30, 0);
      ctx.lineTo(-4, 0);
      ctx.moveTo(-4, -12);
      ctx.lineTo(-4, 12);
      ctx.moveTo(4, -12);
      ctx.lineTo(4, 12);
      ctx.moveTo(4, 0);
      ctx.lineTo(30, 0);
    } else {
      ctx.moveTo(-30, 0);
      ctx.lineTo(-20, 0);
      for (let k = 0; k < 4; k++) ctx.arc(-15 + k * 10, 0, 5, Math.PI, 0, false);
      ctx.lineTo(30, 0);
    }
    ctx.stroke();
    ctx.restore();
    const v = el.kind === "R" ? s?.vr_v : el.kind === "C" ? s?.vc_v : s?.vl_v;
    const value = el.kind === "R" ? `${fmt(p.resistance_ohm, 0)} Ω` : el.kind === "C" ? `${fmt((p.capacitance_f ?? 0) * 1000, 2)} mF` : `${fmt(p.inductance_h ?? 0, 3)} H`;
    const lx = slot.horiz ? slot.x : slot.x + 58;
    const ly = slot.horiz ? slot.y - 30 : slot.y;
    drawSym(ctx, { base: "V", sub: el.kind }, lx - 34, ly + 4, th.ink, th, { size: 13 });
    drawHud(ctx, `${fmt(v, 3)} V`, lx + 18, ly, th, { secondary: value });
  });
  if (s) {
    drawHud(ctx, `I = ${fmt(s.current_a * 1000, 2)} mA`, x0 + w / 2, y0 + h + 26, th);
    drawHud(ctx, `${fmt(s.source_voltage_v, 2)} V`, x0 - 34, y0 + h / 2, th, { align: "right" });
  }
}

void drawArrow;
