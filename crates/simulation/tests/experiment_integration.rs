use tracker_engine::{
    Calibration, Clip, Experiment, Mark, Media, Point, Project, Session, Timestamp, Track,
};
use tracker_simulation::*;

fn load_ball_toss_session() -> Session {
    let raw = include_str!("../../../research/ball-toss-input.json");
    let project: Project = serde_json::from_str(raw).unwrap();
    Session::load(project.try_into().unwrap()).unwrap()
}

#[test]
fn ball_toss_ic_derivation_comparison_overlay_and_csv() {
    let session = load_ball_toss_session();
    let exp = session.experiment();
    let cal = exp.calibration.unwrap();

    // Verify exact roundtrip of world_to_pixel <-> Calibration::world
    for mark in &exp.tracks[0].marks {
        let w = cal.world(mark.pixel).unwrap();
        let px = world_to_pixel(w, &cal).unwrap();
        assert!((px.x - mark.pixel.x).abs() < 1e-10);
        assert!((px.y - mark.pixel.y).abs() < 1e-10);
    }

    // Derive projectile initial conditions from frames 2..=12
    let derived =
        derive_initial_conditions(&session, &[1], 2, 12, ModelType::Projectile, None).unwrap();
    assert!((derived.t0_s - 0.132).abs() < 1e-12);
    assert!((derived.t_end_s - 0.792).abs() < 1e-12);

    // Compare against the real ball-toss experiment
    let mechanics = session.mechanics(&[1]).unwrap();
    let comparison = compare_experiment(
        &mechanics,
        exp.calibration,
        Some((exp.media.width, exp.media.height)),
        2,
        12,
        &derived.config,
        Some(&ComparisonOptions {
            body_id: Some("body_1".into()),
            dense_sample_count: Some(100),
            position_uncertainty_m: Some(0.005),
            velocity_uncertainty_m_s: None,
        }),
        &|| false,
    )
    .unwrap();

    assert_eq!(comparison.samples.len(), 11);
    assert_eq!(derived.source_frames_used, (2..=12).collect::<Vec<_>>());
    for stats in [
        &comparison.stats.vx,
        &comparison.stats.ax,
        &comparison.stats.ay,
    ] {
        let stats = stats.as_ref().unwrap();
        assert_eq!(stats.r_squared, None);
        assert!(stats.rms.is_finite());
    }
    assert_eq!(comparison.overlay_pixels.len(), 11);
    assert_eq!(comparison.dense_overlay_pixels.as_ref().unwrap().len(), 100);
    let y_stats = comparison.stats.y.as_ref().unwrap();
    assert_eq!(y_stats.count, 11);
    // Real ball-toss-input.json has measured ay ≈ -10.269 m/s² (perspective scale),
    // so an ideal g = 9.80665 m/s² model shows a genuine small systematic residual!
    assert!(y_stats.r_squared.unwrap() > 0.95);
    assert!(y_stats.rms < 0.06);
    assert!(y_stats.chi_squared.is_some());
    assert!(y_stats.reduced_chi_squared.is_some());

    // Adjusting g to the fitted video acceleration (~10.269 m/s²) or using ConstantAcceleration
    // drops the residual RMS to sub-3 mm and R² > 0.9995!
    let ca_derived =
        derive_initial_conditions(&session, &[1], 2, 12, ModelType::ConstantAcceleration, None)
            .unwrap();
    let ca_comp = compare_experiment(
        &mechanics,
        exp.calibration,
        Some((exp.media.width, exp.media.height)),
        2,
        12,
        &ca_derived.config,
        None,
        &|| false,
    )
    .unwrap();
    let ca_y = ca_comp.stats.y.as_ref().unwrap();
    assert!(ca_y.r_squared.unwrap() > 0.9995);
    assert!(ca_y.rms < 0.004);

    // Verify combined CSV export
    let csv = comparison_to_csv(&comparison);
    assert_eq!(csv.lines().count(), 12); // header + 11 frames
    assert!(csv.starts_with("frame,t_s,obs_x_m,sim_x_m,res_x_m,obs_y_m"));
}

#[test]
fn opposite_moving_carts_use_the_same_start_frame_and_preserve_internal_energy() {
    let mut exp = load_ball_toss_session().experiment().clone();
    let cal = Calibration {
        origin_px: Point { x: 100., y: 100. },
        pixels_per_meter: 40.,
        angle_rad: 0.,
        view: None,
    };
    exp.calibration = Some(cal);
    exp.ruler = None;
    // Equal masses with opposite velocities have zero COM speed and 1 J of energy.
    exp.tracks = [(1, 2, -2.0, 1.0), (2, 5, 2.0, -1.0)]
        .into_iter()
        .map(|(id, first, x0, v)| Track {
            id,
            name: format!("Cart {id}"),
            mass_kg: Some(1.0),
            automatic: Default::default(),
            marks: (first..=12)
                .map(|frame| {
                    let t = exp.media.timestamps[frame].elapsed(exp.media.timestamps[0]);
                    Mark {
                        frame,
                        pixel: world_to_pixel(
                            Point {
                                x: x0 + v * t,
                                y: 0.3,
                            },
                            &cal,
                        )
                        .unwrap(),
                    }
                })
                .collect(),
        })
        .collect();
    let session = Session::load(exp).unwrap();
    let derived =
        derive_initial_conditions(&session, &[1, 2], 2, 12, ModelType::Collision, None).unwrap();
    assert_eq!(derived.source_frames_used, vec![5, 6, 7, 8]);
    let mechanics = session.mechanics(&[1, 2]).unwrap();
    let comparison = compare_experiment(
        &mechanics,
        Some(cal),
        None,
        5,
        12,
        &derived.config,
        Some(&ComparisonOptions {
            body_id: Some("com".into()),
            ..Default::default()
        }),
        &|| false,
    )
    .unwrap();
    assert!(comparison.stats.position_2d.unwrap().rms < 1e-10);
    assert!(comparison.stats.kinetic_j.unwrap().rms < 1e-10);
    assert!((comparison.samples[0].predicted_kinetic_j - 1.0).abs() < 1e-10);
}

#[test]
fn pendulum_measurements_use_the_model_pivot_and_downward_zero() {
    let mut exp = load_ball_toss_session().experiment().clone();
    let cal = Calibration {
        origin_px: Point { x: 100., y: 100. },
        pixels_per_meter: 40.,
        angle_rad: 0.,
        view: None,
    };
    exp.calibration = Some(cal);
    exp.ruler = None;
    let pivot = Point { x: 0.5, y: 1.5 };
    let theta = 0.25_f64;
    let p = Point {
        x: pivot.x + theta.sin(),
        y: pivot.y - theta.cos(),
    };
    let pixel = world_to_pixel(p, &cal).unwrap();
    exp.tracks[0].marks = (2..=12).map(|frame| Mark { frame, pixel }).collect();
    let session = Session::load(exp).unwrap();
    let hints = DerivationHints {
        pivot_m: Some(pivot),
        gravity_m_s2: Some(0.),
        ..Default::default()
    };
    let derived =
        derive_initial_conditions(&session, &[1], 2, 12, ModelType::Pendulum, Some(&hints))
            .unwrap();
    let mechanics = session.mechanics(&[1]).unwrap();
    let comparison = compare_experiment(
        &mechanics,
        Some(cal),
        None,
        2,
        12,
        &derived.config,
        None,
        &|| false,
    )
    .unwrap();
    assert!((comparison.samples[0].observed_angle_rad.unwrap() - theta).abs() < 1e-12);
    assert!(comparison.stats.angle_rad.unwrap().rms < 1e-10);
}

#[test]
fn spring_axis_loads_legacy_and_writes_documented_tags() {
    for tag in ["horizontal_1d", "vertical_1d", "planar_2d"] {
        for spelling in [tag.to_string(), tag.replace('_', "")] {
            let axis: SpringAxis =
                serde_json::from_value(serde_json::json!({"type": spelling})).unwrap();
            assert_eq!(serde_json::to_value(axis).unwrap()["type"], tag);
        }
    }
}

#[test]
fn irregular_iphone_ramp_timestamps_preserve_exact_physics() {
    // Simulate a mixed-speed iPhone slow-motion ramp:
    // Frames 0..3 at 30 fps (dt = 1/30 s), frames 3..10 at 240 fps (dt = 1/240 s), frames 10..13 at 30 fps
    let mut ticks = 0_i64;
    let scale = 2400; // exact integer ticks for 1/30 (80 ticks) and 1/240 (10 ticks)
    let mut timestamps = Vec::new();
    for frame in 0..14 {
        timestamps.push(Timestamp { ticks, scale });
        let step = if (3..10).contains(&frame) { 10 } else { 80 };
        ticks += step;
    }
    let media = Media {
        width: 1920,
        height: 1080,
        timestamps,
    };
    let cal = Calibration {
        origin_px: Point { x: 200.0, y: 900.0 },
        pixels_per_meter: 400.0,
        angle_rad: 0.0,
        view: None,
    };
    // Exact synthetic projectile on those irregular physical timestamps: x(t) = 1.5*t, y(t) = 2.0*t - 0.5*9.81*t^2
    let mut marks = Vec::new();
    for frame in 0..14 {
        let t = media.timestamps[frame].elapsed(media.timestamps[0]);
        let world = Point {
            x: 1.5 * t,
            y: 2.0 * t - 0.5 * 9.81 * t * t,
        };
        let pixel = world_to_pixel(world, &cal).unwrap();
        marks.push(Mark { frame, pixel });
    }
    let experiment = Experiment {
        camera_motion: None,
        media,
        clip: Clip {
            start: 0,
            end: 13,
            stride: 1,
            t0_s: 0.0,
            capture_fps: None,
        },
        calibration: Some(cal),
        ruler: None,
        view_guides: None,
        tracks: vec![Track {
            id: 1,
            name: "SlowMo Ball".into(),
            mass_kg: Some(0.2),
            marks,
            automatic: Default::default(),
        }],
    };
    let session = Session::load(experiment).unwrap();
    let derived = derive_initial_conditions(
        &session,
        &[1],
        0,
        13,
        ModelType::Projectile,
        Some(&DerivationHints {
            gravity_m_s2: Some(9.81),
            ..Default::default()
        }),
    )
    .unwrap();

    let mechanics = session.mechanics(&[1]).unwrap();
    let comp = compare_experiment(
        &mechanics,
        Some(cal),
        Some((1920, 1080)),
        0,
        13,
        &derived.config,
        None,
        &|| false,
    )
    .unwrap();

    // Exact match across BOTH 30 fps and 240 fps sections with zero slow-mo multiplier error!
    assert!(comp.stats.x.as_ref().unwrap().rms < 1e-11);
    assert!(comp.stats.y.as_ref().unwrap().rms < 1e-11);
    assert!(comp.stats.position_2d.as_ref().unwrap().max_abs_error < 1e-11);
}
