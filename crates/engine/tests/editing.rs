use tracker_engine::{Edit::*, Error, Mark, Media, Point, Session, Timestamp};

fn point(x: f64, y: f64) -> Point {
    Point { x, y }
}
fn lab() -> Session {
    let mut s = Session::new(Media {
        width: 200,
        height: 200,
        timestamps: (0..9).map(|ticks| Timestamp { ticks, scale: 1 }).collect(),
    })
    .unwrap();
    s.edit(Calibrate {
        a: point(1., 0.),
        b: point(11., 0.),
        origin_px: point(100., 100.),
        angle_rad: 0.,
        length_m: 1.,
    })
    .unwrap();
    s
}

#[test]
fn grouped_edits_are_atomic_and_branch_after_undo() {
    let mut s = lab();
    s.edit(Place {
        track: 1,
        frame: 1,
        pixel: point(2., 3.),
    })
    .unwrap();
    s.mark_saved();
    let batch = [
        Mark {
            frame: 1,
            pixel: point(5., 6.),
        },
        Mark {
            frame: 3,
            pixel: point(10., 4.),
        },
    ];
    s.place_many(1, &batch).unwrap();
    assert!(s.history().dirty);
    let prev = s.history().revision;
    assert!(
        s.place_many(
            1,
            &[
                Mark {
                    frame: 1,
                    pixel: point(5., 7.)
                },
                Mark {
                    frame: 4,
                    pixel: point(201., 0.)
                }
            ]
        )
        .is_err()
    );
    assert_eq!(s.history().revision, prev);
    assert_eq!(s.track(1).unwrap().marks, batch);
    s.edit(Undo).unwrap();
    assert!(!s.history().dirty);
    assert_eq!(s.track(1).unwrap().pixel(1), Some(point(2., 3.)));
    assert_eq!(s.track(1).unwrap().pixel(3), None);
    s.edit(Redo).unwrap();
    assert_eq!(s.track(1).unwrap().marks, batch);
    s.edit(Undo).unwrap();
    s.edit(Erase { track: 1, frame: 1 }).unwrap();
    assert!(s.track(1).unwrap().marks.is_empty());
    assert!(s.edit(Redo).is_err());
    assert!(s.history().dirty);
    assert!(s.edit(DeleteTrack { id: 1 }).is_err());
}

#[test]
fn clip_and_calibration_never_destroy_observations() {
    let mut s = lab();
    s.edit(Place {
        track: 1,
        frame: 1,
        pixel: point(110., 90.),
    })
    .unwrap();
    let mut clip = s.experiment().clip;
    clip.stride = 2;
    s.edit(SetClip { clip }).unwrap();
    assert_eq!(clip.next(0), Some(2));
    assert_eq!(clip.next(8), None);
    assert!(
        s.edit(Place {
            track: 1,
            frame: 1,
            pixel: point(22., 45.)
        })
        .is_err()
    );
    assert!(
        s.analyze(1)
            .unwrap()
            .samples
            .iter()
            .all(|r| r.position_m.is_none())
    );
    s.edit(Undo).unwrap();
    assert_eq!(
        s.analyze(1).unwrap().samples[1].position_m,
        Some(point(1., 1.))
    );
    assert!(
        s.edit(Calibrate {
            a: point(1., 1.),
            b: point(1., 1.),
            length_m: 1.,
            origin_px: point(1., 1.),
            angle_rad: 0.
        })
        .is_err()
    );
    s.edit(SetCalibration { calibration: None }).unwrap();
    assert!(s.analyze(1).is_err());
    s.edit(Undo).unwrap();
    assert_eq!(s.track(1).unwrap().marks.len(), 1);
}

#[test]
fn head_on_carts_have_energy_even_when_stationary_as_a_system() {
    let mut s = lab();
    s.edit(AddTrack {
        id: 2,
        name: "Cart B".into(),
        mass_kg: Some(2.),
    })
    .unwrap();
    assert!(matches!(s.mechanics(&[1, 2]), Err(Error::MissingMass)));
    s.edit(SetTrack {
        id: 1,
        name: "Cart A".into(),
        mass_kg: Some(2.),
    })
    .unwrap();
    for frame in 0..9 {
        let x = 10. * frame as f64;
        for (track, pixel) in [(1, point(10. + x, 80.)), (2, point(190. - x, 120.))] {
            s.edit(Place {
                track,
                frame,
                pixel,
            })
            .unwrap();
        }
    }
    let system = s.mechanics(&[1, 2]).unwrap();
    let row = &system.samples[4];
    assert_eq!(row.kinematics.position_m, Some(point(0., 0.)));
    assert_eq!(row.momentum_kg_m_s, Some(point(0., 0.)));
    assert_eq!(row.kinetic_j, Some(2.));
    assert_eq!(row.angular_momentum_kg_m2_s, Some(-8.));
    let area = s.mechanics(&[1]).unwrap().interval(1..=7).unwrap();
    assert_eq!(area.velocity_integral_m, point(6., 0.));
    assert_eq!(area.displacement_m, area.velocity_integral_m);
    assert_eq!(area.impulse_kg_m_s, Some(point(0., 0.)));
    s.edit(Clear { track: 2 }).unwrap();
    assert!(s.mechanics(&[1, 2]).unwrap().interval(1..=7).is_err());
    s.edit(DeleteTrack { id: 1 }).unwrap();
    s.edit(Undo).unwrap();
    s.edit(Undo).unwrap();
    assert_eq!(s.track(2).unwrap().marks.len(), 9);
    assert_eq!(s.mechanics(&[1, 2]).unwrap().csv().lines().count(), 10);
    assert!(s.mechanics(&[1, 1]).is_err());
}

#[test]
fn invalid_metadata_and_impossible_time_ranges_are_rejected() {
    let mut s = lab();
    let clip = s.experiment().clip;
    assert!(
        s.edit(SetClip {
            clip: tracker_engine::Clip { t0_s: 1e99, ..clip }
        })
        .is_err()
    );
    assert!(
        s.edit(AddTrack {
            id: 1,
            name: "copy".into(),
            mass_kg: None
        })
        .is_err()
    );
    assert!(
        s.edit(SetTrack {
            id: 1,
            name: String::new(),
            mass_kg: Some(-1.)
        })
        .is_err()
    );
    assert!(
        s.edit(SetTrack {
            id: 1,
            name: "x".into(),
            mass_kg: Some(f64::INFINITY)
        })
        .is_err()
    );
}

#[test]
fn rotating_marker_crosses_angle_wrap_and_resets_at_origin() {
    let mut s = lab();
    for frame in 0..9 {
        let theta = 2.8 + frame as f64 * 0.4;
        s.edit(Place {
            track: 1,
            frame,
            pixel: point(100. + 40. * theta.cos(), 100. - 40. * theta.sin()),
        })
        .unwrap();
    }
    let motion = s.mechanics(&[1]).unwrap();
    assert!((motion.samples[4].angle_rad.unwrap() - 4.4).abs() < 1e-9);
    assert!((motion.samples[4].omega_rad_s.unwrap() - 0.4).abs() < 1e-9);
    assert!(motion.samples[4].alpha_rad_s2.unwrap().abs() < 1e-9);
    s.edit(Place {
        track: 1,
        frame: 4,
        pixel: point(100., 100.),
    })
    .unwrap();
    let motion = s.mechanics(&[1]).unwrap();
    assert!(motion.samples[4].angle_rad.is_none());
    assert!(motion.samples[5].omega_rad_s.is_none());
    assert!(motion.samples[5].angle_rad.unwrap() < 0.);
}

#[test]
fn multi_object_tracking_validates_and_reverts_together() {
    let mut s = lab();
    s.edit(AddTrack {
        id: 2,
        name: "Cart B".into(),
        mass_kg: None,
    })
    .unwrap();
    let a = [(
        Mark {
            frame: 2,
            pixel: point(5., 4.),
        },
        0.8,
    )];
    let b = [(
        Mark {
            frame: 2,
            pixel: point(20., 8.),
        },
        0.9,
    )];
    s.place_many(
        2,
        &[Mark {
            frame: 3,
            pixel: point(4., 7.),
        }],
    )
    .unwrap();
    s.mark_saved();
    let rev = s.history().revision;
    let duplicate = [(
        Mark {
            frame: 3,
            pixel: point(8., 4.),
        },
        0.75,
    )];
    assert!(
        s.place_automatic_batch([(1, &a[..]), (2, &duplicate[..])])
            .is_err()
    );
    assert!(s.place_automatic_batch([(1, &a[..]), (1, &b[..])]).is_err());
    assert_eq!(s.history().revision, rev);
    assert!(s.track(1).unwrap().marks.is_empty());
    s.place_automatic_batch([(1, &a[..]), (2, &b[..])]).unwrap();
    assert_eq!(s.history().revision, rev + 1);
    s.edit(Undo).unwrap();
    assert!(!s.history().dirty);
    assert!(s.track(1).unwrap().automatic.is_empty());
    assert!(s.track(2).unwrap().automatic.is_empty());
    assert_eq!(s.track(2).unwrap().pixel(3), Some(point(4., 7.)));
    s.edit(Redo).unwrap();
    assert_eq!(s.track(1).unwrap().automatic[&2], 0.8);
    assert_eq!(s.track(2).unwrap().automatic[&2], 0.9);
}

#[test]
fn automatic_mark_correction_and_history() {
    let mut s = lab();
    let mark = Mark {
        frame: 3,
        pixel: point(72., 83.),
    };
    s.place_automatic(1, &[(mark, 0.8)]).unwrap();
    assert!(s.place_automatic(1, &[(mark, 0.9)]).is_err());
    s.place_many(1, &[mark]).unwrap();
    assert!(s.track(1).unwrap().automatic.is_empty());
    s.edit(Undo).unwrap();
    assert_eq!(s.track(1).unwrap().automatic[&3], 0.8);
    s.edit(Undo).unwrap();
    assert!(s.track(1).unwrap().marks.is_empty());
    assert!(s.track(1).unwrap().automatic.is_empty());
}
