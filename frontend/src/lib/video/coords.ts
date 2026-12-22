import type { Calibration, Point, View } from "../adapter/types";

export interface ViewportTransform {
  /** Base fit scale (CSS px per image px at zoom=1) */
  baseScale: number;
  /** Effective scale = baseScale * zoom */
  scale: number;
  /** Top-left corner of image in CSS pixels inside the canvas */
  offsetX: number;
  offsetY: number;
  /** Rendered image width/height in CSS pixels */
  drawWidth: number;
  drawHeight: number;
}

export function computeViewport(
  canvasCssW: number,
  canvasCssH: number,
  mediaW: number,
  mediaH: number,
  zoom: number,
  panX: number,
  panY: number,
  padding = 20
): ViewportTransform {
  const availW = Math.max(1, canvasCssW - padding * 2);
  const availH = Math.max(1, canvasCssH - padding * 2);
  const baseScale = Math.min(availW / Math.max(1, mediaW), availH / Math.max(1, mediaH));
  const scale = baseScale * zoom;
  const drawWidth = mediaW * scale;
  const drawHeight = mediaH * scale;
  const offsetX = (canvasCssW - drawWidth) / 2 + panX;
  const offsetY = (canvasCssH - drawHeight) / 2 + panY;
  return { baseScale, scale, offsetX, offsetY, drawWidth, drawHeight };
}

export function imageToCanvas(p: Point, vp: ViewportTransform): Point {
  return {
    x: vp.offsetX + p.x * vp.scale,
    y: vp.offsetY + p.y * vp.scale,
  };
}

export function canvasToImage(p: Point, vp: ViewportTransform): Point {
  return {
    x: (p.x - vp.offsetX) / vp.scale,
    y: (p.y - vp.offsetY) / vp.scale,
  };
}

export function clampImagePixel(p: Point, mediaW: number, mediaH: number): Point {
  // Backend contains_pixel checks 0 <= x < width and 0 <= y < height
  const eps = 1e-4;
  return {
    x: Math.max(0, Math.min(mediaW - eps, p.x)),
    y: Math.max(0, Math.min(mediaH - eps, p.y)),
  };
}

export function isInsideMedia(p: Point, mediaW: number, mediaH: number): boolean {
  return p.x >= 0 && p.x < mediaW && p.y >= 0 && p.y < mediaH;
}

/** Radial bend at distance r, continued along its tangent past the picture's corners (Rust `View`). */
function bend(view: View, r: number): { value: number; slope: number } {
  const corner = Math.hypot(view.center_px.x, view.center_px.y) / view.radius_px;
  const q = Math.min(r, corner) ** 2;
  const slope = 1 + q * (3 * view.k1 + q * 5 * view.k2);
  const value = Math.min(r, corner) * (1 + q * (view.k1 + q * view.k2));
  return { value: value + slope * Math.max(0, r - corner), slope };
}

/** Picture as filmed → flat, square-on picture where one scale holds. Mirrors Rust `View::flatten`. */
export function flattenPx(p: Point, view: View | undefined): Point {
  if (!view) return p;
  const { center_px: c, radius_px: s } = view;
  const x = (p.x - c.x) / s;
  const y = (p.y - c.y) / s;
  const r = Math.hypot(x, y);
  const gain = r > 0 ? bend(view, r).value / r : 1;
  const w = 1 + view.tilt_x * x * gain + view.tilt_y * y * gain;
  return { x: c.x + (s * x * gain) / w, y: c.y + (s * y * gain) / w };
}

/** Inverse of `flattenPx`, for drawing over the movie. Mirrors Rust `View::unflatten`. */
export function unflattenPx(p: Point, view: View | undefined): Point {
  if (!view) return p;
  const { center_px: c, radius_px: s } = view;
  let x = (p.x - c.x) / s;
  let y = (p.y - c.y) / s;
  const w = Math.max(0.02, 1 - view.tilt_x * x - view.tilt_y * y);
  x /= w;
  y /= w;
  const target = Math.hypot(x, y);
  if (target === 0) return { ...c };
  // The bend is monotonic: bracket the answer and let Newton jump inside it.
  let lo = 0;
  let hi = Math.max(1, target);
  while (bend(view, hi).value < target) hi *= 2;
  let r = Math.min(target, hi);
  for (let i = 0; i < 60; i++) {
    const at = bend(view, r);
    if (at.value > target) hi = r;
    else lo = r;
    let next = r - (at.value - target) / at.slope;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    const done = Math.abs(next - r) < 1e-12;
    r = next;
    if (done) break;
  }
  return { x: c.x + (s * x * r) / target, y: c.y + (s * y * r) / target };
}

/**
 * Display-only projection: maps world meters (x right, y up, rotated CCW by angle_rad)
 * into upright image pixel coordinates (x right, y down) for drawing overlays (axes, grid, vectors).
 * Mirrors Rust `Calibration::pixel` exactly.
 */
export function worldToImagePx(world: Point, cal: Calibration): Point {
  const cos = Math.cos(cal.angle_rad);
  const sin = Math.sin(cal.angle_rad);
  const origin = flattenPx(cal.origin_px, cal.view);
  // Inverse of: wx = x*cos + y*sin, wy = y*cos - x*sin
  const dxMeters = world.x * cos - world.y * sin;
  const dyUpMeters = world.x * sin + world.y * cos;
  return unflattenPx(
    {
      x: origin.x + dxMeters * cal.pixels_per_meter,
      y: origin.y - dyUpMeters * cal.pixels_per_meter,
    },
    cal.view
  );
}

/** Directions of world +x and +y as they appear in the picture at one place in it. */
export function axisDirsImage(angleRad: number, view: View | undefined, at: Point): { x: Point; y: Point } {
  const flat = { x: axisXDirImage(angleRad), y: axisYDirImage(angleRad) };
  if (!view) return flat;
  const from = flattenPx(at, view);
  const step = view.radius_px * 1e-3;
  const seen = (d: Point) => {
    const p = unflattenPx({ x: from.x + d.x * step, y: from.y + d.y * step }, view);
    const n = Math.hypot(p.x - at.x, p.y - at.y) || 1;
    return { x: (p.x - at.x) / n, y: (p.y - at.y) / n };
  };
  return { x: seen(flat.x), y: seen(flat.y) };
}

/** Pixels between two points once the picture is flat. */
export function flatSpan(a: Point, b: Point, view: View | undefined): number {
  const p = flattenPx(a, view);
  const q = flattenPx(b, view);
  return Math.hypot(q.x - p.x, q.y - p.y);
}

/**
 * Unit vector of world +X axis in image pixel coordinates (y-down).
 */
export function axisXDirImage(angleRad: number): Point {
  return { x: Math.cos(angleRad), y: -Math.sin(angleRad) };
}

/**
 * Unit vector of world +Y axis in image pixel coordinates (y-down).
 */
export function axisYDirImage(angleRad: number): Point {
  return { x: -Math.sin(angleRad), y: -Math.cos(angleRad) };
}

/**
 * Angle in radians (counterclockwise from screen-right with y-up) from origin to an image point.
 */
export function angleFromOriginImage(originPx: Point, handlePx: Point): number {
  return Math.atan2(originPx.y - handlePx.y, handlePx.x - originPx.x);
}
