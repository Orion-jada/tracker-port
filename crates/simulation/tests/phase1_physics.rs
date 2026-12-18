use std::f64::consts::{FRAC_PI_4, FRAC_PI_6, PI, TAU};
use tracker_simulation::*;

fn cfg(name: &str, model: PhysicsModel, time: TimeSpec, solver: SolverConfig) -> SimulationConfig {
    SimulationConfig {
        id: None,
        name: name.into(),
        model,
        time,
        solver,
        energy_reference_y_m: 0.0,
    }
}

#[test]
fn constant_velocity_and_acceleration_analytical_and_numerical() {
    let model = PhysicsModel::ConstantAcceleration {
        mass_kg: 2.0,
        x0_m: 1.0,
        y0_m: 3.0,
        vx0_m_s: 4.0,
        vy0_m_s: -2.0,
        ax_m_s2: 1.5,
        ay_m_s2: -9.81,
    };
    let time = TimeSpec::Explicit {
        t0_s: 0.5,
        times_s: vec![0.0, 0.5, 0.75, 1.2, 2.5],
    };
    let ana = run_simulation(&cfg(
        "CA",
        model.clone(),
        time.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(ana.diagnostics.analytical);
    assert!(ana.diagnostics.conservation.max_energy_drift_j < 1e-12);

    let num = run_simulation(&cfg(
        "CA-RK4",
        model,
        time,
        SolverConfig {
            method: SolverMethod::Rk4,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(!num.diagnostics.analytical);
    for (a, b) in ana.bodies[0].samples.iter().zip(&num.bodies[0].samples) {
        assert!((a.position_m.x - b.position_m.x).abs() < 1e-10);
        assert!((a.position_m.y - b.position_m.y).abs() < 1e-10);
        assert!((a.velocity_m_s.x - b.velocity_m_s.x).abs() < 1e-10);
        assert!((a.velocity_m_s.y - b.velocity_m_s.y).abs() < 1e-10);
    }

    // Constant velocity conserves energy, momentum, and angular momentum
    let cv = run_simulation(&cfg(
        "CV",
        PhysicsModel::ConstantAcceleration {
            mass_kg: 1.5,
            x0_m: 2.0,
            y0_m: 1.0,
            vx0_m_s: 3.0,
            vy0_m_s: -1.0,
            ax_m_s2: 0.0,
            ay_m_s2: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 5.0,
            sample_dt_s: 0.5,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(cv.diagnostics.conservation.momentum_expected_conserved);
    assert!(cv.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);
    assert!(
        cv.diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-13
    );
}

#[test]
fn projectile_ideal_linear_drag_quadratic_drag_and_bounce() {
    // 1. Ideal projectile range & energy conservation
    let v0 = 20.0;
    let g = 9.81;
    let ideal = run_simulation(&cfg(
        "Ideal Projectile",
        PhysicsModel::Projectile {
            mass_kg: 0.5,
            x0_m: 0.0,
            y0_m: 0.0,
            vx0_m_s: v0 * FRAC_PI_4.cos(),
            vy0_m_s: v0 * FRAC_PI_4.sin(),
            gravity_m_s2: g,
            linear_drag_kg_s: 0.0,
            quadratic_drag_kg_m: 0.0,
            drag_medium: None,
            wind_vx_m_s: 0.0,
            wind_vy_m_s: 0.0,
            ground_y_m: None,
            restitution: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 3.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(ideal.diagnostics.analytical);
    let expected_range = v0 * v0 / g;
    assert!((ideal.diagnostics.derived_metrics["range_at_y0_m"] - expected_range).abs() < 1e-10);
    assert!(ideal.diagnostics.conservation.max_energy_drift_j < 1e-12);

    // 2. Linear drag: analytical matches RK4 to high precision
    let lin_model = PhysicsModel::Projectile {
        mass_kg: 0.2,
        x0_m: 0.0,
        y0_m: 2.0,
        vx0_m_s: 12.0,
        vy0_m_s: 10.0,
        gravity_m_s2: 9.81,
        linear_drag_kg_s: 0.15,
        quadratic_drag_kg_m: 0.0,
        drag_medium: None,
        wind_vx_m_s: -1.0,
        wind_vy_m_s: 0.0,
        ground_y_m: None,
        restitution: 0.0,
    };
    let tspec = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 2.0,
        sample_dt_s: 0.1,
    };
    let lin_ana = run_simulation(&cfg(
        "LinAna",
        lin_model.clone(),
        tspec.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let lin_rk4 = run_simulation(&cfg(
        "LinRK4",
        lin_model,
        tspec,
        SolverConfig {
            method: SolverMethod::Rk4,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(lin_ana.diagnostics.analytical);
    for (a, b) in lin_ana.bodies[0]
        .samples
        .iter()
        .zip(&lin_rk4.bodies[0].samples)
    {
        assert!((a.position_m.x - b.position_m.x).abs() < 1e-10);
        assert!((a.position_m.y - b.position_m.y).abs() < 1e-10);
    }

    // 3. Free fall with pure quadratic drag: exact analytical vs RK45!
    let ff_model = PhysicsModel::FreeFall {
        mass_kg: 0.5,
        x0_m: 0.0,
        y0_m: 100.0,
        vy0_m_s: 5.0, // tossed upward, passes apex, approaches terminal velocity
        gravity_m_s2: 9.81,
        linear_drag_kg_s: 0.0,
        quadratic_drag_kg_m: 0.02,
        drag_medium: None,
        ground_y_m: None,
        restitution: 0.0,
    };
    let ff_time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 6.0,
        sample_dt_s: 0.25,
    };
    let ff_ana = run_simulation(&cfg(
        "FFAna",
        ff_model.clone(),
        ff_time.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let ff_rk45 = run_simulation(&cfg(
        "FFRK45",
        ff_model,
        ff_time,
        SolverConfig {
            method: SolverMethod::AdaptiveRk45,
            rtol: Some(1e-10),
            atol: Some(1e-12),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(ff_ana.diagnostics.analytical);
    for (a, b) in ff_ana.bodies[0]
        .samples
        .iter()
        .zip(&ff_rk45.bodies[0].samples)
    {
        assert!((a.position_m.y - b.position_m.y).abs() < 1e-7);
        assert!((a.velocity_m_s.y - b.velocity_m_s.y).abs() < 1e-7);
    }
    // Approaches terminal speed vt = sqrt(m*g/c) = sqrt(0.5*9.81/0.02) = 15.66046 m/s
    let vt = (0.5 * 9.81 / 0.02_f64).sqrt();
    let v_end = ff_ana.bodies[0].samples.last().unwrap().velocity_m_s.y;
    assert!((v_end + vt).abs() < 0.05);

    // 4. Projectile with ground bounce (restitution = 0.65)
    let bounce = run_simulation(&cfg(
        "Bouncing Ball",
        PhysicsModel::Projectile {
            mass_kg: 0.25,
            x0_m: 0.0,
            y0_m: 1.0,
            vx0_m_s: 2.0,
            vy0_m_s: 0.0,
            gravity_m_s2: 9.81,
            linear_drag_kg_s: 0.0,
            quadratic_drag_kg_m: 0.0,
            drag_medium: None,
            wind_vx_m_s: 0.0,
            wind_vy_m_s: 0.0,
            ground_y_m: Some(0.0),
            restitution: 0.65,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.5,
            sample_dt_s: 0.05,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(!bounce.diagnostics.events.is_empty());
    assert_eq!(bounce.diagnostics.events[0].kind, "bounce");
    // Exact impact time for y0 = 1.0, vy0 = 0 is sqrt(2/9.81) = 0.4515236 s
    let expected_hit = (2.0 / 9.81_f64).sqrt();
    assert!((bounce.diagnostics.events[0].t_s - expected_hit).abs() < 1e-7);
    assert!(
        bounce.bodies[0]
            .samples
            .iter()
            .all(|s| s.position_m.y >= -1e-9)
    );
}

#[test]
fn inclined_plane_static_lock_and_sliding_energy_accounting() {
    // Case 1: Block starts at rest on 30° ramp with mu_s = 0.7 > tan(30°)=0.577 => stays locked!
    let locked = run_simulation(&cfg(
        "Static Lock",
        PhysicsModel::InclinedPlane {
            mass_kg: 2.0,
            incline_angle_rad: FRAC_PI_6,
            origin_x_m: 0.0,
            origin_y_m: 0.0,
            s0_m: 1.0,
            vs0_m_s: 0.0,
            gravity_m_s2: 9.81,
            mu_static: 0.7,
            mu_kinetic: 0.5,
            applied_force_n: 0.0,
            min_s_m: None,
            max_s_m: None,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 2.0,
            sample_dt_s: 0.2,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    for s in &locked.bodies[0].samples {
        assert!((s.incline_s_m.unwrap() - 1.0).abs() < 1e-12);
        assert!(s.incline_v_m_s.unwrap().abs() < 1e-12);
        assert_eq!(s.friction_state, Some(FrictionState::Static));
        assert_eq!(s.forces.len(), 3);
        assert_eq!(s.forces[0].kind, ForceKind::Gravity);
        assert_eq!(s.forces[1].kind, ForceKind::Normal);
        assert_eq!(s.forces[2].kind, ForceKind::StaticFriction);
        assert_eq!(s.forces[2].application, Application::Contact);
        assert!(s.forces.iter().map(|f| f.force_n.x).sum::<f64>().abs() < 1e-12);
        assert!(s.forces.iter().map(|f| f.force_n.y).sum::<f64>().abs() < 1e-12);
    }

    // Case 2: Block launched UP a 30° ramp with mu_s = 0.7, mu_k = 0.3 -> slows, stops, and STAYS LOCKED!
    let stick = run_simulation(&cfg(
        "Launch Up and Stick",
        PhysicsModel::InclinedPlane {
            mass_kg: 1.0,
            incline_angle_rad: FRAC_PI_6,
            origin_x_m: 0.0,
            origin_y_m: 0.0,
            s0_m: 0.0,
            vs0_m_s: 5.0,
            gravity_m_s2: 9.81,
            mu_static: 0.7,
            mu_kinetic: 0.3,
            applied_force_n: 0.0,
            min_s_m: None,
            max_s_m: None,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 2.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    let a_up = -9.81 * (FRAC_PI_6.sin() + 0.3 * FRAC_PI_6.cos());
    let t_stop = -5.0 / a_up;
    let s_stop = -25.0 / (2.0 * a_up);
    assert_eq!(stick.diagnostics.events.len(), 1);
    assert_eq!(stick.diagnostics.events[0].kind, "static_lock");
    assert!((stick.diagnostics.events[0].t_s - t_stop).abs() < 1e-12);
    let last = stick.bodies[0].samples.last().unwrap();
    let initial = &stick.bodies[0].samples[0];
    assert_eq!(initial.forces[2].kind, ForceKind::KineticFriction);
    assert!(initial.forces[2].force_n.x < 0.);
    assert_eq!(last.forces[2].kind, ForceKind::StaticFriction);
    assert!(last.forces[2].force_n.x > 0.);
    assert!((last.incline_s_m.unwrap() - s_stop).abs() < 1e-12);
    assert_eq!(last.friction_state, Some(FrictionState::Static));
    // Energy accounting: E_initial == E_final + E_dissipated!
    let sys0 = stick.system.first().unwrap();
    let sys_end = stick.system.last().unwrap();
    assert!(
        (sys_end.total_energy_j + sys_end.dissipated_energy_j - sys0.total_energy_j).abs() < 1e-12
    );
}

#[test]
fn all_catalog_presets_run_and_components_add_to_the_net_force() {
    for preset in catalog().presets {
        let result =
            run_simulation(&preset.config).unwrap_or_else(|e| panic!("{}: {e}", preset.id));
        for s in result
            .bodies
            .iter()
            .flat_map(|b| &b.samples)
            .filter(|s| !s.forces.is_empty())
        {
            let x = s.forces.iter().map(|f| f.force_n.x).sum::<f64>();
            let y = s.forces.iter().map(|f| f.force_n.y).sum::<f64>();
            let scale = s
                .forces
                .iter()
                .map(|f| f.force_n.x.hypot(f.force_n.y))
                .sum::<f64>()
                .max(1.);
            assert!(
                (x - s.force_n.x).hypot(y - s.force_n.y) < 1e-10 * scale,
                "{} at {} s",
                preset.id,
                s.t_s
            );
        }
    }
}

#[test]
fn spring_mass_1d_and_2d_accuracy_and_energy_conservation() {
    // Vertical hanging spring matching Tutorial Green Spring-Mass: f = 1.25 Hz, m = 0.15 kg
    let f_hz = 1.25;
    let m = 0.15;
    let k = m * (TAU * f_hz).powi(2);
    let res = run_simulation(&cfg(
        "Vertical Spring",
        PhysicsModel::SpringMass {
            mass_kg: m,
            stiffness_n_m: k,
            damping_kg_s: 0.0,
            rest_length_m: 0.5,
            anchor_x_m: 3.8,
            anchor_y_m: 2.0,
            axis: SpringAxis::Vertical1d,
            x0_m: 3.8,
            y0_m: 2.0 - 0.5 - m * 9.81 / k + 0.45,
            vx0_m_s: 0.0,
            vy0_m_s: 0.0,
            gravity_m_s2: 9.81,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 2.4,
            sample_dt_s: 0.02,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(res.diagnostics.analytical);
    assert!((res.diagnostics.derived_metrics["natural_frequency_hz"] - 1.25).abs() < 1e-12);
    assert!(res.diagnostics.conservation.max_energy_drift_j < 1e-12);
    // Perpendicular x coordinate preserved exactly
    assert!(
        res.bodies[0]
            .samples
            .iter()
            .all(|s| (s.position_m.x - 3.8).abs() < 1e-12)
    );

    // 2D elastic pendulum using Velocity Verlet conserves total energy
    let sp2d = run_simulation(&cfg(
        "2D Spring",
        PhysicsModel::SpringMass {
            mass_kg: 1.0,
            stiffness_n_m: 25.0,
            damping_kg_s: 0.0,
            rest_length_m: 1.0,
            anchor_x_m: 0.0,
            anchor_y_m: 0.0,
            axis: SpringAxis::Planar2d,
            x0_m: 1.2,
            y0_m: -0.3,
            vx0_m_s: 0.0,
            vy0_m_s: 1.5,
            gravity_m_s2: 9.81,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 5.0,
            sample_dt_s: 0.05,
        },
        SolverConfig {
            method: SolverMethod::VelocityVerlet,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(sp2d.diagnostics.solver_used, SolverMethod::VelocityVerlet);
    assert!(sp2d.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-4);
}

#[test]
fn pendulum_nonlinear_period_and_small_angle_comparison() {
    // Large angle 90° (pi/2) undamped pendulum: exact period via AGM is ~1.18034 * T0
    let l = 1.0_f64;
    let g = 9.81_f64;
    let t0_small = TAU * (l / g).sqrt();
    let nl = run_simulation(&cfg(
        "Nonlinear Pendulum",
        PhysicsModel::Pendulum {
            mass_kg: 1.0,
            length_m: l,
            gravity_m_s2: g,
            damping_n_m_s: 0.0,
            pivot_x_m: 0.0,
            pivot_y_m: 1.0,
            theta0_rad: PI / 2.0,
            omega0_rad_s: 0.0,
            small_angle_approximation: false,
        },
        TimeSpec::Explicit {
            t0_s: 0.0,
            times_s: vec![0.0, t0_small * 1.180340599016096],
        },
        SolverConfig {
            method: SolverMethod::AdaptiveRk45,
            rtol: Some(1e-11),
            atol: Some(1e-12),
            ..Default::default()
        },
    ))
    .unwrap();
    let t_exact = nl.diagnostics.derived_metrics["exact_nonlinear_period_s"];
    assert!((t_exact / t0_small - 1.180340599016096).abs() < 1e-11);
    // After exactly one nonlinear period, theta returns to pi/2 and omega returns to 0!
    let end = nl.bodies[0].samples.last().unwrap();
    assert!((end.angle_rad.unwrap() - PI / 2.0).abs() < 1e-7);
    assert!(end.omega_rad_s.unwrap().abs() < 1e-7);
    assert!(nl.diagnostics.conservation.max_energy_drift_j < 1e-8);

    // Small-angle mode emits warning when |theta0| > 20°
    let lin = run_simulation(&cfg(
        "Linear Pendulum",
        PhysicsModel::Pendulum {
            mass_kg: 1.0,
            length_m: l,
            gravity_m_s2: g,
            damping_n_m_s: 0.0,
            pivot_x_m: 0.0,
            pivot_y_m: 1.0,
            theta0_rad: PI / 2.0,
            omega0_rad_s: 0.0,
            small_angle_approximation: true,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 2.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(lin.diagnostics.analytical);
    assert!(
        lin.diagnostics
            .warnings
            .iter()
            .any(|w| w.code == "large_angle_linear_approx")
    );
}

#[test]
fn collisions_elastic_inelastic_and_2d_conservation_laws() {
    // 1. 1D elastic collision: m1 = 1 kg at 3 m/s hits m2 = 2 kg at 0 m/s
    // Analytical post-collision: v1' = (m1-m2)/(m1+m2)*v1 = -1 m/s, v2' = 2*m1/(m1+m2)*v1 = 2 m/s
    let elastic = run_simulation(&cfg(
        "1D Elastic",
        PhysicsModel::Collision {
            dimensions: CollisionDimensions::OneD,
            bodies: vec![
                CollisionBody {
                    id: "cart_1".into(),
                    name: "Cart 1".into(),
                    mass_kg: 1.0,
                    radius_m: 0.05,
                    x0_m: 0.0,
                    y0_m: 0.0,
                    vx0_m_s: 3.0,
                    vy0_m_s: 0.0,
                },
                CollisionBody {
                    id: "cart_2".into(),
                    name: "Cart 2".into(),
                    mass_kg: 2.0,
                    radius_m: 0.05,
                    x0_m: 1.0,
                    y0_m: 0.0,
                    vx0_m_s: 0.0,
                    vy0_m_s: 0.0,
                },
            ],
            restitution: 1.0,
            gravity_m_s2: 0.0,
            bounds: None,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert_eq!(elastic.diagnostics.derived_metrics["collision_count"], 1.0);
    assert!((elastic.bodies[0].samples.last().unwrap().velocity_m_s.x + 1.0).abs() < 1e-12);
    assert!((elastic.bodies[1].samples.last().unwrap().velocity_m_s.x - 2.0).abs() < 1e-12);
    assert!(elastic.diagnostics.conservation.max_energy_drift_j < 1e-13);
    assert!(elastic.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);

    // 2. 1D perfectly inelastic collision (e = 0): both carts move at v_cm = 1.0 m/s, ΔK = 3.0 J lost
    let inelastic = run_simulation(&cfg(
        "1D Inelastic",
        PhysicsModel::Collision {
            dimensions: CollisionDimensions::OneD,
            bodies: vec![
                CollisionBody {
                    id: "cart_1".into(),
                    name: "Cart 1".into(),
                    mass_kg: 1.0,
                    radius_m: 0.05,
                    x0_m: 0.0,
                    y0_m: 0.0,
                    vx0_m_s: 3.0,
                    vy0_m_s: 0.0,
                },
                CollisionBody {
                    id: "cart_2".into(),
                    name: "Cart 2".into(),
                    mass_kg: 2.0,
                    radius_m: 0.05,
                    x0_m: 1.0,
                    y0_m: 0.0,
                    vx0_m_s: 0.0,
                    vy0_m_s: 0.0,
                },
            ],
            restitution: 0.0,
            gravity_m_s2: 0.0,
            bounds: None,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!((inelastic.bodies[0].samples.last().unwrap().velocity_m_s.x - 1.0).abs() < 1e-12);
    assert!((inelastic.bodies[1].samples.last().unwrap().velocity_m_s.x - 1.0).abs() < 1e-12);
    assert!(
        (inelastic.diagnostics.derived_metrics["total_kinetic_energy_lost_j"] - 3.0).abs() < 1e-12
    );
    assert!(inelastic.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);

    // 3. 2D off-center elastic collision conserves E, px, py, and angular momentum Lz!
    let col2d = run_simulation(&cfg(
        "2D Oblique",
        PhysicsModel::Collision {
            dimensions: CollisionDimensions::TwoD,
            bodies: vec![
                CollisionBody {
                    id: "puck_1".into(),
                    name: "Puck 1".into(),
                    mass_kg: 1.0,
                    radius_m: 0.1,
                    x0_m: 0.0,
                    y0_m: 0.08,
                    vx0_m_s: 2.0,
                    vy0_m_s: 0.0,
                },
                CollisionBody {
                    id: "puck_2".into(),
                    name: "Puck 2".into(),
                    mass_kg: 1.0,
                    radius_m: 0.1,
                    x0_m: 1.0,
                    y0_m: 0.0,
                    vx0_m_s: 0.0,
                    vy0_m_s: 0.0,
                },
            ],
            restitution: 1.0,
            gravity_m_s2: 0.0,
            bounds: None,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert_eq!(col2d.diagnostics.derived_metrics["collision_count"], 1.0);
    assert!(col2d.diagnostics.conservation.max_energy_drift_j < 1e-13);
    assert!(col2d.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);
    assert!(
        col2d
            .diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-13
    );
    // Equal masses elastic 2D collision with stationary target => 90° scattering angle!
    let v1 = col2d.bodies[0].samples.last().unwrap().velocity_m_s;
    let v2 = col2d.bodies[1].samples.last().unwrap().velocity_m_s;
    assert!((v1.x * v2.x + v1.y * v2.y).abs() < 1e-12);
}

#[test]
fn uniform_circular_motion_exact_centripetal_and_angular_momentum() {
    let ucm = run_simulation(&cfg(
        "UCM",
        PhysicsModel::UniformCircularMotion {
            mass_kg: 0.5,
            center_x_m: 0.0,
            center_y_m: 0.0,
            radius_m: 2.0,
            theta0_rad: 0.0,
            omega_rad_s: 3.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: TAU / 3.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(ucm.diagnostics.analytical);
    assert!((ucm.diagnostics.derived_metrics["centripetal_force_n"] - 9.0).abs() < 1e-12);
    assert!(ucm.diagnostics.conservation.max_energy_drift_j < 1e-13);
    assert!(
        ucm.diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-13
    );
}

#[test]
fn invalid_configs_and_cancellation_are_rejected_cleanly() {
    let bad_mass = run_simulation(&cfg(
        "Bad",
        PhysicsModel::FreeFall {
            mass_kg: -1.0,
            x0_m: 0.0,
            y0_m: 1.0,
            vy0_m_s: 0.0,
            gravity_m_s2: 9.81,
            linear_drag_kg_s: 0.0,
            quadratic_drag_kg_m: 0.0,
            drag_medium: None,
            ground_y_m: None,
            restitution: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ));
    assert!(matches!(bad_mass, Err(SimError::InvalidConfig(_))));

    let cancelled = run_simulation_cancellable(
        &cfg(
            "Cancelled",
            PhysicsModel::Pendulum {
                mass_kg: 1.0,
                length_m: 1.0,
                gravity_m_s2: 9.81,
                damping_n_m_s: 0.0,
                pivot_x_m: 0.0,
                pivot_y_m: 0.0,
                theta0_rad: 1.0,
                omega0_rad_s: 0.0,
                small_angle_approximation: false,
            },
            TimeSpec::Uniform {
                t0_s: 0.0,
                t_end_s: 10.0,
                sample_dt_s: 0.1,
            },
            SolverConfig::default(),
        ),
        &|| true,
    );
    assert!(matches!(cancelled, Err(SimError::Cancelled)));
}
