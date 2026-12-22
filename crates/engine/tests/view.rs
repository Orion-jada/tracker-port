//! Known answers: film a flat scene through an exact lens and viewing angle,
//! then recover both from what a student would draw on the picture.
use tracker_engine::{
    Calibration, CameraMotion, CameraPose, EdgeGuide, Edit, Error, GuideKind, Mark, Media, Point,
    Project, Session, Timestamp, View,
};

const PPM: f64 = 800.;
const FRAMES: usize = 25;

fn camera() -> View {
    View {
        center_px: Point { x: 960., y: 540. },
        radius_px: 960.,
        k1: -0.05,
        k2: 0.04,
        tilt_x: 0.045,
        tilt_y: 0.015,
    }
}
fn at(x: f64, y: f64) -> Point {
    Point { x, y }
}
/// A flat point as the camera films it.
fn film(x: f64, y: f64) -> Point {
    camera().unflatten(at(x, y))
}
fn edge(frame: usize, y: f64, pose: CameraPose) -> EdgeGuide {
    EdgeGuide {
        frame,
        points: (0..=170)
            .map(|i| pose.to_image(film(100. + 10. * i as f64, y + 0.2 * i as f64)))
            .collect(),
    }
}
fn length(frame: usize, x: f64, y: f64, pose: CameraPose) -> Edit {
    Edit::AddLength {
        frame,
        a: pose.to_image(film(x, y)),
        b: pose.to_image(film(x + 200., y)),
    }
}

/// A cart crossing the picture at exactly 0.5 m/s in the flat scene.
fn lab(pose: impl Fn(usize) -> CameraPose) -> Session {
    let mut p = Project::new(Media {
        width: 1920,
        height: 1080,
        timestamps: (0..FRAMES as i64)
            .map(|ticks| Timestamp { ticks, scale: 6 })
            .collect(),
    })
    .unwrap();
    p.marks = (0..FRAMES)
        .map(|frame| Mark {
            frame,
            pixel: pose(frame).to_image(film(130. + PPM * 0.5 * frame as f64 / 6., 700.)),
        })
        .collect();
    let mut s = Session::load(p.try_into().unwrap()).unwrap();
    s.edit(Edit::Calibrate {
        a: film(500., 760.),
        b: film(1300., 760.),
        length_m: 1.,
        origin_px: film(500., 700.),
        angle_rad: 0.,
    })
    .unwrap();
    s
}
/// Everything a project file would store.
fn stored(s: &Session) -> String {
    serde_json::to_string(s.experiment()).unwrap()
}
fn still(_: usize) -> CameraPose {
    CameraPose::default()
}
fn speeds(s: &Session) -> (f64, f64) {
    s.mechanics(&[1])
        .unwrap()
        .samples
        .iter()
        .filter_map(|r| r.kinematics.velocity_m_s)
        .map(|v| v.x)
        .fold((f64::INFINITY, 0.), |(lo, hi), v| (lo.min(v), hi.max(v)))
}
fn calibration(s: &Session) -> Calibration {
    s.experiment().calibration.unwrap()
}
fn straighten(s: &mut Session) {
    s.add_edge(edge(0, 730., still(0))).unwrap();
    for (frame, x) in [(0, 60.), (8, 900.), (16, 1640.)] {
        s.edit(length(frame, x, 690., still(0))).unwrap();
    }
}

#[test]
fn mapping_is_reversible_far_beyond_the_picture() {
    let v = camera();
    for x in -10..=30 {
        for y in -10..=20 {
            let p = at(100. * f64::from(x), 100. * f64::from(y));
            let q = v.unflatten(v.flatten(p));
            assert!((p.x - q.x).hypot(p.y - q.y) < 1e-8, "{p:?} {q:?}");
        }
    }
    let c = Calibration {
        origin_px: at(200., 900.),
        pixels_per_meter: PPM,
        angle_rad: 0.3,
        view: Some(v),
    };
    let p = at(1500., 120.);
    let q = c.pixel(c.world(p).unwrap()).unwrap();
    assert!((p.x - q.x).hypot(p.y - q.y) < 1e-8);
    // The browser draws with its own copy of this mapping. Same numbers there.
    let f = v.flatten(at(1800., 100.));
    assert!(
        (f.x - 1_765.121_041_398).abs() < 1e-6 && (f.y - 118.269_930_696).abs() < 1e-6,
        "{f:?}"
    );
}

#[test]
fn constant_speed_reads_as_constant_everywhere() {
    let mut s = lab(still);
    let (lo, hi) = speeds(&s);
    assert!(hi / lo > 1.08, "the uncorrected picture must be uneven");
    straighten(&mut s);
    let (lo, hi) = speeds(&s);
    assert!(
        (lo - 0.5).abs() < 0.002 && (hi - 0.5).abs() < 0.002,
        "{lo} {hi}"
    );
    let v = calibration(&s).view.unwrap();
    let c = camera();
    assert!((v.tilt_x - c.tilt_x).abs() < 0.003, "{v:?}");
    let report = s.view_report().unwrap();
    assert!(report.edges_px[0].before > 2. && report.edges_px[0].after < 0.1);
    assert_eq!(report.lengths.len(), 3);
    assert!(report.lengths.iter().all(|l| l.after.abs() < 0.002));
    assert!(report.lengths[0].before < -0.03 && report.lengths[2].before > 0.03);
}

#[test]
fn pixel_errors_in_the_guides_stay_small() {
    let mut s = lab(still);
    let mut e = edge(0, 730., still(0));
    for (i, p) in e.points.iter_mut().enumerate() {
        p.y += 0.6 * (i as f64 * 1.7).sin();
    }
    // A stretch where the trace followed something else.
    for p in &mut e.points[60..66] {
        p.y += 9.;
    }
    s.add_edge(e).unwrap();
    for (i, x) in [60., 1640.].into_iter().enumerate() {
        let Edit::AddLength { frame, mut a, b } = length(i, x, 690., still(0)) else {
            unreachable!()
        };
        a.x += [1., -1.][i];
        s.edit(Edit::AddLength { frame, a, b }).unwrap();
    }
    let (lo, hi) = speeds(&s);
    assert!(hi / lo < 1.025, "{lo} {hi}");
}

#[test]
fn guides_are_reversible_edits_that_keep_raw_clicks() {
    let mut s = lab(still);
    let plain = s.experiment().clone();
    let start = stored(&s);
    assert!(!start.contains("view"));
    let revision = s.history().revision;
    straighten(&mut s);
    let fixed = s.experiment().clone();
    assert_eq!(s.history().revision, revision + 4);
    assert_eq!(fixed.tracks[0].marks, plain.tracks[0].marks);
    assert_eq!(fixed.ruler, plain.ruler);
    assert_eq!(
        calibration(&s).origin_px,
        plain.calibration.unwrap().origin_px
    );
    let ruler = fixed.ruler.unwrap();
    let c = calibration(&s);
    let (a, b) = (c.world(ruler.a).unwrap(), c.world(ruler.b).unwrap());
    assert!(((a.x - b.x).hypot(a.y - b.y) - 1.).abs() < 1e-12);

    // Reopening keeps the same numbers, without fitting again.
    let text = stored(&s);
    let again = Session::load(serde_json::from_str(&text).unwrap()).unwrap();
    assert_eq!(stored(&again), text);

    for _ in 0..4 {
        s.edit(Edit::Undo).unwrap();
    }
    assert_eq!(stored(&s), start);
    for _ in 0..4 {
        s.edit(Edit::Redo).unwrap();
    }
    assert_eq!(stored(&s), text);

    // Other calibration edits cannot change or drop the correction.
    s.edit(Edit::SetCalibration {
        calibration: Some(Calibration {
            view: None,
            origin_px: at(300., 700.),
            ..c
        }),
    })
    .unwrap();
    assert_eq!(calibration(&s).view, c.view);
    s.edit(Edit::Undo).unwrap();

    // Removing every guide returns the axes and scale to where they started.
    for _ in 0..3 {
        s.edit(Edit::RemoveGuide {
            kind: GuideKind::Length,
            index: 0,
        })
        .unwrap();
    }
    s.edit(Edit::RemoveGuide {
        kind: GuideKind::Edge,
        index: 0,
    })
    .unwrap();
    let (now, then) = (calibration(&s), plain.calibration.unwrap());
    assert!(now.view.is_none() && s.experiment().view_guides.is_none());
    assert!((now.angle_rad - then.angle_rad).abs() < 1e-12);
    assert_eq!(now.pixels_per_meter, then.pixels_per_meter);
    s.edit(Edit::Undo).unwrap();
    s.edit(Edit::ClearView).unwrap();
    assert!((calibration(&s).angle_rad - then.angle_rad).abs() < 1e-12);

    straighten(&mut s);
    s.edit(Edit::SetCalibration { calibration: None }).unwrap();
    assert!(s.experiment().view_guides.is_none());
}

#[test]
fn bad_guides_change_nothing() {
    let mut s = lab(still);
    let before = stored(&s);
    let revision = s.history().revision;
    let mut bad = |edit| assert!(matches!(s.edit(edit), Err(Error::View(_))));
    bad(Edit::AddLength {
        frame: 0,
        a: at(5., 5.),
        b: at(6., 5.),
    });
    bad(Edit::AddLength {
        frame: FRAMES,
        a: at(5., 5.),
        b: at(90., 5.),
    });
    bad(Edit::AddLength {
        frame: 0,
        a: at(-5., 5.),
        b: at(90., 5.),
    });
    bad(Edit::RemoveGuide {
        kind: GuideKind::Edge,
        index: 0,
    });
    let mut e = edge(0, 730., still(0));
    e.points.truncate(3);
    assert!(s.add_edge(e).is_err());
    // A curve that no lens could make out of a straight line.
    let circle = (0..100)
        .map(|i| {
            let t = f64::from(i) * 0.06;
            at(960. + 400. * t.cos(), 540. + 400. * t.sin())
        })
        .collect();
    let r = s.add_edge(EdgeGuide {
        frame: 0,
        points: circle,
    });
    assert!(matches!(r, Err(Error::View(_))), "{:?}", s.view_report());
    assert_eq!(s.history().revision, revision);
    assert_eq!(stored(&s), before);

    let mut s = lab(still);
    s.edit(Edit::SetCalibration { calibration: None }).unwrap();
    assert!(matches!(
        s.edit(length(0, 60., 690., still(0))),
        Err(Error::View(_))
    ));
}

#[test]
fn camera_shake_and_viewing_angle_combine() {
    let shake = |i: usize| CameraPose {
        dx: 9. * (i as f64 * 1.3).sin(),
        dy: -6. * (i as f64 * 0.7).sin(),
        angle_rad: 0.004 * (i as f64).sin(),
        scale: 1.,
    };
    let mut s = lab(shake);
    s.add_edge(edge(5, 730., shake(5))).unwrap();
    for (frame, x) in [(3, 60.), (8, 900.), (16, 1640.)] {
        s.edit(length(frame, x, 690., shake(frame))).unwrap();
    }
    let shaky = calibration(&s);
    s.set_camera_motion(CameraMotion {
        reference: 0,
        poses: (0..FRAMES).map(|i| Some(shake(i))).collect(),
        region: None,
    })
    .unwrap();
    assert_ne!(
        calibration(&s).view,
        shaky.view,
        "refit once shake is known"
    );
    let (lo, hi) = speeds(&s);
    assert!(
        (lo - 0.5).abs() < 0.002 && (hi - 0.5).abs() < 0.002,
        "{lo} {hi}"
    );
    // One undo takes back both, because they were one action.
    s.edit(Edit::Undo).unwrap();
    assert!(s.experiment().camera_motion.is_none());
    assert_eq!(calibration(&s), shaky);
}
