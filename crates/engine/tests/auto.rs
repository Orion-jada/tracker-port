use FitTarget::*;
use Motion::*;
use std::f64::consts::TAU;
use tracker_engine::{
    AutoFit, AutoRequest, CurveParameters, Edit, FitTarget, Mark, Media, Motion, Point, Session,
    Timestamp,
};

/// Repeatable Gaussian-like jitter, in pixels, without another dependency.
struct Noise(u64);
impl Noise {
    fn next(&mut self) -> f64 {
        (0..12)
            .map(|_| {
                self.0 = self
                    .0
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                (self.0 >> 33) as f64 / (1_u64 << 31) as f64
            })
            .sum::<f64>()
            - 6.
    }
}

const SCALE: f64 = 500.;

fn lab(count: usize, fps: i64, jitter: f64, position: impl Fn(f64) -> Option<Point>) -> Session {
    let mut noise = Noise(7);
    let timestamps = (0..count as i64)
        .map(|ticks| Timestamp {
            ticks,
            scale: fps as _,
        })
        .collect();
    let marks: Vec<_> = (0..count)
        .filter_map(|frame| {
            let p = position(frame as f64 / fps as f64)?;
            Some(Mark {
                frame,
                pixel: Point {
                    x: 2000. + SCALE * p.x + jitter * noise.next(),
                    y: 2000. - SCALE * p.y + jitter * noise.next(),
                },
            })
        })
        .collect();
    let mut s = Session::new(Media {
        width: 4000,
        height: 4000,
        timestamps,
    })
    .unwrap();
    let a = Point { x: 2000., y: 2000. };
    s.edit(Edit::Calibrate {
        a,
        b: Point {
            x: 2000. + SCALE,
            ..a
        },
        length_m: 1.,
        origin_px: a,
        angle_rad: 0.,
    })
    .unwrap();
    s.place_many(1, &marks).unwrap();
    s
}

fn fit(s: &Session, target: FitTarget) -> AutoFit {
    s.mechanics(&[1])
        .unwrap()
        .auto_fit(AutoRequest {
            target,
            first: 0,
            last: usize::MAX,
        })
        .unwrap()
}
fn motions(f: &AutoFit) -> Vec<Motion> {
    f.segments.iter().map(|s| s.motion).collect()
}
fn slope(f: &AutoFit, k: usize) -> (f64, f64) {
    match &f.segments[k].fit.parameters {
        CurveParameters::Polynomial(p) => (p.c1, p.slope_se.unwrap()),
        _ => panic!("expected a polynomial"),
    }
}
fn near(a: f64, b: f64, within: f64) {
    assert!((a - b).abs() <= within, "{a} is not within {within} of {b}");
}
fn along_x(x: f64) -> Option<Point> {
    Some(Point { x, y: 0. })
}

/// Rest, a 0.1 s push, friction, an elastic-looking collision, more friction, rest.
fn cart(t: f64) -> f64 {
    let pieces = [
        (0.5, 0., 0.),
        (0.1, 0., 6.),
        (1., 0.6, -0.1),
        (1.5, 0.2, -0.08),
        (1., 0., 0.),
    ];
    let mut x = 0.;
    let mut left = t;
    for (duration, v, a) in pieces {
        let h = left.min(duration);
        x += h * (v + 0.5 * a * h);
        left -= h;
        if left <= 0. {
            break;
        }
    }
    x
}

#[test]
fn cart_push_collision_and_stop() {
    for jitter in [0., 0.1, 0.3] {
        let s = lab(490, 120, jitter, |t| along_x(cart(t)));
        let f = fit(&s, Vx);
        assert_eq!(
            motions(&f),
            [
                Rest,
                ConstantAcceleration,
                ConstantAcceleration,
                ConstantAcceleration,
                Rest
            ],
            "jitter {jitter}: {f:#?}"
        );
        for (seg, start) in f.segments.iter().zip([0., 0.5, 0.6, 1.6, 3.1]) {
            near(seg.start_s, start, 0.025);
        }
        // A 12 frame push is known only roughly, and the error must say so.
        let (push, se) = slope(&f, 1);
        near(push, 6., 0.6);
        if jitter > 0.1 {
            assert!((push - 6.).abs() < 3. * se && se > 0.05, "{push} ± {se}");
        }
        for (k, a) in [(2, -0.1), (3, -0.08)] {
            let (value, se) = slope(&f, k);
            near(value, a, 0.012);
            assert!((0. ..0.02).contains(&se));
        }
        // Friction starts without a kick. The collision takes away 0.3 m/s.
        assert!(f.segments[2].jump.is_none());
        near(f.segments[3].jump.unwrap(), -0.3, 0.02);
        assert!(f.r_squared.unwrap() > 0.9);
    }
}

#[test]
fn position_and_velocity_agree_and_stay_connected() {
    let s = lab(490, 120, 0.2, |t| along_x(cart(t)));
    let (x, v) = (fit(&s, X), fit(&s, Vx));
    assert_eq!(motions(&x), motions(&v));
    let at = |f: &AutoFit, k: usize, t: f64| match &f.segments[k].fit.parameters {
        CurveParameters::Polynomial(p) => {
            let u = t - p.reference_s;
            p.c0 + u * (p.c1 + u * p.c2)
        }
        _ => unreachable!(),
    };
    for k in 1..x.segments.len() {
        let t = x.segments[k].start_s;
        assert_eq!(x.segments[k - 1].end_s, t);
        near(at(&x, k, t), at(&x, k - 1, t), 1e-6);
        let change = at(&v, k, t) - at(&v, k - 1, t);
        near(change, v.segments[k].jump.unwrap_or(0.), 1e-5);
    }
}

#[test]
fn bouncing_ball_keeps_gravity_on_every_arc() {
    // Leaves the floor at 3 m/s, loses 30% of its speed per bounce.
    let height = |t: f64| {
        let (mut t, mut v) = (t, 3.);
        while t > 2. * v / 9.81 {
            t -= 2. * v / 9.81;
            v *= 0.7;
        }
        v * t - 4.905 * t * t
    };
    let s = lab(130, 100, 0.3, |t| {
        Some(Point {
            x: 0.4 * t,
            y: height(t),
        })
    });
    let f = fit(&s, Vy);
    assert_eq!(motions(&f), [ConstantAcceleration; 3], "{f:#?}");
    for k in 0..3 {
        near(slope(&f, k).0, -9.81, 0.25);
    }
    near(f.segments[1].jump.unwrap(), 3. * 1.7, 0.15);
    // The bounce leaves the horizontal motion alone.
    let f = fit(&s, Vx);
    assert_eq!(motions(&f), [ConstantVelocity], "{f:#?}");
}

#[test]
fn spring_is_an_oscillation_after_release() {
    let x = |t: f64| 0.2 * (TAU * 1.25 * (t - 0.4).max(0.)).cos();
    let s = lab(240, 60, 0.3, |t| along_x(x(t)));
    let f = fit(&s, X);
    assert_eq!(motions(&f), [Rest, Oscillation], "{f:#?}");
    let CurveParameters::Sinusoidal(w) = &f.segments[1].fit.parameters else {
        panic!()
    };
    near(w.frequency_hz, 1.25, 0.01);
    near(w.amplitude, 0.2, 0.003);
    let f = fit(&s, Vx);
    let CurveParameters::Sinusoidal(w) = &f.segments[1].fit.parameters else {
        panic!()
    };
    near(w.amplitude, 0.2 * TAU * 1.25, 0.03);
}

#[test]
fn simple_motions_stay_whole() {
    for (a, v, expected) in [
        (0., 0., Rest),
        (0., 0.8, ConstantVelocity),
        (-0.7, 0.9, ConstantAcceleration),
    ] {
        for (count, fps) in [(12, 10), (90, 30), (600, 240)] {
            let s = lab(count, fps, 0.4, |t| along_x(v * t + 0.5 * a * t * t));
            assert_eq!(motions(&fit(&s, Vx)), [expected], "{a} {v} {count}");
        }
    }
}

#[test]
fn gaps_and_long_clips() {
    // Short gaps are crossed. The motion inside a long one is left unknown.
    let s = lab(300, 60, 0.2, |t| {
        let hidden = (1.0..1.1).contains(&t) || (2.0..3.0).contains(&t);
        (!hidden).then_some(Point { x: 0.5 * t, y: 0. })
    });
    let f = fit(&s, Vx);
    assert_eq!(motions(&f), [ConstantVelocity; 2]);
    assert!(f.segments[0].end_s < 2. && f.segments[1].start_s >= 3.);
    assert!(f.segments[1].jump.is_none());

    let s = lab(12_000, 240, 0.2, |t| along_x(cart(t / 12.) * 3.));
    let started = std::time::Instant::now();
    let f = fit(&s, Vx);
    assert_eq!(f.segments.len(), 5, "{f:#?}");
    assert!(started.elapsed().as_secs() < 30);
}

#[test]
fn rejects_too_few_marks() {
    let s = lab(4, 30, 0., along_x);
    let r = AutoRequest {
        target: X,
        first: 0,
        last: 10,
    };
    assert!(s.mechanics(&[1]).unwrap().auto_fit(r).is_err());
}
