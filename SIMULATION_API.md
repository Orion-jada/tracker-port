# Tracker Port — Physics Simulation API & Architecture Contract

This document defines the shared architecture, data structures, Tauri IPC commands, numerical guarantees, and agent responsibilities for the **Tracker Port Physics Simulation System**.

It is designed so **Claude** (Svelte 5 / TypeScript simulation interface) can build and test the frontend independently while **Antigravity** maintains the Rust simulation crate (`tracker-simulation`) and additive Tauri host bindings, without disturbing **Codex**'s video decoding, tracking, timing correction, or experimental measurement backend.

- **TypeScript wire definitions:** [api/simulation.d.ts](api/simulation.d.ts)
- **Existing experiment API:** [api/tracker.d.ts](api/tracker.d.ts) · [api/HANDOFF.md](api/HANDOFF.md)
- **Implementation progress & known limitations:** [SIMULATION_STATUS.md](SIMULATION_STATUS.md)
- **Example JSON fixtures for frontend development:** `api/fixtures/simulation/` (generated and validated by Rust tests)

---

## 1. Agent Responsibilities & Boundaries

| Domain | Owner | Boundary |
| --- | --- | --- |
| `crates/simulation/` (`tracker-simulation`), additive `sim_*` commands in `src-tauri/`, `SIMULATION_API.md`, `api/simulation.d.ts`, `SIMULATION_STATUS.md`, `api/fixtures/simulation/` | **Simulation Engine (Antigravity)** | All physics math, numerical integration, analytical solvers, safe expression evaluation, conservation diagnostics, experimental IC derivation, residual & goodness-of-fit statistics, CSV generation, and WebAssembly portability. |
| `frontend/` simulation panels, controls, sliders, model builders, video trajectory overlays, comparison plots, residual charts, field visualizations | **Frontend UI (Claude)** | Calls `sim_*` commands through the host adapter (`frontend/src/lib/adapter/`), renders simulation data at 60/120 fps locally from returned arrays (no IPC per animation frame), keeps simulated curves visually distinct from measured observations. |
| `crates/engine/`, `crates/lab/`, `crates/video-macos/`, existing `lab_*` commands | **Video & Analysis Backend (Codex)** | Video decoding, template tracking, iPhone mixed-speed ramp timing, experimental measurements, v2 project format, recovery. Never modified by simulation work directly; coordinate any needed changes through [BACKEND_REQUESTS.md](BACKEND_REQUESTS.md). |

### Core Separation Rules

1. **Zero physics math in JavaScript.** All trajectories, forces, energies, electric fields, initial condition estimates, residuals, RMS errors, and goodness-of-fit statistics are computed in Rust (`f64`, SI units).
2. **Simulations never mutate experimental observations.** Simulated trajectories are returned separately from `Track.marks` and `Mechanics.samples`. They never overwrite marks, tracking scores, or experiment undo history.
3. **Preserve physical experiment time (iPhone slow-motion safe).** When comparing against an open experiment, Rust samples the theoretical model at the exact `t_s` timestamps from `Session::mechanics(&tracks)`. Because `tracker-engine` and `tracker-lab` already account for mixed-speed iPhone ramp timing and irregular frame intervals, the simulation engine and frontend must **never** apply an additional slow-motion multiplier.
4. **No local file paths across IPC.** Native macOS save/open dialogs run inside `src-tauri` using `rfd::AsyncFileDialog`, mirroring `lab_save` and `lab_export`.
5. **No per-frame IPC during animation.** Parameter edits trigger a single `sim_run` or `sim_compare_experiment` call. The frontend animates smoothly across the returned `samples` / `dense_samples` buffer locally.
6. **WebAssembly portability.** `tracker-simulation` compiles cleanly to `wasm32-unknown-unknown` with zero OS or native dependencies for the future Chromebook browser build.

---

## 2. Units, Coordinates, and Conventions

- **Precision & Units:** Internal calculations use IEEE 754 `f64` and strict SI units (`m`, `s`, `kg`, `N`, `J`, `rad`, `C`, `V`, `A`, `Ω`, `F`, `H`, `T`).
- **Lab World Frame:** Matches `tracker-engine::Calibration::world`:
  - `+x` points along the calibrated horizontal axis (screen right when `angle_rad = 0`).
  - `+y` points upward (`90°` counterclockwise from `+x`).
  - `+z` points out of the screen/page (right-hand rule: $\hat{x} \times \hat{y} = +\hat{z}$).
  - Angles are counterclockwise in radians.
  - **Gravity sign convention:** `gravity_m_s2` is a non-negative magnitude (default `9.80665` m/s²) acting in the `-y` direction unless rotated by an incline model.
  - **Pendulum angle convention:** `theta_rad = 0` is straight down at `(pivot_x, pivot_y - L)`; positive `theta_rad` rotates counterclockwise (to the right):
    $$x(\theta) = x_p + L\sin\theta, \qquad y(\theta) = y_p - L\cos\theta$$
  - **Inclined plane convention:** `incline_angle_rad` is the angle $\theta \in (-\pi/2, \pi/2)$ of the ramp's `+s` axis above world `+x`. A block at coordinate $s$ along the ramp has world coordinates:
    $$x(s) = x_{\text{origin}} + s\cos\theta, \qquad y(s) = y_{\text{origin}} + s\sin\theta$$
    With $\theta > 0$, `+s` goes **up** the ramp, so the parallel component of gravity is $-mg\sin\theta$. With $\theta < 0$, `+s` goes **down** the ramp.
- **Residuals convention:**
  $$\text{residual} = \text{observed} - \text{predicted}$$
  Positive residuals indicate the measured experimental value is greater than the theoretical prediction.
- **Finiteness guarantee:** Every numeric field serialized to JSON is verified finite (`!NaN && !Infinity`). Divergent or non-finite integrations fail explicitly with a descriptive `numerical_instability` error rather than emitting invalid JSON.
- **Wire naming convention:**
  - Top-level Tauri invoke argument keys use **camelCase** (`requestId`, `modelType`, `suggestedName`).
  - Nested Rust structs and tagged enum fields use **snake_case** (`t0_s`, `mass_kg`, `position_m`, `rms`).
  - Input structs use `#[serde(deny_unknown_fields)]` so typos fail fast during development.

---

## 3. Tauri IPC Commands (Additive `sim_*` Namespace)

All commands are registered alongside existing `lab_*` commands in `src-tauri/src/lib.rs`. Existing `lab_*` commands and signatures are unchanged.

### Summary Table

| Command | Input Args (camelCase) | Return Type | Notes |
| --- | --- | --- | --- |
| `sim_catalog` | `{}` | `SimCatalog` | All models, phases, parameter schemas, and classroom presets |
| `sim_validate_expression` | `{ expression: string; parameters?: string[] }` | `ExpressionValidation` | Live syntax & safety check for `custom_ode` expressions |
| `sim_run` | `{ requestId: number; channel?: string; config: SimulationConfig }` | `SimulationResult` | Standalone simulation with latest-wins cancellation |
| `sim_cancel` | `{ channel?: string }` | `boolean` | Cancels active computation(s) on `channel` (or all channels if omitted) |
| `sim_field_grid` | `{ requestId: number; channel?: string; spec: ElectricFieldGridSpec }` | `ElectricFieldGridResult` | 2D grid of $\vec{E}(x,y)$ and $V(x,y)$ for E&M visualization |
| `sim_derive_initial_conditions` | `{ session: number; revision: number; tracks: number[]; first: number; last: number; modelType: ModelType; hints?: DerivationHints \| null }` | `DerivedInitialConditions` | Derives a ready-to-run `SimulationConfig` from measured video marks |
| `sim_compare_experiment` | `{ requestId: number; channel?: string; session: number; revision: number; tracks: number[]; first: number; last: number; config: SimulationConfig; options?: ComparisonOptions \| null }` | `ExperimentComparison` | Evaluates model at exact physical experiment times, projects video pixels, computes residuals & goodness-of-fit |
| `sim_csv` | `{ requestId?: number; config: SimulationConfig }` | `string` | Generates CSV text for standalone simulation (preview/clipboard) |
| `sim_export_csv` | `{ config: SimulationConfig; suggestedName?: string }` | `boolean` | Native macOS Save dialog → atomic CSV write (`false` on cancel) |
| `sim_export_comparison_csv` | `{ session: number; revision: number; tracks: number[]; first: number; last: number; config: SimulationConfig; options?: ComparisonOptions \| null; suggestedName?: string }` | `boolean` | Native macOS Save dialog → atomic combined experimental + theoretical + residual CSV (`false` on cancel) |
| `sim_save_config` | `{ config: SimulationConfig; suggestedName?: string }` | `boolean` | Native macOS Save dialog → atomic `.sim.json` write (`false` on cancel) |
| `sim_load_config` | `{}` | `SimulationConfig \| null` | Native macOS Open dialog → loads `.sim.json` (`null` on cancel) |

### Cancellation & Interactive Slider Responsiveness

When a user drags a parameter slider (e.g., drag coefficient, spring constant, launch angle, mass, or damping):

1. Maintain a strictly increasing positive `u32` counter `requestId` per logical channel (e.g., `"standalone"` or `"compare:1"`).
2. Invoke `sim_run` or `sim_compare_experiment` with the new `requestId`.
3. If an older computation is still running on the same channel, Rust sets its atomic cancellation token; the old call aborts within a few microseconds and rejects with `"cancelled"` or `"superseded"`.
4. Frontend should silently ignore `"cancelled"` and `"superseded"` rejections when a newer `requestId` is in flight, mirroring `lab_frame`.
5. Simulations run on background worker threads, never blocking the AVFoundation video decoder thread or the UI thread.

### Error Codes

Commands reject with a string error. Control-flow codes match existing `lab_*` conventions:

- `"cancelled"` — Explicitly cancelled via `sim_cancel` or superseded while computing.
- `"superseded"` — A newer `requestId` on the same channel already arrived before this call started.
- `"stale_revision"` — `revision` does not match the open experiment session's current `history.revision`; refresh via `lab_state`.
- `"session_closed"` — The referenced experiment `session` ID is no longer open.
- `"invalid_config: <details>"` — Parameter out of physical domain (e.g. `mass_kg <= 0`, `mu_static < 0`, invalid time bounds, non-finite number).
- `"invalid_expression: <details>"` — Expression syntax error, unknown variable/function, or safety limit exceeded.
- `"numerical_instability: <details>"` — Solver detected divergence, NaN/Inf, or step budget exhaustion; reduce `physics_dt_s` or adjust parameters.
- `"insufficient_data: <details>"` — Experimental comparison or IC derivation did not find enough marked samples in `first..=last`.

---

## 4. Core Data Structures

Full TypeScript definitions live in [api/simulation.d.ts](api/simulation.d.ts). Key types are summarized below.

### 4.1 `SimulationConfig`

```ts
export type SimulationConfig = {
  id?: string | null;
  name: string;
  model: PhysicsModel;
  time: TimeSpec;
  solver?: SolverConfig;
  /** Zero-potential height reference y_ref in meters (default 0.0). */
  energy_reference_y_m?: number;
};
```

### 4.2 `TimeSpec` (Arbitrary & Irregular Timestamps)

```ts
export type TimeSpec =
  | {
      type: "uniform";
      t0_s: number;
      t_end_s: number;
      /** Output sampling interval in seconds (decoupled from physics_dt_s). */
      sample_dt_s: number;
    }
  | {
      type: "explicit";
      /** Initial condition epoch t0_s (seconds). */
      t0_s: number;
      /** Sorted, non-decreasing physical sample times (seconds). May be irregular. */
      times_s: number[];
    };
```

- When `sim_compare_experiment` runs, the engine automatically evaluates the model at the experiment's exact physical `t_s` timestamps for all frames in `first..=last` (using `config.time`'s `t0_s` as the initial-condition epoch), regardless of whether `config.time` was `uniform` or `explicit`.
- For smooth curves between video frames, `ComparisonOptions.dense_sample_count` (or `dense_sample_dt_s`) asks Rust to also return a high-resolution `dense_result` spanning the selected time interval.

### 4.3 `SolverConfig`

```ts
export type SolverMethod =
  | "auto"
  | "analytical"
  | "rk4"
  | "velocity_verlet"
  | "symplectic_euler"
  | "adaptive_rk45"
  | "boris";

export type SolverConfig = {
  method?: SolverMethod;         // default "auto"
  physics_dt_s?: number | null;  // internal physics substep (decoupled from sample rate)
  max_steps?: number | null;     // safety cap (default 2_000_000)
  rtol?: number | null;          // adaptive_rk45 relative tolerance (default 1e-8)
  atol?: number | null;          // adaptive_rk45 absolute tolerance (default 1e-10)
};
```

When `method` is `"auto"`:
- Models with exact closed-form solutions (constant acceleration, ideal projectile/free fall, linear drag projectile/free fall, 1D spring-mass, small-angle pendulum, uniform circular motion, rolling without slipping, linear rotational dynamics, DC/AC RC/RL/LC/RLC circuits) use **`analytical`**.
- Conservative Hamiltonian systems without velocity-dependent forces (2D spring-mass, undamped pendulum, coupled springs, orbital N-body, Coulomb N-body, conservative force fields) use **`velocity_verlet`** for long-term symplectic energy conservation.
- Damped/driven/drag/custom ODE systems use **`rk4`** (or **`adaptive_rk45`** when explicitly chosen).
- Charged particle motion in magnetic fields uses **`boris`** (exact phase-space volume & kinetic energy conservation in pure $\vec{B}$ fields!) when no external damping is present.
- Non-smooth event systems (inclined plane stick-slip friction, hard-sphere collisions, projectile ground bounce) use dedicated event-accurate sub-stepping.

### 4.4 `PhysicsModel` Catalog (Phases 1–3)

#### Phase 1 — Core Mechanics
| `model.type` | Physics System | Analytical Support | Key Parameters |
| --- | --- | --- | --- |
| `constant_acceleration` | 1D/2D constant velocity & acceleration | Exact | `mass_kg`, `x0_m`, `y0_m`, `vx0_m_s`, `vy0_m_s`, `ax_m_s2`, `ay_m_s2` |
| `projectile` | 2D projectile with gravity, linear/quadratic air drag, wind, optional ground bounce | Exact when drag=0 or linear-only without bounce | `mass_kg`, `x0_m`, `y0_m`, `vx0_m_s`, `vy0_m_s`, `gravity_m_s2`, `linear_drag_kg_s`, `quadratic_drag_kg_m`, `drag_medium?`, `wind_vx_m_s`, `wind_vy_m_s`, `ground_y_m?`, `restitution` |
| `free_fall` | 1D vertical drop/toss with optional linear/quadratic air drag & ground bounce | Exact when drag=0, linear-only, or pure-quadratic 1D (without bounce) | `mass_kg`, `x0_m`, `y0_m`, `vy0_m_s`, `gravity_m_s2`, `linear_drag_kg_s`, `quadratic_drag_kg_m`, `drag_medium?`, `ground_y_m?`, `restitution` |
| `inclined_plane` | Block on incline with static & kinetic friction and stick-slip locking | Event-exact piecewise analytical / RK4 | `mass_kg`, `incline_angle_rad`, `origin_x_m`, `origin_y_m`, `s0_m`, `vs0_m_s`, `gravity_m_s2`, `mu_static`, `mu_kinetic`, `applied_force_n`, `min_s_m?`, `max_s_m?` |
| `spring_mass` | 1D horizontal/vertical/angled or 2D spring-mass with damping & gravity | Exact for 1D linear (under/critical/overdamped) | `mass_kg`, `stiffness_n_m`, `damping_kg_s`, `rest_length_m`, `anchor_x_m`, `anchor_y_m`, `axis`, `x0_m`, `y0_m`, `vx0_m_s`, `vy0_m_s`, `gravity_m_s2` |
| `pendulum` | Simple & damped pendulum (exact nonlinear or small-angle linear) | Exact when `small_angle_approximation: true` | `mass_kg`, `length_m`, `gravity_m_s2`, `damping_n_m_s`, `pivot_x_m`, `pivot_y_m`, `theta0_rad`, `omega0_rad_s`, `small_angle_approximation` |
| `collision` | 1D/2D elastic & inelastic collisions ($N \ge 2$ bodies, optional walls) | Event-driven exact collision resolution | `dimensions`, `bodies[]`, `restitution`, `gravity_m_s2`, `bounds?` |
| `uniform_circular_motion` | Uniform circular motion | Exact | `mass_kg`, `center_x_m`, `center_y_m`, `radius_m`, `theta0_rad`, `omega_rad_s` |

#### Phase 2 — Advanced Mechanics
| `model.type` | Physics System | Analytical Support | Key Parameters |
| --- | --- | --- | --- |
| `coupled_springs` | 1D chain of $N \ge 2$ masses & $N+1$ springs (normal modes) | Normal-mode frequencies computed in `derived_metrics` | `masses_kg[]`, `stiffnesses_n_m[]`, `damping_kg_s[]`, `equilibrium_x_m[]`, `initial_displacements_m[]`, `initial_velocities_m_s[]`, `y_m` |
| `driven_oscillator` | Damped driven harmonic oscillator & resonance | Steady-state amplitude/phase/resonance metrics + exact linear analytical | `mass_kg`, `stiffness_n_m`, `damping_kg_s`, `drive_amplitude_n`, `drive_omega_rad_s`, `drive_phase_rad`, `equilibrium_x_m`, `x0_m`, `vx0_m_s`, `y_m` |
| `rotational_dynamics` | Fixed-axis torque, moment of inertia, torsional spring & damping | Exact for constant torque / linear damped torsional oscillator | `moment_of_inertia_kg_m2`, `radius_m`, `center_x_m`, `center_y_m`, `theta0_rad`, `omega0_rad_s`, `constant_torque_n_m`, `viscous_damping_n_m_s`, `torsion_stiffness_n_m_rad`, `drive_torque_n_m`, `drive_omega_rad_s` |
| `rolling_without_slipping` | Rigid body ($\beta = I/mR^2$) rolling on incline/flat with no-slip validation | Exact | `mass_kg`, `radius_m`, `shape_factor`, `incline_angle_rad`, `origin_x_m`, `origin_y_m`, `s0_m`, `vs0_m_s`, `gravity_m_s2`, `mu_static?` |
| `orbital_nbody` | Newtonian gravitational 2-body & N-body orbital dynamics | Velocity Verlet / RK4 / RK45 (Keplerian diagnostics for 2-body!) | `gravitational_constant`, `softening_m`, `bodies[]` |
| `force_field` | Particle in superposition of configurable force fields | Velocity Verlet / RK4 | `mass_kg`, `x0_m`, `y0_m`, `vx0_m_s`, `vy0_m_s`, `fields[]` |
| `custom_ode` | User-defined safe math expressions for $a_x, a_y$ (or $F_x, F_y$) & optional $U$ | RK4 / Adaptive RK45 | `mass_kg`, `x0_m`, `y0_m`, `vx0_m_s`, `vy0_m_s`, `expression_mode`, `ax_expr`, `ay_expr`, `potential_energy_expr?`, `parameters` |

#### Phase 3 — Electricity and Magnetism
| `model.type` | Physics System | Analytical Support | Key Parameters |
| --- | --- | --- | --- |
| `coulomb_nbody` | Interacting point charges with Coulomb forces & optional external $\vec{E}$ | Velocity Verlet / RK4 | `coulomb_constant`, `softening_m`, `external_ex_v_m`, `external_ey_v_m`, `charges[]` |
| `charged_particle_em` | 2D/3D charged particle motion in $\vec{E}$ and $\vec{B}$ fields (Lorentz force) + optional fixed source charges | Boris pusher / RK4 (exact cyclotron diagnostics!) | `mass_kg`, `charge_c`, `x0_m`, `y0_m`, `z0_m`, `vx0_m_s`, `vy0_m_s`, `vz0_m_s`, `ex_v_m`, `ey_v_m`, `ez_v_m`, `bx_t`, `by_t`, `bz_t`, `gravity_m_s2`, `source_charges[]` |
| `circuit` | Series RC, RL, LC, and RLC circuits with DC step or AC sinusoidal voltage source | Exact analytical for DC/AC RC, RL, LC, RLC + RK4 option | `topology`, `resistance_ohm`, `capacitance_f?`, `inductance_h?`, `source_voltage_v`, `source_frequency_hz`, `source_phase_rad`, `initial_charge_c`, `initial_current_a` |

*(Plus `sim_field_grid` for static 2D electric field vector $\vec{E}(x, y)$ and electrostatic potential $V(x, y)$ maps from arbitrary point charges and uniform external fields.)*

---

### 4.5 Force components

`BodySample.force_n` is the net force in the world xy plane. When the solver resolves its sources, `forces` lists nonzero components in newtons with a `kind`, a `force_n` vector and an `application` of `center` or `contact`. The arrows can cancel even when the body is stationary. Inclines distinguish static friction, sliding friction and the contact reaction at an end stop. A collision impulse is an event.

Components cover projectile and free fall, ramps, springs, nonlinear pendulums, gravity in collisions, rolling, gravity and electric interactions, field superposition and the planar projection of Lorentz forces. Gravity or electric contributions from multiple bodies of the same kind are aggregated. The small-angle approximation, prescribed accelerations, uniform circular motion, rotational dynamics and custom ODEs retain net force only. Circuits have no spatial bodies.

Spring axes serialize as `horizontal_1d`, `vertical_1d`, `planar_2d` or `axis_angle`. The first three also accept older spellings without underscores.

## 5. Safe Mathematical Expression Syntax (`custom_ode`)

Expressions are parsed into a validated bytecode array in Rust—**no `eval`, no scripting engine, no arbitrary code execution**.

- **Built-in state variables:** `t`, `x`, `y`, `vx`, `vy`, `r` ($\sqrt{x^2+y^2}$), `v` ($\sqrt{v_x^2+v_y^2}$), `m` (`mass_kg`)
- **Built-in constants:** `pi`, `e`, `tau`, `g` (`9.80665`)
- **Custom parameters:** Any finite key/value in `parameters` whose identifier matches `[A-Za-z_][A-Za-z0-9_]*` and does not shadow a built-in variable, constant, or function.
- **Operators:** `+`, `-`, `*`, `/`, `^` (right-associative power), unary `+`/`-`, parentheses `(...)`.
- **Functions:** `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2(y, x)`, `sinh`, `cosh`, `tanh`, `exp`, `ln`, `log`, `log10`, `sqrt`, `cbrt`, `pow(a, b)`, `abs`, `sign`, `floor`, `ceil`, `min(a, b)`, `max(a, b)`, `hypot(x, y)`, `clamp(v, lo, hi)`, `step(x)`.
- **Safety limits:** Max 2048 characters, max nesting depth 32, max 512 bytecode instructions.

Example (nonlinear Duffing oscillator):
```json
{
  "type": "custom_ode",
  "mass_kg": 1.0,
  "x0_m": 1.0,
  "y0_m": 0.0,
  "vx0_m_s": 0.0,
  "vy0_m_s": 0.0,
  "expression_mode": "force",
  "ax_expr": "-k * x - beta * x^3 - b * vx + f0 * cos(wd * t)",
  "ay_expr": "0",
  "potential_energy_expr": "0.5 * k * x^2 + 0.25 * beta * x^4",
  "parameters": { "k": 10.0, "beta": 2.0, "b": 0.1, "f0": 0.5, "wd": 3.0 }
}
```

---

## 6. Experimental Integration Workflow

Typical end-to-end flow for overlaying a theoretical model on a tracked lab video:

```ts
// 1. Derive initial conditions from measured data (frames 2..=12 on Track 1)
const derived = await invoke<DerivedInitialConditions>("sim_derive_initial_conditions", {
  session,
  revision,
  tracks: [1],
  first: 2,
  last: 12,
  modelType: "projectile",
});

// 2. Compare theoretical prediction against experiment at exact physical times
const comparison = await invoke<ExperimentComparison>("sim_compare_experiment", {
  requestId: ++reqId,
  session,
  revision,
  tracks: [1],
  first: 2,
  last: 12,
  config: derived.config,
  options: {
    body_id: "body_1",
    dense_sample_count: 200,
    position_uncertainty_m: 0.005, // optional: enables chi-squared / reduced chi-squared
  },
});

// 3. Draw comparison.overlay_pixels on VideoStage canvas (already calibrated to image px)
// 4. Plot comparison.dense_result (smooth curve) alongside measured Mechanics.samples
// 5. Display comparison.stats.y.rms, comparison.stats.y.r_squared, and residual series
// 6. On slider drag: mutate config parameters and re-invoke sim_compare_experiment with ++reqId
// 7. Export combined CSV:
const saved = await invoke<boolean>("sim_export_comparison_csv", {
  session,
  revision,
  tracks: [1],
  first: 2,
  last: 12,
  config: updatedConfig,
  suggestedName: "Ball toss model comparison.csv",
});
```

### Multi-Body Experimental Comparison

The `options.body_id` field selects a simulated body. With `"com"`, positions and velocities refer to the center of mass and kinetic energy sums the individual bodies. Every measured object needs a mass and a mark at the same frame to contribute a system position. Automatic 1D collision initialization assumes elastic impacts and 2 cm radii. Both inputs are editable model assumptions.

Angular residuals use the model pivot. Pendulum angles start at the downward vertical. A center mark on a rolling object gives no independent measurement of spin or rotational energy, so the corresponding comparisons are omitted. The fit table leaves R² blank for constant predictions or effectively constant observations. RMS and bias remain available. Reduced chi-squared uses a fixed normalization (n − 1 for scalar observations and n for distances) and does not estimate the model's fitted parameter count.

---

## 7. Frontend Integration Notes for Claude

1. **Extend `HostAdapter` additively:** Keep existing `LabInvoke` unchanged and add a typed `SimInvoke` (from `api/simulation.d.ts`) or union helper in `frontend/src/lib/adapter/`.
2. **Coordinate Projection:** For `sim_compare_experiment`, Rust directly provides `overlay_pixels` (using exact inverse of `Calibration::world`) AND world SI positions (`position_m`). For standalone simulations without video calibration, map world meters to canvas pixels using a clean auto-scaled viewport in the simulation stage.
3. **Visual Distinction:** Render simulated trajectories with dashed/smooth theoretical styling (distinct from measured observation markers and error bars), and never mix simulated points into the experimental mark editor or tracking scores.
4. **Diagnostics Surface:** Always surface `diagnostics.warnings`, `diagnostics.conservation` (energy/momentum drift badges), `diagnostics.solver_used`, and `diagnostics.derived_metrics` so AP Physics students can inspect conservation laws and model assumptions.
5. **Fixtures:** Real Rust-generated JSON responses for `sim_catalog`, `sim_run` (Phase 1, 2, 3), `sim_derive_initial_conditions`, `sim_compare_experiment`, and `sim_field_grid` are stored under `api/fixtures/simulation/` for offline UI development and Vitest unit tests.
