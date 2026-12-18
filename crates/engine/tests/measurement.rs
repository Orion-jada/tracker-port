use tracker_engine::{
    Calibration, Edit, Error, Mark, MeasurementOptions as Options, MeasurementStatus::*, Media,
    Point, Project, Session, Timestamp,
};

fn project(ticks: &[i64], mut trajectory: impl FnMut(f64) -> (f64, f64)) -> Project {
    let media = Media {
        width: 10_000,
        height: 10_000,
        timestamps: ticks
            .iter()
            .map(|&ticks| Timestamp { ticks, scale: 120 })
            .collect(),
    };
    let mut p = Project::new(media).unwrap();
    let origin = Point { x: 5000., y: 5000. };
    p.calibration = Some(Calibration {
        origin_px: origin,
        pixels_per_meter: 100.,
        angle_rad: 0.,
    });
    for (frame, &tick) in ticks.iter().enumerate() {
        let (x, y) = trajectory(tick as f64 / 120.);
        p.marks.push(Mark {
            frame,
            pixel: Point {
                x: origin.x + 100. * x,
                y: origin.y - 100. * y,
            },
        });
    }
    p
}

fn session(p: Project) -> Session {
    Session::load(p.try_into().unwrap()).unwrap()
}

fn known() -> Options {
    Options {
        position_sigma_px: Some(0.5),
        ..Default::default()
    }
}

fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-8 * b.abs().max(1.), "{a} vs {b}");
}

#[test]
fn unequal_timing_uses_center_epoch_and_propagates_the_actual_fit_weights() {
    let ticks = [0, 1, 2, 3, 4, 5, 9, 13, 17, 21, 25];
    let p = project(&ticks, |t| (1. + 2. * t, 3. * t - 4.905 * t * t));
    let s = session(p.clone());
    let meas = s.measurements(&[1], known()).unwrap();
    let row = &meas.tracks[0].samples[5];
    assert_eq!(row.window_used, 11);
    assert_eq!(row.status, Fit);
    close(row.velocity.unwrap().x, 2.);
    close(row.velocity.unwrap().y, 3. - 9.81 * 5. / 120.);
    close(row.acceleration.unwrap().y, -9.81);
    close(row.position_sigma.unwrap().x, 0.005);

    // Independent sensitivity calculation: displace each observed position by
    // one standard deviation and combine the resulting changes in quadrature.
    let mut v = 0_f64;
    let mut a = 0_f64;
    for i in 0..ticks.len() {
        let mut delta = p.clone();
        delta.marks[i].pixel.x += 0.5;
        let result = session(delta).measurements(&[1], known()).unwrap();
        let d = &result.tracks[0].samples[5];
        v = v.hypot(d.velocity.unwrap().x - row.velocity.unwrap().x);
        a = a.hypot(d.acceleration.unwrap().x - row.acceleration.unwrap().x);
    }
    close(row.velocity_sigma.unwrap().x, v);
    close(row.acceleration_sigma.unwrap().x, a);
    let with_scale = s
        .measurements(
            &[1],
            Options {
                scale_sigma_fraction: 0.02,
                time_sigma_fraction: 0.01,
                ..known()
            },
        )
        .unwrap();
    let scaled = &with_scale.tracks[0].samples[5];
    close(
        scaled.position_sigma.unwrap().x,
        0.005_f64.hypot(0.02 * row.position.unwrap().x),
    );
    close(
        scaled.velocity_sigma.unwrap().x,
        v.hypot(2. * 0.02).hypot(2. * 0.01),
    );
    close(
        scaled.acceleration_sigma.unwrap().y,
        a.hypot(9.81 * 0.02).hypot(9.81 * 0.02),
    );
}

#[test]
fn gap_and_break_split_both_derivatives_without_editing_raw_marks() {
    let mut p = project(&(0..45).collect::<Vec<_>>(), |t| (t, 2. * t));
    p.clip.stride = 2;
    p.marks.remove(12);
    let s = session(p);
    let raw = s.analyze(1).unwrap().csv();
    let rev = s.history().revision;
    let result = s
        .measurements(
            &[1],
            Options {
                break_before: vec![28],
                ..known()
            },
        )
        .unwrap();
    let rows = &result.tracks[0].samples;
    assert_eq!(rows[6].status, Missing);
    assert!(rows[6].position.is_none() && rows[6].position_sigma.is_none());
    for i in [5, 7, 13, 14] {
        assert_eq!(rows[i].status, Edge);
        assert!(rows[i].velocity.is_none() && rows[i].raw_velocity.is_none());
        assert!(rows[i].acceleration.is_none() && rows[i].acceleration_sigma.is_none());
    }
    assert_eq!(rows[10].window_used, 7);
    close(rows[10].velocity.unwrap().y, 2.);
    assert_eq!(s.analyze(1).unwrap().csv(), raw);
    assert_eq!(rev, s.history().revision);
    assert!(
        result
            .csv()
            .lines()
            .all(|line| line.split(',').count() == 24)
    );
    assert!(
        result
            .csv()
            .lines()
            .nth(7)
            .unwrap()
            .ends_with(",,,,,,,,,,,,,,,,")
    );
}

#[test]
fn collision_retains_raw_peak_and_suppresses_unreliable_error_bars() {
    let p = project(&(0..61).collect::<Vec<_>>(), |t| {
        ((t - 0.25).abs() * 6., 0.)
    });
    let result = session(p).measurements(&[1], known()).unwrap();
    assert_eq!(result.tracks[0].impact_frames, [30]);
    let rows = &result.tracks[0].samples;
    assert_eq!(rows[30].status, PoorFit);
    assert_eq!(rows[30].acceleration, rows[30].raw_acceleration);
    assert!(rows[30].acceleration_sigma.is_none());
    assert_eq!(rows[30].window_used, 0);
    // Shift the full fit onto one side. A shorter centered window here
    // would include the impact sample.
    assert_eq!(rows[27].window_used, 11);
    for i in [27, 28, 29, 31, 32, 33] {
        assert_eq!(rows[i].status, Fit);
        close(rows[i].acceleration.unwrap().x, 0.);
        close(rows[i].velocity.unwrap().x, if i < 30 { -6. } else { 6. });
    }
    close(rows[27].velocity.unwrap().x, -6.);
    close(rows[33].velocity.unwrap().x, 6.);
    assert_eq!(rows[17].window_used, 11);
}

#[test]
fn impact_uses_real_times_and_keeps_the_acceleration_on_each_side() {
    let ticks: Vec<_> = (0..61)
        .map(|i| if i <= 30 { i } else { 30 + 2 * (i - 30) })
        .collect();
    let p = project(&ticks, |t| {
        let dt = t - 0.25;
        let jump = dt.max(0.);
        (1.2 * t - 3.5 * jump, -4.905 * t * t + 5. * jump)
    });
    let s = session(p);
    let result = s
        .measurements(
            &[1],
            Options {
                position_sigma_px: Some(0.1),
                ..known()
            },
        )
        .unwrap();
    let track = &result.tracks[0];
    assert_eq!(track.impact_frames, [30]);
    for i in [26, 29, 31, 34] {
        let row = &track.samples[i];
        let v = row.velocity.unwrap();
        let a = row.acceleration.unwrap();
        close(v.x, if i < 30 { 1.2 } else { -2.3 });
        close(v.y, -9.81 * row.t_s + if i > 30 { 5. } else { 0. });
        close(a.x, 0.);
        close(a.y, -9.81);
        assert_eq!(row.window_used, 11);
    }
    assert!(
        track.samples[29].velocity_sigma.unwrap().x > track.samples[24].velocity_sigma.unwrap().x
    );
}

#[test]
fn separate_impacts_survive_stride_but_never_cross_a_manual_break() {
    let mut p = project(&(0..153).collect::<Vec<_>>(), |t| {
        (
            1. + 4. * t - 6. * (t - 0.4).max(0.) + 5. * (t - 0.8).max(0.),
            2. * t,
        )
    });
    p.clip.stride = 2;
    p.marks.retain(|m| m.frame % 2 == 0);
    let s = session(p);
    let m = s.measurements(&[1], known()).unwrap();
    let t = &m.tracks[0];
    assert_eq!(t.impact_frames, [48, 96]);
    for (frame, expected) in [(46, 4.), (50, -2.), (94, -2.), (98, 3.)] {
        let r = &t.samples[frame / 2];
        close(r.velocity.unwrap().x, expected);
        close(r.acceleration.unwrap().x, 0.);
    }
    let split = s
        .measurements(
            &[1],
            Options {
                break_before: vec![48, 96],
                ..known()
            },
        )
        .unwrap();
    assert!(split.tracks[0].impact_frames.is_empty());
    assert_eq!(split.tracks[0].samples[24].status, Edge);
}

#[test]
fn exact_reversal_keeps_the_peak_without_inventing_uncertainty() {
    let p = project(&(0..61).collect::<Vec<_>>(), |t| {
        (4.8 * (t - 0.25).abs(), 1.)
    });
    let m = session(p).measurements(&[1], Options::default()).unwrap();
    let t = &m.tracks[0];
    assert_eq!(t.impact_frames, [30]);
    assert!(t.position_sigma_px.is_none());
    assert_eq!(t.samples[20].status, Unverified);
    assert_eq!(t.samples[30].status, PoorFit);
    assert_eq!(t.samples[30].acceleration, t.samples[30].raw_acceleration);
    for i in [29, 31] {
        let row = &t.samples[i];
        assert!(row.raw_acceleration.unwrap().x.abs() > 1.);
        assert_eq!(row.status, Fit);
        close(row.acceleration.unwrap().x, 0.);
        assert!(row.velocity_sigma.is_none() && row.acceleration_sigma.is_none());
    }
}

#[test]
fn a_bad_click_is_not_a_bounce() {
    let mut p = project(&(0..61).collect::<Vec<_>>(), |t| {
        (4. * t, 1. - 4.905 * t * t)
    });
    p.marks[25].pixel.x += 40.;
    let m = session(p).measurements(&[1], known()).unwrap();
    assert!(m.tracks[0].impact_frames.is_empty());
    assert_eq!(m.tracks[0].samples[25].status, PoorFit);
}

#[test]
fn no_calibration_uses_pixels_and_no_noise_evidence_does_not_imply_zero_error() {
    let mut p = project(&(0..40).collect::<Vec<_>>(), |t| {
        (0., if t < 0.2 { 1. } else { 2. })
    });
    p.calibration = None;
    let mut s = session(p);
    s.edit(Edit::AddTrack {
        id: 2,
        name: "Cart".into(),
        mass_kg: None,
    })
    .unwrap();
    let m = s.measurements(&[1, 2], Options::default()).unwrap();
    assert_eq!(m.length_unit, "px");
    assert_eq!(m.tracks[0].position_sigma_px, None);
    let center = &m.tracks[0].samples[24];
    assert_eq!(center.status, Unverified);
    assert_eq!(center.velocity, center.raw_velocity);
    assert!(center.position_sigma.is_none());
    assert!(center.velocity.unwrap().y > 0.);
    assert_eq!(m.tracks[1].samples[0].status, Missing);
    assert!(m.csv().starts_with("track,frame,t_s"));
    assert!(m.csv().contains("sigma_ax_px_s2"));
    assert!(matches!(
        s.measurements(
            &[1],
            Options {
                scale_sigma_fraction: 0.1,
                ..known()
            }
        ),
        Err(Error::Calibration)
    ));
    assert!(matches!(s.analyze(1), Err(Error::Calibration)));
}

#[test]
fn reject_invalid_measurement_settings_before_analysis() {
    let s = session(project(&(0..15).collect::<Vec<_>>(), |t| (t, t)));
    for opts in [
        Options {
            window: 3,
            ..known()
        },
        Options {
            window: 32,
            ..known()
        },
        Options {
            window: 10,
            ..known()
        },
        Options {
            position_sigma_px: Some(0.),
            ..known()
        },
        Options {
            scale_sigma_fraction: -0.01,
            ..known()
        },
        Options {
            time_sigma_fraction: f64::NAN,
            ..known()
        },
        Options {
            break_before: vec![3, 3],
            ..known()
        },
        Options {
            break_before: vec![0],
            ..known()
        },
        Options {
            break_before: vec![30],
            ..known()
        },
    ] {
        assert!(s.measurements(&[1], opts).is_err());
    }
    assert!(s.measurements(&[], known()).is_err());
    assert!(s.measurements(&[1, 1], known()).is_err());
    assert!(s.measurements(&[2], known()).is_err());
    assert!(serde_json::from_str::<Options>(r#"{"windwo":11}"#).is_err());
}

// Deterministic Box-Muller draws, two independent coordinates per observation.
fn normal_pair(seed: &mut u64) -> (f64, f64) {
    let mut uniform = || {
        *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        ((*seed >> 32) as f64 + 0.5) / 4294967296.
    };
    let r = (-2. * uniform().ln()).sqrt();
    let (sin, cos) = (std::f64::consts::TAU * uniform()).sin_cos();
    (r * cos, r * sin)
}

#[test]
fn noisy_motion_recovers_sigma_and_checks_one_sigma_coverage() {
    let mut seed = 98u64;
    let mut tick = 0;
    let ticks: Vec<_> = (0..6000)
        .map(|i| {
            tick += if i % 43 < 12 { 4 } else { 1 };
            tick
        })
        .collect();
    let p = project(&ticks, |t| {
        let (x, y) = normal_pair(&mut seed);
        (0.25 * t + 0.005 * x, 0.005 * y)
    });
    let s = session(p);
    let auto = s.measurements(&[1], Options::default()).unwrap();
    let jitter = auto.tracks[0].position_sigma_px.unwrap();
    assert!((jitter - 0.5).abs() < 0.035);
    let result = s.measurements(&[1], known()).unwrap();
    let mut hits = [0; 2];
    let mut squared = [0.; 4];
    let mut n = 0;
    for r in &result.tracks[0].samples {
        if r.status != Fit {
            continue;
        }
        let v = r.velocity.unwrap().x - 0.25;
        let a = r.acceleration.unwrap().x;
        let errors = [
            v,
            a,
            r.raw_velocity.unwrap().x - 0.25,
            r.raw_acceleration.unwrap().x,
        ];
        for (sum, e) in squared.iter_mut().zip(errors) {
            *sum += e * e;
        }
        hits[0] += usize::from(v.abs() <= r.velocity_sigma.unwrap().x);
        hits[1] += usize::from(a.abs() <= r.acceleration_sigma.unwrap().x);
        n += 1;
    }
    assert!(n > 5900);
    let coverage = hits.map(|c| c as f64 / n as f64);
    let rms = squared.map(|v| (v / n as f64).sqrt());
    println!(
        "Estimated pixel noise {jitter:.5}, n={n}, coverage {coverage:?}, fitted and raw RMS errors {rms:?}"
    );
    assert!(coverage.iter().all(|p| (0.64..0.73).contains(p)));
    assert!(rms[0] < 0.35 * rms[2] && rms[1] < 0.35 * rms[3]);
}
