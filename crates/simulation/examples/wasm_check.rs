//! WebAssembly parity entrypoint for `tracker-simulation` on `wasm32-unknown-unknown`.
//! Exercises Phase 1 (projectile), Phase 2 (custom Duffing ODE), and Phase 3 (Boris cyclotron + LC circuit).

use std::collections::BTreeMap;
use tracker_simulation::*;

/// Returns the final x-position (m) of a 20 m/s 45° ideal projectile at t = 2.0 s (20 * sqrt(2) ≈ 28.28427124746).
#[unsafe(no_mangle)]
pub extern "C" fn check_phase1_projectile() -> f64 {
    let v = 20.0 * std::f64::consts::FRAC_1_SQRT_2;
    let cfg = SimulationConfig {
        id: None,
        name: "WASM Projectile".into(),
        model: PhysicsModel::Projectile {
            mass_kg: 0.2,
            x0_m: 0.0,
            y0_m: 0.0,
            vx0_m_s: v,
            vy0_m_s: v,
            gravity_m_s2: 9.81,
            linear_drag_kg_s: 0.0,
            quadratic_drag_kg_m: 0.0,
            drag_medium: None,
            wind_vx_m_s: 0.0,
            wind_vy_m_s: 0.0,
            ground_y_m: None,
            restitution: 0.0,
        },
        time: TimeSpec::Explicit {
            t0_s: 0.0,
            times_s: vec![0.0, 2.0],
        },
        solver: SolverConfig::default(),
        energy_reference_y_m: 0.0,
    };
    run_simulation(&cfg)
        .map(|r| r.bodies[0].samples[1].position_m.x)
        .unwrap_or(f64::NAN)
}

/// Returns relative energy drift of a custom-expression Duffing oscillator in WASM.
#[unsafe(no_mangle)]
pub extern "C" fn check_phase2_duffing_drift() -> f64 {
    let mut params = BTreeMap::new();
    params.insert("k".into(), 4.0);
    params.insert("beta".into(), 2.0);
    let cfg = SimulationConfig {
        id: None,
        name: "WASM Duffing".into(),
        model: PhysicsModel::CustomOde {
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
        time: TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 2.0,
            sample_dt_s: 0.1,
        },
        solver: SolverConfig::default(),
        energy_reference_y_m: 0.0,
    };
    run_simulation(&cfg)
        .ok()
        .and_then(|r| r.diagnostics.conservation.relative_energy_drift)
        .unwrap_or(f64::NAN)
}

/// Returns final speed of a cyclotron particle integrated with the Boris pusher in WASM (exact: 12.0 m/s).
#[unsafe(no_mangle)]
pub extern "C" fn check_phase3_boris_speed() -> f64 {
    let cfg = SimulationConfig {
        id: None,
        name: "WASM Boris".into(),
        model: PhysicsModel::ChargedParticleEm {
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
            source_charges: Vec::new(),
        },
        time: TimeSpec::Uniform {
            t0_s: 0.0,
            t_end_s: 3.0,
            sample_dt_s: 0.5,
        },
        solver: SolverConfig::default(),
        energy_reference_y_m: 0.0,
    };
    run_simulation(&cfg)
        .map(|r| r.bodies[0].samples.last().unwrap().speed_m_s)
        .unwrap_or(f64::NAN)
}
