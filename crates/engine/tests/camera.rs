use tracker_engine::{
    Calibration, CameraMotion, CameraPose, Edit, Error, Mark, Media, Point, Project, Session,
    Timestamp,
};

fn motion() -> CameraMotion {
    CameraMotion {
        reference: 0,
        poses: (0..17)
            .map(|i| {
                let t = i as f64;
                Some(CameraPose {
                    dx: 3. * t,
                    dy: -1.5 * t,
                    angle_rad: t * 0.002,
                    scale: 1. + 0.001 * t,
                })
            })
            .collect(),
        region: None,
    }
}

fn lab() -> Session {
    let mut p = Project::new(Media {
        width: 800,
        height: 600,
        timestamps: (0..17)
            .map(|ticks| Timestamp { ticks, scale: 10 })
            .collect(),
    })
    .unwrap();
    p.calibration = Some(Calibration {
        origin_px: Point { x: 200., y: 300. },
        pixels_per_meter: 100.,
        angle_rad: 0.,
        view: None,
    });
    for (frame, pose) in motion().poses.into_iter().enumerate() {
        let q = Point {
            x: 200. + 5. * frame as f64,
            y: 300. - 2. * frame as f64,
        };
        p.marks.push(Mark {
            frame,
            pixel: pose.unwrap().to_image(q),
        });
    }
    Session::load(p.try_into().unwrap()).unwrap()
}

#[test]
fn compensate_before_derivatives_and_preserve_raw_observations() {
    let mut s = lab();
    let marks = s.track(1).unwrap().marks.clone();
    let before = s.analyze(1).unwrap().csv();
    s.set_camera_motion(motion()).unwrap();
    let result = s.mechanics(&[1]).unwrap();
    let data = s
        .measurements(
            &[1],
            tracker_engine::MeasurementOptions {
                position_sigma_px: Some(0.5),
                ..Default::default()
            },
        )
        .unwrap();
    for (i, row) in result.samples.iter().enumerate() {
        let p = row.kinematics.position_m.unwrap();
        assert!((p.x - 0.05 * i as f64).abs() < 1e-12);
        assert!((p.y - 0.02 * i as f64).abs() < 1e-12);
        assert_eq!(Some(p), data.tracks[0].samples[i].position);
        if let Some(v) = row.kinematics.velocity_m_s {
            assert!((v.x - 0.5).abs() < 1e-12 && (v.y - 0.2).abs() < 1e-12);
        }
    }
    assert!(data.tracks[0].samples[8].acceleration.unwrap().x.abs() < 1e-10);
    let corrected = s.analyze(1).unwrap().csv();
    assert_ne!(before, corrected);
    s.edit(Edit::Undo).unwrap();
    assert_eq!(s.analyze(1).unwrap().csv(), before);
    s.edit(Edit::Redo).unwrap();
    assert_eq!(s.analyze(1).unwrap().csv(), corrected);
    s.edit(Edit::ClearCameraMotion).unwrap();
    assert_eq!(s.track(1).unwrap().marks, marks);
    assert_eq!(s.analyze(1).unwrap().csv(), before);
}

#[test]
fn missing_pose_creates_a_gap_and_invalid_motion_never_commits() {
    let mut s = lab();
    let mut m = motion();
    m.poses[8] = None;
    s.set_camera_motion(m.clone()).unwrap();
    let a = s.analyze(1).unwrap();
    assert!(a.samples[8].position_m.is_none());
    assert!(a.samples[7].velocity_m_s.is_none());
    assert!(a.samples[9].acceleration_m_s2.is_none());
    assert!(s.track(1).unwrap().pixel(8).is_some());
    let revision = s.history().revision;
    for i in 0..5 {
        let mut bad = m.clone();
        match i {
            0 => bad.reference = 8,
            1 => bad.poses[1].as_mut().unwrap().dy = f64::NAN,
            2 => bad.poses[1].as_mut().unwrap().scale = 0.,
            3 => bad.poses[0] = bad.poses[1],
            _ => {
                bad.poses.pop();
            }
        }
        assert!(matches!(s.set_camera_motion(bad), Err(Error::Camera)));
        assert_eq!(s.history().revision, revision);
        assert_eq!(s.experiment().camera_motion.as_ref(), Some(&m));
    }
}
