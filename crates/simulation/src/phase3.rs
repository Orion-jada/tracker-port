use crate::ForceKind as Force;
use crate::{
    BodySample, ChargeBody, CircuitSample, CircuitTopology, ElectricFieldGridResult,
    ElectricFieldGridSpec, ElectricFieldPoint, FixedPointCharge, PhysicsModel, SimError,
    SimulatedBodyResult, SimulationConfig, SimulationResult, SimulationWarning, SolverMethod,
    SystemSample,
    diagnostics::{ConservationExpectations, build_diagnostics, build_system_samples},
    phase1::damped_harmonic_analytical,
    solver::{
        dispatch_second_order, integrate_boris, integrate_rk4, integrate_rk45, resolve_physics_dt,
    },
    types::{COULOMB_CONSTANT, Vec3, pt},
};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::TAU;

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
pub fn run_phase3(
    config: &SimulationConfig,
    t0_s: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<SimulationResult, SimError> {
    match &config.model {
        PhysicsModel::CoulombNbody {
            coulomb_constant,
            softening_m,
            external_ex_v_m,
            external_ey_v_m,
            charges,
        } => run_coulomb_nbody(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *coulomb_constant,
            *softening_m,
            *external_ex_v_m,
            *external_ey_v_m,
            charges,
        ),
        PhysicsModel::ChargedParticleEm {
            mass_kg,
            charge_c,
            x0_m,
            y0_m,
            z0_m,
            vx0_m_s,
            vy0_m_s,
            vz0_m_s,
            ex_v_m,
            ey_v_m,
            ez_v_m,
            bx_t,
            by_t,
            bz_t,
            gravity_m_s2,
            source_charges,
        } => run_charged_particle_em(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *mass_kg,
            *charge_c,
            Vec3::new(*x0_m, *y0_m, *z0_m),
            Vec3::new(*vx0_m_s, *vy0_m_s, *vz0_m_s),
            Vec3::new(*ex_v_m, *ey_v_m, *ez_v_m),
            Vec3::new(*bx_t, *by_t, *bz_t),
            *gravity_m_s2,
            source_charges,
        ),
        PhysicsModel::Circuit {
            topology,
            resistance_ohm,
            capacitance_f,
            inductance_h,
            source_voltage_v,
            source_frequency_hz,
            source_phase_rad,
            initial_charge_c,
            initial_current_a,
        } => run_circuit(
            config,
            t0_s,
            times,
            max_steps,
            rtol,
            atol,
            is_cancelled,
            *topology,
            *resistance_ohm,
            *capacitance_f,
            *inductance_h,
            *source_voltage_v,
            *source_frequency_hz,
            *source_phase_rad,
            *initial_charge_c,
            *initial_current_a,
        ),
        _ => unreachable!("non-Phase-3 model dispatched to run_phase3"),
    }
}

/// Evaluate 2D electric field vector E(x, y) and electrostatic potential V(x, y) on a regular grid.
pub fn evaluate_electric_field_grid(
    spec: &ElectricFieldGridSpec,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<ElectricFieldGridResult, SimError> {
    check_positive("coulomb_constant", spec.coulomb_constant)?;
    check_positive("max_field_v_m", spec.max_field_v_m)?;
    for (n, v) in [
        ("external_ex_v_m", spec.external_ex_v_m),
        ("external_ey_v_m", spec.external_ey_v_m),
        ("min_x_m", spec.min_x_m),
        ("max_x_m", spec.max_x_m),
        ("min_y_m", spec.min_y_m),
        ("max_y_m", spec.max_y_m),
    ] {
        check_finite(n, v)?;
    }
    if spec.min_x_m >= spec.max_x_m || spec.min_y_m >= spec.max_y_m {
        return Err(SimError::InvalidConfig(
            "electric field grid bounds require min_x_m < max_x_m and min_y_m < max_y_m".into(),
        ));
    }
    if spec.nx < 2 || spec.ny < 2 {
        return Err(SimError::InvalidConfig(
            "electric field grid requires nx >= 2 and ny >= 2".into(),
        ));
    }
    let total = spec
        .nx
        .checked_mul(spec.ny)
        .ok_or_else(|| SimError::InvalidConfig("grid size overflow".into()))?;
    if total > 250_000 {
        return Err(SimError::InvalidConfig(
            "electric field grid exceeds maximum 250,000 points".into(),
        ));
    }
    for c in &spec.charges {
        check_finite("charge.x_m", c.x_m)?;
        check_finite("charge.y_m", c.y_m)?;
        check_finite("charge.charge_c", c.charge_c)?;
        check_non_negative("charge.softening_m", c.softening_m)?;
    }

    let dx_grid = (spec.max_x_m - spec.min_x_m) / ((spec.nx - 1) as f64);
    let dy_grid = (spec.max_y_m - spec.min_y_m) / ((spec.ny - 1) as f64);
    let mut points = Vec::with_capacity(total);

    for iy in 0..spec.ny {
        if is_cancelled() {
            return Err(SimError::Cancelled);
        }
        let y = spec.min_y_m + (iy as f64) * dy_grid;
        for ix in 0..spec.nx {
            let x = spec.min_x_m + (ix as f64) * dx_grid;
            let mut ex = spec.external_ex_v_m;
            let mut ey = spec.external_ey_v_m;
            let mut pot = -(spec.external_ex_v_m * x + spec.external_ey_v_m * y);
            let mut clamped = false;

            for c in &spec.charges {
                let rx = x - c.x_m;
                let ry = y - c.y_m;
                let r2 = rx * rx + ry * ry + c.softening_m * c.softening_m;
                if r2 < 1e-24 {
                    clamped = true;
                    pot += c.charge_c.signum() * spec.max_field_v_m;
                    continue;
                }
                let r = r2.sqrt();
                let kq = spec.coulomb_constant * c.charge_c;
                let factor = kq / (r2 * r);
                ex += factor * rx;
                ey += factor * ry;
                pot += kq / r;
            }

            let mut mag = ex.hypot(ey);
            if !mag.is_finite() || mag > spec.max_field_v_m {
                clamped = true;
                if mag.is_finite() && mag > 0.0 {
                    let s = spec.max_field_v_m / mag;
                    ex *= s;
                    ey *= s;
                } else {
                    ex = 0.0;
                    ey = 0.0;
                }
                mag = ex.hypot(ey);
            }
            if !pot.is_finite() || pot.abs() > spec.max_field_v_m {
                clamped = true;
                pot = pot.clamp(-spec.max_field_v_m, spec.max_field_v_m);
            }

            points.push(ElectricFieldPoint {
                x_m: x,
                y_m: y,
                ex_v_m: ex,
                ey_v_m: ey,
                magnitude_v_m: mag,
                potential_v: pot,
                clamped,
            });
        }
    }

    Ok(ElectricFieldGridResult {
        nx: spec.nx,
        ny: spec.ny,
        min_x_m: spec.min_x_m,
        max_x_m: spec.max_x_m,
        min_y_m: spec.min_y_m,
        max_y_m: spec.max_y_m,
        points,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_coulomb_nbody(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    k_e: f64,
    softening: f64,
    ext_ex: f64,
    ext_ey: f64,
    charges: &[ChargeBody],
) -> Result<SimulationResult, SimError> {
    if charges.is_empty() {
        return Err(SimError::InvalidConfig(
            "coulomb_nbody requires at least 1 charge".into(),
        ));
    }
    check_positive("coulomb_constant", k_e)?;
    check_non_negative("softening_m", softening)?;
    check_finite("external_ex_v_m", ext_ex)?;
    check_finite("external_ey_v_m", ext_ey)?;

    let n = charges.len();
    let mut ids = BTreeSet::new();
    for c in charges {
        if c.id.trim().is_empty() || !ids.insert(c.id.as_str()) {
            return Err(SimError::InvalidConfig(format!(
                "charge id '{}' is empty or duplicated",
                c.id
            )));
        }
        check_positive("charge.mass_kg", c.mass_kg)?;
        for (k, v) in [
            ("charge_c", c.charge_c),
            ("x0_m", c.x0_m),
            ("y0_m", c.y0_m),
            ("vx0_m_s", c.vx0_m_s),
            ("vy0_m_s", c.vy0_m_s),
        ] {
            check_finite(k, v)?;
        }
    }

    let eps2 = softening * softening;
    let mut q0 = Vec::with_capacity(2 * n);
    let mut v0 = Vec::with_capacity(2 * n);
    for c in charges {
        q0.push(c.x0_m);
        q0.push(c.y0_m);
        if c.fixed {
            v0.push(0.0);
            v0.push(0.0);
        } else {
            v0.push(c.vx0_m_s);
            v0.push(c.vy0_m_s);
        }
    }

    let eval_forces =
        |q: &[f64], fx_out: &mut [f64], fy_out: &mut [f64]| -> Result<f64, SimError> {
            let mut pe = 0.0;
            for i in 0..n {
                fx_out[i] = charges[i].charge_c * ext_ex;
                fy_out[i] = charges[i].charge_c * ext_ey;
                if !charges[i].fixed {
                    pe -= charges[i].charge_c * (ext_ex * q[2 * i] + ext_ey * q[2 * i + 1]);
                }
            }
            for i in 0..n {
                for j in (i + 1)..n {
                    let dx = q[2 * i] - q[2 * j];
                    let dy = q[2 * i + 1] - q[2 * j + 1];
                    let r2 = dx * dx + dy * dy + eps2;
                    if r2 < 1e-24 {
                        return Err(SimError::NumericalInstability(
                            "electrostatic singularity: charges collided; set softening_m > 0"
                                .into(),
                        ));
                    }
                    let r = r2.sqrt();
                    let kqq = k_e * charges[i].charge_c * charges[j].charge_c;
                    let factor = kqq / (r2 * r);
                    let fx = factor * dx;
                    let fy = factor * dy;
                    fx_out[i] += fx;
                    fy_out[i] += fy;
                    fx_out[j] -= fx;
                    fy_out[j] -= fy;
                    pe += kqq / r;
                }
            }
            Ok(pe)
        };

    let dt = resolve_physics_dt(&config.solver, t0, times, None);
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
            eval_forces(q, &mut fx_buf, &mut fy_buf)?;
            for i in 0..n {
                if charges[i].fixed {
                    a_out[2 * i] = 0.0;
                    a_out[2 * i + 1] = 0.0;
                } else {
                    a_out[2 * i] = fx_buf[i] / charges[i].mass_kg;
                    a_out[2 * i + 1] = fy_buf[i] / charges[i].mass_kg;
                }
            }
            Ok(())
        },
    )?;

    let mut body_samples: Vec<Vec<BodySample>> =
        (0..n).map(|_| Vec::with_capacity(times.len())).collect();
    let mut shared_pe = Vec::with_capacity(times.len());
    for (&t, (q, v)) in times.iter().zip(&states) {
        let pe = eval_forces(q, &mut fx_buf, &mut fy_buf)?;
        for i in 0..n {
            let m = charges[i].mass_kg;
            let (fx, fy, ax, ay) = if charges[i].fixed {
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
            sample.add_force(Force::Electric, fx, fy);
            body_samples[i].push(sample);
        }
        shared_pe.push(pe);
    }

    let bodies: Vec<SimulatedBodyResult> = charges
        .iter()
        .zip(body_samples)
        .map(|(c, samples)| SimulatedBodyResult {
            id: c.id.clone(),
            name: c.name.clone(),
            mass_kg: c.mass_kg,
            charge_c: Some(c.charge_c),
            samples,
        })
        .collect();
    let system = build_system_samples(&bodies, times, Some(&shared_pe), None)?;
    let all_free = charges.iter().all(|c| !c.fixed);
    let no_ext = ext_ex == 0.0 && ext_ey == 0.0;
    let expectations = ConservationExpectations {
        energy: true,
        momentum: all_free && no_ext,
        angular_momentum: all_free && no_ext,
    };
    let mut derived = BTreeMap::new();
    derived.insert(
        "net_charge_c".into(),
        charges.iter().map(|c| c.charge_c).sum(),
    );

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
fn run_charged_particle_em(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    mass_kg: f64,
    charge_c: f64,
    r0: Vec3,
    v0: Vec3,
    e_uni: Vec3,
    b_field: Vec3,
    g: f64,
    sources: &[FixedPointCharge],
) -> Result<SimulationResult, SimError> {
    check_positive("mass_kg", mass_kg)?;
    check_finite("charge_c", charge_c)?;
    check_non_negative("gravity_m_s2", g)?;
    if !r0.is_finite() || !v0.is_finite() || !e_uni.is_finite() || !b_field.is_finite() {
        return Err(SimError::InvalidConfig(
            "initial state and E/B field vectors must be finite".into(),
        ));
    }
    for s in sources {
        check_finite("source_charge.x_m", s.x_m)?;
        check_finite("source_charge.y_m", s.y_m)?;
        check_finite("source_charge.charge_c", s.charge_c)?;
        check_non_negative("source_charge.softening_m", s.softening_m)?;
    }

    let y_ref = config.energy_reference_y_m;
    let q_over_m = charge_c / mass_kg;
    let b_mag = b_field.norm();
    let has_b = b_mag > 0.0;
    let is_3d =
        r0.z != 0.0 || v0.z != 0.0 || e_uni.z != 0.0 || b_field.x != 0.0 || b_field.y != 0.0;

    let eval_e_and_u = |r: Vec3| -> Result<(Vec3, f64), SimError> {
        let mut e = e_uni;
        let mut u = -charge_c * e_uni.dot(r) + mass_kg * g * (r.y - y_ref);
        for s in sources {
            let dx = r.x - s.x_m;
            let dy = r.y - s.y_m;
            let dz = r.z;
            let r2 = dx * dx + dy * dy + dz * dz + s.softening_m * s.softening_m;
            if r2 < 1e-24 {
                return Err(SimError::NumericalInstability(
                    "charged particle hit point source charge singularity".into(),
                ));
            }
            let dist = r2.sqrt();
            let kqs = COULOMB_CONSTANT * s.charge_c;
            let factor = kqs / (r2 * dist);
            e.x += factor * dx;
            e.y += factor * dy;
            e.z += factor * dz;
            u += (kqs * charge_c) / dist;
        }
        Ok((e, u))
    };

    let char_tau = if charge_c.abs() > 0.0 && has_b {
        let wc = charge_c.abs() * b_mag / mass_kg;
        Some(TAU / wc)
    } else {
        None
    };
    let dt = resolve_physics_dt(&config.solver, t0, times, char_tau);

    let chosen = match config.solver.method {
        SolverMethod::Auto => {
            if has_b {
                SolverMethod::Boris
            } else {
                SolverMethod::VelocityVerlet
            }
        }
        SolverMethod::Analytical => {
            return Err(SimError::InvalidConfig(
                "use auto, boris, rk4, or adaptive_rk45 for charged_particle_em".into(),
            ));
        }
        other => other,
    };

    let (states_3d, used, steps): (Vec<(Vec3, Vec3)>, SolverMethod, u64) = match chosen {
        SolverMethod::Boris => {
            let (st, steps) = integrate_boris(
                t0,
                r0,
                v0,
                q_over_m,
                b_field,
                times,
                dt,
                max_steps,
                is_cancelled,
                |_t, r| {
                    let (e, _) = eval_e_and_u(r)?;
                    Ok(Vec3::new(
                        q_over_m * e.x,
                        q_over_m * e.y - g,
                        q_over_m * e.z,
                    ))
                },
            )?;
            (st, SolverMethod::Boris, steps)
        }
        other => {
            let (st, used, steps) = dispatch_second_order(
                other,
                t0,
                &[r0.x, r0.y, r0.z],
                &[v0.x, v0.y, v0.z],
                times,
                dt,
                max_steps,
                rtol,
                atol,
                !has_b,
                true,
                is_cancelled,
                |_t, q, v, a_out| {
                    let r = Vec3::new(q[0], q[1], q[2]);
                    let vel = Vec3::new(v[0], v[1], v[2]);
                    let (e, _) = eval_e_and_u(r)?;
                    let lorentz = (e + vel.cross(b_field)).scale(q_over_m);
                    a_out[0] = lorentz.x;
                    a_out[1] = lorentz.y - g;
                    a_out[2] = lorentz.z;
                    Ok(())
                },
            )?;
            let mapped = st
                .into_iter()
                .map(|(q, v)| (Vec3::new(q[0], q[1], q[2]), Vec3::new(v[0], v[1], v[2])))
                .collect();
            (mapped, used, steps)
        }
    };

    let mut samples = Vec::with_capacity(times.len());
    for (&t, (r, v)) in times.iter().zip(states_3d) {
        let (e, u) = eval_e_and_u(r)?;
        let f_vec = (e + v.cross(b_field)).scale(charge_c) + Vec3::new(0.0, -mass_kg * g, 0.0);
        let a_vec = f_vec.scale(1.0 / mass_kg);
        let speed = v.norm();
        let ke = 0.5 * mass_kg * v.norm_sq();
        let mut s = BodySample::planar(
            t,
            mass_kg,
            pt(r.x, r.y),
            pt(v.x, v.y),
            pt(a_vec.x, a_vec.y),
            pt(f_vec.x, f_vec.y),
            u,
        );
        let magnetic = v.cross(b_field).scale(charge_c);
        s.add_force(Force::Electric, charge_c * e.x, charge_c * e.y);
        s.add_force(Force::Magnetic, magnetic.x, magnetic.y);
        s.add_force(Force::Gravity, 0., -mass_kg * g);
        s.speed_m_s = speed;
        s.kinetic_j = ke;
        s.total_energy_j = ke + u;
        if is_3d {
            s.z_m = Some(r.z);
            s.vz_m_s = Some(v.z);
            s.az_m_s2 = Some(a_vec.z);
            s.fz_n = Some(f_vec.z);
        }
        samples.push(s);
    }

    let bodies = vec![SimulatedBodyResult {
        id: "particle_1".into(),
        name: config.name.clone(),
        mass_kg,
        charge_c: Some(charge_c),
        samples,
    }];
    let system = build_system_samples(&bodies, times, None, None)?;
    let expectations = ConservationExpectations {
        energy: true,
        momentum: charge_c == 0.0 && g == 0.0,
        angular_momentum: false,
    };

    let mut derived = BTreeMap::new();
    if charge_c.abs() > 0.0 && has_b {
        let wc = charge_c.abs() * b_mag / mass_kg;
        let b_hat = b_field.scale(1.0 / b_mag);
        let v_par = v0.dot(b_hat);
        let v_perp = (v0 - b_hat.scale(v_par)).norm();
        derived.insert("cyclotron_omega_rad_s".into(), wc);
        derived.insert("cyclotron_frequency_hz".into(), wc / TAU);
        derived.insert("cyclotron_period_s".into(), TAU / wc);
        derived.insert("cyclotron_radius_m".into(), v_perp / wc);
        if e_uni.norm() > 0.0 {
            let drift = e_uni.cross(b_field).scale(1.0 / (b_mag * b_mag));
            derived.insert("exb_drift_speed_m_s".into(), drift.norm());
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
fn run_circuit(
    config: &SimulationConfig,
    t0: f64,
    times: &[f64],
    max_steps: u64,
    rtol: f64,
    atol: f64,
    is_cancelled: &dyn Fn() -> bool,
    topology: CircuitTopology,
    r: f64,
    c_opt: Option<f64>,
    l_opt: Option<f64>,
    v0: f64,
    freq_hz: f64,
    phase: f64,
    q0: f64,
    i0: f64,
) -> Result<SimulationResult, SimError> {
    check_non_negative("resistance_ohm", r)?;
    check_non_negative("source_frequency_hz", freq_hz)?;
    for (n, v) in [
        ("source_voltage_v", v0),
        ("source_phase_rad", phase),
        ("initial_charge_c", q0),
        ("initial_current_a", i0),
    ] {
        check_finite(n, v)?;
    }

    let (cap, ind) = match topology {
        CircuitTopology::Rc => {
            check_positive("resistance_ohm", r)?;
            let c = c_opt.ok_or_else(|| {
                SimError::InvalidConfig("RC circuit requires capacitance_f > 0".into())
            })?;
            check_positive("capacitance_f", c)?;
            if l_opt.is_some_and(|l| l != 0.0) {
                return Err(SimError::InvalidConfig(
                    "RC circuit should not specify nonzero inductance_h; use topology 'rlc'".into(),
                ));
            }
            (Some(c), None)
        }
        CircuitTopology::Rl => {
            check_positive("resistance_ohm", r)?;
            let l = l_opt.ok_or_else(|| {
                SimError::InvalidConfig("RL circuit requires inductance_h > 0".into())
            })?;
            check_positive("inductance_h", l)?;
            if c_opt.is_some_and(|c| c != 0.0) {
                return Err(SimError::InvalidConfig(
                    "RL circuit should not specify nonzero capacitance_f; use topology 'rlc'"
                        .into(),
                ));
            }
            (None, Some(l))
        }
        CircuitTopology::Lc => {
            if r > 0.0 {
                return Err(SimError::InvalidConfig(
                    "LC circuit requires resistance_ohm == 0; use topology 'rlc' for damped LC"
                        .into(),
                ));
            }
            let c = c_opt.ok_or_else(|| {
                SimError::InvalidConfig("LC circuit requires capacitance_f > 0".into())
            })?;
            let l = l_opt.ok_or_else(|| {
                SimError::InvalidConfig("LC circuit requires inductance_h > 0".into())
            })?;
            check_positive("capacitance_f", c)?;
            check_positive("inductance_h", l)?;
            (Some(c), Some(l))
        }
        CircuitTopology::Rlc => {
            let c = c_opt.ok_or_else(|| {
                SimError::InvalidConfig("RLC circuit requires capacitance_f > 0".into())
            })?;
            let l = l_opt.ok_or_else(|| {
                SimError::InvalidConfig("RLC circuit requires inductance_h > 0".into())
            })?;
            check_positive("capacitance_f", c)?;
            check_positive("inductance_h", l)?;
            (Some(c), Some(l))
        }
    };

    if r > 0.0 && times.first().is_some_and(|&t| t < t0) {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for a dissipative circuit".into(),
        ));
    }

    let omega_s = TAU * freq_hz;
    let is_ac = freq_hz > 0.0;
    let v_source = |dt: f64| -> f64 {
        if is_ac {
            v0 * (omega_s * dt + phase).sin()
        } else {
            v0
        }
    };

    let mut derived = BTreeMap::new();
    let mut warnings = Vec::new();

    match topology {
        CircuitTopology::Rc => {
            let c = cap.unwrap();
            derived.insert("time_constant_s".into(), r * c);
            if is_ac {
                let xc = 1.0 / (omega_s * c);
                let z = r.hypot(xc);
                derived.insert("capacitive_reactance_ohm".into(), xc);
                derived.insert("impedance_ohm".into(), z);
                derived.insert("steady_state_current_amplitude_a".into(), v0.abs() / z);
            }
        }
        CircuitTopology::Rl => {
            let l = ind.unwrap();
            derived.insert("time_constant_s".into(), l / r);
            if is_ac {
                let xl = omega_s * l;
                let z = r.hypot(xl);
                derived.insert("inductive_reactance_ohm".into(), xl);
                derived.insert("impedance_ohm".into(), z);
                derived.insert("steady_state_current_amplitude_a".into(), v0.abs() / z);
            }
        }
        CircuitTopology::Lc | CircuitTopology::Rlc => {
            let c = cap.unwrap();
            let l = ind.unwrap();
            let w0 = 1.0 / (l * c).sqrt();
            let zeta = 0.5 * r * (c / l).sqrt();
            derived.insert("natural_omega_rad_s".into(), w0);
            derived.insert("resonant_frequency_hz".into(), w0 / TAU);
            derived.insert("period_s".into(), TAU / w0);
            derived.insert("damping_ratio".into(), zeta);
            if r > 0.0 {
                derived.insert("quality_factor".into(), (l / c).sqrt() / r);
            }
            if is_ac {
                let xl = omega_s * l;
                let xc = 1.0 / (omega_s * c);
                let z = r.hypot(xl - xc);
                derived.insert("inductive_reactance_ohm".into(), xl);
                derived.insert("capacitive_reactance_ohm".into(), xc);
                derived.insert("impedance_ohm".into(), z);
                if z > 1e-12 {
                    derived.insert("steady_state_current_amplitude_a".into(), v0.abs() / z);
                }
            }
        }
    }

    let use_analytical = matches!(
        config.solver.method,
        SolverMethod::Auto | SolverMethod::Analytical
    );

    let (circuit_samples, used, analytical, dt_used, steps) = if use_analytical {
        let mut out = Vec::with_capacity(times.len());
        match topology {
            CircuitTopology::Rc => {
                let c = cap.unwrap();
                let tau = r * c;
                for &t in times {
                    let dt = t - t0;
                    let vs = v_source(dt);
                    let (q, i, diss) = if !is_ac {
                        let q_eq = c * v0;
                        let dq = q0 - q_eq;
                        let e = (-dt / tau).exp();
                        let q = q_eq + dq * e;
                        let i = -(dq / tau) * e;
                        let diss = 0.5 * dq * dq / c * (1.0 - (-2.0 * dt / tau).exp());
                        (q, i, diss.max(0.0))
                    } else {
                        // R q' + q/C = V0 sin(w dt + phi) => q_p = A sin(w dt + phi - alpha)
                        let alpha = (omega_s * tau).atan();
                        let denom = (1.0 + (omega_s * tau).powi(2)).sqrt();
                        let a_q = (c * v0) / denom;
                        let qp0 = a_q * (phase - alpha).sin();
                        let c_h = q0 - qp0;
                        let e = (-dt / tau).exp();
                        let ang = omega_s * dt + phase - alpha;
                        let q = c_h * e + a_q * ang.sin();
                        let i = -(c_h / tau) * e + a_q * omega_s * ang.cos();
                        (q, i, 0.0)
                    };
                    let vc = q / c;
                    let vr = i * r;
                    let uc = 0.5 * q * q / c;
                    out.push(CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: vr,
                        vc_v: vc,
                        vl_v: 0.0,
                        capacitor_energy_j: uc,
                        inductor_energy_j: 0.0,
                        total_stored_energy_j: uc,
                        dissipated_energy_j: diss,
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    });
                }
                if is_ac {
                    // Trapezoidal cumulative dissipated energy for AC RC
                    let mut cum = 0.0;
                    for k in 1..out.len() {
                        let dt_seg = out[k].t_s - out[k - 1].t_s;
                        cum +=
                            0.5 * (out[k - 1].power_resistor_w + out[k].power_resistor_w) * dt_seg;
                        out[k].dissipated_energy_j = cum;
                    }
                }
            }
            CircuitTopology::Rl => {
                let l = ind.unwrap();
                let tau = l / r;
                for &t in times {
                    let dt = t - t0;
                    let vs = v_source(dt);
                    let (q, i, di_dt) = if !is_ac {
                        let i_eq = v0 / r;
                        let di0 = i0 - i_eq;
                        let e = (-dt / tau).exp();
                        let i = i_eq + di0 * e;
                        let one_minus_e = -(-dt / tau).exp_m1();
                        let q = q0 + i_eq * dt + di0 * tau * one_minus_e;
                        let di_dt = -(di0 / tau) * e;
                        (q, i, di_dt)
                    } else {
                        let alpha = (omega_s * tau).atan();
                        let z = r.hypot(omega_s * l);
                        let a_i = v0 / z;
                        let ip0 = a_i * (phase - alpha).sin();
                        let c_h = i0 - ip0;
                        let e = (-dt / tau).exp();
                        let ang = omega_s * dt + phase - alpha;
                        let i = c_h * e + a_i * ang.sin();
                        let di_dt = -(c_h / tau) * e + a_i * omega_s * ang.cos();
                        let one_minus_e = -(-dt / tau).exp_m1();
                        let q = q0
                            + c_h * tau * one_minus_e
                            + (a_i / omega_s) * ((phase - alpha).cos() - ang.cos());
                        (q, i, di_dt)
                    };
                    let vr = i * r;
                    let vl = l * di_dt;
                    let ul = 0.5 * l * i * i;
                    out.push(CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: vr,
                        vc_v: 0.0,
                        vl_v: vl,
                        capacitor_energy_j: 0.0,
                        inductor_energy_j: ul,
                        total_stored_energy_j: ul,
                        dissipated_energy_j: 0.0,
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    });
                }
                let mut cum = 0.0;
                for k in 1..out.len() {
                    let dt_seg = out[k].t_s - out[k - 1].t_s;
                    cum += 0.5 * (out[k - 1].power_resistor_w + out[k].power_resistor_w) * dt_seg;
                    out[k].dissipated_energy_j = cum;
                }
            }
            CircuitTopology::Lc | CircuitTopology::Rlc => {
                let c = cap.unwrap();
                let l = ind.unwrap();
                let w0 = 1.0 / (l * c).sqrt();
                let gamma = r / (2.0 * l);
                let exact_res = is_ac && r == 0.0 && (omega_s - w0).abs() <= 1e-11 * w0;
                if exact_res && v0 != 0.0 {
                    warnings.push(SimulationWarning {
                        code: "lc_resonance".into(),
                        message: "Undamped LC circuit driven at exact resonant frequency: current and voltage grow linearly with time.".into(),
                        t_s: None,
                    });
                }

                // Particular solution parameters for L q'' + R q' + q/C = V_src(dt)
                let (a_q, delta) = if is_ac && !exact_res {
                    let denom = ((w0 * w0 - omega_s * omega_s).powi(2)
                        + (2.0 * gamma * omega_s).powi(2))
                    .sqrt();
                    let amp = (v0 / l) / denom;
                    let lag = (2.0 * gamma * omega_s).atan2(w0 * w0 - omega_s * omega_s);
                    (amp, lag)
                } else {
                    (0.0, 0.0)
                };

                let (qp0, ip0) = if !is_ac {
                    (c * v0, 0.0)
                } else if exact_res {
                    // For q'' + w0^2 q = (v0/L) sin(w0 dt + phi):
                    // q_p(dt) = -(v0/(2 L w0)) dt cos(w0 dt + phi)
                    (0.0, -(v0 / (2.0 * l * w0)) * phase.cos())
                } else {
                    let p0 = phase - delta;
                    (a_q * p0.sin(), a_q * omega_s * p0.cos())
                };
                let qh0 = q0 - qp0;
                let ih0 = i0 - ip0;

                for &t in times {
                    let dt = t - t0;
                    let vs = v_source(dt);
                    let (qh, ih, _) = damped_harmonic_analytical(qh0, ih0, w0, gamma, dt);
                    let (qp, ip) = if !is_ac {
                        (c * v0, 0.0)
                    } else if exact_res {
                        let ang = w0 * dt + phase;
                        let (s, cs) = ang.sin_cos();
                        let coeff = v0 / (2.0 * l * w0);
                        let qp = -coeff * dt * cs;
                        let ip = -coeff * cs + coeff * w0 * dt * s;
                        (qp, ip)
                    } else {
                        let ang = omega_s * dt + phase - delta;
                        (a_q * ang.sin(), a_q * omega_s * ang.cos())
                    };
                    let q = qh + qp;
                    let i = ih + ip;
                    let vc = q / c;
                    let vr = i * r;
                    let vl = vs - vr - vc;
                    let uc = 0.5 * q * q / c;
                    let ul = 0.5 * l * i * i;
                    out.push(CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: vr,
                        vc_v: vc,
                        vl_v: vl,
                        capacitor_energy_j: uc,
                        inductor_energy_j: ul,
                        total_stored_energy_j: uc + ul,
                        dissipated_energy_j: 0.0,
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    });
                }
                if r > 0.0 {
                    let mut cum = 0.0;
                    for k in 1..out.len() {
                        let dt_seg = out[k].t_s - out[k - 1].t_s;
                        cum +=
                            0.5 * (out[k - 1].power_resistor_w + out[k].power_resistor_w) * dt_seg;
                        out[k].dissipated_energy_j = cum;
                    }
                }
            }
        }
        (out, SolverMethod::Analytical, true, 0.0, 0)
    } else {
        // Numerical RK4 / AdaptiveRK45 integration with exact dissipated-energy accumulator state!
        let char_tau = match topology {
            CircuitTopology::Rc => Some(r * cap.unwrap()),
            CircuitTopology::Rl => Some(ind.unwrap() / r),
            CircuitTopology::Lc | CircuitTopology::Rlc => {
                Some(TAU * (ind.unwrap() * cap.unwrap()).sqrt())
            }
        };
        let dt = resolve_physics_dt(&config.solver, t0, times, char_tau);
        let chosen = match config.solver.method {
            SolverMethod::AdaptiveRk45 => SolverMethod::AdaptiveRk45,
            SolverMethod::Rk4 | SolverMethod::Auto => SolverMethod::Rk4,
            other => {
                return Err(SimError::InvalidConfig(format!(
                    "solver '{other:?}' is not supported for circuits; use auto, analytical, rk4, or adaptive_rk45"
                )));
            }
        };

        // State vector: [q, I, E_diss]
        let y0_vec = match topology {
            CircuitTopology::Rc => vec![q0, 0.0],     // [q, E_diss]
            CircuitTopology::Rl => vec![q0, i0, 0.0], // [q, I, E_diss]
            CircuitTopology::Lc | CircuitTopology::Rlc => vec![q0, i0, 0.0],
        };
        let deriv = |t: f64, y: &[f64], dy: &mut [f64]| -> Result<(), SimError> {
            let vs = v_source(t - t0);
            match topology {
                CircuitTopology::Rc => {
                    let c = cap.unwrap();
                    let i = (vs - y[0] / c) / r;
                    dy[0] = i;
                    dy[1] = i * i * r;
                }
                CircuitTopology::Rl => {
                    let l = ind.unwrap();
                    let i = y[1];
                    dy[0] = i;
                    dy[1] = (vs - r * i) / l;
                    dy[2] = i * i * r;
                }
                CircuitTopology::Lc | CircuitTopology::Rlc => {
                    let c = cap.unwrap();
                    let l = ind.unwrap();
                    let q = y[0];
                    let i = y[1];
                    dy[0] = i;
                    dy[1] = (vs - r * i - q / c) / l;
                    dy[2] = i * i * r;
                }
            }
            Ok(())
        };

        let (raw, steps) = if chosen == SolverMethod::AdaptiveRk45 {
            integrate_rk45(
                t0,
                &y0_vec,
                times,
                dt,
                max_steps,
                rtol,
                atol,
                r == 0.0,
                is_cancelled,
                deriv,
            )?
        } else {
            integrate_rk4(
                t0,
                &y0_vec,
                times,
                dt,
                max_steps,
                r == 0.0,
                is_cancelled,
                deriv,
            )?
        };

        let mut out = Vec::with_capacity(times.len());
        for (&t, st) in times.iter().zip(raw) {
            let vs = v_source(t - t0);
            let sample = match topology {
                CircuitTopology::Rc => {
                    let c = cap.unwrap();
                    let q = st[0];
                    let i = (vs - q / c) / r;
                    let uc = 0.5 * q * q / c;
                    CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: i * r,
                        vc_v: q / c,
                        vl_v: 0.0,
                        capacitor_energy_j: uc,
                        inductor_energy_j: 0.0,
                        total_stored_energy_j: uc,
                        dissipated_energy_j: st[1],
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    }
                }
                CircuitTopology::Rl => {
                    let l = ind.unwrap();
                    let q = st[0];
                    let i = st[1];
                    let vr = i * r;
                    let vl = vs - vr;
                    let ul = 0.5 * l * i * i;
                    CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: vr,
                        vc_v: 0.0,
                        vl_v: vl,
                        capacitor_energy_j: 0.0,
                        inductor_energy_j: ul,
                        total_stored_energy_j: ul,
                        dissipated_energy_j: st[2],
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    }
                }
                CircuitTopology::Lc | CircuitTopology::Rlc => {
                    let c = cap.unwrap();
                    let l = ind.unwrap();
                    let q = st[0];
                    let i = st[1];
                    let vc = q / c;
                    let vr = i * r;
                    let vl = vs - vr - vc;
                    let uc = 0.5 * q * q / c;
                    let ul = 0.5 * l * i * i;
                    CircuitSample {
                        t_s: t,
                        charge_c: q,
                        current_a: i,
                        source_voltage_v: vs,
                        vr_v: vr,
                        vc_v: vc,
                        vl_v: vl,
                        capacitor_energy_j: uc,
                        inductor_energy_j: ul,
                        total_stored_energy_j: uc + ul,
                        dissipated_energy_j: st[2],
                        power_resistor_w: i * i * r,
                        power_source_w: vs * i,
                    }
                }
            };
            out.push(sample);
        }
        (out, chosen, false, dt, steps)
    };

    for s in &circuit_samples {
        if !s.is_finite() {
            return Err(SimError::NumericalInstability(format!(
                "non-finite circuit sample at t = {:.6} s",
                s.t_s
            )));
        }
    }

    // Mirror stored electromagnetic energies into SystemSample for unified diagnostics
    let system: Vec<SystemSample> = circuit_samples
        .iter()
        .map(|s| SystemSample {
            t_s: s.t_s,
            com_position_m: pt(0.0, 0.0),
            com_velocity_m_s: pt(0.0, 0.0),
            com_acceleration_m_s2: pt(0.0, 0.0),
            total_momentum_kg_m_s: pt(0.0, 0.0),
            total_angular_momentum_kg_m2_s: 0.0,
            kinetic_j: s.inductor_energy_j,
            potential_j: s.capacitor_energy_j,
            total_energy_j: s.total_stored_energy_j,
            dissipated_energy_j: s.dissipated_energy_j,
        })
        .collect();

    let energy_conserved = r == 0.0 && v0 == 0.0;
    let expectations = ConservationExpectations {
        energy: energy_conserved,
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
        bodies: Vec::new(),
        system,
        circuit: Some(circuit_samples),
        diagnostics,
    })
}
