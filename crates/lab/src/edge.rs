//! Follow a physically straight edge through one image. Lens distortion bends
//! it by a few pixels, so search close to the drawn line and measure the
//! edge's position across it to a fraction of a pixel.
use crate::{Error, Result};
use tracker_engine::Point;

const NOT_FOUND: Error = Error::Guide(
    "could not follow one clear edge there. Drag along a longer edge with more contrast",
);
/// Samples across the line, two per pixel.
const PER_PIXEL: f64 = 2.;
const STATIONS: f64 = 240.;

pub(crate) fn trace(
    image: &[u8],
    width: u32,
    height: u32,
    a: Point,
    b: Point,
) -> Result<Vec<Point>> {
    let (w, h) = (width as usize, height as usize);
    let length = (b.x - a.x).hypot(b.y - a.y);
    let size = f64::from(width.max(height));
    if !length.is_finite() || length < 0.15 * size {
        return Err(Error::Guide(
            "drag along a longer edge, at least a sixth of the picture's width",
        ));
    }
    let (ux, uy) = ((b.x - a.x) / length, (b.y - a.y) / length);
    let brightness = |x: f64, y: f64| -> f64 {
        let x = x.clamp(0., (w - 1) as f64);
        let y = y.clamp(0., (h - 1) as f64);
        let (i, j) = (
            (x as usize).min(w.saturating_sub(2)),
            (y as usize).min(h.saturating_sub(2)),
        );
        let (fx, fy) = (x - i as f64, y - j as f64);
        let at = |i: usize, j: usize| {
            let p = &image[4 * (j.min(h - 1) * w + i.min(w - 1))..][..3];
            f64::from(p[0]) + f64::from(p[1]) + f64::from(p[2])
        };
        ((1. - fx) * (1. - fy) * at(i, j)
            + fx * (1. - fy) * at(i + 1, j)
            + (1. - fx) * fy * at(i, j + 1)
            + fx * fy * at(i + 1, j + 1))
            / 3.
    };

    // Allow for a bend of about 2% of the length plus an imprecise drag.
    let aim = (size / 380.).max(4.);
    let reach = ((0.02 * length + aim) * PER_PIXEL).ceil() as usize;
    let lanes = 2 * reach + 1;
    let spacing = (length / STATIONS).max(2.);
    let stations = (length / spacing) as usize + 1;
    let across = |lane: f64| (lane - reach as f64) / PER_PIXEL;
    let mut gradient = vec![0_f64; stations * lanes];
    let mut profile = vec![0_f64; lanes + 4];
    for s in 0..stations {
        let along = s as f64 * spacing;
        for (k, value) in profile.iter_mut().enumerate() {
            let d = across(k as f64 - 2.);
            *value = (-3..=3)
                .map(|i| {
                    let t = along + f64::from(i) * spacing / 7.;
                    brightness(a.x + ux * t - uy * d, a.y + uy * t + ux * d)
                })
                .sum::<f64>()
                / 7.;
        }
        for k in 0..lanes {
            // Change over two pixels, centered on this lane.
            gradient[s * lanes + k] = (profile[k + 4] - profile[k]) / 2.;
        }
    }

    // The smoothest path of strong gradient, with one side always the brighter.
    // Saturate the reward so a bold parallel edge cannot pull the path away.
    let follow = |sign: f64| -> (f64, Vec<usize>) {
        let reward = |s: usize, k: usize| {
            let g = (sign * gradient[s * lanes + k]).max(0.);
            g / (g + 6.)
        };
        let end_cost = |k: usize| {
            let d = across(k as f64) / aim;
            if d.abs() > 1.5 {
                f64::INFINITY
            } else {
                3. * d * d
            }
        };
        let mut score: Vec<f64> = (0..lanes).map(|k| reward(0, k) - end_cost(k)).collect();
        let mut from = vec![0_i8; stations * lanes];
        for s in 1..stations {
            let previous = score.clone();
            for k in 0..lanes {
                let (mut best, mut step) = (previous[k], 0);
                for d in [-1_i8, 1] {
                    if let Some(&v) = k
                        .checked_add_signed(isize::from(d))
                        .and_then(|j| previous.get(j))
                        && v - 0.35 > best
                    {
                        (best, step) = (v - 0.35, d);
                    }
                }
                score[k] = best + reward(s, k);
                from[s * lanes + k] = step;
            }
        }
        let (mut k, best) = (0..lanes)
            .map(|k| (k, score[k] - end_cost(k)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap();
        let mut path = vec![k; stations];
        for s in (1..stations).rev() {
            k = k.saturating_add_signed(isize::from(from[s * lanes + k]));
            path[s - 1] = k;
        }
        (best, path)
    };
    let (up, down) = (follow(1.), follow(-1.));
    let (sign, path) = if up.0 >= down.0 {
        (1., up.1)
    } else {
        (-1., down.1)
    };

    // Refine to the gradient peak. Leave out stretches where something covers it.
    let mut found: Vec<(f64, f64)> = Vec::new();
    for (s, &lane) in path.iter().enumerate() {
        let g = |k: usize| sign * gradient[s * lanes + k];
        let Some(k) = (lane.saturating_sub(2).max(1)..=(lane + 2).min(lanes - 2))
            .max_by(|&i, &j| g(i).total_cmp(&g(j)))
        else {
            continue;
        };
        let (l, m, r) = (g(k - 1), g(k), g(k + 1));
        let curve = l - 2. * m + r;
        if m < 4. || m < l || m < r || curve >= 0. {
            continue;
        }
        found.push((s as f64 * spacing, across(k as f64 + 0.5 * (l - r) / curve)));
    }
    // A bent straight line is smooth. Drop readings that stray from a cubic.
    for _ in 0..4 {
        let Some(c) = cubic(&found, length) else {
            return Err(NOT_FOUND);
        };
        let off = |&(t, d): &(f64, f64)| (d - eval(&c, t / length)).abs();
        let mut sizes: Vec<f64> = found.iter().map(off).collect();
        let middle = sizes.len() / 2;
        let (_, median, _) = sizes.select_nth_unstable_by(middle, f64::total_cmp);
        let limit = (4.5 * *median).max(0.4);
        let before = found.len();
        found.retain(|p| off(p) <= limit);
        if found.len() == before {
            break;
        }
    }
    let covered = found
        .last()
        .zip(found.first())
        .map_or(0., |(l, f)| l.0 - f.0);
    if found.len() < stations * 2 / 5 || covered < 0.7 * length {
        return Err(NOT_FOUND);
    }
    let points: Vec<_> = found
        .into_iter()
        .map(|(t, d)| Point {
            x: a.x + ux * t - uy * d,
            y: a.y + uy * t + ux * d,
        })
        .filter(|p| p.x >= 0. && p.y >= 0. && p.x < f64::from(width) && p.y < f64::from(height))
        .collect();
    Ok(points)
}

fn eval(c: &[f64; 4], x: f64) -> f64 {
    c[0] + x * (c[1] + x * (c[2] + x * c[3]))
}

fn cubic(points: &[(f64, f64)], length: f64) -> Option<[f64; 4]> {
    if points.len() < 12 {
        return None;
    }
    let mut m = [[0.; 5]; 4];
    for &(t, d) in points {
        let x = t / length;
        let p = [1., x, x * x, x * x * x];
        for i in 0..4 {
            for j in 0..4 {
                m[i][j] += p[i] * p[j];
            }
            m[i][4] += p[i] * d;
        }
    }
    for i in 0..4 {
        let pivot = (i..4).max_by(|&a, &b| m[a][i].abs().total_cmp(&m[b][i].abs()))?;
        m.swap(i, pivot);
        if m[i][i].abs() < 1e-12 {
            return None;
        }
        let row = m[i];
        for (j, other) in m.iter_mut().enumerate() {
            if j != i {
                let f = other[i] / row[i];
                for (v, r) in other.iter_mut().zip(row) {
                    *v -= f * r;
                }
            }
        }
    }
    Some(std::array::from_fn(|i| m[i][4] / m[i][i]))
}

/// Trace the edge under a drawn line and refit the correction, as one edit.
pub fn straighten(
    session: &mut tracker_engine::Session,
    image: &[u8],
    line: EdgeLine,
) -> Result<()> {
    let media = &session.experiment().media;
    crate::check_pixels(media, image)?;
    if !media.contains_pixel(line.a) || !media.contains_pixel(line.b) {
        return Err(Error::Guide("draw the line inside the picture"));
    }
    let points = trace(image, media.width, media.height, line.a, line.b)?;
    session.add_edge(tracker_engine::EdgeGuide {
        frame: line.frame,
        points,
    })?;
    Ok(())
}

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EdgeLine {
    pub frame: usize,
    pub a: Point,
    pub b: Point,
}

#[cfg(target_os = "macos")]
impl crate::Document {
    pub fn straighten(&mut self, line: EdgeLine) -> Result<()> {
        let reader = self.reader.as_mut().ok_or(Error::Offline)?;
        if line.frame >= self.session.experiment().media.timestamps.len() {
            return Err(Error::Invalid("choose a frame in this video"));
        }
        let image = reader.frame(line.frame)?;
        straighten(&mut self.session, image.bgra, line)
    }
}
