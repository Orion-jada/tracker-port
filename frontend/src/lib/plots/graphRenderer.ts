import type { CurveFit, Fit, Sample } from "../adapter/types";
import type { MeasurementSeriesRole, PointDetail, SigmaXY } from "../measure/measurements";
import { formatWithSigma } from "../measure/uncertaintyFormat";
import { evaluateCurveFit, evaluateFit, formatMinus } from "../utils/format";
import {
  autoFitColor,
  autoFitLines,
  evaluateAutoFit,
  matchingAutoFits,
  straddlesBreak,
  type ObjectAutoFit,
} from "./autoFit";
import { readCanvasTheme, type CanvasTheme } from "../utils/palette";
import type { QuantityDef } from "./metrics";
import { drawInspectorOverlay, type InspectorCanvasOverlay } from "./overlayDraw";
import {
  canvasToDataX,
  canvasToDataY,
  cloneViewport,
  dataToCanvasX,
  dataToCanvasY,
  isValidViewport,
  type ViewportBounds,
} from "./viewport";

export type { InspectorCanvasOverlay } from "./overlayDraw";
export type { ViewportBounds } from "./viewport";

export interface PlotSeries {
  id: string;
  label: string;
  color: string;
  samples: Sample[];
  dashed?: boolean;
  /**
   * How the series is drawn. "data" (default): the existing look. "smoothed": the
   * measurement view's estimate, drawn as the emphasized curve; frames in `heldRaw` are
   * drawn hollow. "raw-overlay": raw values beneath a smoothed curve, faint and small.
   */
  role?: MeasurementSeriesRole;
  /** Frames whose value is a raw measurement kept because Rust withheld smoothing. */
  heldRaw?: ReadonlySet<number>;
  /** One-sigma uncertainty per frame. Absent frames have none and are never drawn as zero. */
  sigma?: ReadonlyMap<number, SigmaXY>;
  /** Connecting lines and bands never cross these frames: each starts a new segment. */
  breakBefore?: ReadonlySet<number>;
  /** Measurement-view values for the hover readout. */
  details?: ReadonlyMap<number, PointDetail>;
}

export interface GraphRenderState {
  quantity: QuantityDef;
  series: PlotSeries[];
  currentFrame: number;
  hoveredFrame: number | null;
  fit: Fit | null;
  curveFit?: CurveFit | null;
  /** Automatic fits, one per object, each drawn over its own points. */
  autoFits?: readonly ObjectAutoFit[] | null;
  fitRange: { first: number; last: number } | null;
  showResiduals: boolean;
  dragSelectX: { x0: number; x1: number } | null;
  pointerCanvas: { x: number; y: number } | null;
  /** In-plot legend for multi-series plots (default true). Pass false when the host shows its own key. */
  showLegend?: boolean;
  /**
   * Original measurements of the primary object. The fit curve, residuals, fit range and
   * time cursor always use these, never smoothed values. Defaults to `series[0].samples`.
   */
  baseSamples?: Sample[];
  /**
   * Original measurements by object (a series id without its ":raw" / ":smoothed" suffix).
   * When given, a hover readout's residual uses the hovered object's own measurements, and
   * shows none for an object not listed; without it, `baseSamples` is used.
   */
  originalByObject?: ReadonlyMap<string, readonly Sample[]>;
  /** Draw `sigma` as ±1σ error bars or a translucent band; null or absent hides it. */
  uncertainty?: "bars" | "band" | null;
  /** Segment boundaries (time plots): a quiet dashed vertical at each time. */
  boundaries?: readonly { frame: number; t_s: number }[];
  /** Candidate abrupt velocity changes (`tracks[].impact_frames`), inferred automatically. */
  impactMarkers?: readonly { frame: number; t_s: number; trackLabel?: string }[];
  /** Short note at the plot's lower left, e.g. "4 points kept raw (poor fit)". */
  caption?: string | null;
  /** Key for the measurement view's styles (raw, smoothed, kept raw, ±1σ). */
  styleKey?: readonly StyleKeyItem[] | null;
  /** Explicit coordinate bounds (used by the Graph Inspector); null/absent auto-fits data. */
  viewport?: ViewportBounds | null;
  /** Show gridlines (default true). */
  showGrid?: boolean;
  /** Show individual data point markers (default true). */
  showMarkers?: boolean;
  /** Suppress the built-in canvas hover tooltip when an external inspector readout is used. */
  suppressBuiltInTooltip?: boolean;
  /** Interactive inspector overlays (crosshair, box-zoom, pinned A/B, secant line). */
  inspectorOverlay?: InspectorCanvasOverlay | null;
}

/** Entries of the measurement view's style key. */
export type StyleKeyItem = "raw" | "smoothed" | "held" | "sigma";

export interface PlotBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export function niceTicks(min: number, max: number, maxTicks = 6): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  let lo = min;
  let hi = max;
  if (hi - lo < 1e-12) {
    const pad = Math.abs(lo) > 1e-6 ? Math.abs(lo) * 0.2 : 1;
    lo -= pad;
    hi += pad;
  }
  const range = hi - lo;
  const roughStep = range / Math.max(2, maxTicks - 1);
  const exp = Math.floor(Math.log10(roughStep));
  const pow10 = Math.pow(10, exp);
  const frac = roughStep / pow10;
  let niceFrac = 1;
  if (frac <= 1.15) niceFrac = 1;
  else if (frac <= 2.1) niceFrac = 2;
  else if (frac <= 2.8) niceFrac = 2.5;
  else if (frac <= 5.5) niceFrac = 5;
  else niceFrac = 10;
  const step = niceFrac * pow10;

  const first = Math.ceil(lo / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= hi + step * 1e-6 && ticks.length < 24; v += step) {
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return ticks;
}

/** Fixed-point tick label with just enough decimals for the step and a real minus sign. */
function fixedTick(v: number, step: number, maxDecimals: number): string {
  if (Math.abs(v) < Math.max(1e-12, step * 1e-9)) return "0";
  const safeStep = Math.max(step, 1e-12);
  let decimals = Math.max(0, Math.min(maxDecimals, Math.ceil(-Math.log10(safeStep) - 1e-9)));
  // Preserve fractional precision for 2.5x steps (e.g. 0.25 -> 2 decimals, not 0.3)
  const scaled = safeStep * Math.pow(10, decimals);
  if (decimals < maxDecimals && Math.abs(scaled - Math.round(scaled)) > 1e-3) {
    decimals += 1;
  }
  const s = v.toFixed(decimals);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

export function formatTick(v: number, step: number): string {
  if (Math.abs(v) < Math.max(1e-12, step * 1e-9)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1e5 || (abs > 0 && abs < 1e-4)) {
    const expV = Math.floor(Math.log10(abs));
    const expStep = Math.floor(Math.log10(Math.max(step, 1e-12)));
    const digits = Math.max(1, Math.min(5, expV - expStep + 1));
    return withMinus(v.toExponential(digits));
  }
  return fixedTick(v, step, 7);
}

/** Smallest 1 / 2 / 2.5 / 5 × 10ⁿ that is ≥ v (v > 0). */
function niceCeil(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const pow10 = Math.pow(10, Math.floor(Math.log10(v)));
  for (const f of [1, 2, 2.5, 5, 10]) {
    if (f * pow10 >= v * (1 - 1e-9)) return f * pow10;
  }
  return 10 * pow10;
}

/** The variable symbol at the end of a quantity label: "Position y" → "y", "Velocity vy" → "vy". */
export function quantitySymbol(label: string): string {
  const i = label.lastIndexOf(" ");
  return i >= 0 ? label.slice(i + 1) : label;
}

/** Splits component symbols into base + subscript: "vy" → ["v", "y"]; others unchanged. */
export function splitSymbol(sym: string): [string, string] {
  if (sym.length === 2 && /^[a-zA-Z][xy]$/.test(sym)) return [sym[0]!, sym[1]!];
  return [sym, ""];
}

function withMinus(s: string): string {
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

// ---------------------------------------------------------------------------
// Measurement view: shared by the live graph and the SVG / PNG export
// ---------------------------------------------------------------------------

/** Marks of the measurement view's roles and uncertainty (CSS px). */
export const MEASURE_STYLE = {
  /** Raw values beneath a smoothed curve: small, faint, no current-point emphasis. */
  overlayDotR: 2.2,
  overlayDotAlpha: 0.45,
  overlayLineWidth: 1,
  overlayLineAlpha: 0.25,
  /** The smoothed estimate: the emphasized curve with small dots. */
  smoothDotR: 2.5,
  smoothLineWidth: 1.75,
  smoothLineAlpha: 0.9,
  /** Segments that touch a kept raw value are drawn like ordinary data lines. */
  heldLineWidth: 1.25,
  heldLineAlpha: 0.45,
  /** Kept raw value (smoothing withheld): a hollow circle. */
  heldR: 3.5,
  heldStroke: 1.25,
  /** ±1σ error bars and band. */
  sigmaAlpha: 0.55,
  sigmaWidth: 1,
  capHalf: 2.5,
  bandAlpha: 0.16,
  /** Markers outside the fit / interval range are dimmed by this factor. */
  outsideAlpha: 0.35,
} as const;

/** Style key labels, in the order they are listed. */
export const STYLE_KEY_LABELS: Record<StyleKeyItem, string> = {
  raw: "Raw",
  smoothed: "Smoothed",
  held: "Kept raw",
  sigma: "±1σ",
};
const STYLE_KEY_ORDER: readonly StyleKeyItem[] = ["raw", "smoothed", "held", "sigma"];

/** Requested style key entries, de-duplicated, in a fixed reading order. */
export function styleKeyItems(items: readonly StyleKeyItem[] | null | undefined): StyleKeyItem[] {
  if (!items || items.length === 0) return [];
  return STYLE_KEY_ORDER.filter((k) => items.includes(k));
}

export function seriesRole(ser: PlotSeries): MeasurementSeriesRole {
  return ser.role ?? "data";
}

const ROLE_RANK: Record<MeasurementSeriesRole, number> = { "raw-overlay": 0, data: 1, smoothed: 2 };

/** Series in drawing order: raw overlays beneath, then data, then smoothed estimates on top. */
export function drawOrder(series: readonly PlotSeries[]): PlotSeries[] {
  return series
    .map((ser, i) => ({ ser, i }))
    .sort((a, b) => ROLE_RANK[seriesRole(a.ser)] - ROLE_RANK[seriesRole(b.ser)] || a.i - b.i)
    .map((e) => e.ser);
}

/** The plotted object a series belongs to: a raw overlay and its smoothed curve share one. */
export function seriesObjectKey(ser: PlotSeries): string {
  const role = seriesRole(ser);
  if (role === "raw-overlay") return ser.id.replace(/:raw$/, "");
  if (role === "smoothed") return ser.id.replace(/:smoothed$/, "");
  return ser.id;
}

/**
 * Series named in the legend: one entry per object. A raw overlay is left out when the
 * same object's estimate is also plotted (the style key explains the two looks).
 */
export function legendSeries(series: PlotSeries[]): PlotSeries[] {
  if (!series.some((s) => seriesRole(s) === "raw-overlay")) return series;
  return series.filter(
    (s) =>
      seriesRole(s) !== "raw-overlay" ||
      !series.some((o) => o !== s && seriesRole(o) !== "raw-overlay" && seriesObjectKey(o) === seriesObjectKey(s))
  );
}

/** Uncertainty drawing for a plot: trajectories always use bars (a band needs one y per x). */
export function uncertaintyMode(
  style: "bars" | "band" | null | undefined,
  timePlot: boolean
): "bars" | "band" | null {
  if (style !== "bars" && style !== "band") return null;
  return timePlot ? style : "bars";
}

/** One plottable point of a series, in data units. */
export interface SeriesPoint {
  frame: number;
  t: number;
  x: number;
  y: number;
  /** Starts a new connected segment: the first point, after a null sample, or a break frame. */
  segStart: boolean;
  /** One-sigma uncertainty of y, and of x on trajectories; null when there is none. */
  sy: number | null;
  sx: number | null;
  /** A raw value kept where smoothing was withheld (drawn hollow). */
  held: boolean;
}

interface PointCache {
  samples: Sample[];
  getX: QuantityDef["getX"];
  getY: QuantityDef["getY"];
  role: MeasurementSeriesRole;
  sigma: PlotSeries["sigma"];
  breakBefore: PlotSeries["breakBefore"];
  heldRaw: PlotSeries["heldRaw"];
  points: SeriesPoint[];
}

/** Per series object, so playback (only the current frame changes) reuses the points. */
const pointCache = new WeakMap<PlotSeries, PointCache>();

function positiveOrNull(v: number | null | undefined): number | null {
  return v !== null && v !== undefined && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * The finite points of a series for a quantity, with segment starts at null samples and
 * at `breakBefore` frames. Uncertainty is attached only where the series has a positive
 * value: a missing sigma stays null and is never drawn as zero.
 */
export function seriesPoints(ser: PlotSeries, q: QuantityDef): readonly SeriesPoint[] {
  const role = seriesRole(ser);
  const cached = pointCache.get(ser);
  if (
    cached &&
    cached.samples === ser.samples &&
    cached.getX === q.getX &&
    cached.getY === q.getY &&
    cached.role === role &&
    cached.sigma === ser.sigma &&
    cached.breakBefore === ser.breakBefore &&
    cached.heldRaw === ser.heldRaw
  ) {
    return cached.points;
  }
  const points: SeriesPoint[] = [];
  let open = false;
  for (const row of ser.samples) {
    const xv = q.getX(row);
    const yv = q.getY(row);
    if (xv === null || yv === null || !Number.isFinite(xv) || !Number.isFinite(yv)) {
      open = false;
      continue;
    }
    const sig = ser.sigma?.get(row.frame);
    points.push({
      frame: row.frame,
      t: row.t_s,
      x: xv,
      y: yv,
      segStart: !open || ser.breakBefore?.has(row.frame) === true,
      sy: positiveOrNull(sig?.y),
      sx: positiveOrNull(sig?.x),
      held: role !== "raw-overlay" && ser.heldRaw?.has(row.frame) === true,
    });
    open = true;
  }
  pointCache.set(ser, {
    samples: ser.samples,
    getX: q.getX,
    getY: q.getY,
    role,
    sigma: ser.sigma,
    breakBefore: ser.breakBefore,
    heldRaw: ser.heldRaw,
    points,
  });
  return points;
}

/**
 * Runs of connected points (two or more) whose every step passes `want`. Lines never
 * cross a segment start, so null samples and breaks always split a run.
 */
export function connectedRuns(
  points: readonly SeriesPoint[],
  want: (a: SeriesPoint, b: SeriesPoint) => boolean = () => true
): SeriesPoint[][] {
  const runs: SeriesPoint[][] = [];
  let cur: SeriesPoint[] | null = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (b.segStart || !want(a, b)) {
      cur = null;
      continue;
    }
    if (!cur) {
      cur = [a];
      runs.push(cur);
    }
    cur.push(b);
  }
  return runs;
}

/** Smoothed-curve steps between two filtered estimates (emphasized). */
export const smoothStep = (a: SeriesPoint, b: SeriesPoint): boolean => !a.held && !b.held;
/** Smoothed-curve steps that touch a kept raw value (drawn as an ordinary data line). */
export const heldStep = (a: SeriesPoint, b: SeriesPoint): boolean => a.held || b.held;

/**
 * Runs for a ±1σ band: consecutive points of one segment that all have a y uncertainty.
 * Single-point runs are returned too; they are drawn as an error bar instead.
 */
export function bandRuns(points: readonly SeriesPoint[]): SeriesPoint[][] {
  const cached = bandRunCache.get(points);
  if (cached) return cached;
  const runs: SeriesPoint[][] = [];
  let cur: SeriesPoint[] | null = null;
  for (const p of points) {
    if (p.sy === null) {
      cur = null;
      continue;
    }
    if (!cur || p.segStart) {
      cur = [];
      runs.push(cur);
    }
    cur.push(p);
  }
  bandRunCache.set(points, runs);
  return runs;
}

/** Band runs per (cached, immutable) point array, so playback redraws allocate nothing. */
const bandRunCache = new WeakMap<readonly SeriesPoint[], SeriesPoint[][]>();

/** Radius (px) a marker covers: shorter error bars hide under it, so their caps are left off. */
export function markerCover(role: MeasurementSeriesRole, held: boolean): number {
  if (held) return MEASURE_STYLE.heldR;
  if (role === "raw-overlay") return MEASURE_STYLE.overlayDotR;
  if (role === "smoothed") return MEASURE_STYLE.smoothDotR;
  return 5; // MARKER_R + MARKER_RING
}

/**
 * Where a segment boundary is drawn: halfway between the break frame and the sample
 * before it, so the line separates the two segments rather than crossing a point.
 */
export function boundaryTime(b: { t_s: number }, samples: readonly Sample[]): number {
  let prev: number | null = null;
  for (const r of samples) {
    if (r.t_s < b.t_s && (prev === null || r.t_s > prev)) prev = r.t_s;
  }
  return prev === null ? b.t_s : (prev + b.t_s) / 2;
}

/**
 * Whether any ±1σ mark shows beyond its marker (bars) or its curve (band): "visible";
 * "hidden" when every one is smaller than that; "none" when no frame has an uncertainty.
 */
export function sigmaVisibility(
  series: readonly PlotSeries[],
  q: QuantityDef,
  mode: "bars" | "band",
  timePlot: boolean,
  mapX: (x: number) => number,
  mapY: (y: number) => number
): "visible" | "hidden" | "none" {
  let any = false;
  const shows = (lo: number, hi: number, cover: number) => Math.abs(hi - lo) / 2 > cover + 0.5;
  for (const ser of series) {
    if (!ser.sigma) continue;
    const role = seriesRole(ser);
    const pts = seriesPoints(ser, q);
    if (mode === "band") {
      for (const run of bandRuns(pts)) {
        const cover = run.length >= 2 ? 1 : markerCover(role, run[0]!.held);
        for (const p of run) {
          any = true;
          if (shows(mapY(p.y + p.sy!), mapY(p.y - p.sy!), cover)) return "visible";
        }
      }
      continue;
    }
    for (const p of pts) {
      const cover = markerCover(role, p.held);
      if (p.sy !== null) {
        any = true;
        if (shows(mapY(p.y + p.sy), mapY(p.y - p.sy), cover)) return "visible";
      }
      if (!timePlot && p.sx !== null) {
        any = true;
        if (shows(mapX(p.x - p.sx), mapX(p.x + p.sx), cover)) return "visible";
      }
    }
  }
  return any ? "hidden" : "none";
}

/** The ±1σ key entry, honest about marks too small to see or missing altogether. */
export function sigmaKeyLabel(visibility: "visible" | "hidden" | "none"): string {
  if (visibility === "hidden") return "±1σ smaller than markers";
  if (visibility === "none") return "±1σ not available";
  return STYLE_KEY_LABELS.sigma;
}

/** Hover readout status in plain words. */
export function detailStatusText(d: PointDetail): string {
  if (d.kind === "position") return d.status === "missing" ? "No mark" : "Original mark";
  switch (d.status) {
    case "fit":
      return `${d.windowUsed}-point fit`;
    case "poor_fit":
      return "Smoothing withheld · poor fit";
    case "edge":
      return "Raw · segment edge";
    case "unverified":
      return "Raw · noise not verified";
    case "missing":
      return "No mark";
  }
}

/** "value ± σ" for readouts; never "± 0" (a missing sigma prints the value alone). */
function valueText(value: number | null, sigma: number | null): string {
  return formatWithSigma(value, sigma)?.text ?? "—";
}

const TAU = Math.PI * 2;
const SERIF = `"New York", ui-serif, Georgia, serif`;

interface GraphFonts {
  tick: string;
  unit: string;
  math: string;
  mathSub: string;
  legend: string;
  empty: string;
  residualTitle: string;
  tip: string;
  tipTitle: string;
  tipMath: string;
  tipMathSub: string;
  /** Boundary labels (--text-2xs) */
  small: string;
  caption: string;
}

function fontsFor(theme: CanvasTheme): GraphFonts {
  return {
    tick: `400 10.5px ${theme.fontSans}`,
    unit: `400 11px ${theme.fontSans}`,
    math: `italic 400 13px ${SERIF}`,
    mathSub: `italic 400 9.5px ${SERIF}`,
    legend: `400 11px ${theme.fontSans}`,
    empty: `400 12px ${theme.fontSans}`,
    residualTitle: `400 10px ${theme.fontSans}`,
    tip: `400 11px ${theme.fontSans}`,
    tipTitle: `600 11px ${theme.fontSans}`,
    tipMath: `italic 400 12px ${SERIF}`,
    tipMathSub: `italic 400 9px ${SERIF}`,
    small: `400 10px ${theme.fontSans}`,
    caption: `400 11px ${theme.fontSans}`,
  };
}

interface HitPoint {
  frame: number;
  cx: number;
  cy: number;
  xVal: number;
  yVal: number;
  label: string;
  color: string;
  series: PlotSeries;
  role: MeasurementSeriesRole;
  held: boolean;
}

/** A hover readout row: symbol or label, right-aligned value, unit; or a full-width status line. */
type TipRow =
  | { sym: string | null; label: string; value: string; unit: string; muted?: boolean }
  | { status: string; tone: "muted" | "warn" };

/** Room above the plot for the top tick label and the y title's cap height. */
const PAD_TOP = 12;
const PAD_RIGHT = 14;
const PAD_BOTTOM = 24;
/** Extra row under the x tick labels for the caption, so it never covers data. */
const CAPTION_ROW = 15;
const EDGE = 10;
const TICK_GAP = 7;
/** The y title heads the tick-label column, its x-height straddling the plot's top edge. */
const Y_TITLE_BASELINE = 4;
/** Y tick labels centered less than this below the plot top give way to the y title. */
const Y_TITLE_CLEAR = 15;
/** Closest spacing (px) allowed when refining y ticks for short plots. */
const MIN_TICK_SPACING = 16;
/** Closest spacing (px) allowed when refining x ticks for narrow plots. */
const MIN_X_TICK_SPACING = 56;
/** The x tick row starts this far below the plot, clear of the range bracket. */
const X_TICK_OFFSET = 7;
interface ResidualPoint {
  frame: number;
  t: number;
  r: number;
  color?: string;
}

/** Between the main plot and the residual strip: range bracket, then the strip's caption. */
const RESIDUAL_GAP = 24;
const MARKER_R = 3.5;
const MARKER_RING = 1.5;
const RESIDUAL_DOT = 2.5;

export class GraphRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private mainBounds: PlotBounds | null = null;
  private autoBounds: ViewportBounds | null = null;
  private hitPoints: HitPoint[] = [];
  private theme: CanvasTheme = readCanvasTheme();
  private fonts: GraphFonts = fontsFor(this.theme);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
  }

  resize(width: number, height: number): void {
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.cssWidth = Math.max(1, Math.floor(width));
    this.cssHeight = Math.max(1, Math.floor(height));
    const bw = Math.round(this.cssWidth * this.dpr);
    const bh = Math.round(this.cssHeight * this.dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
  }

  getMainBounds(): PlotBounds | null {
    return this.mainBounds;
  }

  getAutoBounds(): ViewportBounds | null {
    return this.autoBounds ? cloneViewport(this.autoBounds) : null;
  }

  canvasXToDataX(cx: number): number | null {
    const b = this.mainBounds;
    if (!b || b.width <= 0) return null;
    return canvasToDataX(cx, b, b);
  }

  canvasYToDataY(cy: number): number | null {
    const b = this.mainBounds;
    if (!b || b.height <= 0) return null;
    return canvasToDataY(cy, b, b);
  }

  dataToCanvas(x: number, y: number): { x: number; y: number } | null {
    const b = this.mainBounds;
    if (!b || b.width <= 0 || b.height <= 0) return null;
    return {
      x: dataToCanvasX(x, b, b),
      y: dataToCanvasY(y, b, b),
    };
  }

  findNearestFrame(cx: number, cy: number, maxRadius = 22): number | null {
    let best: { frame: number; d: number } | null = null;
    for (const pt of this.hitPoints) {
      const d = Math.hypot(cx - pt.cx, cy - pt.cy);
      if (d <= maxRadius && (!best || d < best.d)) {
        best = { frame: pt.frame, d };
      }
    }
    return best ? best.frame : null;
  }

  render(s: GraphRenderState): void {
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;
    if (w <= 0 || h <= 0) return;

    const theme = readCanvasTheme();
    if (theme !== this.theme) {
      this.theme = theme;
      this.fonts = fontsFor(theme);
    }
    const fonts = this.fonts;
    this.hitPoints = [];

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    ctx.fillStyle = theme.plotBg;
    ctx.fillRect(0, 0, w, h);

    // Data extent across all series
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    let validCount = 0;

    for (const ser of s.series) {
      for (const row of ser.samples) {
        const xv = s.quantity.getX(row);
        const yv = s.quantity.getY(row);
        if (xv !== null && Number.isFinite(xv)) {
          if (xv < xMin) xMin = xv;
          if (xv > xMax) xMax = xv;
        }
        if (xv !== null && yv !== null && Number.isFinite(xv) && Number.isFinite(yv)) {
          if (yv < yMin) yMin = yv;
          if (yv > yMax) yMax = yv;
          validCount += 1;
        }
      }
    }

    if (validCount === 0) {
      this.mainBounds = null;
      this.autoBounds = null;
      ctx.fillStyle = theme.labelText;
      ctx.font = fonts.empty;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const msg = s.quantity.requiresMass
        ? "Give each object a mass (kg) in Objects to plot this quantity."
        : "No measurements available for this quantity yet.";
      ctx.fillText(msg, w / 2, h / 2);
      ctx.restore();
      return;
    }

    // ±1σ extents join the range when shown, so bars and bands are never clipped
    const timePlot = s.quantity.id !== "y_x";
    const sigmaMode = uncertaintyMode(s.uncertainty, timePlot);
    if (sigmaMode) {
      for (const ser of s.series) {
        if (!ser.sigma) continue;
        for (const p of seriesPoints(ser, s.quantity)) {
          if (p.sy !== null) {
            if (p.y - p.sy < yMin) yMin = p.y - p.sy;
            if (p.y + p.sy > yMax) yMax = p.y + p.sy;
          }
          if (!timePlot && p.sx !== null) {
            if (p.x - p.sx < xMin) xMin = p.x - p.sx;
            if (p.x + p.sx > xMax) xMax = p.x + p.sx;
          }
        }
      }
    }

    if (xMax - xMin < 1e-9) {
      xMin -= 0.5;
      xMax += 0.5;
    } else {
      const xPad = (xMax - xMin) * 0.04;
      xMin -= xPad;
      xMax += xPad;
    }

    if (yMax - yMin < 1e-9) {
      const pad = Math.abs(yMin) > 1e-4 ? Math.abs(yMin) * 0.2 : 1;
      yMin -= pad;
      yMax += pad;
    } else {
      const yPad = (yMax - yMin) * 0.1;
      yMin -= yPad;
      yMax += yPad;
    }

    const activeCurveFit =
      s.curveFit && s.quantity.fitTarget !== null && s.curveFit.target === s.quantity.fitTarget
        ? s.curveFit
        : null;
    const legacyFit =
      !activeCurveFit && s.fit !== null && s.quantity.fitAxis !== null && s.fit.axis === s.quantity.fitAxis
        ? s.fit
        : null;
    const autoFits = matchingAutoFits(
      s.autoFits,
      s.quantity.fitTarget,
      new Set(s.series.map(seriesObjectKey))
    );
    const oneCurve = activeCurveFit !== null || legacyFit !== null;
    const fitMatches = oneCurve || autoFits.length > 0;
    const autoInk = (key: string): string =>
      autoFitColor(
        s.series.find((x) => seriesObjectKey(x) === key)?.color ?? theme.ink,
        theme.ink,
        autoFits.length === 1 && legendSeries(s.series).length === 1
      );
    const evalFit = (t: number): number =>
      activeCurveFit ? evaluateCurveFit(activeCurveFit, t) : evaluateFit(legacyFit!, t);
    const fitRms = Math.max(
      activeCurveFit ? activeCurveFit.rms : (legacyFit?.rms_m ?? 0),
      ...autoFits.map((a) => a.fit.rms)
    );
    const fitUnit = activeCurveFit?.unit ?? autoFits[0]?.fit.unit ?? "m";
    const canShowResiduals = s.showResiduals && fitMatches && h >= 180;
    // Fit, residuals, range and cursor always use the original measurements
    const primarySamples = s.baseSamples ?? s.series[0]?.samples ?? [];

    // Vertical layout first; the left pad depends on the widest y tick label
    const residualGap = canShowResiduals ? RESIDUAL_GAP : 0;
    const captionRow = s.caption && h >= 140 ? CAPTION_ROW : 0;
    const padBottom = PAD_BOTTOM + captionRow;
    const residualH = canShowResiduals ? Math.max(46, Math.round((h - PAD_TOP - padBottom) * 0.24)) : 0;
    const mainH = Math.max(40, h - PAD_TOP - padBottom - residualH - residualGap);

    // Headroom for the measurement key: when data in the key's corner would run under it,
    // the y range grows just enough for that data to clear the key (no change otherwise).
    const keyItemsUp = styleKeyItems(s.styleKey);
    const customViewport = isValidViewport(s.viewport) ? s.viewport : null;
    if (keyItemsUp.length > 0) {
      ctx.font = fonts.legend;
      const legendUp = legendSeries(s.series).length > 1 && s.showLegend !== false;
      const estLeft = 40;
      const estW = Math.max(40, w - estLeft - PAD_RIGHT);
      const labels = keyItemsUp.map((k) => (k === "sigma" ? sigmaKeyLabel("hidden") : STYLE_KEY_LABELS[k]));
      const layout = this.styleKeyLayout(ctx, labels, estW - 8);
      const keyLeftPx = estLeft + estW - 4 - Math.max(...layout.rowWidths) - 6;
      const keyBottomPx = (legendUp ? 27 : 10) + (layout.rows.length - 1) * 16 + 8;
      const k = (keyBottomPx + 9) / mainH;
      if (k < 0.6) {
        const xAt = (px: number) => xMin + ((px - estLeft) / estW) * (xMax - xMin);
        const xFrom = xAt(keyLeftPx);
        let peak = -Infinity;
        for (const ser of s.series) {
          const withSigma = sigmaMode !== null && !!ser.sigma;
          for (const p of seriesPoints(ser, s.quantity)) {
            const xr = !timePlot && withSigma && p.sx !== null ? p.x + p.sx : p.x;
            if (xr < xFrom) continue;
            const top = withSigma && p.sy !== null ? p.y + p.sy : p.y;
            if (top > peak) peak = top;
          }
        }
        if (Number.isFinite(peak)) {
          const needed = (peak - k * yMin) / (1 - k);
          if (needed > yMax) yMax = needed;
        }
      }
    }

    // Store auto-fitted bounds before applying any explicit inspector viewport
    this.autoBounds = { xMin, xMax, yMin, yMax };
    if (customViewport) {
      xMin = customViewport.xMin;
      xMax = customViewport.xMax;
      yMin = customViewport.yMin;
      yMax = customViewport.yMax;
    }

    // Y ticks. The y title heads the tick column, so labels right under it are skipped; short
    // plots ask for a finer step until at least three labels remain (spacing permitting).
    const tickPy = (v: number) => PAD_TOP + (1 - (v - yMin) / (yMax - yMin)) * mainH;
    const labeledCount = (ticks: number[]) =>
      ticks.filter((t) => tickPy(t) >= PAD_TOP + Y_TITLE_CLEAR && tickPy(t) <= PAD_TOP + mainH + 0.5).length;
    const tickSpacing = (ticks: number[]) =>
      ticks.length >= 2 ? Math.abs(tickPy(ticks[1]!) - tickPy(ticks[0]!)) : Infinity;
    const minLabeled = mainH >= 64 ? 3 : 2;
    const yTickTarget = Math.max(3, Math.floor(mainH / 40));
    let yTicks = niceTicks(yMin, yMax, yTickTarget);
    for (let extra = 1; labeledCount(yTicks) < minLabeled && extra <= 4; extra++) {
      const finer = niceTicks(yMin, yMax, yTickTarget + extra);
      if (yTicks.length >= 2 && tickSpacing(finer) < MIN_TICK_SPACING) break;
      yTicks = finer;
    }
    const yStep = yTicks.length >= 2 ? Math.abs(yTicks[1]! - yTicks[0]!) : 1;

    // Residuals (computed up front so their labels can share the left gutter)
    const residuals: ResidualPoint[] = [];
    let resBound = 0;
    let resTicks: number[] = [];
    if (canShowResiduals && fitMatches) {
      let maxAbs = 0;
      const collect = (
        rows: readonly Sample[],
        predict: (row: Sample) => number | null,
        color?: string
      ) => {
        for (const row of rows) {
          if (s.fitRange && (row.frame < s.fitRange.first || row.frame > s.fitRange.last)) continue;
          const y = s.quantity.getY(row);
          if (y === null || !Number.isFinite(y)) continue;
          const predicted = predict(row);
          if (predicted === null) continue;
          const r = y - predicted;
          residuals.push({ frame: row.frame, t: row.t_s, r, color });
          if (Math.abs(r) > maxAbs) maxAbs = Math.abs(r);
        }
      };
      if (oneCurve) collect(primarySamples, (row) => evalFit(row.t_s));
      for (const { key, fit } of autoFits) {
        collect(
          s.originalByObject?.get(key) ?? primarySamples,
          (row) => (straddlesBreak(fit, row.frame) ? null : evaluateAutoFit(fit, row.t_s)),
          autoFits.length > 1 ? autoInk(key) : undefined
        );
      }
      // A nice symmetric bound (e.g. ±0.005) with a little headroom, never tighter than 2 × RMS
      resBound = niceCeil(Math.max(maxAbs * 1.08, fitRms * 2, 1e-6));
      resTicks = niceTicks(-resBound, resBound, 3);
    }
    // Plain decimals for residual ticks: never exponent notation, never a "+" sign
    const resLabel = (v: number) => fixedTick(v, resBound, 6);

    ctx.font = fonts.tick;
    let gutter = 0;
    for (const yt of yTicks) {
      const tw = ctx.measureText(formatTick(yt, yStep)).width;
      if (tw > gutter) gutter = tw;
    }
    for (const rt of resTicks) {
      const tw = ctx.measureText(resLabel(rt)).width;
      if (tw > gutter) gutter = tw;
    }
    const padLeft = Math.max(30, Math.ceil(gutter) + EDGE + TICK_GAP);
    const plotW = Math.max(40, w - padLeft - PAD_RIGHT);

    const bounds: PlotBounds = {
      left: padLeft,
      top: PAD_TOP,
      width: plotW,
      height: mainH,
      xMin,
      xMax,
      yMin,
      yMax,
    };
    this.mainBounds = bounds;
    const right = bounds.left + bounds.width;
    const bottom = bounds.top + bounds.height;

    const mapX = (x: number) => bounds.left + ((x - xMin) / (xMax - xMin)) * bounds.width;
    const mapY = (y: number) => bounds.top + (1 - (y - yMin) / (yMax - yMin)) * bounds.height;

    // X ticks about every 80 px; narrow plots ask for a finer step (spacing permitting) until
    // at least three labels clear the x title at the bottom right.
    const xSym = quantitySymbol(s.quantity.xLabel);
    const xTitleW = this.measureAxisTitle(ctx, xSym, s.quantity.xUnit);
    const xTitleLeft = right - xTitleW;
    ctx.font = fonts.tick;
    const stepOf = (ticks: number[]) => (ticks.length >= 2 ? Math.abs(ticks[1]! - ticks[0]!) : 1);
    const xLabelFits = (v: number, step: number) => {
      const px = mapX(v);
      const half = ctx.measureText(formatTick(v, step)).width / 2;
      return px >= bounds.left - 0.5 && px + half <= xTitleLeft - 12;
    };
    const xLabeledCount = (ticks: number[]) => ticks.filter((t) => xLabelFits(t, stepOf(ticks))).length;
    const xTickTarget = Math.max(4, Math.floor(plotW / 80));
    let xTicks = niceTicks(xMin, xMax, xTickTarget);
    for (let extra = 1; xLabeledCount(xTicks) < 3 && extra <= 3; extra++) {
      const finer = niceTicks(xMin, xMax, xTickTarget + extra);
      if (finer.length >= 2 && (stepOf(finer) / (xMax - xMin)) * plotW < MIN_X_TICK_SPACING) break;
      xTicks = finer;
    }
    const xStep = stepOf(xTicks);

    const showGrid = s.showGrid !== false;
    const showMarkers = s.showMarkers !== false;

    // 1. Hairline grid; zero lines stronger
    ctx.lineWidth = 1;
    if (showGrid) {
      ctx.strokeStyle = theme.gridLine;
      ctx.beginPath();
      for (const xt of xTicks) {
        if (Math.abs(xt) < 1e-12) continue;
        const px = Math.round(mapX(xt)) + 0.5;
        if (px < bounds.left || px > right) continue;
        ctx.moveTo(px, bounds.top);
        ctx.lineTo(px, bottom);
      }
      for (const yt of yTicks) {
        if (Math.abs(yt) < 1e-12) continue;
        const py = Math.round(mapY(yt)) + 0.5;
        if (py < bounds.top || py > bottom) continue;
        ctx.moveTo(bounds.left, py);
        ctx.lineTo(right, py);
      }
      ctx.stroke();
      ctx.strokeStyle = theme.gridZero;
      ctx.beginPath();
      if (xMin <= 0 && xMax >= 0) {
        const px = Math.round(mapX(0)) + 0.5;
        ctx.moveTo(px, bounds.top);
        ctx.lineTo(px, bottom);
      }
      if (yMin <= 0 && yMax >= 0) {
        const py = Math.round(mapY(0)) + 0.5;
        ctx.moveTo(bounds.left, py);
        ctx.lineTo(right, py);
      }
      ctx.stroke();
    } else {
      // Quiet axis frame when gridlines are hidden
      ctx.strokeStyle = theme.gridZero;
      ctx.beginPath();
      ctx.moveTo(Math.round(bounds.left) + 0.5, bounds.top);
      ctx.lineTo(Math.round(bounds.left) + 0.5, Math.round(bottom) + 0.5);
      ctx.lineTo(right, Math.round(bottom) + 0.5);
      ctx.stroke();
    }

    // 2. Y title, unrotated, heading the tick column ("y  m"); right-aligned with the tick
    //    labels, or from the left edge when it is wider than the gutter.
    const ySym = quantitySymbol(s.quantity.yLabel);
    const yTitleW = this.measureAxisTitle(ctx, ySym, s.quantity.yUnit);
    const yTitleX = Math.max(EDGE, bounds.left - TICK_GAP - yTitleW);
    this.drawAxisTitle(ctx, ySym, s.quantity.yUnit, yTitleX, bounds.top + Y_TITLE_BASELINE, "left", true);

    // 3. Fit / interval range: a quiet bracket just under the plot. Interval mode adds a
    //    barely-there wash; curve-fit mode leaves the plot clear for the fit curve.
    if (s.fitRange && timePlot) {
      let firstT: number | null = null;
      let lastT: number | null = null;
      for (const r of primarySamples) {
        if (firstT === null && r.frame >= s.fitRange.first) firstT = r.t_s;
        if (r.frame <= s.fitRange.last) lastT = r.t_s;
      }
      if (firstT !== null && lastT !== null) {
        const rx0 = Math.max(bounds.left, mapX(firstT));
        const rx1 = Math.min(right, mapX(lastT));
        if (rx1 > rx0) {
          if (!fitMatches) {
            ctx.globalAlpha = 0.035;
            ctx.fillStyle = theme.ink;
            ctx.fillRect(rx0, bounds.top, rx1 - rx0, bounds.height);
            ctx.globalAlpha = 1;
          }
          this.drawRangeBracket(ctx, rx0, rx1, bottom);
        }
      }
    }

    // 4. Live drag selection
    if (s.dragSelectX) {
      const dx0 = Math.max(bounds.left, Math.min(s.dragSelectX.x0, s.dragSelectX.x1));
      const dx1 = Math.min(right, Math.max(s.dragSelectX.x0, s.dragSelectX.x1));
      if (dx1 > dx0) {
        ctx.fillStyle = theme.ink;
        ctx.globalAlpha = 0.08;
        ctx.fillRect(dx0, bounds.top, dx1 - dx0, bounds.height);
        ctx.globalAlpha = 0.4;
        ctx.fillRect(Math.round(dx0), bounds.top, 1, bounds.height);
        ctx.fillRect(Math.round(dx1) - 1, bounds.top, 1, bounds.height);
        ctx.globalAlpha = 1;
      }
    }

    // 5. Current-frame cursor (time plots)
    if (timePlot) {
      let curT: number | null = null;
      for (const r of primarySamples) {
        if (r.frame === s.currentFrame) {
          curT = r.t_s;
          break;
        }
      }
      if (curT !== null) {
        const cx = Math.round(mapX(curT)) + 0.5;
        if (cx >= bounds.left && cx <= right) {
          ctx.strokeStyle = theme.ink;
          ctx.globalAlpha = 0.3;
          ctx.beginPath();
          ctx.moveTo(cx, bounds.top);
          ctx.lineTo(cx, bottom);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }

    // 5b. Segment boundaries: quiet dashed verticals between segments (time plots); their
    //     labels are added after the legend and key so they can stay clear of them
    const boundaryXs =
      timePlot && s.boundaries && s.boundaries.length > 0
        ? this.drawBoundaries(ctx, bounds, s.boundaries, primarySamples, mapX)
        : [];

    // 5c. Potential impact markers (`tracks[].impact_frames`): subtle amber dashed verticals
    const impactXs =
      timePlot && s.impactMarkers && s.impactMarkers.length > 0
        ? this.drawImpactMarkers(ctx, bounds, s.impactMarkers, mapX)
        : [];

    // 6. Data, fit, markers (clipped a little outside the plot so edge markers stay whole)
    ctx.save();
    ctx.beginPath();
    ctx.rect(bounds.left - 6, bounds.top - 6, bounds.width + 12, bounds.height + 12);
    ctx.clip();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Raw overlays beneath, then data, then smoothed estimates on top
    const ordered = drawOrder(s.series);

    // ±1σ bands beneath their series
    if (sigmaMode === "band") {
      for (const ser of ordered) {
        if (ser.sigma) this.drawSigmaBand(ctx, ser, seriesPoints(ser, s.quantity), mapX, mapY);
      }
    }

    // Connecting lines (break on null gaps and at segment boundaries)
    for (const ser of ordered) {
      const role = seriesRole(ser);
      const pts = seriesPoints(ser, s.quantity);
      if (role === "smoothed") {
        this.drawSmoothedLine(ctx, ser, pts, mapX, mapY);
        continue;
      }
      ctx.strokeStyle = ser.color;
      ctx.lineWidth = role === "raw-overlay" ? MEASURE_STYLE.overlayLineWidth : 1.25;
      ctx.globalAlpha = role === "raw-overlay" ? MEASURE_STYLE.overlayLineAlpha : 0.45;
      if (ser.dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (const p of pts) {
        const px = mapX(p.x);
        const py = mapY(p.y);
        if (p.segStart) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;

    // ±1σ error bars, under the fit curve and the markers
    if (sigmaMode === "bars") {
      for (const ser of ordered) {
        if (ser.sigma) this.drawSigmaBars(ctx, ser, seriesPoints(ser, s.quantity), timePlot, mapX, mapY);
      }
    }

    // Fit curve over the fit range (clipped to visible x range when zoomed for smooth curves)
    if (oneCurve) {
      let t0: number | null = null;
      let t1 = 0;
      for (const r of primarySamples) {
        const inRange = !s.fitRange || (r.frame >= s.fitRange.first && r.frame <= s.fitRange.last);
        if (!inRange || s.quantity.getY(r) === null) continue;
        if (t0 === null) t0 = r.t_s;
        t1 = r.t_s;
      }
      if (t0 !== null && t1 > t0) {
        const visT0 = Math.max(t0, xMin);
        const visT1 = Math.min(t1, xMax);
        if (visT1 > visT0) {
          const steps = activeCurveFit?.model === "Sinusoidal" ? 240 : 120;
          ctx.strokeStyle = theme.ink;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const t = visT0 + ((visT1 - visT0) * i) / steps;
            const px = mapX(t);
            const py = mapY(evalFit(t));
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }
    }

    // Markers; current and hovered are drawn last, on top
    const range = s.fitRange;
    for (const ser of ordered) {
      const role = seriesRole(ser);
      const pts = seriesPoints(ser, s.quantity);
      for (const p of pts) {
        const px = mapX(p.x);
        const py = mapY(p.y);
        const hp: HitPoint = {
          frame: p.frame,
          cx: px,
          cy: py,
          xVal: p.x,
          yVal: p.y,
          label: ser.label,
          color: ser.color,
          series: ser,
          role,
          held: p.held,
        };
        this.hitPoints.push(hp);

        if (!showMarkers) continue;
        // Raw overlays and smoothed estimates are drawn in batches below
        if (role !== "data") continue;
        if (p.frame === s.currentFrame || p.frame === s.hoveredFrame) continue;
        const outside = range !== null && (p.frame < range.first || p.frame > range.last);
        ctx.globalAlpha = outside ? 0.35 : 1;
        if (p.held) {
          this.drawHollow(ctx, px, py, ser.color, MEASURE_STYLE.heldR);
          continue;
        }
        ctx.fillStyle = theme.plotBg;
        ctx.beginPath();
        ctx.arc(px, py, MARKER_R + MARKER_RING, 0, TAU);
        ctx.fill();
        ctx.fillStyle = ser.color;
        ctx.beginPath();
        ctx.arc(px, py, MARKER_R, 0, TAU);
        ctx.fill();
      }
      if (showMarkers) {
        if (role === "raw-overlay") {
          this.drawOverlayDots(ctx, ser, pts, range, mapX, mapY);
        } else if (role === "smoothed") {
          this.drawSmoothedDots(ctx, ser, pts, range, s.currentFrame, s.hoveredFrame, mapX, mapY);
        }
      }
    }
    ctx.globalAlpha = 1;

    // Automatic fits sit above the markers, which would hide a line through dense points
    for (const { key, fit } of autoFits) {
      const { curves, steps } = autoFitLines(fit, xMin, xMax);
      const trace = (points: readonly { x: number; y: number }[]) => {
        ctx.beginPath();
        points.forEach((p, i) => (i === 0 ? ctx.moveTo(mapX(p.x), mapY(p.y)) : ctx.lineTo(mapX(p.x), mapY(p.y))));
        ctx.stroke();
      };
      const ink = autoInk(key);
      ctx.save();
      ctx.lineJoin = "round";
      ctx.strokeStyle = theme.plotBg;
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 3.5;
      curves.forEach(trace);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2;
      curves.forEach(trace);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      steps.forEach(trace);
      ctx.restore();
    }

    // Hovered points (every series) as open rings; raw overlays get a small, faint one
    if (s.hoveredFrame !== null && s.hoveredFrame !== s.currentFrame) {
      for (const pt of this.hitPoints) {
        if (pt.frame !== s.hoveredFrame) continue;
        if (pt.role === "raw-overlay") {
          ctx.globalAlpha = 0.7;
          ctx.strokeStyle = pt.color;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(pt.cx, pt.cy, 3.5, 0, TAU);
          ctx.stroke();
          ctx.globalAlpha = 1;
          continue;
        }
        ctx.fillStyle = theme.plotBg;
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 4.5 + 1.5, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = pt.color;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 4.5, 0, TAU);
        ctx.stroke();
      }
    }
    // Current points (every series but raw overlays): larger dot with a ring. A kept raw
    // value stays hollow inside the ring.
    for (const pt of this.hitPoints) {
      if (pt.frame !== s.currentFrame || pt.role === "raw-overlay") continue;
      ctx.fillStyle = theme.plotBg;
      ctx.beginPath();
      ctx.arc(pt.cx, pt.cy, 9.25, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = pt.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(pt.cx, pt.cy, 8.25, 0, TAU);
      ctx.stroke();
      if (pt.held) {
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 4.25, 0, TAU);
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.cx, pt.cy, 5, 0, TAU);
      ctx.fill();
    }
    ctx.restore(); // end plot clip

    // 7. Y tick labels (those under the y title give way to it)
    ctx.fillStyle = theme.axisText;
    ctx.font = fonts.tick;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const yt of yTicks) {
      const py = mapY(yt);
      if (py < bounds.top + Y_TITLE_CLEAR || py > bottom + 0.5) continue;
      ctx.fillText(formatTick(yt, yStep), bounds.left - TICK_GAP, Math.round(py) + 0.5);
    }

    // 8. Residuals
    const xAxisBottomY = canShowResiduals ? bottom + residualGap + residualH : bottom;
    if (canShowResiduals) {
      this.drawResiduals(ctx, {
        left: bounds.left,
        top: bottom + residualGap,
        width: bounds.width,
        height: residualH,
        xMin,
        xMax,
        residuals,
        bound: resBound,
        ticks: resTicks,
        formatLabel: resLabel,
        currentFrame: s.currentFrame,
        unit: fitUnit,
      });
    }

    // 9. X title at the bottom right, on the tick row; ticks that would collide are skipped
    const tickRowY = xAxisBottomY + X_TICK_OFFSET;
    const titleBaseline = tickRowY + 9.5;
    this.drawAxisTitle(ctx, xSym, s.quantity.xUnit, right, titleBaseline, "right");

    ctx.fillStyle = theme.axisText;
    ctx.font = fonts.tick;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const xt of xTicks) {
      if (!xLabelFits(xt, xStep)) continue;
      const label = formatTick(xt, xStep);
      const half = ctx.measureText(label).width / 2;
      ctx.fillText(label, Math.max(bounds.left + half - 4, mapX(xt)), tickRowY);
    }

    // Caption on its own row under the tick labels: it never covers data
    if (s.caption && captionRow > 0) {
      this.drawCaption(ctx, bounds.left - 2, right, h - captionRow / 2 - 3, s.caption);
    }

    // 10. Legend for multi-series comparisons (the host may show its own key instead): one
    //     entry per object, so a raw overlay and its smoothed curve share one
    const legend = legendSeries(s.series);
    const legendShown = legend.length > 1 && s.showLegend !== false;
    /** Top-right area taken by the legend and key: [left, bottom] */
    let keyArea: [number, number] | null = null;
    if (legendShown) {
      keyArea = [this.drawLegend(ctx, bounds, legend), bounds.top + 17];
    }

    // 10b. Style key for the measurement view, stacked under the legend when both show
    const keyItems = styleKeyItems(s.styleKey);
    if (keyItems.length > 0) {
      const keyMode = sigmaMode ?? "bars";
      const sigmaLabel = keyItems.includes("sigma")
        ? sigmaKeyLabel(sigmaVisibility(s.series, s.quantity, keyMode, timePlot, mapX, mapY))
        : STYLE_KEY_LABELS.sigma;
      const key = this.drawStyleKey(ctx, bounds, keyItems, keyMode, sigmaLabel, bounds.top + (legendShown ? 27 : 10));
      keyArea = [Math.min(keyArea?.[0] ?? Infinity, key[0]), key[1]];
    }

    // 10c. Boundary & impact labels, skipping any that would run under the legend or key
    if (boundaryXs.length > 0) this.drawBoundaryLabels(ctx, bounds, boundaryXs, keyArea);
    if (impactXs.length > 0) this.drawImpactLabels(ctx, bounds, impactXs, keyArea, boundaryXs);

    // 10d. Inspector overlays (crosshair, axis pills, pinned points, secant line, box zoom)
    if (s.inspectorOverlay) {
      drawInspectorOverlay(ctx, bounds, w, h, theme, s.inspectorOverlay, mapX, mapY, xAxisBottomY);
    }

    // 11. Hover readout. Without measurement details: the first series at that frame, as
    //     always. With details: the point nearest the pointer (one entry per object, since
    //     a raw overlay and its smoothed curve carry the same details).
    if (!s.suppressBuiltInTooltip && s.hoveredFrame !== null && !s.dragSelectX) {
      const pt = this.tooltipPoint(s.hoveredFrame, s.pointerCanvas);
      if (pt) {
        const detail = pt.series.details?.get(pt.frame);
        if (detail) {
          this.drawDetailTooltip(ctx, bounds, pt, detail, s, legend.length > 1, primarySamples);
        } else {
          this.drawTooltip(ctx, bounds, pt, s);
        }
      }
    }

    ctx.restore();
  }

  private tooltipPoint(frame: number, pointer: { x: number; y: number } | null): HitPoint | null {
    let first: HitPoint | null = null;
    let best: HitPoint | null = null;
    let bestD = Infinity;
    for (const p of this.hitPoints) {
      if (p.frame !== frame) continue;
      if (!first) first = p;
      if (!p.series.details?.has(frame)) continue;
      // No pointer (hover from the table or timeline): prefer the estimate over its overlay
      const d = pointer ? Math.hypot(pointer.x - p.cx, pointer.y - p.cy) : p.role === "raw-overlay" ? 1 : 0;
      if (d < bestD) {
        best = p;
        bestD = d;
      }
    }
    return best ?? first;
  }

  /** A filled-background hollow circle: a raw value kept where smoothing was withheld. */
  private drawHollow(ctx: CanvasRenderingContext2D, px: number, py: number, color: string, r: number): void {
    ctx.fillStyle = this.theme.plotBg;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = MEASURE_STYLE.heldStroke;
    ctx.stroke();
  }

  /** Strokes the steps between consecutive points that pass `want` as one path. */
  private strokeSteps(
    ctx: CanvasRenderingContext2D,
    pts: readonly SeriesPoint[],
    want: (a: SeriesPoint, b: SeriesPoint) => boolean,
    width: number,
    alpha: number,
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    let last: SeriesPoint | null = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      if (b.segStart || !want(a, b)) continue;
      if (last !== a) ctx.moveTo(mapX(a.x), mapY(a.y));
      ctx.lineTo(mapX(b.x), mapY(b.y));
      last = b;
    }
    ctx.stroke();
  }

  /**
   * The smoothed estimate as the emphasized curve. Steps that touch a kept raw value are
   * drawn as an ordinary data line, so the emphasis only ever joins filtered estimates.
   */
  private drawSmoothedLine(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeries,
    pts: readonly SeriesPoint[],
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const st = MEASURE_STYLE;
    ctx.strokeStyle = ser.color;
    if (ser.dashed) ctx.setLineDash([4, 3]);
    if (ser.heldRaw && ser.heldRaw.size > 0) {
      this.strokeSteps(ctx, pts, heldStep, st.heldLineWidth, st.heldLineAlpha, mapX, mapY);
    }
    this.strokeSteps(ctx, pts, smoothStep, st.smoothLineWidth, st.smoothLineAlpha, mapX, mapY);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  /** Raw values beneath a smoothed curve: small faint dots in one path (no current emphasis). */
  private drawOverlayDots(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeries,
    pts: readonly SeriesPoint[],
    range: { first: number; last: number } | null,
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const r = MEASURE_STYLE.overlayDotR;
    ctx.fillStyle = ser.color;
    for (const outsidePass of [false, true]) {
      let any = false;
      ctx.beginPath();
      for (const p of pts) {
        const outside = range !== null && (p.frame < range.first || p.frame > range.last);
        if (outside !== outsidePass) continue;
        const px = mapX(p.x);
        const py = mapY(p.y);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, TAU);
        any = true;
      }
      if (!any) continue;
      ctx.globalAlpha = MEASURE_STYLE.overlayDotAlpha * (outsidePass ? MEASURE_STYLE.outsideAlpha : 1);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** Smoothed estimates as small filled dots; kept raw values as hollow circles over the curve. */
  private drawSmoothedDots(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeries,
    pts: readonly SeriesPoint[],
    range: { first: number; last: number } | null,
    currentFrame: number,
    hoveredFrame: number | null,
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const r = MEASURE_STYLE.smoothDotR;
    ctx.fillStyle = ser.color;
    for (const outsidePass of [false, true]) {
      let any = false;
      ctx.beginPath();
      for (const p of pts) {
        if (p.held || p.frame === currentFrame || p.frame === hoveredFrame) continue;
        const outside = range !== null && (p.frame < range.first || p.frame > range.last);
        if (outside !== outsidePass) continue;
        const px = mapX(p.x);
        const py = mapY(p.y);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, TAU);
        any = true;
      }
      if (!any) continue;
      ctx.globalAlpha = outsidePass ? MEASURE_STYLE.outsideAlpha : 1;
      ctx.fill();
    }
    for (const p of pts) {
      if (!p.held || p.frame === currentFrame || p.frame === hoveredFrame) continue;
      const outside = range !== null && (p.frame < range.first || p.frame > range.last);
      ctx.globalAlpha = outside ? MEASURE_STYLE.outsideAlpha : 1;
      this.drawHollow(ctx, mapX(p.x), mapY(p.y), ser.color, MEASURE_STYLE.heldR);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Adds one point's ±1σ bar(s) to the current path: vertical for y, and horizontal for x
   * on trajectories. Caps are left off a bar that hides under its marker.
   */
  private traceSigmaBar(
    ctx: CanvasRenderingContext2D,
    p: SeriesPoint,
    role: MeasurementSeriesRole,
    timePlot: boolean,
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const cap = MEASURE_STYLE.capHalf;
    const cover = markerCover(role, p.held) + 0.5;
    const px = mapX(p.x);
    const py = mapY(p.y);
    if (p.sy !== null) {
      const y0 = mapY(p.y + p.sy);
      const y1 = mapY(p.y - p.sy);
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
      if (Math.abs(y1 - y0) / 2 > cover) {
        ctx.moveTo(px - cap, y0);
        ctx.lineTo(px + cap, y0);
        ctx.moveTo(px - cap, y1);
        ctx.lineTo(px + cap, y1);
      }
    }
    if (!timePlot && p.sx !== null) {
      const x0 = mapX(p.x - p.sx);
      const x1 = mapX(p.x + p.sx);
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
      if (Math.abs(x1 - x0) / 2 > cover) {
        ctx.moveTo(x0, py - cap);
        ctx.lineTo(x0, py + cap);
        ctx.moveTo(x1, py - cap);
        ctx.lineTo(x1, py + cap);
      }
    }
  }

  private drawSigmaBars(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeries,
    pts: readonly SeriesPoint[],
    timePlot: boolean,
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const role = seriesRole(ser);
    ctx.save();
    ctx.strokeStyle = ser.color;
    ctx.globalAlpha = MEASURE_STYLE.sigmaAlpha;
    ctx.lineWidth = MEASURE_STYLE.sigmaWidth;
    ctx.lineCap = "butt";
    ctx.beginPath();
    for (const p of pts) {
      if (p.sy !== null || (!timePlot && p.sx !== null)) this.traceSigmaBar(ctx, p, role, timePlot, mapX, mapY);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * ±1σ band: a translucent fill between y − σ and y + σ, split at nulls, breaks and frames
   * without σ. A point with no neighbor to join gets an error bar instead.
   */
  private drawSigmaBand(
    ctx: CanvasRenderingContext2D,
    ser: PlotSeries,
    pts: readonly SeriesPoint[],
    mapX: (x: number) => number,
    mapY: (y: number) => number
  ): void {
    const runs = bandRuns(pts);
    if (runs.length === 0) return;
    ctx.save();
    ctx.fillStyle = ser.color;
    ctx.globalAlpha = MEASURE_STYLE.bandAlpha;
    ctx.beginPath();
    for (const run of runs) {
      if (run.length < 2) continue;
      run.forEach((p, i) => {
        const px = mapX(p.x);
        const py = mapY(p.y + p.sy!);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = run.length - 1; i >= 0; i--) {
        const p = run[i]!;
        ctx.lineTo(mapX(p.x), mapY(p.y - p.sy!));
      }
      ctx.closePath();
    }
    ctx.fill();

    if (runs.some((r) => r.length === 1)) {
      const role = seriesRole(ser);
      ctx.strokeStyle = ser.color;
      ctx.globalAlpha = MEASURE_STYLE.sigmaAlpha;
      ctx.lineWidth = MEASURE_STYLE.sigmaWidth;
      ctx.lineCap = "butt";
      ctx.beginPath();
      for (const run of runs) {
        if (run.length === 1) this.traceSigmaBar(ctx, run[0]!, role, true, mapX, mapY);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Quiet dashed verticals between segments. Returns the x of each line drawn, ascending. */
  private drawBoundaries(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    boundaries: readonly { frame: number; t_s: number }[],
    samples: readonly Sample[],
    mapX: (x: number) => number
  ): number[] {
    const right = bounds.left + bounds.width;
    const bottom = bounds.top + bounds.height;
    const xs: number[] = [];
    ctx.save();
    ctx.strokeStyle = this.theme.gridZero;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (const b of boundaries) {
      const px = Math.round(mapX(boundaryTime(b, samples))) + 0.5;
      if (px < bounds.left || px > right) continue;
      ctx.moveTo(px, bounds.top);
      ctx.lineTo(px, bottom);
      xs.push(px);
    }
    ctx.stroke();
    ctx.restore();
    return xs.sort((a, b) => a - b);
  }

  /** Subtle amber dashed verticals at candidate velocity-change frames (`impact_frames`). */
  private drawImpactMarkers(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    markers: readonly { frame: number; t_s: number; trackLabel?: string }[],
    mapX: (x: number) => number
  ): number[] {
    const right = bounds.left + bounds.width;
    const bottom = bounds.top + bounds.height;
    const seen = new Set<number>();
    const xs: number[] = [];
    ctx.save();
    ctx.strokeStyle = this.theme.warn;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    for (const m of markers) {
      const px = Math.round(mapX(m.t_s)) + 0.5;
      if (px < bounds.left || px > right || seen.has(px)) continue;
      seen.add(px);
      ctx.moveTo(px, bounds.top);
      ctx.lineTo(px, bottom);
      xs.push(px);
    }
    ctx.stroke();
    ctx.restore();
    return xs.sort((a, b) => a - b);
  }

  /** Quiet "Δv?" label beside inferred potential-impact lines, clear of legend, key and breaks. */
  private drawImpactLabels(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    xs: readonly number[],
    keyArea: [number, number] | null,
    boundaryXs: readonly number[]
  ): void {
    const theme = this.theme;
    const right = bounds.left + bounds.width;
    const top = bounds.top + 3;
    const label = "Δv?";
    ctx.save();
    ctx.font = this.fonts.small;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    const lw = ctx.measureText(label).width;
    let lastRight = -Infinity;
    for (const px of xs) {
      if (boundaryXs.some((bx) => Math.abs(bx - px) < 28)) continue;
      let lx = px + 3;
      if (lx + lw > right - 2) lx = px - 3 - lw;
      if (lx < lastRight + 6 || lx < bounds.left + 2) continue;
      if (keyArea && lx + lw > keyArea[0] - 6 && top < keyArea[1] + 8) continue;
      ctx.lineWidth = 3;
      ctx.strokeStyle = theme.plotBg;
      ctx.strokeText(label, lx, top);
      ctx.fillStyle = theme.warn;
      ctx.fillText(label, lx, top);
      lastRight = lx + lw;
    }
    ctx.restore();
  }

  /** A tiny "break" beside each boundary line at the top, clear of the legend and key. */
  private drawBoundaryLabels(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    xs: readonly number[],
    keyArea: [number, number] | null
  ): void {
    const theme = this.theme;
    const right = bounds.left + bounds.width;
    const top = bounds.top + 3;
    const label = "break";
    ctx.save();
    ctx.font = this.fonts.small;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    const lw = ctx.measureText(label).width;
    let lastRight = -Infinity;
    for (const px of xs) {
      let lx = px + 3;
      if (lx + lw > right - 2) lx = px - 3 - lw;
      if (lx < lastRight + 6 || lx < bounds.left + 2) continue;
      if (keyArea && lx + lw > keyArea[0] - 6 && top < keyArea[1] + 8) continue;
      ctx.lineWidth = 3;
      ctx.strokeStyle = theme.plotBg;
      ctx.strokeText(label, lx, top);
      ctx.fillStyle = theme.axisText;
      ctx.fillText(label, lx, top);
      lastRight = lx + lw;
    }
    ctx.restore();
  }

  /** One muted line from `left` toward `right`, ellipsized to fit, vertically centred on `cy`. */
  private drawCaption(ctx: CanvasRenderingContext2D, left: number, right: number, cy: number, text: string): void {
    const maxW = right - left;
    if (maxW < 24) return;
    ctx.save();
    ctx.font = this.fonts.caption;
    let label = text;
    if (ctx.measureText(label).width > maxW) {
      let lo = 0;
      let hi = text.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (ctx.measureText(`${text.slice(0, mid).trimEnd()}…`).width <= maxW) lo = mid;
        else hi = mid - 1;
      }
      label = `${text.slice(0, lo).trimEnd()}…`;
    }
    ctx.fillStyle = this.theme.axisText;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, left, cy);
    ctx.restore();
  }

  /**
   * Compact key for the measurement view in ink (hue stays with the objects): glyph and
   * label per style, right-aligned rows from `top`, wrapping when the plot is narrow.
   */
  private drawStyleKey(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    items: readonly StyleKeyItem[],
    sigmaMode: "bars" | "band",
    sigmaLabel: string,
    top: number
  ): [number, number] {
    const theme = this.theme;
    const labelOf = (k: StyleKeyItem) => (k === "sigma" ? sigmaLabel : STYLE_KEY_LABELS[k]);
    const glyphW = 14;
    const glyphGap = 5;
    const itemGap = 12;
    const rowH = 16;
    const maxW = bounds.width - 8;
    ctx.save();
    ctx.font = this.fonts.legend;
    const { widths, rows } = this.styleKeyLayout(ctx, items.map(labelOf), maxW);

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const right = bounds.left + bounds.width - 4;
    let left = right;
    rows.forEach((idxs, r) => {
      const y = top + r * rowH;
      const total = idxs.reduce((sum, i, j) => sum + widths[i]! + (j > 0 ? itemGap : 0), 0);
      let x = right - total;
      left = Math.min(left, x);
      for (const i of idxs) {
        const key = items[i]!;
        this.drawKeyGlyph(ctx, key, sigmaMode, x, y);
        const label = labelOf(key);
        const tx = x + glyphW + glyphGap;
        ctx.globalAlpha = 1;
        ctx.lineWidth = 4;
        ctx.strokeStyle = theme.plotBg;
        ctx.strokeText(label, tx, y);
        ctx.fillStyle = theme.axisText;
        ctx.fillText(label, tx, y);
        x += widths[i]! + itemGap;
      }
    });
    ctx.restore();
    return [left, top + (rows.length - 1) * rowH + 7];
  }

  /** Rows of the style key (item indexes) for the given labels, wrapping at `maxW`; uses the current font. */
  private styleKeyLayout(
    ctx: CanvasRenderingContext2D,
    labels: readonly string[],
    maxW: number
  ): { widths: number[]; rows: number[][]; rowWidths: number[] } {
    const glyphW = 14;
    const glyphGap = 5;
    const itemGap = 12;
    const widths = labels.map((label) => glyphW + glyphGap + ctx.measureText(label).width);
    const rows: number[][] = [];
    const rowWidths: number[] = [];
    let row: number[] = [];
    let rowW = 0;
    widths.forEach((wd, i) => {
      const next = row.length === 0 ? wd : rowW + itemGap + wd;
      if (row.length > 0 && next > maxW) {
        rows.push(row);
        rowWidths.push(rowW);
        row = [i];
        rowW = wd;
      } else {
        row.push(i);
        rowW = next;
      }
    });
    if (row.length > 0) {
      rows.push(row);
      rowWidths.push(rowW);
    }
    return { widths, rows, rowWidths };
  }

  /** One key glyph in ink, on a plotBg knockout like the legend dots. */
  private drawKeyGlyph(
    ctx: CanvasRenderingContext2D,
    key: StyleKeyItem,
    sigmaMode: "bars" | "band",
    x: number,
    y: number
  ): void {
    const theme = this.theme;
    const st = MEASURE_STYLE;
    const cx = x + 7;
    ctx.globalAlpha = 1;
    switch (key) {
      case "raw":
        ctx.fillStyle = theme.plotBg;
        ctx.beginPath();
        ctx.arc(cx, y, st.overlayDotR + 1.5, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = st.overlayDotAlpha;
        ctx.fillStyle = theme.ink;
        ctx.beginPath();
        ctx.arc(cx, y, st.overlayDotR, 0, TAU);
        ctx.fill();
        break;
      case "smoothed":
        ctx.lineCap = "round";
        ctx.strokeStyle = theme.plotBg;
        ctx.lineWidth = st.smoothLineWidth + 3;
        ctx.beginPath();
        ctx.moveTo(x + 1, y);
        ctx.lineTo(x + 13, y);
        ctx.stroke();
        ctx.globalAlpha = st.smoothLineAlpha;
        ctx.strokeStyle = theme.ink;
        ctx.lineWidth = st.smoothLineWidth;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = theme.ink;
        ctx.beginPath();
        ctx.arc(cx, y, st.smoothDotR, 0, TAU);
        ctx.fill();
        break;
      case "held":
        this.drawHollow(ctx, cx, y, theme.ink, st.heldR);
        break;
      case "sigma":
        if (sigmaMode === "band") {
          ctx.fillStyle = theme.plotBg;
          ctx.fillRect(x - 1, y - 5, 16, 10);
          ctx.globalAlpha = st.bandAlpha + 0.04;
          ctx.fillStyle = theme.ink;
          ctx.fillRect(x, y - 4, 14, 8);
        } else {
          const bx = Math.round(cx) + 0.5;
          ctx.lineCap = "butt";
          ctx.beginPath();
          ctx.moveTo(bx, y - 5.5);
          ctx.lineTo(bx, y + 5.5);
          ctx.moveTo(bx - st.capHalf, y - 5.5);
          ctx.lineTo(bx + st.capHalf, y - 5.5);
          ctx.moveTo(bx - st.capHalf, y + 5.5);
          ctx.lineTo(bx + st.capHalf, y + 5.5);
          ctx.strokeStyle = theme.plotBg;
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.globalAlpha = Math.min(1, st.sigmaAlpha + 0.2);
          ctx.strokeStyle = theme.ink;
          ctx.lineWidth = st.sigmaWidth;
          ctx.stroke();
        }
        break;
    }
    ctx.globalAlpha = 1;
  }

  /** Draws an italic serif symbol (with a subscript for vx, ay, …). Returns its width. */
  private drawSymbol(
    ctx: CanvasRenderingContext2D,
    sym: string,
    x: number,
    baseline: number,
    font: string,
    subFont: string,
    color: string,
    draw: boolean
  ): number {
    const [base, sub] = splitSymbol(sym);
    ctx.font = font;
    const bw = ctx.measureText(base).width;
    let width = bw;
    if (draw) {
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(base, x, baseline);
    }
    if (sub) {
      ctx.font = subFont;
      const sw = ctx.measureText(sub).width;
      if (draw) ctx.fillText(sub, x + bw + 0.5, baseline + 3);
      width += sw + 0.5;
    }
    return width;
  }

  private measureAxisTitle(ctx: CanvasRenderingContext2D, sym: string, unit: string): number {
    const sw = this.drawSymbol(ctx, sym, 0, 0, this.fonts.math, this.fonts.mathSub, "", false);
    ctx.font = this.fonts.unit;
    return sw + 6 + ctx.measureText(unit).width;
  }

  /**
   * Axis title as "symbol  unit": italic serif symbol in label color, unit muted. With
   * `knockout`, a plotBg backing clears any grid line the title overhangs.
   */
  private drawAxisTitle(
    ctx: CanvasRenderingContext2D,
    sym: string,
    unit: string,
    x: number,
    baseline: number,
    align: "left" | "right",
    knockout = false
  ): void {
    const theme = this.theme;
    const total = this.measureAxisTitle(ctx, sym, unit);
    const x0 = align === "left" ? x : x - total;
    if (knockout) {
      ctx.fillStyle = theme.plotBg;
      ctx.fillRect(Math.floor(x0) - 3, Math.floor(baseline) - 12, Math.ceil(total) + 6, 18);
    }
    const sw = this.drawSymbol(ctx, sym, x0, baseline, this.fonts.math, this.fonts.mathSub, theme.labelText, true);
    ctx.font = this.fonts.unit;
    ctx.fillStyle = theme.axisText;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(unit, x0 + sw + 6, baseline);
  }

  /**
   * Fit / interval range as a quiet 1 px bracket just under the plot's bottom edge, with
   * 3 px end ticks pointing up at the data. One stroked path, so translucent ink never doubles.
   */
  private drawRangeBracket(ctx: CanvasRenderingContext2D, x0: number, x1: number, bottom: number): void {
    const a = Math.round(x0) + 0.5;
    const b = Math.max(a, Math.round(x1) - 0.5);
    const y = Math.round(bottom) + 3.5;
    ctx.save();
    ctx.strokeStyle = this.theme.inkSoft;
    ctx.lineWidth = 1;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.beginPath();
    ctx.moveTo(a, y - 3.5);
    ctx.lineTo(a, y);
    ctx.lineTo(b, y);
    ctx.lineTo(b, y - 3.5);
    ctx.stroke();
    ctx.restore();
  }

  private drawResiduals(
    ctx: CanvasRenderingContext2D,
    opts: {
      left: number;
      top: number;
      width: number;
      height: number;
      xMin: number;
      xMax: number;
      residuals: ResidualPoint[];
      /** Symmetric axis bound: the strip spans ±bound */
      bound: number;
      ticks: number[];
      formatLabel: (v: number) => string;
      currentFrame: number;
      unit: string;
    }
  ): void {
    const theme = this.theme;
    const { left, top, width, height, xMin, xMax, residuals, bound, ticks, formatLabel, currentFrame } = opts;
    const mapX = (x: number) => left + ((x - xMin) / (xMax - xMin)) * width;
    const mapR = (r: number) => top + (0.5 - r / (2 * bound)) * height;
    const zeroY = Math.round(mapR(0)) + 0.5;

    // Hairlines at the outer ticks, a stronger zero line
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.gridLine;
    ctx.beginPath();
    for (const t of ticks) {
      if (Math.abs(t) < 1e-12) continue;
      const py = Math.round(mapR(t)) + 0.5;
      ctx.moveTo(left, py);
      ctx.lineTo(left + width, py);
    }
    ctx.stroke();
    ctx.strokeStyle = theme.gridZero;
    ctx.beginPath();
    ctx.moveTo(left, zeroY);
    ctx.lineTo(left + width, zeroY);
    ctx.stroke();

    // Soft stems and dots; stems stop at the dot's edge so the translucent ink never doubles.
    // The current frame's residual (if it is in the fit) is drawn last in full ink.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 4, top - 4, width + 8, height + 8);
    ctx.clip();
    const stem = (px: number, py: number, r: number) => {
      if (Math.abs(py - zeroY) <= r) return;
      ctx.moveTo(px, zeroY);
      ctx.lineTo(px, py + (py > zeroY ? -r : r));
    };
    let current: { px: number; py: number } | null;
    // Several automatic fits share the strip, each in its object's shade
    for (const color of new Set(residuals.map((r) => r.color))) {
      const own = residuals.filter((r) => r.color === color);
      current = null;
      ctx.globalAlpha = color ? 0.55 : 1;
      ctx.strokeStyle = color ?? theme.inkSoft;
      ctx.beginPath();
      for (const item of own) {
        const px = Math.round(mapX(item.t)) + 0.5;
        const py = mapR(item.r);
        if (item.frame === currentFrame) {
          current = { px, py };
          continue;
        }
        stem(px, py, RESIDUAL_DOT);
      }
      ctx.stroke();
      ctx.fillStyle = color ?? theme.inkSoft;
      ctx.beginPath();
      for (const item of own) {
        if (item.frame === currentFrame) continue;
        const px = Math.round(mapX(item.t)) + 0.5;
        const py = mapR(item.r);
        ctx.moveTo(px + RESIDUAL_DOT, py);
        ctx.arc(px, py, RESIDUAL_DOT, 0, TAU);
      }
      ctx.fill();
      ctx.globalAlpha = 1;
      if (current) {
        const r = RESIDUAL_DOT + 0.5;
        ctx.strokeStyle = color ?? theme.ink;
        ctx.fillStyle = color ?? theme.ink;
        ctx.beginPath();
        stem(current.px, current.py, r);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(current.px, current.py, r, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // Tick labels: symmetric, plain decimals
    ctx.fillStyle = theme.axisText;
    ctx.font = this.fonts.tick;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const t of ticks) {
      ctx.fillText(formatLabel(t), left - TICK_GAP, Math.round(mapR(t)) + 0.5);
    }

    // Caption above the strip, clear of the top tick label beside it
    ctx.font = this.fonts.residualTitle;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(`Residuals (${opts.unit})`, left, top - 7);
  }

  /** Draws the legend right-to-left from the plot's top-right corner; returns its left edge. */
  private drawLegend(ctx: CanvasRenderingContext2D, bounds: PlotBounds, series: PlotSeries[]): number {
    const theme = this.theme;
    ctx.save();
    ctx.font = this.fonts.legend;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const y = bounds.top + 10;
    // Lay out right-to-left from the plot's top-right corner
    let cursor = bounds.left + bounds.width - 4;
    for (let i = series.length - 1; i >= 0; i--) {
      const ser = series[i]!;
      const tw = ctx.measureText(ser.label).width;
      const textX = cursor - tw;
      const dotX = textX - 5 - 4;
      ctx.lineWidth = 4;
      ctx.strokeStyle = theme.plotBg;
      ctx.strokeText(ser.label, textX, y);
      ctx.fillStyle = theme.labelText;
      ctx.fillText(ser.label, textX, y);
      ctx.fillStyle = theme.plotBg;
      ctx.beginPath();
      ctx.arc(dotX, y, 5.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = ser.color;
      ctx.beginPath();
      ctx.arc(dotX, y, 4, 0, TAU);
      ctx.fill();
      cursor = dotX - 4 - 12;
    }
    ctx.restore();
    return cursor + 12;
  }

  private drawTooltip(ctx: CanvasRenderingContext2D, bounds: PlotBounds, pt: HitPoint, s: GraphRenderState): void {
    const q = s.quantity;
    const title = `Frame ${pt.frame} · ${pt.label}`;
    const rows: TipRow[] = [
      { sym: quantitySymbol(q.xLabel), label: "", value: formatMinus(pt.xVal, 3), unit: q.xUnit },
      { sym: quantitySymbol(q.yLabel), label: "", value: formatMinus(pt.yVal, 4), unit: q.yUnit },
    ];
    if (s.curveFit && q.fitTarget !== null && s.curveFit.target === q.fitTarget) {
      const res = pt.yVal - evaluateCurveFit(s.curveFit, pt.xVal);
      const value = Math.abs(res) < 1e-3 ? withMinus(res.toFixed(5)) : formatMinus(res, 4);
      rows.push({ sym: null, label: "Residual", value, unit: s.curveFit.unit });
    } else if (s.fit && q.fitAxis !== null && s.fit.axis === q.fitAxis) {
      const res = pt.yVal - evaluateFit(s.fit, pt.xVal);
      const value = Math.abs(res) < 1e-3 ? withMinus(res.toFixed(5)) : formatMinus(res, 4);
      rows.push({ sym: null, label: "Residual", value, unit: "m" });
    } else {
      const auto = this.autoResidual(s, pt, pt.xVal, pt.yVal);
      if (auto) rows.push(auto);
    }
    this.drawTooltipBox(ctx, bounds, pt, title, rows);
  }

  private autoResidual(s: GraphRenderState, pt: HitPoint, t: number, y: number): TipRow | null {
    const key = seriesObjectKey(pt.series);
    const own = matchingAutoFits(s.autoFits, s.quantity.fitTarget, new Set([key]))[0];
    const predicted = own ? evaluateAutoFit(own.fit, t) : null;
    if (!own || predicted === null) return null;
    const res = y - predicted;
    const value = Math.abs(res) < 1e-3 ? withMinus(res.toFixed(5)) : formatMinus(res, 4);
    return { sym: null, label: "Residual", value, unit: own.fit.unit };
  }

  /**
   * Hover readout for the measurement view: raw value, smoothed estimate ± σ (only where
   * Rust smoothed), an explicit "not available" when there is no uncertainty (never ± 0),
   * the residual against the original measurement when a fit is shown, and the status.
   */
  private drawDetailTooltip(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    pt: HitPoint,
    d: PointDetail,
    s: GraphRenderState,
    multiObject: boolean,
    baseSamples: readonly Sample[]
  ): void {
    const q = s.quantity;
    const timePlot = q.id !== "y_x";
    const parts = [`Frame ${pt.frame}`];
    if (multiObject) parts.push(pt.label.replace(/ \(raw\)$/, ""));
    parts.push(`t = ${formatMinus(d.t_s, 3)} s`);
    const title = parts.join(" · ");

    const rows: TipRow[] = [];
    const notAvailable: TipRow = { sym: null, label: "±1σ", value: "not available", unit: "", muted: true };
    if (d.kind === "position") {
      if (!timePlot) {
        const sx = positiveOrNull(pt.series.sigma?.get(pt.frame)?.x);
        rows.push({ sym: quantitySymbol(q.xLabel), label: "", value: valueText(pt.xVal, sx), unit: q.xUnit });
      }
      rows.push({ sym: quantitySymbol(q.yLabel), label: "", value: valueText(d.raw ?? pt.yVal, d.sigma), unit: q.yUnit });
      if (d.sigma === null) rows.push(notAvailable);
    } else {
      rows.push({ sym: null, label: "Raw", value: valueText(d.raw, null), unit: d.raw === null ? "" : q.yUnit });
      if (d.status === "fit") {
        rows.push({ sym: null, label: "Smoothed", value: valueText(d.estimate, d.sigma), unit: q.yUnit });
      }
      if (d.status !== "fit" || d.sigma === null) rows.push(notAvailable);
    }

    // Residual of the original measurement (fits never use smoothed values)
    if (timePlot) {
      const curveFit = s.curveFit && q.fitTarget !== null && s.curveFit.target === q.fitTarget ? s.curveFit : null;
      const fit = !curveFit && s.fit && q.fitAxis !== null && s.fit.axis === q.fitAxis ? s.fit : null;
      // The hovered object's own original measurements, as the plain readout uses its own value
      const objectKey = pt.series.id.replace(/:(raw|smoothed)$/, "");
      const own = s.originalByObject ? (s.originalByObject.get(objectKey) ?? null) : baseSamples;
      if (own) {
        let original: number | null = null;
        for (const r of own) {
          if (r.frame === pt.frame) {
            original = q.getY(r);
            break;
          }
        }
        if (original !== null && Number.isFinite(original)) {
          const auto = curveFit || fit ? null : this.autoResidual(s, pt, d.t_s, original);
          if (auto) rows.push(auto);
        }
        if ((curveFit || fit) && original !== null && Number.isFinite(original)) {
          const res = original - (curveFit ? evaluateCurveFit(curveFit, d.t_s) : evaluateFit(fit!, d.t_s));
          const value = Math.abs(res) < 1e-3 ? withMinus(res.toFixed(5)) : formatMinus(res, 4);
          rows.push({ sym: null, label: "Residual", value, unit: curveFit ? curveFit.unit : "m" });
        }
      }
    }

    rows.push({ status: detailStatusText(d), tone: d.status === "poor_fit" ? "warn" : "muted" });
    this.drawTooltipBox(ctx, bounds, pt, title, rows);
  }

  private drawTooltipBox(
    ctx: CanvasRenderingContext2D,
    bounds: PlotBounds,
    pt: HitPoint,
    title: string,
    rows: TipRow[]
  ): void {
    const theme = this.theme;
    const fonts = this.fonts;
    const padX = 9;
    const padY = 7;
    const lineH = 16;
    const dot = 6;
    const colGap = 12;
    const unitGap = 4;

    ctx.save();
    // Measure: a label column, a right-aligned value column, then units; status lines span all
    ctx.font = fonts.tipTitle;
    const titleW = dot + 6 + ctx.measureText(title).width;
    let labelColW = 0;
    let valueColW = 0;
    let unitColW = 0;
    let statusW = 0;
    for (const r of rows) {
      if ("status" in r) {
        ctx.font = fonts.tip;
        statusW = Math.max(statusW, ctx.measureText(r.status).width);
        continue;
      }
      if (r.sym !== null) {
        labelColW = Math.max(labelColW, this.drawSymbol(ctx, r.sym, 0, 0, fonts.tipMath, fonts.tipMathSub, "", false));
      }
      ctx.font = fonts.tip;
      if (r.sym === null) labelColW = Math.max(labelColW, ctx.measureText(r.label).width);
      valueColW = Math.max(valueColW, ctx.measureText(r.value).width);
      unitColW = Math.max(unitColW, ctx.measureText(r.unit).width);
    }
    const valueRight = Math.ceil(labelColW + colGap + valueColW);
    const rowsW = Math.max(valueRight + unitGap + unitColW, statusW);
    const boxW = Math.ceil(Math.max(titleW, rowsW)) + padX * 2;
    const boxH = padY * 2 + (rows.length + 1) * lineH - 2;

    // Place up-right of the point; flip to stay inside the plot
    const right = bounds.left + bounds.width;
    let bx = pt.cx + 14;
    let by = pt.cy - boxH - 10;
    if (bx + boxW > right) bx = pt.cx - boxW - 14;
    if (by < 4) by = pt.cy + 14;
    bx = Math.round(Math.max(bounds.left + 2, Math.min(right - boxW, bx)));
    by = Math.round(Math.max(4, Math.min(this.cssHeight - boxH - 4, by)));

    // Box: an opaque base under the HUD fill so curves and grid never show through
    ctx.shadowColor = theme.dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.14)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = theme.dark ? "#222225" : "#ffffff";
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = theme.hudBg;
    ctx.fill();
    ctx.strokeStyle = theme.hudBorder;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.roundRect(bx + 0.25, by + 0.25, boxW - 0.5, boxH - 0.5, 5.75);
    ctx.stroke();

    // Title row
    const x0 = bx + padX;
    let baseline = by + padY + 11;
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(x0 + dot / 2, baseline - 4, dot / 2, 0, TAU);
    ctx.fill();
    ctx.font = fonts.tipTitle;
    ctx.fillStyle = theme.hudText;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(title, x0 + dot + 6, baseline);

    for (const r of rows) {
      baseline += lineH;
      if ("status" in r) {
        ctx.font = fonts.tip;
        ctx.fillStyle = r.tone === "warn" ? theme.warn : theme.hudMuted;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(r.status, x0, baseline);
        continue;
      }
      if (r.sym !== null) {
        this.drawSymbol(ctx, r.sym, x0, baseline, fonts.tipMath, fonts.tipMathSub, theme.hudMuted, true);
      } else {
        ctx.font = fonts.tip;
        ctx.fillStyle = theme.hudMuted;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(r.label, x0, baseline);
      }
      ctx.font = fonts.tip;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "right";
      ctx.fillStyle = r.muted ? theme.hudMuted : theme.hudText;
      ctx.fillText(r.value, x0 + valueRight, baseline);
      ctx.textAlign = "left";
      ctx.fillStyle = theme.hudMuted;
      ctx.fillText(r.unit, x0 + valueRight + unitGap, baseline);
    }
    ctx.restore();
  }
}
