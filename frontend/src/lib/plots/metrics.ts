import type { Axis, FitTarget, Sample } from "../adapter/types";

export type QuantityId =
  | "y_t"
  | "x_t"
  | "y_x"
  | "vy_t"
  | "vx_t"
  | "speed_t"
  | "ay_t"
  | "ax_t"
  | "py_t"
  | "px_t"
  | "kinetic_t"
  | "ang_mom_t"
  | "angle_t"
  | "omega_t"
  | "alpha_t";

export interface QuantityDef {
  id: QuantityId;
  category: "Kinematics" | "Dynamics & Energy" | "Rotation";
  shortLabel: string;
  title: string;
  xLabel: string;
  xUnit: string;
  yLabel: string;
  yUnit: string;
  /** Non-null when backend Fit directly models this quantity vs time */
  fitAxis: Axis | null;
  /** Non-null when backend curve_fit directly models this quantity vs time */
  fitTarget: FitTarget | null;
  requiresMass?: boolean;
  getX(sample: Sample): number | null;
  getY(sample: Sample): number | null;
}

export const QUANTITIES: QuantityDef[] = [
  {
    id: "y_t",
    category: "Kinematics",
    shortLabel: "y(t)",
    title: "Vertical Position vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Position y",
    yUnit: "m",
    fitAxis: "Y",
    fitTarget: "Y",
    getX: (s) => s.t_s,
    getY: (s) => s.position_m?.y ?? null,
  },
  {
    id: "x_t",
    category: "Kinematics",
    shortLabel: "x(t)",
    title: "Horizontal Position vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Position x",
    yUnit: "m",
    fitAxis: "X",
    fitTarget: "X",
    getX: (s) => s.t_s,
    getY: (s) => s.position_m?.x ?? null,
  },
  {
    id: "y_x",
    category: "Kinematics",
    shortLabel: "y(x)",
    title: "Trajectory y vs x",
    xLabel: "Position x",
    xUnit: "m",
    yLabel: "Position y",
    yUnit: "m",
    fitAxis: null,
    fitTarget: null,
    getX: (s) => s.position_m?.x ?? null,
    getY: (s) => s.position_m?.y ?? null,
  },
  {
    id: "vy_t",
    category: "Kinematics",
    shortLabel: "vy(t)",
    title: "Vertical Velocity vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Velocity vy",
    yUnit: "m/s",
    fitAxis: null,
    fitTarget: "Vy",
    getX: (s) => s.t_s,
    getY: (s) => s.velocity_m_s?.y ?? null,
  },
  {
    id: "vx_t",
    category: "Kinematics",
    shortLabel: "vx(t)",
    title: "Horizontal Velocity vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Velocity vx",
    yUnit: "m/s",
    fitAxis: null,
    fitTarget: "Vx",
    getX: (s) => s.t_s,
    getY: (s) => s.velocity_m_s?.x ?? null,
  },
  {
    id: "speed_t",
    category: "Kinematics",
    shortLabel: "|v|(t)",
    title: "Speed vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Speed |v|",
    yUnit: "m/s",
    fitAxis: null,
    fitTarget: null,
    getX: (s) => s.t_s,
    getY: (s) => s.speed_m_s,
  },
  {
    id: "ay_t",
    category: "Kinematics",
    shortLabel: "ay(t)",
    title: "Vertical Acceleration vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Acceleration ay",
    yUnit: "m/s²",
    fitAxis: null,
    fitTarget: null,
    getX: (s) => s.t_s,
    getY: (s) => s.acceleration_m_s2?.y ?? null,
  },
  {
    id: "ax_t",
    category: "Kinematics",
    shortLabel: "ax(t)",
    title: "Horizontal Acceleration vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Acceleration ax",
    yUnit: "m/s²",
    fitAxis: null,
    fitTarget: null,
    getX: (s) => s.t_s,
    getY: (s) => s.acceleration_m_s2?.x ?? null,
  },
  {
    id: "px_t",
    category: "Dynamics & Energy",
    shortLabel: "px(t)",
    title: "Horizontal Momentum vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Momentum px",
    yUnit: "kg·m/s",
    fitAxis: null,
    fitTarget: null,
    requiresMass: true,
    getX: (s) => s.t_s,
    getY: (s) => s.momentum_kg_m_s?.x ?? null,
  },
  {
    id: "py_t",
    category: "Dynamics & Energy",
    shortLabel: "py(t)",
    title: "Vertical Momentum vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Momentum py",
    yUnit: "kg·m/s",
    fitAxis: null,
    fitTarget: null,
    requiresMass: true,
    getX: (s) => s.t_s,
    getY: (s) => s.momentum_kg_m_s?.y ?? null,
  },
  {
    id: "kinetic_t",
    category: "Dynamics & Energy",
    shortLabel: "K(t)",
    title: "Kinetic Energy vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Kinetic Energy K",
    yUnit: "J",
    fitAxis: null,
    fitTarget: null,
    requiresMass: true,
    getX: (s) => s.t_s,
    getY: (s) => s.kinetic_j,
  },
  {
    id: "ang_mom_t",
    category: "Dynamics & Energy",
    shortLabel: "L(t)",
    title: "Angular Momentum vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Angular Momentum L",
    yUnit: "kg·m²/s",
    fitAxis: null,
    fitTarget: null,
    requiresMass: true,
    getX: (s) => s.t_s,
    getY: (s) => s.angular_momentum_kg_m2_s,
  },
  {
    id: "angle_t",
    category: "Rotation",
    shortLabel: "θ(t)",
    title: "Polar Angle vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Angle θ",
    yUnit: "rad",
    fitAxis: null,
    fitTarget: "Angle",
    getX: (s) => s.t_s,
    getY: (s) => s.angle_rad,
  },
  {
    id: "omega_t",
    category: "Rotation",
    shortLabel: "ω(t)",
    title: "Angular Velocity vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Angular Velocity ω",
    yUnit: "rad/s",
    fitAxis: null,
    fitTarget: "Omega",
    getX: (s) => s.t_s,
    getY: (s) => s.omega_rad_s,
  },
  {
    id: "alpha_t",
    category: "Rotation",
    shortLabel: "α(t)",
    title: "Angular Acceleration vs Time",
    xLabel: "Time t",
    xUnit: "s",
    yLabel: "Angular Acceleration α",
    yUnit: "rad/s²",
    fitAxis: null,
    fitTarget: null,
    getX: (s) => s.t_s,
    getY: (s) => s.alpha_rad_s2,
  },
];

export const QUANTITY_MAP: Record<QuantityId, QuantityDef> = Object.fromEntries(
  QUANTITIES.map((q) => [q.id, q])
) as Record<QuantityId, QuantityDef>;
