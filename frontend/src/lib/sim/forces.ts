/**
 * Force components for free-body diagrams. Only forces the engine reports are drawn:
 * the per-sample net force always, and individual forces from Rust when available. A
 * partial diagram assembled from scalar metrics would be wrong whenever the friction
 * state changes, and rebuilding the forces here would duplicate the engine's physics.
 */
import type { VectorKind } from "./scene/theme";
import type { BodySample, PhysicsModel, Point } from "./types";

export interface ForceComponent {
  kind: VectorKind;
  label: { base: string; sub?: string };
  /** Newtons, world axes */
  vec: Point;
  /** Where the arrow starts relative to the body: its center or its contact point. */
  at: "center" | "contact";
}

const KIND_MAP: Record<string, VectorKind> = {
  gravity: "gravity",
  weight: "gravity",
  normal: "normal",
  friction: "friction",
  static_friction: "friction",
  kinetic_friction: "friction",
  tension: "tension",
  spring: "spring",
  drag: "drag",
  linear_drag: "drag",
  quadratic_drag: "drag",
  applied: "applied",
  drive: "applied",
  electric: "electric",
  magnetic: "magnetic",
};

const LABELS: Partial<Record<VectorKind, { base: string; sub?: string }>> = {
  gravity: { base: "F", sub: "g" },
  normal: { base: "N" },
  friction: { base: "f" },
  tension: { base: "T" },
  spring: { base: "F", sub: "s" },
  drag: { base: "F", sub: "d" },
  applied: { base: "F", sub: "a" },
  electric: { base: "F", sub: "E" },
  magnetic: { base: "F", sub: "B" },
};

export function forceComponents(_model: PhysicsModel, sample: BodySample | null, _metrics: Record<string, number>): ForceComponent[] {
  if (!sample) return [];
  const out: ForceComponent[] = [];
  const wire = sample.forces;
  if (Array.isArray(wire) && wire.length) {
    for (const f of wire) {
      const kind = KIND_MAP[f.kind] ?? "applied";
      const label = f.kind === "field" ? { base: "F" } : LABELS[kind] ?? { base: "F" };
      out.push({ kind, label, vec: f.force_n, at: f.application });
    }
    return out;
  }
  return out;
}

export function netForce(sample: BodySample | null): Point | null {
  return sample ? sample.force_n : null;
}
