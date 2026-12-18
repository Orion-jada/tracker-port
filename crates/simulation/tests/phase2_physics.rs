use std::collections::BTreeMap;
use std::f64::consts::{FRAC_PI_6, TAU};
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
fn coupled_springs_normal_modes_and_energy_conservation() {
    // Symmetric 2-mass coupled oscillator: m=1, k_wall=10, k_couple=5
    // Exact normal modes: w1 = sqrt(k/m) = sqrt(10), w2 = sqrt((k + 2*kc)/m) = sqrt(20)
    let m = 1.0_f64;
    let k = 10.0_f64;
    let kc = 5.0_f64;
    let w1 = (k / m).sqrt();
    let w2 = ((k + 2.0 * kc) / m).sqrt();

    // Excite pure symmetric mode: u1(0)=0.2, u2(0)=0.2 => oscillates strictly at w1!
    let res = run_simulation(&cfg(
        "Coupled Symmetric Mode",
        PhysicsModel::CoupledSprings {
            masses_kg: vec![m, m],
            stiffnesses_n_m: vec![k, kc, k],
            damping_kg_s: vec![],
            equilibrium_x_m: vec![0.0, 1.0],
            initial_displacements_m: vec![0.2, 0.2],
            initial_velocities_m_s: vec![0.0, 0.0],
            y_m: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 4.0,
            sample_dt_s: 0.1,
        },
        SolverConfig {
            method: SolverMethod::VelocityVerlet,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();

    assert!((res.diagnostics.derived_metrics["normal_mode_omega_1_rad_s"] - w1).abs() < 1e-12);
    assert!((res.diagnostics.derived_metrics["normal_mode_omega_2_rad_s"] - w2).abs() < 1e-12);
    assert!(res.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-5);
    for (s1, s2) in res.bodies[0].samples.iter().zip(&res.bodies[1].samples) {
        let expected_u = 0.2 * (w1 * s1.t_s).cos();
        assert!((s1.position_m.x - expected_u).abs() < 1e-4);
        assert!(((s2.position_m.x - 1.0) - expected_u).abs() < 1e-4);
    }

    // Free-end coupled system conserves total momentum
    let free = run_simulation(&cfg(
        "Free Coupled",
        PhysicsModel::CoupledSprings {
            masses_kg: vec![1.0, 2.0],
            stiffnesses_n_m: vec![0.0, 12.0, 0.0],
            damping_kg_s: vec![],
            equilibrium_x_m: vec![0.0, 1.0],
            initial_displacements_m: vec![-0.3, 0.1],
            initial_velocities_m_s: vec![1.0, 0.5],
            y_m: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 3.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(free.diagnostics.conservation.momentum_expected_conserved);
    assert!(free.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-12);
}

#[test]
fn driven_oscillator_analytical_matches_rk4_and_resonance_metrics() {
    let model = PhysicsModel::DrivenOscillator {
        mass_kg: 1.0,
        stiffness_n_m: 16.0, // w0 = 4 rad/s
        damping_kg_s: 0.8,   // zeta = 0.1, Q = 5
        drive_amplitude_n: 2.0,
        drive_omega_rad_s: 3.5,
        drive_phase_rad: 0.25,
        equilibrium_x_m: 0.0,
        x0_m: 0.5,
        vx0_m_s: -0.3,
        y_m: 0.0,
    };
    let time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 5.0,
        sample_dt_s: 0.1,
    };
    let ana = run_simulation(&cfg(
        "Driven Ana",
        model.clone(),
        time.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let rk4 = run_simulation(&cfg(
        "Driven RK4",
        model,
        time,
        SolverConfig {
            method: SolverMethod::Rk4,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(ana.diagnostics.analytical);
    assert!((ana.diagnostics.derived_metrics["quality_factor"] - 5.0).abs() < 1e-12);
    for (a, b) in ana.bodies[0].samples.iter().zip(&rk4.bodies[0].samples) {
        assert!((a.position_m.x - b.position_m.x).abs() < 1e-9);
        assert!((a.velocity_m_s.x - b.velocity_m_s.x).abs() < 1e-9);
    }

    // Undamped exact resonance triggers warning and linear envelope growth
    let res = run_simulation(&cfg(
        "Undamped Resonance",
        PhysicsModel::DrivenOscillator {
            mass_kg: 1.0,
            stiffness_n_m: 9.0,
            damping_kg_s: 0.0,
            drive_amplitude_n: 1.0,
            drive_omega_rad_s: 3.0,
            drive_phase_rad: 0.0,
            equilibrium_x_m: 0.0,
            x0_m: 0.0,
            vx0_m_s: 0.0,
            y_m: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 4.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(
        res.diagnostics
            .warnings
            .iter()
            .any(|w| w.code == "undamped_resonance")
    );
}

#[test]
fn rotational_dynamics_and_rolling_without_slipping() {
    // Constant torque flywheel: I = 0.5 kg*m^2, tau = 1.0 N*m => alpha = 2 rad/s^2
    let rot = run_simulation(&cfg(
        "Flywheel",
        PhysicsModel::RotationalDynamics {
            moment_of_inertia_kg_m2: 0.5,
            radius_m: 0.2,
            center_x_m: 0.0,
            center_y_m: 0.0,
            theta0_rad: 0.0,
            omega0_rad_s: 1.0,
            constant_torque_n_m: 1.0,
            viscous_damping_n_m_s: 0.0,
            torsion_stiffness_n_m_rad: 0.0,
            drive_torque_n_m: 0.0,
            drive_omega_rad_s: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 3.0,
            sample_dt_s: 0.5,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    let last = rot.bodies[0].samples.last().unwrap();
    assert!((last.omega_rad_s.unwrap() - 7.0).abs() < 1e-12);
    assert!((last.angle_rad.unwrap() - 12.0).abs() < 1e-12);
    assert!((last.angular_momentum_kg_m2_s - 3.5).abs() < 1e-12);
    assert!(rot.diagnostics.conservation.max_energy_drift_j < 1e-12);

    // Solid cylinder (beta = 0.5) rolling down a 30° incline: a = -g*sin(30°)/1.5 = -g/3
    let roll = run_simulation(&cfg(
        "Solid Cylinder Roll",
        PhysicsModel::RollingWithoutSlipping {
            mass_kg: 2.0,
            radius_m: 0.1,
            shape_factor: 0.5,
            incline_angle_rad: FRAC_PI_6,
            origin_x_m: 0.0,
            origin_y_m: 0.0,
            s0_m: 2.0,
            vs0_m_s: 0.0,
            gravity_m_s2: 9.81,
            mu_static: Some(0.1), // below tan(30°)/3 = 0.1924 -> triggers slipping warning!
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 1.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(
        (roll.diagnostics.derived_metrics["accel_along_incline_m_s2"] + 9.81 / 3.0).abs() < 1e-12
    );
    assert!(
        (roll.diagnostics.derived_metrics["rotational_energy_fraction"] - 1.0 / 3.0).abs() < 1e-12
    );
    assert!(roll.diagnostics.conservation.max_energy_drift_j < 1e-12);
    assert!(
        roll.diagnostics
            .warnings
            .iter()
            .any(|w| w.code == "slipping_threshold_exceeded")
    );
}

#[test]
fn orbital_nbody_kepler_orbit_and_conservation_laws() {
    // Normalized G = 1, M_star = 1.0, m_planet = 0.001, circular orbit at r = 1.0
    // Exact circular speed in barycentric frame: v_rel = sqrt(G*(M+m)/r)
    let g = 1.0;
    let m1 = 1.0_f64;
    let m2 = 0.01_f64;
    let r = 1.0_f64;
    let v_rel = (g * (m1 + m2) / r).sqrt();
    let x1 = -r * m2 / (m1 + m2);
    let x2 = r * m1 / (m1 + m2);
    let vy1 = -v_rel * m2 / (m1 + m2);
    let vy2 = v_rel * m1 / (m1 + m2);
    let period = TAU * (r.powi(3) / (g * (m1 + m2))).sqrt();

    let orb = run_simulation(&cfg(
        "Two-Body Orbit",
        PhysicsModel::OrbitalNbody {
            gravitational_constant: g,
            softening_m: 0.0,
            bodies: vec![
                GravityBody {
                    id: "star".into(),
                    name: "Star".into(),
                    mass_kg: m1,
                    x0_m: x1,
                    y0_m: 0.0,
                    vx0_m_s: 0.0,
                    vy0_m_s: vy1,
                    fixed: false,
                },
                GravityBody {
                    id: "planet".into(),
                    name: "Planet".into(),
                    mass_kg: m2,
                    x0_m: x2,
                    y0_m: 0.0,
                    vx0_m_s: 0.0,
                    vy0_m_s: vy2,
                    fixed: false,
                },
            ],
        },
        TimeSpec::Explicit {
            t0_s: 0.0,
            times_s: vec![0.0, period * 0.5, period, period * 3.0],
        },
        SolverConfig {
            method: SolverMethod::VelocityVerlet,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();

    assert!((orb.diagnostics.derived_metrics["kepler_period_s"] - period).abs() < 1e-12);
    assert!(orb.diagnostics.derived_metrics["orbital_eccentricity"] < 1e-12);
    assert!(orb.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-7);
    assert!(orb.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);
    assert!(
        orb.diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-12
    );
    // After 3 full periods, planet returns accurately to (x2, 0)
    let p_end = orb.bodies[1].samples.last().unwrap().position_m;
    assert!((p_end.x - x2).abs() < 1e-4);
    assert!(p_end.y.abs() < 1e-4);
}

#[test]
fn force_field_and_custom_ode_duffing_conservation() {
    // Force field: central attractive inverse-square + circular velocity => conserved E and Lz
    let ff = run_simulation(&cfg(
        "Central Force Field",
        PhysicsModel::ForceField {
            mass_kg: 1.0,
            x0_m: 2.0,
            y0_m: 0.0,
            vx0_m_s: 0.0,
            vy0_m_s: 2.0, // |F| = 8 / r^2 = 2 = m*v^2/r => circular orbit!
            fields: vec![ForceFieldElement::InverseSquare {
                center_x_m: 0.0,
                center_y_m: 0.0,
                strength_n_m2: -8.0,
                softening_m: 0.0,
            }],
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 6.0,
            sample_dt_s: 0.2,
        },
        SolverConfig {
            method: SolverMethod::VelocityVerlet,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(ff.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-6);
    assert!(
        ff.diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-11
    );

    // Custom ODE: conservative nonlinear Duffing oscillator F = -k*x - beta*x^3
    // with potential energy expression U = 0.5*k*x^2 + 0.25*beta*x^4
    let mut params = BTreeMap::new();
    params.insert("k".into(), 4.0);
    params.insert("beta".into(), 2.0);
    let duffing = run_simulation(&cfg(
        "Duffing Oscillator",
        PhysicsModel::CustomOde {
            mass_kg: 1.0,
            x0_m: 1.5,
            y0_m: 0.0,
            vx0_m_s: 0.0,
            vy0_m_s: 0.0,
            expression_mode: CustomExpressionMode::Force,
            ax_expr: "-k * x - beta * x^3".into(),
            ay_expr: "0".into(),
            potential_energy_expr: Some("0.5 * k * x^2 + 0.25 * beta * x^4".into()),
            parameters: params,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 5.0,
            sample_dt_s: 0.1,
        },
        SolverConfig::default(), // Auto picks VelocityVerlet since expr has no vx/vy/v!
    ))
    .unwrap();
    assert_eq!(
        duffing.diagnostics.solver_used,
        SolverMethod::VelocityVerlet
    );
    assert!(duffing.diagnostics.conservation.energy_expected_conserved);
    assert!(
        duffing
            .diagnostics
            .conservation
            .relative_energy_drift
            .unwrap()
            < 1e-4
    );
}
