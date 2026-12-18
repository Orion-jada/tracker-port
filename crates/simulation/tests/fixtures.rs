//! Generates (when `UPDATE_SIM_FIXTURES=1`) and verifies real JSON fixtures in `api/fixtures/simulation/`
//! so Claude can develop and test the Svelte 5 simulation UI against authoritative Rust outputs.

use std::fs;
use std::path::PathBuf;
use tracker_engine::{Project, Session};
use tracker_simulation::*;

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../api/fixtures/simulation")
}

fn check_or_write<
    T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
>(
    filename: &str,
    value: &T,
) {
    let dir = fixture_dir();
    let path = dir.join(filename);
    let json = serde_json::to_string_pretty(value).unwrap();
    if std::env::var_os("UPDATE_SIM_FIXTURES").is_some() || !path.exists() {
        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, format!("{json}\n")).unwrap();
    } else {
        let existing = fs::read_to_string(&path).unwrap();
        let parsed: T = serde_json::from_str(&existing)
            .unwrap_or_else(|e| panic!("fixture {filename} failed schema roundtrip: {e}"));
        assert_eq!(
            parsed, *value,
            "fixture {filename} drifted from current Rust engine output; re-run with UPDATE_SIM_FIXTURES=1"
        );
    }
}

#[test]
fn simulation_fixtures_match_current_engine() {
    let cat = catalog();
    check_or_write("catalog.json", &cat);

    // Phase 1: projectile with drag + bounce (compact sample count for lightweight fixtures)
    let mut proj_cfg = cat
        .presets
        .iter()
        .find(|p| p.id == "projectile_drag_comparison")
        .unwrap()
        .config
        .clone();
    proj_cfg.time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 4.0,
        sample_dt_s: 0.1,
    };
    check_or_write("projectile_drag.json", &run_simulation(&proj_cfg).unwrap());

    // Phase 1: inclined plane stick-slip
    let mut inc_cfg = cat
        .presets
        .iter()
        .find(|p| p.id == "inclined_plane_stick_slip")
        .unwrap()
        .config
        .clone();
    inc_cfg.time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 1.5,
        sample_dt_s: 0.05,
    };
    check_or_write(
        "inclined_plane_stick_slip.json",
        &run_simulation(&inc_cfg).unwrap(),
    );

    // Phase 1: elastic collision
    let mut col_cfg = cat
        .presets
        .iter()
        .find(|p| p.id == "elastic_cart_collision")
        .unwrap()
        .config
        .clone();
    col_cfg.time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 1.0,
        sample_dt_s: 0.05,
    };
    check_or_write("collision_elastic.json", &run_simulation(&col_cfg).unwrap());

    // Phase 2: custom Duffing ODE
    let mut duf_cfg = cat
        .presets
        .iter()
        .find(|p| p.id == "custom_duffing_oscillator")
        .unwrap()
        .config
        .clone();
    duf_cfg.time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 3.0,
        sample_dt_s: 0.1,
    };
    check_or_write("custom_duffing.json", &run_simulation(&duf_cfg).unwrap());

    // Phase 3: RC circuit
    let mut rc_cfg = cat
        .presets
        .iter()
        .find(|p| p.id == "rc_charging_circuit")
        .unwrap()
        .config
        .clone();
    rc_cfg.time = TimeSpec::Uniform {
        t0_s: 0.0,
        t_end_s: 0.5,
        sample_dt_s: 0.025,
    };
    check_or_write("circuit_rc.json", &run_simulation(&rc_cfg).unwrap());

    // Phase 3: Electric field dipole grid
    let grid = evaluate_electric_field_grid(
        &ElectricFieldGridSpec {
            charges: vec![
                FixedPointCharge {
                    x_m: -0.5,
                    y_m: 0.0,
                    charge_c: 1e-6,
                    softening_m: 0.05,
                },
                FixedPointCharge {
                    x_m: 0.5,
                    y_m: 0.0,
                    charge_c: -1e-6,
                    softening_m: 0.05,
                },
            ],
            coulomb_constant: COULOMB_CONSTANT,
            external_ex_v_m: 0.0,
            external_ey_v_m: 0.0,
            min_x_m: -1.5,
            max_x_m: 1.5,
            min_y_m: -1.0,
            max_y_m: 1.0,
            nx: 7,
            ny: 5,
            max_field_v_m: 1e9,
        },
        &|| false,
    )
    .unwrap();
    check_or_write("electric_field_dipole.json", &grid);

    // Experimental integration: Ball Toss IC derivation + comparison
    let raw = include_str!("../../../research/ball-toss-input.json");
    let project: Project = serde_json::from_str(raw).unwrap();
    let session = Session::load(project.try_into().unwrap()).unwrap();
    let derived =
        derive_initial_conditions(&session, &[1], 2, 12, ModelType::Projectile, None).unwrap();
    check_or_write("ball_toss_derived_ic.json", &derived);

    let mechanics = session.mechanics(&[1]).unwrap();
    let exp = session.experiment();
    let comparison = compare_experiment(
        &mechanics,
        exp.calibration,
        Some((exp.media.width, exp.media.height)),
        2,
        12,
        &derived.config,
        Some(&ComparisonOptions {
            body_id: Some("body_1".into()),
            dense_sample_count: Some(40),
            position_uncertainty_m: Some(0.005),
            velocity_uncertainty_m_s: None,
        }),
        &|| false,
    )
    .unwrap();
    check_or_write("ball_toss_comparison.json", &comparison);
}
