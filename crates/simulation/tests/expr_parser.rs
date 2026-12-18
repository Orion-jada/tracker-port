use tracker_simulation::Vec3;
use tracker_simulation::expr::{CompiledExpr, EvalContext, validate_expression};
use tracker_simulation::solver::{
    integrate_boris, integrate_rk4, integrate_rk45, integrate_velocity_verlet,
};

#[test]
fn expression_precedence_functions_and_safety() {
    let params = vec!["k".to_string(), "b".to_string()];
    let expr = CompiledExpr::compile("-k * x - b * vx + 2^3^2 - (-3)^2", &params).unwrap();
    let ctx = EvalContext {
        t: 1.0,
        x: 2.0,
        y: 3.0,
        vx: 4.0,
        vy: -1.0,
        m: 0.5,
        params: &[10.0, 0.5],
    };
    // -10*2 - 0.5*4 + 2^9 - 9 = -20 - 2 + 512 - 9 = 481
    assert!((expr.eval(&ctx).unwrap() - 481.0).abs() < 1e-12);

    // Unary minus binds looser than power: -x^2 = -(x^2)
    let neg_sq = CompiledExpr::compile("-x^2", &[]).unwrap();
    assert!((neg_sq.eval(&ctx).unwrap() + 4.0).abs() < 1e-12);

    // Multi-arg functions, r, v, constants
    let multi = CompiledExpr::compile(
        "hypot(x, y) - r + clamp(sin(pi / 2) + atan2(1, 1), 0, 2) + step(-1) + step(0)",
        &[],
    )
    .unwrap();
    // 0 + clamp(1 + pi/4, 0, 2) + 0 + 1 = 1 + pi/4 + 1 = 2 + pi/4
    let expected = 2.0 + std::f64::consts::FRAC_PI_4;
    assert!((multi.eval(&ctx).unwrap() - expected).abs() < 1e-12);

    // Safety rejections: unknown vars, disallowed chars, shadowing, unbalanced parens, deep nesting
    assert!(!validate_expression("system('rm -rf /')", &[]).valid);
    assert!(!validate_expression("x = 5", &[]).valid);
    assert!(!validate_expression("unknown_var + 1", &[]).valid);
    assert!(!validate_expression("sin(x", &[]).valid);
    assert!(
        !validate_expression("1 / 0", &[]).valid
            || CompiledExpr::compile("1 / 0", &[])
                .unwrap()
                .eval(&ctx)
                .is_err()
    );
    assert!(!validate_expression("x + 1", &["sin".to_string()]).valid);
    assert!(!validate_expression("x + 1", &["t".to_string()]).valid);
    let deep = format!("{}x{}", "(".repeat(40), ")".repeat(40));
    assert!(!validate_expression(&deep, &[]).valid);
}

#[test]
fn core_integrators_match_harmonic_oscillator_and_irregular_times() {
    // q'' = -w^2 q, q(0) = 1, v(0) = 0, w = 2.0 => q(t) = cos(2t), v(t) = -2 sin(2t)
    let w = 2.0_f64;
    let times = vec![
        0.0,
        0.033,
        0.066,
        0.074,
        0.19,
        0.5,
        1.234,
        std::f64::consts::PI,
    ];

    let (rk4, _) = integrate_rk4(
        0.0,
        &[1.0, 0.0],
        &times,
        1e-3,
        100_000,
        true,
        &|| false,
        |_t, y, dy| {
            dy[0] = y[1];
            dy[1] = -w * w * y[0];
            Ok(())
        },
    )
    .unwrap();
    for (&t, y) in times.iter().zip(&rk4) {
        assert!((y[0] - (w * t).cos()).abs() < 1e-10);
        assert!((y[1] + w * (w * t).sin()).abs() < 1e-10);
    }

    let (rk45, _) = integrate_rk45(
        0.0,
        &[1.0, 0.0],
        &times,
        1e-2,
        100_000,
        1e-11,
        1e-12,
        true,
        &|| false,
        |_t, y, dy| {
            dy[0] = y[1];
            dy[1] = -w * w * y[0];
            Ok(())
        },
    )
    .unwrap();
    for (&t, y) in times.iter().zip(&rk45) {
        assert!((y[0] - (w * t).cos()).abs() < 1e-10);
        assert!((y[1] + w * (w * t).sin()).abs() < 1e-10);
    }

    let (vv, _) = integrate_velocity_verlet(
        0.0,
        &[1.0],
        &[0.0],
        &times,
        1e-3,
        100_000,
        true,
        &|| false,
        |_t, q, a| {
            a[0] = -w * w * q[0];
            Ok(())
        },
    )
    .unwrap();
    for (&t, (q, v)) in times.iter().zip(&vv) {
        assert!((q[0] - (w * t).cos()).abs() < 1e-5);
        let energy = 0.5 * v[0] * v[0] + 0.5 * w * w * q[0] * q[0];
        assert!((energy - 2.0).abs() < 1e-5);
    }
}

#[test]
fn boris_pusher_conserves_cyclotron_speed_to_machine_precision() {
    let q_over_m = 1.0;
    let b = Vec3::new(0.0, 0.0, 2.0); // omega_c = 2 rad/s
    let times: Vec<f64> = (0..=100).map(|i| i as f64 * 0.1).collect();
    let (states, _) = integrate_boris(
        0.0,
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(0.0, 2.0, 0.0),
        q_over_m,
        b,
        &times,
        1e-3,
        200_000,
        &|| false,
        |_t, _r| Ok(Vec3::ZERO),
    )
    .unwrap();
    for (_, v) in states {
        assert!((v.norm() - 2.0).abs() < 1e-12);
    }
}
