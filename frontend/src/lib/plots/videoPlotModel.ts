/**
 * Shared plot-data builder for Video Analysis graphs (used by both the inline
 * GraphView and the enlarged GraphInspectorModal so rendering, smoothing,
 * uncertainties, impact markers, and export provenance stay identical).
 */
import type { MeasurementRow, Sample } from "../adapter/types";
import {
  estimateValue,
  measureSpec,
  quantityStatus,
  measurementSeries,
  resolveUncertaintyStyle,
  trackRows,
  withLengthUnit,
} from "../measure/measurements";
import type { LabSession } from "../state/store.svelte";
import { trackColor } from "../utils/palette";
import { matchingAutoFits, type ObjectAutoFit } from "./autoFit";
import type { GraphExportPayload } from "./graphExport";
import { seriesObjectKey, type PlotSeries, type StyleKeyItem } from "./graphRenderer";
import { extractImpactMarkers, type ImpactMarker } from "./inspection";
import { QUANTITY_MAP, type QuantityDef, type QuantityId } from "./metrics";
import type { ViewportBounds } from "./viewport";

export interface PlotObject {
  id: number;
  label: string;
  color: string;
  /** Original measurements (the `series` query); null without a scale. */
  original: Sample[] | null;
}

export interface VideoGraphPlot {
  /** With px units when there is no scale. */
  quantity: QuantityDef;
  series: PlotSeries[];
  /** Original measurements of the primary object: fits and ranges never use smoothed values. */
  baseSamples: Sample[] | undefined;
  /** Original measurements by object key, for honest per-object fit residuals. */
  originalByObject: Map<string, Sample[]>;
  uncertainty: "bars" | "band" | null;
  boundaries: { frame: number; t_s: number }[];
  /** Candidate abrupt velocity changes (`tracks[].impact_frames`), inferred automatically. */
  impactMarkers: ImpactMarker[];
  impactFramesByObject: Map<string, Set<number>>;
  caption: string | null;
  styleKey: StyleKeyItem[] | null;
  /** Plotted from the measurement view (as far as its rows are available). */
  measuring: boolean;
  /** At least one plotted series is a smoothed estimate. */
  smoothedShown: boolean;
  objectCount: number;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function plottedCount(q: QuantityDef, samples: readonly Sample[]): number {
  let n = 0;
  for (const s of samples) {
    const x = q.getX(s);
    const y = q.getY(s);
    if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) n += 1;
  }
  return n;
}

export function plotObjectsForDoc(doc: LabSession, dark: boolean): PlotObject[] {
  if (doc.analysisScope === "compare") {
    const list: PlotObject[] = [];
    for (const id of doc.selectedTrackIds) {
      const track = doc.snapshot.tracks.find((t) => t.id === id);
      if (!track) continue;
      list.push({
        id,
        label: track.name,
        color: trackColor(id, dark),
        original: doc.trackSeries[id]?.samples ?? null,
      });
    }
    return list;
  }
  return [
    {
      id: doc.activeTrackId,
      label: doc.activeTrack?.name ?? "Object 1",
      color: trackColor(doc.activeTrackId, dark),
      original: doc.primarySeries?.samples ?? null,
    },
  ];
}

export function buildVideoPlot(doc: LabSession, qid: QuantityId, dark: boolean): VideoGraphPlot {
  const pixelMode = doc.pixelMode;
  const lengthUnit: "m" | "px" = pixelMode ? "px" : "m";
  const usableMeasurements =
    doc.measurements && doc.measurements.length_unit === lengthUnit ? doc.measurements : null;
  const plotObjects = plotObjectsForDoc(doc, dark);
  const originalByObject = new Map<string, Sample[]>(
    plotObjects.flatMap((o) => (o.original ? [[String(o.id), o.original] as const] : []))
  );

  const trackNames = new Map<number, string>(doc.snapshot.tracks.map((t) => [t.id, t.name]));
  const impactTrackIds =
    doc.analysisScope === "system" ? doc.activeQueryTrackIds : plotObjects.map((o) => o.id);
  const allImpacts =
    QUANTITY_MAP[qid].xUnit === "s"
      ? extractImpactMarkers(usableMeasurements, impactTrackIds, trackNames)
      : [];
  const impactFramesByObject = new Map<string, Set<number>>();
  for (const im of allImpacts) {
    const key = String(im.trackId);
    let set = impactFramesByObject.get(key);
    if (!set) {
      set = new Set<number>();
      impactFramesByObject.set(key, set);
    }
    set.add(im.frame);
  }
  const impactMarkers = doc.showImpactMarkers ? allImpacts : [];

  if (doc.analysisScope === "system") {
    const series: PlotSeries[] = [];
    if (doc.primarySeries) {
      const names = doc.activeQueryTrackIds
        .map((id) => doc.snapshot.tracks.find((t) => t.id === id)?.name ?? `#${id}`)
        .join(" + ");
      series.push({
        id: "system",
        label: `System (${names})`,
        color: dark ? "#f2f2f4" : "#1d1d1f",
        samples: doc.primarySeries.samples,
      });
    }
    return {
      quantity: QUANTITY_MAP[qid],
      series,
      baseSamples: doc.primarySeries?.samples,
      originalByObject,
      uncertainty: null,
      boundaries: [],
      impactMarkers: [],
      impactFramesByObject,
      caption: null,
      styleKey: null,
      measuring: false,
      smoothedShown: false,
      objectCount: 1,
    };
  }

  const spec = measureSpec(qid);
  const measureWanted =
    doc.measurementView !== "raw" || doc.showUncertainty || pixelMode || doc.hasMeasurementBreaks;
  if (!measureWanted || !spec) {
    const series: PlotSeries[] = plotObjects.flatMap((o) =>
      o.original ? [{ id: String(o.id), label: o.label, color: o.color, samples: o.original }] : []
    );
    return {
      quantity: QUANTITY_MAP[qid],
      series,
      baseSamples: doc.primarySeries?.samples,
      originalByObject,
      uncertainty: null,
      boundaries: [],
      impactMarkers,
      impactFramesByObject,
      caption: null,
      styleKey: null,
      measuring: false,
      smoothedShown: false,
      objectCount: series.length,
    };
  }

  const quantity = withLengthUnit(QUANTITY_MAP[qid], lengthUnit);
  const view = doc.measurementView;
  const showSigma = doc.showUncertainty;
  const m = usableMeasurements;
  const breaks = m?.options.break_before ?? [];
  const series: PlotSeries[] = [];
  const measuredRows: MeasurementRow[][] = [];
  let primaryMain: PlotSeries | null = null;
  const noNoise: string[] = [];
  const noNoiseIds = new Set<string>();

  for (const o of plotObjects) {
    const rows = trackRows(m, o.id);
    if (!rows) {
      if (o.original) {
        series.push({ id: String(o.id), label: o.label, color: o.color, samples: o.original });
      }
      continue;
    }
    const list = measurementSeries({
      rows,
      quantity: qid,
      view,
      showSigma,
      id: String(o.id),
      label: o.label,
      color: o.color,
      breaks,
    });
    series.push(...list);
    measuredRows.push(rows);
    if (
      m &&
      m.options.position_sigma_px == null &&
      m.tracks.find((t) => t.track === o.id)?.position_sigma_px === null
    ) {
      noNoise.push(o.label);
      noNoiseIds.add(String(o.id));
    }
    const main = list.find((s) => s.role !== "raw-overlay") ?? null;
    if (main && (o.id === doc.activeTrackId || !primaryMain)) primaryMain = main;
  }

  let sigmaPoints = 0;
  let sigmaMissing = 0;
  let sigmaPoorFit = 0;
  let sigmaNoNoise = 0;
  for (const s of series) {
    if (!s.sigma) continue;
    const unestimated = noNoiseIds.has(s.id.replace(/:(raw|smoothed)$/, ""));
    for (const smp of s.samples) {
      const x = quantity.getX(smp);
      const y = quantity.getY(smp);
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (s.sigma.has(smp.frame)) sigmaPoints += 1;
      else if (unestimated) sigmaNoNoise += 1;
      else if (s.details?.get(smp.frame)?.status === "poor_fit") sigmaPoorFit += 1;
      else sigmaMissing += 1;
    }
  }
  const noNoiseNames = noNoise.join(", ");
  const sigmaDrawn = showSigma && sigmaPoints > 0;
  const uncertainty = sigmaDrawn
    ? resolveUncertaintyStyle(
        doc.uncertaintyStyle,
        primaryMain ? plottedCount(quantity, primaryMain.samples) : sigmaPoints
      )
    : null;

  const boundaries: { frame: number; t_s: number }[] = [];
  const firstRows = measuredRows[0];
  if (quantity.xUnit === "s" && breaks.length > 0 && firstRows) {
    const times = new Map(firstRows.map((r) => [r.frame, r.t_s] as const));
    for (const f of breaks) {
      const t = times.get(f);
      if (t !== undefined) boundaries.push({ frame: f, t_s: t });
    }
  }

  const smoothedShown = series.some((s) => s.role === "smoothed");
  const heldShown = series.some((s) => s.role === "smoothed" && (s.heldRaw?.size ?? 0) > 0);

  let caption: string | null = null;
  if (measuredRows.length > 0) {
    if (spec.kind === "position") {
      if (showSigma && sigmaPoints === 0 && sigmaMissing + sigmaPoorFit + sigmaNoNoise > 0) {
        caption = "±1σ unavailable · position noise could not be estimated";
      } else if (showSigma && sigmaNoNoise > 0) {
        caption = `±1σ unavailable for ${noNoiseNames} · position noise could not be estimated`;
      } else if (view !== "raw") {
        caption = "Positions are the original marks · smoothing applies to velocity and acceleration";
      } else if (showSigma && sigmaMissing > 0) {
        caption = "±1σ unavailable near edges and gaps";
      }
    } else if (view === "raw") {
      if (showSigma) caption = "±1σ is estimated for smoothed values · choose Smoothed or Both";
    } else {
      let poorFit = 0;
      let unverified = 0;
      let fitted = 0;
      for (const rows of measuredRows) {
        for (const r of rows) {
          if (estimateValue(r, spec) === null) continue;
          const status = quantityStatus(r, spec.kind);
          if (status === "poor_fit") poorFit += 1;
          else if (status === "unverified") unverified += 1;
          else if (status === "fit") fitted += 1;
        }
      }
      const sigmaNote = !showSigma
        ? null
        : sigmaPoints === 0
          ? "±1σ unavailable"
          : sigmaMissing > 0
            ? "±1σ unavailable near edges and gaps"
            : null;
      if (poorFit > 0) {
        const kept = `${plural(poorFit, "point")} kept raw`;
        caption = sigmaNote
          ? `${kept} (poor fit) · ${sigmaNote}`
          : showSigma
            ? `${kept} (poor fit), without ±1σ`
            : `${kept} · smoothing withheld (poor fit)`;
        if (noNoise.length > 0 && fitted > 0) {
          caption = `${caption} · none for ${noNoiseNames} (noise not estimated)`;
        }
      } else if (fitted === 0 && unverified > 0) {
        caption = "Smoothing withheld · position noise could not be estimated";
      } else if (noNoise.length > 0) {
        caption = `Smoothing withheld for ${noNoiseNames} · position noise could not be estimated`;
      } else {
        caption = sigmaNote;
      }
    }
  }

  const key: StyleKeyItem[] = [];
  if (spec.kind !== "position" && smoothedShown) {
    if (view === "both") key.push("raw");
    key.push("smoothed");
    if (heldShown) key.push("held");
  }
  if (sigmaDrawn) key.push("sigma");

  return {
    quantity,
    series,
    baseSamples: doc.primarySeries?.samples,
    originalByObject,
    uncertainty,
    boundaries,
    impactMarkers,
    impactFramesByObject,
    caption,
    styleKey: key.length > 0 ? key : null,
    measuring: true,
    smoothedShown,
    objectCount: plotObjects.length,
  };
}

function noteNum(v: number, sig = 3): string {
  return String(Number(v.toPrecision(sig)));
}

export function buildVideoExportNotes(
  doc: LabSession,
  p: VideoGraphPlot,
  fitDrawn: boolean
): string[] {
  const notes: string[] = [];
  const lengthUnit: "m" | "px" = doc.pixelMode ? "px" : "m";
  const usableMeasurements =
    doc.measurements && doc.measurements.length_unit === lengthUnit ? doc.measurements : null;

  if (doc.pixelMode) notes.push("Uncalibrated: pixels · origin at the frame's bottom-left, y up");
  if (p.impactMarkers.length > 0) {
    notes.push("Dashed Δv? markers indicate potential velocity changes (automatically inferred)");
  }
  if (!p.measuring) return notes;
  const opts = usableMeasurements?.options ?? null;
  const steps = doc.snapshot.clip.stride > 1 ? "steps" : "frames";
  if (p.smoothedShown) {
    const w = opts?.window ?? doc.measurementSettings.window;
    const kind = measureSpec(p.quantity.id)?.kind;
    notes.push(
      kind === "velocity"
        ? "Smoothed using every mark between gaps, with sudden changes kept"
        : `Smoothed with local fits · window up to ${w} ${steps}`
    );
  }
  if (p.uncertainty) {
    const parts = ["±1σ estimates (not guaranteed accuracy)"];
    if (opts) {
      if (opts.position_sigma_px != null) {
        parts.push(`position noise ${noteNum(opts.position_sigma_px)} px`);
      } else {
        const est = usableMeasurements?.tracks.find((t) => t.track === doc.activeTrackId);
        if (p.objectCount === 1 && est?.position_sigma_px != null) {
          parts.push(`position noise ≈ ${noteNum(est.position_sigma_px, 2)} px (estimated)`);
        }
      }
      if (opts.scale_sigma_fraction > 0)
        parts.push(`scale ±${noteNum(opts.scale_sigma_fraction * 100)}%`);
      if (opts.time_sigma_fraction > 0)
        parts.push(`timing ±${noteNum(opts.time_sigma_fraction * 100)}%`);
    }
    notes.push(parts.join(" · "));
  }
  if (fitDrawn && doc.measurementView !== "raw") notes.push("Fit uses the original measurements");
  if (p.caption) notes.push(p.caption);
  if (p.boundaries.length > 0) {
    const frames = p.boundaries.map((b) => b.frame).join(", ");
    notes.push(
      `Segment break${p.boundaries.length === 1 ? "" : "s"} at frame${p.boundaries.length === 1 ? "" : "s"} ${frames}`
    );
  }
  return notes;
}

/** Automatic fits drawn on a plot, in the order of its objects. */
export function shownAutoFits(doc: LabSession, p: VideoGraphPlot): ObjectAutoFit[] {
  if (!doc.fitConfig.enabled || doc.fitConfig.model !== "Auto") return [];
  return matchingAutoFits(
    doc.autoFits,
    p.quantity.fitTarget,
    new Set(p.series.map(seriesObjectKey))
  );
}

export function buildVideoExportPayload(
  doc: LabSession,
  p: VideoGraphPlot,
  opts: {
    includeFit?: boolean;
    viewport?: ViewportBounds | null;
    showGrid?: boolean;
    showMarkers?: boolean;
  } = {}
): GraphExportPayload {
  const scopeText =
    doc.analysisScope === "system"
      ? "System (center of mass)"
      : doc.analysisScope === "compare"
        ? "Object comparison"
        : (doc.activeTrack?.name ?? "Object 1");
  const fitApplies = p.quantity.fitTarget !== null;
  const curveFit =
    opts.includeFit !== false &&
    doc.fitConfig.enabled &&
    fitApplies &&
    doc.curveFitResult?.target === p.quantity.fitTarget
      ? doc.curveFitResult
      : null;
  const autoFits = opts.includeFit !== false ? shownAutoFits(doc, p) : [];

  return {
    experimentTitle: doc.title,
    subtitle: scopeText,
    quantity: p.quantity,
    series: p.series,
    fit: null,
    curveFit,
    autoFits,
    fitRange:
      doc.fitConfig.first !== null && doc.fitConfig.last !== null
        ? { first: doc.fitConfig.first, last: doc.fitConfig.last }
        : null,
    baseSamples: p.baseSamples,
    uncertainty: p.uncertainty,
    boundaries: p.boundaries,
    impactMarkers: p.impactMarkers,
    styleKey: p.styleKey,
    notes: buildVideoExportNotes(doc, p, curveFit !== null || autoFits.length > 0),
    viewport: opts.viewport ?? null,
    showGrid: opts.showGrid,
    showMarkers: opts.showMarkers,
  };
}
