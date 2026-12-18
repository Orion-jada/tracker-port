use std::f64::consts::TAU;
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
fn coulomb_nbody_energy_and_momentum_conservation() {
    let res = run_simulation(&cfg(
        "Coulomb Pair",
        PhysicsModel::CoulombNbody {
            coulomb_constant: COULOMB_CONSTANT,
            softening_m: 0.0,
            external_ex_v_m: 0.0,
            external_ey_v_m: 0.0,
            charges: vec![
                ChargeBody {
                    id: "q1".into(),
                    name: "Q1".into(),
                    mass_kg: 0.01,
                    charge_c: 2e-6,
                    x0_m: -0.2,
                    y0_m: 0.05,
                    vx0_m_s: 0.1,
                    vy0_m_s: 0.0,
                    fixed: false,
                },
                ChargeBody {
                    id: "q2".into(),
                    name: "Q2".into(),
                    mass_kg: 0.02,
                    charge_c: 1e-6,
                    x0_m: 0.2,
                    y0_m: -0.05,
                    vx0_m_s: -0.05,
                    vy0_m_s: 0.0,
                    fixed: false,
                },
            ],
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 0.5,
            sample_dt_s: 0.02,
        },
        SolverConfig {
            method: SolverMethod::VelocityVerlet,
            physics_dt_s: Some(1e-4),
            ..Default::default()
        },
    ))
    .unwrap();

    assert!(res.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-6);
    assert!(res.diagnostics.conservation.max_momentum_drift_kg_m_s < 1e-13);
    assert!(
        res.diagnostics
            .conservation
            .max_angular_momentum_drift_kg_m2_s
            < 1e-12
    );
}

#[test]
fn electric_field_grid_dipole_symmetry_and_singularity_clamping() {
    let grid = evaluate_electric_field_grid(
        &ElectricFieldGridSpec {
            charges: vec![
                FixedPointCharge {
                    x_m: -1.0,
                    y_m: 0.0,
                    charge_c: 1e-6,
                    softening_m: 0.0,
                },
                FixedPointCharge {
                    x_m: 1.0,
                    y_m: 0.0,
                    charge_c: -1e-6,
                    softening_m: 0.0,
                },
            ],
            coulomb_constant: COULOMB_CONSTANT,
            external_ex_v_m: 0.0,
            external_ey_v_m: 0.0,
            min_x_m: -2.0,
            max_x_m: 2.0,
            min_y_m: -2.0,
            max_y_m: 2.0,
            nx: 5,
            ny: 5,
            max_field_v_m: 1e9,
        },
        &|| false,
    )
    .unwrap();

    assert_eq!(grid.points.len(), 25);
    // Midpoint (0, 0) is index (iy=2, ix=2) -> index 12: V = 0, Ey = 0, Ex = 2 * k * q / 1^2
    let mid = grid.points[12];
    assert!(mid.potential_v.abs() < 1e-9);
    assert!(mid.ey_v_m.abs() < 1e-9);
    assert!((mid.ex_v_m - 2.0 * COULOMB_CONSTANT * 1e-6).abs() < 1e-6);

    // Exact charge location (-1, 0) is index (iy=2, ix=1) -> index 11: cleanly clamped, finite!
    let at_charge = grid.points[11];
    assert!(at_charge.clamped);
    assert!(at_charge.potential_v.is_finite());
    assert!(at_charge.ex_v_m.is_finite());
}

#[test]
fn charged_particle_cyclotron_and_exb_cycloid_drift() {
    // 1. Pure Bz cyclotron orbit: q=2, m=1, Bz=3 => wc = 6 rad/s, v0 = (0, 12) => R = 2 m
    let cyc = run_simulation(&cfg(
        "Cyclotron",
        PhysicsModel::ChargedParticleEm {
            mass_kg: 1.0,
            charge_c: 2.0,
            x0_m: 2.0,
            y0_m: 0.0,
            z0_m: 0.0,
            vx0_m_s: 0.0,
            vy0_m_s: 12.0,
            vz0_m_s: 0.0,
            ex_v_m: 0.0,
            ey_v_m: 0.0,
            ez_v_m: 0.0,
            bx_t: 0.0,
            by_t: 0.0,
            bz_t: 3.0,
            gravity_m_s2: 0.0,
            source_charges: vec![],
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: TAU / 6.0 * 5.0, // 5 full orbits
            sample_dt_s: 0.05,
        },
        SolverConfig::default(), // Auto picks Boris!
    ))
    .unwrap();
    assert_eq!(cyc.diagnostics.solver_used, SolverMethod::Boris);
    assert!((cyc.diagnostics.derived_metrics["cyclotron_radius_m"] - 2.0).abs() < 1e-12);
    assert!(cyc.diagnostics.conservation.relative_energy_drift.unwrap() < 1e-12);

    // 2. E×B drift: E = (0, 2, 0), B = (0, 0, 2) => drift velocity v_d = (E×B)/B^2 = (+1, 0, 0) m/s
    // Starting from rest at origin: exact cycloid x(t) = v_d*(t - sin(wc*t)/wc), y(t) = v_d*(1 - cos(wc*t))/wc
    let wc = 2.0_f64;
    let vd = 1.0_f64;
    let exb = run_simulation(&cfg(
        "ExB Drift",
        PhysicsModel::ChargedParticleEm {
            mass_kg: 1.0,
            charge_c: 1.0,
            x0_m: 0.0,
            y0_m: 0.0,
            z0_m: 0.0,
            vx0_m_s: 0.0,
            vy0_m_s: 0.0,
            vz0_m_s: 0.0,
            ex_v_m: 0.0,
            ey_v_m: 2.0,
            ez_v_m: 0.0,
            bx_t: 0.0,
            by_t: 0.0,
            bz_t: 2.0,
            gravity_m_s2: 0.0,
            source_charges: vec![],
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 6.0,
            sample_dt_s: 0.2,
        },
        SolverConfig {
            method: SolverMethod::Boris,
            physics_dt_s: Some(1e-3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!((exb.diagnostics.derived_metrics["exb_drift_speed_m_s"] - vd).abs() < 1e-12);
    for s in &exb.bodies[0].samples {
        let x_exact = vd * (s.t_s - (wc * s.t_s).sin() / wc);
        let y_exact = vd * (1.0 - (wc * s.t_s).cos()) / wc;
        assert!((s.position_m.x - x_exact).abs() < 1e-4);
        assert!((s.position_m.y - y_exact).abs() < 1e-4);
    }
    assert!(exb.diagnostics.conservation.max_energy_drift_j < 1e-5);
}

#[test]
fn circuits_rc_rl_lc_and_rlc_analytical_vs_rk4() {
    // 1. RC DC charging: R=100, C=1e-3, tau=0.1s, V=5V => q(inf)=5e-3 C
    let rc_model = PhysicsModel::Circuit {
        topology: CircuitTopology::Rc,
        resistance_ohm: 100.0,
        capacitance_f: Some(1e-3),
        inductance_h: None,
        source_voltage_v: 5.0,
        source_frequency_hz: 0.0,
        source_phase_rad: 0.0,
        initial_charge_c: 0.0,
        initial_current_a: 0.0,
    };
    let t_rc = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 0.5,
        sample_dt_s: 0.05,
    };
    let rc_ana = run_simulation(&cfg(
        "RC Ana",
        rc_model.clone(),
        t_rc.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let rc_rk4 = run_simulation(&cfg(
        "RC RK4",
        rc_model,
        t_rc,
        SolverConfig {
            method: SolverMethod::Rk4,
            physics_dt_s: Some(1e-4),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!((rc_ana.diagnostics.derived_metrics["time_constant_s"] - 0.1).abs() < 1e-12);
    for (a, b) in rc_ana
        .circuit
        .as_ref()
        .unwrap()
        .iter()
        .zip(rc_rk4.circuit.as_ref().unwrap())
    {
        assert!((a.charge_c - b.charge_c).abs() < 1e-10);
        assert!((a.current_a - b.current_a).abs() < 1e-9);
        assert!((a.dissipated_energy_j - b.dissipated_energy_j).abs() < 1e-9);
    }

    // 2. RL DC step: R=20, L=0.5, tau=0.025s, V=10V => I_eq = 0.5 A
    let rl_model = PhysicsModel::Circuit {
        topology: CircuitTopology::Rl,
        resistance_ohm: 20.0,
        capacitance_f: None,
        inductance_h: Some(0.5),
        source_voltage_v: 10.0,
        source_frequency_hz: 0.0,
        source_phase_rad: 0.0,
        initial_charge_c: 0.0,
        initial_current_a: 0.0,
    };
    let t_rl = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 0.15,
        sample_dt_s: 0.015,
    };
    let rl_ana = run_simulation(&cfg(
        "RL Ana",
        rl_model.clone(),
        t_rl.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let rl_rk4 = run_simulation(&cfg(
        "RL RK4",
        rl_model,
        t_rl,
        SolverConfig {
            method: SolverMethod::Rk4,
            physics_dt_s: Some(1e-4),
            ..Default::default()
        },
    ))
    .unwrap();
    for (a, b) in rl_ana
        .circuit
        .as_ref()
        .unwrap()
        .iter()
        .zip(rl_rk4.circuit.as_ref().unwrap())
    {
        assert!((a.current_a - b.current_a).abs() < 1e-10);
        assert!((a.charge_c - b.charge_c).abs() < 1e-10);
    }

    // 3. Undamped LC free oscillation conserves electromagnetic energy U_C + U_L!
    let lc = run_simulation(&cfg(
        "LC Free",
        PhysicsModel::Circuit {
            topology: CircuitTopology::Lc,
            resistance_ohm: 0.0,
            capacitance_f: Some(1e-4),
            inductance_h: Some(1e-2), // w0 = 1000 rad/s
            source_voltage_v: 0.0,
            source_frequency_hz: 0.0,
            source_phase_rad: 0.0,
            initial_charge_c: 1e-3,
            initial_current_a: 0.0,
        },
        TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 0.02,
            sample_dt_s: 0.001,
        },
        SolverConfig::default(),
    ))
    .unwrap();
    assert!(lc.diagnostics.conservation.energy_expected_conserved);
    assert!(lc.diagnostics.conservation.max_energy_drift_j < 1e-14);
    assert!((lc.diagnostics.derived_metrics["natural_omega_rad_s"] - 1000.0).abs() < 1e-9);

    // 4. Driven AC RLC analytical vs RK45!
    let rlc_ac = PhysicsModel::Circuit {
        topology: CircuitTopology::Rlc,
        resistance_ohm: 10.0,
        capacitance_f: Some(1e-4),
        inductance_h: Some(0.05),
        source_voltage_v: 12.0,
        source_frequency_hz: 60.0,
        source_phase_rad: 0.3,
        initial_charge_c: 0.0,
        initial_current_a: 0.0,
    };
    let t_rlc = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 0.05,
        sample_dt_s: 0.002,
    };
    let rlc_ana = run_simulation(&cfg(
        "RLC AC Ana",
        rlc_ac.clone(),
        t_rlc.clone(),
        SolverConfig::default(),
    ))
    .unwrap();
    let rlc_num = run_simulation(&cfg(
        "RLC AC RK45",
        rlc_ac,
        t_rlc,
        SolverConfig {
            method: SolverMethod::AdaptiveRk45,
            rtol: Some(1e-10),
            atol: Some(1e-12),
            ..Default::default()
        },
    ))
    .unwrap();
    for (a, b) in rlc_ana
        .circuit
        .as_ref()
        .unwrap()
        .iter()
        .zip(rlc_num.circuit.as_ref().unwrap())
    {
        assert!((a.charge_c - b.charge_c).abs() < 1e-9);
        assert!((a.current_a - b.current_a).abs() < 1e-7);
    }

    // Verify all catalog presets execute cleanly!
    let cat = catalog();
    assert_eq!(cat.models.len(), 18);
    assert!(cat.models.iter().all(|m| m.implemented));
    for preset in &cat.presets {
        let out = run_simulation(&preset.config).unwrap_or_else(|e| {
            panic!("preset '{}' failed: {e}", preset.id);
        });
        assert!(out.diagnostics.stable, "preset '{}' unstable", preset.id);
        let csv = result_to_csv(&out);
        assert!(csv.lines().count() > 5);
    }
}
