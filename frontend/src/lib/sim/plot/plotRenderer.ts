/**
 * Publication-style line plots for simulation and comparison data, matching the Video
 * Analysis graph look: hairline grid, italic serif axis symbols with muted units, the y
 * title heading the tick column, a HUD tooltip and an optional residual strip.
 *
 * The axes, grid and curves are cached in an offscreen layer; per-frame work is only
 * the playhead cursor, markers and hover readout, so 60 fps playback stays cheap.
 */
import { formatTick, niceTicks } from "../../plots/graphRenderer";
import { drawInspectorOverlay, type InspectorCanvasOverlay } from "../../plots/overlayDraw";
import {
  canvasToDataX,
  canvasToDataY,
  cloneViewport,
  dataToCanvasX,
  dataToCanvasY,
  isValidViewport,
  type ViewportBounds,
} from "../../plots/viewport";
import { readCanvasTheme, type CanvasTheme } from "../../utils/palette";
import type { Sym } from "../quantities";

const TAU = Math.PI * 2;
const SERIF = `"New York", "Iowan Old Style", ui-serif, Georgia, serif`;
const PAD_TOP = 14;
const PAD_RIGHT = 14;
const PAD_BOTTOM = 24;
const EDGE = 10;
const TICK_GAP = 7;
const Y_TITLE_CLEAR = 15;
const RESIDUAL_GAP = 24;

export type SeriesStyle = "line" | "dashed" | "dots";

export interface PlotSeriesData {
  id: string;
  label: string;
  sym?: Sym;
  color: string;
  /** Sample times, ascending; the playhead and hover find values by time. */
  ts: ArrayLike<number>;
  xs: ArrayLike<number>;
  ys: ArrayLike<number | null>;
  style: SeriesStyle;
  width?: number;
}

export interface PlotAxis {
  sym: Sym | null;
  unit: string;
  /** Plain title used when no single symbol names the axis (e.g. "Energy"). */
  title?: string;
}

export interface PlotResiduals {
  ts: ArrayLike<number>;
  xs: ArrayLike<number>;
  rs: ArrayLike<number | null>;
  unit: string;
  color: string;
}

export interface PlotInput {
  series: PlotSeriesData[];
  x: PlotAxis;
  y: PlotAxis;
  /** Fixed x range (time plots use t₀…t_end so the cursor never jumps the scale). */
  xRange?: [number, number] | null;
  /** Values the y axis must include (side-by-side plots share one scale). */
  yRange?: [number, number] | null;
  cursorT: number | null;
  hoverT: number | null;
  residuals?: PlotResiduals | null;
  /** Event ticks along the bottom (bounces, collisions). */
  events?: { t: number; label: string }[];
  emptyText?: string;
  showLegend?: boolean;
  /** Increment when the data changes so the cached layer is redrawn. */
  dataVersion: number;
  /** Optional explicit coordinate viewport (used by the Graph Inspector). */
  viewport?: ViewportBounds | null;
  /** Show gridlines (default true). */
  showGrid?: boolean;
  /** Show sample markers on line/dashed series (default false; dots series always show markers unless explicitly false). */
  showMarkers?: boolean;
  /** Suppress built-in hover tooltip when an external inspector readout is rendered. */
  suppressBuiltInTooltip?: boolean;
  /** Interactive inspector overlays (crosshair, axis pills, pinned A/B, box zoom). */
  inspectorOverlay?: InspectorCanvasOverlay | null;
}

export interface PlotLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

function fonts(theme: CanvasTheme) {
  return {
    tick: `400 10.5px ${theme.fontSans}`,
    unit: `400 11px ${theme.fontSans}`,
    title: `500 11px ${theme.fontSans}`,
    math: `italic 400 13px ${SERIF}`,
    mathSub: `italic 400 9.5px ${SERIF}`,
    legend: `400 11px ${theme.fontSans}`,
    tip: `400 11px ${theme.fontSans}`,
    tipTitle: `600 11px ${theme.fontSans}`,
    tipMath: `italic 400 12px ${SERIF}`,
    tipMathSub: `italic 400 9px ${SERIF}`,
  };
}

/** Index of the last time ≤ t (binary search), or -1. */
function floorIdx(ts: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  if (hi < 0 || t < ts[0]!) return -1;
  if (t >= ts[hi]!) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]! <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Display position of a series at time t (blended between samples for drawing). */
export function seriesAt(s: PlotSeriesData, t: number, exact = false): { x: number; y: number } | null {
  const i = floorIdx(s.ts, t);
  if (i < 0) return null;
  const y0 = s.ys[i];
  if (y0 === null || y0 === undefined || !Number.isFinite(y0)) return null;
  const j = Math.min(s.ts.length - 1, i + 1);
  const span = s.ts[j]! - s.ts[i]!;
  const f = span > 0 ? (t - s.ts[i]!) / span : 0;
  if (exact || f <= 0 || j === i) {
    if (exact && f > 0.5) {
      const y1 = s.ys[j];
      if (y1 !== null && y1 !== undefined && Number.isFinite(y1)) return { x: s.xs[j]!, y: y1 };
    }
    return { x: s.xs[i]!, y: y0 };
  }
  const y1 = s.ys[j];
  if (y1 === null || y1 === undefined || !Number.isFinite(y1)) return { x: s.xs[i]!, y: y0 };
  return { x: s.xs[i]! + (s.xs[j]! - s.xs[i]!) * f, y: y0 + (y1 - y0) * f };
}

export function formatValue(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  let s: string;
  if (a !== 0 && (a < 1e-3 || a >= 1e6)) s = v.toExponential(2).replace("e", "×10^");
  else s = v.toPrecision(digits);
  if (s.includes(".") && !s.includes("×")) s = s.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
  s = s.replace(/×10\^([+-]?)(\d+)/, (_m, sign: string, exp: string) => `×10${sign === "-" ? "⁻" : ""}${[...exp.replace(/^0+/, "")].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)]).join("")}`);
  return s.replace("-", "−");
}

export class PlotRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layer: HTMLCanvasElement;
  private lctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private theme: CanvasTheme = readCanvasTheme();
  private f = fonts(this.theme);
  private cacheKey = "";
  layout: PlotLayout | null = null;
  private autoBounds: ViewportBounds | null = null;
  private residualLayout: { top: number; height: number; bound: number } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
    this.layer = document.createElement("canvas");
    const l = this.layer.getContext("2d", { alpha: false });
    if (!l) throw new Error("2D canvas context unavailable");
    this.lctx = l;
  }

  resize(width: number, height: number): void {
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.w = Math.max(1, Math.floor(width));
    this.h = Math.max(1, Math.floor(height));
    const bw = Math.round(this.w * this.dpr);
    const bh = Math.round(this.h * this.dpr);
    for (const c of [this.canvas, this.layer]) {
      if (c.width !== bw || c.height !== bh) {
        c.width = bw;
        c.height = bh;
      }
    }
    this.cacheKey = "";
  }

  getAutoBounds(): ViewportBounds | null {
    return this.autoBounds ? cloneViewport(this.autoBounds) : null;
  }

  /** Data time at a canvas x (time plots), clamped to the plotted range. */
  canvasToX(cx: number): number | null {
    const b = this.layout;
    if (!b || b.width <= 0) return null;
    const v = canvasToDataX(cx, b, b);
    return Math.max(b.xMin, Math.min(b.xMax, v));
  }

  canvasToData(cx: number, cy: number): { x: number; y: number } | null {
    const b = this.layout;
    if (!b || b.width <= 0 || b.height <= 0) return null;
    return {
      x: canvasToDataX(cx, b, b),
      y: canvasToDataY(cy, b, b),
    };
  }

  dataToCanvas(x: number, y: number): { x: number; y: number } | null {
    const b = this.layout;
    if (!b || b.width <= 0 || b.height <= 0) return null;
    return {
      x: dataToCanvasX(x, b, b),
      y: dataToCanvasY(y, b, b),
    };
  }

  inPlot(cx: number, cy: number): boolean {
    const b = this.layout;
    if (!b) return false;
    const bottom = this.residualLayout ? this.residualLayout.top + this.residualLayout.height : b.top + b.height;
    return cx >= b.left - 4 && cx <= b.left + b.width + 4 && cy >= b.top - 4 && cy <= bottom + 4;
  }

  render(s: PlotInput): void {
    const theme = readCanvasTheme();
    if (theme !== this.theme) {
      this.theme = theme;
      this.f = fonts(theme);
      this.cacheKey = "";
    }
    const vpKey = isValidViewport(s.viewport)
      ? `${s.viewport.xMin},${s.viewport.xMax},${s.viewport.yMin},${s.viewport.yMax}`
      : "";
    const key = `${s.dataVersion}|${this.w}x${this.h}@${this.dpr}|${theme.dark}|${s.showLegend !== false}|${s.residuals ? 1 : 0}|${s.yRange?.join(",") ?? ""}|${vpKey}|g${s.showGrid !== false ? 1 : 0}|m${s.showMarkers === undefined ? "d" : s.showMarkers ? 1 : 0}`;
    if (key !== this.cacheKey) {
      this.drawStatic(s);
      this.cacheKey = key;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.layout) this.drawDynamic(s, this.layout);
  }

  private drawStatic(s: PlotInput): void {
    const ctx = this.lctx;
    const theme = this.theme;
    const F = this.f;
    const w = this.w;
    const h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = theme.plotBg;
    ctx.fillRect(0, 0, w, h);

    // Extent
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    let n = 0;
    for (const ser of s.series) {
      for (let i = 0; i < ser.ys.length; i++) {
        const x = ser.xs[i]!;
        const y = ser.ys[i];
        if (y === null || y === undefined || !Number.isFinite(y) || !Number.isFinite(x)) continue;
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
        n++;
      }
    }
    if (n === 0) {
      this.layout = null;
      this.autoBounds = null;
      this.residualLayout = null;
      ctx.fillStyle = theme.axisText;
      ctx.font = `400 12px ${theme.fontSans}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(s.emptyText ?? "Nothing to plot yet.", w / 2, h / 2);
      return;
    }
    if (s.xRange) [xMin, xMax] = s.xRange;
    if (s.yRange) {
      yMin = Math.min(yMin, s.yRange[0]);
      yMax = Math.max(yMax, s.yRange[1]);
    }
    if (xMax - xMin < 1e-12) {
      xMin -= 0.5;
      xMax += 0.5;
    } else if (!s.xRange) {
      const pad = (xMax - xMin) * 0.04;
      xMin -= pad;
      xMax += pad;
    }
    // Quantities that are constant should read as constant, not as amplified noise
    const mag = Math.max(Math.abs(yMin), Math.abs(yMax));
    if (yMax - yMin < Math.max(1e-12, mag * 1e-6)) {
      const pad = mag > 1e-9 ? mag * 0.2 : 1;
      yMin -= pad;
      yMax += pad;
    } else {
      const pad = (yMax - yMin) * 0.08;
      yMin -= pad;
      yMax += pad;
    }

    this.autoBounds = { xMin, xMax, yMin, yMax };
    if (isValidViewport(s.viewport)) {
      xMin = s.viewport.xMin;
      xMax = s.viewport.xMax;
      yMin = s.viewport.yMin;
      yMax = s.viewport.yMax;
    }

    // Residual strip
    const res = s.residuals && h >= 170 ? s.residuals : null;
    const residualH = res ? Math.max(44, Math.round((h - PAD_TOP - PAD_BOTTOM) * 0.24)) : 0;
    const residualGap = res ? RESIDUAL_GAP : 0;
    const mainH = Math.max(36, h - PAD_TOP - PAD_BOTTOM - residualH - residualGap);
    let resBound = 0;
    if (res) {
      let m = 0;
      for (let i = 0; i < res.rs.length; i++) {
        const r = res.rs[i];
        if (r !== null && r !== undefined && Number.isFinite(r)) m = Math.max(m, Math.abs(r));
      }
      resBound = niceTicks(0, Math.max(m * 1.1, 1e-9), 2).at(-1) ?? m;
      if (!(resBound > 0)) resBound = 1;
    }
    const resTicks = res ? [-resBound, 0, resBound] : [];

    const yTarget = Math.max(3, Math.floor(mainH / 38));
    const yTicks = niceTicks(yMin, yMax, yTarget);
    const yStep = yTicks.length >= 2 ? Math.abs(yTicks[1]! - yTicks[0]!) : 1;
    ctx.font = F.tick;
    let gutter = 0;
    for (const t of yTicks) gutter = Math.max(gutter, ctx.measureText(formatTick(t, yStep)).width);
    for (const t of resTicks) gutter = Math.max(gutter, ctx.measureText(formatTick(t, resBound)).width);
    const left = Math.max(30, Math.ceil(gutter) + EDGE + TICK_GAP);
    const plotW = Math.max(40, w - left - PAD_RIGHT);
    const b: PlotLayout = { left, top: PAD_TOP, width: plotW, height: mainH, xMin, xMax, yMin, yMax };
    this.layout = b;
    const right = left + plotW;
    const bottom = PAD_TOP + mainH;
    const mapX = (x: number) => left + ((x - xMin) / (xMax - xMin)) * plotW;
    const mapY = (y: number) => PAD_TOP + (1 - (y - yMin) / (yMax - yMin)) * mainH;

    // Grid
    const xTicks = niceTicks(xMin, xMax, Math.max(4, Math.floor(plotW / 64)));
    const xStep = xTicks.length >= 2 ? Math.abs(xTicks[1]! - xTicks[0]!) : 1;
    const showGrid = s.showGrid !== false;
    ctx.lineWidth = 1;
    if (showGrid) {
      ctx.strokeStyle = theme.gridLine;
      ctx.beginPath();
      for (const t of yTicks) {
        if (Math.abs(t) < yStep * 1e-9) continue;
        const py = Math.round(mapY(t)) + 0.5;
        if (py < PAD_TOP || py > bottom) continue;
        ctx.moveTo(left, py);
        ctx.lineTo(right, py);
      }
      for (const t of xTicks) {
        const px = Math.round(mapX(t)) + 0.5;
        if (px < left || px > right) continue;
        ctx.moveTo(px, PAD_TOP);
        ctx.lineTo(px, bottom);
      }
      ctx.stroke();
      if (yMin < 0 && yMax > 0) {
        ctx.strokeStyle = theme.gridZero;
        ctx.beginPath();
        const zy = Math.round(mapY(0)) + 0.5;
        ctx.moveTo(left, zy);
        ctx.lineTo(right, zy);
        ctx.stroke();
      }
    }
    // Frame: a baseline only (quiet, like the video graphs)
    ctx.strokeStyle = theme.gridZero;
    ctx.beginPath();
    if (!showGrid) {
      ctx.moveTo(Math.round(left) + 0.5, PAD_TOP);
      ctx.lineTo(Math.round(left) + 0.5, Math.round(bottom) + 0.5);
    }
    ctx.moveTo(left, Math.round(bottom) + 0.5);
    ctx.lineTo(right, Math.round(bottom) + 0.5);
    ctx.stroke();

    // Curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, PAD_TOP - 2, plotW, mainH + 4);
    ctx.clip();
    for (const ser of s.series) this.drawSeries(ctx, ser, mapX, mapY, s.showMarkers, b);
    ctx.restore();

    // Y tick labels and title
    ctx.fillStyle = theme.axisText;
    ctx.font = F.tick;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const t of yTicks) {
      const py = mapY(t);
      if (py < PAD_TOP + Y_TITLE_CLEAR || py > bottom + 0.5) continue;
      ctx.fillText(formatTick(t, yStep), left - TICK_GAP, Math.round(py) + 0.5);
    }
    this.drawAxisTitle(ctx, s.y, EDGE, PAD_TOP + 4, "left", true);

    // Residuals
    let axisBottom = bottom;
    this.residualLayout = null;
    if (res) {
      const top = bottom + residualGap;
      this.residualLayout = { top, height: residualH, bound: resBound };
      const mapR = (r: number) => top + (0.5 - r / (2 * resBound)) * residualH;
      const zy = Math.round(mapR(0)) + 0.5;
      ctx.strokeStyle = theme.gridLine;
      ctx.beginPath();
      for (const t of [-resBound, resBound]) {
        const py = Math.round(mapR(t)) + 0.5;
        ctx.moveTo(left, py);
        ctx.lineTo(right, py);
      }
      ctx.stroke();
      ctx.strokeStyle = theme.gridZero;
      ctx.beginPath();
      ctx.moveTo(left, zy);
      ctx.lineTo(right, zy);
      ctx.stroke();
      ctx.save();
      ctx.beginPath();
      ctx.rect(left - 4, top - 4, plotW + 8, residualH + 8);
      ctx.clip();
      ctx.strokeStyle = theme.inkSoft;
      ctx.fillStyle = res.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < res.rs.length; i++) {
        const r = res.rs[i];
        if (r === null || r === undefined || !Number.isFinite(r)) continue;
        const px = Math.round(mapX(res.xs[i]!)) + 0.5;
        const py = mapR(r);
        if (Math.abs(py - zy) > 2.5) {
          ctx.moveTo(px, zy);
          ctx.lineTo(px, py + (py > zy ? -2.5 : 2.5));
        }
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < res.rs.length; i++) {
        const r = res.rs[i];
        if (r === null || r === undefined || !Number.isFinite(r)) continue;
        const px = mapX(res.xs[i]!);
        const py = mapR(r);
        ctx.moveTo(px + 2.5, py);
        ctx.arc(px, py, 2.5, 0, TAU);
      }
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = theme.axisText;
      ctx.font = F.tick;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const t of resTicks) ctx.fillText(formatTick(t, resBound), left - TICK_GAP, Math.round(mapR(t)) + 0.5);
      ctx.font = `400 10px ${theme.fontSans}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(`Residual, measured − predicted (${res.unit})`, left, top - 7);
      axisBottom = top + residualH;
    }

    // X ticks and title
    const tickRow = axisBottom + 7;
    const titleW = this.measureTitle(ctx, s.x);
    this.drawAxisTitle(ctx, s.x, right, tickRow + 9.5, "right", false);
    ctx.fillStyle = theme.axisText;
    ctx.font = F.tick;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const t of xTicks) {
      const px = mapX(t);
      const label = formatTick(t, xStep);
      const half = ctx.measureText(label).width / 2;
      if (px < left - 0.5 || px + half > right - titleW - 12) continue;
      ctx.fillText(label, Math.max(left + half - 4, px), tickRow);
    }

    // Event ticks
    if (s.events?.length) {
      ctx.strokeStyle = theme.inkSoft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const e of s.events) {
        const px = Math.round(mapX(e.t)) + 0.5;
        if (px < left || px > right) continue;
        ctx.moveTo(px, bottom - 5);
        ctx.lineTo(px, bottom);
      }
      ctx.stroke();
    }

    if (s.series.length > 1 && s.showLegend !== false) this.drawLegend(ctx, b, s.series);
  }

  private drawSeries(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeriesData,
    mapX: (x: number) => number,
    mapY: (y: number) => number,
    showMarkers: boolean | undefined,
    bounds: PlotLayout
  ): void {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (ser.style === "dots") {
      if (showMarkers === false) {
        ctx.restore();
        return;
      }
      ctx.fillStyle = ser.color;
      ctx.beginPath();
      for (let i = 0; i < ser.ys.length; i++) {
        const y = ser.ys[i];
        if (y === null || y === undefined || !Number.isFinite(y)) continue;
        const px = mapX(ser.xs[i]!);
        const py = mapY(y);
        ctx.moveTo(px + 2.25, py);
        ctx.arc(px, py, 2.25, 0, TAU);
      }
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.strokeStyle = ser.color;
    ctx.lineWidth = ser.width ?? 1.75;
    if (ser.style === "dashed") ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let pen = false;
    let lx = 0;
    let ly = 0;
    const last = ser.ys.length - 1;
    for (let i = 0; i <= last; i++) {
      const y = ser.ys[i];
      if (y === null || y === undefined || !Number.isFinite(y)) {
        pen = false;
        continue;
      }
      const px = mapX(ser.xs[i]!);
      const py = mapY(y);
      if (!pen) {
        ctx.moveTo(px, py);
        pen = true;
      } else if (Math.abs(px - lx) < 0.4 && Math.abs(py - ly) < 0.4 && i !== last) {
        continue;
      } else ctx.lineTo(px, py);
      lx = px;
      ly = py;
    }
    ctx.stroke();

    if (showMarkers === true) {
      ctx.setLineDash([]);
      ctx.fillStyle = ser.color;
      const right = bounds.left + bounds.width;
      const bottom = bounds.top + bounds.height;
      // Compute stride so dense 2400-sample curves stay fast and readable when zoomed out
      let visibleCount = 0;
      for (let i = 0; i <= last; i++) {
        const y = ser.ys[i];
        if (y === null || y === undefined || !Number.isFinite(y)) continue;
        const x = ser.xs[i]!;
        if (x >= bounds.xMin && x <= bounds.xMax && y >= bounds.yMin && y <= bounds.yMax) {
          visibleCount += 1;
        }
      }
      const step = visibleCount > 240 ? Math.ceil(visibleCount / 240) : 1;
      let visIdx = 0;
      ctx.beginPath();
      for (let i = 0; i <= last; i++) {
        const y = ser.ys[i];
        if (y === null || y === undefined || !Number.isFinite(y)) continue;
        const px = mapX(ser.xs[i]!);
        const py = mapY(y);
        if (px < bounds.left - 4 || px > right + 4 || py < bounds.top - 4 || py > bottom + 4) continue;
        if (visIdx % step === 0) {
          ctx.moveTo(px + 2.25, py);
          ctx.arc(px, py, 2.25, 0, TAU);
        }
        visIdx += 1;
      }
      ctx.fill();
    }
    ctx.restore();
  }

  private drawDynamic(s: PlotInput, b: PlotLayout): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const mapX = (x: number) => b.left + ((x - b.xMin) / (b.xMax - b.xMin)) * b.width;
    const mapY = (y: number) => b.top + (1 - (y - b.yMin) / (b.yMax - b.yMin)) * b.height;
    const bottom = this.residualLayout ? this.residualLayout.top + this.residualLayout.height : b.top + b.height;
    const timeAxis = s.series.every((ser) => ser.xs === ser.ts);

    // Playhead
    if (s.cursorT !== null) {
      if (timeAxis) {
        const px = Math.round(mapX(s.cursorT)) + 0.5;
        if (px >= b.left && px <= b.left + b.width) {
          ctx.strokeStyle = theme.ink;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px, b.top);
          ctx.lineTo(px, bottom);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      for (const ser of s.series) {
        const p = seriesAt(ser, s.cursorT);
        if (!p) continue;
        const px = mapX(p.x);
        const py = mapY(p.y);
        if (px < b.left - 2 || px > b.left + b.width + 2 || py < b.top - 2 || py > b.top + b.height + 2) continue;
        ctx.fillStyle = theme.plotBg;
        ctx.beginPath();
        ctx.arc(px, py, 5.5, 0, TAU);
        ctx.fill();
        ctx.fillStyle = ser.color;
        ctx.beginPath();
        ctx.arc(px, py, 3.75, 0, TAU);
        ctx.fill();
      }
    }

    // Inspector overlays (crosshair, axis value pills, pinned A/B, secant line, box zoom)
    if (s.inspectorOverlay) {
      drawInspectorOverlay(ctx, b, this.w, this.h, theme, s.inspectorOverlay, mapX, mapY, bottom);
    }

    // Hover readout
    if (!s.suppressBuiltInTooltip && s.hoverT !== null) {
      if (timeAxis) {
        const px = Math.round(mapX(s.hoverT)) + 0.5;
        if (px >= b.left && px <= b.left + b.width) {
          ctx.strokeStyle = theme.inkSoft;
          ctx.setLineDash([2, 3]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px, b.top);
          ctx.lineTo(px, b.top + b.height);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      this.drawTooltip(s, b, mapX, mapY);
    }
  }

  private drawTooltip(s: PlotInput, b: PlotLayout, mapX: (x: number) => number, mapY: (y: number) => number): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const F = this.f;
    const t = s.hoverT!;
    const rows: { color: string; sym: Sym | null; label: string; value: string; unit: string }[] = [];
    let anchor: { x: number; y: number } | null = null;
    for (const ser of s.series) {
      const p = seriesAt(ser, t, true);
      if (!p) continue;
      rows.push({ color: ser.color, sym: ser.sym ?? null, label: ser.label, value: formatValue(p.y), unit: s.y.unit });
      if (!anchor) anchor = { x: mapX(p.x), y: mapY(p.y) };
    }
    if (!rows.length || !anchor) return;
    const timeAxis = s.series.every((ser) => ser.xs === ser.ts);
    const first = s.series[0]!;
    const xp = seriesAt(first, t, true);
    const title = timeAxis ? `t = ${formatValue(xp?.x ?? t)} s` : `t = ${formatValue(t)} s  ·  ${s.x.sym?.base ?? "x"} = ${formatValue(xp?.x ?? 0)} ${s.x.unit}`;
    const padX = 9;
    const padY = 7;
    const lineH = 16;
    ctx.save();
    ctx.font = F.tipTitle;
    let wMax = ctx.measureText(title).width;
    let labelW = 0;
    let valueW = 0;
    for (const r of rows) {
      labelW = Math.max(labelW, r.sym ? this.symWidth(ctx, r.sym, F.tipMath, F.tipMathSub) : (ctx.font = F.tip, ctx.measureText(r.label).width));
      ctx.font = F.tip;
      valueW = Math.max(valueW, ctx.measureText(`${r.value} ${r.unit}`).width);
    }
    wMax = Math.max(wMax, 12 + labelW + 12 + valueW);
    const boxW = Math.ceil(wMax) + padX * 2;
    const boxH = padY * 2 + (rows.length + 1) * lineH - 2;
    const right = b.left + b.width;
    let bx = anchor.x + 14;
    let by = Math.min(anchor.y, b.top + 8);
    if (bx + boxW > right) bx = anchor.x - boxW - 14;
    bx = Math.round(Math.max(b.left + 2, Math.min(right - boxW, bx)));
    by = Math.round(Math.max(4, Math.min(this.h - boxH - 4, by)));
    ctx.shadowColor = theme.dark ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.14)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = theme.dark ? "#222225" : "#ffffff";
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.fillStyle = theme.hudBg;
    ctx.fill();
    ctx.strokeStyle = theme.hudBorder;
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.fillStyle = theme.hudText;
    ctx.font = F.tipTitle;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    let y = by + padY + 11;
    ctx.fillText(title, bx + padX, y);
    for (const r of rows) {
      y += lineH;
      ctx.fillStyle = r.color;
      ctx.beginPath();
      ctx.arc(bx + padX + 3, y - 4, 3, 0, TAU);
      ctx.fill();
      const lx = bx + padX + 12;
      if (r.sym) this.drawSym(ctx, r.sym, lx, y, F.tipMath, F.tipMathSub, theme.hudMuted);
      else {
        ctx.font = F.tip;
        ctx.fillStyle = theme.hudMuted;
        ctx.fillText(r.label, lx, y);
      }
      ctx.font = F.tip;
      ctx.fillStyle = theme.hudText;
      ctx.textAlign = "right";
      ctx.fillText(`${r.value} ${r.unit}`, bx + boxW - padX, y);
      ctx.textAlign = "left";
    }
    ctx.restore();
  }

  private symWidth(ctx: CanvasRenderingContext2D, sym: Sym, font: string, subFont: string): number {
    ctx.font = font;
    let w = ctx.measureText(sym.base).width;
    if (sym.sub) {
      ctx.font = subFont;
      w += ctx.measureText(sym.sub).width + 0.5;
    }
    return w;
  }

  private drawSym(ctx: CanvasRenderingContext2D, sym: Sym, x: number, baseline: number, font: string, subFont: string, color: string): number {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(sym.base, x, baseline);
    let w = ctx.measureText(sym.base).width;
    if (sym.sub) {
      ctx.font = subFont;
      ctx.fillText(sym.sub, x + w + 0.5, baseline + 3);
      w += ctx.measureText(sym.sub).width + 0.5;
    }
    return w;
  }

  private measureTitle(ctx: CanvasRenderingContext2D, a: PlotAxis): number {
    let w = 0;
    if (a.sym) w = this.symWidth(ctx, a.sym, this.f.math, this.f.mathSub);
    else if (a.title) {
      ctx.font = this.f.title;
      w = ctx.measureText(a.title).width;
    }
    ctx.font = this.f.unit;
    return w + (a.unit ? 6 + ctx.measureText(a.unit).width : 0);
  }

  private drawAxisTitle(ctx: CanvasRenderingContext2D, a: PlotAxis, x: number, baseline: number, align: "left" | "right", knockout: boolean): void {
    const theme = this.theme;
    const total = this.measureTitle(ctx, a);
    const x0 = align === "left" ? x : x - total;
    if (knockout) {
      ctx.fillStyle = theme.plotBg;
      ctx.fillRect(Math.floor(x0) - 3, Math.floor(baseline) - 12, Math.ceil(total) + 6, 18);
    }
    let w = 0;
    if (a.sym) w = this.drawSym(ctx, a.sym, x0, baseline, this.f.math, this.f.mathSub, theme.labelText);
    else if (a.title) {
      ctx.font = this.f.title;
      ctx.fillStyle = theme.labelText;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(a.title, x0, baseline);
      w = ctx.measureText(a.title).width;
    }
    if (a.unit) {
      ctx.font = this.f.unit;
      ctx.fillStyle = theme.axisText;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(a.unit, x0 + w + 6, baseline);
    }
  }

  private drawLegend(ctx: CanvasRenderingContext2D, b: PlotLayout, series: PlotSeriesData[]): void {
    const theme = this.theme;
    ctx.save();
    const y = b.top + 9;
    let cursor = b.left + b.width - 4;
    for (let i = series.length - 1; i >= 0; i--) {
      const ser = series[i]!;
      const w = ser.sym ? this.symWidth(ctx, ser.sym, this.f.math, this.f.mathSub) : ((ctx.font = this.f.legend), ctx.measureText(ser.label).width);
      const tx = cursor - w;
      ctx.fillStyle = theme.plotBg;
      ctx.fillRect(tx - 18, y - 9, w + 22, 18);
      if (ser.sym) this.drawSym(ctx, ser.sym, tx, y + 4, this.f.math, this.f.mathSub, theme.labelText);
      else {
        ctx.font = this.f.legend;
        ctx.fillStyle = theme.labelText;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(ser.label, tx, y);
      }
      // Key: a short line sample in the series' style
      ctx.strokeStyle = ser.color;
      ctx.fillStyle = ser.color;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      if (ser.style === "dots") {
        ctx.beginPath();
        ctx.arc(tx - 9, y, 3, 0, TAU);
        ctx.fill();
      } else {
        if (ser.style === "dashed") ctx.setLineDash([3, 2.5]);
        ctx.beginPath();
        ctx.moveTo(tx - 15, y);
        ctx.lineTo(tx - 5, y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      cursor = tx - 15 - 12;
    }
    ctx.restore();
  }
}
