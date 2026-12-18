/** Shared building blocks for model views (fields, handles, drawing, equation tokens). */
import { getNumber, setPaths } from "../paths";
import type { Sym } from "../quantities";
import { drawArrow, drawBall, type BodyStyle } from "../scene/draw";
import type { PhysicsModel, Point, TimeSpec } from "../types";
import type {
  BodyInfo,
  DrawContext,
  EqTok,
  Handle,
  NumberParam,
  OptionalParam,
  VectorParam,
} from "./types";

export const DEG = Math.PI / 180;

export function uniformTime(tEnd: number, dt: number): TimeSpec {
  return { type: "uniform", t0_s: 0, t_end_s: tEnd, sample_dt_s: dt };
}

/* --- Fields --------------------------------------------------------------- */

export const GRAVITY_PRESETS = [
  { label: "Earth", value: 9.80665 },
  { label: "Moon", value: 1.62 },
  { label: "Mars", value: 3.71 },
  { label: "Jupiter", value: 24.79 },
  { label: "No gravity", value: 0 },
];

export function massParam(path = "mass_kg", label = "Mass"): NumberParam {
  return { kind: "number", path, label, sym: { base: "m" }, unit: "kg", min: 0.01, max: 10, step: 0.01, digits: 3, hardMin: 1e-6, log: true };
}

export function gravityParam(path = "gravity_m_s2"): NumberParam {
  return {
    kind: "number",
    path,
    label: "Gravity",
    sym: { base: "g" },
    unit: "m/s²",
    min: 0,
    max: 25,
    step: 0.01,
    digits: 2,
    hardMin: 0,
    presets: GRAVITY_PRESETS,
  };
}

export function linearDragParam(path = "linear_drag_kg_s"): NumberParam {
  return { kind: "number", path, label: "Linear drag", sym: { base: "b" }, unit: "kg/s", min: 0, max: 2, step: 0.001, digits: 3, hardMin: 0, hint: "F = −b v" };
}

export function quadraticDragParam(path = "quadratic_drag_kg_m"): NumberParam {
  return { kind: "number", path, label: "Quadratic drag", sym: { base: "c", sub: "2" }, unit: "kg/m", min: 0, max: 0.05, step: 0.0001, digits: 4, hardMin: 0, hint: "F = −c₂ |v| v" };
}

export function restitutionParam(path = "restitution", label = "Restitution"): NumberParam {
  return { kind: "number", path, label, sym: { base: "e" }, unit: "", min: 0, max: 1, step: 0.01, digits: 2, hardMin: 0, hardMax: 1 };
}

export function groundParam(path = "ground_y_m"): OptionalParam {
  return { kind: "optional", path, label: "Ground", sym: { base: "y", sub: "g" }, unit: "m", min: -5, max: 5, step: 0.01, digits: 2, defaultValue: 0, hint: "Objects bounce off a horizontal floor" };
}

export function positionVector(xPath: string, yPath: string | null, range = 10, components: [string] | [string, string] = yPath ? ["x", "y"] : ["x"]): VectorParam {
  return { id: "position", label: "Initial position", sym: { base: "r", sub: "0" }, unit: "m", xPath, yPath, range, digits: 2, components };
}

export function velocityVector(xPath: string, yPath: string | null, range = 20, components: [string] | [string, string] = yPath ? ["x", "y"] : ["x"]): VectorParam {
  return { id: "velocity", label: "Initial velocity", sym: { base: "v", sub: "0" }, unit: "m/s", xPath, yPath, range, digits: 2, components };
}

/* --- Handles --------------------------------------------------------------- */

/** Drag a body's initial position (x and/or y fields). */
export function moveHandle(
  body: number,
  xPath: string | null,
  yPath: string | null,
  at: (d: DrawContext) => Point | null
): Handle {
  return {
    id: `move-${body}`,
    body,
    kind: "move",
    at,
    cursor: xPath && yPath ? "move" : xPath ? "ew-resize" : "ns-resize",
    drag(model, world, start) {
      const entries: [string, unknown][] = [];
      if (xPath) entries.push([xPath, round(world.x - start.offset.x, 4)]);
      if (yPath) entries.push([yPath, round(world.y - start.offset.y, 4)]);
      return setPaths(model, entries);
    },
    hud(model) {
      const parts: string[] = [];
      if (xPath) parts.push(`x₀ = ${fmt(getNumber(model, xPath), 2)} m`);
      if (yPath) parts.push(`y₀ = ${fmt(getNumber(model, yPath), 2)} m`);
      return parts.join("   ");
    },
  };
}

/** Drag the tip of a body's initial velocity arrow. */
export function velocityHandle(
  body: number,
  vxPath: string | null,
  vyPath: string | null,
  origin: (d: DrawContext) => Point | null,
  dir?: (model: PhysicsModel) => Point
): Handle {
  return {
    id: `velocity-${body}`,
    body,
    kind: "velocity",
    color: "velocity",
    cursor: "crosshair",
    origin,
    at(d) {
      const o = origin(d);
      if (!o) return null;
      const vx = vxPath ? getNumber(d.model, vxPath) : 0;
      const vy = vyPath ? getNumber(d.model, vyPath) : 0;
      if (dir) {
        const u = dir(d.model);
        return { x: o.x + u.x * vx * d.velocityScale, y: o.y + u.y * vx * d.velocityScale };
      }
      return { x: o.x + vx * d.velocityScale, y: o.y + vy * d.velocityScale };
    },
    drag(model, world, start, d) {
      const o = origin({ ...d, model: start.model });
      if (!o) return model;
      const tip = { x: world.x - start.offset.x, y: world.y - start.offset.y };
      const k = d.velocityScale > 0 ? 1 / d.velocityScale : 1;
      if (dir) {
        const u = dir(model);
        const along = ((tip.x - o.x) * u.x + (tip.y - o.y) * u.y) * k;
        return setPaths(model, vxPath ? [[vxPath, round(along, 3)]] : []);
      }
      const entries: [string, unknown][] = [];
      if (vxPath) entries.push([vxPath, round((tip.x - o.x) * k, 3)]);
      if (vyPath) entries.push([vyPath, round((tip.y - o.y) * k, 3)]);
      return setPaths(model, entries);
    },
    hud(model) {
      const vx = vxPath ? getNumber(model, vxPath) : 0;
      const vy = vyPath ? getNumber(model, vyPath) : 0;
      if (vxPath && vyPath) {
        const mag = Math.hypot(vx, vy);
        const ang = (Math.atan2(vy, vx) * 180) / Math.PI;
        return `v₀ = ${fmt(mag, 2)} m/s at ${fmt(ang, 1)}°`;
      }
      return `v₀ = ${fmt(vxPath ? vx : vy, 2)} m/s`;
    },
  };
}

/* --- Drawing ---------------------------------------------------------------- */

export function drawBallBody(d: DrawContext, body: BodyInfo, t: number, style: BodyStyle): void {
  const p = d.pos(body.index, t);
  if (!p) return;
  const c = d.px(p.x, p.y);
  drawBall(d.ctx, c.x, c.y, d.bodyRadiusPx(body), d.color(body), d.th, style);
}

/** Initial-velocity arrow shown while editing at t₀. */
export function drawInitialVelocity(d: DrawContext, origin: Point, v: Point, label: Sym = { base: "v", sub: "0" }): void {
  const a = d.px(origin.x, origin.y);
  const b = d.px(origin.x + v.x * d.velocityScale, origin.y + v.y * d.velocityScale);
  drawArrow(d.ctx, a.x, a.y, b.x, b.y, d.th.vector.velocity, d.th, { width: 2, label });
}

/* --- Formatting & equation tokens ------------------------------------------- */

export function round(v: number, digits: number): number {
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
}

export function fmt(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const clean = Math.abs(v) < 0.5 * Math.pow(10, -digits) ? 0 : v;
  const s = clean.toFixed(digits);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

export const V = (s: string, sub?: string, vec = false): EqTok => ({ k: "v", s, sub, vec });
export const N = (v: number | null | undefined, d = 2, paren = false): EqTok => ({ k: "n", v, d, paren });
export const O = (s: string): EqTok => ({ k: "o", s });
export const U = (s: string): EqTok => ({ k: "u", s });
export const HALF: EqTok = { k: "f", num: [{ k: "o", s: "1" }], den: [{ k: "o", s: "2" }] };
export const SQ = (body: EqTok[]): EqTok => ({ k: "sup", body, sup: "2" });
export const F = (num: EqTok[], den: EqTok[]): EqTok => ({ k: "f", num, den });
