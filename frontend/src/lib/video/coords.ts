import type { Calibration, Point } from "../adapter/types";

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

/**
 * Display-only projection: maps world meters (x right, y up, rotated CCW by angle_rad)
 * into upright image pixel coordinates (x right, y down) for drawing overlays (axes, grid, vectors).
 * Mirrors Rust `Calibration::world` inverse exactly.
 */
export function worldToImagePx(world: Point, cal: Calibration): Point {
  const cos = Math.cos(cal.angle_rad);
  const sin = Math.sin(cal.angle_rad);
  // Inverse of: wx = x*cos + y*sin, wy = y*cos - x*sin
  const dxMeters = world.x * cos - world.y * sin;
  const dyUpMeters = world.x * sin + world.y * cos;
  return {
    x: cal.origin_px.x + dxMeters * cal.pixels_per_meter,
    y: cal.origin_px.y - dyUpMeters * cal.pixels_per_meter,
  };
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
