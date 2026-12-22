/**
 * Measurement noise and uncertainty: request options, units and plot data.
 *
 * Every number here comes from the Rust `measurements` query. This module only
 * converts UI settings into request options (percent → fraction) and reshapes the
 * returned rows for plotting and tables. It never smooths, differentiates or
 * propagates uncertainty itself.
 */
import type {
  Clip,
  MeasurementOptions,
  MeasurementRow,
  Measurements,
  Point,
  Sample,
} from "../adapter/types";
import type { QuantityDef, QuantityId } from "../plots/metrics";
import { clipIncludes } from "../utils/format";

export type MeasurementView = "raw" | "smoothed" | "both";
export type UncertaintyStyle = "auto" | "bars" | "band";
export type MeasurementStatus = MeasurementRow["status"];
export type LengthUnit = Measurements["length_unit"];

export const WINDOW_MIN = 5;
export const WINDOW_MAX = 31;
export const WINDOW_DEFAULT = 11;
/** Starting value offered when a student switches position uncertainty to Manual. */
export const MANUAL_SIGMA_DEFAULT_PX = 0.5;

export interface MeasurementSettings {
  /** Odd maximum window, 5–31 selected steps. */
  window: number;
  /** Automatic jitter estimate per track, or a measured repeatability in pixels. */
  sigmaMode: "auto" | "manual";
  /** Per-axis one-sigma position uncertainty in source pixels (Manual only). */
  positionSigmaPx: number;
  /** Relative calibration (scale) uncertainty, in percent as the student types it. */
  scalePct: number;
  /** Relative timing (clock) uncertainty, in percent. */
  timePct: number;
  /** First frame of each new segment (no smoothing across these). */
  breaks: number[];
}

export const DEFAULT_MEASUREMENT_SETTINGS: Readonly<MeasurementSettings> = Object.freeze({
  window: WINDOW_DEFAULT,
  sigmaMode: "auto",
  positionSigmaPx: MANUAL_SIGMA_DEFAULT_PX,
  scalePct: 0,
  timePct: 0,
  breaks: [],
});

export function defaultMeasurementSettings(): MeasurementSettings {
  return { ...DEFAULT_MEASUREMENT_SETTINGS, breaks: [] };
}

/** Nearest odd window inside 5–31. Even values round up (12 → 13). */
export function clampWindow(n: number): number {
  if (!Number.isFinite(n)) return WINDOW_DEFAULT;
  let w = Math.round(n);
  if (w % 2 === 0) w += 1;
  return Math.max(WINDOW_MIN, Math.min(WINDOW_MAX, w));
}

/** Percent typed by a student → fraction for Rust. Negative or invalid values become 0. */
export function percentToFraction(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  return pct / 100;
}

/** Valid segment boundaries for a clip: included frames after the start, sorted, unique. */
export function validBreaks(breaks: readonly number[], clip: Clip): number[] {
  const out = new Set<number>();
  for (const f of breaks) {
    if (Number.isInteger(f) && f > clip.start && clipIncludes(clip, f)) out.add(f);
  }
  return [...out].sort((a, b) => a - b);
}

export function isDefaultSettings(s: MeasurementSettings): boolean {
  return (
    s.window === WINDOW_DEFAULT &&
    s.sigmaMode === "auto" &&
    !(s.scalePct > 0) &&
    !(s.timePct > 0) &&
    s.breaks.length === 0
  );
}

/**
 * Settings → the `measurements` query options. Percentages become fractions; the
 * scale term needs a distance calibration, so it is omitted for pixel analysis.
 */
export function toMeasurementOptions(
  settings: MeasurementSettings,
  clip: Clip,
  calibrated: boolean
): MeasurementOptions {
  const options: MeasurementOptions = { window: clampWindow(settings.window) };
  if (
    settings.sigmaMode === "manual" &&
    Number.isFinite(settings.positionSigmaPx) &&
    settings.positionSigmaPx > 0
  ) {
    options.position_sigma_px = settings.positionSigmaPx;
  }
  const scale = percentToFraction(settings.scalePct);
  if (calibrated && scale > 0) options.scale_sigma_fraction = scale;
  const time = percentToFraction(settings.timePct);
  if (time > 0) options.time_sigma_fraction = time;
  const breaks = validBreaks(settings.breaks, clip);
  if (breaks.length) options.break_before = breaks;
  return options;
}

/** Stable identity for a request, used to skip duplicate queries and drop stale ones. */
export function measurementRequestKey(
  revision: number,
  tracks: readonly number[],
  options: MeasurementOptions
): string {
  return JSON.stringify([
    revision,
    tracks,
    options.window ?? null,
    options.position_sigma_px ?? null,
    options.scale_sigma_fraction ?? 0,
    options.time_sigma_fraction ?? 0,
    options.break_before ?? [],
  ]);
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

const UNIT_ORDERS: Record<string, 0 | 1 | 2> = { m: 0, "m/s": 1, "m/s²": 2 };

/** "m" | "px" with derivative order → "m", "m/s", "m/s²" or "px", "px/s", "px/s²". */
export function lengthUnitLabel(unit: LengthUnit, order: 0 | 1 | 2): string {
  return order === 0 ? unit : order === 1 ? `${unit}/s` : `${unit}/s²`;
}

/** A copy of a kinematic quantity with its length units switched to pixels when needed. */
export function withLengthUnit(q: QuantityDef, unit: LengthUnit): QuantityDef {
  if (unit === "m") return q;
  const swap = (u: string) => {
    const order = UNIT_ORDERS[u];
    return order === undefined ? u : lengthUnitLabel(unit, order);
  };
  return { ...q, xUnit: swap(q.xUnit), yUnit: swap(q.yUnit) };
}

/** Quantities the measurement view provides: positions and their raw and filtered derivatives. */
export const MEASUREMENT_QUANTITIES: readonly QuantityId[] = [
  "y_t",
  "x_t",
  "y_x",
  "vy_t",
  "vx_t",
  "ay_t",
  "ax_t",
];

export function isMeasurementQuantity(id: QuantityId): boolean {
  return MEASUREMENT_QUANTITIES.includes(id);
}

export type MeasureKind = "position" | "velocity" | "acceleration";

export interface MeasureSpec {
  kind: MeasureKind;
  /** Component on the y axis of the plot. */
  axis: "x" | "y";
  /** Trajectory plots carry an x uncertainty as well. */
  trajectory: boolean;
}

export function measureSpec(id: QuantityId): MeasureSpec | null {
  switch (id) {
    case "y_t":
      return { kind: "position", axis: "y", trajectory: false };
    case "x_t":
      return { kind: "position", axis: "x", trajectory: false };
    case "y_x":
      return { kind: "position", axis: "y", trajectory: true };
    case "vy_t":
      return { kind: "velocity", axis: "y", trajectory: false };
    case "vx_t":
      return { kind: "velocity", axis: "x", trajectory: false };
    case "ay_t":
      return { kind: "acceleration", axis: "y", trajectory: false };
    case "ax_t":
      return { kind: "acceleration", axis: "x", trajectory: false };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Row access (pure field selection, no arithmetic)
// ---------------------------------------------------------------------------

function pick(p: Point | null, axis: "x" | "y"): number | null {
  const v = p ? p[axis] : null;
  return v === null || v === undefined || !Number.isFinite(v) ? null : v;
}

/** The raw value of a quantity on a row (positions are always the original marks). */
export function rawValue(row: MeasurementRow, spec: MeasureSpec): number | null {
  if (spec.kind === "position") return pick(row.position, spec.axis);
  if (spec.kind === "velocity") return pick(row.raw_velocity, spec.axis);
  return pick(row.raw_acceleration, spec.axis);
}

/** The estimate shown in the smoothed view: the filtered value, or the raw value Rust kept. */
export function estimateValue(row: MeasurementRow, spec: MeasureSpec): number | null {
  if (spec.kind === "position") return pick(row.position, spec.axis);
  if (spec.kind === "velocity") return pick(row.velocity, spec.axis);
  return pick(row.acceleration, spec.axis);
}

/** One-sigma uncertainty of the estimate, or null when Rust could not provide one. */
export function sigmaValue(row: MeasurementRow, spec: MeasureSpec, axis = spec.axis): number | null {
  const p =
    spec.kind === "position"
      ? row.position_sigma
      : spec.kind === "velocity"
        ? row.velocity_sigma
        : row.acceleration_sigma;
  const v = pick(p, axis);
  // A non-positive sigma would draw as zero: treat it as unavailable.
  return v !== null && v > 0 ? v : null;
}

/**
 * Status of one quantity on a row. Velocity uses every mark between two gaps, so it can
 * be an estimate where the acceleration is not, as at an impact or near an edge.
 */
export function quantityStatus(row: MeasurementRow, kind: MeasureKind): MeasurementStatus {
  if (kind === "velocity" && (row.velocity_marks ?? 0) > 0) return "fit";
  return row.status;
}

/** How many marks the estimate of one quantity used, 0 when it is the raw value. */
export function marksUsed(row: MeasurementRow, kind: MeasureKind): number {
  return (kind === "velocity" && row.velocity_marks) || row.window_used;
}

/** Short status for hover readouts and tables. */
export function statusText(row: MeasurementRow, kind: MeasureKind = "velocity"): string {
  if (kind === "position") {
    return row.status === "missing" ? "No mark" : "Original mark";
  }
  switch (quantityStatus(row, kind)) {
    case "fit":
      return `Smoothed · ${marksUsed(row, kind)}-point fit`;
    case "poor_fit":
      return "Smoothing withheld · poor fit";
    case "edge":
      return "Raw · near a segment edge";
    case "unverified":
      return "Raw · noise not verified";
    case "missing":
      return "No mark";
  }
}

/** One-line explanation of each status for tooltips. */
export const STATUS_HELP: Record<MeasurementStatus, string> = {
  fit: "The acceleration comes from a local quadratic fit over the window shown.",
  poor_fit:
    "Every acceleration window failed the residual check, as near an impact. The raw value is kept for review.",
  edge: "Fewer than two neighbors on one side, so the acceleration has no fit.",
  unverified:
    "Not enough information to estimate the random noise. Enter a measured pixel uncertainty to enable smoothing.",
  missing: "No mark on this frame.",
};

export interface StatusCounts {
  fit: number;
  poor_fit: number;
  edge: number;
  unverified: number;
  missing: number;
}

export function statusCounts(rows: readonly MeasurementRow[]): StatusCounts {
  const c: StatusCounts = { fit: 0, poor_fit: 0, edge: 0, unverified: 0, missing: 0 };
  for (const r of rows) c[r.status] += 1;
  return c;
}

/** Rows for one track of a response, or null when the track was not requested. */
export function trackRows(m: Measurements | null, trackId: number): MeasurementRow[] | null {
  return m?.tracks.find((t) => t.track === trackId)?.samples ?? null;
}

// ---------------------------------------------------------------------------
// Plot data
// ---------------------------------------------------------------------------

/** Per-frame values for the graph's hover readout. */
export interface PointDetail {
  frame: number;
  t_s: number;
  raw: number | null;
  estimate: number | null;
  sigma: number | null;
  status: MeasurementStatus;
  windowUsed: number;
  kind: MeasureKind;
}

export interface SigmaXY {
  x: number | null;
  y: number | null;
}

/**
 * Rows as plain `Sample`s so the existing quantity getters apply. Only the kinematic
 * fields are filled; everything else is null (never zero).
 */
export function rowsToSamples(rows: readonly MeasurementRow[], variant: "raw" | "estimate"): Sample[] {
  return rows.map((r) => ({
    frame: r.frame,
    t_s: r.t_s,
    position_m: r.position,
    velocity_m_s: variant === "raw" ? r.raw_velocity : r.velocity,
    acceleration_m_s2: variant === "raw" ? r.raw_acceleration : r.acceleration,
    speed_m_s: null,
    momentum_kg_m_s: null,
    kinetic_j: null,
    angular_momentum_kg_m2_s: null,
    angle_rad: null,
    omega_rad_s: null,
    alpha_rad_s2: null,
  }));
}

/** Uncertainty per frame for a quantity; frames without an estimate are absent. */
export function sigmaMap(rows: readonly MeasurementRow[], spec: MeasureSpec): Map<number, SigmaXY> {
  const out = new Map<number, SigmaXY>();
  for (const r of rows) {
    const y = sigmaValue(r, spec, spec.axis);
    const x = spec.trajectory ? sigmaValue(r, spec, "x") : null;
    if (y !== null || x !== null) out.set(r.frame, { x, y });
  }
  return out;
}

export function detailMap(rows: readonly MeasurementRow[], spec: MeasureSpec): Map<number, PointDetail> {
  const out = new Map<number, PointDetail>();
  for (const r of rows) {
    out.set(r.frame, {
      frame: r.frame,
      t_s: r.t_s,
      raw: rawValue(r, spec),
      estimate: estimateValue(r, spec),
      sigma: sigmaValue(r, spec),
      status: quantityStatus(r, spec.kind),
      windowUsed: marksUsed(r, spec.kind),
      kind: spec.kind,
    });
  }
  return out;
}

/** Frames whose derivative is a kept raw value rather than a filtered estimate. */
export function heldRawFrames(rows: readonly MeasurementRow[], spec: MeasureSpec): Set<number> {
  const out = new Set<number>();
  if (spec.kind === "position") return out;
  for (const r of rows) {
    if (quantityStatus(r, spec.kind) !== "fit" && estimateValue(r, spec) !== null) out.add(r.frame);
  }
  return out;
}

export type MeasurementSeriesRole = "data" | "raw-overlay" | "smoothed";

export interface MeasurementSeriesSpec {
  id: string;
  label: string;
  color: string;
  samples: Sample[];
  role: MeasurementSeriesRole;
  heldRaw?: ReadonlySet<number>;
  sigma?: ReadonlyMap<number, SigmaXY>;
  breakBefore?: ReadonlySet<number>;
  details?: ReadonlyMap<number, PointDetail>;
}

/**
 * The series to plot for one track in the measurement view.
 *
 * - Position quantities always show the original marks (smoothing applies to
 *   derivatives only), with position uncertainty when requested.
 * - `raw`: the raw derivatives. Rust gives no uncertainty for raw derivatives, so none
 *   is attached.
 * - `smoothed`: the estimate (filtered, or raw where Rust withheld smoothing).
 * - `both`: a faint raw overlay beneath the estimate.
 */
export function measurementSeries(opts: {
  rows: readonly MeasurementRow[];
  quantity: QuantityId;
  view: MeasurementView;
  showSigma: boolean;
  id: string;
  label: string;
  color: string;
  breaks: readonly number[];
}): MeasurementSeriesSpec[] {
  const spec = measureSpec(opts.quantity);
  if (!spec) return [];
  const breakBefore = new Set(opts.breaks);
  const details = detailMap(opts.rows, spec);

  if (spec.kind === "position") {
    return [
      {
        id: opts.id,
        label: opts.label,
        color: opts.color,
        samples: rowsToSamples(opts.rows, "raw"),
        role: "data",
        sigma: opts.showSigma ? sigmaMap(opts.rows, spec) : undefined,
        breakBefore,
        details,
      },
    ];
  }

  const raw: MeasurementSeriesSpec = {
    id: `${opts.id}:raw`,
    label: opts.view === "both" ? `${opts.label} (raw)` : opts.label,
    color: opts.color,
    samples: rowsToSamples(opts.rows, "raw"),
    role: opts.view === "both" ? "raw-overlay" : "data",
    breakBefore,
    details,
  };
  if (opts.view === "raw") return [raw];

  const smoothed: MeasurementSeriesSpec = {
    id: `${opts.id}:smoothed`,
    label: opts.label,
    color: opts.color,
    samples: rowsToSamples(opts.rows, "estimate"),
    role: "smoothed",
    heldRaw: heldRawFrames(opts.rows, spec),
    sigma: opts.showSigma ? sigmaMap(opts.rows, spec) : undefined,
    breakBefore,
    details,
  };
  return opts.view === "both" ? [raw, smoothed] : [smoothed];
}

/** Bars for sparse plots, a band once bars would crowd each other. */
export function resolveUncertaintyStyle(style: UncertaintyStyle, pointCount: number): "bars" | "band" {
  if (style !== "auto") return style;
  return pointCount > 120 ? "band" : "bars";
}
