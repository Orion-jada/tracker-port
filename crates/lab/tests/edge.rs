//! Trace edges in drawn pictures whose exact shape is known.
use tracker_engine::{Calibration, Media, Point, Project, Session, Timestamp, View};
use tracker_lab::{EdgeLine, Error, straighten};

const W: usize = 960;
const H: usize = 540;

fn lens() -> View {
    View {
        center_px: Point { x: 480., y: 270. },
        radius_px: 480.,
        k1: -0.05,
        k2: 0.03,
        tilt_x: 0.,
        tilt_y: 0.,
    }
}

/// A bright track with a second, bolder edge below, partly behind a hand.
fn picture(hand: std::ops::Range<usize>) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 * W * H);
    let mut noise = 7_u32;
    for y in 0..H {
        for x in 0..W {
            let mut sum = 0.;
            for (dx, dy) in [(-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)] {
                let p = lens().flatten(Point {
                    x: x as f64 + dx,
                    y: y as f64 + dy,
                });
                let from_track = p.y - (430. - 0.015 * p.x);
                sum += if hand.contains(&x) && y > 300 {
                    170.
                } else if from_track < 0. {
                    70.
                } else if from_track < 14. {
                    150.
                } else {
                    20.
                };
            }
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let v = sum / 4. + f64::from(noise % 9) - 4.;
            // Colored, so a swapped channel order would show.
            out.extend([v * 0.9, v, (v * 1.05).min(255.), 255.].map(|c| c as u8));
        }
    }
    out
}
fn lab() -> Session {
    let mut p = Project::new(Media {
        width: W as u32,
        height: H as u32,
        timestamps: (0..3).map(|ticks| Timestamp { ticks, scale: 30 }).collect(),
    })
    .unwrap();
    p.calibration = Some(Calibration {
        origin_px: Point { x: 100., y: 400. },
        pixels_per_meter: 300.,
        angle_rad: 0.,
        view: None,
    });
    Session::load(p.try_into().unwrap()).unwrap()
}
fn line(ay: f64, by: f64) -> EdgeLine {
    EdgeLine {
        frame: 1,
        a: Point { x: 40., y: ay },
        b: Point { x: 920., y: by },
    }
}
fn track(x: f64) -> f64 {
    lens()
        .unflatten(Point {
            x,
            y: 430. - 0.015 * x,
        })
        .y
}

#[test]
fn follow_the_bent_edge_from_a_rough_drag() {
    for (hand, wobble) in [(0..0, 0.), (0..0, 3.), (0..0, -3.), (380..520, 2.)] {
        let mut s = lab();
        let image = picture(hand);
        straighten(
            &mut s,
            &image,
            line(track(40.) + wobble, track(920.) - wobble),
        )
        .unwrap();
        let guides = s.experiment().view_guides.clone().unwrap();
        let edge = &guides.edges[0];
        assert_eq!(edge.frame, 1);
        let mut off: Vec<_> = edge
            .points
            .iter()
            .map(|&p| {
                let q = lens().flatten(p);
                (q.y - (430. - 0.015 * q.x)).abs()
            })
            .collect();
        off.sort_by(f64::total_cmp);
        assert!(
            off[off.len() / 2] < 0.2 && off[off.len() - 1] < 1.,
            "{off:?}"
        );
        let report = s.view_report().unwrap().edges_px[0];
        assert!(report.before > 1.5 && report.after < 0.5, "{report:?}");

        // Native frames are BGRA, browser frames RGBA. Same trace from both.
        let mut swapped = image;
        for p in swapped.as_chunks_mut::<4>().0 {
            p.swap(0, 2);
        }
        let mut other = lab();
        straighten(
            &mut other,
            &swapped,
            line(track(40.) + wobble, track(920.) - wobble),
        )
        .unwrap();
        assert_eq!(other.experiment().view_guides, Some(guides));
    }
}

#[test]
fn refuse_lines_without_an_edge() {
    let mut s = lab();
    let image = picture(0..0);
    let blank = vec![90; image.len()];
    let short = EdgeLine {
        frame: 0,
        a: Point { x: 40., y: 420. },
        b: Point { x: 90., y: 420. },
    };
    for (image, line) in [
        (&blank, line(420., 420.)),
        (&image, line(100., 110.)),
        (&image, short),
        (&image, line(420., 541.)),
    ] {
        assert!(matches!(
            straighten(&mut s, image, line),
            Err(Error::Guide(_))
        ));
    }
    assert!(straighten(&mut s, &image[4..], line(420., 420.)).is_err());
    assert_eq!(s.history().revision, 0);
    assert!(s.experiment().view_guides.is_none());
}
