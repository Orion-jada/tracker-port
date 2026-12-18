//! Match a moving target by integrating the original seed along the
//! estimated direction of travel. Never feed a blurred observation back
//! into the template or synthesize marks for missing frames.
use super::{Point, Template, TrackingOptions};

pub(super) struct BlurSeed {
    size: (usize, usize),
    radius: usize,
    offset: Point,
    pixels: Vec<[u8; 3]>,
}

impl BlurSeed {
    pub(super) fn new(image: &[u8], size: (usize, usize), p: Point, radius: usize) -> Option<Self> {
        // One extra radius of source pixels on every side. Skip this
        // optional retry near edges instead of padding with invented colors.
        let pad = 2 * radius;
        let x = (p.x.round() as usize).checked_sub(pad)?;
        let y = (p.y.round() as usize).checked_sub(pad)?;
        let side = 2 * pad + 1;
        if radius < 3 || x + side > size.0 || y + side > size.1 {
            return None;
        }
        let mut pixels = Vec::with_capacity(side * side);
        for row in y..y + side {
            let start = 4 * (row * size.0 + x);
            pixels.extend(
                image[start..start + 4 * side]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|c| [c[0], c[1], c[2]]),
            );
        }
        Some(Self {
            size,
            radius,
            offset: Point {
                x: p.x - p.x.round(),
                y: p.y - p.y.round(),
            },
            pixels,
        })
    }

    pub(super) fn locate(
        &self,
        image: &[u8],
        last: Point,
        prediction: Point,
        opt: TrackingOptions,
    ) -> Option<(Point, f64)> {
        let dx = prediction.x - last.x;
        let dy = prediction.y - last.y;
        let travel = dx.hypot(dy);
        if !travel.is_finite() || travel < 1. {
            return None;
        }
        let r = self.radius;
        let side = 4 * r + 1;
        // Precompute a symmetric line of taps in the padded source patch.
        // All coordinates stay in [0, 4r] including the outermost feature.
        let taps: Vec<_> = (0..=2 * r)
            .map(|k| {
                let d = (k as f64 - r as f64) / travel;
                let x = (d * dx).round() as isize + r as isize;
                let y = (d * dy).round() as isize + r as isize;
                y as usize * side + x as usize
            })
            .collect();
        let mut best: Option<(Point, f64)> = None;
        // Exposure duration is unknown. Compare short, medium and long
        // streaks using the same full search window and runner-up test.
        for length in [r / 3, 2 * r / 3, r] {
            let kernel = &taps[r - length..=r + length];
            let n = kernel.len() as u32;
            let Ok(template) = Template::sampled(self.size, r as i32, self.offset, |x, y| {
                let mut sum = [0_u32; 3];
                for &tap in kernel {
                    let pixel = self.pixels[y * side + x + tap];
                    for c in 0..3 {
                        sum[c] += u32::from(pixel[c]);
                    }
                }
                sum.map(|v| ((v + n / 2) / n) as u8)
            }) else {
                continue;
            };
            let Some((p, score)) = template.search(prediction, opt.search as i32, |x, y, limit| {
                template.cost(image, x, y, limit)
            }) else {
                continue;
            };
            if score < opt.minimum.max(0.8) {
                continue;
            }
            // Reject a strong competing streak or one off the predicted path.
            if (p.x - prediction.x).hypot(p.y - prediction.y) > r as f64
                || best.is_some_and(|(q, _)| (p.x - q.x).hypot(p.y - q.y) > r as f64 / 2.)
            {
                return None;
            }
            if best.is_none_or(|(_, s)| score > s) {
                best = Some((p, score));
            }
        }
        best
    }
}
