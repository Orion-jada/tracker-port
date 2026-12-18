//! Experimental integration: derive initial conditions from measured video data,
//! evaluate theoretical models at exact physical experiment timestamps (including
//! irregular iPhone slow-motion ramps), project onto video pixels, and compute
//! residuals & goodness-of-fit statistics.

use crate::{
    BodySample, CollisionBody, CollisionDimensions, ComparisonOptions, ComparisonSample,
    ComparisonStats, CustomExpressionMode, DerivationHints, DerivedInitialConditions,
    ExperimentComparison, MetricFitStats, ModelType, OverlayPoint, PhysicsModel, SimError,
    SimulationConfig, SolverConfig, SpringAxis, TimeSpec, run_simulation_cancellable,
    types::{STANDARD_GRAVITY_M_S2, pt},
};
use std::collections::BTreeMap;
use tracker_engine::{
    Calibration, CurveParameters, CurveRequest, FitModel, FitTarget, Mechanics, Point, Session,
};

/// Inverse of `tracker_engine::Calibration::world`: maps calibrated lab world coordinates (m)
/// into upright image pixels (x right, y down) for video overlay rendering.
pub fn world_to_pixel(world: Point, cal: &Calibration) -> Result<Point, SimError> {
    if !world.x.is_finite() || !world.y.is_finite() {
        return Err(SimError::NumericalInstability(
            "world coordinate is non-finite".into(),
        ));
    }
    let (sin, cos) = cal.angle_rad.sin_cos();
    let dx = world.x * cos - world.y * sin;
    let dy_up = world.x * sin + world.y * cos;
    let p = Point {
        x: cal.origin_px.x + dx * cal.pixels_per_meter,
        y: cal.origin_px.y - dy_up * cal.pixels_per_meter,
    };
    if !p.x.is_finite() || !p.y.is_finite() {
        return Err(SimError::NumericalInstability(
            "projected pixel coordinate is non-finite".into(),
        ));
    }
    Ok(p)
}

/// Ordinary least squares polynomial fit of degree 1 or 2 centered at `t_ref`.
/// Returns `(c0, c1, c2)` such that `y(t) ≈ c0 + c1*(t - t_ref) + c2*(t - t_ref)^2`.
fn local_poly_at(pts: &[(f64, f64)], t_ref: f64, quadratic: bool) -> Option<(f64, f64, f64)> {
    let n = pts.len();
    if quadratic && n >= 3 {
        // Solve 3x3 normal equations in shifted scaled coordinates u = (t - t_ref) / scale
        let scale = pts
            .iter()
            .map(|(t, _)| (t - t_ref).abs())
            .fold(0.0_f64, f64::max);
        if scale <= 1e-15 {
            return None;
        }
        let mut s = [0.0_f64; 5]; // sum u^0 .. u^4
        let mut b = [0.0_f64; 3]; // sum u^k * y
        for &(t, y) in pts {
            let u = (t - t_ref) / scale;
            let u2 = u * u;
            s[0] += 1.0;
            s[1] += u;
            s[2] += u2;
            s[3] += u2 * u;
            s[4] += u2 * u2;
            b[0] += y;
            b[1] += u * y;
            b[2] += u2 * y;
        }
        let mut m = [
            [s[0], s[1], s[2], b[0]],
            [s[1], s[2], s[3], b[1]],
            [s[2], s[3], s[4], b[2]],
        ];
        // Gaussian elimination with partial pivoting
        for col in 0..3 {
            let mut pivot = col;
            for row in (col + 1)..3 {
                if m[row][col].abs() > m[pivot][col].abs() {
                    pivot = row;
                }
            }
            if m[pivot][col].abs() < 1e-14 {
                return local_poly_at(pts, t_ref, false);
            }
            m.swap(col, pivot);
            let diag = m[col][col];
            let pivot_row = m[col];
            for row in m.iter_mut().skip(col + 1) {
                let f = row[col] / diag;
                for (dst, &src) in row[col..4].iter_mut().zip(&pivot_row[col..4]) {
                    *dst -= f * src;
                }
            }
        }
        let mut x = [0.0; 3];
        for row in (0..3).rev() {
            let mut rhs = m[row][3];
            for k in (row + 1)..3 {
                rhs -= m[row][k] * x[k];
            }
            x[row] = rhs / m[row][row];
        }
        let c0 = x[0];
        let c1 = x[1] / scale;
        let c2 = x[2] / (scale * scale);
        if c0.is_finite() && c1.is_finite() && c2.is_finite() {
            return Some((c0, c1, c2));
        }
    }
    if n >= 2 {
        let mut su = 0.0;
        let mut su2 = 0.0;
        let mut sy = 0.0;
        let mut suy = 0.0;
        for &(t, y) in pts {
            let u = t - t_ref;
            su += u;
            su2 += u * u;
            sy += y;
            suy += u * y;
        }
        let nf = n as f64;
        let det = nf * su2 - su * su;
        if det.abs() <= 1e-24 {
            return None;
        }
        let c0 = (su2 * sy - su * suy) / det;
        let c1 = (nf * suy - su * sy) / det;
        if c0.is_finite() && c1.is_finite() {
            return Some((c0, c1, 0.0));
        }
    }
    None
}

/// Algebraic Kåsa circle fit returning `(cx, cy, radius)` for 3+ non-collinear points.
fn fit_circle_kasa(points: &[Point]) -> Option<(f64, f64, f64)> {
    if points.len() < 3 {
        return None;
    }
    // Shift by centroid for numerical conditioning
    let n = points.len() as f64;
    let mx = points.iter().map(|p| p.x).sum::<f64>() / n;
    let my = points.iter().map(|p| p.y).sum::<f64>() / n;
    let mut suu = 0.0;
    let mut suv = 0.0;
    let mut svv = 0.0;
    let mut suuu = 0.0;
    let mut svvv = 0.0;
    let mut suvv = 0.0;
    let mut svuu = 0.0;
    for p in points {
        let u = p.x - mx;
        let v = p.y - my;
        let u2 = u * u;
        let v2 = v * v;
        suu += u2;
        suv += u * v;
        svv += v2;
        suuu += u2 * u;
        svvv += v2 * v;
        suvv += u * v2;
        svuu += v * u2;
    }
    let det = suu * svv - suv * suv;
    if det.abs() <= 1e-18 {
        return None;
    }
    let rhs1 = 0.5 * (suuu + suvv);
    let rhs2 = 0.5 * (svvv + svuu);
    let uc = (rhs1 * svv - rhs2 * suv) / det;
    let vc = (suu * rhs2 - suv * rhs1) / det;
    let r = (uc * uc + vc * vc + (suu + svv) / n).sqrt();
    if uc.is_finite() && vc.is_finite() && r.is_finite() && r > 1e-9 {
        Some((mx + uc, my + vc, r))
    } else {
        None
    }
}

/// Derive a ready-to-run `SimulationConfig` from measured video marks in `first..=last`.
/// Uses the engine's exact physical timestamps (including iPhone slow-motion timing).
pub fn derive_initial_conditions(
    session: &Session,
    tracks: &[u32],
    first: usize,
    last: usize,
    model_type: ModelType,
    hints: Option<&DerivationHints>,
) -> Result<DerivedInitialConditions, SimError> {
    if first > last {
        return Err(SimError::InvalidConfig(
            "first frame must be less than or equal to last frame".into(),
        ));
    }
    let mechanics = session.mechanics(tracks)?;
    let in_range: Vec<_> = mechanics
        .samples
        .iter()
        .filter(|s| (first..=last).contains(&s.kinematics.frame))
        .collect();
    let marked: Vec<_> = in_range
        .iter()
        .copied()
        .filter(|s| s.kinematics.position_m.is_some())
        .collect();

    if marked.is_empty() {
        return Err(SimError::InsufficientData(format!(
            "no marked positions found in frames {first}..={last}"
        )));
    }

    let first_sample = marked[0];
    let last_sample = *marked.last().unwrap();
    let t0_s = first_sample.kinematics.t_s;
    let t_end_s = last_sample.kinematics.t_s;
    let p0 = first_sample.kinematics.position_m.unwrap();

    // Collect exact physical times for all sampled steps in range starting at >= t0_s
    let times_s: Vec<f64> = in_range
        .iter()
        .map(|s| s.kinematics.t_s)
        .filter(|&t| t >= t0_s - 1e-15)
        .collect();

    let (mass_kg, mass_estimated) = match mechanics.total_mass_kg {
        Some(m) if m.is_finite() && m > 0.0 => (m, false),
        _ => (1.0, true),
    };

    let mut notes = Vec::new();
    if mass_estimated {
        notes.push("Track mass was not set; defaulted to 1.0 kg.".into());
    }

    // Estimate initial velocity at t0_s using a local window of the first up to 5 marked samples
    let win_len = marked.len().min(5);
    let win = &marked[..win_len];
    let xs_win: Vec<(f64, f64)> = win
        .iter()
        .map(|s| (s.kinematics.t_s, s.kinematics.position_m.unwrap().x))
        .collect();
    let ys_win: Vec<(f64, f64)> = win
        .iter()
        .map(|s| (s.kinematics.t_s, s.kinematics.position_m.unwrap().y))
        .collect();
    let mut source_frames_used: Vec<usize> = win.iter().map(|s| s.kinematics.frame).collect();

    let (vx0, vy0, mut method) = if let Some(v) = first_sample.kinematics.velocity_m_s {
        (v.x, v.y, "direct_measured_velocity".to_string())
    } else if win.len() >= 3 {
        let (_, vx, _) = local_poly_at(&xs_win, t0_s, true).unwrap_or((p0.x, 0.0, 0.0));
        let (_, vy, _) = local_poly_at(&ys_win, t0_s, true).unwrap_or((p0.y, 0.0, 0.0));
        (vx, vy, format!("local_quadratic_fit_first_{win_len}_marks"))
    } else if win.len() == 2 {
        let dt = (win[1].kinematics.t_s - t0_s).max(1e-12);
        let p1 = win[1].kinematics.position_m.unwrap();
        (
            (p1.x - p0.x) / dt,
            (p1.y - p0.y) / dt,
            "two_point_secant".to_string(),
        )
    } else {
        notes.push("Only 1 mark in range; initial velocity defaulted to 0 m/s.".into());
        (0.0, 0.0, "single_mark_rest".to_string())
    };

    let all_xs: Vec<(f64, f64)> = marked
        .iter()
        .map(|s| (s.kinematics.t_s, s.kinematics.position_m.unwrap().x))
        .collect();
    let all_ys: Vec<(f64, f64)> = marked
        .iter()
        .map(|s| (s.kinematics.t_s, s.kinematics.position_m.unwrap().y))
        .collect();
    let g_hint = hints
        .and_then(|h| h.gravity_m_s2)
        .unwrap_or(STANDARD_GRAVITY_M_S2);

    if marked.len() >= 3
        && matches!(
            model_type,
            ModelType::ConstantAcceleration | ModelType::Projectile | ModelType::FreeFall
        )
    {
        source_frames_used = marked.iter().map(|s| s.kinematics.frame).collect();
        method = "full_range_polynomial_fit".into();
    }

    let (name, model) = match model_type {
        ModelType::ConstantAcceleration => {
            let (vx_use, vy_use, ax, ay) = if marked.len() >= 3 {
                let (_, c1x, c2x) = local_poly_at(&all_xs, t0_s, true).unwrap_or((p0.x, vx0, 0.0));
                let (_, c1y, c2y) = local_poly_at(&all_ys, t0_s, true).unwrap_or((p0.y, vy0, 0.0));
                notes.push(format!(
                    "Estimated initial velocity and constant acceleration from full-range quadratic fit: ax = {:.4} m/s², ay = {:.4} m/s².",
                    2.0 * c2x,
                    2.0 * c2y
                ));
                (c1x, c1y, 2.0 * c2x, 2.0 * c2y)
            } else {
                (vx0, vy0, 0.0, 0.0)
            };
            (
                "Constant Acceleration Model".into(),
                PhysicsModel::ConstantAcceleration {
                    mass_kg,
                    x0_m: p0.x,
                    y0_m: p0.y,
                    vx0_m_s: vx_use,
                    vy0_m_s: vy_use,
                    ax_m_s2: ax,
                    ay_m_s2: ay,
                },
            )
        }
        ModelType::Projectile => {
            // Use global quadratic fit for smooth v0 if 3+ marks exist, while keeping exact p0
            let (vx_use, vy_use) = if marked.len() >= 3 {
                let (_, vx_lin, _) =
                    local_poly_at(&all_xs, t0_s, false).unwrap_or((p0.x, vx0, 0.0));
                let (_, vy_quad, c2y) =
                    local_poly_at(&all_ys, t0_s, true).unwrap_or((p0.y, vy0, -0.5 * g_hint));
                notes.push(format!(
                    "Observed vertical quadratic fit ay = {:.4} m/s²; model initialized with g = {:.5} m/s².",
                    2.0 * c2y,
                    g_hint
                ));
                (vx_lin, vy_quad)
            } else {
                (vx0, vy0)
            };
            (
                "Projectile Model".into(),
                PhysicsModel::Projectile {
                    mass_kg,
                    x0_m: p0.x,
                    y0_m: p0.y,
                    vx0_m_s: vx_use,
                    vy0_m_s: vy_use,
                    gravity_m_s2: g_hint,
                    linear_drag_kg_s: 0.0,
                    quadratic_drag_kg_m: 0.0,
                    drag_medium: None,
                    wind_vx_m_s: 0.0,
                    wind_vy_m_s: 0.0,
                    ground_y_m: None,
                    restitution: 0.0,
                },
            )
        }
        ModelType::FreeFall => {
            let vy_use = if marked.len() >= 3 {
                let (_, vy_quad, c2y) =
                    local_poly_at(&all_ys, t0_s, true).unwrap_or((p0.y, vy0, -0.5 * g_hint));
                notes.push(format!(
                    "Observed vertical acceleration ay = {:.4} m/s²; model initialized with g = {:.5} m/s².",
                    2.0 * c2y,
                    g_hint
                ));
                vy_quad
            } else {
                vy0
            };
            (
                "Free Fall Model".into(),
                PhysicsModel::FreeFall {
                    mass_kg,
                    x0_m: p0.x,
                    y0_m: p0.y,
                    vy0_m_s: vy_use,
                    gravity_m_s2: g_hint,
                    linear_drag_kg_s: 0.0,
                    quadratic_drag_kg_m: 0.0,
                    drag_medium: None,
                    ground_y_m: None,
                    restitution: 0.0,
                },
            )
        }
        ModelType::InclinedPlane => {
            let theta = if let Some(ang) = hints.and_then(|h| h.incline_angle_rad) {
                ang
            } else if marked.len() >= 2 {
                let p_last = last_sample.kinematics.position_m.unwrap();
                let dx = p_last.x - p0.x;
                let dy = p_last.y - p0.y;
                if dx.hypot(dy) > 1e-9 {
                    let mut ang = dy.atan2(dx);
                    if ang > std::f64::consts::FRAC_PI_2 {
                        ang -= std::f64::consts::PI;
                    } else if ang < -std::f64::consts::FRAC_PI_2 {
                        ang += std::f64::consts::PI;
                    }
                    notes.push(format!(
                        "Estimated incline angle from trajectory endpoints: {:.2}°.",
                        ang.to_degrees()
                    ));
                    ang
                } else {
                    0.3
                }
            } else {
                0.3
            };
            let vs0 = vx0 * theta.cos() + vy0 * theta.sin();
            (
                "Inclined Plane Model".into(),
                PhysicsModel::InclinedPlane {
                    mass_kg,
                    incline_angle_rad: theta,
                    origin_x_m: p0.x,
                    origin_y_m: p0.y,
                    s0_m: 0.0,
                    vs0_m_s: vs0,
                    gravity_m_s2: g_hint,
                    mu_static: 0.0,
                    mu_kinetic: 0.0,
                    applied_force_n: 0.0,
                    min_s_m: None,
                    max_s_m: None,
                },
            )
        }
        ModelType::SpringMass => {
            // Determine dominant oscillation axis (x vs y) unless hinted
            let x_span = all_xs.iter().map(|v| v.1).fold(f64::NEG_INFINITY, f64::max)
                - all_xs.iter().map(|v| v.1).fold(f64::INFINITY, f64::min);
            let y_span = all_ys.iter().map(|v| v.1).fold(f64::NEG_INFINITY, f64::max)
                - all_ys.iter().map(|v| v.1).fold(f64::INFINITY, f64::min);
            let axis = hints
                .and_then(|h| h.spring_axis)
                .unwrap_or(if y_span >= x_span {
                    SpringAxis::Vertical1d
                } else {
                    SpringAxis::Horizontal1d
                });
            let target = match axis {
                SpringAxis::Horizontal1d => FitTarget::X,
                _ => FitTarget::Y,
            };
            let sin_fit = mechanics
                .curve_fit(CurveRequest {
                    target,
                    model: FitModel::Sinusoidal,
                    first,
                    last,
                    min_hz: None,
                    max_hz: None,
                })
                .ok();
            let (stiffness, eq_coord) = match sin_fit.map(|cf| cf.parameters) {
                Some(CurveParameters::Sinusoidal(sf)) => {
                    let k_est = mass_kg * sf.omega_rad_s * sf.omega_rad_s;
                    notes.push(format!(
                        "Estimated spring stiffness k = {:.4} N/m from sinusoidal fit (f = {:.4} Hz, R² = {:.4}).",
                        k_est, sf.frequency_hz, sf.r_squared
                    ));
                    (k_est.max(1e-6), sf.offset)
                }
                _ => {
                    let vals = if matches!(axis, SpringAxis::Horizontal1d) {
                        &all_xs
                    } else {
                        &all_ys
                    };
                    let mean = vals.iter().map(|v| v.1).sum::<f64>() / vals.len() as f64;
                    notes.push(
                        "Sinusoidal fit unavailable; initialized k = 10 N/m around mean position."
                            .into(),
                    );
                    (10.0, mean)
                }
            };
            let rest_length_m = hints.and_then(|h| h.rest_length_m).unwrap_or(0.0);
            let (anchor_x_m, anchor_y_m, gravity_m_s2) = match hints.and_then(|h| h.anchor_m) {
                Some(a) => (
                    a.x,
                    a.y,
                    if matches!(axis, SpringAxis::Horizontal1d) {
                        0.0
                    } else {
                        g_hint
                    },
                ),
                None => match axis {
                    SpringAxis::Horizontal1d => (eq_coord, p0.y, 0.0),
                    SpringAxis::Vertical1d => {
                        // Static equilibrium y_eq = anchor_y - rest_len - m*g/k => anchor_y = y_eq + rest_len + m*g/k
                        let ay = eq_coord + rest_length_m + (mass_kg * g_hint) / stiffness;
                        (p0.x, ay, g_hint)
                    }
                    _ => (p0.x, eq_coord, g_hint),
                },
            };
            (
                "Spring-Mass Model".into(),
                PhysicsModel::SpringMass {
                    mass_kg,
                    stiffness_n_m: stiffness,
                    damping_kg_s: 0.0,
                    rest_length_m,
                    anchor_x_m,
                    anchor_y_m,
                    axis,
                    x0_m: p0.x,
                    y0_m: p0.y,
                    vx0_m_s: vx0,
                    vy0_m_s: vy0,
                    gravity_m_s2,
                },
            )
        }
        ModelType::Pendulum => {
            let pts: Vec<Point> = marked
                .iter()
                .map(|s| s.kinematics.position_m.unwrap())
                .collect();
            let (pivot, length) = if let Some(piv) = hints.and_then(|h| h.pivot_m) {
                let len = (p0.x - piv.x).hypot(p0.y - piv.y).max(0.05);
                (piv, len)
            } else if let Some((cx, cy, r)) = fit_circle_kasa(&pts) {
                notes.push(format!(
                    "Estimated pivot ({cx:.4}, {cy:.4}) m and length L = {r:.4} m from circular arc fit."
                ));
                (pt(cx, cy), r)
            } else {
                notes.push("Using default pivot 1.0 m directly above first mark.".into());
                (pt(p0.x, p0.y + 1.0), 1.0)
            };
            let dx = p0.x - pivot.x;
            let dy = p0.y - pivot.y;
            // theta = 0 is straight down: (sin theta, -cos theta) = (dx, dy) / L
            let theta0 = dx.atan2(-dy);
            // Tangent unit vector for +theta is (cos theta, sin theta)
            let omega0 = (vx0 * theta0.cos() + vy0 * theta0.sin()) / length;
            (
                "Pendulum Model".into(),
                PhysicsModel::Pendulum {
                    mass_kg,
                    length_m: length,
                    gravity_m_s2: g_hint,
                    damping_n_m_s: 0.0,
                    pivot_x_m: pivot.x,
                    pivot_y_m: pivot.y,
                    theta0_rad: theta0,
                    omega0_rad_s: omega0,
                    small_angle_approximation: false,
                },
            )
        }
        ModelType::UniformCircularMotion => {
            let pts: Vec<Point> = marked
                .iter()
                .map(|s| s.kinematics.position_m.unwrap())
                .collect();
            let (cx, cy, r) = if let Some(piv) = hints.and_then(|h| h.pivot_m) {
                (piv.x, piv.y, (p0.x - piv.x).hypot(p0.y - piv.y).max(0.05))
            } else if let Some(fit) = fit_circle_kasa(&pts) {
                notes.push(format!(
                    "Fitted circle center ({:.4}, {:.4}) m and radius R = {:.4} m.",
                    fit.0, fit.1, fit.2
                ));
                fit
            } else {
                (0.0, 0.0, p0.x.hypot(p0.y).max(0.1))
            };
            let theta0 = (p0.y - cy).atan2(p0.x - cx);
            let omega = ((p0.x - cx) * vy0 - (p0.y - cy) * vx0) / (r * r);
            (
                "Uniform Circular Motion Model".into(),
                PhysicsModel::UniformCircularMotion {
                    mass_kg,
                    center_x_m: cx,
                    center_y_m: cy,
                    radius_m: r,
                    theta0_rad: theta0,
                    omega_rad_s: omega,
                },
            )
        }
        ModelType::Collision => {
            if tracks.len() >= 2 {
                let mut bodies = Vec::with_capacity(tracks.len());
                let mut used = std::collections::BTreeSet::new();
                for (idx, &tid) in tracks.iter().enumerate() {
                    let m_track = session.mechanics(&[tid])?;
                    let trk = session.track(tid)?;
                    let t_marked: Vec<_> = m_track
                        .samples
                        .iter()
                        .filter(|s| {
                            (first_sample.kinematics.frame..=last).contains(&s.kinematics.frame)
                                && s.kinematics.position_m.is_some()
                        })
                        .take(4)
                        .collect();
                    if t_marked.len() < 2 {
                        return Err(SimError::InsufficientData(format!(
                            "track {tid} needs two marks from the common starting frame onward"
                        )));
                    }
                    used.extend(t_marked.iter().map(|s| s.kinematics.frame));
                    let bp0 = t_marked[0].kinematics.position_m.unwrap();
                    let bxs: Vec<_> = t_marked
                        .iter()
                        .map(|s| (s.kinematics.t_s, s.kinematics.position_m.unwrap().x))
                        .collect();
                    let (_, bvx, _) = local_poly_at(&bxs, t0_s, false).unwrap_or((bp0.x, 0.0, 0.0));
                    bodies.push(CollisionBody {
                        id: format!("body_{}", idx + 1),
                        name: trk.name.clone(),
                        mass_kg: trk.mass_kg.unwrap_or(1.0),
                        radius_m: 0.02,
                        x0_m: bp0.x,
                        y0_m: bp0.y,
                        vx0_m_s: bvx,
                        vy0_m_s: 0.0,
                    });
                }
                source_frames_used = used.into_iter().collect();
                method = "common_start_linear_velocity_fit".into();
                notes.push("Assumed horizontal motion, 2 cm radii and elastic collisions. These parameters were not measured.".into());
                (
                    "Collision Model".into(),
                    PhysicsModel::Collision {
                        dimensions: CollisionDimensions::OneD,
                        bodies,
                        restitution: 1.0,
                        gravity_m_s2: 0.0,
                        bounds: None,
                    },
                )
            } else {
                notes.push(
                    "Select 2 tracks to derive both colliding bodies automatically; added a stationary 2nd target body.".into(),
                );
                (
                    "Collision Model".into(),
                    PhysicsModel::Collision {
                        dimensions: CollisionDimensions::OneD,
                        bodies: vec![
                            CollisionBody {
                                id: "body_1".into(),
                                name: "Body 1".into(),
                                mass_kg,
                                radius_m: 0.02,
                                x0_m: p0.x,
                                y0_m: p0.y,
                                vx0_m_s: vx0,
                                vy0_m_s: 0.0,
                            },
                            CollisionBody {
                                id: "body_2".into(),
                                name: "Body 2".into(),
                                mass_kg,
                                radius_m: 0.02,
                                x0_m: p0.x + 0.5,
                                y0_m: p0.y,
                                vx0_m_s: 0.0,
                                vy0_m_s: 0.0,
                            },
                        ],
                        restitution: 1.0,
                        gravity_m_s2: 0.0,
                        bounds: None,
                    },
                )
            }
        }
        ModelType::RollingWithoutSlipping => {
            let theta = hints.and_then(|h| h.incline_angle_rad).unwrap_or(0.3);
            let vs0 = vx0 * theta.cos() + vy0 * theta.sin();
            (
                "Rolling Without Slipping Model".into(),
                PhysicsModel::RollingWithoutSlipping {
                    mass_kg,
                    radius_m: 0.05,
                    shape_factor: 0.5,
                    incline_angle_rad: theta,
                    origin_x_m: p0.x,
                    origin_y_m: p0.y,
                    s0_m: 0.0,
                    vs0_m_s: vs0,
                    gravity_m_s2: g_hint,
                    mu_static: Some(0.5),
                },
            )
        }
        ModelType::CustomOde => (
            "Custom Mathematical Model".into(),
            PhysicsModel::CustomOde {
                mass_kg,
                x0_m: p0.x,
                y0_m: p0.y,
                vx0_m_s: vx0,
                vy0_m_s: vy0,
                expression_mode: CustomExpressionMode::Acceleration,
                ax_expr: "0".into(),
                ay_expr: format!("-{g_hint}"),
                potential_energy_expr: Some(format!("m * {g_hint} * y")),
                parameters: BTreeMap::new(),
            },
        ),
        other => {
            return Err(SimError::InvalidConfig(format!(
                "automatic initial condition derivation is not applicable to model type '{other:?}'; configure parameters directly"
            )));
        }
    };

    let config = SimulationConfig {
        id: None,
        name,
        model,
        time: TimeSpec::Explicit { t0_s, times_s },
        solver: SolverConfig::default(),
        energy_reference_y_m: 0.0,
    };

    Ok(DerivedInitialConditions {
        config,
        t0_s,
        t_end_s,
        source_frames_used,
        method,
        mass_estimated,
        notes,
    })
}

fn compute_metric_stats(
    pairs: &[(f64, f64)], // (observed, predicted)
    unit: &str,
    uncertainty: Option<f64>,
) -> Option<MetricFitStats> {
    if pairs.is_empty() {
        return None;
    }
    let n = pairs.len() as f64;
    let mut sum_res = 0.0;
    let mut sum_abs = 0.0;
    let mut sse = 0.0;
    let mut max_abs = 0.0_f64;
    let mut obs_min = f64::INFINITY;
    let mut obs_max = f64::NEG_INFINITY;
    let mut obs_sum = 0.0;

    for &(obs, pred) in pairs {
        let res = obs - pred;
        sum_res += res;
        let a = res.abs();
        sum_abs += a;
        sse += res * res;
        max_abs = max_abs.max(a);
        obs_min = obs_min.min(obs);
        obs_max = obs_max.max(obs);
        obs_sum += obs;
    }

    let rms = (sse / n).sqrt();
    let mae = sum_abs / n;
    let bias = sum_res / n;
    let residual_std = if pairs.len() >= 2 {
        let var = pairs
            .iter()
            .map(|&(o, p)| ((o - p) - bias).powi(2))
            .sum::<f64>()
            / (n - 1.0);
        Some(var.sqrt())
    } else {
        None
    };

    let obs_mean = obs_sum / n;
    let sst: f64 = pairs.iter().map(|&(o, _)| (o - obs_mean).powi(2)).sum();
    // R² is unhelpful for a flat prediction (e.g. constant g). Keep negative
    // scores for genuinely varying predictions, even when residuals are large.
    let p0 = pairs[0].1;
    let varies = pairs
        .iter()
        .any(|&(_, p)| (p - p0).abs() > 1e-12 * p.abs().max(p0.abs()).max(1.0));
    let r_squared = if varies && sst > 1e-24 && sst.is_finite() {
        Some(1.0 - sse / sst)
    } else {
        None
    };

    let obs_range = obs_max - obs_min;
    let normalized_rms = if obs_range > 1e-12 {
        Some(rms / obs_range)
    } else {
        None
    };

    let (chi_squared, reduced_chi_squared) = match uncertainty {
        Some(sigma) if sigma.is_finite() && sigma > 0.0 => {
            let chi2 = sse / (sigma * sigma);
            let red = if pairs.len() > 1 {
                Some(chi2 / (n - 1.0))
            } else {
                Some(chi2)
            };
            (Some(chi2), red)
        }
        _ => (None, None),
    };

    Some(MetricFitStats {
        count: pairs.len(),
        unit: unit.to_string(),
        rms,
        mae,
        max_abs_error: max_abs,
        bias,
        residual_std,
        r_squared,
        normalized_rms,
        chi_squared,
        reduced_chi_squared,
    })
}

fn compute_2d_distance_stats(errors: &[f64], uncertainty: Option<f64>) -> Option<MetricFitStats> {
    if errors.is_empty() {
        return None;
    }
    let n = errors.len() as f64;
    let sum: f64 = errors.iter().sum();
    let sse: f64 = errors.iter().map(|e| e * e).sum();
    let max_abs = errors.iter().copied().fold(0.0_f64, f64::max);
    let rms = (sse / n).sqrt();
    let mae = sum / n;
    let residual_std = if errors.len() >= 2 {
        let var = errors.iter().map(|e| (e - mae).powi(2)).sum::<f64>() / (n - 1.0);
        Some(var.sqrt())
    } else {
        None
    };
    let (chi_squared, reduced_chi_squared) = match uncertainty {
        Some(sigma) if sigma.is_finite() && sigma > 0.0 => {
            let chi2 = sse / (sigma * sigma);
            (Some(chi2), Some(chi2 / n))
        }
        _ => (None, None),
    };
    Some(MetricFitStats {
        count: errors.len(),
        unit: "m".into(),
        rms,
        mae,
        max_abs_error: max_abs,
        bias: mae,
        residual_std,
        r_squared: None,
        normalized_rms: None,
        chi_squared,
        reduced_chi_squared,
    })
}

/// Evaluate a theoretical model at the exact physical timestamps of an experimental
/// `Mechanics` series in `first..=last`, project overlay pixel coordinates, and compute
/// residuals and goodness-of-fit statistics.
#[allow(clippy::too_many_arguments)]
pub fn compare_experiment(
    mechanics: &Mechanics,
    calibration: Option<Calibration>,
    media_size: Option<(u32, u32)>,
    first: usize,
    last: usize,
    config: &SimulationConfig,
    options: Option<&ComparisonOptions>,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<ExperimentComparison, SimError> {
    if first > last {
        return Err(SimError::InvalidConfig(
            "first frame must be less than or equal to last frame".into(),
        ));
    }
    if matches!(config.model, PhysicsModel::Circuit { .. }) {
        return Err(SimError::InvalidConfig(
            "circuit models do not produce spatial trajectories for video experiment comparison"
                .into(),
        ));
    }

    let opts = options.cloned().unwrap_or_default();
    if let Some(u) = opts.position_uncertainty_m
        && (!u.is_finite() || u <= 0.0)
    {
        return Err(SimError::InvalidConfig(
            "position_uncertainty_m must be finite and strictly positive".into(),
        ));
    }
    if let Some(u) = opts.velocity_uncertainty_m_s
        && (!u.is_finite() || u <= 0.0)
    {
        return Err(SimError::InvalidConfig(
            "velocity_uncertainty_m_s must be finite and strictly positive".into(),
        ));
    }

    // Angles must refer to the same pivot and zero direction on both sides.
    // A mark on the center of a rolling object only measures translation.
    let polar =
        match config.model {
            PhysicsModel::Pendulum {
                pivot_x_m,
                pivot_y_m,
                ..
            } => Some(mechanics.samples_with_polar_origin(
                pt(pivot_x_m, pivot_y_m),
                -std::f64::consts::FRAC_PI_2,
            )?),
            PhysicsModel::UniformCircularMotion {
                center_x_m,
                center_y_m,
                ..
            }
            | PhysicsModel::RotationalDynamics {
                center_x_m,
                center_y_m,
                ..
            } => Some(mechanics.samples_with_polar_origin(pt(center_x_m, center_y_m), 0.)?),
            _ => None,
        };
    let rolling = matches!(config.model, PhysicsModel::RollingWithoutSlipping { .. });
    let range_samples: Vec<_> = polar
        .as_deref()
        .unwrap_or(&mechanics.samples)
        .iter()
        .filter(|s| (first..=last).contains(&s.kinematics.frame))
        .collect();
    if range_samples.is_empty() {
        return Err(SimError::InsufficientData(format!(
            "no clip samples found in frame range {first}..={last}"
        )));
    }

    // Use exact physical timestamps from the engine (already iPhone slow-motion corrected!)
    let t0_s = config.time.t0_s();
    let exp_times: Vec<f64> = range_samples.iter().map(|s| s.kinematics.t_s).collect();

    let mut eval_config = config.clone();
    eval_config.time = TimeSpec::Explicit {
        t0_s,
        times_s: exp_times.clone(),
    };
    let simulation = run_simulation_cancellable(&eval_config, is_cancelled)?;

    // Determine which body (or "com") is being compared
    let requested_body_id = opts.body_id.as_deref();
    let (compared_body_id, pred_samples): (String, Vec<BodySample>) = if requested_body_id
        == Some("com")
    {
        let synthetic: Vec<BodySample> = simulation
            .system
            .iter()
            .map(|sys| {
                let mass: f64 = simulation.bodies.iter().map(|b| b.mass_kg).sum();
                let mut sample = BodySample::planar(
                    sys.t_s,
                    mass,
                    sys.com_position_m,
                    sys.com_velocity_m_s,
                    sys.com_acceleration_m_s2,
                    pt(
                        mass * sys.com_acceleration_m_s2.x,
                        mass * sys.com_acceleration_m_s2.y,
                    ),
                    sys.potential_j,
                );
                // Mechanics sums individual kinetic energies. The energy of a
                // point moving at v_cm loses all motion relative to the center.
                sample.kinetic_j = sys.kinetic_j;
                sample.total_energy_j = sys.kinetic_j + sys.potential_j;
                sample
            })
            .collect();
        ("com".into(), synthetic)
    } else if let Some(bid) = requested_body_id {
        let b = simulation
            .bodies
            .iter()
            .find(|b| b.id == bid)
            .ok_or_else(|| SimError::InvalidConfig(format!("unknown simulated body_id '{bid}'")))?;
        (b.id.clone(), b.samples.clone())
    } else {
        let b = simulation.bodies.first().ok_or_else(|| {
            SimError::InvalidConfig("simulation produced no bodies to compare".into())
        })?;
        (b.id.clone(), b.samples.clone())
    };

    // Build per-frame comparison samples & accumulate metric pairs
    let mut comp_samples = Vec::with_capacity(range_samples.len());
    let mut x_pairs = Vec::new();
    let mut y_pairs = Vec::new();
    let mut pos_errs = Vec::new();
    let mut vx_pairs = Vec::new();
    let mut vy_pairs = Vec::new();
    let mut ax_pairs = Vec::new();
    let mut ay_pairs = Vec::new();
    let mut ke_pairs = Vec::new();
    let mut ang_pairs = Vec::new();
    let mut omega_pairs = Vec::new();

    for (obs, pred) in range_samples.iter().zip(&pred_samples) {
        let k = obs.kinematics;
        let res_pos = k
            .position_m
            .map(|o| pt(o.x - pred.position_m.x, o.y - pred.position_m.y));
        let pos_err = res_pos.map(|d| d.x.hypot(d.y));
        if let Some(o) = k.position_m {
            x_pairs.push((o.x, pred.position_m.x));
            y_pairs.push((o.y, pred.position_m.y));
            pos_errs.push(pos_err.unwrap());
        }

        let res_vel = k
            .velocity_m_s
            .map(|o| pt(o.x - pred.velocity_m_s.x, o.y - pred.velocity_m_s.y));
        if let Some(o) = k.velocity_m_s {
            vx_pairs.push((o.x, pred.velocity_m_s.x));
            vy_pairs.push((o.y, pred.velocity_m_s.y));
        }

        let res_acc = k.acceleration_m_s2.map(|o| {
            pt(
                o.x - pred.acceleration_m_s2.x,
                o.y - pred.acceleration_m_s2.y,
            )
        });
        if let Some(o) = k.acceleration_m_s2 {
            ax_pairs.push((o.x, pred.acceleration_m_s2.x));
            ay_pairs.push((o.y, pred.acceleration_m_s2.y));
        }

        // The rolling model's total includes spin energy, which cannot be
        // measured from a single center mark without assuming the model.
        let measured_ke = if rolling { None } else { obs.kinetic_j };
        let res_ke = measured_ke.map(|o| o - pred.kinetic_j);
        if let Some(o) = measured_ke {
            ke_pairs.push((o, pred.kinetic_j));
        }

        let angle = if rolling { None } else { obs.angle_rad };
        let omega = if rolling { None } else { obs.omega_rad_s };
        let res_ang = angle.zip(pred.angle_rad).map(|(o, p)| o - p);
        if let (Some(o), Some(p)) = (angle, pred.angle_rad) {
            ang_pairs.push((o, p));
        }

        let res_omega = omega.zip(pred.omega_rad_s).map(|(o, p)| o - p);
        if let (Some(o), Some(p)) = (omega, pred.omega_rad_s) {
            omega_pairs.push((o, p));
        }

        comp_samples.push(ComparisonSample {
            frame: k.frame,
            t_s: k.t_s,
            observed_position_m: k.position_m,
            predicted_position_m: pred.position_m,
            residual_position_m: res_pos,
            position_error_m: pos_err,
            observed_velocity_m_s: k.velocity_m_s,
            predicted_velocity_m_s: pred.velocity_m_s,
            residual_velocity_m_s: res_vel,
            observed_acceleration_m_s2: k.acceleration_m_s2,
            predicted_acceleration_m_s2: pred.acceleration_m_s2,
            residual_acceleration_m_s2: res_acc,
            observed_kinetic_j: measured_ke,
            predicted_kinetic_j: pred.kinetic_j,
            residual_kinetic_j: res_ke,
            observed_angle_rad: angle,
            predicted_angle_rad: pred.angle_rad,
            residual_angle_rad: res_ang,
            observed_omega_rad_s: omega,
            predicted_omega_rad_s: pred.omega_rad_s,
            residual_omega_rad_s: res_omega,
        });
    }

    // Project video overlay pixels for all simulated bodies at each frame
    let mut overlay_pixels = Vec::with_capacity(range_samples.len() * simulation.bodies.len());
    for body in &simulation.bodies {
        for (obs, s) in range_samples.iter().zip(&body.samples) {
            let pixel = match calibration {
                Some(ref cal) => Some(world_to_pixel(s.position_m, cal)?),
                None => None,
            };
            let in_bounds = match (pixel, media_size) {
                (Some(p), Some((w, h))) => {
                    p.x >= 0.0 && p.x < f64::from(w) && p.y >= 0.0 && p.y < f64::from(h)
                }
                (Some(_), None) => true,
                _ => false,
            };
            overlay_pixels.push(OverlayPoint {
                frame: obs.kinematics.frame,
                t_s: s.t_s,
                body_id: body.id.clone(),
                world_m: s.position_m,
                pixel,
                in_bounds,
            });
        }
    }

    // Optional dense trajectory for smooth graphs & video polylines
    let (dense_simulation, dense_overlay_pixels) = if let Some(count) = opts.dense_sample_count {
        if !(2..=20_000).contains(&count) {
            return Err(SimError::InvalidConfig(
                "dense_sample_count must be between 2 and 20,000".into(),
            ));
        }
        let t_start = *exp_times.first().unwrap();
        let t_end = *exp_times.last().unwrap();
        let dense_times: Vec<f64> = if (t_end - t_start).abs() <= 1e-15 {
            vec![t_start]
        } else {
            (0..count)
                .map(|i| t_start + (t_end - t_start) * (i as f64) / ((count - 1) as f64))
                .collect()
        };
        let mut dense_cfg = config.clone();
        dense_cfg.time = TimeSpec::Explicit {
            t0_s,
            times_s: dense_times,
        };
        let dense_res = run_simulation_cancellable(&dense_cfg, is_cancelled)?;
        let dense_px = if let Some(ref cal) = calibration {
            let target_pts: Vec<Point> = if compared_body_id == "com" {
                dense_res.system.iter().map(|s| s.com_position_m).collect()
            } else {
                dense_res
                    .bodies
                    .iter()
                    .find(|b| b.id == compared_body_id)
                    .map(|b| b.samples.iter().map(|s| s.position_m).collect())
                    .unwrap_or_default()
            };
            let mut px = Vec::with_capacity(target_pts.len());
            for w in target_pts {
                px.push(world_to_pixel(w, cal)?);
            }
            Some(px)
        } else {
            None
        };
        (Some(dense_res), dense_px)
    } else {
        (None, None)
    };

    let stats = ComparisonStats {
        x: compute_metric_stats(&x_pairs, "m", opts.position_uncertainty_m),
        y: compute_metric_stats(&y_pairs, "m", opts.position_uncertainty_m),
        position_2d: compute_2d_distance_stats(&pos_errs, opts.position_uncertainty_m),
        vx: compute_metric_stats(&vx_pairs, "m/s", opts.velocity_uncertainty_m_s),
        vy: compute_metric_stats(&vy_pairs, "m/s", opts.velocity_uncertainty_m_s),
        ax: compute_metric_stats(&ax_pairs, "m/s²", None),
        ay: compute_metric_stats(&ay_pairs, "m/s²", None),
        kinetic_j: compute_metric_stats(&ke_pairs, "J", None),
        angle_rad: compute_metric_stats(&ang_pairs, "rad", None),
        omega_rad_s: compute_metric_stats(&omega_pairs, "rad/s", None),
    };

    Ok(ExperimentComparison {
        tracks: mechanics.tracks.clone(),
        first_frame: first,
        last_frame: last,
        compared_body_id,
        simulation,
        dense_simulation,
        samples: comp_samples,
        overlay_pixels,
        dense_overlay_pixels,
        stats,
    })
}
