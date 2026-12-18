/** Build plot series from a Rust result for a graph spec. Values are read, never derived. */
import type { BodyInfo, BodyTrack } from "../models/types";
import { QUANTITY_BY_ID, type GraphSpec, type QuantityId, type SimQuantity } from "../quantities";
import { bodyColor, type SceneTheme } from "../scene/theme";
import type { SimulationResult } from "../types";
import type { PlotAxis, PlotSeriesData } from "./plotRenderer";

let version = 0;

export interface BuiltPlot {
  series: PlotSeriesData[];
  x: PlotAxis;
  y: PlotAxis;
  version: number;
}

/** Colors for quantities that appear together on one plot (energy, components). */
function quantityColor(id: QuantityId, th: SceneTheme, fallback: string): string {
  switch (id) {
    case "K":
    case "sys_K":
      return th.vector.velocity;
    case "U":
    case "sys_U":
    case "Uc":
      return th.vector.gravity;
    case "Ul":
      return th.vector.magnetic;
    case "E":
    case "sys_E":
    case "Ustored":
      return th.ink;
    case "sys_Q":
      return th.vector.friction;
    case "vr":
      return th.vector.friction;
    case "vc":
      return th.vector.gravity;
    case "vl":
      return th.vector.magnetic;
    case "vsrc":
      return th.ink;
    case "i":
    case "q":
      return th.vector.electric;
    default:
      return fallback;
  }
}

function source(q: SimQuantity): "body" | "system" | "circuit" {
  if (q.body) return "body";
  if (q.system) return "system";
  return "circuit";
}

export function availableQuantities(result: SimulationResult | null, body: number): QuantityId[] {
  if (!result) return [];
  const out: QuantityId[] = [];
  const s = result.bodies[body]?.samples[0];
  const sys = result.system[0];
  const c = result.circuit?.[0];
  for (const q of Object.values(QUANTITY_BY_ID)) {
    if (q.id === "t") continue;
    if (q.body && s) {
      const v = q.body(s);
      if (v !== null && v !== undefined && Number.isFinite(v)) out.push(q.id);
    } else if (q.system && sys && result.bodies.length > 1) {
      const v = q.system(sys);
      if (v !== null && v !== undefined && Number.isFinite(v)) out.push(q.id);
    } else if (q.circuit && c) {
      const v = q.circuit(c);
      if (v !== null && v !== undefined && Number.isFinite(v)) out.push(q.id);
    }
  }
  return out;
}

export function buildPlot(
  spec: GraphSpec,
  result: SimulationResult | null,
  tracks: BodyTrack[],
  bodies: BodyInfo[],
  selected: number,
  th: SceneTheme
): BuiltPlot {
  const series: PlotSeriesData[] = [];
  const xq = QUANTITY_BY_ID[spec.x];
  const ys = spec.y.map((id) => QUANTITY_BY_ID[id]);
  const multiQuantity = ys.length > 1;
  const units = new Set(ys.map((q) => q.unit));
  const x: PlotAxis = { sym: xq.sym, unit: xq.unit };
  const first = ys[0]!;
  const y: PlotAxis = multiQuantity
    ? { sym: null, unit: units.size === 1 ? first.unit : "", title: spec.title }
    : { sym: first.sym, unit: first.unit };
  if (!result) return { series, x, y, version: ++version };

  const fromArray = <S extends { t_s: number }>(samples: S[], get: (s: S) => number | null | undefined) => {
    const out = new Float64Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const v = get(samples[i]!);
      out[i] = v === null || v === undefined ? NaN : v;
    }
    return out;
  };

  const bodyList = multiQuantity || bodies.length <= 1 ? [bodies[selected] ?? bodies[0]].filter(Boolean) as BodyInfo[] : bodies.filter((b) => !b.fixed);

  ys.forEach((q, qi) => {
    const src = source(q);
    if (src === "body") {
      for (const b of bodyList) {
        const tr = tracks[b.index];
        if (!tr) continue;
        const ts = tr.times;
        const yv = fromArray(tr.samples, q.body!);
        const xv = spec.x === "t" ? ts : xq.body ? fromArray(tr.samples, xq.body) : ts;
        const base = bodyColor(b.slot, th.dark);
        const color = multiQuantity ? quantityColor(q.id, th, qi === 0 ? base : th.inkSoft) : base;
        series.push({
          id: `${q.id}:${b.index}`,
          label: multiQuantity ? q.title : b.name,
          sym: multiQuantity ? q.sym : undefined,
          color,
          ts,
          xs: xv,
          ys: yv,
          style: multiQuantity && qi > 0 && color === base ? "dashed" : "line",
        });
      }
    } else if (src === "system") {
      const sys = result.system;
      const ts = fromArray(sys, (s) => s.t_s);
      const xv = spec.x === "t" ? ts : xq.system ? fromArray(sys, xq.system) : ts;
      series.push({
        id: q.id,
        label: bodies.length > 1 ? `${q.title}` : q.title,
        sym: q.sym,
        color: quantityColor(q.id, th, th.ink),
        ts,
        xs: xv,
        ys: fromArray(sys, q.system!),
        style: "line",
        width: 2,
      });
    } else if (result.circuit) {
      const c = result.circuit;
      const ts = fromArray(c, (s) => s.t_s);
      const xv = spec.x === "t" ? ts : xq.circuit ? fromArray(c, xq.circuit) : ts;
      series.push({ id: q.id, label: q.title, sym: q.sym, color: quantityColor(q.id, th, th.ink), ts, xs: xv, ys: fromArray(c, q.circuit!), style: "line" });
    }
  });
  // Single quantity, one body: legend unnecessary; several bodies: label by body
  return { series, x, y, version: ++version };
}
