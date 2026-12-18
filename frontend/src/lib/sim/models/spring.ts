import { graph } from "../quantities";
import { drawBall, drawBlock, drawCart, drawGround, drawMount, drawSpring, drawHud } from "../scene/draw";
import type { ModelOf, PhysicsModel, SpringAxis } from "../types";
import { drawBallBody, F, gravityParam, HALF, massParam, moveHandle, N, O, SQ, uniformTime, V, velocityHandle } from "./common";
import type { BodyInfo, DrawContext, EquationLine, ModelView, VectorParam } from "./types";

type M = ModelOf<"spring_mass">;
const m = (x: PhysicsModel) => x as M;

/** Older saved models omit the underscore before the dimension. */
export type SpringOrientation = "horizontal" | "vertical" | "planar" | "angled";
export function orientation(axis: SpringAxis | { type: string }): SpringOrientation {
  const t = (axis as { type: string }).type.replace(/_/g, "");
  if (t === "horizontal1d") return "horizontal";
  if (t === "vertical1d") return "vertical";
  if (t === "planar2d") return "planar";
  return "angled";
}
const WIRE_AXIS: Record<Exclude<SpringOrientation, "angled">, SpringAxis> = {
  horizontal: { type: "horizontal_1d" },
  vertical: { type: "vertical_1d" },
  planar: { type: "planar_2d" },
};

const CART_W = 0.16;
const CART_H = 0.1;
const BLOCK = 0.16;

function anchor(p: M) {
  return { x: p.anchor_x_m ?? 0, y: p.anchor_y_m ?? 0 };
}

function setOrientation(model: PhysicsModel, value: string): PhysicsModel {
  const p = m(model);
  const a = anchor(p);
  const rest = p.rest_length_m ?? 0.5;
  switch (value as SpringOrientation) {
    case "vertical":
      return { ...p, axis: WIRE_AXIS.vertical, gravity_m_s2: 9.80665, x0_m: a.x, y0_m: a.y - rest - 0.25, vx0_m_s: 0, vy0_m_s: 0 };
    case "planar":
      return { ...p, axis: WIRE_AXIS.planar, gravity_m_s2: 9.80665, x0_m: a.x + 0.35, y0_m: a.y - rest - 0.25, vx0_m_s: 0, vy0_m_s: 0 };
    default:
      return { ...p, axis: WIRE_AXIS.horizontal, gravity_m_s2: 0, x0_m: a.x + rest + 0.3, y0_m: a.y, vx0_m_s: 0, vy0_m_s: 0 };
  }
}

function drawMass(d: DrawContext, body: BodyInfo, t: number, style: Parameters<ModelView["drawBody"]>[3]) {
  const p = m(d.model);
  const o = orientation(p.axis);
  const pos = d.pos(0, t);
  if (!pos) return;
  const c = d.px(pos.x, pos.y);
  if (o === "horizontal") {
    const w = Math.max(30, d.len(CART_W));
    const h = Math.max(18, d.len(CART_H));
    const turn = (pos.x - p.x0_m) / (CART_H * 0.36);
    drawCart(d.ctx, c.x, c.y + h / 2, w, h, 0, turn, d.color(body), d.th, style);
  } else if (o === "vertical") {
    const s = Math.max(20, d.len(BLOCK));
    drawBlock(d.ctx, c.x, c.y + s / 2, s, s, 0, d.color(body), d.th, style);
  } else {
    drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
  }
}

export const springView: ModelView = {
  type: "spring_mass",
  title: "Spring and mass",
  blurb: "Simple harmonic motion on a horizontal track, hanging vertically, or swinging as an elastic pendulum.",
  group: "Oscillations",
  axis: "x",
  defaultConfig: () => ({
    name: "Spring and mass",
    model: {
      type: "spring_mass",
      mass_kg: 0.5,
      stiffness_n_m: 20,
      damping_kg_s: 0,
      rest_length_m: 0.5,
      anchor_x_m: 0,
      anchor_y_m: 0,
      axis: WIRE_AXIS.horizontal,
      x0_m: 0.7,
      y0_m: 0,
      vx0_m_s: 0,
      vy0_m_s: 0,
      gravity_m_s2: 0,
    },
    time: uniformTime(4, 0.005),
  }),
  bodies: (x) => {
    const o = orientation(m(x).axis);
    return [{ index: 0, id: "body_1", name: o === "horizontal" ? "Cart" : "Mass", kind: o === "horizontal" ? "cart" : o === "vertical" ? "block" : "bob", sizeM: o === "horizontal" ? CART_W / 2 : BLOCK / 2, minPx: 10, slot: 3 }];
  },
  initialPosition: (x) => ({ x: m(x).x0_m, y: m(x).y0_m }),
  sections: () => [
    { id: "object", title: "Object", params: [massParam()] },
    {
      id: "spring",
      title: "Spring",
      params: [
        {
          kind: "choice",
          id: "orientation",
          label: "Orientation",
          options: [
            { value: "horizontal", label: "Horizontal" },
            { value: "vertical", label: "Vertical" },
            { value: "planar", label: "Swinging" },
          ],
          get: (x) => orientation(m(x).axis),
          set: setOrientation,
        },
        { kind: "number", path: "stiffness_n_m", label: "Spring constant", sym: { base: "k" }, unit: "N/m", min: 1, max: 200, step: 0.5, digits: 1, hardMin: 1e-6, log: true },
        { kind: "number", path: "damping_kg_s", label: "Damping", sym: { base: "b" }, unit: "kg/s", min: 0, max: 5, step: 0.01, digits: 2, hardMin: 0 },
        { kind: "number", path: "rest_length_m", label: "Rest length", sym: { base: "L", sub: "0" }, unit: "m", min: 0.1, max: 2, step: 0.01, digits: 2, hardMin: 0 },
      ],
    },
    { id: "environment", title: "Environment", params: [gravityParam()] },
  ],
  vectors(x): VectorParam[] {
    const o = orientation(m(x).axis);
    if (o === "horizontal") {
      return [
        { id: "position", label: "Initial position", sym: { base: "x", sub: "0" }, unit: "m", xPath: "x0_m", yPath: null, range: 3, digits: 3, components: ["x"] },
        { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vx0_m_s", yPath: null, range: 5, digits: 2, components: ["x"] },
      ];
    }
    if (o === "vertical") {
      return [
        { id: "position", label: "Initial position", sym: { base: "y", sub: "0" }, unit: "m", xPath: "y0_m", yPath: null, range: 3, digits: 3, components: ["y"] },
        { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vy0_m_s", yPath: null, range: 5, digits: 2, components: ["y"] },
      ];
    }
    return [
      { id: "position", label: "Initial position", sym: { base: "r", sub: "0" }, unit: "m", xPath: "x0_m", yPath: "y0_m", range: 3, digits: 3, components: ["x", "y"] },
      { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath: "vx0_m_s", yPath: "vy0_m_s", range: 5, digits: 2, components: ["x", "y"] },
    ];
  },
  graphs(x) {
    const o = orientation(m(x).axis);
    if (o === "horizontal") return [graph("x"), graph("vx")];
    if (o === "vertical") return [graph("y"), graph("vy")];
    return [graph(["x", "y"], "t", "Position"), graph(["K", "U", "E"], "t", "Energy")];
  },
  readouts(x) {
    const o = orientation(m(x).axis);
    if (o === "horizontal") return ["t", "x", "vx", "ax", "Fx", "K", "U", "E"];
    if (o === "vertical") return ["t", "y", "vy", "ay", "Fy", "K", "U", "E"];
    return ["t", "x", "y", "speed", "K", "U", "E"];
  },
  extent(x, b) {
    const p = m(x);
    const a = anchor(p);
    const o = orientation(p.axis);
    b.minX = Math.min(b.minX, a.x - 0.1);
    b.maxX = Math.max(b.maxX, a.x + 0.1);
    b.minY = Math.min(b.minY, a.y - 0.1);
    b.maxY = Math.max(b.maxY, a.y + 0.1);
    if (o === "horizontal") {
      b.minY = Math.min(b.minY, p.y0_m - 0.25);
      b.maxY = Math.max(b.maxY, p.y0_m + 0.3);
    } else {
      b.minX = Math.min(b.minX, a.x - 0.6);
      b.maxX = Math.max(b.maxX, a.x + 0.6);
    }
  },
  drawEnvironment(d) {
    const p = m(d.model);
    const a = anchor(p);
    const ap = d.px(a.x, a.y);
    const o = orientation(p.axis);
    if (o === "horizontal") {
      const h = Math.max(18, d.len(CART_H));
      const trackY = d.px(0, p.y0_m).y + h / 2;
      drawGround(d.ctx, ap.x - 4, d.width + 20, trackY, d.th);
      drawMount(d.ctx, ap.x, (ap.y + trackY) / 2 - 4, Math.max(18, (trackY - ap.y) / 2 + 16), "left", d.th);
    } else {
      drawMount(d.ctx, ap.x, ap.y, 26, "up", d.th);
    }
    const eqx = d.result?.diagnostics.derived_metrics.equilibrium_x_m;
    const eqy = d.result?.diagnostics.derived_metrics.equilibrium_y_m;
    if (eqx !== undefined && eqy !== undefined && o !== "planar") {
      const e = d.px(eqx, eqy);
      d.ctx.save();
      d.ctx.strokeStyle = d.th.inkSoft;
      d.ctx.setLineDash([3, 4]);
      d.ctx.lineWidth = 1;
      d.ctx.beginPath();
      if (o === "horizontal") {
        d.ctx.moveTo(e.x, e.y - 44);
        d.ctx.lineTo(e.x, e.y + 40);
      } else {
        d.ctx.moveTo(e.x - 46, e.y);
        d.ctx.lineTo(e.x + 46, e.y);
      }
      d.ctx.stroke();
      d.ctx.restore();
      if (o === "horizontal") drawHud(d.ctx, "Equilibrium", e.x, e.y - 54, d.th);
      else drawHud(d.ctx, "Equilibrium", e.x + 52, e.y, d.th, { align: "left" });
    }
  },
  drawConnectors(d, t, style) {
    const p = m(d.model);
    const a = anchor(p);
    const pos = d.pos(0, t);
    if (!pos) return;
    const o = orientation(p.axis);
    const ap = d.px(a.x, a.y);
    const c = d.px(pos.x, pos.y);
    let end = c;
    if (o === "horizontal") {
      const w = Math.max(30, d.len(CART_W));
      end = { x: c.x - Math.sign(c.x - ap.x || 1) * (w / 2), y: c.y };
      drawSpring(d.ctx, ap.x, c.y, end.x, end.y, d.th, { coils: 14, width: Math.max(10, Math.min(18, d.len(0.07))), alpha: style.ghost ? 0.25 : 1 });
      return;
    }
    if (o === "vertical") {
      const s = Math.max(20, d.len(BLOCK));
      end = { x: c.x, y: c.y - s / 2 };
    } else {
      const r = d.bodyRadiusPx(d.bodies[0]!);
      const len = Math.hypot(c.x - ap.x, c.y - ap.y) || 1;
      end = { x: c.x - ((c.x - ap.x) / len) * r, y: c.y - ((c.y - ap.y) / len) * r };
    }
    drawSpring(d.ctx, ap.x, ap.y, end.x, end.y, d.th, { coils: 14, width: Math.max(10, Math.min(18, d.len(0.07))), alpha: style.ghost ? 0.25 : 1 });
  },
  drawBody: (d, body, t, style) => (orientation(m(d.model).axis) === "planar" ? drawBallBody(d, body, t, style) : drawMass(d, body, t, style)),
  handles(x) {
    const o = orientation(m(x).axis);
    const origin = (d: DrawContext) => ({ x: m(d.model).x0_m, y: m(d.model).y0_m });
    if (o === "horizontal") return [moveHandle(0, "x0_m", null, origin), velocityHandle(0, "vx0_m_s", null, origin)];
    if (o === "vertical") return [moveHandle(0, null, "y0_m", origin), velocityHandle(0, null, "vy0_m_s", origin)];
    return [moveHandle(0, "x0_m", "y0_m", origin), velocityHandle(0, "vx0_m_s", "vy0_m_s", origin)];
  },
  equations(e) {
    const p = m(e.model);
    const s = e.sample;
    const o = orientation(p.axis);
    const lines: EquationLine[] = [];
    const comp = o === "vertical" ? "y" : "x";
    const eq = o === "vertical" ? e.metrics.equilibrium_y_m : e.metrics.equilibrium_x_m;
    const posNow = s ? (o === "vertical" ? s.position_m.y : s.position_m.x) : undefined;
    const vNow = s ? (o === "vertical" ? s.velocity_m_s.y : s.velocity_m_s.x) : undefined;
    if (o !== "planar") {
      const damped = (p.damping_kg_s ?? 0) > 0;
      lines.push({
        caption: damped ? "Net force: spring and damping" : "Hooke's law about equilibrium",
        symbolic: [V("F", comp), O("="), O("−"), V("k"), O("("), V(comp), O("−"), V(comp, "eq"), O(")"), ...(damped ? [O("−"), V("b"), V("v", comp)] : [])],
        substituted: [O("−"), N(p.stiffness_n_m, 1, true), O("("), N(posNow, 3), O("−"), N(eq, 3), O(")"), ...(damped ? [O("−"), N(p.damping_kg_s ?? 0, 2, true), N(vNow, 3, true)] : [])],
        result: { value: s ? (o === "vertical" ? s.force_n.y : s.force_n.x) : undefined, unit: "N", digits: 3 },
      });
    }
    lines.push({
      caption: "Natural angular frequency",
      symbolic: [V("ω", "0"), O("="), { k: "sqrt", body: [F([V("k")], [V("m")])] }],
      substituted: [{ k: "sqrt", body: [F([N(p.stiffness_n_m, 1)], [N(p.mass_kg, 3)])] }],
      result: { value: e.metrics.natural_omega_rad_s, unit: "rad/s", digits: 3 },
    });
    lines.push({
      caption: "Period",
      symbolic: [V("T"), O("="), O("2π"), { k: "sqrt", body: [F([V("m")], [V("k")])] }],
      substituted: [O("2π"), { k: "sqrt", body: [F([N(p.mass_kg, 3)], [N(p.stiffness_n_m, 1)])] }],
      result: { value: e.metrics.damped_period_s ?? e.metrics.period_s, unit: "s", digits: 3 },
    });
    if (s) {
      lines.push({
        caption: "Energy",
        symbolic: [V("E"), O("="), HALF, V("m"), SQ([V("v")]), O("+"), HALF, V("k"), SQ([O("Δ"), V("ℓ")]), ...((p.gravity_m_s2 ?? 0) > 0 ? [O("+"), V("m"), V("g"), V("y")] : [])],
        result: { value: s.total_energy_j, unit: "J", digits: 4 },
      });
    }
    if (e.metrics.damping_ratio !== undefined && (p.damping_kg_s ?? 0) > 0) {
      lines.push({ caption: "Damping ratio", symbolic: [V("ζ"), O("="), F([V("b")], [O("2"), { k: "sqrt", body: [V("k"), V("m")] }])], result: { value: e.metrics.damping_ratio, unit: "", digits: 3 } });
    }

    return lines;
  },
};
