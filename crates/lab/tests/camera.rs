//! Follow a table edge while most of the picture moves for its own reasons.
use tracker_engine::{CameraPose, Media, Point, Timestamp};
use tracker_lab::{CameraOptions, CameraRegion, CameraScan, Error};

const W: usize = 640;
const H: usize = 480;
const FRAMES: usize = 8;

fn shake(frame: usize) -> CameraPose {
    let t = frame as f64;
    CameraPose {
        dx: 5. * (1.1 * t).sin(),
        dy: -4. * (0.8 * t).sin(),
        angle_rad: 0.003 * t.sin(),
        scale: 1.,
    }
}
fn block(x: f64, y: f64, seed: u32) -> f64 {
    let (i, j) = ((x / 9.).floor() as i32, (y / 9.).floor() as i32);
    let mut v = seed ^ (i.wrapping_mul(73_856_093) ^ j.wrapping_mul(19_349_663)) as u32;
    v ^= v >> 13;
    v = v.wrapping_mul(1_274_126_177);
    f64::from((v ^ (v >> 16)) % 200) + 25.
}
/// Above y = 300, people drift by different amounts. Below it, a textured table.
fn picture(frame: usize) -> Vec<u8> {
    let pose = shake(frame);
    let mut out = Vec::with_capacity(4 * W * H);
    for y in 0..H {
        for x in 0..W {
            let mut sum = 0.;
            for (u, v) in [(-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)] {
                let mut p = pose.to_reference(Point {
                    x: x as f64 + u,
                    y: y as f64 + v,
                });
                if p.y < 300. {
                    let person = (p.x / 160.).floor();
                    p.x += frame as f64 * (3. - 2. * person);
                    p.y += frame as f64 * (person - 1.);
                }
                sum += block(p.x, p.y, 9);
            }
            let v = (sum / 4.) as u8;
            out.extend([v, v, v, 255]);
        }
    }
    out
}
fn media() -> Media {
    Media {
        width: W as u32,
        height: H as u32,
        timestamps: (0..FRAMES as i64)
            .map(|ticks| Timestamp { ticks, scale: 30 })
            .collect(),
    }
}
fn scan(region: Option<CameraRegion>) -> tracker_lab::Result<(tracker_engine::CameraMotion, f64)> {
    let media = media();
    let opts = CameraOptions {
        reference: 0,
        region,
    };
    let mut scan = CameraScan::new(&media, opts, &picture(0))?;
    while let Some(n) = scan.next_frame() {
        scan.push(&media, n, &picture(n))?;
    }
    scan.finish()
}

#[test]
fn a_box_around_the_table_recovers_the_shake() {
    let table = CameraRegion {
        x: 10,
        y: 320,
        width: 620,
        height: 150,
    };
    let (motion, steady) = scan(Some(table)).unwrap();
    assert!(steady > 0.9, "{steady}");
    assert_eq!(motion.region, Some(table));
    for (n, pose) in motion.poses.iter().enumerate() {
        for x in [0., 320., 640.] {
            let p = Point { x, y: 330. };
            let (a, b) = (pose.unwrap().to_image(p), shake(n).to_image(p));
            assert!((a.x - b.x).hypot(a.y - b.y) < 0.3, "{n} {a:?} {b:?}");
        }
    }
    let text = serde_json::to_string(&motion).unwrap();
    assert_eq!(
        serde_json::from_str::<tracker_engine::CameraMotion>(&text).unwrap(),
        motion
    );

    // People lower the share, or defeat the scan outright.
    if let Ok((motion, share)) = scan(None) {
        assert!(share < 0.75, "{share}");
        assert!(!serde_json::to_string(&motion).unwrap().contains("region"));
    }
}

#[test]
fn refuse_boxes_that_cannot_work() {
    for (x, y, width, height) in [(0, 0, 20, 20), (600, 0, 100, 100), (u32::MAX, 0, 9, 9)] {
        let region = CameraRegion {
            x,
            y,
            width,
            height,
        };
        assert!(matches!(scan(Some(region)), Err(Error::Guide(_))));
    }
}
