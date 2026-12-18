/**
 * Plot and readout quantities. Each one only reads a field Rust returned; none derive
 * new physics. Angles stay in radians on the wire and are shown in degrees only where a
 * quantity says so (a unit conversion, not a calculation of physics).
 */
import type { BodySample, CircuitSample, SystemSample } from "./types";

export interface Sym {
  base: string;
  sub?: string;
}

export type QuantityGroup =
  | "Position"
  | "Velocity"
  | "Acceleration"
  | "Force & momentum"
  | "Energy"
  | "Rotation"
  | "Along the incline"
  | "Circuit";

export interface SimQuantity {
  id: QuantityId;
  title: string;
  sym: Sym;
  unit: string;
  group: QuantityGroup;
  body?: (s: BodySample) => number | null;
  system?: (s: SystemSample) => number | null;
  circuit?: (s: CircuitSample) => number | null;
}

export type QuantityId =
  | "t"
  | "x"
  | "y"
  | "vx"
  | "vy"
  | "speed"
  | "ax"
  | "ay"
  | "Fx"
  | "Fy"
  | "px"
  | "py"
  | "K"
  | "U"
  | "E"
  | "L"
  | "theta"
  | "omega"
  | "alpha"
  | "torque"
  | "s"
  | "vs"
  | "as"
  | "sys_px"
  | "sys_K"
  | "sys_U"
  | "sys_E"
  | "sys_Q"
  | "sys_comx"
  | "q"
  | "i"
  | "vr"
  | "vc"
  | "vl"
  | "vsrc"
  | "Uc"
  | "Ul"
  | "Ustored";

const nz = (v: number | null | undefined): number | null =>
  v === null || v === undefined || !Number.isFinite(v) ? null : v;
const DEG = 180 / Math.PI;

export const QUANTITIES: SimQuantity[] = [
  { id: "t", title: "Time", sym: { base: "t" }, unit: "s", group: "Position", body: (s) => s.t_s, system: (s) => s.t_s, circuit: (s) => s.t_s },
  { id: "x", title: "Position x", sym: { base: "x" }, unit: "m", group: "Position", body: (s) => s.position_m.x },
  { id: "y", title: "Position y", sym: { base: "y" }, unit: "m", group: "Position", body: (s) => s.position_m.y },
  { id: "vx", title: "Velocity vx", sym: { base: "v", sub: "x" }, unit: "m/s", group: "Velocity", body: (s) => s.velocity_m_s.x },
  { id: "vy", title: "Velocity vy", sym: { base: "v", sub: "y" }, unit: "m/s", group: "Velocity", body: (s) => s.velocity_m_s.y },
  { id: "speed", title: "Speed", sym: { base: "v" }, unit: "m/s", group: "Velocity", body: (s) => s.speed_m_s },
  { id: "ax", title: "Acceleration ax", sym: { base: "a", sub: "x" }, unit: "m/s²", group: "Acceleration", body: (s) => s.acceleration_m_s2.x },
  { id: "ay", title: "Acceleration ay", sym: { base: "a", sub: "y" }, unit: "m/s²", group: "Acceleration", body: (s) => s.acceleration_m_s2.y },
  { id: "Fx", title: "Net force Fx", sym: { base: "F", sub: "x" }, unit: "N", group: "Force & momentum", body: (s) => s.force_n.x },
  { id: "Fy", title: "Net force Fy", sym: { base: "F", sub: "y" }, unit: "N", group: "Force & momentum", body: (s) => s.force_n.y },
  { id: "px", title: "Momentum px", sym: { base: "p", sub: "x" }, unit: "kg·m/s", group: "Force & momentum", body: (s) => s.momentum_kg_m_s.x },
  { id: "py", title: "Momentum py", sym: { base: "p", sub: "y" }, unit: "kg·m/s", group: "Force & momentum", body: (s) => s.momentum_kg_m_s.y },
  { id: "K", title: "Kinetic energy", sym: { base: "K" }, unit: "J", group: "Energy", body: (s) => s.kinetic_j },
  { id: "U", title: "Potential energy", sym: { base: "U" }, unit: "J", group: "Energy", body: (s) => s.potential_j },
  { id: "E", title: "Total energy", sym: { base: "E" }, unit: "J", group: "Energy", body: (s) => s.total_energy_j },
  { id: "L", title: "Angular momentum", sym: { base: "L" }, unit: "kg·m²/s", group: "Rotation", body: (s) => s.angular_momentum_kg_m2_s },
  { id: "theta", title: "Angle θ", sym: { base: "θ" }, unit: "°", group: "Rotation", body: (s) => (nz(s.angle_rad) === null ? null : s.angle_rad! * DEG) },
  { id: "omega", title: "Angular velocity ω", sym: { base: "ω" }, unit: "rad/s", group: "Rotation", body: (s) => nz(s.omega_rad_s) },
  { id: "alpha", title: "Angular acceleration α", sym: { base: "α" }, unit: "rad/s²", group: "Rotation", body: (s) => nz(s.alpha_rad_s2) },
  { id: "torque", title: "Torque τ", sym: { base: "τ" }, unit: "N·m", group: "Rotation", body: (s) => nz(s.torque_n_m) },
  { id: "s", title: "Distance along incline s", sym: { base: "s" }, unit: "m", group: "Along the incline", body: (s) => nz(s.incline_s_m) },
  { id: "vs", title: "Velocity along incline", sym: { base: "v", sub: "s" }, unit: "m/s", group: "Along the incline", body: (s) => nz(s.incline_v_m_s) },
  { id: "as", title: "Acceleration along incline", sym: { base: "a", sub: "s" }, unit: "m/s²", group: "Along the incline", body: (s) => nz(s.incline_a_m_s2) },
  { id: "sys_px", title: "System momentum px", sym: { base: "p", sub: "x" }, unit: "kg·m/s", group: "Force & momentum", system: (s) => s.total_momentum_kg_m_s.x },
  { id: "sys_comx", title: "Center of mass x", sym: { base: "x", sub: "cm" }, unit: "m", group: "Position", system: (s) => s.com_position_m.x },
  { id: "sys_K", title: "System kinetic energy", sym: { base: "K" }, unit: "J", group: "Energy", system: (s) => s.kinetic_j },
  { id: "sys_U", title: "System potential energy", sym: { base: "U" }, unit: "J", group: "Energy", system: (s) => s.potential_j },
  { id: "sys_E", title: "System total energy", sym: { base: "E" }, unit: "J", group: "Energy", system: (s) => s.total_energy_j },
  { id: "sys_Q", title: "Energy dissipated", sym: { base: "E", sub: "th" }, unit: "J", group: "Energy", system: (s) => s.dissipated_energy_j },
  { id: "q", title: "Charge q", sym: { base: "q" }, unit: "C", group: "Circuit", circuit: (s) => s.charge_c },
  { id: "i", title: "Current I", sym: { base: "I" }, unit: "A", group: "Circuit", circuit: (s) => s.current_a },
  { id: "vsrc", title: "Source voltage", sym: { base: "V", sub: "s" }, unit: "V", group: "Circuit", circuit: (s) => s.source_voltage_v },
  { id: "vr", title: "Resistor voltage", sym: { base: "V", sub: "R" }, unit: "V", group: "Circuit", circuit: (s) => s.vr_v },
  { id: "vc", title: "Capacitor voltage", sym: { base: "V", sub: "C" }, unit: "V", group: "Circuit", circuit: (s) => s.vc_v },
  { id: "vl", title: "Inductor voltage", sym: { base: "V", sub: "L" }, unit: "V", group: "Circuit", circuit: (s) => s.vl_v },
  { id: "Uc", title: "Capacitor energy", sym: { base: "U", sub: "C" }, unit: "J", group: "Circuit", circuit: (s) => s.capacitor_energy_j },
  { id: "Ul", title: "Inductor energy", sym: { base: "U", sub: "L" }, unit: "J", group: "Circuit", circuit: (s) => s.inductor_energy_j },
  { id: "Ustored", title: "Stored energy", sym: { base: "U" }, unit: "J", group: "Circuit", circuit: (s) => s.total_stored_energy_j },
];

export const QUANTITY_BY_ID = Object.fromEntries(QUANTITIES.map((q) => [q.id, q])) as Record<
  QuantityId,
  SimQuantity
>;

/** A graph is one or more y quantities against time or a second quantity. */
export interface GraphSpec {
  id: string;
  title: string;
  x: QuantityId;
  y: QuantityId[];
}

export const ENERGY_GRAPH: GraphSpec = { id: "energy", title: "Energy", x: "t", y: ["K", "U", "E"] };
export const SYSTEM_ENERGY_GRAPH: GraphSpec = {
  id: "sys-energy",
  title: "System energy",
  x: "t",
  y: ["sys_K", "sys_U", "sys_Q", "sys_E"],
};

export function graph(y: QuantityId | QuantityId[], x: QuantityId = "t", title?: string): GraphSpec {
  const ys = Array.isArray(y) ? y : [y];
  const q = QUANTITY_BY_ID[ys[0]!];
  return { id: `${x}:${ys.join(",")}`, title: title ?? q.title, x, y: ys };
}
