# Physics Simulation System — Implementation Status

Last updated: 2026-12-17
Crate: `tracker-simulation` (`crates/simulation/`)
API Contract: [SIMULATION_API.md](SIMULATION_API.md) · [api/simulation.d.ts](api/simulation.d.ts)
Frontend Fixtures: `api/fixtures/simulation/`

---

## Completed Capabilities

### Architecture & Infrastructure
- **Separate portable crate (`tracker-simulation`)**: Pure Rust (`f64`, SI units), zero platform-specific dependencies, compiled and parity-verified on both Apple Silicon (`aarch64-apple-darwin`) and WebAssembly (`wasm32-unknown-unknown` via `scripts/check-sim-wasm.sh`).
- **Deterministic Numerical Solvers (`crates/simulation/src/solver.rs`)**:
  - Analytical closed-form solvers (where exact solutions exist)
  - Classical 4th-order Runge-Kutta (`rk4`)
  - Adaptive Dormand-Prince 5(4) (`adaptive_rk45`)
  - Symplectic Velocity Verlet (`velocity_verlet`)
  - Semi-Implicit / Symplectic Euler (`symplectic_euler`)
  - Time-reversible Strang-Boris electromagnetic pusher (`boris`)
  - Decoupled internal physics timestep (`physics_dt_s`) landing exactly on arbitrary sorted sample timestamps (including irregular intervals and mixed-speed iPhone slow-motion ramps).
  - Numerical instability, finiteness, step-budget, and cooperative cancellation guards.
- **Diagnostics (`crates/simulation/src/diagnostics.rs`)**:
  - Energy, linear momentum, and angular momentum conservation tracking (`initial`, `final`, `max_drift`, `relative_energy_drift`).
  - Automatic drift warnings (`energy_drift`, `numerical_energy_drift`), model-specific physical warnings (`large_angle_linear_approx`, `slipping_threshold_exceeded`, `mu_kinetic_exceeds_static`, `undamped_resonance`, `lc_resonance`).
  - Model-specific `derived_metrics` and discrete `events` (ground impact, bounce, collision, wall collision, static lock, velocity reversal, ramp stop).
- **Safe Mathematical Expression Engine (`crates/simulation/src/expr.rs`)**:
  - Custom tokenizer + Pratt parser → flat bytecode VM with fixed stack evaluation (zero heap allocations in ODE inner loops, zero arbitrary code execution).
  - Enforces strict character length (2048), nesting depth (32), and instruction (512) budgets plus identifier validation.
- **Additive Tauri 2 Integration (`src-tauri/src/simulation.rs`)**:
  - 12 additive `sim_*` commands registered alongside existing `lab_*` commands without modifying video decoding, tracking, timing correction, recovery, or v2 project compatibility.
  - Per-channel monotonic `requestId` latest-wins cancellation and explicit `sim_cancel`.
  - Background `spawn_blocking` execution keeps the AVFoundation frame worker and UI thread unblocked.
  - Native macOS file dialogs and atomic writes for CSV and `.sim.json` export/import.

### Phase 1 — Core Mechanics (Complete)
- [x] Constant velocity and constant accelerated motion (`constant_acceleration`) — analytical + numerical
- [x] 2D projectile motion (`projectile`) — ideal analytical, linear drag analytical, quadratic drag & drag medium $(\rho, C_d, A)$ numerical, wind, ground plane with bisected impact & bounce restitution
- [x] 1D free fall (`free_fall`) — ideal analytical, linear drag analytical, exact hyperbolic/trigonometric analytical for pure quadratic drag, combined drag & bounce numerical
- [x] Inclined planes with static and kinetic friction (`inclined_plane`) — exact piecewise stick-slip locking without numerical chatter, optional applied force and ramp stops, incline-frame and world coordinates
- [x] Spring-mass systems (`spring_mass`) — 1D horizontal/vertical/angled (exact analytical for undamped, underdamped, critically damped, and overdamped with gravity equilibrium shift) and nonlinear 2D planar spring / elastic pendulum
- [x] Simple and damped pendulums (`pendulum`) — exact nonlinear dynamics, AGM exact nonlinear period diagnostic, small-angle analytical comparison mode, polar & Cartesian bob outputs
- [x] Elastic and inelastic collisions (`collision`) — event-driven exact time-of-impact resolution in 1D and 2D for $N \ge 2$ bodies, configurable restitution $e \in [0, 1]$, optional walls and gravity
- [x] Uniform circular motion (`uniform_circular_motion`) — exact analytical kinematics, centripetal force, angular momentum

### Phase 2 — Advanced Mechanics (Complete)
- [x] Coupled springs (`coupled_springs`) — 1D chain of $N \ge 2$ masses & $N+1$ springs (fixed or free boundaries), closed-form 2-mass normal-mode & beat frequencies
- [x] Driven oscillations and resonance (`driven_oscillator`) — exact analytical transient + steady-state response, undamped resonance secular growth, $Q$ factor, resonance frequency, and numerical RK4/RK45 comparison
- [x] Rotational dynamics, torque, and moment of inertia (`rotational_dynamics`) — fixed-axis constant torque, viscous damping, torsional spring, harmonic drive torque
- [x] Rolling without slipping (`rolling_without_slipping`) — configurable shape factor $\beta = I/(mR^2)$, rotational + translational kinetic energy conservation, static-friction no-slip threshold validation
- [x] Gravitational attraction & orbital motion / multiple interacting bodies (`orbital_nbody`) — 2-body Keplerian diagnostics (semi-major axis, eccentricity, period) and N-body symplectic Velocity Verlet / RK4 / RK45
- [x] Configurable force fields (`force_field`) — arbitrary superposition of uniform, gravity, inverse-square, harmonic, and drag elements
- [x] Custom mathematical models (`custom_ode`) — safe bytecode-evaluated $a_x, a_y$ (or $F_x, F_y$) and optional $U(t, x, y)$ with user-defined tunable parameters

### Phase 3 — Electricity & Magnetism (Complete)
- [x] Point charges and Coulomb forces (`coulomb_nbody`) — multi-charge electrostatic dynamics with optional softening and external $\vec{E}$ field
- [x] Electric fields and potentials (`sim_field_grid` / `evaluate_electric_field_grid`) — 2D vector field $\vec{E}(x, y)$ and potential $V(x, y)$ grid with singularity clamping
- [x] Charged particle motion & Lorentz force (`charged_particle_em`) — 2D/3D motion in uniform $\vec{E}$ and $\vec{B}$ fields plus optional fixed source charges and gravity, integrated by default with the energy-conserving Strang-Boris pusher
- [x] Basic RC, RL, LC, and RLC circuits (`circuit`) — exact analytical DC step & AC sinusoidal solutions plus RK4/RK45 numerical solver with voltage drops, stored energies, and resistor power/dissipation

### Experimental Integration (Complete)
- [x] Automatic initial-condition derivation (`sim_derive_initial_conditions`) from measured video marks in `first..=last` (with local quadratic velocity estimation, sinusoidal stiffness estimation, Kåsa circle fitting, and 2-track collision extraction)
- [x] Evaluation at exact physical timestamps from `tracker-engine` (`Session::mechanics`), preserving irregular intervals and mixed-speed iPhone slow-motion timing without applying any extra slow-motion multiplier
- [x] Exact world-to-pixel overlay projection (`world_to_pixel`) matching `Calibration::world` inverse, plus optional dense smooth overlay curves
- [x] Per-frame residuals (`observed - predicted`) and goodness-of-fit statistics (`rms`, `mae`, `max_abs_error`, `bias`, `residual_std`, `r_squared`, `normalized_rms`, `chi_squared`, `reduced_chi_squared`)
- [x] Standalone simulation CSV (`sim_csv`, `sim_export_csv`) and combined experimental + theoretical + residual CSV (`sim_export_comparison_csv`)

### Frontend Enablement (Complete)
- [x] Mac Simulation and Compare workspaces with live Rust results. The hidden WKWebView check opens and steps each of the 18 model defaults and compares the Ball Toss tutorial with a projectile and coupled oscillators.
- [x] [Free-body diagram data](SIMULATION_API.md#45-force-components) for resolved planar forces, including static and kinetic friction.
- [x] Shared API specification ([SIMULATION_API.md](SIMULATION_API.md))
- [x] Strict TypeScript wire declarations ([api/simulation.d.ts](api/simulation.d.ts), verified with `tsc --noEmit --strict`)
- [x] 9 Rust-generated, schema-checked example JSON fixtures in `api/fixtures/simulation/`

---

## Pending Work

- **Optional Project-Embedded Persistence (Coordinated with Codex)**: Standalone `.sim.json` save/load (`sim_save_config`, `sim_load_config`) works today without altering existing v2 project files. Embedding simulation models directly inside experiment `.json` files is logged as a non-blocking coordination note in [BACKEND_REQUESTS.md](BACKEND_REQUESTS.md).
- Automatic nonlinear parameter fitting remains future work. The current app derives initial conditions and supports manual parameter adjustments.
- **Browser WASM Glue (Future Chromebook Release)**: `tracker-simulation` compiles and runs cleanly on `wasm32-unknown-unknown`; `wasm-bindgen` / browser worker adapter wrappers will be added alongside the Chromebook media adapter milestone.

---

## Known Limitations

1. **Irreversible Models and Pre-$t_0$ Queries**: Models with friction, collisions, ground bounce, viscous damping, air drag, or resistive dissipation do not integrate backward prior to `t0_s` and reject timestamps `< t0_s` with `invalid_config`. Conservative/analytical models support arbitrary timestamps before and after `t0_s`.
2. **Stiff ODEs**: `rk4`, `velocity_verlet`, and `adaptive_rk45` are explicit integrators. Extremely stiff custom equations or circuits with extreme $R, L, C$ ratios may require a smaller `physics_dt_s` or higher `max_steps`; if the step budget is exceeded, the solver aborts cleanly with `numerical_instability`.
3. **2D Collision Stacking / Simultaneous Multi-Body Resting Contact**: Event-driven hard-sphere collisions handle free collisions, 1D/2D elastic & inelastic impacts, and gravity floor bounces accurately, but dense resting piles of stacked rigid bodies under gravity are out of scope for an AP Physics hard-sphere impulse solver.
4. **Rolling Without Slipping Transition**: `rolling_without_slipping` models pure no-slip rolling analytically and emits a `slipping_threshold_exceeded` warning when $\mu_s < \frac{\beta}{1+\beta}|\tan\theta|$; coupled rolling-with-slipping transition dynamics are not yet modeled as a hybrid ODE.
5. **Magnetic Field Spatial Uniformity**: `charged_particle_em` currently models spatially uniform $\vec{B} = (B_x, B_y, B_z)$ combined with uniform + point-charge $\vec{E}(\vec{r})$; spatially varying magnetic fields $\vec{B}(\vec{r})$ (magnetic bottles/mirrors) are a future Phase 3 extension.
6. **Non-Spatial Models in Video Comparison**: `circuit` models cannot be compared spatially against video marks in `sim_compare_experiment` and return a descriptive `invalid_config` error.
