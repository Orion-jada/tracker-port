//! Infer elapsed lab time for a rendered iPhone movie with one speed ramp.
//! Presentation timestamps always remain the decoder's frame identities.
use serde::{Deserialize, Serialize};
use tracker_engine::{Media, Timestamp};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IphoneTiming {
    pub estimated_capture_fps: u32,
    /// Inclusive frame range inside the constant slow-motion section.
    pub first_slow: usize,
    pub last_slow: usize,
    pub presentation: Vec<Timestamp>,
}

impl IphoneTiming {
    pub(crate) fn validate(&self, media: &Media) -> crate::Result<()> {
        let pts = &self.presentation;
        if !matches!(self.estimated_capture_fps, 120 | 240)
            || self.first_slow == 0
            || self.first_slow >= self.last_slow
            || self.last_slow >= pts.len().saturating_sub(1)
            || pts.len() != media.timestamps.len()
            || pts
                .iter()
                .any(|t| t.scale <= 0 || t.ticks.unsigned_abs() >= (1 << 53))
            || pts.windows(2).any(|pair| pair[1].elapsed(pair[0]) <= 0.)
        {
            return Err(crate::Error::Invalid("invalid iPhone timing map"));
        }
        Ok(())
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn correct(media: &mut Media, clock: &[f64]) -> Option<IphoneTiming> {
    const EDGE: usize = 12;
    const SCALE: i32 = 120_000_000;
    let pts = &media.timestamps;
    let seconds = |t: Timestamp| t.ticks as f64 / t.scale as f64;
    // Only a flattened 30 fps export. Native high-rate files and irregular
    // frame times already have a usable clock. Never correct either twice.
    if pts.len() < 30
        || clock.len() < 60
        || pts
            .windows(2)
            .any(|p| (p[1].elapsed(p[0]) * 30. - 1.).abs() > 0.005)
        || clock.iter().any(|v| !v.is_finite())
        || (clock[0] - seconds(pts[0])).abs() > 0.04
        || (clock.last()? - seconds(*pts.last()?)).abs() > 0.04
    {
        return None;
    }
    let gaps: Vec<_> = clock.windows(2).map(|s| s[1] - s[0]).collect();
    // A long uniformly spaced track alone cannot distinguish an ordinary
    // recording from a trim of the slow section. Require both normal ends.
    let fps = [120u32, 240].into_iter().find(|&rate| {
        gaps[..EDGE]
            .iter()
            .chain(&gaps[gaps.len() - EDGE..])
            .all(|&d| (d * rate as f64 - 1.).abs() < 0.05)
    })?;
    let ratio = fps as f64 / 30.;
    let slow = |d: &f64| (d * 30. - 1.).abs() < 0.04;
    let first = gaps.iter().position(slow)?;
    let last = gaps.iter().rposition(slow)?;
    if last - first < 24 || !gaps[first..=last].iter().all(slow) {
        return None;
    }
    // A single monotone ramp on either side, allowing for time-quantization
    // noise. Reject edits with gaps, cuts or multiple conflicting rates.
    let mut prior = 1.;
    for (i, &d) in gaps.iter().enumerate() {
        let stretch = d * fps as f64;
        if !(0.95..=ratio * 1.04).contains(&stretch)
            || (i < first && stretch < prior * 0.92)
            || (i > last && stretch > prior * 1.08)
        {
            return None;
        }
        prior = stretch;
    }

    // Integrate inverse playback stretch at presentation times. Snap the two
    // flat sections to their nominal rates to prevent sensor clock jitter from
    // appearing as acceleration. The transitions remain piecewise linear.
    let speed = |i: usize| {
        let Some(&gap) = gaps.get(i) else { return 1. };
        if slow(&gap) {
            1. / ratio
        } else if gap * fps as f64 <= 1.05 {
            1.
        } else {
            1. / (gap * fps as f64)
        }
    };
    let mut j = 0;
    let mut elapsed = clock[0] - seconds(pts[0]);
    let mut corrected = Vec::with_capacity(pts.len());
    for &t in pts {
        let t = seconds(t);
        while j < gaps.len() && clock[j + 1] <= t {
            elapsed += gaps[j] * speed(j);
            j += 1;
        }
        let lab_s = elapsed + (t - clock[j]) * speed(j);
        corrected.push(Timestamp {
            ticks: (lab_s * SCALE as f64).round() as i64,
            scale: SCALE,
        });
    }
    let first_slow = pts.partition_point(|&t| seconds(t) < clock[first] - 1e-9);
    let last_slow = pts
        .partition_point(|&t| seconds(t) <= clock[last + 1] + 1e-9)
        .checked_sub(1)?;
    if first_slow == 0 || last_slow <= first_slow || last_slow + 1 >= pts.len() {
        return None;
    }
    Some(IphoneTiming {
        estimated_capture_fps: fps,
        first_slow,
        last_slow,
        presentation: std::mem::replace(&mut media.timestamps, corrected),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn movie() -> Media {
        Media {
            width: 640,
            height: 480,
            timestamps: (0..=120)
                .map(|ticks| Timestamp { ticks, scale: 30 })
                .collect(),
        }
    }
    fn clock(fps: usize) -> Vec<f64> {
        (0..fps)
            .map(|n| n as f64 / fps as f64)
            .chain((0..60).map(|n| 1. + n as f64 / 30.))
            .chain((0..=fps).map(|n| 3. + n as f64 / fps as f64))
            .collect()
    }
    #[test]
    fn both_edges_keep_real_time_and_manual_override_wins() {
        use tracker_engine::{Edit, Session};
        for fps in [120, 240] {
            let mut media = movie();
            let info = correct(&mut media, &clock(fps)).unwrap();
            assert_eq!(info.presentation, movie().timestamps);
            assert_eq!((info.first_slow, info.last_slow), (30, 90));
            let mut lab = Session::new(media).unwrap();
            let slow = 60. / fps as f64;
            for (frame, t) in [(30, 1.), (90, 1. + slow), (120, 2. + slow)] {
                assert!((lab.time_at(frame).unwrap() - t).abs() < 1e-8);
            }
            let mut clip = lab.experiment().clip;
            clip.start = 30;
            clip.stride = 3;
            clip.t0_s = -0.5;
            lab.edit(Edit::SetClip { clip }).unwrap();
            assert!((lab.time_at(90).unwrap() + 0.5 - slow).abs() < 1e-8);
            clip.capture_fps = Some(30.);
            lab.edit(Edit::SetClip { clip }).unwrap();
            assert!((lab.time_at(90).unwrap() - 1.5).abs() < 1e-8);
            lab.edit(Edit::Undo).unwrap();
            assert!((lab.time_at(90).unwrap() + 0.5 - slow).abs() < 1e-8);
        }
    }

    #[test]
    fn ambiguous_or_damaged_clocks_never_change_time() {
        let uniform: Vec<_> = (0..=120).map(|i| i as f64 / 30.).collect();
        let mut cut = clock(120);
        cut.remove(140);
        let mut invalid = clock(120);
        invalid[100] = f64::NAN;
        for times in [vec![], uniform, cut, invalid, clock(120)[10..].to_vec()] {
            let mut media = movie();
            assert!(correct(&mut media, &times).is_none());
            assert_eq!(media.timestamps, movie().timestamps);
        }
        let mut media = movie();
        media.timestamps[20].ticks += 1;
        assert!(correct(&mut media, &clock(120)).is_none());
    }

    #[test]
    fn ramp_integration_preserves_physics_and_offline_recovery() {
        use crate::Document;
        use tracker_engine::{Calibration, Edit, Point, Session};
        // 1 s normal, half a second at 2x stretch, 1 s at 4x, then
        // the mirror image. Total physical duration is 2.75 s.
        let mut ticks = vec![0.];
        for (samples, stretch) in [(120, 1.), (30, 2.), (30, 4.), (30, 2.), (120, 1.)] {
            for _ in 0..samples {
                ticks.push(ticks.last().unwrap() + stretch / 120.);
            }
        }
        let mut media = movie();
        let timing = correct(&mut media, &ticks).unwrap();
        let mut doc = Document::from_session(Session::new(media).unwrap());
        doc.iphone_timing = Some(timing);
        doc.session
            .edit(Edit::SetCalibration {
                calibration: Some(Calibration {
                    pixels_per_meter: 100.,
                    angle_rad: 0.,
                    origin_px: Point { x: 0., y: 0. },
                }),
            })
            .unwrap();
        for (frame, s) in [
            (29, 29. / 30.),
            (30, 1.),
            (31, 1. + 1. / 60.),
            (45, 1.25),
            (75, 1.5),
            (90, 1.75),
            (120, 2.75),
        ] {
            assert!((doc.session.time_at(frame).unwrap() - s).abs() < 1e-7);
            doc.session
                .edit(Edit::Place {
                    track: 1,
                    frame,
                    pixel: Point {
                        x: 200. * s,
                        y: 10.,
                    },
                })
                .unwrap();
        }
        let bytes = doc.encode().unwrap();
        let reopened = Document::decode(&bytes).unwrap();
        let velocity = reopened.session.analyze(1).unwrap().samples[30]
            .velocity_m_s
            .unwrap();
        assert!((velocity.x - 2.).abs() < 1e-5);
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("recovery.json");
        std::fs::write(&file, &bytes).unwrap();
        let restored = Document::restore(&file).unwrap();
        assert_eq!(
            restored.iphone_timing().unwrap().presentation,
            movie().timestamps
        );
        assert!((restored.session.time_at(120).unwrap() - 2.75).abs() < 1e-7);
        let mut damaged: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        damaged["iphone_timing"]["presentation"][3]["scale"] = 0.into();
        assert!(Document::decode(&serde_json::to_vec(&damaged).unwrap()).is_err());
    }
}
