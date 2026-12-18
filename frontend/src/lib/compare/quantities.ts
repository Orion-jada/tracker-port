/**
 * Quantities the Compare workspace can plot. Every number comes from Rust:
 * measured and predicted values and their residuals from `ExperimentComparison.samples`,
 * the smooth model curve from `dense_simulation`. Only unit display (rad → °) happens here.
 */
import type { Sym } from "../sim/quantities";
import type {
  BodySample,
  ComparisonSample,
  ComparisonStats,
  ExperimentComparison,
  SimulationResult,
  SystemSample,
} from "../sim/types";

const DEG = 180 / Math.PI;

export type CompareQuantityId = "y" | "x" | "path" | "vy" | "vx" | "ay" | "ax" | "K" | "theta" | "omega";

export interface CompareQuantity {
  id: CompareQuantityId;
  /** Menu and pane title. */
  title: string;
  sym: Sym;
  unit: string;
  /** Plotted against x instead of time (the trajectory). */
  path?: boolean;
  /** Stats row for this quantity. */
  stat: keyof ComparisonStats | null;
  /** Display factor applied to Rust's SI value (rad → ° only). */
  factor?: number;
  observed(s: ComparisonSample): number | null;
  predicted(s: ComparisonSample): number | null;
  residual(s: ComparisonSample): number | null;
  /** Smooth model curve from the dense run, for one body or the system center of mass. */
  dense(b: BodySample | null, sys: SystemSample | null): number | null;
  /** Only offered when the comparison carries this quantity. */
  available?(c: ExperimentComparison): boolean;
}

const n = (v: number | null | undefined): number | null => (v === null || v === undefined || !Number.isFinite(v) ? null : v);

export const COMPARE_QUANTITIES: CompareQuantity[] = [
  {
    id: "y",
    title: "Position y",
    sym: { base: "y" },
    unit: "m",
    stat: "y",
    observed: (s) => n(s.observed_position_m?.y),
    predicted: (s) => s.predicted_position_m.y,
    residual: (s) => n(s.residual_position_m?.y),
    dense: (b, sys) => (b ? b.position_m.y : sys ? sys.com_position_m.y : null),
  },
  {
    id: "x",
    title: "Position x",
    sym: { base: "x" },
    unit: "m",
    stat: "x",
    observed: (s) => n(s.observed_position_m?.x),
    predicted: (s) => s.predicted_position_m.x,
    residual: (s) => n(s.residual_position_m?.x),
    dense: (b, sys) => (b ? b.position_m.x : sys ? sys.com_position_m.x : null),
  },
  {
    id: "path",
    title: "Path y vs x",
    sym: { base: "y" },
    unit: "m",
    path: true,
    stat: "position_2d",
    observed: (s) => n(s.observed_position_m?.y),
    predicted: (s) => s.predicted_position_m.y,
    residual: (s) => n(s.position_error_m),
    dense: (b, sys) => (b ? b.position_m.y : sys ? sys.com_position_m.y : null),
  },
  {
    id: "vy",
    title: "Velocity vy",
    sym: { base: "v", sub: "y" },
    unit: "m/s",
    stat: "vy",
    observed: (s) => n(s.observed_velocity_m_s?.y),
    predicted: (s) => s.predicted_velocity_m_s.y,
    residual: (s) => n(s.residual_velocity_m_s?.y),
    dense: (b, sys) => (b ? b.velocity_m_s.y : sys ? sys.com_velocity_m_s.y : null),
  },
  {
    id: "vx",
    title: "Velocity vx",
    sym: { base: "v", sub: "x" },
    unit: "m/s",
    stat: "vx",
    observed: (s) => n(s.observed_velocity_m_s?.x),
    predicted: (s) => s.predicted_velocity_m_s.x,
    residual: (s) => n(s.residual_velocity_m_s?.x),
    dense: (b, sys) => (b ? b.velocity_m_s.x : sys ? sys.com_velocity_m_s.x : null),
  },
  {
    id: "ay",
    title: "Acceleration ay",
    sym: { base: "a", sub: "y" },
    unit: "m/s²",
    stat: "ay",
    observed: (s) => n(s.observed_acceleration_m_s2?.y),
    predicted: (s) => s.predicted_acceleration_m_s2.y,
    residual: (s) => n(s.residual_acceleration_m_s2?.y),
    dense: (b, sys) => (b ? b.acceleration_m_s2.y : sys ? sys.com_acceleration_m_s2.y : null),
  },
  {
    id: "ax",
    title: "Acceleration ax",
    sym: { base: "a", sub: "x" },
    unit: "m/s²",
    stat: "ax",
    observed: (s) => n(s.observed_acceleration_m_s2?.x),
    predicted: (s) => s.predicted_acceleration_m_s2.x,
    residual: (s) => n(s.residual_acceleration_m_s2?.x),
    dense: (b, sys) => (b ? b.acceleration_m_s2.x : sys ? sys.com_acceleration_m_s2.x : null),
  },
  {
    id: "K",
    title: "Kinetic energy",
    sym: { base: "K" },
    unit: "J",
    stat: "kinetic_j",
    observed: (s) => n(s.observed_kinetic_j),
    predicted: (s) => s.predicted_kinetic_j,
    residual: (s) => n(s.residual_kinetic_j),
    dense: (b, sys) => (b ? b.kinetic_j : sys ? sys.kinetic_j : null),
    available: (c) => !!c.stats.kinetic_j,
  },
  {
    id: "theta",
    title: "Angle θ",
    sym: { base: "θ" },
    unit: "°",
    factor: DEG,
    stat: "angle_rad",
    observed: (s) => n(s.observed_angle_rad),
    predicted: (s) => n(s.predicted_angle_rad),
    residual: (s) => n(s.residual_angle_rad),
    dense: (b) => n(b?.angle_rad),
    available: (c) => !!c.stats.angle_rad,
  },
  {
    id: "omega",
    title: "Angular velocity ω",
    sym: { base: "ω" },
    unit: "°/s",
    factor: DEG,
    stat: "omega_rad_s",
    observed: (s) => n(s.observed_omega_rad_s),
    predicted: (s) => n(s.predicted_omega_rad_s),
    residual: (s) => n(s.residual_omega_rad_s),
    dense: (b) => n(b?.omega_rad_s),
    available: (c) => !!c.stats.omega_rad_s,
  },
];

export const COMPARE_QUANTITY: Record<CompareQuantityId, CompareQuantity> = Object.fromEntries(
  COMPARE_QUANTITIES.map((q) => [q.id, q])
) as Record<CompareQuantityId, CompareQuantity>;

export function availableCompareQuantities(c: ExperimentComparison | null): CompareQuantity[] {
  if (!c) return COMPARE_QUANTITIES.filter((q) => !q.available);
  return COMPARE_QUANTITIES.filter((q) => (q.available ? q.available(c) : true));
}

/** The dense model run's samples for the compared body (or the system for "com"). */
export function denseSource(c: ExperimentComparison): { bodies: BodySample[] | null; system: SystemSample[] | null; run: SimulationResult } {
  const run = c.dense_simulation ?? c.simulation;
  if (c.compared_body_id === "com") return { bodies: null, system: run.system, run };
  const body = run.bodies.find((b) => b.id === c.compared_body_id) ?? run.bodies[0] ?? null;
  return { bodies: body?.samples ?? null, system: null, run };
}

/** Stats rows, in reading order, with captions. */
export const STAT_ROWS: { key: keyof ComparisonStats; title: string; sym: Sym; factor?: number; unit?: string }[] = [
  { key: "position_2d", title: "Position", sym: { base: "|Δr|" } },
  { key: "x", title: "Position", sym: { base: "x" } },
  { key: "y", title: "Position", sym: { base: "y" } },
  { key: "vx", title: "Velocity", sym: { base: "v", sub: "x" } },
  { key: "vy", title: "Velocity", sym: { base: "v", sub: "y" } },
  { key: "ax", title: "Acceleration", sym: { base: "a", sub: "x" } },
  { key: "ay", title: "Acceleration", sym: { base: "a", sub: "y" } },
  { key: "kinetic_j", title: "Kinetic energy", sym: { base: "K" } },
  { key: "angle_rad", title: "Angle", sym: { base: "θ" }, factor: DEG, unit: "°" },
  { key: "omega_rad_s", title: "Angular velocity", sym: { base: "ω" }, factor: DEG, unit: "°/s" },
];
