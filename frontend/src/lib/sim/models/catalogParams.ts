/**
 * Inspector fields generated from `sim_catalog` parameter metadata, so models added to
 * the Rust catalog get a working inspector before a hand-tuned view exists.
 */
import type { ModelCatalogEntry, ModelType, SimCatalog } from "../types";
import type { NumberParam, ParamSection } from "./types";

let catalog: SimCatalog | null = null;

export function setCatalog(c: SimCatalog): void {
  catalog = c;
}

export function getCatalog(): SimCatalog | null {
  return catalog;
}

export function catalogEntry(type: ModelType): ModelCatalogEntry | null {
  return catalog?.models.find((m) => m.model_type === type) ?? null;
}

const SUB = /^(.*?)([₀-₉ₐ-ₜ]+|_\{?([a-z0-9]+)\}?)$/;

function symbolFromLabel(label: string): { base: string; sub?: string } {
  const last = label.trim().split(/\s+/).pop() ?? label;
  const m = SUB.exec(last);
  if (m && m[1]) {
    const raw = m[3] ?? m[2]!;
    const sub = raw.replace(/[₀-₉]/g, (c) => String(c.charCodeAt(0) - 0x2080)).replace(/[ₐₑₒₓₔₕₖₗₘₙₚₛₜ]/g, (c) => "aeoxəhklmnpst"["ₐₑₒₓₔₕₖₗₘₙₚₛₜ".indexOf(c)] ?? c);
    return { base: m[1], sub };
  }
  return { base: last.length <= 3 ? last : label.charAt(0) };
}

function niceMax(def: number): number {
  const v = Math.abs(def);
  if (v === 0) return 1;
  const p = Math.pow(10, Math.ceil(Math.log10(v * 4)));
  return p;
}

export function catalogNumberParams(type: ModelType, skip: string[] = []): NumberParam[] {
  const entry = catalogEntry(type);
  if (!entry) return [];
  return entry.parameters
    .filter((p) => !skip.includes(p.key))
    .map((p): NumberParam => {
      const isAngle = p.unit === "rad";
      const min = p.min ?? (p.default_value < 0 ? -niceMax(p.default_value) : 0);
      const max = p.max ?? niceMax(p.default_value);
      const span = Math.abs(max - min);
      const digits = span >= 100 ? 0 : span >= 10 ? 1 : span >= 1 ? 2 : 3;
      return {
        kind: "number",
        path: p.key,
        label: p.label.replace(/\s+\S+$/, "") || p.label,
        sym: symbolFromLabel(p.label),
        unit: isAngle ? "°" : p.unit,
        min: isAngle ? (min * 180) / Math.PI : min,
        max: isAngle ? (max * 180) / Math.PI : max,
        step: Math.pow(10, -digits),
        digits,
        hardMin: p.min ?? undefined,
        hardMax: p.max ?? undefined,
        hint: p.description,
        log: min > 0 && max / Math.max(min, 1e-12) > 1e3,
      };
    });
}

export function catalogSections(type: ModelType, title = "Parameters", skip: string[] = []): ParamSection[] {
  const params = catalogNumberParams(type, skip);
  return params.length ? [{ id: "parameters", title, params }] : [];
}
