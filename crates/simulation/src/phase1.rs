use crate::ForceKind as Force;
use crate::{
    BodySample, CollisionBody, CollisionBounds, CollisionDimensions, DragMedium, FrictionState,
    PhysicsModel, SimError, SimulatedBodyResult, SimulationConfig, SimulationEvent,
    SimulationResult, SimulationWarning, SolverMethod, SpringAxis,
    diagnostics::{ConservationExpectations, build_diagnostics, build_system_samples},
    solver::{dispatch_second_order, resolve_physics_dt},
    types::pt,
};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn check_positive(name: &str, v: f64) -> Result<(), SimError> {
    if !v.is_finite() || v <= 0.0 {
        return Err(SimError::InvalidConfig(format!(
            "{name} must be finite and strictly positive"
        )));
    }
    Ok(())
}

fn check_non_negative(name: &str, v: f64) -> Result<(), SimError> {
    if !v.is_finite() || v < 0.0 {
        return Err(SimError::InvalidConfig(format!(
            "{name} must be finite and non-negative"
        )));
    }
    Ok(())
}

fn check_finite(name: &str, v: f64) -> Result<(), SimError> {
    if !v.is_finite() {
        return Err(SimError::InvalidConfig(format!("{name} must be finite")));
    }
    Ok(())
}

/// Stable `ln(cosh(z))` avoiding overflow for large `|z|`.
fn ln_cosh(z: f64) -> f64 {
    let a = z.abs();
    a + (0.5 * (1.0 + (-2.0 * a).exp())).ln()
}

/// Arithmetic-Geometric Mean for exact nonlinear pendulum period: `T = T_0 / AGM(1, cos(theta0/2))`.
fn agm(mut a: f64, mut b: f64) -> f64 {
    for _ in 0..32 {
        let next_a = 0.5 * (a + b);
        let next_b = (a * b).sqrt();
        if (next_a - next_b).abs() <= 1e-15 * next_a.abs().max(1.0) {
            return next_a;
        }
        a = next_a;
        b = next_b;
    }
    0.5 * (a + b)
}

/// Exact analytical solution for damped linear oscillator: `q'' + 2*gamma*q' + w0^2 * q = 0`.
/// Returns `(q(dt), q'(dt), q''(dt))`.
pub(crate) fn damped_harmonic_analytical(
    q0: f64,
    v0: f64,
    w0: f64,
    gamma: f64,
    dt: f64,
) -> (f64, f64, f64) {
    let zeta = if w0 > 0.0 { gamma / w0 } else { 0.0 };
    let (q, v) = if gamma == 0.0 {
        let (s, c) = (w0 * dt).sin_cos();
        let q = q0 * c + (v0 / w0) * s;
        let v = -q0 * w0 * s + v0 * c;
        (q, v)
    } else if zeta < 1.0 - 1e-12 {
        let wd = w0 * (1.0 - zeta * zeta).sqrt();
        let decay = (-gamma * dt).exp();
        let (s, c) = (wd * dt).sin_cos();
        let b_coeff = (v0 + gamma * q0) / wd;
        let q = decay * (q0 * c + b_coeff * s);
        let v = decay * ((-gamma * q0 + wd * b_coeff) * c + (-gamma * b_coeff - wd * q0) * s);
        (q, v)
    } else if (zeta - 1.0).abs() <= 1e-12 {
        let decay = (-gamma * dt).exp();
        let c2 = v0 + gamma * q0;
        let q = decay * (q0 + c2 * dt);
        let v = decay * (c2 - gamma * (q0 + c2 * dt));
        (q, v)
    } else {
        let beta = w0 * (zeta * zeta - 1.0).sqrt();
        let r1 = -gamma + beta;
        let r2 = -gamma - beta;
        let c1 = (v0 - r2 * q0) / (r1 - r2);
        let c2 = (r1 * q0 - v0) / (r1 - r2);
        let e1 = (r1 * dt).exp();
        let e2 = (r2 * dt).exp();
        let q = c1 * e1 + c2 * e2;
        let v = c1 * r1 * e1 + c2 * r2 * e2;
        (q, v)
    };
    let a = -2.0 * gamma * v - w0 * w0 * q;
    (q, v, a)
}

#[allow(clippy::too_many_arguments)]
pub fn run_phase1(
    config: &SimulationConfig,
    t0_s: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<SimulationResult, SimError> {
    match &config.model {
        PhysicsModel::ConstantAcceleration {
            mass_kg,
            x0_m,
            y0_m,
            vx0_m_s,
            vy0_m_s,
            ax_m_s2,
            ay_m_s2,
        } => run_constant_acceleration(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *mass_kg,
            *x0_m,
            *y0_m,
            *vx0_m_s,
            *vy0_m_s,
            *ax_m_s2,
            *ay_m_s2,
        ),
        PhysicsModel::Projectile {
            mass_kg,
            x0_m,
            y0_m,
            vx0_m_s,
            vy0_m_s,
            gravity_m_s2,
            linear_drag_kg_s,
            quadratic_drag_kg_m,
            drag_medium,
            wind_vx_m_s,
            wind_vy_m_s,
            ground_y_m,
            restitution,
        } => run_projectile_or_freefall(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            false,
            *mass_kg,
            *x0_m,
            *y0_m,
            *vx0_m_s,
            *vy0_m_s,
            *gravity_m_s2,
            *linear_drag_kg_s,
            *quadratic_drag_kg_m,
            *drag_medium,
            *wind_vx_m_s,
            *wind_vy_m_s,
            *ground_y_m,
            *restitution,
        ),
        PhysicsModel::FreeFall {
            mass_kg,
            x0_m,
            y0_m,
            vy0_m_s,
            gravity_m_s2,
            linear_drag_kg_s,
            quadratic_drag_kg_m,
            drag_medium,
            ground_y_m,
            restitution,
        } => run_projectile_or_freefall(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            true,
            *mass_kg,
            *x0_m,
            *y0_m,
            0.0,
            *vy0_m_s,
            *gravity_m_s2,
            *linear_drag_kg_s,
            *quadratic_drag_kg_m,
            *drag_medium,
            0.0,
            0.0,
            *ground_y_m,
            *restitution,
        ),
        PhysicsModel::InclinedPlane {
            mass_kg,
            incline_angle_rad,
            origin_x_m,
            origin_y_m,
            s0_m,
            vs0_m_s,
            gravity_m_s2,
            mu_static,
            mu_kinetic,
            applied_force_n,
            min_s_m,
            max_s_m,
        } => run_inclined_plane(
            config,
            t0_s,
            times,
            *mass_kg,
            *incline_angle_rad,
            *origin_x_m,
            *origin_y_m,
            *s0_m,
            *vs0_m_s,
            *gravity_m_s2,
            *mu_static,
            *mu_kinetic,
            *applied_force_n,
            *min_s_m,
            *max_s_m,
        ),
        PhysicsModel::SpringMass {
            mass_kg,
            stiffness_n_m,
            damping_kg_s,
            rest_length_m,
            anchor_x_m,
            anchor_y_m,
            axis,
            x0_m,
            y0_m,
            vx0_m_s,
            vy0_m_s,
            gravity_m_s2,
        } => run_spring_mass(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *mass_kg,
            *stiffness_n_m,
            *damping_kg_s,
            *rest_length_m,
            *anchor_x_m,
            *anchor_y_m,
            *axis,
            *x0_m,
            *y0_m,
            *vx0_m_s,
            *vy0_m_s,
            *gravity_m_s2,
        ),
        PhysicsModel::Pendulum {
            mass_kg,
            length_m,
            gravity_m_s2,
            damping_n_m_s,
            pivot_x_m,
            pivot_y_m,
            theta0_rad,
            omega0_rad_s,
            small_angle_approximation,
        } => run_pendulum(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *mass_kg,
            *length_m,
            *gravity_m_s2,
            *damping_n_m_s,
            *pivot_x_m,
            *pivot_y_m,
            *theta0_rad,
            *omega0_rad_s,
            *small_angle_approximation,
        ),
        PhysicsModel::Collision {
            dimensions,
            bodies,
            restitution,
            gravity_m_s2,
            bounds,
        } => run_collision(
            config,
            t0_s,
            times,
            max_steps,
            is_cancelled,
            *dimensions,
            bodies,
            *restitution,
            *gravity_m_s2,
            *bounds,
        ),
        PhysicsModel::UniformCircularMotion {
            mass_kg,
            center_x_m,
            center_y_m,
            radius_m,
            theta0_rad,
            omega_rad_s,
        } => run_uniform_circular_motion(
            config,
            t0_s,
            times,
            *mass_kg,
            *center_x_m,
            *center_y_m,
            *radius_m,
            *theta0_rad,
            *omega_rad_s,
        ),
        _ => unreachable!("non-Phase-1 model dispatched to run_phase1"),
    }
}

#[allow(clippy::too_many_arguments)]
fn run_constant_acceleration(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    mass_kg: f64,
    x0: f64,
    y0: f64,
    vx0: f64,
    vy0: f64,
    ax: f64,
    ay: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    for (n, v) in [
        ("x0_m", x0),
        ("y0_m", y0),
        ("vx0_m_s", vx0),
        ("vy0_m_s", vy0),
        ("ax_m_s2", ax),
        ("ay_m_s2", ay),
    ] {
        check_finite(n, v)?;
    }

    let y_ref = config.energy_reference_y_m;
    let fx = mass_kg * ax;
    let fy = mass_kg * ay;
    let force = pt(fx, fy);
    let acc = pt(ax, ay);

    let (samples, solver_used, analytical, dt_used, substeps) = if matches!(
        config.solver.method,
        SolverMethod::Auto | SolverMethod::Analytical
    ) {
        let mut out = Vec::with_capacity(times.len());
        for &t in times {
            let dt = t - t0;
            let x = x0 + vx0 * dt + 0.5 * ax * dt * dt;
            let y = y0 + vy0 * dt + 0.5 * ay * dt * dt;
            let vx = vx0 + ax * dt;
            let vy = vy0 + ay * dt;
            let u = -fx * x - fy * (y - y_ref);
            out.push(BodySample::planar(
                t,
                mass_kg,
                pt(x, y),
                pt(vx, vy),
                acc,
                force,
                u,
            ));
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else {
        let dt = resolve_physics_dt(&config.solver, t0, times, None);
        let (states, used, steps) = dispatch_second_order(
            config.solver.method,
            t0,
            &[x0, y0],
            &[vx0, vy0],
            times,
            dt,
            max_steps,
            rtol,
            atol,
            true,
            true,
            is_cancelled,
            |_t, _q, _v, a_out| {
                a_out[0] = ax;
                a_out[1] = ay;
                Ok(())
            },
        )?;
        let out = times
            .iter()
            .zip(states)
            .map(|(&t, (q, v))| {
                let u = -fx * q[0] - fy * (q[1] - y_ref);
                BodySample::planar(t, mass_kg, pt(q[0], q[1]), pt(v[0], v[1]), acc, force, u)
            })
            .collect();
        (out, used, false, dt, steps)
    };

    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, None)?;
    let zero_force = ax == 0.0 && ay == 0.0;
    let expectations = ConservationExpectations {
        energy: true,
        momentum: zero_force,
        angular_momentum: zero_force,
    };
    let mut metrics = BTreeMap::new();
    metrics.insert("acceleration_magnitude_m_s2".into(), ax.hypot(ay));
    metrics.insert("net_force_magnitude_n".into(), fx.hypot(fy));
    metrics.insert("initial_speed_m_s".into(), vx0.hypot(vy0));

    let diagnostics = build_diagnostics(
        &system,
        solver_used,
        analytical,
        dt_used,
        substeps,
        expectations,
        Vec::new(),
        metrics,
        Vec::new(),
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_projectile_or_freefall(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    is_free_fall: bool,
    mass_kg: f64,
    x0: f64,
    y0: f64,
    vx0: f64,
    vy0: f64,
    g: f64,
    b_lin: f64,
    c_quad_direct: f64,
    drag_medium: Option<DragMedium>,
    wind_vx: f64,
    wind_vy: f64,
    ground_y: Option<f64>,
    restitution: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_non_negative("gravity_m_s2", g)?;
    check_non_negative("linear_drag_kg_s", b_lin)?;
    check_non_negative("quadratic_drag_kg_m", c_quad_direct)?;
    for (n, v) in [
        ("x0_m", x0),
        ("y0_m", y0),
        ("vx0_m_s", vx0),
        ("vy0_m_s", vy0),
        ("wind_vx_m_s", wind_vx),
        ("wind_vy_m_s", wind_vy),
        ("restitution", restitution),
    ] {
        check_finite(n, v)?;
    }
    if !(0.0..=1.0).contains(&restitution) {
        return Err(SimError::InvalidConfig(
            "restitution must be between 0 and 1".into(),
        ));
    }
    let mut c_quad = c_quad_direct;
    if let Some(m) = drag_medium {
        check_non_negative("air_density_kg_m3", m.air_density_kg_m3)?;
        check_non_negative("drag_coefficient", m.drag_coefficient)?;
        check_non_negative("cross_section_area_m2", m.cross_section_area_m2)?;
        c_quad += m.quadratic_coeff();
    }
    if let Some(gy) = ground_y {
        check_finite("ground_y_m", gy)?;
        if y0 < gy - 1e-12 {
            return Err(SimError::InvalidConfig(
                "initial y0_m cannot start below ground_y_m".into(),
            ));
        }
    }

    let y_ref = config.energy_reference_y_m;
    let has_drag = b_lin > 0.0 || c_quad > 0.0;
    let has_ground = ground_y.is_some();

    let eval_force = |vx: f64, vy: f64| -> (f64, f64) {
        let rvx = vx - wind_vx;
        let rvy = vy - wind_vy;
        let rel_speed = rvx.hypot(rvy);
        let drag_factor = b_lin + c_quad * rel_speed;
        let fx = -drag_factor * rvx;
        let fy = -mass_kg * g - drag_factor * rvy;
        (fx, fy)
    };

    let mut derived = BTreeMap::new();
    let mut events = Vec::new();
    let warnings = Vec::new();

    if g > 0.0 {
        if c_quad > 0.0 {
            let vt =
                (-b_lin + (b_lin * b_lin + 4.0 * c_quad * mass_kg * g).sqrt()) / (2.0 * c_quad);
            derived.insert("terminal_velocity_m_s".into(), vt);
        } else if b_lin > 0.0 {
            derived.insert("terminal_velocity_m_s".into(), mass_kg * g / b_lin);
            derived.insert("drag_time_constant_s".into(), mass_kg / b_lin);
        } else {
            let t_apex = (vy0 / g).max(0.0);
            derived.insert("time_to_apex_s".into(), t_apex);
            derived.insert(
                "apex_y_m".into(),
                y0 + vy0 * t_apex - 0.5 * g * t_apex * t_apex,
            );
            if vy0 >= 0.0 {
                let t_flight = 2.0 * vy0 / g;
                derived.insert("flight_time_to_y0_s".into(), t_flight);
                derived.insert("range_at_y0_m".into(), vx0 * t_flight);
            }
        }
    }
    derived.insert("launch_speed_m_s".into(), vx0.hypot(vy0));
    derived.insert("launch_angle_rad".into(), vy0.atan2(vx0));
    derived.insert("effective_quadratic_drag_kg_m".into(), c_quad);

    // Check whether an exact analytical solution applies
    let can_analytical_zero_drag = !has_drag && !has_ground;
    let can_analytical_linear_drag = b_lin > 0.0 && c_quad == 0.0 && !has_ground;
    let can_analytical_1d_quad =
        is_free_fall && b_lin == 0.0 && c_quad > 0.0 && g > 0.0 && !has_ground;
    let can_analytical =
        can_analytical_zero_drag || can_analytical_linear_drag || can_analytical_1d_quad;

    let use_analytical = match config.solver.method {
        SolverMethod::Auto => can_analytical,
        SolverMethod::Analytical => {
            if !can_analytical {
                return Err(SimError::InvalidConfig(
                    "analytical solver is not available for 2D quadratic drag, combined drag, or ground bounce; use auto, rk4, or adaptive_rk45".into(),
                ));
            }
            true
        }
        _ => false,
    };

    let mut dissipated = Vec::with_capacity(times.len());

    let (mut samples, solver_used, analytical, dt_used, substeps) = if use_analytical {
        if (has_drag) && times.first().is_some_and(|&t| t < t0) {
            return Err(SimError::InvalidConfig(
                "requested sample time precedes t0_s for a damped/drag model".into(),
            ));
        }
        let mut out = Vec::with_capacity(times.len());
        let e0 = 0.5 * mass_kg * (vx0 * vx0 + vy0 * vy0) + mass_kg * g * (y0 - y_ref);
        for &t in times {
            let dt = t - t0;
            let (x, y, vx, vy) = if can_analytical_zero_drag {
                (
                    x0 + vx0 * dt,
                    y0 + vy0 * dt - 0.5 * g * dt * dt,
                    vx0,
                    vy0 - g * dt,
                )
            } else if can_analytical_linear_drag {
                let gamma = b_lin / mass_kg;
                let vt = g / gamma;
                let ux0 = vx0 - wind_vx;
                let uy0 = vy0 - wind_vy;
                let exp_term = (-gamma * dt).exp();
                let one_minus_exp_over_gamma = -(-gamma * dt).exp_m1() / gamma;
                let vx = wind_vx + ux0 * exp_term;
                let vy = wind_vy - vt + (uy0 + vt) * exp_term;
                let x = x0 + wind_vx * dt + ux0 * one_minus_exp_over_gamma;
                let y = y0 + (wind_vy - vt) * dt + (uy0 + vt) * one_minus_exp_over_gamma;
                (x, y, vx, vy)
            } else {
                // Exact 1D free fall with pure quadratic drag
                let vt = (mass_kg * g / c_quad).sqrt();
                let tau = vt / g;
                let (y, vy) = if vy0 > 0.0 {
                    let phi0 = (vy0 / vt).atan();
                    let t_apex = tau * phi0;
                    if dt <= t_apex {
                        let phi = phi0 - dt / tau;
                        let vy = vt * phi.tan();
                        let y = y0 + (mass_kg / c_quad) * (phi.cos() / phi0.cos()).ln();
                        (y, vy)
                    } else {
                        let y_apex = y0 - (mass_kg / c_quad) * phi0.cos().ln();
                        let td = dt - t_apex;
                        let vy = -vt * (td / tau).tanh();
                        let y = y_apex - (mass_kg / c_quad) * ln_cosh(td / tau);
                        (y, vy)
                    }
                } else {
                    let u0 = (-vy0) / vt;
                    if (u0 - 1.0).abs() <= 1e-14 {
                        (y0 - vt * dt, -vt)
                    } else if u0 < 1.0 {
                        let a0 = u0.atanh();
                        let z = dt / tau + a0;
                        let vy = -vt * z.tanh();
                        let y = y0 - (mass_kg / c_quad) * (ln_cosh(z) - ln_cosh(a0));
                        (y, vy)
                    } else {
                        let a0 = (1.0 / u0).atanh();
                        let z = dt / tau + a0;
                        let vy = -vt / z.tanh();
                        // ln(sinh(z) / sinh(a0)) stably
                        let ln_sinh = |val: f64| val + (0.5 * (1.0 - (-2.0 * val).exp())).ln();
                        let y = y0 - (mass_kg / c_quad) * (ln_sinh(z) - ln_sinh(a0));
                        (y, vy)
                    }
                };
                (x0, y, 0.0, vy)
            };
            let (fx, fy) = eval_force(vx, vy);
            let u = mass_kg * g * (y - y_ref);
            let sample = BodySample::planar(
                t,
                mass_kg,
                pt(x, y),
                pt(vx, vy),
                pt(fx / mass_kg, fy / mass_kg),
                pt(fx, fy),
                u,
            );
            dissipated.push(if has_drag && wind_vx == 0.0 && wind_vy == 0.0 {
                (e0 - sample.total_energy_j).max(0.0)
            } else {
                0.0
            });
            out.push(sample);
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else if let Some(gy) = ground_y {
        // Numerical RK4 with exact ground-impact bisection & restitution
        if times.first().is_some_and(|&t| t < t0) {
            return Err(SimError::InvalidConfig(
                "requested sample time precedes t0_s for ground-impact simulation".into(),
            ));
        }
        let dt = resolve_physics_dt(&config.solver, t0, times, None);
        let (out, diss, steps) = integrate_projectile_with_ground(
            t0,
            times,
            dt,
            max_steps,
            mass_kg,
            x0,
            y0,
            vx0,
            vy0,
            g,
            y_ref,
            gy,
            restitution,
            is_cancelled,
            &eval_force,
            &mut events,
        )?;
        dissipated = diss;
        (out, SolverMethod::Rk4, false, dt, steps)
    } else {
        // General numerical integration without ground contact
        let char_tau = if b_lin > 0.0 {
            Some(mass_kg / b_lin)
        } else if c_quad > 0.0 && g > 0.0 {
            Some((mass_kg / (c_quad * g)).sqrt())
        } else {
            None
        };
        let dt = resolve_physics_dt(&config.solver, t0, times, char_tau);
        let (states, used, steps) = dispatch_second_order(
            config.solver.method,
            t0,
            &[x0, y0],
            &[vx0, vy0],
            times,
            dt,
            max_steps,
            rtol,
            atol,
            !has_drag,
            !has_drag,
            is_cancelled,
            |_t, _q, v, a_out| {
                let (fx, fy) = eval_force(v[0], v[1]);
                a_out[0] = fx / mass_kg;
                a_out[1] = fy / mass_kg;
                Ok(())
            },
        )?;
        let e0 = 0.5 * mass_kg * (vx0 * vx0 + vy0 * vy0) + mass_kg * g * (y0 - y_ref);
        let mut out = Vec::with_capacity(times.len());
        for (&t, (q, v)) in times.iter().zip(states) {
            let (fx, fy) = eval_force(v[0], v[1]);
            let u = mass_kg * g * (q[1] - y_ref);
            let s = BodySample::planar(
                t,
                mass_kg,
                pt(q[0], q[1]),
                pt(v[0], v[1]),
                pt(fx / mass_kg, fy / mass_kg),
                pt(fx, fy),
                u,
            );
            dissipated.push(if has_drag && wind_vx == 0.0 && wind_vy == 0.0 {
                (e0 - s.total_energy_j).max(0.0)
            } else {
                0.0
            });
            out.push(s);
        }
        (out, used, false, dt, steps)
    };

    for sample in &mut samples {
        sample.add_force(Force::Gravity, 0., -mass_kg * g);
        // The ground solver freezes a settled projectile at rest.
        if ground_y == Some(sample.position_m.y)
            && sample.speed_m_s == 0.
            && sample.force_n.x == 0.
            && sample.force_n.y == 0.
        {
            sample.add_force(Force::Normal, 0., mass_kg * g);
        } else {
            let dx = sample.velocity_m_s.x - wind_vx;
            let dy = sample.velocity_m_s.y - wind_vy;
            let drag = c_quad * dx.hypot(dy);
            sample.add_force(Force::LinearDrag, -b_lin * dx, -b_lin * dy);
            sample.add_force(Force::QuadraticDrag, -drag * dx, -drag * dy);
        }
    }
    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;
    let energy_conserved = !has_drag && (!has_ground || (restitution - 1.0).abs() <= 1e-12);
    let expectations = ConservationExpectations {
        energy: energy_conserved,
        momentum: !has_drag && g == 0.0 && !has_ground,
        angular_momentum: !has_drag && g == 0.0 && !has_ground,
    };
    let diagnostics = build_diagnostics(
        &system,
        solver_used,
        analytical,
        dt_used,
        substeps,
        expectations,
        warnings,
        derived,
        events,
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn integrate_projectile_with_ground<F>(
    t0: f64,
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    mass_kg: f64,
    x0: f64,
    y0: f64,
    vx0: f64,
    vy0: f64,
    g: f64,
    y_ref: f64,
    ground_y: f64,
    restitution: f64,
    is_cancelled: &dyn Fn() -> bool,
    eval_force: &F,
    events: &mut Vec<SimulationEvent>,
) -> Result<(Vec<BodySample>, Vec<f64>, u64), SimError>
where
    F: Fn(f64, f64) -> (f64, f64),
{
    let rk4_step = |s: [f64; 4], h: f64| -> [f64; 4] {
        let f = |st: [f64; 4]| -> [f64; 4] {
            let (fx, fy) = eval_force(st[2], st[3]);
            [st[2], st[3], fx / mass_kg, fy / mass_kg]
        };
        let k1 = f(s);
        let s2 = [
            s[0] + 0.5 * h * k1[0],
            s[1] + 0.5 * h * k1[1],
            s[2] + 0.5 * h * k1[2],
            s[3] + 0.5 * h * k1[3],
        ];
        let k2 = f(s2);
        let s3 = [
            s[0] + 0.5 * h * k2[0],
            s[1] + 0.5 * h * k2[1],
            s[2] + 0.5 * h * k2[2],
            s[3] + 0.5 * h * k2[3],
        ];
        let k3 = f(s3);
        let s4 = [
            s[0] + h * k3[0],
            s[1] + h * k3[1],
            s[2] + h * k3[2],
            s[3] + h * k3[3],
        ];
        let k4 = f(s4);
        let c = h / 6.0;
        [
            s[0] + c * (k1[0] + 2.0 * k2[0] + 2.0 * k3[0] + k4[0]),
            s[1] + c * (k1[1] + 2.0 * k2[1] + 2.0 * k3[1] + k4[1]),
            s[2] + c * (k1[2] + 2.0 * k2[2] + 2.0 * k3[2] + k4[2]),
            s[3] + c * (k1[3] + 2.0 * k2[3] + 2.0 * k3[3] + k4[3]),
        ]
    };

    let mut state = [x0, y0, vx0, vy0];
    let mut resting = (y0 - ground_y).abs() <= 1e-12 && vy0 <= 0.0 && g > 0.0;
    if resting {
        state[1] = ground_y;
        state[3] = 0.0;
        if restitution == 0.0 {
            state[2] = 0.0;
        }
    }

    let e0 = 0.5 * mass_kg * (vx0 * vx0 + vy0 * vy0) + mass_kg * g * (y0 - y_ref);
    let mut t = t0;
    let mut substeps: u64 = 0;
    let mut samples = Vec::with_capacity(times.len());
    let mut dissipated = Vec::with_capacity(times.len());
    let settle_v = (1e-4 * g * physics_dt).max(1e-6);

    for &target in times {
        while target - t > 1e-15 {
            if substeps >= max_steps {
                return Err(SimError::NumericalInstability(format!(
                    "ground-impact projectile exceeded step budget ({max_steps})"
                )));
            }
            if substeps.is_multiple_of(1024) && is_cancelled() {
                return Err(SimError::Cancelled);
            }
            let h = (target - t).min(physics_dt);
            if resting {
                // Rests on ground (vertical motion locked; horizontal coasts if frictionless or stopped on e=0)
                t = target;
                break;
            }
            let next = rk4_step(state, h);
            if !next.iter().all(|v| v.is_finite()) {
                return Err(SimError::NumericalInstability(format!(
                    "projectile state diverged at t = {:.6} s",
                    t + h
                )));
            }
            if next[1] < ground_y && state[1] >= ground_y - 1e-12 {
                // Bisect exact crossing time within [0, h]
                let mut lo = 0.0;
                let mut hi = h;
                for _ in 0..40 {
                    let mid = 0.5 * (lo + hi);
                    let probe = rk4_step(state, mid);
                    if probe[1] >= ground_y {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                let hit = rk4_step(state, lo);
                let t_hit = t + lo;
                let vy_in = hit[3];
                let vy_out = -restitution * vy_in;
                state = [hit[0], ground_y, hit[2], vy_out];
                t = t_hit;
                if restitution == 0.0 || vy_out < settle_v {
                    state[3] = 0.0;
                    state[2] = 0.0;
                    resting = true;
                    events.push(SimulationEvent {
                        t_s: t_hit,
                        kind: "ground_impact".into(),
                        description: format!(
                            "Landed on ground at x = {:.4} m (vy_in = {:.4} m/s)",
                            state[0], vy_in
                        ),
                    });
                } else {
                    events.push(SimulationEvent {
                        t_s: t_hit,
                        kind: "bounce".into(),
                        description: format!(
                            "Bounced at x = {:.4} m (vy: {:.4} -> {:.4} m/s)",
                            state[0], vy_in, vy_out
                        ),
                    });
                }
            } else {
                state = next;
                t += h;
            }
            substeps += 1;
        }
        let (fx, fy) = if resting {
            (0.0, 0.0)
        } else {
            eval_force(state[2], state[3])
        };
        let u = mass_kg * g * (state[1] - y_ref);
        let sample = BodySample::planar(
            target,
            mass_kg,
            pt(state[0], state[1]),
            pt(state[2], state[3]),
            pt(fx / mass_kg, fy / mass_kg),
            pt(fx, fy),
            u,
        );
        dissipated.push((e0 - sample.total_energy_j).max(0.0));
        samples.push(sample);
    }

    Ok((samples, dissipated, substeps))
}

#[allow(clippy::too_many_arguments)]
fn run_inclined_plane(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    mass_kg: f64,
    theta: f64,
    origin_x: f64,
    origin_y: f64,
    s0: f64,
    vs0: f64,
    g: f64,
    mu_s: f64,
    mu_k: f64,
    f_applied: f64,
    min_s: Option<f64>,
    max_s: Option<f64>,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_non_negative("gravity_m_s2", g)?;
    check_non_negative("mu_static", mu_s)?;
    check_non_negative("mu_kinetic", mu_k)?;
    for (n, v) in [
        ("incline_angle_rad", theta),
        ("origin_x_m", origin_x),
        ("origin_y_m", origin_y),
        ("s0_m", s0),
        ("vs0_m_s", vs0),
        ("applied_force_n", f_applied),
    ] {
        check_finite(n, v)?;
    }
    if theta.abs() >= FRAC_PI_2 {
        return Err(SimError::InvalidConfig(
            "incline_angle_rad must be strictly between -pi/2 and pi/2".into(),
        ));
    }
    if let (Some(lo), Some(hi)) = (min_s, max_s) {
        check_finite("min_s_m", lo)?;
        check_finite("max_s_m", hi)?;
        if lo > hi {
            return Err(SimError::InvalidConfig(
                "min_s_m cannot exceed max_s_m".into(),
            ));
        }
    }
    if min_s.is_some_and(|lo| s0 < lo - 1e-12) || max_s.is_some_and(|hi| s0 > hi + 1e-12) {
        return Err(SimError::InvalidConfig(
            "initial position s0_m lies outside ramp bounds [min_s_m, max_s_m]".into(),
        ));
    }
    if times.first().is_some_and(|&t| t < t0) {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for inclined_plane model".into(),
        ));
    }

    let mut warnings = Vec::new();
    if mu_k > mu_s + 1e-12 {
        warnings.push(SimulationWarning {
            code: "mu_kinetic_exceeds_static".into(),
            message: format!(
                "mu_kinetic ({mu_k:.4}) exceeds mu_static ({mu_s:.4}), which is physically unusual."
            ),
            t_s: None,
        });
    }

    let (sin_t, cos_t) = theta.sin_cos();
    let normal_n = mass_kg * g * cos_t;
    let f_drive = f_applied - mass_kg * g * sin_t;
    let fs_max = mu_s * normal_n;
    let fk = mu_k * normal_n;
    let y_ref = config.energy_reference_y_m;

    let accel_for = |s_cur: f64, v_cur: f64| -> (f64, FrictionState) {
        let at_min = min_s.is_some_and(|lo| s_cur <= lo + 1e-12);
        let at_max = max_s.is_some_and(|hi| s_cur >= hi - 1e-12);
        if v_cur.abs() <= 1e-13 {
            if f_drive.abs() <= fs_max + 1e-12 {
                (
                    0.0,
                    if mu_s > 0.0 {
                        FrictionState::Static
                    } else {
                        FrictionState::Free
                    },
                )
            } else {
                let dir = f_drive.signum();
                if (at_min && dir < 0.0) || (at_max && dir > 0.0) {
                    (0.0, FrictionState::Static)
                } else {
                    let f_net = f_drive - dir * fk;
                    let state = if mu_k > 0.0 {
                        FrictionState::Kinetic
                    } else {
                        FrictionState::Free
                    };
                    (f_net / mass_kg, state)
                }
            }
        } else {
            let dir = v_cur.signum();
            let f_net = f_drive - dir * fk;
            let state = if mu_k > 0.0 {
                FrictionState::Kinetic
            } else {
                FrictionState::Free
            };
            (f_net / mass_kg, state)
        }
    };

    let mut t = t0;
    let mut s = s0;
    let mut v = vs0;
    let mut diss_total = 0.0_f64;
    let mut events = Vec::new();
    let mut samples = Vec::with_capacity(times.len());
    let mut dissipated = Vec::with_capacity(times.len());
    let mut substeps: u64 = 0;

    for &target in times {
        let mut guard = 0;
        while target - t > 1e-14 {
            guard += 1;
            if guard > 64 {
                break;
            }
            let rem = target - t;
            let (a, state) = accel_for(s, v);
            if v.abs() <= 1e-13 && a.abs() <= 1e-15 {
                t = target;
                break;
            }
            // Find earliest event: velocity zero crossing or ramp stop
            let mut dt_ev = rem;
            let mut ev_kind: Option<&str> = None;

            if v.abs() > 1e-13 && v * a < 0.0 {
                let t_zero = -v / a;
                if t_zero > 1e-15 && t_zero < dt_ev {
                    dt_ev = t_zero;
                    ev_kind = Some("zero_velocity");
                }
            }

            // Check min_s / max_s boundary crossing: 0.5*a*dt^2 + v*dt + (s - bound) = 0
            let check_bound = |bound: f64| -> Option<f64> {
                let ds = s - bound;
                if a.abs() <= 1e-15 {
                    if v.abs() <= 1e-15 {
                        return None;
                    }
                    let tau = -ds / v;
                    (tau > 1e-14).then_some(tau)
                } else {
                    let disc = v * v - 2.0 * a * ds;
                    if disc < 0.0 {
                        return None;
                    }
                    let sqrt_d = disc.sqrt();
                    let t1 = (-v - sqrt_d) / a;
                    let t2 = (-v + sqrt_d) / a;
                    let mut best = f64::INFINITY;
                    if t1 > 1e-14 {
                        best = best.min(t1);
                    }
                    if t2 > 1e-14 {
                        best = best.min(t2);
                    }
                    best.is_finite().then_some(best)
                }
            };
            if let Some(lo) = min_s
                && let Some(tb) = check_bound(lo)
                && tb < dt_ev
                && (s > lo + 1e-12 || v < 0.0)
            {
                dt_ev = tb;
                ev_kind = Some("min_stop");
            }
            if let Some(hi) = max_s
                && let Some(tb) = check_bound(hi)
                && tb < dt_ev
                && (s < hi - 1e-12 || v > 0.0)
            {
                dt_ev = tb;
                ev_kind = Some("max_stop");
            }

            let ds_step = v * dt_ev + 0.5 * a * dt_ev * dt_ev;
            if matches!(state, FrictionState::Kinetic) {
                diss_total += fk * ds_step.abs();
            }
            s += ds_step;
            v += a * dt_ev;
            t += dt_ev;
            substeps += 1;

            match ev_kind {
                Some("zero_velocity") => {
                    v = 0.0;
                    let (a_after, st_after) = accel_for(s, 0.0);
                    if a_after == 0.0 {
                        events.push(SimulationEvent {
                            t_s: t,
                            kind: "static_lock".into(),
                            description: format!(
                                "Block stopped at s = {s:.4} m and locked under static friction"
                            ),
                        });
                    } else {
                        events.push(SimulationEvent {
                            t_s: t,
                            kind: "velocity_reversal".into(),
                            description: format!(
                                "Block reversed direction at s = {s:.4} m ({st_after:?})"
                            ),
                        });
                    }
                }
                Some("min_stop") => {
                    s = min_s.unwrap();
                    diss_total += 0.5 * mass_kg * v * v;
                    v = 0.0;
                    events.push(SimulationEvent {
                        t_s: t,
                        kind: "ramp_stop".into(),
                        description: format!("Reached lower ramp stop at s = {s:.4} m"),
                    });
                }
                Some("max_stop") => {
                    s = max_s.unwrap();
                    diss_total += 0.5 * mass_kg * v * v;
                    v = 0.0;
                    events.push(SimulationEvent {
                        t_s: t,
                        kind: "ramp_stop".into(),
                        description: format!("Reached upper ramp stop at s = {s:.4} m"),
                    });
                }
                _ => {}
            }
        }

        let (a_now, fric_state) = accel_for(s, v);
        let x = origin_x + s * cos_t;
        let y = origin_y + s * sin_t;
        let vx = v * cos_t;
        let vy = v * sin_t;
        let ax = a_now * cos_t;
        let ay = a_now * sin_t;
        let u = mass_kg * g * (y - y_ref);
        let mut sample = BodySample::planar(
            target,
            mass_kg,
            pt(x, y),
            pt(vx, vy),
            pt(ax, ay),
            pt(mass_kg * ax, mass_kg * ay),
            u,
        );
        sample.incline_s_m = Some(s);
        sample.incline_v_m_s = Some(v);
        sample.incline_a_m_s2 = Some(a_now);
        sample.friction_state = Some(fric_state);
        sample.add_force(Force::Gravity, 0., -mass_kg * g);
        sample.add_force(Force::Normal, -normal_n * sin_t, normal_n * cos_t);
        sample.add_force(Force::Applied, f_applied * cos_t, f_applied * sin_t);
        let reaction = mass_kg * a_now - f_drive;
        let kind = match fric_state {
            FrictionState::Kinetic => Force::KineticFriction,
            FrictionState::Static if f_drive.abs() <= fs_max + 1e-12 => Force::StaticFriction,
            // When the block is held by a hard end stop the reaction is a
            // contact normal along the ramp, not unbounded static friction.
            _ => Force::Normal,
        };
        if fric_state != FrictionState::Free {
            sample.add_force(kind, reaction * cos_t, reaction * sin_t);
        }
        samples.push(sample);
        dissipated.push(diss_total);
    }

    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;
    let conservative = mu_k == 0.0 && f_applied == 0.0 && min_s.is_none() && max_s.is_none();
    let expectations = ConservationExpectations {
        energy: conservative,
        momentum: false,
        angular_momentum: false,
    };

    let mut derived = BTreeMap::new();
    derived.insert("normal_force_n".into(), normal_n);
    derived.insert("max_static_friction_n".into(), fs_max);
    derived.insert("kinetic_friction_n".into(), fk);
    derived.insert("driving_force_n".into(), f_drive);
    derived.insert("critical_slip_angle_rad".into(), mu_s.atan());

    let diagnostics = build_diagnostics(
        &system,
        SolverMethod::Analytical,
        true,
        0.0,
        substeps,
        expectations,
        warnings,
        derived,
        events,
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_spring_mass(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    mass_kg: f64,
    k: f64,
    b: f64,
    rest_len: f64,
    anchor_x: f64,
    anchor_y: f64,
    axis: SpringAxis,
    x0: f64,
    y0: f64,
    vx0: f64,
    vy0: f64,
    g: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_positive("stiffness_n_m", k)?;
    check_non_negative("damping_kg_s", b)?;
    check_non_negative("rest_length_m", rest_len)?;
    check_non_negative("gravity_m_s2", g)?;
    for (n, v) in [
        ("anchor_x_m", anchor_x),
        ("anchor_y_m", anchor_y),
        ("x0_m", x0),
        ("y0_m", y0),
        ("vx0_m_s", vx0),
        ("vy0_m_s", vy0),
    ] {
        check_finite(n, v)?;
    }

    let y_ref = config.energy_reference_y_m;
    let w0 = (k / mass_kg).sqrt();
    let gamma = b / (2.0 * mass_kg);
    let zeta = gamma / w0;
    let period = TAU / w0;

    let mut derived = BTreeMap::new();
    derived.insert("natural_omega_rad_s".into(), w0);
    derived.insert("natural_frequency_hz".into(), w0 / TAU);
    derived.insert("period_s".into(), period);
    derived.insert("damping_ratio".into(), zeta);
    if zeta < 1.0 {
        let wd = w0 * (1.0 - zeta * zeta).sqrt();
        derived.insert("damped_omega_rad_s".into(), wd);
        derived.insert("damped_period_s".into(), TAU / wd);
    }

    let mut dissipated = Vec::with_capacity(times.len());

    let (samples, solver_used, analytical, dt_used, substeps) = match axis {
        SpringAxis::Horizontal1d | SpringAxis::Vertical1d | SpringAxis::AxisAngle { .. } => {
            let (ux, uy) = match axis {
                SpringAxis::Horizontal1d => (1.0, 0.0),
                SpringAxis::Vertical1d => (0.0, 1.0),
                SpringAxis::AxisAngle { angle_rad } => {
                    check_finite("axis.angle_rad", angle_rad)?;
                    (angle_rad.cos(), angle_rad.sin())
                }
                SpringAxis::Planar2d => unreachable!(),
            };
            let dx0 = x0 - anchor_x;
            let dy0 = y0 - anchor_y;
            let s0 = dx0 * ux + dy0 * uy;
            let vs0 = vx0 * ux + vy0 * uy;
            let perp_x = x0 - s0 * ux;
            let perp_y = y0 - s0 * uy;

            // Unstretched equilibrium coordinate along axis
            let s_rest = if rest_len == 0.0 {
                0.0
            } else if matches!(axis, SpringAxis::Vertical1d) {
                if s0 <= 0.0 { -rest_len } else { rest_len }
            } else if s0 >= 0.0 {
                rest_len
            } else {
                -rest_len
            };
            let s_eq = s_rest - (mass_kg * g * uy) / k;
            let add_forces = |sample: &mut BodySample, stretch: f64, vs: f64| {
                sample.add_force(Force::Spring, -k * stretch * ux, -k * stretch * uy);
                sample.add_force(Force::LinearDrag, -b * vs * ux, -b * vs * uy);
                sample.add_force(Force::Gravity, 0., -mass_kg * g);
                let normal = mass_kg * g * ux;
                sample.add_force(Force::Normal, -normal * uy, normal * ux);
            };
            let xi0 = s0 - s_eq;
            derived.insert("equilibrium_x_m".into(), perp_x + s_eq * ux);
            derived.insert("equilibrium_y_m".into(), perp_y + s_eq * uy);

            let e0 = {
                let stretch0 = s0 - s_rest;
                0.5 * mass_kg * vs0 * vs0
                    + 0.5 * k * stretch0 * stretch0
                    + mass_kg * g * (y0 - y_ref)
            };

            let use_analytical = matches!(
                config.solver.method,
                SolverMethod::Auto | SolverMethod::Analytical
            );
            if use_analytical {
                if b > 0.0 && times.first().is_some_and(|&t| t < t0) {
                    return Err(SimError::InvalidConfig(
                        "requested sample time precedes t0_s for a damped spring_mass".into(),
                    ));
                }
                let mut out = Vec::with_capacity(times.len());
                for &t in times {
                    let (xi, vs, a_s) = damped_harmonic_analytical(xi0, vs0, w0, gamma, t - t0);
                    let s = s_eq + xi;
                    let x = perp_x + s * ux;
                    let y = perp_y + s * uy;
                    let vx = vs * ux;
                    let vy = vs * uy;
                    let ax = a_s * ux;
                    let ay = a_s * uy;
                    let stretch = s - s_rest;
                    let u = 0.5 * k * stretch * stretch + mass_kg * g * (y - y_ref);
                    let mut sample = BodySample::planar(
                        t,
                        mass_kg,
                        pt(x, y),
                        pt(vx, vy),
                        pt(ax, ay),
                        pt(mass_kg * ax, mass_kg * ay),
                        u,
                    );
                    add_forces(&mut sample, stretch, vs);
                    dissipated.push(if b > 0.0 {
                        (e0 - sample.total_energy_j).max(0.0)
                    } else {
                        0.0
                    });
                    out.push(sample);
                }
                (out, SolverMethod::Analytical, true, 0.0, 0)
            } else {
                let dt = resolve_physics_dt(&config.solver, t0, times, Some(period));
                let (states, used, steps) = dispatch_second_order(
                    config.solver.method,
                    t0,
                    &[xi0],
                    &[vs0],
                    times,
                    dt,
                    max_steps,
                    rtol,
                    atol,
                    b == 0.0,
                    b == 0.0,
                    is_cancelled,
                    |_t, q, v, a_out| {
                        a_out[0] = (-k * q[0] - b * v[0]) / mass_kg;
                        Ok(())
                    },
                )?;
                let mut out = Vec::with_capacity(times.len());
                for (&t, (q, v)) in times.iter().zip(states) {
                    let s = s_eq + q[0];
                    let vs = v[0];
                    let a_s = (-k * q[0] - b * vs) / mass_kg;
                    let x = perp_x + s * ux;
                    let y = perp_y + s * uy;
                    let stretch = s - s_rest;
                    let u = 0.5 * k * stretch * stretch + mass_kg * g * (y - y_ref);
                    let mut sample = BodySample::planar(
                        t,
                        mass_kg,
                        pt(x, y),
                        pt(vs * ux, vs * uy),
                        pt(a_s * ux, a_s * uy),
                        pt(mass_kg * a_s * ux, mass_kg * a_s * uy),
                        u,
                    );
                    add_forces(&mut sample, stretch, vs);
                    dissipated.push(if b > 0.0 {
                        (e0 - sample.total_energy_j).max(0.0)
                    } else {
                        0.0
                    });
                    out.push(sample);
                }
                (out, used, false, dt, steps)
            }
        }
        SpringAxis::Planar2d => {
            let dt = resolve_physics_dt(&config.solver, t0, times, Some(period));
            let eval_force_2d = |x: f64, y: f64, vx: f64, vy: f64| -> (f64, f64, f64) {
                let dx = x - anchor_x;
                let dy = y - anchor_y;
                let r = dx.hypot(dy);
                let (fsx, fsy) = if rest_len == 0.0 {
                    (-k * dx, -k * dy)
                } else if r > 1e-15 {
                    let mag = -k * (r - rest_len) / r;
                    (mag * dx, mag * dy)
                } else {
                    (0.0, 0.0)
                };
                let fx = fsx - b * vx;
                let fy = fsy - mass_kg * g - b * vy;
                let u = 0.5 * k * (r - rest_len).powi(2) + mass_kg * g * (y - y_ref);
                (fx, fy, u)
            };
            let (_, _, u0) = eval_force_2d(x0, y0, vx0, vy0);
            let e0 = 0.5 * mass_kg * (vx0 * vx0 + vy0 * vy0) + u0;

            let (states, used, steps) = dispatch_second_order(
                config.solver.method,
                t0,
                &[x0, y0],
                &[vx0, vy0],
                times,
                dt,
                max_steps,
                rtol,
                atol,
                b == 0.0,
                b == 0.0,
                is_cancelled,
                |_t, q, v, a_out| {
                    let (fx, fy, _) = eval_force_2d(q[0], q[1], v[0], v[1]);
                    a_out[0] = fx / mass_kg;
                    a_out[1] = fy / mass_kg;
                    Ok(())
                },
            )?;
            let mut out = Vec::with_capacity(times.len());
            for (&t, (q, v)) in times.iter().zip(states) {
                let (fx, fy, u) = eval_force_2d(q[0], q[1], v[0], v[1]);
                let mut sample = BodySample::planar(
                    t,
                    mass_kg,
                    pt(q[0], q[1]),
                    pt(v[0], v[1]),
                    pt(fx / mass_kg, fy / mass_kg),
                    pt(fx, fy),
                    u,
                );
                sample.add_force(Force::Spring, fx + b * v[0], fy + mass_kg * g + b * v[1]);
                sample.add_force(Force::LinearDrag, -b * v[0], -b * v[1]);
                sample.add_force(Force::Gravity, 0., -mass_kg * g);
                dissipated.push(if b > 0.0 {
                    (e0 - sample.total_energy_j).max(0.0)
                } else {
                    0.0
                });
                out.push(sample);
            }
            (out, used, false, dt, steps)
        }
    };

    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;
    let expectations = ConservationExpectations {
        energy: b == 0.0,
        momentum: false,
        angular_momentum: matches!(axis, SpringAxis::Planar2d)
            && b == 0.0
            && g == 0.0
            && anchor_x == 0.0
            && anchor_y == 0.0,
    };
    let diagnostics = build_diagnostics(
        &system,
        solver_used,
        analytical,
        dt_used,
        substeps,
        expectations,
        Vec::new(),
        derived,
        Vec::new(),
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_pendulum(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    mass_kg: f64,
    length_m: f64,
    g: f64,
    damping: f64,
    pivot_x: f64,
    pivot_y: f64,
    theta0: f64,
    omega0: f64,
    small_angle: bool,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_positive("length_m", length_m)?;
    check_non_negative("gravity_m_s2", g)?;
    check_non_negative("damping_n_m_s", damping)?;
    for (n, v) in [
        ("pivot_x_m", pivot_x),
        ("pivot_y_m", pivot_y),
        ("theta0_rad", theta0),
        ("omega0_rad_s", omega0),
    ] {
        check_finite(n, v)?;
    }

    let y_ref = config.energy_reference_y_m;
    let inertia = mass_kg * length_m * length_m;
    let w0 = (g / length_m).sqrt();
    let gamma = damping / (2.0 * inertia);
    let period_small = if w0 > 0.0 { TAU / w0 } else { 1.0 };

    let mut derived = BTreeMap::new();
    let mut warnings = Vec::new();
    derived.insert("moment_of_inertia_kg_m2".into(), inertia);
    if w0 > 0.0 {
        derived.insert("small_angle_omega_rad_s".into(), w0);
        derived.insert("small_angle_period_s".into(), period_small);
        derived.insert("damping_ratio".into(), gamma / w0);
        if damping == 0.0 && omega0 == 0.0 && theta0.abs() < PI - 1e-9 {
            let exact_period = period_small / agm(1.0, (0.5 * theta0).cos());
            derived.insert("exact_nonlinear_period_s".into(), exact_period);
        }
    }
    if small_angle && theta0.abs() > 0.35 {
        warnings.push(SimulationWarning {
            code: "large_angle_linear_approx".into(),
            message: format!(
                "Small-angle approximation used with |theta0| = {:.1}° (> 20°); disable small_angle_approximation for exact nonlinear dynamics.",
                theta0.to_degrees().abs()
            ),
            t_s: None,
        });
    }

    let make_sample = |t: f64, theta: f64, omega: f64, alpha: f64| -> BodySample {
        let (s, c) = theta.sin_cos();
        let x = pivot_x + length_m * s;
        let y = pivot_y - length_m * c;
        let vx = length_m * omega * c;
        let vy = length_m * omega * s;
        let ax = length_m * alpha * c - length_m * omega * omega * s;
        let ay = length_m * alpha * s + length_m * omega * omega * c;
        let u = if small_angle {
            mass_kg * g * (pivot_y - length_m - y_ref)
                + 0.5 * mass_kg * g * length_m * theta * theta
        } else {
            mass_kg * g * (y - y_ref)
        };
        let mut sample = BodySample::planar(
            t,
            mass_kg,
            pt(x, y),
            pt(vx, vy),
            pt(ax, ay),
            pt(mass_kg * ax, mass_kg * ay),
            u,
        );
        // Only the nonlinear pendulum resolves the actual tangential weight.
        // The small-angle approximation replaces sin(theta) by theta.
        if !small_angle {
            let tension = mass_kg * (length_m * omega * omega + g * c);
            let drag = -damping * omega / length_m;
            sample.add_force(Force::Gravity, 0., -mass_kg * g);
            sample.add_force(Force::Tension, -tension * s, tension * c);
            sample.add_force(Force::LinearDrag, drag * c, drag * s);
        }
        sample.angular_momentum_kg_m2_s = inertia * omega;
        sample.angle_rad = Some(theta);
        sample.omega_rad_s = Some(omega);
        sample.alpha_rad_s2 = Some(alpha);
        sample.torque_n_m = Some(inertia * alpha);
        sample
    };

    let e0 = make_sample(t0, theta0, omega0, 0.0).total_energy_j;
    let use_analytical = small_angle
        && w0 > 0.0
        && matches!(
            config.solver.method,
            SolverMethod::Auto | SolverMethod::Analytical
        );

    let mut dissipated = Vec::with_capacity(times.len());

    let (samples, solver_used, analytical, dt_used, substeps) = if use_analytical {
        if damping > 0.0 && times.first().is_some_and(|&t| t < t0) {
            return Err(SimError::InvalidConfig(
                "requested sample time precedes t0_s for a damped pendulum".into(),
            ));
        }
        let mut out = Vec::with_capacity(times.len());
        for &t in times {
            let (theta, omega, alpha) =
                damped_harmonic_analytical(theta0, omega0, w0, gamma, t - t0);
            let sample = make_sample(t, theta, omega, alpha);
            dissipated.push(if damping > 0.0 {
                (e0 - sample.total_energy_j).max(0.0)
            } else {
                0.0
            });
            out.push(sample);
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else {
        let dt = resolve_physics_dt(&config.solver, t0, times, Some(period_small));
        let (states, used, steps) = dispatch_second_order(
            config.solver.method,
            t0,
            &[theta0],
            &[omega0],
            times,
            dt,
            max_steps,
            rtol,
            atol,
            damping == 0.0,
            damping == 0.0,
            is_cancelled,
            |_t, q, v, a_out| {
                let restore = if small_angle { q[0] } else { q[0].sin() };
                a_out[0] = -(g / length_m) * restore - (damping / inertia) * v[0];
                Ok(())
            },
        )?;
        let mut out = Vec::with_capacity(times.len());
        for (&t, (q, v)) in times.iter().zip(states) {
            let restore = if small_angle { q[0] } else { q[0].sin() };
            let alpha = -(g / length_m) * restore - (damping / inertia) * v[0];
            let sample = make_sample(t, q[0], v[0], alpha);
            dissipated.push(if damping > 0.0 {
                (e0 - sample.total_energy_j).max(0.0)
            } else {
                0.0
            });
            out.push(sample);
        }
        (out, used, false, dt, steps)
    };

    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;
    let expectations = ConservationExpectations {
        energy: damping == 0.0,
        momentum: false,
        angular_momentum: damping == 0.0 && g == 0.0,
    };
    let diagnostics = build_diagnostics(
        &system,
        solver_used,
        analytical,
        dt_used,
        substeps,
        expectations,
        warnings,
        derived,
        Vec::new(),
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_collision(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    is_cancelled: &dyn Fn() -> bool,
    dims: CollisionDimensions,
    input_bodies: &[CollisionBody],
    restitution: f64,
    g: f64,
    bounds: Option<CollisionBounds>,
) -> Result<SimulationResult, SimError> {
    if input_bodies.len() < 2 {
        return Err(SimError::InvalidConfig(
            "collision model requires at least 2 bodies".into(),
        ));
    }
    if !restitution.is_finite() || !(0.0..=1.0).contains(&restitution) {
        return Err(SimError::InvalidConfig(
            "restitution must be between 0 and 1".into(),
        ));
    }
    check_non_negative("gravity_m_s2", g)?;
    if let Some(b) = bounds {
        if !b.wall_restitution.is_finite() || !(0.0..=1.0).contains(&b.wall_restitution) {
            return Err(SimError::InvalidConfig(
                "wall_restitution must be between 0 and 1".into(),
            ));
        }
        if let (Some(lo), Some(hi)) = (b.min_x_m, b.max_x_m)
            && (!lo.is_finite() || !hi.is_finite() || lo >= hi)
        {
            return Err(SimError::InvalidConfig(
                "invalid collision bounds min_x_m / max_x_m".into(),
            ));
        }
        if let (Some(lo), Some(hi)) = (b.min_y_m, b.max_y_m)
            && (!lo.is_finite() || !hi.is_finite() || lo >= hi)
        {
            return Err(SimError::InvalidConfig(
                "invalid collision bounds min_y_m / max_y_m".into(),
            ));
        }
    }
    if times.first().is_some_and(|&t| t < t0) {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for collision model".into(),
        ));
    }

    let mut ids = BTreeSet::new();
    let n = input_bodies.len();
    for b in input_bodies {
        if b.id.trim().is_empty() || !ids.insert(b.id.as_str()) {
            return Err(SimError::InvalidConfig(format!(
                "collision body id '{}' is empty or duplicated",
                b.id
            )));
        }
        check_positive("body.mass_kg", b.mass_kg)?;
        check_non_negative("body.radius_m", b.radius_m)?;
        for (k, v) in [
            ("x0_m", b.x0_m),
            ("y0_m", b.y0_m),
            ("vx0_m_s", b.vx0_m_s),
            ("vy0_m_s", b.vy0_m_s),
        ] {
            check_finite(k, v)?;
        }
    }

    let is_1d = matches!(dims, CollisionDimensions::OneD);
    // Validate no initial overlap
    for i in 0..n {
        for j in (i + 1)..n {
            let r_sum = input_bodies[i].radius_m + input_bodies[j].radius_m;
            let dist = if is_1d {
                (input_bodies[j].x0_m - input_bodies[i].x0_m).abs()
            } else {
                (input_bodies[j].x0_m - input_bodies[i].x0_m)
                    .hypot(input_bodies[j].y0_m - input_bodies[i].y0_m)
            };
            if dist < r_sum - 1e-9 {
                return Err(SimError::InvalidConfig(format!(
                    "collision bodies '{}' and '{}' initially overlap",
                    input_bodies[i].id, input_bodies[j].id
                )));
            }
        }
    }

    #[derive(Clone)]
    struct State {
        x: f64,
        y: f64,
        vx: f64,
        vy: f64,
        m: f64,
        r: f64,
        resting_floor: bool,
    }

    let eff_g = if is_1d { 0.0 } else { g };
    let mut states: Vec<State> = input_bodies
        .iter()
        .map(|b| State {
            x: b.x0_m,
            y: b.y0_m,
            vx: b.vx0_m_s,
            vy: if is_1d { 0.0 } else { b.vy0_m_s },
            m: b.mass_kg,
            r: b.radius_m,
            resting_floor: false,
        })
        .collect();

    enum Event {
        Pair(usize, usize),
        WallX(usize, f64), // normal_x (+1 for min_x, -1 for max_x)
        WallY(usize, f64), // normal_y (+1 for min_y, -1 for max_y)
    }

    let y_ref = config.energy_reference_y_m;
    let mut t = t0;
    let mut substeps: u64 = 0;
    let mut collision_count: u64 = 0;
    let mut wall_count: u64 = 0;
    let mut total_energy_lost = 0.0_f64;
    let mut events = Vec::new();
    let mut body_samples: Vec<Vec<BodySample>> =
        (0..n).map(|_| Vec::with_capacity(times.len())).collect();
    let mut dissipated = Vec::with_capacity(times.len());

    let advance_free = |states: &mut [State], dt: f64| {
        for s in states.iter_mut() {
            s.x += s.vx * dt;
            if !is_1d {
                let ay = if s.resting_floor { 0.0 } else { -eff_g };
                s.y += s.vy * dt + 0.5 * ay * dt * dt;
                s.vy += ay * dt;
            }
        }
    };

    for &target in times {
        while target - t > 1e-14 {
            if substeps >= max_steps {
                return Err(SimError::NumericalInstability(format!(
                    "collision event loop exceeded max_steps ({max_steps})"
                )));
            }
            if substeps.is_multiple_of(1024) && is_cancelled() {
                return Err(SimError::Cancelled);
            }
            let rem = target - t;
            let mut best_dt = rem;
            let mut best_event: Option<Event> = None;

            // Pairwise exact time of impact
            for i in 0..n {
                for j in (i + 1)..n {
                    let r_sum = states[i].r + states[j].r;
                    let dx = states[j].x - states[i].x;
                    let dvx = states[j].vx - states[i].vx;
                    let (dy, dvy) = if is_1d {
                        (0.0, 0.0)
                    } else {
                        (states[j].y - states[i].y, states[j].vy - states[i].vy)
                    };
                    let dot_rv = dx * dvx + dy * dvy;
                    if dot_rv >= -1e-13 {
                        continue; // separating or parallel
                    }
                    let a = dvx * dvx + dvy * dvy;
                    if a <= 1e-24 {
                        continue;
                    }
                    let c = (dx * dx + dy * dy) - r_sum * r_sum;
                    if c <= 1e-12 {
                        // Touching and approaching -> resolve immediately
                        if 0.0 < best_dt {
                            best_dt = 0.0;
                            best_event = Some(Event::Pair(i, j));
                        }
                        continue;
                    }
                    let disc = dot_rv * dot_rv - a * c;
                    if disc < 0.0 {
                        continue;
                    }
                    let tau = (-dot_rv - disc.sqrt()) / a;
                    if tau >= 0.0 && tau < best_dt {
                        best_dt = tau;
                        best_event = Some(Event::Pair(i, j));
                    }
                }
            }

            // Wall impacts
            if let Some(bnd) = bounds {
                for (i, s) in states.iter().enumerate() {
                    if let Some(min_x) = bnd.min_x_m
                        && s.vx < -1e-13
                    {
                        let tau = (min_x + s.r - s.x) / s.vx;
                        if tau >= -1e-12 && tau.max(0.0) < best_dt {
                            best_dt = tau.max(0.0);
                            best_event = Some(Event::WallX(i, 1.0));
                        }
                    }
                    if let Some(max_x) = bnd.max_x_m
                        && s.vx > 1e-13
                    {
                        let tau = (max_x - s.r - s.x) / s.vx;
                        if tau >= -1e-12 && tau.max(0.0) < best_dt {
                            best_dt = tau.max(0.0);
                            best_event = Some(Event::WallX(i, -1.0));
                        }
                    }
                    if !is_1d {
                        if let Some(min_y) = bnd.min_y_m
                            && !s.resting_floor
                        {
                            let target_y = min_y + s.r;
                            let tau_opt = if eff_g == 0.0 {
                                (s.vy < -1e-13).then(|| (target_y - s.y) / s.vy)
                            } else {
                                // y + vy*tau - 0.5*g*tau^2 = target_y => 0.5*g*tau^2 - vy*tau + (target_y - y) = 0
                                let disc = s.vy * s.vy - 2.0 * eff_g * (target_y - s.y);
                                if disc >= 0.0 {
                                    let sq = disc.sqrt();
                                    let t1 = (s.vy - sq) / eff_g;
                                    let t2 = (s.vy + sq) / eff_g;
                                    if t1 > 1e-13 {
                                        Some(t1)
                                    } else if t2 > 1e-13 {
                                        Some(t2)
                                    } else if (s.y - target_y).abs() <= 1e-11 && s.vy < -1e-13 {
                                        Some(0.0)
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            };
                            if let Some(tau) = tau_opt
                                && tau >= -1e-12
                                && tau.max(0.0) < best_dt
                            {
                                best_dt = tau.max(0.0);
                                best_event = Some(Event::WallY(i, 1.0));
                            }
                        }
                        if let Some(max_y) = bnd.max_y_m {
                            let target_y = max_y - s.r;
                            let tau_opt = if eff_g == 0.0 {
                                (s.vy > 1e-13).then(|| (target_y - s.y) / s.vy)
                            } else {
                                let disc = s.vy * s.vy - 2.0 * eff_g * (target_y - s.y);
                                if disc >= 0.0 && s.vy > 0.0 {
                                    let t1 = (s.vy - disc.sqrt()) / eff_g;
                                    (t1 > 1e-13).then_some(t1)
                                } else {
                                    None
                                }
                            };
                            if let Some(tau) = tau_opt
                                && tau >= -1e-12
                                && tau.max(0.0) < best_dt
                            {
                                best_dt = tau.max(0.0);
                                best_event = Some(Event::WallY(i, -1.0));
                            }
                        }
                    }
                }
            }

            advance_free(&mut states, best_dt);
            t += best_dt;
            substeps += 1;

            if let Some(ev) = best_event {
                match ev {
                    Event::Pair(i, j) => {
                        let (nx, ny) = if is_1d {
                            let dx = states[j].x - states[i].x;
                            (if dx >= 0.0 { 1.0 } else { -1.0 }, 0.0)
                        } else {
                            let dx = states[j].x - states[i].x;
                            let dy = states[j].y - states[i].y;
                            let d = dx.hypot(dy).max(1e-15);
                            (dx / d, dy / d)
                        };
                        let rvx = states[j].vx - states[i].vx;
                        let rvy = states[j].vy - states[i].vy;
                        let vn = rvx * nx + rvy * ny;
                        if vn < -1e-13 {
                            let inv_m_sum = 1.0 / states[i].m + 1.0 / states[j].m;
                            let j_imp = -(1.0 + restitution) * vn / inv_m_sum;
                            states[i].vx -= (j_imp / states[i].m) * nx;
                            states[i].vy -= (j_imp / states[i].m) * ny;
                            states[j].vx += (j_imp / states[j].m) * nx;
                            states[j].vy += (j_imp / states[j].m) * ny;
                            states[i].resting_floor = false;
                            states[j].resting_floor = false;
                            let reduced_m = 1.0 / inv_m_sum;
                            let lost =
                                0.5 * reduced_m * (1.0 - restitution * restitution) * vn * vn;
                            total_energy_lost += lost;
                            collision_count += 1;
                            if events.len() < 1000 {
                                events.push(SimulationEvent {
                                    t_s: t,
                                    kind: "collision".into(),
                                    description: format!(
                                        "{} collided with {} (e = {:.3}, ΔK_lost = {:.4} J)",
                                        input_bodies[i].name,
                                        input_bodies[j].name,
                                        restitution,
                                        lost
                                    ),
                                });
                            }
                        }
                    }
                    Event::WallX(i, nx) => {
                        let ew = bounds.unwrap().wall_restitution;
                        let v_before = states[i].vx;
                        if v_before * nx < 0.0 {
                            let v_after = -ew * v_before;
                            let lost =
                                0.5 * states[i].m * (v_before * v_before - v_after * v_after);
                            states[i].vx = v_after;
                            total_energy_lost += lost.max(0.0);
                            wall_count += 1;
                            if events.len() < 1000 {
                                events.push(SimulationEvent {
                                    t_s: t,
                                    kind: "wall_collision".into(),
                                    description: format!(
                                        "{} hit vertical wall (vx: {:.3} -> {:.3} m/s)",
                                        input_bodies[i].name, v_before, v_after
                                    ),
                                });
                            }
                        }
                    }
                    Event::WallY(i, ny) => {
                        let ew = bounds.unwrap().wall_restitution;
                        let v_before = states[i].vy;
                        if v_before * ny < 0.0 {
                            let v_after = -ew * v_before;
                            let lost =
                                0.5 * states[i].m * (v_before * v_before - v_after * v_after);
                            states[i].vy = v_after;
                            if ny > 0.0 && eff_g > 0.0 && v_after.abs() < 1e-5 {
                                states[i].vy = 0.0;
                                states[i].resting_floor = true;
                            }
                            total_energy_lost += lost.max(0.0);
                            wall_count += 1;
                            if events.len() < 1000 {
                                events.push(SimulationEvent {
                                    t_s: t,
                                    kind: "wall_collision".into(),
                                    description: format!(
                                        "{} hit horizontal boundary (vy: {:.3} -> {:.3} m/s)",
                                        input_bodies[i].name, v_before, states[i].vy
                                    ),
                                });
                            }
                        }
                    }
                }
            }
        }

        for (i, s) in states.iter().enumerate() {
            let ay = if is_1d || s.resting_floor {
                0.0
            } else {
                -eff_g
            };
            let u = s.m * eff_g * (s.y - y_ref);
            let mut sample = BodySample::planar(
                target,
                s.m,
                pt(s.x, s.y),
                pt(s.vx, s.vy),
                pt(0.0, ay),
                pt(0.0, s.m * ay),
                u,
            );
            sample.add_force(Force::Gravity, 0., -s.m * eff_g);
            if s.resting_floor {
                sample.add_force(Force::Normal, 0., s.m * eff_g);
            }
            body_samples[i].push(sample);
        }
        dissipated.push(total_energy_lost);
    }

    let bodies: Vec<SimulatedBodyResult> = input_bodies
        .iter()
        .zip(body_samples)
        .map(|(b, samples)| SimulatedBodyResult {
            id: b.id.clone(),
            name: b.name.clone(),
            mass_kg: b.mass_kg,
            charge_c: None,
            samples,
        })
        .collect();
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;

    let free_system = eff_g == 0.0 && bounds.is_none();
    let elastic_all = (restitution - 1.0).abs() <= 1e-12
        && bounds.is_none_or(|b| (b.wall_restitution - 1.0).abs() <= 1e-12);
    let expectations = ConservationExpectations {
        energy: elastic_all,
        momentum: free_system,
        angular_momentum: free_system,
    };

    let mut derived = BTreeMap::new();
    derived.insert("collision_count".into(), collision_count as f64);
    derived.insert("wall_collision_count".into(), wall_count as f64);
    derived.insert("total_kinetic_energy_lost_j".into(), total_energy_lost);
    derived.insert("restitution".into(), restitution);

    let diagnostics = build_diagnostics(
        &system,
        SolverMethod::Analytical,
        true,
        0.0,
        substeps,
        expectations,
        Vec::new(),
        derived,
        events,
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_uniform_circular_motion(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    mass_kg: f64,
    cx: f64,
    cy: f64,
    r: f64,
    theta0: f64,
    omega: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_positive("radius_m", r)?;
    for (n, v) in [
        ("center_x_m", cx),
        ("center_y_m", cy),
        ("theta0_rad", theta0),
        ("omega_rad_s", omega),
    ] {
        check_finite(n, v)?;
    }

    let mut samples = Vec::with_capacity(times.len());
    for &t in times {
        let theta = theta0 + omega * (t - t0);
        let (s, c) = theta.sin_cos();
        let x = cx + r * c;
        let y = cy + r * s;
        let vx = -r * omega * s;
        let vy = r * omega * c;
        let ax = -r * omega * omega * c;
        let ay = -r * omega * omega * s;
        let mut sample = BodySample::planar(
            t,
            mass_kg,
            pt(x, y),
            pt(vx, vy),
            pt(ax, ay),
            pt(mass_kg * ax, mass_kg * ay),
            0.0,
        );
        sample.angle_rad = Some(theta);
        sample.omega_rad_s = Some(omega);
        sample.alpha_rad_s2 = Some(0.0);
        sample.torque_n_m = Some(0.0);
        samples.push(sample);
    }

    let body = SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    };
    let bodies = vec![body];
    let system = build_system_samples(&bodies, times, None, None)?;
    let expectations = ConservationExpectations {
        energy: true,
        momentum: false,
        angular_momentum: cx == 0.0 && cy == 0.0,
    };

    let speed = r * omega.abs();
    let ac = r * omega * omega;
    let mut derived = BTreeMap::new();
    derived.insert("speed_m_s".into(), speed);
    derived.insert("centripetal_accel_m_s2".into(), ac);
    derived.insert("centripetal_force_n".into(), mass_kg * ac);
    derived.insert(
        "angular_momentum_about_center_kg_m2_s".into(),
        mass_kg * r * r * omega,
    );
    if omega.abs() > 1e-15 {
        derived.insert("period_s".into(), TAU / omega.abs());
        derived.insert("frequency_hz".into(), omega.abs() / TAU);
    }

    let diagnostics = build_diagnostics(
        &system,
        SolverMethod::Analytical,
        true,
        0.0,
        0,
        expectations,
        Vec::new(),
        derived,
        Vec::new(),
    )?;

    Ok(SimulationResult {
        id: config.id.clone(),
        name: config.name.clone(),
        model_type: config.model.model_type(),
        bodies,
        system,
        circuit: None,
        diagnostics,
    })
}
