/**
 * Shared viewport mathematics, coordinate transformations, axis-specific zoom,
 * box zoom, viewport navigation history, gesture classification, and smart tooltip placement.
 *
 * Used by GraphRenderer, PlotRenderer, GraphExport, and GraphInspectorModal so
 * zooming always updates true coordinate bounds and redraws at native resolution.
 */

export interface ViewportBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface PlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface AxisLock {
  x: boolean;
  y: boolean;
}

export type PlotHitZone = "plot" | "x-axis" | "y-axis" | "outside";

const MIN_ABS_SPAN = 1e-12;
const MAX_ABS_SPAN = 1e12;

export function isValidViewport(vp: ViewportBounds | null | undefined): vp is ViewportBounds {
  return (
    !!vp &&
    Number.isFinite(vp.xMin) &&
    Number.isFinite(vp.xMax) &&
    Number.isFinite(vp.yMin) &&
    Number.isFinite(vp.yMax) &&
    vp.xMax > vp.xMin &&
    vp.yMax > vp.yMin
  );
}

export function cloneViewport(vp: ViewportBounds): ViewportBounds {
  return { xMin: vp.xMin, xMax: vp.xMax, yMin: vp.yMin, yMax: vp.yMax };
}

export function boundsAlmostEqual(a: ViewportBounds, b: ViewportBounds, relTol = 1e-6): boolean {
  const xScale = Math.max(Math.abs(a.xMax - a.xMin), Math.abs(b.xMax - b.xMin), 1e-12);
  const yScale = Math.max(Math.abs(a.yMax - a.yMin), Math.abs(b.yMax - b.yMin), 1e-12);
  return (
    Math.abs(a.xMin - b.xMin) <= xScale * relTol &&
    Math.abs(a.xMax - b.xMax) <= xScale * relTol &&
    Math.abs(a.yMin - b.yMin) <= yScale * relTol &&
    Math.abs(a.yMax - b.yMax) <= yScale * relTol
  );
}

/* --------------------------------------------------------------------------
 * Coordinate transformations & inverses
 * -------------------------------------------------------------------------- */

export function dataToCanvasX(x: number, rect: PlotRect, vp: ViewportBounds): number {
  const span = vp.xMax - vp.xMin;
  if (!(span > 0) || !(rect.width > 0)) return rect.left;
  return rect.left + ((x - vp.xMin) / span) * rect.width;
}

export function dataToCanvasY(y: number, rect: PlotRect, vp: ViewportBounds): number {
  const span = vp.yMax - vp.yMin;
  if (!(span > 0) || !(rect.height > 0)) return rect.top + rect.height;
  return rect.top + (1 - (y - vp.yMin) / span) * rect.height;
}

export function canvasToDataX(cx: number, rect: PlotRect, vp: ViewportBounds): number {
  if (!(rect.width > 0)) return vp.xMin;
  return vp.xMin + ((cx - rect.left) / rect.width) * (vp.xMax - vp.xMin);
}

export function canvasToDataY(cy: number, rect: PlotRect, vp: ViewportBounds): number {
  if (!(rect.height > 0)) return vp.yMin;
  return vp.yMin + (1 - (cy - rect.top) / rect.height) * (vp.yMax - vp.yMin);
}

export function dataToCanvas(
  x: number,
  y: number,
  rect: PlotRect,
  vp: ViewportBounds
): { x: number; y: number } {
  return {
    x: dataToCanvasX(x, rect, vp),
    y: dataToCanvasY(y, rect, vp),
  };
}

export function canvasToData(
  cx: number,
  cy: number,
  rect: PlotRect,
  vp: ViewportBounds
): { x: number; y: number } {
  return {
    x: canvasToDataX(cx, rect, vp),
    y: canvasToDataY(cy, rect, vp),
  };
}

/* --------------------------------------------------------------------------
 * Zoom & pan mathematics
 * -------------------------------------------------------------------------- */

/**
 * Scales a 1D axis `[min, max]` by `factor` (> 1 zooms in, < 1 zooms out)
 * while keeping the data coordinate at `anchorFrac` (0 = min, 1 = max) fixed.
 */
export function zoomAxisAt(
  min: number,
  max: number,
  anchorFrac: number,
  factor: number
): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min, max];
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-12) return [min, max];

  const span = max - min;
  const f = Number.isFinite(anchorFrac) ? anchorFrac : 0.5;
  const anchor = min + f * span;
  const minSpan = Math.max(MIN_ABS_SPAN, Math.abs(anchor) * 1e-11);
  const nextSpan = Math.max(minSpan, Math.min(MAX_ABS_SPAN, span / factor));

  let nextMin = anchor - f * nextSpan;
  let nextMax = nextMin + nextSpan;
  if (!(nextMax > nextMin)) {
    const eps = Math.max(minSpan, Math.abs(anchor) * 1e-12);
    nextMin = anchor - eps / 2;
    nextMax = anchor + eps / 2;
  }
  return [nextMin, nextMax];
}

/**
 * Cursor-anchored 2D zoom. `factorX > 1` / `factorY > 1` zooms in.
 * The data coordinate directly under `(anchorCx, anchorCy)` stays pinned at the same pixel.
 */
export function zoomViewportAt(
  vp: ViewportBounds,
  rect: PlotRect,
  anchorCx: number,
  anchorCy: number,
  factorX: number,
  factorY: number,
  lock: AxisLock = { x: false, y: false }
): ViewportBounds {
  const fx = rect.width > 0 ? (anchorCx - rect.left) / rect.width : 0.5;
  const fyCanvas = rect.height > 0 ? (anchorCy - rect.top) / rect.height : 0.5;
  const fyData = 1 - fyCanvas;

  const [xMin, xMax] = lock.x ? [vp.xMin, vp.xMax] : zoomAxisAt(vp.xMin, vp.xMax, fx, factorX);
  const [yMin, yMax] = lock.y ? [vp.yMin, vp.yMax] : zoomAxisAt(vp.yMin, vp.yMax, fyData, factorY);

  return { xMin, xMax, yMin, yMax };
}

/**
 * Pans the viewport in response to a pointer delta `(dxPx, dyPx)` in CSS pixels.
 * Moving the pointer right/down pulls the data right/down (shifting data bounds left/up).
 */
export function panViewportByPixels(
  vp: ViewportBounds,
  rect: PlotRect,
  dxPx: number,
  dyPx: number,
  lock: AxisLock = { x: false, y: false }
): ViewportBounds {
  const dxData = !lock.x && rect.width > 0 ? (dxPx / rect.width) * (vp.xMax - vp.xMin) : 0;
  const dyData = !lock.y && rect.height > 0 ? (dyPx / rect.height) * (vp.yMax - vp.yMin) : 0;
  return {
    xMin: vp.xMin - dxData,
    xMax: vp.xMax - dxData,
    yMin: vp.yMin + dyData,
    yMax: vp.yMax + dyData,
  };
}

/**
 * Computes new viewport bounds from a rectangular zoom selection in any of the 4 drag directions.
 * Returns null if the drag box is smaller than `minDragPx` on every unlocked axis.
 */
export function boxZoomViewport(
  vp: ViewportBounds,
  rect: PlotRect,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  lock: AxisLock = { x: false, y: false },
  minDragPx = 8
): ViewportBounds | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;

  const clampX = (x: number) => Math.max(rect.left, Math.min(rect.left + rect.width, x));
  const clampY = (y: number) => Math.max(rect.top, Math.min(rect.top + rect.height, y));

  const x0 = clampX(p0.x);
  const x1 = clampX(p1.x);
  const y0 = clampY(p0.y);
  const y1 = clampY(p1.y);

  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);

  const zoomX = !lock.x && right - left >= minDragPx;
  const zoomY = !lock.y && bottom - top >= minDragPx;
  if (!zoomX && !zoomY) return null;

  let xMin = vp.xMin;
  let xMax = vp.xMax;
  let yMin = vp.yMin;
  let yMax = vp.yMax;

  if (zoomX) {
    const nx0 = canvasToDataX(left, rect, vp);
    const nx1 = canvasToDataX(right, rect, vp);
    const minSpan = Math.max(MIN_ABS_SPAN, Math.abs((nx0 + nx1) / 2) * 1e-11);
    if (nx1 - nx0 >= minSpan) {
      xMin = nx0;
      xMax = nx1;
    } else {
      const mid = (nx0 + nx1) / 2;
      xMin = mid - minSpan / 2;
      xMax = mid + minSpan / 2;
    }
  }

  if (zoomY) {
    // Canvas top maps to yMax; canvas bottom maps to yMin
    const nyMin = canvasToDataY(bottom, rect, vp);
    const nyMax = canvasToDataY(top, rect, vp);
    const minSpan = Math.max(MIN_ABS_SPAN, Math.abs((nyMin + nyMax) / 2) * 1e-11);
    if (nyMax - nyMin >= minSpan) {
      yMin = nyMin;
      yMax = nyMax;
    } else {
      const mid = (nyMin + nyMax) / 2;
      yMin = mid - minSpan / 2;
      yMax = mid + minSpan / 2;
    }
  }

  return { xMin, xMax, yMin, yMax };
}

export function resetAxisBounds(
  vp: ViewportBounds,
  autoBounds: ViewportBounds,
  axis: "x" | "y"
): ViewportBounds {
  if (axis === "x") {
    return { ...vp, xMin: autoBounds.xMin, xMax: autoBounds.xMax };
  }
  return { ...vp, yMin: autoBounds.yMin, yMax: autoBounds.yMax };
}

export function hitTestPlotZone(
  cx: number,
  cy: number,
  rect: PlotRect,
  canvasW: number,
  canvasH: number
): PlotHitZone {
  if (cx < 0 || cy < 0 || cx > canvasW || cy > canvasH) {
    return "outside";
  }
  const right = Math.min(rect.left + rect.width, canvasW);
  const bottom = Math.min(rect.top + rect.height, canvasH);
  if (cx >= rect.left && cx <= right && cy >= rect.top && cy <= bottom) {
    return "plot";
  }
  if (cx >= rect.left && cx <= right && cy > bottom && cy <= canvasH) {
    return "x-axis";
  }
  if (cx >= 0 && cx < rect.left && cy >= rect.top && cy <= bottom) {
    return "y-axis";
  }
  return "outside";
}

/* --------------------------------------------------------------------------
 * Wheel / trackpad gesture classification (macOS WebKit & browsers)
 * -------------------------------------------------------------------------- */

export interface WheelGestureInput {
  ctrlKey: boolean;
  metaKey: boolean;
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaY?: number;
}

/**
 * Classifies a wheel event on the graph canvas:
 * - `"pinch"`: trackpad pinch-to-zoom (`ctrlKey === true` in macOS WebKit & Chromium)
 * - `"wheel-zoom"`: mouse wheel notch or ⌘+scroll
 * - `"pan"`: two-finger macOS trackpad scrolling
 */
export function classifyWheelGesture(e: WheelGestureInput): "pinch" | "wheel-zoom" | "pan" {
  if (e.ctrlKey) return "pinch";
  if (e.metaKey) return "wheel-zoom";
  if (e.deltaMode !== 0) return "wheel-zoom";
  if (
    e.deltaX === 0 &&
    Math.abs(e.deltaY) > 0 &&
    ((Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY)) ||
      (typeof e.wheelDeltaY === "number" &&
        Math.abs(e.wheelDeltaY) >= 120 &&
        e.wheelDeltaY % 120 === 0))
  ) {
    return "wheel-zoom";
  }
  return "pan";
}

/* --------------------------------------------------------------------------
 * Viewport history (back / forward navigation)
 * -------------------------------------------------------------------------- */

export class ViewportHistory {
  private entries: ViewportBounds[] = [];
  private cursor = -1;
  private readonly maxEntries: number;

  constructor(initial?: ViewportBounds, maxEntries = 64) {
    this.maxEntries = Math.max(2, maxEntries);
    if (initial && isValidViewport(initial)) {
      this.entries = [cloneViewport(initial)];
      this.cursor = 0;
    }
  }

  get current(): ViewportBounds | null {
    return this.cursor >= 0 && this.cursor < this.entries.length
      ? cloneViewport(this.entries[this.cursor]!)
      : null;
  }

  get canBack(): boolean {
    return this.cursor > 0;
  }

  get canForward(): boolean {
    return this.cursor >= 0 && this.cursor < this.entries.length - 1;
  }

  get length(): number {
    return this.entries.length;
  }

  get index(): number {
    return this.cursor;
  }

  push(vp: ViewportBounds): boolean {
    if (!isValidViewport(vp)) return false;
    const cur = this.entries[this.cursor];
    if (cur && boundsAlmostEqual(cur, vp)) return false;

    if (this.cursor < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.cursor + 1);
    }
    this.entries.push(cloneViewport(vp));
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.cursor = this.entries.length - 1;
    return true;
  }

  back(): ViewportBounds | null {
    if (!this.canBack) return null;
    this.cursor -= 1;
    return cloneViewport(this.entries[this.cursor]!);
  }

  forward(): ViewportBounds | null {
    if (!this.canForward) return null;
    this.cursor += 1;
    return cloneViewport(this.entries[this.cursor]!);
  }

  reset(initial?: ViewportBounds): void {
    if (initial && isValidViewport(initial)) {
      this.entries = [cloneViewport(initial)];
      this.cursor = 0;
    } else {
      this.entries = [];
      this.cursor = -1;
    }
  }

  snapshot(): { entries: ViewportBounds[]; index: number } {
    return {
      entries: this.entries.map(cloneViewport),
      index: this.cursor,
    };
  }

  static fromSnapshot(
    snap: { entries: readonly ViewportBounds[]; index: number } | null | undefined,
    maxEntries = 64
  ): ViewportHistory {
    const h = new ViewportHistory(undefined, maxEntries);
    if (!snap || snap.entries.length === 0) return h;
    const valid = snap.entries.filter(isValidViewport).map(cloneViewport);
    if (valid.length === 0) return h;
    h.entries = valid.slice(-maxEntries);
    h.cursor = Math.max(0, Math.min(h.entries.length - 1, snap.index));
    return h;
  }
}

/* --------------------------------------------------------------------------
 * Smart tooltip placement (never clipped, avoids covering inspected point)
 * -------------------------------------------------------------------------- */

export interface TooltipPlacement {
  left: number;
  top: number;
  quadrant: "top-right" | "top-left" | "bottom-right" | "bottom-left";
}

export function computeTooltipPosition(
  anchor: { x: number; y: number },
  box: { width: number; height: number },
  container: { width: number; height: number },
  margin = 8,
  offset = 16
): TooltipPlacement {
  const candidates: { quadrant: TooltipPlacement["quadrant"]; left: number; top: number }[] = [
    { quadrant: "top-right", left: anchor.x + offset, top: anchor.y - box.height - offset },
    { quadrant: "top-left", left: anchor.x - box.width - offset, top: anchor.y - box.height - offset },
    { quadrant: "bottom-right", left: anchor.x + offset, top: anchor.y + offset },
    { quadrant: "bottom-left", left: anchor.x - box.width - offset, top: anchor.y + offset },
  ];

  const fits = (c: { left: number; top: number }) =>
    c.left >= margin &&
    c.top >= margin &&
    c.left + box.width <= container.width - margin &&
    c.top + box.height <= container.height - margin;

  for (const c of candidates) {
    if (fits(c)) {
      return { left: Math.round(c.left), top: Math.round(c.top), quadrant: c.quadrant };
    }
  }

  // Clamp each candidate into container bounds and choose the one that keeps farthest from anchor
  let best: TooltipPlacement | null = null;
  let bestScore = -Infinity;
  const maxLeft = Math.max(margin, container.width - box.width - margin);
  const maxTop = Math.max(margin, container.height - box.height - margin);

  for (const c of candidates) {
    const left = Math.max(margin, Math.min(maxLeft, c.left));
    const top = Math.max(margin, Math.min(maxTop, c.top));
    const coversAnchor =
      anchor.x >= left - 4 &&
      anchor.x <= left + box.width + 4 &&
      anchor.y >= top - 4 &&
      anchor.y <= top + box.height + 4;
    const dx = Math.max(0, left - anchor.x, anchor.x - (left + box.width));
    const dy = Math.max(0, top - anchor.y, anchor.y - (top + box.height));
    const dist = Math.hypot(dx, dy);
    const score = (coversAnchor ? -1000 : 0) + dist;
    if (score > bestScore) {
      bestScore = score;
      best = { left: Math.round(left), top: Math.round(top), quadrant: c.quadrant };
    }
  }

  return best ?? { left: margin, top: margin, quadrant: "top-right" };
}
