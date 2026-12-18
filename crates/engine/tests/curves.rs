use std::f64::consts::TAU;
use tracker_engine::{
    Analysis, Axis, CurveParameters, CurveRequest, Edit, Error, FitModel, FitTarget, Mark, Media,
    Model, Point, Sample, Session, Timestamp,
};

fn request(target: FitTarget, model: FitModel) -> CurveRequest {
    CurveRequest {
        target,
        model,
        first: 0,
        last: 105,
        min_hz: None,
        max_hz: None,
    }
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-7, "{a} vs {b}");
}

fn lab(position: impl Fn(f64) -> Point) -> Session {
    let times: Vec<_> = (0..106)
        .map(|n| Timestamp {
            ticks: 40 * n + n % 3,
            scale: 1000,
        })
        .collect();
    let marks: Vec<_> = times
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != 40)
        .map(|(frame, t)| {
            let p = position(t.ticks as f64 / 1000.);
            Mark {
                frame,
                pixel: Point {
                    x: 500. + 10. * p.x,
                    y: 500. - 10. * p.y,
                },
            }
        })
        .collect();
    let mut s = Session::new(Media {
        width: 1000,
        height: 1000,
        timestamps: times,
    })
    .unwrap();
    let origin = Point { x: 500., y: 500. };
    s.edit(Edit::Calibrate {
        a: origin,
        b: Point { x: 510., y: 500. },
        length_m: 1.,
        origin_px: origin,
        angle_rad: 0.,
    })
    .unwrap();
    s.place_many(1, &marks).unwrap();
    s
}

#[test]
fn acceleration_from_velocity_and_unwrapped_rotation() {
    let motion = lab(|t| Point {
        x: 0.25 * t * t,
        y: 3. * t - t * t,
    })
    .mechanics(&[1])
    .unwrap();
    for (target, slope) in [(FitTarget::Vx, 0.5), (FitTarget::Vy, -2.)] {
        let fit = motion.curve_fit(request(target, FitModel::Linear)).unwrap();
        assert_eq!(fit.slope_unit, "m/s²");
        let CurveParameters::Polynomial(p) = fit.parameters else {
            panic!()
        };
        assert_eq!(p.count, 101); // 2 endpoints and three unavailable velocities
        close(p.c1, slope);
        close(p.r_squared.unwrap(), 1.);
    }
    let rotation = lab(|t| {
        let a = 2.8 + 2. * t + 0.5 * t * t;
        Point {
            x: a.cos(),
            y: a.sin(),
        }
    })
    .mechanics(&[1])
    .unwrap();
    for (target, model) in [
        (FitTarget::Omega, FitModel::Linear),
        (FitTarget::Angle, FitModel::Quadratic),
    ] {
        let mut q = request(target, model);
        q.first = 45;
        let fit = rotation.curve_fit(q).unwrap();
        let CurveParameters::Polynomial(p) = fit.parameters else {
            panic!()
        };
        close(p.second_derivative.unwrap_or(p.c1), 1.);
    }
}

#[test]
fn irregular_gapped_sine_and_search_boundaries() {
    let a = lab(|t| Point {
        x: 1.2 + 3.4 * (TAU * 1.37 * t - 0.82).sin(),
        y: 1.,
    })
    .mechanics(&[1])
    .unwrap();
    let query = || request(FitTarget::X, FitModel::Sinusoidal);
    let fit = a.curve_fit(query()).unwrap();
    let CurveParameters::Sinusoidal(f) = fit.parameters else {
        panic!()
    };
    assert_eq!(f.count, 105);
    close(f.amplitude, 3.4);
    close(f.offset, 1.2);
    close(f.frequency_hz, 1.37);
    close(f.period_s, 1. / 1.37);
    close(f.phase_rad, -0.82);
    close(f.rms, 0.);
    assert!(!f.at_search_limit);
    let limited = a
        .curve_fit(CurveRequest {
            min_hz: Some(1.3),
            max_hz: Some(1.35),
            ..query()
        })
        .unwrap();
    let CurveParameters::Sinusoidal(p) = limited.parameters else {
        panic!()
    };
    assert!(p.at_search_limit);
    close(p.frequency_hz, 1.35);
    assert!(matches!(
        a.curve_fit(CurveRequest { last: 6, ..query() }),
        Err(Error::Fit)
    ));
    assert!(matches!(
        a.curve_fit(CurveRequest {
            target: FitTarget::Y,
            ..query()
        }),
        Err(Error::Fit)
    ));
    assert!(matches!(
        a.curve_fit(CurveRequest {
            max_hz: Some(80.),
            ..query()
        }),
        Err(Error::FrequencyRange)
    ));
}

#[test]
fn polynomial_uncertainty_uses_residual_degrees_of_freedom() {
    let a = Analysis {
        samples: [-2., -1., 0., 1., 4.]
            .into_iter()
            .zip([5., 2., 1., 1., 11.])
            .enumerate()
            .map(|(frame, (t_s, y))| Sample {
                frame,
                t_s,
                position_m: Some(Point { x: 1., y }),
                velocity_m_s: None,
                acceleration_m_s2: None,
            })
            .collect(),
    };
    // Independent solution of the 3x3 normal equations gives RSS = 2/39.
    let f = a.fit(Axis::Y, Model::Quadratic, 0..=4).unwrap();
    close(f.rms_m.powi(2) * 5., 2. / 39.);
    close(f.statistics.slope_se_m_s.unwrap(), 0.04396520051149294);
    close(
        f.statistics.acceleration_se_m_s2.unwrap(),
        0.0377129309193663,
    );
    close(f.statistics.r_squared.unwrap(), 0.9992877492877493);
    let exact = a.fit(Axis::Y, Model::Quadratic, 0..=2).unwrap();
    assert_eq!(exact.statistics.acceleration_se_m_s2, None);
    assert_eq!(
        a.fit(Axis::X, Model::Linear, 0..=4)
            .unwrap()
            .statistics
            .r_squared,
        None
    );
}
