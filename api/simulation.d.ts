/**
 * Wire types for the additive physics simulation Tauri commands registered in src-tauri/src/lib.rs.
 * Top-level command argument keys are camelCase. Nested Rust data uses snake_case.
 * All physical quantities use strict SI units (f64).
 */
import type { Point } from "./tracker";

export type Vec3 = { x: number; y: number; z: number };

export type SolverMethod =
  | "auto"
  | "analytical"
  | "rk4"
  | "velocity_verlet"
  | "symplectic_euler"
  | "adaptive_rk45"
  | "boris";

export type SolverConfig = {
  method?: SolverMethod;
  /** Internal physics integration step in seconds, decoupled from output sampling rate. */
  physics_dt_s?: number | null;
  /** Maximum total physics substeps allowed before aborting (default 2_000_000). */
  max_steps?: number | null;
  /** Relative tolerance for adaptive_rk45 (default 1e-8). */
  rtol?: number | null;
  /** Absolute tolerance for adaptive_rk45 (default 1e-10). */
  atol?: number | null;
};

export type TimeSpec =
  | {
      type: "uniform";
      t0_s: number;
      t_end_s: number;
      sample_dt_s: number;
    }
  | {
      type: "explicit";
      t0_s: number;
      /** Sorted, non-decreasing physical timestamps in seconds (may be irregular). */
      times_s: number[];
    };

export type DragMedium = {
  air_density_kg_m3: number;
  drag_coefficient: number;
  cross_section_area_m2: number;
};

export type SpringAxis =
  | { type: "horizontal_1d" }
  | { type: "vertical_1d" }
  | { type: "planar_2d" }
  | { type: "axis_angle"; angle_rad: number };

export type CollisionDimensions = "one_d" | "two_d";

export type CollisionBody = {
  id: string;
  name: string;
  mass_kg: number;
  radius_m: number;
  x0_m: number;
  y0_m: number;
  vx0_m_s: number;
  vy0_m_s: number;
};

export type CollisionBounds = {
  min_x_m?: number | null;
  max_x_m?: number | null;
  min_y_m?: number | null;
  max_y_m?: number | null;
  wall_restitution: number;
};

export type GravityBody = {
  id: string;
  name: string;
  mass_kg: number;
  x0_m: number;
  y0_m: number;
  vx0_m_s: number;
  vy0_m_s: number;
  fixed?: boolean;
};

export type ForceFieldElement =
  | { type: "uniform"; fx_n: number; fy_n: number }
  | { type: "gravity"; g_m_s2: number }
  | {
      type: "inverse_square";
      center_x_m: number;
      center_y_m: number;
      /** Force F = strength / r^2 along r_hat (negative = attractive, positive = repulsive). */
      strength_n_m2: number;
      softening_m?: number;
    }
  | {
      type: "harmonic";
      center_x_m: number;
      center_y_m: number;
      stiffness_n_m: number;
      rest_length_m?: number;
    }
  | {
      type: "drag";
      linear_kg_s: number;
      quadratic_kg_m: number;
    };

export type CustomExpressionMode = "acceleration" | "force";

export type ChargeBody = {
  id: string;
  name: string;
  mass_kg: number;
  charge_c: number;
  x0_m: number;
  y0_m: number;
  vx0_m_s: number;
  vy0_m_s: number;
  fixed?: boolean;
};

export type FixedPointCharge = {
  x_m: number;
  y_m: number;
  charge_c: number;
  softening_m?: number;
};

export type CircuitTopology = "rc" | "rl" | "lc" | "rlc";

export type ModelType =
  | "constant_acceleration"
  | "projectile"
  | "free_fall"
  | "inclined_plane"
  | "spring_mass"
  | "pendulum"
  | "collision"
  | "uniform_circular_motion"
  | "coupled_springs"
  | "driven_oscillator"
  | "rotational_dynamics"
  | "rolling_without_slipping"
  | "orbital_nbody"
  | "force_field"
  | "custom_ode"
  | "coulomb_nbody"
  | "charged_particle_em"
  | "circuit";

export type PhysicsModel =
  // Phase 1 — Core mechanics
  | {
      type: "constant_acceleration";
      mass_kg: number;
      x0_m: number;
      y0_m: number;
      vx0_m_s: number;
      vy0_m_s: number;
      ax_m_s2: number;
      ay_m_s2: number;
    }
  | {
      type: "projectile";
      mass_kg: number;
      x0_m: number;
      y0_m: number;
      vx0_m_s: number;
      vy0_m_s: number;
      gravity_m_s2: number;
      linear_drag_kg_s?: number;
      quadratic_drag_kg_m?: number;
      drag_medium?: DragMedium | null;
      wind_vx_m_s?: number;
      wind_vy_m_s?: number;
      ground_y_m?: number | null;
      restitution?: number;
    }
  | {
      type: "free_fall";
      mass_kg: number;
      x0_m?: number;
      y0_m: number;
      vy0_m_s: number;
      gravity_m_s2: number;
      linear_drag_kg_s?: number;
      quadratic_drag_kg_m?: number;
      drag_medium?: DragMedium | null;
      ground_y_m?: number | null;
      restitution?: number;
    }
  | {
      type: "inclined_plane";
      mass_kg: number;
      incline_angle_rad: number;
      origin_x_m?: number;
      origin_y_m?: number;
      s0_m: number;
      vs0_m_s: number;
      gravity_m_s2: number;
      mu_static: number;
      mu_kinetic: number;
      applied_force_n?: number;
      min_s_m?: number | null;
      max_s_m?: number | null;
    }
  | {
      type: "spring_mass";
      mass_kg: number;
      stiffness_n_m: number;
      damping_kg_s?: number;
      rest_length_m?: number;
      anchor_x_m?: number;
      anchor_y_m?: number;
      axis: SpringAxis;
      x0_m: number;
      y0_m: number;
      vx0_m_s: number;
      vy0_m_s: number;
      gravity_m_s2?: number;
    }
  | {
      type: "pendulum";
      mass_kg: number;
      length_m: number;
      gravity_m_s2: number;
      damping_n_m_s?: number;
      pivot_x_m?: number;
      pivot_y_m?: number;
      /** Angle CCW from straight down (rad). */
      theta0_rad: number;
      omega0_rad_s: number;
      small_angle_approximation?: boolean;
    }
  | {
      type: "collision";
      dimensions: CollisionDimensions;
      bodies: CollisionBody[];
      restitution: number;
      gravity_m_s2?: number;
      bounds?: CollisionBounds | null;
    }
  | {
      type: "uniform_circular_motion";
      mass_kg: number;
      center_x_m?: number;
      center_y_m?: number;
      radius_m: number;
      theta0_rad: number;
      omega_rad_s: number;
    }
  // Phase 2 — Advanced mechanics
  | {
      type: "coupled_springs";
      masses_kg: number[];
      /** Length must be masses_kg.length + 1 (set boundary stiffness to 0 for a free end). */
      stiffnesses_n_m: number[];
      damping_kg_s?: number[];
      equilibrium_x_m: number[];
      initial_displacements_m: number[];
      initial_velocities_m_s: number[];
      y_m?: number;
    }
  | {
      type: "driven_oscillator";
      mass_kg: number;
      stiffness_n_m: number;
      damping_kg_s: number;
      drive_amplitude_n: number;
      drive_omega_rad_s: number;
      drive_phase_rad?: number;
      equilibrium_x_m?: number;
      x0_m: number;
      vx0_m_s: number;
      y_m?: number;
    }
  | {
      type: "rotational_dynamics";
      moment_of_inertia_kg_m2: number;
      radius_m: number;
      center_x_m?: number;
      center_y_m?: number;
      theta0_rad: number;
      omega0_rad_s: number;
      constant_torque_n_m?: number;
      viscous_damping_n_m_s?: number;
      torsion_stiffness_n_m_rad?: number;
      drive_torque_n_m?: number;
      drive_omega_rad_s?: number;
    }
  | {
      type: "rolling_without_slipping";
      mass_kg: number;
      radius_m: number;
      /** Dimensionless I / (m R^2): 0.5 solid disk, 1.0 hoop, 0.4 solid sphere, 0.6667 hollow sphere. */
      shape_factor: number;
      incline_angle_rad: number;
      origin_x_m?: number;
      origin_y_m?: number;
      s0_m: number;
      vs0_m_s: number;
      gravity_m_s2: number;
      mu_static?: number | null;
    }
  | {
      type: "orbital_nbody";
      gravitational_constant?: number;
      softening_m?: number;
      bodies: GravityBody[];
    }
  | {
      type: "force_field";
      mass_kg: number;
      x0_m: number;
      y0_m: number;
      vx0_m_s: number;
      vy0_m_s: number;
      fields: ForceFieldElement[];
    }
  | {
      type: "custom_ode";
      mass_kg: number;
      x0_m: number;
      y0_m: number;
      vx0_m_s: number;
      vy0_m_s: number;
      expression_mode?: CustomExpressionMode;
      ax_expr: string;
      ay_expr: string;
      potential_energy_expr?: string | null;
      parameters?: Record<string, number>;
    }
  // Phase 3 — Electricity and magnetism
  | {
      type: "coulomb_nbody";
      coulomb_constant?: number;
      softening_m?: number;
      external_ex_v_m?: number;
      external_ey_v_m?: number;
      charges: ChargeBody[];
    }
  | {
      type: "charged_particle_em";
      mass_kg: number;
      charge_c: number;
      x0_m: number;
      y0_m: number;
      z0_m?: number;
      vx0_m_s: number;
      vy0_m_s: number;
      vz0_m_s?: number;
      ex_v_m?: number;
      ey_v_m?: number;
      ez_v_m?: number;
      bx_t?: number;
      by_t?: number;
      bz_t?: number;
      gravity_m_s2?: number;
      source_charges?: FixedPointCharge[];
    }
  | {
      type: "circuit";
      topology: CircuitTopology;
      resistance_ohm: number;
      capacitance_f?: number | null;
      inductance_h?: number | null;
      source_voltage_v: number;
      source_frequency_hz?: number;
      source_phase_rad?: number;
      initial_charge_c?: number;
      initial_current_a?: number;
    };

export type SimulationConfig = {
  id?: string | null;
  name: string;
  model: PhysicsModel;
  time: TimeSpec;
  solver?: SolverConfig;
  energy_reference_y_m?: number;
};

export type FrictionState = "static" | "kinetic" | "free";

export type ForceComponent = {
  kind: "gravity" | "normal" | "static_friction" | "kinetic_friction" | "tension" | "spring"
    | "linear_drag" | "quadratic_drag" | "applied" | "electric" | "magnetic" | "field";
  force_n: Point;
  application: "center" | "contact";
};

export type BodySample = {
  t_s: number;
  position_m: Point;
  z_m?: number | null;
  velocity_m_s: Point;
  vz_m_s?: number | null;
  acceleration_m_s2: Point;
  az_m_s2?: number | null;
  force_n: Point;
  forces?: ForceComponent[];
  fz_n?: number | null;
  speed_m_s: number;
  momentum_kg_m_s: Point;
  kinetic_j: number;
  potential_j: number;
  total_energy_j: number;
  angular_momentum_kg_m2_s: number;
  angle_rad?: number | null;
  omega_rad_s?: number | null;
  alpha_rad_s2?: number | null;
  torque_n_m?: number | null;
  incline_s_m?: number | null;
  incline_v_m_s?: number | null;
  incline_a_m_s2?: number | null;
  friction_state?: FrictionState | null;
};

export type SimulatedBodyResult = {
  id: string;
  name: string;
  mass_kg: number;
  charge_c?: number | null;
  samples: BodySample[];
};

export type SystemSample = {
  t_s: number;
  com_position_m: Point;
  com_velocity_m_s: Point;
  com_acceleration_m_s2: Point;
  total_momentum_kg_m_s: Point;
  total_angular_momentum_kg_m2_s: number;
  kinetic_j: number;
  potential_j: number;
  total_energy_j: number;
  dissipated_energy_j: number;
};

export type CircuitSample = {
  t_s: number;
  charge_c: number;
  current_a: number;
  source_voltage_v: number;
  vr_v: number;
  vc_v: number;
  vl_v: number;
  capacitor_energy_j: number;
  inductor_energy_j: number;
  total_stored_energy_j: number;
  dissipated_energy_j: number;
  power_resistor_w: number;
  power_source_w: number;
};

export type SimulationWarning = {
  code: string;
  message: string;
  t_s?: number | null;
};

export type SimulationEvent = {
  t_s: number;
  kind: string;
  description: string;
};

export type ConservationDiagnostics = {
  energy_expected_conserved: boolean;
  initial_energy_j: number;
  final_energy_j: number;
  max_energy_drift_j: number;
  relative_energy_drift: number | null;
  momentum_expected_conserved: boolean;
  initial_momentum_kg_m_s: Point;
  final_momentum_kg_m_s: Point;
  max_momentum_drift_kg_m_s: number;
  angular_momentum_expected_conserved: boolean;
  initial_angular_momentum_kg_m2_s: number;
  final_angular_momentum_kg_m2_s: number;
  max_angular_momentum_drift_kg_m2_s: number;
};

export type SimulationDiagnostics = {
  solver_used: SolverMethod;
  analytical: boolean;
  physics_dt_s: number;
  substeps_taken: number;
  sample_count: number;
  stable: boolean;
  warnings: SimulationWarning[];
  conservation: ConservationDiagnostics;
  derived_metrics: Record<string, number>;
  events: SimulationEvent[];
};

export type SimulationResult = {
  id?: string | null;
  name: string;
  model_type: ModelType;
  bodies: SimulatedBodyResult[];
  system: SystemSample[];
  circuit?: CircuitSample[] | null;
  diagnostics: SimulationDiagnostics;
};

export type ElectricFieldGridSpec = {
  charges: FixedPointCharge[];
  coulomb_constant?: number;
  external_ex_v_m?: number;
  external_ey_v_m?: number;
  min_x_m: number;
  max_x_m: number;
  min_y_m: number;
  max_y_m: number;
  nx: number;
  ny: number;
  /** Clamp field magnitude near point charge singularities (default 1e12 V/m). */
  max_field_v_m?: number;
};

export type ElectricFieldPoint = {
  x_m: number;
  y_m: number;
  ex_v_m: number;
  ey_v_m: number;
  magnitude_v_m: number;
  potential_v: number;
  clamped: boolean;
};

export type ElectricFieldGridResult = {
  nx: number;
  ny: number;
  min_x_m: number;
  max_x_m: number;
  min_y_m: number;
  max_y_m: number;
  points: ElectricFieldPoint[];
};

export type ExpressionValidation = {
  valid: boolean;
  error?: string | null;
  variables_used: string[];
  instruction_count: number;
};

export type DerivationHints = {
  pivot_m?: Point | null;
  anchor_m?: Point | null;
  incline_angle_rad?: number | null;
  gravity_m_s2?: number | null;
  spring_axis?: SpringAxis | null;
  rest_length_m?: number | null;
};

export type DerivedInitialConditions = {
  config: SimulationConfig;
  t0_s: number;
  t_end_s: number;
  source_frames_used: number[];
  method: string;
  mass_estimated: boolean;
  notes: string[];
};

export type ComparisonOptions = {
  /** Body ID to compare against the measured series, or "com" for system center of mass. */
  body_id?: string | null;
  /** Optional number of uniformly spaced dense points for smooth theoretical curves. */
  dense_sample_count?: number | null;
  /** Optional per-point position measurement uncertainty (meters) to compute chi-squared. */
  position_uncertainty_m?: number | null;
  /** Optional per-point velocity measurement uncertainty (m/s) to compute chi-squared. */
  velocity_uncertainty_m_s?: number | null;
};

export type MetricFitStats = {
  count: number;
  unit: string;
  rms: number;
  mae: number;
  max_abs_error: number;
  bias: number;
  residual_std: number | null;
  r_squared: number | null;
  normalized_rms: number | null;
  chi_squared: number | null;
  reduced_chi_squared: number | null;
};

export type ComparisonSample = {
  frame: number;
  t_s: number;
  observed_position_m: Point | null;
  predicted_position_m: Point;
  residual_position_m: Point | null;
  position_error_m: number | null;
  observed_velocity_m_s: Point | null;
  predicted_velocity_m_s: Point;
  residual_velocity_m_s: Point | null;
  observed_acceleration_m_s2: Point | null;
  predicted_acceleration_m_s2: Point;
  residual_acceleration_m_s2: Point | null;
  observed_kinetic_j: number | null;
  predicted_kinetic_j: number;
  residual_kinetic_j: number | null;
  observed_angle_rad: number | null;
  predicted_angle_rad: number | null;
  residual_angle_rad: number | null;
  observed_omega_rad_s: number | null;
  predicted_omega_rad_s: number | null;
  residual_omega_rad_s: number | null;
};

export type OverlayPoint = {
  frame: number;
  t_s: number;
  body_id: string;
  world_m: Point;
  pixel: Point | null;
  in_bounds: boolean;
};

export type ComparisonStats = {
  x?: MetricFitStats | null;
  y?: MetricFitStats | null;
  position_2d?: MetricFitStats | null;
  vx?: MetricFitStats | null;
  vy?: MetricFitStats | null;
  ax?: MetricFitStats | null;
  ay?: MetricFitStats | null;
  kinetic_j?: MetricFitStats | null;
  angle_rad?: MetricFitStats | null;
  omega_rad_s?: MetricFitStats | null;
};

export type ExperimentComparison = {
  tracks: number[];
  first_frame: number;
  last_frame: number;
  compared_body_id: string;
  simulation: SimulationResult;
  dense_simulation?: SimulationResult | null;
  samples: ComparisonSample[];
  overlay_pixels: OverlayPoint[];
  dense_overlay_pixels?: Point[] | null;
  stats: ComparisonStats;
};

export type ParameterMeta = {
  key: string;
  label: string;
  unit: string;
  default_value: number;
  min?: number | null;
  max?: number | null;
  description: string;
};

export type ModelCatalogEntry = {
  model_type: ModelType;
  phase: 1 | 2 | 3;
  category: "Core Mechanics" | "Advanced Mechanics" | "Electricity & Magnetism";
  title: string;
  description: string;
  implemented: boolean;
  supported_solvers: SolverMethod[];
  default_solver: SolverMethod;
  supports_experiment_overlay: boolean;
  supports_ic_derivation: boolean;
  parameters: ParameterMeta[];
};

export type SimulationPreset = {
  id: string;
  title: string;
  phase: 1 | 2 | 3;
  description: string;
  config: SimulationConfig;
};

export type SimCatalog = {
  models: ModelCatalogEntry[];
  presets: SimulationPreset[];
};

export type SimArgs = {
  sim_catalog: Record<string, never>;
  sim_validate_expression: { expression: string; parameters?: string[] };
  sim_run: { requestId: number; channel?: string; config: SimulationConfig };
  sim_cancel: { channel?: string };
  sim_field_grid: { requestId: number; channel?: string; spec: ElectricFieldGridSpec };
  sim_derive_initial_conditions: {
    session: number;
    revision: number;
    tracks: number[];
    first: number;
    last: number;
    modelType: ModelType;
    hints?: DerivationHints | null;
  };
  sim_compare_experiment: {
    requestId: number;
    channel?: string;
    session: number;
    revision: number;
    tracks: number[];
    first: number;
    last: number;
    config: SimulationConfig;
    options?: ComparisonOptions | null;
  };
  sim_csv: { requestId?: number; config: SimulationConfig };
  sim_export_csv: { config: SimulationConfig; suggestedName?: string };
  sim_export_comparison_csv: {
    session: number;
    revision: number;
    tracks: number[];
    first: number;
    last: number;
    config: SimulationConfig;
    options?: ComparisonOptions | null;
    suggestedName?: string;
  };
  sim_save_config: { config: SimulationConfig; suggestedName?: string };
  sim_load_config: Record<string, never>;
};

export type SimReturns = {
  sim_catalog: SimCatalog;
  sim_validate_expression: ExpressionValidation;
  sim_run: SimulationResult;
  sim_cancel: boolean;
  sim_field_grid: ElectricFieldGridResult;
  sim_derive_initial_conditions: DerivedInitialConditions;
  sim_compare_experiment: ExperimentComparison;
  sim_csv: string;
  sim_export_csv: boolean;
  sim_export_comparison_csv: boolean;
  sim_save_config: boolean;
  sim_load_config: SimulationConfig | null;
};

export type SimInvoke = <K extends keyof SimArgs>(
  command: K,
  args: SimArgs[K]
) => Promise<SimReturns[K]>;
