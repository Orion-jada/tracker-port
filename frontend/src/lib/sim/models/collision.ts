
import { graph } from "../quantities";
import { drawBall, drawCart, drawGround, drawMount } from "../scene/draw";
import type { CollisionBody, ModelOf, PhysicsModel } from "../types";
import { HALF, massParam, moveHandle, N, O, restitutionParam, SQ, uniformTime, V, velocityHandle, gravityParam, F } from "./common";
import type { BodyInfo, DrawContext, EqTok, EquationLine, ModelView, Param } from "./types";

type M = ModelOf<"collision">;
const m = (x: PhysicsModel) => x as M;
const oneD = (p: M) => p.dimensions === "one_d";

const NAMES = ["Cart A", "Cart B", "Cart C", "Cart D", "Cart E", "Cart F"];

function cartSize(d: DrawContext, b: BodyInfo) {
  const w = Math.max(24, d.len(b.sizeM * 2));
  return { w, h: Math.max(16, w * 0.58) };
}

/** Track height: carts ride on a rail just below the lowest body center. */
function trackY(d: DrawContext): number {
  const p = m(d.model);
  let lowest = -Infinity;
  for (let i = 0; i < p.bodies.length; i++) {
    const b = d.bodies[i]!;
    const c = d.px(0, p.bodies[i]!.y0_m).y + cartSize(d, b).h / 2;
    lowest = Math.max(lowest, c);
  }
  return lowest;
}

function bounds(p: M, kind: "none" | "walls"): M["bounds"] {
  if (kind === "none") return null;
  const xs = p.bodies.map((b) => b.x0_m);
  const ys = p.bodies.map((b) => b.y0_m);
  const r = Math.max(...p.bodies.map((b) => b.radius_m));
  const minX = Math.min(...xs) - r - 0.4;
  const maxX = Math.max(...xs) + r + 0.8;
  if (oneD(p)) return { min_x_m: +minX.toFixed(2), max_x_m: +maxX.toFixed(2), min_y_m: null, max_y_m: null, wall_restitution: 1 };
  return { min_x_m: +minX.toFixed(2), max_x_m: +maxX.toFixed(2), min_y_m: +(Math.min(...ys) - r - 0.5).toFixed(2), max_y_m: +(Math.max(...ys) + r + 0.5).toFixed(2), wall_restitution: 1 };
}

export const collisionView: ModelView = {
  type: "collision",
  title: "Collisions",
  blurb: "Carts on a track or pucks on an air table. Tune masses, speeds and restitution and watch momentum.",
  group: "Momentum",
  axis: "x",
  defaultConfig: () => ({
    name: "Collisions",
    model: {
      type: "collision",
      dimensions: "one_d",
      bodies: [
        { id: "cart_1", name: "Cart A", mass_kg: 0.5, radius_m: 0.1, x0_m: 0, y0_m: 0, vx0_m_s: 1.5, vy0_m_s: 0 },
        { id: "cart_2", name: "Cart B", mass_kg: 1, radius_m: 0.1, x0_m: 0.9, y0_m: 0, vx0_m_s: 0, vy0_m_s: 0 },
      ],
      restitution: 1,
      gravity_m_s2: 0,
      bounds: null,
    },
    time: uniformTime(1.6, 0.004),
  }),
  bodyList: {
    min: 2,
    max: 6,
    add(model) {
      const p = m(model);
      const i = p.bodies.length;
      const last = p.bodies[i - 1]!;
      const body: CollisionBody = {
        id: `cart_${i + 1}_${Math.random().toString(36).slice(2, 6)}`,
        name: NAMES[i] ?? `Cart ${i + 1}`,
        mass_kg: 0.5,
        radius_m: 0.1,
        x0_m: +(last.x0_m + last.radius_m + 0.5).toFixed(2),
        y0_m: oneD(p) ? last.y0_m : +(last.y0_m + 0.15).toFixed(2),
        vx0_m_s: -0.5,
        vy0_m_s: 0,
      };
      return { ...p, bodies: [...p.bodies, body] };
    },
    remove(model, index) {
      const p = m(model);
      return { ...p, bodies: p.bodies.filter((_, i) => i !== index) };
    },
  },
  bodies: (x) =>
    m(x).bodies.map((b, i) => ({ index: i, id: b.id, name: b.name, kind: oneD(m(x)) ? "cart" : "puck", sizeM: b.radius_m, minPx: 8, slot: i + 1 })),
  initialPosition: (x, i) => {
    const b = m(x).bodies[i];
    return b ? { x: b.x0_m, y: b.y0_m } : null;
  },
  sections(x, i) {
    const p = m(x);
    const b = Math.max(0, Math.min(p.bodies.length - 1, i));
    const selected: Param[] = [
      massParam(`bodies.${b}.mass_kg`),
      { kind: "number", path: `bodies.${b}.radius_m`, label: oneD(p) ? "Half length" : "Radius", sym: { base: "r" }, unit: "m", min: 0.02, max: 0.5, step: 0.005, digits: 3, hardMin: 1e-4 },
    ];
    return [
      { id: "body", title: p.bodies[b]?.name ?? "Body", params: selected },
      {
        id: "collision",
        title: "Collision",
        params: [
          restitutionParam(),
          {
            kind: "choice",
            id: "dimensions",
            label: "Motion",
            options: [
              { value: "one_d", label: "Track (1D)" },
              { value: "two_d", label: "Air table (2D)" },
            ],
            get: (q) => m(q).dimensions,
            set: (q, v) => {
              const pp = m(q);
              if (v === "one_d") {
                return { ...pp, dimensions: "one_d", bodies: pp.bodies.map((bb) => ({ ...bb, y0_m: 0, vy0_m_s: 0 })), bounds: pp.bounds ? bounds({ ...pp, dimensions: "one_d" }, "walls") : null };
              }
              return { ...pp, dimensions: "two_d", bodies: pp.bodies.map((bb, k) => ({ ...bb, y0_m: k === 0 ? 0.06 : 0 })), bounds: pp.bounds ? bounds({ ...pp, dimensions: "two_d" }, "walls") : null };
            },
          },
          {
            kind: "choice",
            id: "walls",
            label: "Walls",
            options: [
              { value: "none", label: "None" },
              { value: "walls", label: "Bumpers" },
            ],
            get: (q) => (m(q).bounds ? "walls" : "none"),
            set: (q, v) => ({ ...m(q), bounds: bounds(m(q), v as "none" | "walls") }),
          },
          ...(oneD(p) ? [] : [gravityParam()]),
        ],
      },
    ];
  },
  vectors(x, i) {
    const p = m(x);
    const b = Math.max(0, Math.min(p.bodies.length - 1, i));
    if (oneD(p)) {
      return [
        { id: "position", label: "Initial position", sym: { base: "x", sub: "0" }, unit: "m", xPath: `bodies.${b}.x0_m`, yPath: null, range: 3, digits: 2, components: ["x"] },
        { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: `bodies.${b}.vx0_m_s`, yPath: null, range: 5, digits: 2, components: ["x"] },
      ];
    }
    return [
      { id: "position", label: "Initial position", sym: { base: "r", sub: "0" }, unit: "m", xPath: `bodies.${b}.x0_m`, yPath: `bodies.${b}.y0_m`, range: 3, digits: 2, components: ["x", "y"] },
      { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: `bodies.${b}.vx0_m_s`, yPath: `bodies.${b}.vy0_m_s`, range: 5, digits: 2, components: ["x", "y"] },
    ];
  },
  graphs: (x) => (oneD(m(x)) ? [graph("vx", "t", "Velocity"), graph(["px", "sys_px"], "t", "Momentum")] : [graph(["vx", "vy"], "t", "Velocity"), graph(["sys_K", "sys_Q", "sys_E"], "t", "Energy")]),
  readouts: () => ["t", "x", "vx", "px", "K", "sys_px", "sys_K", "sys_Q"],
  extent(x, b) {
    const p = m(x);
    for (const body of p.bodies) {
      b.minX = Math.min(b.minX, body.x0_m - body.radius_m - 0.1);
      b.maxX = Math.max(b.maxX, body.x0_m + body.radius_m + 0.1);
      b.minY = Math.min(b.minY, body.y0_m - body.radius_m - (oneD(p) ? 0.35 : 0.1));
      b.maxY = Math.max(b.maxY, body.y0_m + body.radius_m + (oneD(p) ? 0.35 : 0.1));
    }
    const bd = p.bounds;
    if (bd) {
      if (bd.min_x_m != null) b.minX = Math.min(b.minX, bd.min_x_m - 0.05);
      if (bd.max_x_m != null) b.maxX = Math.max(b.maxX, bd.max_x_m + 0.05);
      if (bd.min_y_m != null) b.minY = Math.min(b.minY, bd.min_y_m - 0.05);
      if (bd.max_y_m != null) b.maxY = Math.max(b.maxY, bd.max_y_m + 0.05);
    }
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const bd = p.bounds;
    if (oneD(p)) {
      const y = trackY(d);
      drawGround(d.ctx, -20, d.width + 20, y, d.th);
      if (bd) {
        for (const [x, side] of [[bd.min_x_m, "left"], [bd.max_x_m, "right"]] as const) {
          if (x === null || x === undefined) continue;
          const px = d.px(x, 0).x;
          drawMount(d.ctx, px, y - 20, 20, side, d.th);
        }
      }
      return;
    }
    if (bd && bd.min_x_m != null && bd.max_x_m != null && bd.min_y_m != null && bd.max_y_m != null) {
      const a = d.px(bd.min_x_m, bd.max_y_m);
      const b = d.px(bd.max_x_m, bd.min_y_m);
      d.ctx.save();
      d.ctx.fillStyle = d.th.dark ? "rgba(255,255,255,0.025)" : "rgba(0,0,0,0.02)";
      d.ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      d.ctx.strokeStyle = d.th.surfaceEdge;
      d.ctx.lineWidth = 3;
      d.ctx.strokeRect(a.x - 1.5, a.y - 1.5, b.x - a.x + 3, b.y - a.y + 3);
      d.ctx.restore();
    }
  },
  drawBody(d, body, t, style) {
    const p = m(d.model);
    const pos = d.pos(body.index, t);
    if (!pos) return;
    const c = d.px(pos.x, pos.y);
    if (oneD(p)) {
      const { w, h } = cartSize(d, body);
      const y = trackY(d);
      const x0 = p.bodies[body.index]?.x0_m ?? 0;
      const turn = (pos.x - x0) / Math.max(1e-6, (h * 0.36) / d.view.scale);
      drawCart(d.ctx, c.x, y, w, h, 0, turn, d.color(body), d.th, style);
    } else {
      drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
    }
  },
  vectorOrigin(d, body, t) {
    const pos = d.pos(body.index, t);
    if (!pos || !oneD(m(d.model))) return pos;
    // Arrows start at the cart body's center, above the wheels
    const { h } = cartSize(d, body);
    const y = trackY(d) - h * 0.62;
    return { x: pos.x, y: (d.view.oy - y) / d.view.scale };
  },
  handles(x) {
    const p = m(x);
    return p.bodies.flatMap((_, i) => {
      const origin = (d: DrawContext) => {
        const b = m(d.model).bodies[i];
        if (!b) return null;
        if (!oneD(m(d.model))) return { x: b.x0_m, y: b.y0_m };
        return collisionView.vectorOrigin!(d, d.bodies[i]!, d.t0);
      };
      return [
        moveHandle(i, `bodies.${i}.x0_m`, oneD(p) ? null : `bodies.${i}.y0_m`, origin),
        { ...velocityHandle(i, `bodies.${i}.vx0_m_s`, oneD(p) ? null : `bodies.${i}.vy0_m_s`, origin), selectedOnly: false },
      ];
    });
  },
  equations(e) {
    const p = m(e.model);
    const lines: EquationLine[] = [];
    const parts: EqTok[] = [];
    const subst: EqTok[] = [];
    p.bodies.forEach((b, i) => {
      if (i > 0) {
        parts.push(O("+"));
        subst.push(O("+"));
      }
      parts.push(V("m", String(i + 1)), V("v", String(i + 1)));
      subst.push(N(b.mass_kg, 2, true), N(e.samples[i]?.velocity_m_s.x, 3, true));
    });
    lines.push({ caption: "Total momentum (x)", symbolic: [V("p", "x"), O("="), ...parts], substituted: subst, result: { value: e.system?.total_momentum_kg_m_s.x, unit: "kg·m/s", digits: 4 } });
    const kParts: EqTok[] = [];
    p.bodies.forEach((_, i) => {
      if (i > 0) kParts.push(O("+"));
      kParts.push(HALF, V("m", String(i + 1)), SQ([V("v", String(i + 1))]));
    });
    lines.push({ caption: "Total kinetic energy", symbolic: [V("K"), O("="), ...kParts], result: { value: e.system?.kinetic_j, unit: "J", digits: 4 } });
    lines.push({
      caption: "Restitution",
      symbolic: [V("e"), O("="), O("−"), F([V("v", "2"), O("′ −"), V("v", "1"), O("′")], [V("v", "2"), O("−"), V("v", "1")])],
      substituted: [N(p.restitution, 2)],
      result: { value: e.metrics.restitution, unit: "", digits: 3 },
    });
    lines.push({ caption: "Kinetic energy lost in collisions", symbolic: [O("Δ"), V("K")], result: { value: e.metrics.total_kinetic_energy_lost_j, unit: "J", digits: 4 } });


    return lines;
  },
};
