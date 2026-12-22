use tracker_engine::{Axis, Calibration, Error, Mark, Media, Model, Point, Project, Timestamp};

fn toss() -> Project {
    serde_json::from_str(include_str!("../../../research/ball-toss-input.json")).unwrap()
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-8, "{a} != {b}");
}

#[test]
fn real_project_roundtrip_and_gaps() {
    let bytes = serde_json::to_vec(&toss()).unwrap();
    let mut p: Project = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(p.marks, toss().marks);
    let a = p.analyze().unwrap();
    let rows = &a.samples;
    assert_eq!(rows.len(), 13);
    assert_eq!(rows[0].position_m, None);
    assert_eq!(rows[2].position_m, Some(Point { x: 0., y: 0. }));
    close(rows[6].acceleration_m_s2.unwrap().y, -10.086771336553);
    let fit = a.fit(Axis::Y, Model::Quadratic, 2..=12).unwrap();
    assert_eq!(fit.count, 11);
    close(fit.c2_m_s2 * 2., -10.26901634292);
    p.marks.retain(|m| m.frame != 6);
    let g = p.analyze().unwrap();
    for s in &g.samples[4..=8] {
        assert_eq!(s.acceleration_m_s2, None);
    }
    for s in &g.samples[5..=7] {
        assert_eq!(s.velocity_m_s, None);
    }
    assert!(g.samples[9].acceleration_m_s2.is_some());
    assert!(g.samples[4].velocity_m_s.is_some());
    assert_eq!(g.fit(Axis::X, Model::Linear, 3..=8).unwrap().count, 5);
}

#[test]
fn irregular_sampling_and_rotated_axes() {
    let times = [0, 50, 113, 184, 201, 290, 385, 510];
    let mut p = Project::new(Media {
        width: 600,
        height: 480,
        timestamps: times
            .iter()
            .map(|&t| Timestamp {
                ticks: t + 900_000_000,
                scale: 1000,
            })
            .collect(),
    })
    .unwrap();
    p.calibration = Some(Calibration {
        origin_px: Point { x: 300., y: 300. },
        pixels_per_meter: 50.,
        angle_rad: std::f64::consts::FRAC_PI_2,
        view: None,
    });
    for (frame, &t) in times.iter().enumerate() {
        let s = t as f64 / 1000.;
        // A 90 degree rotation maps positive x up and positive y left.
        p.marks.push(Mark {
            frame,
            pixel: Point {
                x: 300. - 50. * (4. * s - 4.905 * s * s),
                y: 300. - 50. * (1. + 2. * s),
            },
        });
    }
    let a = p.analyze().unwrap();
    for row in &a.samples[1..7] {
        let v = row.velocity_m_s.unwrap();
        close(v.x, 2.);
        close(v.y, 4. - 9.81 * row.t_s);
    }
    for row in &a.samples[2..6] {
        close(row.acceleration_m_s2.unwrap().y, -9.81);
    }
    let fit = a.fit(Axis::Y, Model::Quadratic, 0..=7).unwrap();
    close(fit.rms_m, 0.);
    close(2. * fit.c2_m_s2, -9.81);
    close(a.fit(Axis::X, Model::Linear, 2..=6).unwrap().c1_m_s, 2.);
}

#[test]
fn clip_keeps_source_ids_and_respects_physical_time() {
    let mut p = toss();
    p.clip.start = 2;
    p.clip.stride = 2;
    p.clip.t0_s = -0.5;
    let marks = p.marks.clone();
    p.clip.capture_fps = Some(30.);
    let slow = p.analyze().unwrap();
    p.clip.capture_fps = Some(240.);
    let real = p.analyze().unwrap();
    assert_eq!(real.samples.len(), 6);
    assert_eq!(real.samples[2].frame, 6);
    close(real.samples[2].t_s, -0.5 + 4. / 240.);
    close(
        real.samples[2].acceleration_m_s2.unwrap().y,
        64. * slow.samples[2].acceleration_m_s2.unwrap().y,
    );
    assert_eq!(p.marks, marks);
    assert!(real.fit(Axis::X, Model::Quadratic, 2..=4).is_err());
}

#[test]
fn invalid_inputs_are_rejected() {
    let mut p = toss();
    p.media.timestamps[1] = p.media.timestamps[0];
    assert!(matches!(p.analyze(), Err(Error::Time(1))));
    let mut p = toss();
    p.clip.stride = 0;
    assert!(matches!(p.analyze(), Err(Error::Clip)));
    let mut p = toss();
    p.calibration = None;
    assert!(matches!(p.analyze(), Err(Error::Calibration)));
    let mut p = toss();
    p.marks.push(p.marks[1]);
    assert!(matches!(p.analyze(), Err(Error::Mark(3))));
    let mut p = toss();
    p.marks[0].pixel.x = f64::NAN;
    assert!(matches!(p.analyze(), Err(Error::Mark(2))));
    let mut p = toss();
    p.version = 2;
    assert!(matches!(p.analyze(), Err(Error::Version(2))));
}
