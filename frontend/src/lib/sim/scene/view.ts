/** World (meters, +y up) ↔ canvas (CSS px, +y down) mapping for the simulation stage. */
import type { Point } from "../types";

export interface WorldView {
  /** CSS pixels per meter */
  scale: number;
  /** Canvas position (CSS px) of the world origin */
  ox: number;
  oy: number;
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
}

export function addPoint(b: Bounds, x: number, y: number, pad = 0): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  b.minX = Math.min(b.minX, x - pad);
  b.maxX = Math.max(b.maxX, x + pad);
  b.minY = Math.min(b.minY, y - pad);
  b.maxY = Math.max(b.maxY, y + pad);
}

export function validBounds(b: Bounds): boolean {
  return Number.isFinite(b.minX) && Number.isFinite(b.maxX) && b.maxX >= b.minX && b.maxY >= b.minY;
}

export function toPx(v: WorldView, x: number, y: number): Point {
  return { x: v.ox + x * v.scale, y: v.oy - y * v.scale };
}

export function toWorld(v: WorldView, px: number, py: number): Point {
  return { x: (px - v.ox) / v.scale, y: (v.oy - py) / v.scale };
}

/** Fit world bounds into a canvas, leaving `pad` CSS px (and extra bottom room for HUDs). */
export function fitView(
  b: Bounds,
  width: number,
  height: number,
  pad = { left: 56, right: 40, top: 48, bottom: 48 }
): WorldView {
  let { minX, maxX, minY, maxY } = b;
  if (!validBounds(b)) {
    minX = -1;
    maxX = 1;
    minY = -1;
    maxY = 1;
  }
  const spanX = Math.max(maxX - minX, 1e-3);
  const spanY = Math.max(maxY - minY, 1e-3);
  const availW = Math.max(40, width - pad.left - pad.right);
  const availH = Math.max(40, height - pad.top - pad.bottom);
  const scale = Math.min(availW / spanX, availH / spanY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const centerPx = pad.left + availW / 2;
  const centerPy = pad.top + availH / 2;
  return { scale, ox: centerPx - cx * scale, oy: centerPy + cy * scale };
}

/** Zoom about a canvas point, keeping the world point under it fixed. */
export function zoomAt(v: WorldView, px: number, py: number, factor: number): WorldView {
  const scale = Math.max(1e-3, Math.min(1e7, v.scale * factor));
  const w = toWorld(v, px, py);
  return { scale, ox: px - w.x * scale, oy: py + w.y * scale };
}

/** A 1 / 2 / 5 × 10ⁿ step close to `raw`. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const n = f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10;
  return n * p;
}
