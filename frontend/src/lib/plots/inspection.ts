/**
 * Shared scientific inspection utilities for the enlarged Graph Inspector:
 * - Point indexing & snapping (never inventing or interpolating across missing data)
 * - Missing-data / gap detection
 * - Neighbor point navigation (arrow keys)
 * - Two-point difference & mathematically meaningful secant slope with derived units
 * - Impact candidate marker extraction (`tracks[].impact_frames`)
 * - Lab-notebook-ready clipboard formatting
 */
import type { CurveFit, Fit, Measurements, Sample } from "../adapter/types";
import type { MeasurementStatus } from "../measure/measurements";
import { formatSig, formatWithSigma } from "../measure/uncertaintyFormat";
import type { PlotInput } from "../sim/plot/plotRenderer";
import { evaluateCurveFit, evaluateFit, formatMinus } from "../utils/format";
import { evaluateAutoFit, matchingAutoFits, type ObjectAutoFit } from "./autoFit";
import type { PlotSeries } from "./graphRenderer";
import { quantitySymbol, seriesObjectKey, seriesPoints, seriesRole } from "./graphRenderer";
import type { QuantityDef } from "./metrics";
import type { PlotRect, ViewportBounds } from "./viewport";
import { dataToCanvasX, dataToCanvasY } from "./viewport";

export interface ImpactMarker {
  frame: number;
  t_s: number;
  trackId: number;
  trackLabel: string;
}

export interface InspectedPoint {
  key: string;
  frame: number | null;
  sampleIndex: number;
  t: number;
  x: number;
  y: number;
  xUnit: string;
  yUnit: string;
  xSymbol: string;
  ySymbol: string;
  seriesId: string;
  objectKey: string;
  trackName: string;
  color: string;
  rawY: number | null;
  smoothedY: number | null;
  sigmaY: number | null;
  sigmaX: number | null;
  status: MeasurementStatus | null;
  windowUsed: number | null;
  isImpactCandidate: boolean;
  fitY: number | null;
  residual: number | null;
  fitUnit: string | null;
  cx: number;
  cy: number;
}

export interface MissingDataNotice {
  kind: "missing-frame" | "gap" | "no-derivative";
  frame: number | null;
  t: number;
  message: string;
}

export interface PointComparison {
  a: InspectedPoint;
  b: InspectedPoint;
  dt: number;
  dx: number;
  dy: number;
  slope: number | null;
  slopeUnit: string | null;
  slopeLabel: string;
  meaningfulSlope: boolean;
  hasGapBetween: boolean;
}

/**
 * Extracts candidate velocity-change markers (`tracks[].impact_frames`) as time-axis
 * vertical markers. Only defined on time plots (`xUnit === "s"`).
 */
export function extractImpactMarkers(
  measurements: Measurements | null,
  trackIds: readonly number[],
  trackNames: ReadonlyMap<number, string>
): ImpactMarker[] {
  if (!measurements) return [];
  const allowed = new Set(trackIds);
  const out: ImpactMarker[] = [];

  for (const tr of measurements.tracks) {
    if (!allowed.has(tr.track)) continue;
    const frames = tr.impact_frames;
    if (!frames || frames.length === 0) continue;
    const timeByFrame = new Map<number, number>();
    for (const s of tr.samples) {
      timeByFrame.set(s.frame, s.t_s);
    }
    const label = trackNames.get(tr.track) ?? `Object ${tr.track}`;
    for (const frame of frames) {
      const t_s = timeByFrame.get(frame);
      if (t_s !== undefined && Number.isFinite(t_s)) {
        out.push({ frame, t_s, trackId: tr.track, trackLabel: label });
      }
    }
  }
  return out.sort((a, b) => a.t_s - b.t_s || a.frame - b.frame || a.trackId - b.trackId);
}

/**
 * Builds the flat list of inspectable measured points for a Video Analysis plot.
 * Deduplicates colocated raw-overlay/smoothed pairs for the same object+frame,
 * keeping both `rawY` and `smoothedY` on a single inspectable point.
 */
export function buildVideoInspectedPoints(opts: {
  quantity: QuantityDef;
  series: readonly PlotSeries[];
  rect: PlotRect;
  viewport: ViewportBounds;
  curveFit?: CurveFit | null;
  autoFits?: readonly ObjectAutoFit[] | null;
  fit?: Fit | null;
  baseSamples?: readonly Sample[];
  originalByObject?: ReadonlyMap<string, readonly Sample[]>;
  impactFramesByObject?: ReadonlyMap<string, ReadonlySet<number>>;
}): InspectedPoint[] {
  const {
    quantity,
    series,
    rect,
    viewport,
    curveFit = null,
    autoFits = null,
    fit = null,
    baseSamples,
    originalByObject,
    impactFramesByObject,
  } = opts;
  const xSymbol = quantitySymbol(quantity.xLabel);
  const ySymbol = quantitySymbol(quantity.yLabel);
  const timePlot = quantity.id !== "y_x";

  const activeCurveFit =
    curveFit && quantity.fitTarget !== null && curveFit.target === quantity.fitTarget
      ? curveFit
      : null;
  const legacyFit =
    !activeCurveFit && fit && quantity.fitAxis !== null && fit.axis === quantity.fitAxis
      ? fit
      : null;

  // Prefer the emphasized smoothed/data series over a raw-overlay for the same object+frame
  const byKey = new Map<string, InspectedPoint>();
  const rawOverlayKeys = new Set<string>();

  // Pre-index original Y values by object+frame for honest residual computation
  const origYLookup = new Map<string, Map<number, number>>();
  const ensureOriginalMap = (objKey: string): Map<number, number> | null => {
    const existing = origYLookup.get(objKey);
    if (existing) return existing;
    const rows = originalByObject ? (originalByObject.get(objKey) ?? null) : (baseSamples ?? null);
    if (!rows) return null;
    const m = new Map<number, number>();
    for (const r of rows) {
      const yv = quantity.getY(r);
      if (yv !== null && Number.isFinite(yv)) m.set(r.frame, yv);
    }
    origYLookup.set(objKey, m);
    return m;
  };

  for (const ser of series) {
    const role = seriesRole(ser);
    const objKey = seriesObjectKey(ser);
    const cleanName = ser.label.replace(/ \(raw\)$/, "");
    const pts = seriesPoints(ser, quantity);
    const impactSet = impactFramesByObject?.get(objKey);
    const autoFit = matchingAutoFits(autoFits, quantity.fitTarget, new Set([objKey]))[0]?.fit;

    pts.forEach((p, idx) => {
      const pointKey = `${objKey}:${p.frame}`;
      if (role === "raw-overlay" && byKey.has(pointKey)) {
        // Already populated by primary/smoothed series
        return;
      }
      if (role !== "raw-overlay" && rawOverlayKeys.has(pointKey)) {
        // Upgrade raw-overlay entry to primary/smoothed entry
        rawOverlayKeys.delete(pointKey);
      }

      const detail = ser.details?.get(p.frame) ?? null;
      const rawY = detail ? detail.raw : role === "smoothed" ? null : p.y;
      const smoothedY =
        detail && detail.kind !== "position" && detail.status === "fit" ? detail.estimate : null;
      const sigmaY = detail ? detail.sigma : p.sy;
      const sigmaX = !timePlot ? p.sx : null;

      let fitY: number | null = null;
      let residual: number | null = null;
      let fitUnit: string | null = null;
      if (timePlot && (activeCurveFit || legacyFit || autoFit)) {
        const predicted = activeCurveFit
          ? evaluateCurveFit(activeCurveFit, p.t)
          : legacyFit
            ? evaluateFit(legacyFit, p.t)
            : evaluateAutoFit(autoFit!, p.t);
        if (predicted !== null && Number.isFinite(predicted)) {
          fitY = predicted;
          fitUnit = activeCurveFit?.unit ?? autoFit?.unit ?? "m";
          const origMap = ensureOriginalMap(objKey);
          const origY = origMap?.get(p.frame) ?? (role === "data" ? p.y : rawY);
          if (origY !== null && origY !== undefined && Number.isFinite(origY)) {
            residual = origY - predicted;
          }
        }
      }

      const entry: InspectedPoint = {
        key: pointKey,
        frame: p.frame,
        sampleIndex: idx,
        t: p.t,
        x: p.x,
        y: p.y,
        xUnit: quantity.xUnit,
        yUnit: quantity.yUnit,
        xSymbol,
        ySymbol,
        seriesId: ser.id,
        objectKey: objKey,
        trackName: cleanName,
        color: ser.color,
        rawY,
        smoothedY,
        sigmaY,
        sigmaX,
        status: detail?.status ?? null,
        windowUsed: detail && detail.status === "fit" ? detail.windowUsed : null,
        isImpactCandidate: impactSet?.has(p.frame) === true,
        fitY,
        residual,
        fitUnit,
        cx: dataToCanvasX(p.x, rect, viewport),
        cy: dataToCanvasY(p.y, rect, viewport),
      };

      byKey.set(pointKey, entry);
      if (role === "raw-overlay") rawOverlayKeys.add(pointKey);
    });
  }

  return [...byKey.values()];
}

/**
 * Builds inspectable points for a Simulation / Compare `PlotInput`.
 * Only samples inside (or within a modest margin of) the visible viewport are included
 * so interaction stays fast even with thousands of dense samples.
 */
export function buildSimInspectedPoints(opts: {
  input: PlotInput;
  rect: PlotRect;
  viewport: ViewportBounds;
  includeAll?: boolean;
}): InspectedPoint[] {
  const { input, rect, viewport, includeAll = false } = opts;
  const xSymbol = input.x.sym ? `${input.x.sym.base}${input.x.sym.sub ?? ""}` : (input.x.title ?? "x");
  const ySymbol = input.y.sym ? `${input.y.sym.base}${input.y.sym.sub ?? ""}` : (input.y.title ?? "y");
  const xSpan = viewport.xMax - viewport.xMin;
  const ySpan = viewport.yMax - viewport.yMin;
  const xLo = viewport.xMin - xSpan * 0.05;
  const xHi = viewport.xMax + xSpan * 0.05;
  const yLo = viewport.yMin - ySpan * 0.1;
  const yHi = viewport.yMax + ySpan * 0.1;

  const out: InspectedPoint[] = [];
  for (const ser of input.series) {
    const n = Math.min(ser.ts.length, ser.xs.length, ser.ys.length);
    for (let i = 0; i < n; i++) {
      const y = ser.ys[i];
      const x = ser.xs[i];
      const t = ser.ts[i];
      if (
        y === null ||
        y === undefined ||
        x === undefined ||
        t === undefined ||
        !Number.isFinite(y) ||
        !Number.isFinite(x) ||
        !Number.isFinite(t)
      ) {
        continue;
      }
      if (!includeAll && (x < xLo || x > xHi || y < yLo || y > yHi)) continue;
      out.push({
        key: `${ser.id}:${i}`,
        frame: null,
        sampleIndex: i,
        t,
        x,
        y,
        xUnit: input.x.unit,
        yUnit: input.y.unit,
        xSymbol,
        ySymbol,
        seriesId: ser.id,
        objectKey: ser.id,
        trackName: ser.label,
        color: ser.color,
        rawY: y,
        smoothedY: null,
        sigmaY: null,
        sigmaX: null,
        status: null,
        windowUsed: null,
        isImpactCandidate: false,
        fitY: null,
        residual: null,
        fitUnit: null,
        cx: dataToCanvasX(x, rect, viewport),
        cy: dataToCanvasY(y, rect, viewport),
      });
    }
  }
  return out;
}

/**
 * Finds the nearest measured point within `maxRadiusPx` of `(cx, cy)`.
 * Never invents or interpolates points across missing data.
 */
export function findNearestSnapPoint(
  points: readonly InspectedPoint[],
  cx: number,
  cy: number,
  maxRadiusPx = 24,
  preferObjectKey?: string | null
): InspectedPoint | null {
  let best: InspectedPoint | null = null;
  let bestScore = Infinity;

  for (const p of points) {
    const d = Math.hypot(p.cx - cx, p.cy - cy);
    if (d > maxRadiusPx) continue;
    // Slight preference for the currently active/pinned track when two points overlap closely
    const score = preferObjectKey && p.objectKey === preferObjectKey ? d - 0.5 : d;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

/**
 * Detects whether a hovered data X (on a time plot) falls on a missing measurement
 * or inside a missing-data gap, without inventing any value.
 */
export function detectMissingDataAtTime(
  samples: readonly Sample[] | null | undefined,
  quantity: QuantityDef,
  dataT: number,
  details?: ReadonlyMap<number, { status: MeasurementStatus }> | null
): MissingDataNotice | null {
  if (!samples || samples.length === 0 || quantity.xUnit !== "s") return null;

  // Find the nearest sample in time
  let nearest: Sample | null = null;
  let nearestDist = Infinity;
  let nearestIdx = -1;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const d = Math.abs(s.t_s - dataT);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = s;
      nearestIdx = i;
    }
  }
  if (!nearest || nearestIdx < 0) return null;

  // Estimate typical local frame step to know whether cursor is near this frame slot
  const prev = samples[nearestIdx - 1];
  const next = samples[nearestIdx + 1];
  const localDt =
    prev && next
      ? (next.t_s - prev.t_s) / 2
      : next
        ? next.t_s - nearest.t_s
        : prev
          ? nearest.t_s - prev.t_s
          : 0.05;
  if (nearestDist > Math.max(localDt * 0.75, 1e-6)) return null;

  const yVal = quantity.getY(nearest);
  if (yVal !== null && Number.isFinite(yVal)) return null;

  const detailStatus = details?.get(nearest.frame)?.status;
  if (nearest.position_m === null || detailStatus === "missing") {
    return {
      kind: "missing-frame",
      frame: nearest.frame,
      t: nearest.t_s,
      message: `Frame ${nearest.frame} · No mark (missing measurement)`,
    };
  }
  return {
    kind: "no-derivative",
    frame: nearest.frame,
    t: nearest.t_s,
    message: `Frame ${nearest.frame} · ${quantitySymbol(quantity.yLabel)} unavailable (gap or edge)`,
  };
}

/**
 * Moves to the previous (-1) or next (+1) actual measured point in the same track.
 * Skips missing data honestly (never fabricates intermediate points).
 */
export function stepInspectedPoint(
  allPoints: readonly InspectedPoint[],
  current: InspectedPoint | null,
  direction: -1 | 1,
  defaultObjectKey?: string | null
): InspectedPoint | null {
  if (allPoints.length === 0) return null;
  const targetObj = current?.objectKey ?? defaultObjectKey ?? allPoints[0]!.objectKey;
  const trackPts = allPoints
    .filter((p) => p.objectKey === targetObj)
    .sort((a, b) => a.t - b.t || (a.frame ?? a.sampleIndex) - (b.frame ?? b.sampleIndex));
  if (trackPts.length === 0) return null;

  if (!current) {
    return direction > 0 ? trackPts[0]! : trackPts[trackPts.length - 1]!;
  }

  const idx = trackPts.findIndex((p) => p.key === current.key);
  if (idx < 0) {
    // Find nearest by time
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < trackPts.length; i++) {
      const d = Math.abs(trackPts[i]!.t - current.t);
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = i;
      }
    }
    const nextIdx = Math.max(0, Math.min(trackPts.length - 1, bestIdx + direction));
    return trackPts[nextIdx]!;
  }

  const nextIdx = Math.max(0, Math.min(trackPts.length - 1, idx + direction));
  return trackPts[nextIdx]!;
}

/**
 * Derives clean physical units for a secant slope `Δy / Δx`.
 */
export function deriveSlopeUnit(yUnit: string, xUnit: string): string {
  const y = yUnit.trim();
  const x = xUnit.trim();
  if (!y && !x) return "";
  if (!x) return y;
  if (!y) return `1/${x}`;
  if (y === x) return ""; // dimensionless ratio, e.g. Δy / Δx (m/m)
  if (x === "s") {
    if (y === "m") return "m/s";
    if (y === "m/s") return "m/s²";
    if (y === "m/s²") return "m/s³";
    if (y === "px") return "px/s";
    if (y === "px/s") return "px/s²";
    if (y === "px/s²") return "px/s³";
    if (y === "rad") return "rad/s";
    if (y === "rad/s") return "rad/s²";
    if (y === "rad/s²") return "rad/s³";
    if (y === "kg·m/s") return "N";
    if (y === "J") return "W";
    if (y === "kg·m²/s") return "N·m";
  }
  return `${y}/${x}`;
}

/**
 * Computes differences (Δt, Δx, Δy) and secant slope between two selected measurements.
 * Slope is null (and `meaningfulSlope: false`) whenever Δx ≈ 0 or values are non-finite.
 */
export function compareInspectedPoints(
  a: InspectedPoint,
  b: InspectedPoint,
  allSamples?: readonly Sample[] | null
): PointComparison {
  const dt = b.t - a.t;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const meaningfulSlope = Number.isFinite(dx) && Number.isFinite(dy) && Math.abs(dx) > 1e-12;
  const slope = meaningfulSlope ? dy / dx : null;
  const slopeUnit = meaningfulSlope ? deriveSlopeUnit(a.yUnit, a.xUnit) : null;
  const slopeLabel = `Δ${a.ySymbol} / Δ${a.xSymbol}`;

  let hasGapBetween = false;
  if (allSamples && a.frame !== null && b.frame !== null) {
    const lo = Math.min(a.frame, b.frame);
    const hi = Math.max(a.frame, b.frame);
    for (const s of allSamples) {
      if (s.frame > lo && s.frame < hi && s.position_m === null) {
        hasGapBetween = true;
        break;
      }
    }
  }

  return {
    a,
    b,
    dt,
    dx,
    dy,
    slope,
    slopeUnit,
    slopeLabel,
    meaningfulSlope,
    hasGapBetween,
  };
}

/* --------------------------------------------------------------------------
 * Scientific clipboard formatting
 * -------------------------------------------------------------------------- */

export function formatPointClipboard(pt: InspectedPoint): string {
  const lines: string[] = [];
  const head = [
    pt.trackName,
    pt.frame !== null ? `Frame ${pt.frame}` : `Sample ${pt.sampleIndex}`,
    `t = ${formatMinus(pt.t, 4)} s`,
  ];
  lines.push(head.join(" · "));

  if (pt.xSymbol !== "t") {
    const xVal = pt.sigmaX !== null ? (formatWithSigma(pt.x, pt.sigmaX)?.text ?? formatSig(pt.x, 5)) : formatSig(pt.x, 5);
    lines.push(`${pt.xSymbol} = ${xVal}${pt.xUnit ? ` ${pt.xUnit}` : ""}`);
  }

  if (pt.smoothedY !== null) {
    if (pt.rawY !== null) {
      lines.push(`Raw ${pt.ySymbol} = ${formatSig(pt.rawY, 5)}${pt.yUnit ? ` ${pt.yUnit}` : ""}`);
    }
    const smVal = formatWithSigma(pt.smoothedY, pt.sigmaY, 5)?.text ?? formatSig(pt.smoothedY, 5);
    lines.push(`Smoothed ${pt.ySymbol} = ${smVal}${pt.yUnit ? ` ${pt.yUnit}` : ""}`);
  } else {
    const yVal = formatWithSigma(pt.y, pt.sigmaY, 5)?.text ?? formatSig(pt.y, 5);
    lines.push(`${pt.ySymbol} = ${yVal}${pt.yUnit ? ` ${pt.yUnit}` : ""}`);
  }

  if (pt.fitY !== null) {
    const unit = pt.fitUnit ?? pt.yUnit;
    lines.push(`Fit = ${formatSig(pt.fitY, 5)}${unit ? ` ${unit}` : ""}`);
    if (pt.residual !== null) {
      lines.push(`Residual = ${formatSig(pt.residual, 4)}${unit ? ` ${unit}` : ""}`);
    }
  }

  if (pt.status) {
    const statusLabel =
      pt.status === "fit" && pt.windowUsed
        ? `Status: fit (${pt.windowUsed}-point window)`
        : `Status: ${pt.status}`;
    lines.push(statusLabel);
  }
  if (pt.isImpactCandidate) {
    lines.push("Note: Potential velocity change (automatically inferred)");
  }
  return lines.join("\n");
}

export function formatComparisonClipboard(cmp: PointComparison): string {
  const labelPt = (pt: InspectedPoint) =>
    pt.frame !== null ? `Frame ${pt.frame} (t = ${formatMinus(pt.t, 4)} s)` : `t = ${formatMinus(pt.t, 4)} s`;
  const lines = [
    `Point A: ${labelPt(cmp.a)} · ${cmp.a.ySymbol} = ${formatSig(cmp.a.y, 5)} ${cmp.a.yUnit}`.trim(),
    `Point B: ${labelPt(cmp.b)} · ${cmp.b.ySymbol} = ${formatSig(cmp.b.y, 5)} ${cmp.b.yUnit}`.trim(),
    `Δt = ${formatSig(cmp.dt, 5)} s`,
  ];
  if (cmp.a.xSymbol !== "t") {
    lines.push(`Δ${cmp.a.xSymbol} = ${formatSig(cmp.dx, 5)} ${cmp.a.xUnit}`.trim());
  }
  lines.push(`Δ${cmp.a.ySymbol} = ${formatSig(cmp.dy, 5)} ${cmp.a.yUnit}`.trim());
  if (cmp.meaningfulSlope && cmp.slope !== null) {
    lines.push(
      `${cmp.slopeLabel} = ${formatSig(cmp.slope, 5)}${cmp.slopeUnit ? ` ${cmp.slopeUnit}` : ""}`
    );
  } else {
    lines.push(`${cmp.slopeLabel} = undefined (Δ${cmp.a.xSymbol} = 0)`);
  }
  if (cmp.hasGapBetween) {
    lines.push("Note: Missing measurements exist between Point A and Point B.");
  }
  return lines.join("\n");
}
