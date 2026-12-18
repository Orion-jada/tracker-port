use crate::ForceKind as Force;
use crate::{
    BodySample, CustomExpressionMode, ForceFieldElement, FrictionState, GravityBody, PhysicsModel,
    SimError, SimulatedBodyResult, SimulationConfig, SimulationResult, SimulationWarning,
    SolverMethod,
    diagnostics::{ConservationExpectations, build_diagnostics, build_system_samples},
    expr::{CompiledExpr, EvalContext},
    phase1::damped_harmonic_analytical,
    solver::{dispatch_second_order, resolve_physics_dt},
    types::pt,
};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::{FRAC_PI_2, TAU};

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

#[allow(clippy::too_many_arguments)]
pub fn run_phase2(
    config: &SimulationConfig,
    t0_s: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<SimulationResult, SimError> {
    match &config.model {
        PhysicsModel::CoupledSprings {
            masses_kg,
            stiffnesses_n_m,
            damping_kg_s,
            equilibrium_x_m,
            initial_displacements_m,
            initial_velocities_m_s,
            y_m,
        } => run_coupled_springs(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            masses_kg,
            stiffnesses_n_m,
            damping_kg_s,
            equilibrium_x_m,
            initial_displacements_m,
            initial_velocities_m_s,
            *y_m,
        ),
        PhysicsModel::DrivenOscillator {
            mass_kg,
            stiffness_n_m,
            damping_kg_s,
            drive_amplitude_n,
            drive_omega_rad_s,
            drive_phase_rad,
            equilibrium_x_m,
            x0_m,
            vx0_m_s,
            y_m,
        } => run_driven_oscillator(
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
            *drive_amplitude_n,
            *drive_omega_rad_s,
            *drive_phase_rad,
            *equilibrium_x_m,
            *x0_m,
            *vx0_m_s,
            *y_m,
        ),
        PhysicsModel::RotationalDynamics {
            moment_of_inertia_kg_m2,
            radius_m,
            center_x_m,
            center_y_m,
            theta0_rad,
            omega0_rad_s,
            constant_torque_n_m,
            viscous_damping_n_m_s,
            torsion_stiffness_n_m_rad,
            drive_torque_n_m,
            drive_omega_rad_s,
        } => run_rotational_dynamics(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *moment_of_inertia_kg_m2,
            *radius_m,
            *center_x_m,
            *center_y_m,
            *theta0_rad,
            *omega0_rad_s,
            *constant_torque_n_m,
            *viscous_damping_n_m_s,
            *torsion_stiffness_n_m_rad,
            *drive_torque_n_m,
            *drive_omega_rad_s,
        ),
        PhysicsModel::RollingWithoutSlipping {
            mass_kg,
            radius_m,
            shape_factor,
            incline_angle_rad,
            origin_x_m,
            origin_y_m,
            s0_m,
            vs0_m_s,
            gravity_m_s2,
            mu_static,
        } => run_rolling_without_slipping(
            config,
            t0_s,
            times,
            *mass_kg,
            *radius_m,
            *shape_factor,
            *incline_angle_rad,
            *origin_x_m,
            *origin_y_m,
            *s0_m,
            *vs0_m_s,
            *gravity_m_s2,
            *mu_static,
        ),
        PhysicsModel::OrbitalNbody {
            gravitational_constant,
            softening_m,
            bodies,
        } => run_orbital_nbody(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *gravitational_constant,
            *softening_m,
            bodies,
        ),
        PhysicsModel::ForceField {
            mass_kg,
            x0_m,
            y0_m,
            vx0_m_s,
            vy0_m_s,
            fields,
        } => run_force_field(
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
            fields,
        ),
        PhysicsModel::CustomOde {
            mass_kg,
            x0_m,
            y0_m,
            vx0_m_s,
            vy0_m_s,
            expression_mode,
            ax_expr,
            ay_expr,
            potential_energy_expr,
            parameters,
        } => run_custom_ode(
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
            *expression_mode,
            ax_expr,
            ay_expr,
            potential_energy_expr.as_deref(),
            parameters,
        ),
        _ => unreachable!("non-Phase-2 model dispatched to run_phase2"),
    }
}

#[allow(clippy::too_many_arguments)]
fn run_coupled_springs(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    masses: &[f64],
    stiffnesses: &[f64],
    damping_in: &[f64],
    eq_x: &[f64],
    u0: &[f64],
    v0: &[f64],
    y_m: f64,
) -> Result<SimulationResult, SimError> {
    let n = masses.len();
    if n < 2 {
        return Err(SimError::InvalidConfig(
            "coupled_springs requires at least 2 masses".into(),
        ));
    }
    if stiffnesses.len() != n + 1
        || eq_x.len() != n
        || u0.len() != n
        || v0.len() != n
        || (!damping_in.is_empty() && damping_in.len() != n)
    {
        return Err(SimError::InvalidConfig(
            "coupled_springs array lengths mismatch (stiffnesses must have length N+1)".into(),
        ));
    }
    check_finite("y_m", y_m)?;
    for &m in masses {
        check_positive("masses_kg", m)?;
    }
    for &k in stiffnesses {
        check_non_negative("stiffnesses_n_m", k)?;
    }
    let damping: Vec<f64> = if damping_in.is_empty() {
        vec![0.0; n]
    } else {
        for &b in damping_in {
            check_non_negative("damping_kg_s", b)?;
        }
        damping_in.to_vec()
    };
    for &x in eq_x {
        check_finite("equilibrium_x_m", x)?;
    }
    for &u in u0 {
        check_finite("initial_displacements_m", u)?;
    }
    for &v in v0 {
        check_finite("initial_velocities_m_s", v)?;
    }

    let undamped = damping.iter().all(|&b| b == 0.0);
    let max_w = (0..n)
        .map(|i| ((stiffnesses[i] + stiffnesses[i + 1]) / masses[i]).sqrt())
        .fold(0.0_f64, f64::max);
    let char_tau = (max_w > 0.0).then(|| TAU / max_w);
    let dt = resolve_physics_dt(&config.solver, t0, times, char_tau);

    let spring_forces = |u: &[f64], i: usize| {
        let left = if i == 0 {
            -stiffnesses[0] * u[0]
        } else {
            -stiffnesses[i] * (u[i] - u[i - 1])
        };
        let right = if i + 1 == n {
            -stiffnesses[n] * u[n - 1]
        } else {
            stiffnesses[i + 1] * (u[i + 1] - u[i])
        };
        (left, right)
    };
    let forces = |u: &[f64], v: &[f64], f_out: &mut [f64]| {
        for i in 0..n {
            let (left, right) = spring_forces(u, i);
            f_out[i] = left + right - damping[i] * v[i];
        }
    };

    let spring_potential = |u: &[f64]| -> f64 {
        let mut pe =
            0.5 * stiffnesses[0] * u[0] * u[0] + 0.5 * stiffnesses[n] * u[n - 1] * u[n - 1];
        for i in 1..n {
            let du = u[i] - u[i - 1];
            pe += 0.5 * stiffnesses[i] * du * du;
        }
        pe
    };

    let mut f_buf = vec![0.0; n];
    let (states, used, steps) = dispatch_second_order(
        config.solver.method,
        t0,
        u0,
        v0,
        times,
        dt,
        max_steps,
        rtol,
        atol,
        undamped,
        undamped,
        is_cancelled,
        |_t, q, v, a_out| {
            forces(q, v, &mut f_buf);
            for i in 0..n {
                a_out[i] = f_buf[i] / masses[i];
            }
            Ok(())
        },
    )?;

    let e0 = spring_potential(u0) + (0..n).map(|i| 0.5 * masses[i] * v0[i] * v0[i]).sum::<f64>();
    let mut body_samples: Vec<Vec<BodySample>> =
        (0..n).map(|_| Vec::with_capacity(times.len())).collect();
    let mut shared_pe = Vec::with_capacity(times.len());
    let mut dissipated = Vec::with_capacity(times.len());

    for (&t, (u, v)) in times.iter().zip(&states) {
        forces(u, v, &mut f_buf);
        let pe = spring_potential(u);
        let mut ke_sum = 0.0;
        for i in 0..n {
            let fx = f_buf[i];
            let ax = fx / masses[i];
            let mut s = BodySample::planar(
                t,
                masses[i],
                pt(eq_x[i] + u[i], y_m),
                pt(v[i], 0.0),
                pt(ax, 0.0),
                pt(fx, 0.0),
                0.0,
            );
            let (left, right) = spring_forces(u, i);
            s.add_force(Force::Spring, left, 0.);
            s.add_force(Force::Spring, right, 0.);
            s.add_force(Force::LinearDrag, -damping[i] * v[i], 0.);
            ke_sum += s.kinetic_j;
            body_samples[i].push(s);
        }
        shared_pe.push(pe);
        dissipated.push(if undamped {
            0.0
        } else {
            (e0 - (ke_sum + pe)).max(0.0)
        });
    }

    let bodies: Vec<SimulatedBodyResult> = (0..n)
        .map(|i| SimulatedBodyResult {
            id: format!("mass_{}", i + 1),
            name: format!("Mass {}", i + 1),
            mass_kg: masses[i],
            charge_c: None,
            samples: std::mem::take(&mut body_samples[i]),
        })
        .collect();
    let system = build_system_samples(&bodies, times, Some(&shared_pe), Some(&dissipated))?;
    let free_ends = stiffnesses[0] == 0.0 && stiffnesses[n] == 0.0;
    let expectations = ConservationExpectations {
        energy: undamped,
        momentum: undamped && free_ends,
        angular_momentum: undamped && free_ends,
    };

    let mut derived = BTreeMap::new();
    if n == 2 && undamped {
        let d00 = (stiffnesses[0] + stiffnesses[1]) / masses[0];
        let d11 = (stiffnesses[1] + stiffnesses[2]) / masses[1];
        let off = (stiffnesses[1] * stiffnesses[1]) / (masses[0] * masses[1]);
        let tr = d00 + d11;
        let disc = ((d00 - d11).powi(2) + 4.0 * off).sqrt();
        let w1 = (0.5 * (tr - disc)).max(0.0).sqrt();
        let w2 = (0.5 * (tr + disc)).max(0.0).sqrt();
        derived.insert("normal_mode_omega_1_rad_s".into(), w1);
        derived.insert("normal_mode_omega_2_rad_s".into(), w2);
        derived.insert("normal_mode_freq_1_hz".into(), w1 / TAU);
        derived.insert("normal_mode_freq_2_hz".into(), w2 / TAU);
        derived.insert("beat_frequency_hz".into(), (w2 - w1).abs() / TAU);
    }

    let diagnostics = build_diagnostics(
        &system,
        used,
        false,
        dt,
        steps,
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
fn run_driven_oscillator(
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
    f0: f64,
    wd: f64,
    phi_d: f64,
    x_eq: f64,
    x0: f64,
    vx0: f64,
    y_m: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_positive("stiffness_n_m", k)?;
    check_non_negative("damping_kg_s", b)?;
    check_non_negative("drive_omega_rad_s", wd)?;
    for (n, v) in [
        ("drive_amplitude_n", f0),
        ("drive_phase_rad", phi_d),
        ("equilibrium_x_m", x_eq),
        ("x0_m", x0),
        ("vx0_m_s", vx0),
        ("y_m", y_m),
    ] {
        check_finite(n, v)?;
    }

    let w0 = (k / mass_kg).sqrt();
    let gamma = b / (2.0 * mass_kg);
    let zeta = gamma / w0;
    let xi0 = x0 - x_eq;
    let f0_m = f0 / mass_kg;

    let mut derived = BTreeMap::new();
    let mut warnings = Vec::new();
    derived.insert("natural_omega_rad_s".into(), w0);
    derived.insert("damping_ratio".into(), zeta);
    if zeta > 0.0 {
        derived.insert("quality_factor".into(), 0.5 / zeta);
    }
    if zeta < std::f64::consts::FRAC_1_SQRT_2 {
        derived.insert(
            "amplitude_resonance_omega_rad_s".into(),
            w0 * (1.0 - 2.0 * zeta * zeta).sqrt(),
        );
    }

    let exact_undamped_res = b == 0.0 && (wd - w0).abs() <= 1e-11 * w0;
    let (a_ss, delta) = if exact_undamped_res {
        if f0.abs() > 0.0 {
            warnings.push(SimulationWarning {
                code: "undamped_resonance".into(),
                message: "Undamped oscillator driven at exact natural frequency: amplitude grows linearly with time.".into(),
                t_s: None,
            });
        }
        (0.0, 0.0)
    } else {
        let denom = ((w0 * w0 - wd * wd).powi(2) + (2.0 * gamma * wd).powi(2)).sqrt();
        let amp = f0_m / denom;
        let phase_lag = (2.0 * gamma * wd).atan2(w0 * w0 - wd * wd);
        derived.insert("steady_state_amplitude_m".into(), amp.abs());
        derived.insert("steady_state_phase_lag_rad".into(), phase_lag);
        (amp, phase_lag)
    };

    let use_analytical = matches!(
        config.solver.method,
        SolverMethod::Auto | SolverMethod::Analytical
    );

    let (mut samples, used, analytical, dt_used, steps) = if use_analytical {
        if b > 0.0 && times.first().is_some_and(|&t| t < t0) {
            return Err(SimError::InvalidConfig(
                "requested sample time precedes t0_s for a damped driven_oscillator".into(),
            ));
        }
        // Compute homogeneous IC = total IC - particular IC at dt = 0
        let (xp0, vp0) = if exact_undamped_res {
            (0.0, (f0_m / (2.0 * w0)) * phi_d.sin())
        } else {
            let p0 = phi_d - delta;
            (a_ss * p0.cos(), -a_ss * wd * p0.sin())
        };
        let xh0 = xi0 - xp0;
        let vh0 = vx0 - vp0;

        let mut out = Vec::with_capacity(times.len());
        for &t in times {
            let dt = t - t0;
            let (xh, vh, _) = damped_harmonic_analytical(xh0, vh0, w0, gamma, dt);
            let (xp, vp) = if exact_undamped_res {
                let ang = w0 * dt + phi_d;
                let (s, c) = ang.sin_cos();
                let xp = (f0_m / (2.0 * w0)) * dt * s;
                let vp = (f0_m / (2.0 * w0)) * s + 0.5 * f0_m * dt * c;
                (xp, vp)
            } else {
                let ang = wd * dt + phi_d - delta;
                (a_ss * ang.cos(), -a_ss * wd * ang.sin())
            };
            let xi = xh + xp;
            let vx = vh + vp;
            let f_drive = f0 * (wd * dt + phi_d).cos();
            let fx = -k * xi - b * vx + f_drive;
            let u = 0.5 * k * xi * xi;
            out.push(BodySample::planar(
                t,
                mass_kg,
                pt(x_eq + xi, y_m),
                pt(vx, 0.0),
                pt(fx / mass_kg, 0.0),
                pt(fx, 0.0),
                u,
            ));
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else {
        let tau = TAU / w0.max(wd).max(1e-6);
        let dt = resolve_physics_dt(&config.solver, t0, times, Some(tau));
        let (states, used, steps) = dispatch_second_order(
            config.solver.method,
            t0,
            &[xi0],
            &[vx0],
            times,
            dt,
            max_steps,
            rtol,
            atol,
            b == 0.0,
            b == 0.0,
            is_cancelled,
            |t, q, v, a_out| {
                let f_drive = f0 * (wd * (t - t0) + phi_d).cos();
                a_out[0] = (-k * q[0] - b * v[0] + f_drive) / mass_kg;
                Ok(())
            },
        )?;
        let out = times
            .iter()
            .zip(states)
            .map(|(&t, (q, v))| {
                let f_drive = f0 * (wd * (t - t0) + phi_d).cos();
                let fx = -k * q[0] - b * v[0] + f_drive;
                BodySample::planar(
                    t,
                    mass_kg,
                    pt(x_eq + q[0], y_m),
                    pt(v[0], 0.0),
                    pt(fx / mass_kg, 0.0),
                    pt(fx, 0.0),
                    0.5 * k * q[0] * q[0],
                )
            })
            .collect();
        (out, used, false, dt, steps)
    };

    for s in &mut samples {
        let drive = f0 * (wd * (s.t_s - t0) + phi_d).cos();
        let drag = -b * s.velocity_m_s.x;
        s.add_force(Force::Spring, s.force_n.x - drive - drag, 0.);
        s.add_force(Force::Applied, drive, 0.);
        s.add_force(Force::LinearDrag, drag, 0.);
    }
    let bodies = vec![SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, None)?;
    let expectations = ConservationExpectations {
        energy: b == 0.0 && f0 == 0.0,
        momentum: false,
        angular_momentum: false,
    };
    let diagnostics = build_diagnostics(
        &system,
        used,
        analytical,
        dt_used,
        steps,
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
fn run_rotational_dynamics(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    inertia: f64,
    radius: f64,
    cx: f64,
    cy: f64,
    theta0: f64,
    omega0: f64,
    tau0: f64,
    b_rot: f64,
    kappa: f64,
    tau_drive: f64,
    w_drive: f64,
) -> Result<SimulationResult, SimError> {
    check_positive("moment_of_inertia_kg_m2", inertia)?;
    check_positive("radius_m", radius)?;
    check_non_negative("viscous_damping_n_m_s", b_rot)?;
    check_non_negative("torsion_stiffness_n_m_rad", kappa)?;
    check_non_negative("drive_omega_rad_s", w_drive)?;
    for (n, v) in [
        ("center_x_m", cx),
        ("center_y_m", cy),
        ("theta0_rad", theta0),
        ("omega0_rad_s", omega0),
        ("constant_torque_n_m", tau0),
        ("drive_torque_n_m", tau_drive),
    ] {
        check_finite(n, v)?;
    }

    let eff_mass = inertia / (radius * radius);
    let make_sample = |t: f64, theta: f64, omega: f64, alpha: f64| -> BodySample {
        let (s, c) = theta.sin_cos();
        let x = cx + radius * c;
        let y = cy + radius * s;
        let vx = -radius * omega * s;
        let vy = radius * omega * c;
        let ax = -radius * alpha * s - radius * omega * omega * c;
        let ay = radius * alpha * c - radius * omega * omega * s;
        let ke = 0.5 * inertia * omega * omega;
        let pe = 0.5 * kappa * theta * theta - tau0 * theta;
        let torque = inertia * alpha;
        let mut sample = BodySample::planar(
            t,
            eff_mass,
            pt(x, y),
            pt(vx, vy),
            pt(ax, ay),
            pt(eff_mass * ax, eff_mass * ay),
            pe,
        );
        sample.kinetic_j = ke;
        sample.total_energy_j = ke + pe;
        sample.angular_momentum_kg_m2_s = inertia * omega;
        sample.angle_rad = Some(theta);
        sample.omega_rad_s = Some(omega);
        sample.alpha_rad_s2 = Some(alpha);
        sample.torque_n_m = Some(torque);
        sample
    };

    let can_analytical = tau_drive == 0.0;
    let use_analytical = can_analytical
        && matches!(
            config.solver.method,
            SolverMethod::Auto | SolverMethod::Analytical
        );

    let (samples, used, analytical, dt_used, steps) = if use_analytical {
        if b_rot > 0.0 && times.first().is_some_and(|&t| t < t0) {
            return Err(SimError::InvalidConfig(
                "requested sample time precedes t0_s for damped rotational_dynamics".into(),
            ));
        }
        let mut out = Vec::with_capacity(times.len());
        for &t in times {
            let dt = t - t0;
            let (theta, omega, alpha) = if kappa == 0.0 && b_rot == 0.0 {
                let a = tau0 / inertia;
                (theta0 + omega0 * dt + 0.5 * a * dt * dt, omega0 + a * dt, a)
            } else if kappa == 0.0 {
                let gamma = b_rot / inertia;
                let w_inf = tau0 / b_rot;
                let exp_t = (-gamma * dt).exp();
                let one_minus_exp_over_g = -(-gamma * dt).exp_m1() / gamma;
                let w = w_inf + (omega0 - w_inf) * exp_t;
                let th = theta0 + w_inf * dt + (omega0 - w_inf) * one_minus_exp_over_g;
                let a = (tau0 - b_rot * w) / inertia;
                (th, w, a)
            } else {
                let theta_eq = tau0 / kappa;
                let w0 = (kappa / inertia).sqrt();
                let gamma = b_rot / (2.0 * inertia);
                let (dth, w, a) =
                    damped_harmonic_analytical(theta0 - theta_eq, omega0, w0, gamma, dt);
                (theta_eq + dth, w, a)
            };
            out.push(make_sample(t, theta, omega, alpha));
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else {
        let w_char = (kappa / inertia).sqrt().max(w_drive);
        let tau_char = (w_char > 0.0).then(|| TAU / w_char);
        let dt = resolve_physics_dt(&config.solver, t0, times, tau_char);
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
            b_rot == 0.0,
            b_rot == 0.0,
            is_cancelled,
            |t, q, v, a_out| {
                let td = tau_drive * (w_drive * (t - t0)).cos();
                a_out[0] = (tau0 - b_rot * v[0] - kappa * q[0] + td) / inertia;
                Ok(())
            },
        )?;
        let out = times
            .iter()
            .zip(states)
            .map(|(&t, (q, v))| {
                let td = tau_drive * (w_drive * (t - t0)).cos();
                let alpha = (tau0 - b_rot * v[0] - kappa * q[0] + td) / inertia;
                make_sample(t, q[0], v[0], alpha)
            })
            .collect();
        (out, used, false, dt, steps)
    };

    let bodies = vec![SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg: eff_mass,
        charge_c: None,
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, None)?;
    let free_spin = b_rot == 0.0 && kappa == 0.0 && tau0 == 0.0 && tau_drive == 0.0;
    let expectations = ConservationExpectations {
        energy: b_rot == 0.0 && tau_drive == 0.0,
        momentum: false,
        angular_momentum: free_spin,
    };

    let mut derived = BTreeMap::new();
    derived.insert("moment_of_inertia_kg_m2".into(), inertia);
    if kappa > 0.0 {
        let w0 = (kappa / inertia).sqrt();
        derived.insert("natural_omega_rad_s".into(), w0);
        derived.insert("natural_period_s".into(), TAU / w0);
    }
    if b_rot > 0.0 && kappa == 0.0 && tau_drive == 0.0 {
        derived.insert("terminal_omega_rad_s".into(), tau0 / b_rot);
    }

    let diagnostics = build_diagnostics(
        &system,
        used,
        analytical,
        dt_used,
        steps,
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
fn run_rolling_without_slipping(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    mass_kg: f64,
    radius: f64,
    beta: f64,
    theta: f64,
    origin_x: f64,
    origin_y: f64,
    s0: f64,
    vs0: f64,
    g: f64,
    mu_static: Option<f64>,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_positive("radius_m", radius)?;
    check_non_negative("shape_factor", beta)?;
    check_non_negative("gravity_m_s2", g)?;
    for (n, v) in [
        ("incline_angle_rad", theta),
        ("origin_x_m", origin_x),
        ("origin_y_m", origin_y),
        ("s0_m", s0),
        ("vs0_m_s", vs0),
    ] {
        check_finite(n, v)?;
    }
    if theta.abs() >= FRAC_PI_2 {
        return Err(SimError::InvalidConfig(
            "incline_angle_rad must be strictly between -pi/2 and pi/2".into(),
        ));
    }
    if let Some(mu) = mu_static {
        check_non_negative("mu_static", mu)?;
    }

    let (sin_t, cos_t) = theta.sin_cos();
    let a_s = -(g * sin_t) / (1.0 + beta);
    let inertia = beta * mass_kg * radius * radius;
    let f_static = (beta / (1.0 + beta)) * mass_kg * g * sin_t;
    let min_mu = (beta / (1.0 + beta)) * theta.tan().abs();
    let y_ref = config.energy_reference_y_m;

    let mut warnings = Vec::new();
    if let Some(mu) = mu_static
        && mu < min_mu - 1e-12
    {
        warnings.push(SimulationWarning {
            code: "slipping_threshold_exceeded".into(),
            message: format!(
                "Pure rolling requires mu_static >= {min_mu:.4} for this incline and shape factor (given {mu:.4}); real object would slip."
            ),
            t_s: None,
        });
    }

    let mut samples = Vec::with_capacity(times.len());
    for &t in times {
        let dt = t - t0;
        let s = s0 + vs0 * dt + 0.5 * a_s * dt * dt;
        let v = vs0 + a_s * dt;
        let x = origin_x + s * cos_t;
        let y = origin_y + s * sin_t;
        let vx = v * cos_t;
        let vy = v * sin_t;
        let ax = a_s * cos_t;
        let ay = a_s * sin_t;
        // Rolling without slipping along +s corresponds to clockwise rotation: omega = -v / R
        let rot_angle = -(s - s0) / radius;
        let omega = -v / radius;
        let alpha = -a_s / radius;
        let ke_total = 0.5 * (1.0 + beta) * mass_kg * v * v;
        let pe = mass_kg * g * (y - y_ref);
        let mut sample = BodySample::planar(
            t,
            mass_kg,
            pt(x, y),
            pt(vx, vy),
            pt(ax, ay),
            pt(mass_kg * ax, mass_kg * ay),
            pe,
        );
        sample.kinetic_j = ke_total;
        sample.total_energy_j = ke_total + pe;
        sample.angular_momentum_kg_m2_s = inertia * omega;
        sample.angle_rad = Some(rot_angle);
        sample.omega_rad_s = Some(omega);
        sample.alpha_rad_s2 = Some(alpha);
        sample.torque_n_m = Some(inertia * alpha);
        sample.incline_s_m = Some(s);
        sample.incline_v_m_s = Some(v);
        sample.incline_a_m_s2 = Some(a_s);
        sample.friction_state = Some(FrictionState::Static);
        let normal = mass_kg * g * cos_t;
        sample.add_force(Force::Gravity, 0., -mass_kg * g);
        sample.add_force(Force::Normal, -normal * sin_t, normal * cos_t);
        sample.add_force(Force::StaticFriction, f_static * cos_t, f_static * sin_t);
        samples.push(sample);
    }

    let bodies = vec![SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, None)?;
    let expectations = ConservationExpectations {
        energy: true,
        momentum: theta == 0.0,
        angular_momentum: theta == 0.0,
    };

    let mut derived = BTreeMap::new();
    derived.insert("moment_of_inertia_kg_m2".into(), inertia);
    derived.insert("accel_along_incline_m_s2".into(), a_s);
    derived.insert("required_static_friction_n".into(), f_static.abs());
    derived.insert("min_mu_static_no_slip".into(), min_mu);
    derived.insert("rotational_energy_fraction".into(), beta / (1.0 + beta));

    let diagnostics = build_diagnostics(
        &system,
        SolverMethod::Analytical,
        true,
        0.0,
        0,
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
fn run_orbital_nbody(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    g_const: f64,
    softening: f64,
    input_bodies: &[GravityBody],
) -> Result<SimulationResult, SimError> {
    if input_bodies.len() < 2 {
        return Err(SimError::InvalidConfig(
            "orbital_nbody requires at least 2 bodies".into(),
        ));
    }
    check_positive("gravitational_constant", g_const)?;
    check_non_negative("softening_m", softening)?;

    let mut ids = BTreeSet::new();
    let n = input_bodies.len();
    for b in input_bodies {
        if b.id.trim().is_empty() || !ids.insert(b.id.as_str()) {
            return Err(SimError::InvalidConfig(format!(
                "gravity body id '{}' is empty or duplicated",
                b.id
            )));
        }
        check_positive("body.mass_kg", b.mass_kg)?;
        for (k, v) in [
            ("x0_m", b.x0_m),
            ("y0_m", b.y0_m),
            ("vx0_m_s", b.vx0_m_s),
            ("vy0_m_s", b.vy0_m_s),
        ] {
            check_finite(k, v)?;
        }
    }

    let eps2 = softening * softening;
    let mut q0 = Vec::with_capacity(2 * n);
    let mut v0 = Vec::with_capacity(2 * n);
    for b in input_bodies {
        q0.push(b.x0_m);
        q0.push(b.y0_m);
        if b.fixed {
            v0.push(0.0);
            v0.push(0.0);
        } else {
            v0.push(b.vx0_m_s);
            v0.push(b.vy0_m_s);
        }
    }

    let compute_forces_and_pe = |q: &[f64],
                                 fx_out: &mut [f64],
                                 fy_out: &mut [f64]|
     -> Result<f64, SimError> {
        fx_out.fill(0.0);
        fy_out.fill(0.0);
        let mut pe = 0.0;
        for i in 0..n {
            for j in (i + 1)..n {
                let dx = q[2 * j] - q[2 * i];
                let dy = q[2 * j + 1] - q[2 * i + 1];
                let r2 = dx * dx + dy * dy + eps2;
                if r2 < 1e-24 {
                    return Err(SimError::NumericalInstability(
                            "gravitational singularity: two bodies reached zero separation; set softening_m > 0".into(),
                        ));
                }
                let r = r2.sqrt();
                let gmm = g_const * input_bodies[i].mass_kg * input_bodies[j].mass_kg;
                let f_over_r = gmm / (r2 * r);
                let fx = f_over_r * dx;
                let fy = f_over_r * dy;
                fx_out[i] += fx;
                fy_out[i] += fy;
                fx_out[j] -= fx;
                fy_out[j] -= fy;
                pe -= gmm / r;
            }
        }
        Ok(pe)
    };

    // Estimate characteristic orbital timescale for 2-body or N-body
    let mut min_r = f64::INFINITY;
    let mut total_m = 0.0;
    for i in 0..n {
        total_m += input_bodies[i].mass_kg;
        for j in (i + 1)..n {
            let d = (input_bodies[j].x0_m - input_bodies[i].x0_m)
                .hypot(input_bodies[j].y0_m - input_bodies[i].y0_m);
            min_r = min_r.min(d);
        }
    }
    let char_tau = if min_r.is_finite() && min_r > 0.0 {
        Some(TAU * (min_r.powi(3) / (g_const * total_m)).sqrt())
    } else {
        None
    };
    let dt = resolve_physics_dt(&config.solver, t0, times, char_tau);

    let mut fx_buf = vec![0.0; n];
    let mut fy_buf = vec![0.0; n];
    let (states, used, steps) = dispatch_second_order(
        config.solver.method,
        t0,
        &q0,
        &v0,
        times,
        dt,
        max_steps,
        rtol,
        atol,
        true,
        true,
        is_cancelled,
        |_t, q, _v, a_out| {
            compute_forces_and_pe(q, &mut fx_buf, &mut fy_buf)?;
            for i in 0..n {
                if input_bodies[i].fixed {
                    a_out[2 * i] = 0.0;
                    a_out[2 * i + 1] = 0.0;
                } else {
                    a_out[2 * i] = fx_buf[i] / input_bodies[i].mass_kg;
                    a_out[2 * i + 1] = fy_buf[i] / input_bodies[i].mass_kg;
                }
            }
            Ok(())
        },
    )?;

    let mut body_samples: Vec<Vec<BodySample>> =
        (0..n).map(|_| Vec::with_capacity(times.len())).collect();
    let mut shared_pe = Vec::with_capacity(times.len());

    for (&t, (q, v)) in times.iter().zip(&states) {
        let pe = compute_forces_and_pe(q, &mut fx_buf, &mut fy_buf)?;
        for i in 0..n {
            let m = input_bodies[i].mass_kg;
            let (fx, fy, ax, ay) = if input_bodies[i].fixed {
                (0.0, 0.0, 0.0, 0.0)
            } else {
                (fx_buf[i], fy_buf[i], fx_buf[i] / m, fy_buf[i] / m)
            };
            let mut sample = BodySample::planar(
                t,
                m,
                pt(q[2 * i], q[2 * i + 1]),
                pt(v[2 * i], v[2 * i + 1]),
                pt(ax, ay),
                pt(fx, fy),
                0.0,
            );
            sample.add_force(Force::Gravity, fx, fy);
            body_samples[i].push(sample);
        }
        shared_pe.push(pe);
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
    let system = build_system_samples(&bodies, times, Some(&shared_pe), None)?;

    let all_free = input_bodies.iter().all(|b| !b.fixed);
    let single_fixed_at_origin = input_bodies.iter().filter(|b| b.fixed).count() == 1
        && input_bodies
            .iter()
            .find(|b| b.fixed)
            .is_some_and(|b| b.x0_m == 0.0 && b.y0_m == 0.0);
    let expectations = ConservationExpectations {
        energy: true,
        momentum: all_free,
        angular_momentum: all_free || single_fixed_at_origin,
    };

    // Keplerian orbital diagnostics for 2-body system
    let mut derived = BTreeMap::new();
    if n == 2 && softening == 0.0 {
        let (b1, b2) = (&input_bodies[0], &input_bodies[1]);
        let mu = if b1.fixed {
            g_const * b1.mass_kg
        } else if b2.fixed {
            g_const * b2.mass_kg
        } else {
            g_const * (b1.mass_kg + b2.mass_kg)
        };
        let rx = b2.x0_m - b1.x0_m;
        let ry = b2.y0_m - b1.y0_m;
        let vx =
            (if b2.fixed { 0.0 } else { b2.vx0_m_s }) - (if b1.fixed { 0.0 } else { b1.vx0_m_s });
        let vy =
            (if b2.fixed { 0.0 } else { b2.vy0_m_s }) - (if b1.fixed { 0.0 } else { b1.vy0_m_s });
        let r = rx.hypot(ry);
        let v2 = vx * vx + vy * vy;
        let eps_spec = 0.5 * v2 - mu / r;
        let h_spec = rx * vy - ry * vx;
        derived.insert("specific_orbital_energy_j_kg".into(), eps_spec);
        derived.insert("specific_angular_momentum_m2_s".into(), h_spec);
        let ecc_sq = (1.0 + 2.0 * eps_spec * h_spec * h_spec / (mu * mu)).max(0.0);
        derived.insert("orbital_eccentricity".into(), ecc_sq.sqrt());
        if eps_spec < 0.0 {
            let a = -mu / (2.0 * eps_spec);
            let period = TAU * (a.powi(3) / mu).sqrt();
            derived.insert("semi_major_axis_m".into(), a);
            derived.insert("kepler_period_s".into(), period);
        }
    }

    let diagnostics = build_diagnostics(
        &system,
        used,
        false,
        dt,
        steps,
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
fn run_force_field(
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
    fields: &[ForceFieldElement],
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    for (n, v) in [
        ("x0_m", x0),
        ("y0_m", y0),
        ("vx0_m_s", vx0),
        ("vy0_m_s", vy0),
    ] {
        check_finite(n, v)?;
    }

    let mut has_drag = false;
    let mut is_central_origin = true;
    for el in fields {
        match *el {
            ForceFieldElement::Uniform { fx_n, fy_n } => {
                check_finite("uniform.fx_n", fx_n)?;
                check_finite("uniform.fy_n", fy_n)?;
                if fx_n != 0.0 || fy_n != 0.0 {
                    is_central_origin = false;
                }
            }
            ForceFieldElement::Gravity { g_m_s2 } => {
                check_non_negative("gravity.g_m_s2", g_m_s2)?;
                if g_m_s2 != 0.0 {
                    is_central_origin = false;
                }
            }
            ForceFieldElement::InverseSquare {
                center_x_m,
                center_y_m,
                strength_n_m2,
                softening_m,
            } => {
                check_finite("inverse_square.center_x_m", center_x_m)?;
                check_finite("inverse_square.center_y_m", center_y_m)?;
                check_finite("inverse_square.strength_n_m2", strength_n_m2)?;
                check_non_negative("inverse_square.softening_m", softening_m)?;
                if center_x_m != 0.0 || center_y_m != 0.0 {
                    is_central_origin = false;
                }
            }
            ForceFieldElement::Harmonic {
                center_x_m,
                center_y_m,
                stiffness_n_m,
                rest_length_m,
            } => {
                check_finite("harmonic.center_x_m", center_x_m)?;
                check_finite("harmonic.center_y_m", center_y_m)?;
                check_non_negative("harmonic.stiffness_n_m", stiffness_n_m)?;
                check_non_negative("harmonic.rest_length_m", rest_length_m)?;
                if center_x_m != 0.0 || center_y_m != 0.0 {
                    is_central_origin = false;
                }
            }
            ForceFieldElement::Drag {
                linear_kg_s,
                quadratic_kg_m,
            } => {
                check_non_negative("drag.linear_kg_s", linear_kg_s)?;
                check_non_negative("drag.quadratic_kg_m", quadratic_kg_m)?;
                if linear_kg_s > 0.0 || quadratic_kg_m > 0.0 {
                    has_drag = true;
                    is_central_origin = false;
                }
            }
        }
    }

    let y_ref = config.energy_reference_y_m;
    let eval = |x: f64,
                y: f64,
                vx: f64,
                vy: f64,
                mut record: Option<&mut BodySample>|
     -> Result<(f64, f64, f64), SimError> {
        let mut fx = 0.0;
        let mut fy = 0.0;
        let mut u = 0.0;
        let mut add = |kind, x, y| {
            fx += x;
            fy += y;
            if let Some(s) = record.as_deref_mut() {
                s.add_force(kind, x, y);
            }
        };
        for el in fields {
            match *el {
                ForceFieldElement::Uniform { fx_n, fy_n } => {
                    add(Force::Applied, fx_n, fy_n);
                    u += -fx_n * x - fy_n * (y - y_ref);
                }
                ForceFieldElement::Gravity { g_m_s2 } => {
                    add(Force::Gravity, 0., -mass_kg * g_m_s2);
                    u += mass_kg * g_m_s2 * (y - y_ref);
                }
                ForceFieldElement::InverseSquare {
                    center_x_m,
                    center_y_m,
                    strength_n_m2,
                    softening_m,
                } => {
                    let dx = x - center_x_m;
                    let dy = y - center_y_m;
                    let r2 = dx * dx + dy * dy + softening_m * softening_m;
                    if r2 < 1e-24 {
                        return Err(SimError::NumericalInstability(
                            "particle hit inverse-square force center singularity".into(),
                        ));
                    }
                    let r = r2.sqrt();
                    let factor = strength_n_m2 / (r2 * r);
                    add(Force::Field, factor * dx, factor * dy);
                    u += strength_n_m2 / r;
                }
                ForceFieldElement::Harmonic {
                    center_x_m,
                    center_y_m,
                    stiffness_n_m,
                    rest_length_m,
                } => {
                    let dx = x - center_x_m;
                    let dy = y - center_y_m;
                    let r = dx.hypot(dy);
                    if rest_length_m == 0.0 {
                        add(Force::Spring, -stiffness_n_m * dx, -stiffness_n_m * dy);
                    } else if r > 1e-15 {
                        let mag = -stiffness_n_m * (r - rest_length_m) / r;
                        add(Force::Spring, mag * dx, mag * dy);
                    }
                    u += 0.5 * stiffness_n_m * (r - rest_length_m).powi(2);
                }
                ForceFieldElement::Drag {
                    linear_kg_s,
                    quadratic_kg_m,
                } => {
                    let spd = vx.hypot(vy);
                    add(Force::LinearDrag, -linear_kg_s * vx, -linear_kg_s * vy);
                    add(
                        Force::QuadraticDrag,
                        -quadratic_kg_m * spd * vx,
                        -quadratic_kg_m * spd * vy,
                    );
                }
            }
        }
        Ok((fx, fy, u))
    };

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
        !has_drag,
        !has_drag,
        is_cancelled,
        |_t, q, v, a_out| {
            let (fx, fy, _) = eval(q[0], q[1], v[0], v[1], None)?;
            a_out[0] = fx / mass_kg;
            a_out[1] = fy / mass_kg;
            Ok(())
        },
    )?;

    let (_, _, u0) = eval(x0, y0, vx0, vy0, None)?;
    let e0 = 0.5 * mass_kg * (vx0 * vx0 + vy0 * vy0) + u0;
    let mut samples = Vec::with_capacity(times.len());
    let mut dissipated = Vec::with_capacity(times.len());
    for (&t, (q, v)) in times.iter().zip(states) {
        let mut s = BodySample::planar(
            t,
            mass_kg,
            pt(q[0], q[1]),
            pt(v[0], v[1]),
            pt(0., 0.),
            pt(0., 0.),
            0.,
        );
        let (fx, fy, u) = eval(q[0], q[1], v[0], v[1], Some(&mut s))?;
        s.force_n = pt(fx, fy);
        s.acceleration_m_s2 = pt(fx / mass_kg, fy / mass_kg);
        s.potential_j = u;
        s.total_energy_j = s.kinetic_j + u;
        dissipated.push(if has_drag {
            (e0 - s.total_energy_j).max(0.0)
        } else {
            0.0
        });
        samples.push(s);
    }

    let bodies = vec![SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, Some(&dissipated))?;
    let expectations = ConservationExpectations {
        energy: !has_drag,
        momentum: fields.is_empty(),
        angular_momentum: is_central_origin,
    };
    let diagnostics = build_diagnostics(
        &system,
        used,
        false,
        dt,
        steps,
        expectations,
        Vec::new(),
        BTreeMap::new(),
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
fn run_custom_ode(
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
    mode: CustomExpressionMode,
    ax_expr_src: &str,
    ay_expr_src: &str,
    pe_expr_src: Option<&str>,
    parameters: &BTreeMap<String, f64>,
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    for (n, v) in [
        ("x0_m", x0),
        ("y0_m", y0),
        ("vx0_m_s", vx0),
        ("vy0_m_s", vy0),
    ] {
        check_finite(n, v)?;
    }

    let mut param_names = Vec::with_capacity(parameters.len());
    let mut param_vals = Vec::with_capacity(parameters.len());
    for (k, &v) in parameters {
        check_finite(k, v)?;
        param_names.push(k.clone());
        param_vals.push(v);
    }

    let ax_compiled = CompiledExpr::compile(ax_expr_src, &param_names)?;
    let ay_compiled = CompiledExpr::compile(ay_expr_src, &param_names)?;
    let pe_compiled = match pe_expr_src {
        Some(s) if !s.trim().is_empty() => Some(CompiledExpr::compile(s, &param_names)?),
        _ => None,
    };

    let uses_velocity = [ax_compiled.variables_used(), ay_compiled.variables_used()]
        .into_iter()
        .flatten()
        .any(|v| matches!(v.as_str(), "vx" | "vy" | "v"));
    let uses_time = [ax_compiled.variables_used(), ay_compiled.variables_used()]
        .into_iter()
        .flatten()
        .any(|v| v == "t");

    let eval_acc_force =
        |t: f64, x: f64, y: f64, vx: f64, vy: f64| -> Result<(f64, f64, f64, f64), SimError> {
            let ctx = EvalContext {
                t,
                x,
                y,
                vx,
                vy,
                m: mass_kg,
                params: &param_vals,
            };
            let rx = ax_compiled.eval(&ctx)?;
            let ry = ay_compiled.eval(&ctx)?;
            Ok(match mode {
                CustomExpressionMode::Acceleration => (rx, ry, mass_kg * rx, mass_kg * ry),
                CustomExpressionMode::Force => (rx / mass_kg, ry / mass_kg, rx, ry),
            })
        };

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
        !uses_velocity,
        true,
        is_cancelled,
        |t, q, v, a_out| {
            let (ax, ay, _, _) = eval_acc_force(t, q[0], q[1], v[0], v[1])?;
            a_out[0] = ax;
            a_out[1] = ay;
            Ok(())
        },
    )?;

    let mut samples = Vec::with_capacity(times.len());
    for (&t, (q, v)) in times.iter().zip(states) {
        let (ax, ay, fx, fy) = eval_acc_force(t, q[0], q[1], v[0], v[1])?;
        let u = match &pe_compiled {
            Some(pe) => pe.eval(&EvalContext {
                t,
                x: q[0],
                y: q[1],
                vx: v[0],
                vy: v[1],
                m: mass_kg,
                params: &param_vals,
            })?,
            None => 0.0,
        };
        samples.push(BodySample::planar(
            t,
            mass_kg,
            pt(q[0], q[1]),
            pt(v[0], v[1]),
            pt(ax, ay),
            pt(fx, fy),
            u,
        ));
    }

    let bodies = vec![SimulatedBodyResult {
        id: "body_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: None,
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, None)?;
    let expectations = ConservationExpectations {
        energy: pe_compiled.is_some() && !uses_velocity && !uses_time,
        momentum: false,
        angular_momentum: false,
    };
    let diagnostics = build_diagnostics(
        &system,
        used,
        false,
        dt,
        steps,
        expectations,
        Vec::new(),
        BTreeMap::new(),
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
