/**
 * Plot inputs for the Compare graphs: measured points (dots, in the object's color),
 * the model's smooth curve (ink line) and the residual strip, all read from one
 * `ExperimentComparison`.
 */
import type { PlotAxis, PlotResiduals, PlotSeriesData } from "../sim/plot/plotRenderer";
import type { ExperimentComparison } from "../sim/types";
import { denseSource, type CompareQuantity } from "./quantities";

export interface CompareSeries {
  measured: PlotSeriesData;
  model: PlotSeriesData;
  residuals: PlotResiduals | null;
  x: PlotAxis;
  y: PlotAxis;
  xRange: [number, number] | null;
  /** Combined y extent of measured and model values (for shared side-by-side scales). */
  yExtent: [number, number] | null;
  /** Number of measured points with a value. */
  measuredCount: number;
}

export function buildCompareSeries(
  c: ExperimentComparison,
  q: CompareQuantity,
  colors: { measured: string; model: string }
): CompareSeries {
  const f = q.factor ?? 1;
  const scale = (v: number | null) => (v === null ? null : v * f);
  const samples = c.samples;
  const n = samples.length;

  const ts = new Float64Array(n);
  const mx = new Float64Array(n);
  const my: (number | null)[] = new Array(n);
  const rr: (number | null)[] = new Array(n);
  let measuredCount = 0;
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    ts[i] = s.t_s;
    const obs = scale(q.observed(s));
    my[i] = obs;
    if (obs !== null) measuredCount++;
    rr[i] = scale(q.residual(s));
    if (q.path) {
      mx[i] = s.observed_position_m?.x ?? NaN;
    } else mx[i] = s.t_s;
  }

  const dense = denseSource(c);
  const len = dense.bodies?.length ?? dense.system?.length ?? 0;
  const dts = new Float64Array(len);
  const dxs = new Float64Array(len);
  const dys: (number | null)[] = new Array(len);
  for (let i = 0; i < len; i++) {
    const b = dense.bodies?.[i] ?? null;
    const sys = dense.system?.[i] ?? null;
    const t = b?.t_s ?? sys?.t_s ?? 0;
    dts[i] = t;
    dys[i] = scale(q.dense(b, sys));
    if (q.path) dxs[i] = b ? b.position_m.x : sys ? sys.com_position_m.x : NaN;
    else dxs[i] = t;
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const v of my) if (v !== null && Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  for (const v of dys) if (v !== null && Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));

  const t0 = n ? ts[0]! : 0;
  const t1 = n ? ts[n - 1]! : 1;
  const measured: PlotSeriesData = {
    id: "measured",
    label: "Measured",
    color: colors.measured,
    ts,
    xs: q.path ? mx : ts,
    ys: my,
    style: "dots",
  };
  const model: PlotSeriesData = {
    id: "model",
    label: "Model",
    color: colors.model,
    ts: dts,
    xs: q.path ? dxs : dts,
    ys: dys,
    style: "line",
    width: 1.75,
  };
  const residualUnit = q.path ? "m" : q.unit;
  return {
    measured,
    model,
    residuals: rr.some((v) => v !== null) ? { ts, xs: q.path ? mx : ts, rs: rr, unit: residualUnit, color: colors.measured } : null,
    x: q.path ? { sym: { base: "x" }, unit: "m" } : { sym: { base: "t" }, unit: "s" },
    y: { sym: q.sym, unit: q.unit },
    // A little air at both ends so the first and last measured dots aren't clipped
    xRange: q.path || t1 - t0 < 1e-9 ? null : [t0 - (t1 - t0) * 0.03, t1 + (t1 - t0) * 0.03],
    yExtent: Number.isFinite(lo) ? [lo, hi] : null,
    measuredCount,
  };
}
