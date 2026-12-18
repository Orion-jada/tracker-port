use crate::{
    SimError, SolverConfig, SolverMethod, TimeSpec,
    types::{DEFAULT_ATOL, DEFAULT_MAX_STEPS, DEFAULT_RTOL, MAX_SAMPLE_COUNT, Vec3},
};

const STATE_LIMIT: f64 = 1e150;
const CANCEL_CHECK_INTERVAL: u64 = 1024;

pub type SecondOrderStates = Vec<(Vec<f64>, Vec<f64>)>;

pub fn check_finite_slice(state: &[f64], t: f64) -> Result<(), SimError> {
    for &v in state {
        if !v.is_finite() || v.abs() > STATE_LIMIT {
            return Err(SimError::NumericalInstability(format!(
                "state diverged or became non-finite at t = {t:.6} s"
            )));
        }
    }
    Ok(())
}

/// Expand `TimeSpec` into validated, sorted, finite physical timestamps in SI seconds.
pub fn expand_sample_times(spec: &TimeSpec) -> Result<(f64, Vec<f64>), SimError> {
    match spec {
        TimeSpec::Uniform {
            t0_s,
            t_end_s,
            sample_dt_s,
        } => {
            if !t0_s.is_finite() || !t_end_s.is_finite() || !sample_dt_s.is_finite() {
                return Err(SimError::InvalidConfig(
                    "time bounds and sample_dt_s must be finite".into(),
                ));
            }
            if *sample_dt_s <= 0.0 {
                return Err(SimError::InvalidConfig(
                    "sample_dt_s must be strictly positive".into(),
                ));
            }
            if *t_end_s < *t0_s {
                return Err(SimError::InvalidConfig(
                    "t_end_s must be greater than or equal to t0_s".into(),
                ));
            }
            let span = *t_end_s - *t0_s;
            let approx_count = (span / *sample_dt_s).floor() + 1.0;
            if !approx_count.is_finite() || approx_count > MAX_SAMPLE_COUNT as f64 {
                return Err(SimError::InvalidConfig(format!(
                    "requested sample count exceeds limit of {MAX_SAMPLE_COUNT}"
                )));
            }
            let n = approx_count as usize;
            let mut times = Vec::with_capacity(n + 1);
            for i in 0..n {
                times.push(*t0_s + (i as f64) * *sample_dt_s);
            }
            // Include exact t_end_s if not already within floating-point epsilon
            if let Some(&last) = times.last() {
                if *t_end_s - last > *sample_dt_s * 1e-9 {
                    if times.len() >= MAX_SAMPLE_COUNT {
                        return Err(SimError::InvalidConfig(format!(
                            "requested sample count exceeds limit of {MAX_SAMPLE_COUNT}"
                        )));
                    }
                    times.push(*t_end_s);
                } else {
                    *times.last_mut().unwrap() = *t_end_s;
                }
            }
            Ok((*t0_s, times))
        }
        TimeSpec::Explicit { t0_s, times_s } => {
            if !t0_s.is_finite() {
                return Err(SimError::InvalidConfig("t0_s must be finite".into()));
            }
            if times_s.is_empty() {
                return Err(SimError::InvalidConfig(
                    "explicit times_s must contain at least one timestamp".into(),
                ));
            }
            if times_s.len() > MAX_SAMPLE_COUNT {
                return Err(SimError::InvalidConfig(format!(
                    "explicit times_s exceeds limit of {MAX_SAMPLE_COUNT}"
                )));
            }
            let mut prev = f64::NEG_INFINITY;
            for (i, &t) in times_s.iter().enumerate() {
                if !t.is_finite() {
                    return Err(SimError::InvalidConfig(format!(
                        "explicit timestamp at index {i} is non-finite"
                    )));
                }
                if t < prev {
                    return Err(SimError::InvalidConfig(format!(
                        "explicit timestamps must be sorted non-decreasing (index {i}: {t} < {prev})"
                    )));
                }
                prev = t;
            }
            Ok((*t0_s, times_s.clone()))
        }
    }
}

pub fn validate_solver(solver: &SolverConfig) -> Result<(u64, f64, f64), SimError> {
    if let Some(dt) = solver.physics_dt_s
        && (!dt.is_finite() || dt <= 0.0)
    {
        return Err(SimError::InvalidConfig(
            "physics_dt_s must be finite and strictly positive".into(),
        ));
    }
    let max_steps = u64::from(solver.max_steps.unwrap_or(DEFAULT_MAX_STEPS));
    if max_steps == 0 {
        return Err(SimError::InvalidConfig(
            "max_steps must be at least 1".into(),
        ));
    }
    let rtol = solver.rtol.unwrap_or(DEFAULT_RTOL);
    let atol = solver.atol.unwrap_or(DEFAULT_ATOL);
    if !rtol.is_finite() || rtol <= 0.0 || !atol.is_finite() || atol <= 0.0 {
        return Err(SimError::InvalidConfig(
            "rtol and atol must be finite and strictly positive".into(),
        ));
    }
    Ok((max_steps, rtol, atol))
}

/// Choose a sensible deterministic default `physics_dt_s` given the total span and characteristic period/timescale.
pub fn resolve_physics_dt(
    solver: &SolverConfig,
    t0: f64,
    times: &[f64],
    characteristic_timescale_s: Option<f64>,
) -> f64 {
    if let Some(dt) = solver.physics_dt_s {
        return dt;
    }
    let t_min = times.first().copied().unwrap_or(t0).min(t0);
    let t_max = times.last().copied().unwrap_or(t0).max(t0);
    let span = (t_max - t_min).abs().max(1e-6);
    let by_span = (span / 2000.0).clamp(1e-5, 1e-2);
    match characteristic_timescale_s {
        Some(tau) if tau.is_finite() && tau > 0.0 => by_span.min(tau / 100.0).max(1e-7),
        _ => by_span,
    }
}

/// Integrate a first-order ODE system `dy/dt = f(t, y)` over arbitrary sorted timestamps `times`
/// using classical 4th-order Runge-Kutta (RK4).
#[allow(clippy::too_many_arguments)]
pub fn integrate_rk4<F>(
    t0: f64,
    y0: &[f64],
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    allow_backward: bool,
    is_cancelled: &dyn Fn() -> bool,
    mut deriv: F,
) -> Result<(Vec<Vec<f64>>, u64), SimError>
where
    F: FnMut(f64, &[f64], &mut [f64]) -> Result<(), SimError>,
{
    let dim = y0.len();
    check_finite_slice(y0, t0)?;

    let split = times.partition_point(|&t| t < t0);
    if split > 0 && !allow_backward {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for a non-reversible model".into(),
        ));
    }

    let mut results = vec![Vec::new(); times.len()];
    let mut substeps: u64 = 0;

    let mut k1 = vec![0.0; dim];
    let mut k2 = vec![0.0; dim];
    let mut k3 = vec![0.0; dim];
    let mut k4 = vec![0.0; dim];
    let mut tmp = vec![0.0; dim];

    let mut step_rk4 = |t: f64, h: f64, y: &mut [f64]| -> Result<(), SimError> {
        deriv(t, y, &mut k1)?;
        for i in 0..dim {
            tmp[i] = y[i] + 0.5 * h * k1[i];
        }
        deriv(t + 0.5 * h, &tmp, &mut k2)?;
        for i in 0..dim {
            tmp[i] = y[i] + 0.5 * h * k2[i];
        }
        deriv(t + 0.5 * h, &tmp, &mut k3)?;
        for i in 0..dim {
            tmp[i] = y[i] + h * k3[i];
        }
        deriv(t + h, &tmp, &mut k4)?;
        let c = h / 6.0;
        for i in 0..dim {
            y[i] += c * (k1[i] + 2.0 * k2[i] + 2.0 * k3[i] + k4[i]);
        }
        check_finite_slice(y, t + h)
    };

    // Forward pass: times[split..]
    let mut y = y0.to_vec();
    let mut t = t0;
    for idx in split..times.len() {
        let target = times[idx];
        let span = target - t;
        if span > 0.0 {
            let n = (span / physics_dt).ceil().max(1.0) as u64;
            if substeps.saturating_add(n) > max_steps {
                return Err(SimError::NumericalInstability(format!(
                    "exceeded step budget ({max_steps} steps); increase physics_dt_s or max_steps"
                )));
            }
            let h = span / (n as f64);
            for s in 0..n {
                if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                    return Err(SimError::Cancelled);
                }
                let t_step = t + (s as f64) * h;
                step_rk4(t_step, h, &mut y)?;
                substeps += 1;
            }
            t = target;
        }
        results[idx] = y.clone();
    }

    // Backward pass (reversible models only): times[..split] in reverse
    if split > 0 {
        let mut y_back = y0.to_vec();
        let mut t_back = t0;
        for idx in (0..split).rev() {
            let target = times[idx];
            let span = t_back - target;
            if span > 0.0 {
                let n = (span / physics_dt).ceil().max(1.0) as u64;
                if substeps.saturating_add(n) > max_steps {
                    return Err(SimError::NumericalInstability(format!(
                        "exceeded step budget ({max_steps} steps)"
                    )));
                }
                let h = -(span / (n as f64));
                for s in 0..n {
                    if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                        return Err(SimError::Cancelled);
                    }
                    let t_step = t_back + (s as f64) * h;
                    step_rk4(t_step, h, &mut y_back)?;
                    substeps += 1;
                }
                t_back = target;
            }
            results[idx] = y_back.clone();
        }
    }

    Ok((results, substeps))
}

/// Integrate `dy/dt = f(t, y)` with adaptive Dormand-Prince RK45 (5th order with 4th-order error estimate).
#[allow(clippy::too_many_arguments)]
pub fn integrate_rk45<F>(
    t0: f64,
    y0: &[f64],
    times: &[f64],
    initial_dt: f64,
    max_steps: u64,
    rtol: f64,
    atol: f64,
    allow_backward: bool,
    is_cancelled: &dyn Fn() -> bool,
    mut deriv: F,
) -> Result<(Vec<Vec<f64>>, u64), SimError>
where
    F: FnMut(f64, &[f64], &mut [f64]) -> Result<(), SimError>,
{
    let dim = y0.len();
    check_finite_slice(y0, t0)?;

    let split = times.partition_point(|&t| t < t0);
    if split > 0 && !allow_backward {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for a non-reversible model".into(),
        ));
    }

    let mut results = vec![Vec::new(); times.len()];
    let mut substeps: u64 = 0;

    // Dormand-Prince 5(4) tableau coefficients
    const C2: f64 = 1.0 / 5.0;
    const C3: f64 = 3.0 / 10.0;
    const C4: f64 = 4.0 / 5.0;
    const C5: f64 = 8.0 / 9.0;

    const A21: f64 = 1.0 / 5.0;
    const A31: f64 = 3.0 / 40.0;
    const A32: f64 = 9.0 / 40.0;
    const A41: f64 = 44.0 / 45.0;
    const A42: f64 = -56.0 / 15.0;
    const A43: f64 = 32.0 / 9.0;
    const A51: f64 = 19372.0 / 6561.0;
    const A52: f64 = -25360.0 / 2187.0;
    const A53: f64 = 64448.0 / 6561.0;
    const A54: f64 = -212.0 / 729.0;
    const A61: f64 = 9017.0 / 3168.0;
    const A62: f64 = -355.0 / 33.0;
    const A63: f64 = 46732.0 / 5247.0;
    const A64: f64 = 49.0 / 176.0;
    const A65: f64 = -5103.0 / 18656.0;

    const B1: f64 = 35.0 / 384.0;
    const B3: f64 = 500.0 / 1113.0;
    const B4: f64 = 125.0 / 192.0;
    const B5: f64 = -2187.0 / 6784.0;
    const B6: f64 = 11.0 / 84.0;

    // Error weights e_i = b_i - b*_i
    const E1: f64 = 71.0 / 57600.0;
    const E3: f64 = -71.0 / 16695.0;
    const E4: f64 = 71.0 / 1920.0;
    const E5: f64 = -17253.0 / 339200.0;
    const E6: f64 = 22.0 / 525.0;
    const E7: f64 = -1.0 / 40.0;

    let mut k1 = vec![0.0; dim];
    let mut k2 = vec![0.0; dim];
    let mut k3 = vec![0.0; dim];
    let mut k4 = vec![0.0; dim];
    let mut k5 = vec![0.0; dim];
    let mut k6 = vec![0.0; dim];
    let mut k7 = vec![0.0; dim];
    let mut tmp = vec![0.0; dim];
    let mut y_next = vec![0.0; dim];

    let mut run_pass = |indices: &[usize], dir: f64| -> Result<(), SimError> {
        let mut y = y0.to_vec();
        let mut t = t0;
        let mut h_mag = initial_dt.max(1e-7);
        let mut have_k1 = false;

        for &idx in indices {
            let target = times[idx];
            loop {
                let rem = (target - t) * dir;
                if rem <= 0.0 {
                    break;
                }
                if substeps >= max_steps {
                    return Err(SimError::NumericalInstability(format!(
                        "adaptive RK45 exceeded step budget ({max_steps} steps)"
                    )));
                }
                if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                    return Err(SimError::Cancelled);
                }
                let h_min = 1e-13 * (1.0 + t.abs());
                let step = h_mag.min(rem);
                if !have_k1 {
                    deriv(t, &y, &mut k1)?;
                    have_k1 = true;
                }
                let h = dir * step;
                for i in 0..dim {
                    tmp[i] = y[i] + h * A21 * k1[i];
                }
                deriv(t + C2 * h, &tmp, &mut k2)?;
                for i in 0..dim {
                    tmp[i] = y[i] + h * (A31 * k1[i] + A32 * k2[i]);
                }
                deriv(t + C3 * h, &tmp, &mut k3)?;
                for i in 0..dim {
                    tmp[i] = y[i] + h * (A41 * k1[i] + A42 * k2[i] + A43 * k3[i]);
                }
                deriv(t + C4 * h, &tmp, &mut k4)?;
                for i in 0..dim {
                    tmp[i] = y[i] + h * (A51 * k1[i] + A52 * k2[i] + A53 * k3[i] + A54 * k4[i]);
                }
                deriv(t + C5 * h, &tmp, &mut k5)?;
                for i in 0..dim {
                    tmp[i] = y[i]
                        + h * (A61 * k1[i] + A62 * k2[i] + A63 * k3[i] + A64 * k4[i] + A65 * k5[i]);
                }
                deriv(t + h, &tmp, &mut k6)?;
                for i in 0..dim {
                    y_next[i] =
                        y[i] + h * (B1 * k1[i] + B3 * k3[i] + B4 * k4[i] + B5 * k5[i] + B6 * k6[i]);
                }
                check_finite_slice(&y_next, t + h)?;
                deriv(t + h, &y_next, &mut k7)?;

                let mut err_sq = 0.0;
                for i in 0..dim {
                    let err_i = h
                        * (E1 * k1[i]
                            + E3 * k3[i]
                            + E4 * k4[i]
                            + E5 * k5[i]
                            + E6 * k6[i]
                            + E7 * k7[i]);
                    let scale = atol + rtol * y[i].abs().max(y_next[i].abs());
                    let ratio = err_i / scale;
                    err_sq += ratio * ratio;
                }
                let err = (err_sq / (dim.max(1) as f64)).sqrt();
                substeps += 1;

                if err <= 1.0 || step <= h_min {
                    y.copy_from_slice(&y_next);
                    k1.copy_from_slice(&k7);
                    if (rem - step).abs() <= h_min {
                        t = target;
                    } else {
                        t += h;
                    }
                    let factor = if err == 0.0 {
                        5.0
                    } else {
                        (0.9 * err.powf(-0.2)).clamp(0.2, 5.0)
                    };
                    if step < rem {
                        h_mag = (step * factor).max(h_min);
                    } else {
                        h_mag = (h_mag * factor.min(2.0)).max(h_min);
                    }
                } else {
                    let factor = (0.9 * err.powf(-0.25)).clamp(0.1, 0.5);
                    let next_h = step * factor;
                    if next_h <= h_min {
                        return Err(SimError::NumericalInstability(format!(
                            "adaptive RK45 step collapsed near t = {t:.6} s"
                        )));
                    }
                    h_mag = next_h;
                }
            }
            results[idx] = y.clone();
        }
        Ok(())
    };

    let fwd: Vec<usize> = (split..times.len()).collect();
    run_pass(&fwd, 1.0)?;
    if split > 0 {
        let bwd: Vec<usize> = (0..split).rev().collect();
        run_pass(&bwd, -1.0)?;
    }

    Ok((results, substeps))
}

/// Integrate a second-order Hamiltonian system `q'' = a(t, q)` using symplectic Velocity Verlet.
#[allow(clippy::too_many_arguments)]
pub fn integrate_velocity_verlet<F>(
    t0: f64,
    q0: &[f64],
    v0: &[f64],
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    allow_backward: bool,
    is_cancelled: &dyn Fn() -> bool,
    mut accel: F,
) -> Result<(SecondOrderStates, u64), SimError>
where
    F: FnMut(f64, &[f64], &mut [f64]) -> Result<(), SimError>,
{
    let dim = q0.len();
    debug_assert_eq!(dim, v0.len());
    check_finite_slice(q0, t0)?;
    check_finite_slice(v0, t0)?;

    let split = times.partition_point(|&t| t < t0);
    if split > 0 && !allow_backward {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for a non-reversible model".into(),
        ));
    }

    let mut results = vec![(Vec::new(), Vec::new()); times.len()];
    let mut substeps: u64 = 0;

    let mut run_pass = |indices: &[usize], dir: f64| -> Result<(), SimError> {
        let mut q = q0.to_vec();
        let mut v = v0.to_vec();
        let mut a = vec![0.0; dim];
        let mut a_next = vec![0.0; dim];
        let mut t = t0;
        accel(t, &q, &mut a)?;
        check_finite_slice(&a, t)?;

        for &idx in indices {
            let target = times[idx];
            let span = (target - t) * dir;
            if span > 0.0 {
                let n = (span / physics_dt).ceil().max(1.0) as u64;
                if substeps.saturating_add(n) > max_steps {
                    return Err(SimError::NumericalInstability(format!(
                        "exceeded step budget ({max_steps} steps)"
                    )));
                }
                let h = dir * (span / (n as f64));
                let half_h = 0.5 * h;
                for s in 0..n {
                    if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                        return Err(SimError::Cancelled);
                    }
                    for i in 0..dim {
                        v[i] += half_h * a[i];
                        q[i] += h * v[i];
                    }
                    let t_next = if s + 1 == n {
                        target
                    } else {
                        t + ((s + 1) as f64) * h
                    };
                    accel(t_next, &q, &mut a_next)?;
                    for i in 0..dim {
                        v[i] += half_h * a_next[i];
                    }
                    a.copy_from_slice(&a_next);
                    check_finite_slice(&q, t_next)?;
                    check_finite_slice(&v, t_next)?;
                    substeps += 1;
                }
                t = target;
            }
            results[idx] = (q.clone(), v.clone());
        }
        Ok(())
    };

    let fwd: Vec<usize> = (split..times.len()).collect();
    run_pass(&fwd, 1.0)?;
    if split > 0 {
        let bwd: Vec<usize> = (0..split).rev().collect();
        run_pass(&bwd, -1.0)?;
    }

    Ok((results, substeps))
}

/// Integrate a second-order system `q'' = a(t, q, v)` using Semi-Implicit (Symplectic) Euler.
#[allow(clippy::too_many_arguments)]
pub fn integrate_symplectic_euler<F>(
    t0: f64,
    q0: &[f64],
    v0: &[f64],
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    allow_backward: bool,
    is_cancelled: &dyn Fn() -> bool,
    mut accel: F,
) -> Result<(SecondOrderStates, u64), SimError>
where
    F: FnMut(f64, &[f64], &[f64], &mut [f64]) -> Result<(), SimError>,
{
    let dim = q0.len();
    debug_assert_eq!(dim, v0.len());
    check_finite_slice(q0, t0)?;
    check_finite_slice(v0, t0)?;

    let split = times.partition_point(|&t| t < t0);
    if split > 0 && !allow_backward {
        return Err(SimError::InvalidConfig(
            "requested sample time precedes t0_s for a non-reversible model".into(),
        ));
    }

    let mut results = vec![(Vec::new(), Vec::new()); times.len()];
    let mut substeps: u64 = 0;

    let mut run_pass = |indices: &[usize], dir: f64| -> Result<(), SimError> {
        let mut q = q0.to_vec();
        let mut v = v0.to_vec();
        let mut a = vec![0.0; dim];
        let mut t = t0;

        for &idx in indices {
            let target = times[idx];
            let span = (target - t) * dir;
            if span > 0.0 {
                let n = (span / physics_dt).ceil().max(1.0) as u64;
                if substeps.saturating_add(n) > max_steps {
                    return Err(SimError::NumericalInstability(format!(
                        "exceeded step budget ({max_steps} steps)"
                    )));
                }
                let h = dir * (span / (n as f64));
                for s in 0..n {
                    if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                        return Err(SimError::Cancelled);
                    }
                    let t_step = t + (s as f64) * h;
                    accel(t_step, &q, &v, &mut a)?;
                    for i in 0..dim {
                        v[i] += h * a[i];
                        q[i] += h * v[i];
                    }
                    check_finite_slice(&q, t_step + h)?;
                    check_finite_slice(&v, t_step + h)?;
                    substeps += 1;
                }
                t = target;
            }
            results[idx] = (q.clone(), v.clone());
        }
        Ok(())
    };

    let fwd: Vec<usize> = (split..times.len()).collect();
    run_pass(&fwd, 1.0)?;
    if split > 0 {
        let bwd: Vec<usize> = (0..split).rev().collect();
        run_pass(&bwd, -1.0)?;
    }

    Ok((results, substeps))
}

/// Time-reversible, volume-preserving Strang-Boris pusher for a charged particle in electric + magnetic fields.
/// Conserves kinetic energy to machine precision in pure magnetic fields with zero secular radius drift.
#[allow(clippy::too_many_arguments)]
pub fn integrate_boris<F>(
    t0: f64,
    r0: Vec3,
    v0: Vec3,
    q_over_m: f64,
    b_field: Vec3,
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    is_cancelled: &dyn Fn() -> bool,
    mut non_magnetic_accel: F,
) -> Result<(Vec<(Vec3, Vec3)>, u64), SimError>
where
    F: FnMut(f64, Vec3) -> Result<Vec3, SimError>,
{
    if !r0.is_finite() || !v0.is_finite() {
        return Err(SimError::InvalidConfig(
            "initial position and velocity must be finite".into(),
        ));
    }

    let split = times.partition_point(|&t| t < t0);
    let mut results = vec![(Vec3::ZERO, Vec3::ZERO); times.len()];
    let mut substeps: u64 = 0;

    let rotate_b = |v: Vec3, half_h: f64| -> Vec3 {
        // Exact Boris rotation for angle corresponding to `half_h`
        let t_vec = b_field.scale(0.5 * q_over_m * half_h);
        let t_sq = t_vec.norm_sq();
        let s_vec = t_vec.scale(2.0 / (1.0 + t_sq));
        let v_prime = v + v.cross(t_vec);
        v + v_prime.cross(s_vec)
    };

    let mut run_pass = |indices: &[usize], dir: f64| -> Result<(), SimError> {
        let mut r = r0;
        let mut v = v0;
        let mut t = t0;
        let mut a_e = non_magnetic_accel(t, r)?;

        for &idx in indices {
            let target = times[idx];
            let span = (target - t) * dir;
            if span > 0.0 {
                let n = (span / physics_dt).ceil().max(1.0) as u64;
                if substeps.saturating_add(n) > max_steps {
                    return Err(SimError::NumericalInstability(format!(
                        "Boris integrator exceeded step budget ({max_steps} steps)"
                    )));
                }
                let h = dir * (span / (n as f64));
                let half_h = 0.5 * h;
                for s in 0..n {
                    if substeps.is_multiple_of(CANCEL_CHECK_INTERVAL) && is_cancelled() {
                        return Err(SimError::Cancelled);
                    }
                    // Strang splitting: E(h/2) -> B(h/2) -> Drift(h) -> B(h/2) -> E(h/2)
                    let v1 = v + a_e.scale(half_h);
                    let v_mid = rotate_b(v1, half_h);
                    r = r + v_mid.scale(h);
                    let t_next = if s + 1 == n {
                        target
                    } else {
                        t + ((s + 1) as f64) * h
                    };
                    let v2 = rotate_b(v_mid, half_h);
                    a_e = non_magnetic_accel(t_next, r)?;
                    v = v2 + a_e.scale(half_h);
                    if !r.is_finite()
                        || !v.is_finite()
                        || r.norm() > STATE_LIMIT
                        || v.norm() > STATE_LIMIT
                    {
                        return Err(SimError::NumericalInstability(format!(
                            "charged particle state diverged at t = {t_next:.6} s"
                        )));
                    }
                    substeps += 1;
                }
                t = target;
            }
            results[idx] = (r, v);
        }
        Ok(())
    };

    let fwd: Vec<usize> = (split..times.len()).collect();
    run_pass(&fwd, 1.0)?;
    if split > 0 {
        let bwd: Vec<usize> = (0..split).rev().collect();
        run_pass(&bwd, -1.0)?;
    }

    Ok((results, substeps))
}

/// Dispatch helper for general 2nd-order systems where acceleration may depend on velocity.
#[allow(clippy::too_many_arguments)]
pub fn dispatch_second_order<F>(
    method: SolverMethod,
    t0: f64,
    q0: &[f64],
    v0: &[f64],
    times: &[f64],
    physics_dt: f64,
    max_steps: u64,
    rtol: f64,
    atol: f64,
    conservative_pos_only: bool,
    allow_backward: bool,
    is_cancelled: &dyn Fn() -> bool,
    mut accel: F,
) -> Result<(SecondOrderStates, SolverMethod, u64), SimError>
where
    F: FnMut(f64, &[f64], &[f64], &mut [f64]) -> Result<(), SimError>,
{
    let dim = q0.len();
    let chosen = match method {
        SolverMethod::Auto => {
            if conservative_pos_only {
                SolverMethod::VelocityVerlet
            } else {
                SolverMethod::Rk4
            }
        }
        SolverMethod::Analytical => {
            return Err(SimError::InvalidConfig(
                "analytical solver is not available for this model configuration".into(),
            ));
        }
        SolverMethod::Boris => {
            return Err(SimError::InvalidConfig(
                "boris solver applies only to charged_particle_em models".into(),
            ));
        }
        other => other,
    };

    match chosen {
        SolverMethod::VelocityVerlet => {
            let zero_v = vec![0.0; dim];
            if !conservative_pos_only {
                // Fall back to RK4 if acceleration genuinely depends on velocity?
                // Reject only if user explicitly asked; actually Velocity Verlet still works
                // as a predictor-free approximation only when a(t, q), so require conservative_pos_only
                return Err(SimError::InvalidConfig(
                    "velocity_verlet requires velocity-independent forces; use rk4 or adaptive_rk45 for damped/drag systems".into(),
                ));
            }
            let (states, steps) = integrate_velocity_verlet(
                t0,
                q0,
                v0,
                times,
                physics_dt,
                max_steps,
                allow_backward,
                is_cancelled,
                |t, q, a_out| accel(t, q, &zero_v, a_out),
            )?;
            Ok((states, SolverMethod::VelocityVerlet, steps))
        }
        SolverMethod::SymplecticEuler => {
            let (states, steps) = integrate_symplectic_euler(
                t0,
                q0,
                v0,
                times,
                physics_dt,
                max_steps,
                allow_backward,
                is_cancelled,
                accel,
            )?;
            Ok((states, SolverMethod::SymplecticEuler, steps))
        }
        SolverMethod::Rk4 | SolverMethod::AdaptiveRk45 => {
            let mut y0 = Vec::with_capacity(2 * dim);
            y0.extend_from_slice(q0);
            y0.extend_from_slice(v0);
            let deriv = |t: f64, y: &[f64], dy: &mut [f64]| -> Result<(), SimError> {
                let (q, v) = y.split_at(dim);
                dy[..dim].copy_from_slice(v);
                accel(t, q, v, &mut dy[dim..])
            };
            let (raw, steps) = if chosen == SolverMethod::AdaptiveRk45 {
                integrate_rk45(
                    t0,
                    &y0,
                    times,
                    physics_dt,
                    max_steps,
                    rtol,
                    atol,
                    allow_backward,
                    is_cancelled,
                    deriv,
                )?
            } else {
                integrate_rk4(
                    t0,
                    &y0,
                    times,
                    physics_dt,
                    max_steps,
                    allow_backward,
                    is_cancelled,
                    deriv,
                )?
            };
            let states = raw
                .into_iter()
                .map(|y| (y[..dim].to_vec(), y[dim..].to_vec()))
                .collect();
            Ok((states, chosen, steps))
        }
        SolverMethod::Auto | SolverMethod::Analytical | SolverMethod::Boris => unreachable!(),
    }
}
