//! Fit translation, roll and small changes in magnification using fixed background patches. The
//! previous pose guides the search only. Errors never accumulate frame to frame.
use crate::{Error, Result, tracking::Template};
use serde::Deserialize;
pub use tracker_engine::CameraRegion;
use tracker_engine::{CameraMotion, CameraPose, Point};

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CameraOptions {
    pub reference: usize,
    pub region: Option<CameraRegion>,
}

struct Background {
    anchors: Vec<(Point, Template)>,
    baseline: f64,
    tolerance: f64,
}

// Prefer a corner over an isolated straight edge. Approximate the smaller
// eigenvalue of the gradient structure tensor via determinant / trace.
fn texture(image: &[u8], width: usize, x: usize, y: usize, step: usize) -> f64 {
    let green = |x, y| f64::from(image[4 * (y * width + x) + 1]);
    let (mut xx, mut yy, mut xy) = (0., 0., 0.);
    for i in 0..5 {
        for j in 0..5 {
            let u = x + (i * step) - 2 * step;
            let v = y + (j * step) - 2 * step;
            let dx = green(u + step, v) - green(u - step, v);
            let dy = green(u, v + step) - green(u, v - step);
            xx += dx * dx;
            yy += dy * dy;
            xy += dx * dy;
        }
    }
    (xx * yy - xy * xy) / (1. + xx + yy)
}

impl Background {
    fn new(image: &[u8], width: u32, height: u32, roi: Option<CameraRegion>) -> Result<Self> {
        let r = roi.unwrap_or(CameraRegion {
            x: 0,
            y: 0,
            width,
            height,
        });
        let radius = (width.min(height) / 130).clamp(6, 16);
        if !r.fits(width, height) || r.width < 6 * radius || r.height < 6 * radius {
            return Err(Error::Guide("draw a larger box, inside the picture"));
        }
        let (w, h) = (width as usize, height as usize);
        let nx = (r.width / (2 * radius)).min(10);
        let ny = (r.height / (2 * radius)).min(6);
        let step = (radius as usize / 4).max(1);
        let mut anchors = Vec::new();
        for j in 0..ny {
            for i in 0..nx {
                let left = r.x + i * r.width / nx;
                let top = r.y + j * r.height / ny;
                let sx = left + radius;
                let sy = top + radius;
                let ex = r.x + (i + 1) * r.width / nx - radius;
                let ey = r.y + (j + 1) * r.height / ny - radius;
                let mut best = (600., Point { x: 0., y: 0. });
                for y in (sy..=ey).step_by(step * 2) {
                    for x in (sx..=ex).step_by(step * 2) {
                        let v = texture(image, w, x as usize, y as usize, step);
                        if v > best.0 {
                            best = (
                                v,
                                Point {
                                    x: x as f64,
                                    y: y as f64,
                                },
                            );
                        }
                    }
                }
                if best.0 > 600.
                    && let Ok(patch) = Template::new(image, w, h, best.1, radius as i32)
                {
                    anchors.push((best.1, patch));
                }
            }
        }
        if anchors.len() < 6 {
            return Err(Error::Guide(
                "there is too little detail to follow there. Choose a larger area with marks, edges or texture",
            ));
        }
        Ok(Self {
            anchors,
            baseline: 0.23 * f64::from(r.width.max(r.height)),
            tolerance: (f64::from(width.max(height)) / 1500.).clamp(1.2, 3.),
        })
    }

    /// The camera's pose, and the share of background details that agree with it.
    fn locate(&self, image: &[u8], previous: CameraPose, search: i32) -> Option<(CameraPose, f64)> {
        let matches: Vec<_> = self
            .anchors
            .iter()
            .filter_map(|(p, patch)| {
                let prediction = previous.to_image(*p);
                let (q, score) =
                    patch.search(prediction, search, |x, y, cap| patch.cost(image, x, y, cap))?;
                (score >= 0.45).then_some((*p, q))
            })
            .collect();
        let needed = 5
            .max(self.anchors.len().div_ceil(5))
            .max(matches.len().div_ceil(2));
        let pose = consensus(&matches, self.baseline, self.tolerance, needed)?;
        let limit = self.tolerance * self.tolerance;
        let agree = matches.iter().filter(|&&m| residual(pose, m) <= limit);
        Some((pose, agree.count() as f64 / self.anchors.len() as f64))
    }
}

fn residual(pose: CameraPose, (p, q): (Point, Point)) -> f64 {
    let a = pose.to_image(p);
    (a.x - q.x).powi(2) + (a.y - q.y).powi(2)
}

// Fit a similarity transform, keeping the two axis scales equal. Reject moving
// foreground matches using widely separated pairs, then refit all inliers.
fn consensus(
    matches: &[(Point, Point)],
    baseline: f64,
    tol: f64,
    needed: usize,
) -> Option<CameraPose> {
    if matches.len() < needed {
        return None;
    }
    let tol2 = tol * tol;
    let mut best = None;
    let mut best_count = 0;
    let mut best_error = f64::INFINITY;
    for (i, &(a, b)) in matches.iter().enumerate() {
        for &(p, q) in &matches[..i] {
            let (x, y, u, v) = (p.x - a.x, p.y - a.y, q.x - b.x, q.y - b.y);
            let length = x.hypot(y);
            let scale = u.hypot(v) / length;
            if length < baseline || !(0.95..=1.05).contains(&scale) {
                continue;
            }
            let angle_rad = (x * v - y * u).atan2(x * u + y * v);
            if angle_rad.abs() > 0.15 {
                continue;
            }
            let (s, c) = angle_rad.sin_cos();
            let (s, c) = (s * scale, c * scale);
            let pose = CameraPose {
                scale,
                angle_rad,
                dx: b.x - c * a.x + s * a.y,
                dy: b.y - s * a.x - c * a.y,
            };
            let mut count = 0;
            let mut error = 0.;
            for &(r, t) in matches {
                let d = (c * r.x - s * r.y + pose.dx - t.x).powi(2)
                    + (s * r.x + c * r.y + pose.dy - t.y).powi(2);
                if d <= tol2 {
                    count += 1;
                    error += d;
                }
            }
            if count > best_count || (count == best_count && error < best_error) {
                best = Some(pose);
                best_count = count;
                best_error = error;
            }
        }
    }
    if best_count < needed {
        return None;
    }
    let mut pose = best?;
    for _ in 0..2 {
        let inliers: Vec<_> = matches
            .iter()
            .copied()
            .filter(|&m| residual(pose, m) <= tol2)
            .collect();
        if inliers.len() < needed {
            return None;
        }
        let n = inliers.len() as f64;
        let mut a = Point { x: 0., y: 0. };
        let mut b = a;
        for (p, q) in &inliers {
            a.x += p.x / n;
            a.y += p.y / n;
            b.x += q.x / n;
            b.y += q.y / n;
        }
        let (mut cross, mut dot, mut spread) = (0., 0., 0.);
        for (p, q) in inliers {
            let (x, y, u, v) = (p.x - a.x, p.y - a.y, q.x - b.x, q.y - b.y);
            cross += x * v - y * u;
            dot += x * u + y * v;
            spread += x * x + y * y;
        }
        if spread < n * (baseline * 0.4).powi(2) {
            return None;
        }
        let angle_rad = cross.atan2(dot);
        let (s, c) = angle_rad.sin_cos();
        let scale = cross.hypot(dot) / spread;
        let (s, c) = (s * scale, c * scale);
        pose = CameraPose {
            scale,
            angle_rad,
            dx: b.x - c * a.x + s * a.y,
            dy: b.y - s * a.x - c * a.y,
        };
    }
    (pose.angle_rad.abs() <= 0.15
        && (0.95..=1.05).contains(&pose.scale)
        && matches
            .iter()
            .filter(|&&m| residual(pose, m) <= tol2)
            .count()
            >= needed)
        .then_some(pose)
}

#[cfg(target_os = "macos")]
impl crate::Document {
    /// A successful scan is one undoable edit. Cancelling discards all work.
    /// Returns the typical share of background details that moved together.
    pub fn stabilize(
        &mut self,
        opts: CameraOptions,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Option<f64>> {
        let media = &self.session.experiment().media;
        let reader = self.reader.as_mut().ok_or(Error::Offline)?;
        if opts.reference >= media.timestamps.len() {
            return Err(Error::Invalid("choose a reference frame in a video"));
        }
        let mut scan = CameraScan::new(media, opts, reader.frame(opts.reference)?.bgra)?;
        while let Some(frame) = scan.next_frame() {
            if cancelled() {
                return Ok(None);
            }
            scan.push(media, frame, reader.frame(frame)?.bgra)?;
        }
        if cancelled() {
            return Ok(None);
        }
        let (motion, steady) = scan.finish()?;
        self.session.set_camera_motion(motion)?;
        Ok(Some(steady))
    }
}

pub struct CameraScan {
    bg: Background,
    reference: usize,
    size: (u32, u32),
    n: usize,
    previous: CameraPose,
    missed: usize,
    poses: Vec<Option<CameraPose>>,
    region: Option<CameraRegion>,
    agreement: Vec<f64>,
}
impl CameraScan {
    pub fn new(media: &tracker_engine::Media, opts: CameraOptions, image: &[u8]) -> Result<Self> {
        let n = media.timestamps.len();
        if opts.reference >= n || n < 2 {
            return Err(Error::Invalid("choose a reference frame in a video"));
        }
        crate::check_pixels(media, image)?;
        Ok(Self {
            bg: Background::new(image, media.width, media.height, opts.region)?,
            reference: opts.reference,
            size: (media.width, media.height),
            n,
            previous: CameraPose::default(),
            missed: 0,
            poses: Vec::with_capacity(n),
            region: opts.region,
            agreement: Vec::with_capacity(n),
        })
    }
    pub fn next_frame(&self) -> Option<usize> {
        (self.poses.len() < self.n).then_some(self.poses.len())
    }
    pub fn push(
        &mut self,
        media: &tracker_engine::Media,
        frame: usize,
        image: &[u8],
    ) -> Result<()> {
        if self.next_frame() != Some(frame) || self.size != (media.width, media.height) {
            return Err(Error::Invalid("unexpected camera frame"));
        }
        crate::check_pixels(media, image)?;
        let pose = if frame == self.reference {
            Some((CameraPose::default(), None))
        } else {
            self.bg
                .locate(image, self.previous, 12)
                .or_else(|| {
                    if self.missed.is_multiple_of(6) {
                        self.bg
                            .locate(image, self.previous, if frame == 0 { 96 } else { 48 })
                    } else {
                        None
                    }
                })
                .map(|(pose, share)| (pose, Some(share)))
        };
        if let Some((p, share)) = pose {
            self.previous = p;
            self.agreement.extend(share);
            self.missed = 0;
        } else {
            self.missed += 1;
        }
        self.poses.push(pose.map(|(p, _)| p));
        Ok(())
    }
    /// The motion, and the typical share of background details that agree with
    /// it. People and other moving things in the scanned area lower the share.
    pub fn finish(self) -> Result<(CameraMotion, f64)> {
        if self.next_frame().is_some() {
            return Err(Error::Invalid("incomplete camera scan"));
        }
        let poses = self.poses;
        let n = self.n;
        if poses.iter().flatten().count() < n - n / 10 {
            return Err(Error::Guide(
                "the background could not be followed in enough frames. Draw a box around something textured that never moves, near the motion",
            ));
        }
        let mut agreement = self.agreement;
        let middle = agreement.len() / 2;
        // At least two frames were scanned and matched, so this is never empty
        let steady = *agreement.select_nth_unstable_by(middle, f64::total_cmp).1;
        let motion = CameraMotion {
            reference: self.reference,
            poses,
            region: self.region,
        };
        Ok((motion, steady))
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_foreground_outliers_and_weak_or_clustered_background() {
        let pose = CameraPose {
            dx: 17.,
            dy: -8.,
            angle_rad: 0.03,
            scale: 1.008,
        };
        let mut matches = vec![];
        for i in 0..30 {
            let a = Point {
                x: 50. + (i % 6) as f64 * 100.,
                y: 100. + (i / 6) as f64 * 100.,
            };
            let mut b = pose.to_image(a);
            if i % 3 == 0 {
                b.x += 29.;
                b.y -= 11.;
            }
            matches.push((a, b));
        }
        let recovered = consensus(&matches, 150., 1.2, 15).unwrap();
        assert!((recovered.dx - pose.dx).abs() < 1e-9);
        assert!((recovered.dy - pose.dy).abs() < 1e-9);
        assert!((recovered.angle_rad - pose.angle_rad).abs() < 1e-9);
        assert!((recovered.scale - pose.scale).abs() < 1e-9);
        assert!(consensus(&matches, 150., 1.2, 25).is_none());
        assert!(consensus(&matches, 900., 1.2, 15).is_none());
        let blank = vec![71; 4 * 320 * 240];
        assert!(Background::new(&blank, 320, 240, None).is_err());
        assert!(
            Background::new(
                &blank,
                320,
                240,
                Some(CameraRegion {
                    x: u32::MAX,
                    y: 0,
                    width: 120,
                    height: 120
                })
            )
            .is_err()
        );
    }
}
