//! Undo the bend of a lens and the camera's viewing angle, so that one ruler
//! scale holds everywhere in the plane of motion. Marks, the ruler and the
//! origin always stay where they were clicked in the actual movie.
use crate::{CameraMotion, Error, Media, Point};
use serde::{Deserialize, Serialize};

/// Slope limits keep the mapping one-to-one over the whole picture.
const MIN_SLOPE: f64 = 0.3;
const MIN_NEARNESS: f64 = 0.4;
/// One sigma for a traced edge and for each hand-placed end of a length, in pixels.
const EDGE_SIGMA: f64 = 0.5;
const LENGTH_SIGMA: f64 = 1.5;
/// Neighboring edge samples share pixels. Count an edge as this many readings.
const EDGE_READINGS: f64 = 12.;
/// Weak prior widths for k1, k2, tilt_x and tilt_y. They decide only what the
/// guides leave open, such as vertical tilt from lengths along one track.
const PRIOR: [f64; 4] = [0.15, 0.1, 0.15, 0.15];

/// Mapping from the reference picture to a flat, square-on one. Distances are
/// in units of half the picture's longer side, measured from its middle.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct View {
    pub center_px: Point,
    pub radius_px: f64,
    /// Radial terms. Negative k1 straightens lines that bow toward the middle.
    pub k1: f64,
    pub k2: f64,
    /// How quickly the plane of motion approaches the camera, rightward and down.
    pub tilt_x: f64,
    pub tilt_y: f64,
}

impl View {
    fn new(media: &Media, [k1, k2, tilt_x, tilt_y]: [f64; 4]) -> Self {
        let (w, h) = (f64::from(media.width), f64::from(media.height));
        Self {
            center_px: Point {
                x: w / 2.,
                y: h / 2.,
            },
            radius_px: w.max(h) / 2.,
            k1,
            k2,
            tilt_x,
            tilt_y,
        }
    }

    fn corner(&self) -> f64 {
        self.center_px.x.hypot(self.center_px.y) / self.radius_px
    }
    fn bend(&self, r: f64) -> f64 {
        let r2 = r * r;
        r * (1. + r2 * (self.k1 + r2 * self.k2))
    }
    fn slope(&self, r: f64) -> f64 {
        let r2 = r * r;
        1. + r2 * (3. * self.k1 + r2 * 5. * self.k2)
    }

    pub(crate) fn validate(&self, media: &Media) -> Result<(), Error> {
        let expected = Self::new(media, [0.; 4]);
        let finite = [self.k1, self.k2, self.tilt_x, self.tilt_y]
            .iter()
            .all(|v| v.is_finite());
        let corner = self.corner();
        if finite
            && self.center_px == expected.center_px
            && self.radius_px == expected.radius_px
            && (0..=40).all(|i| self.slope(corner * f64::from(i) / 40.) >= MIN_SLOPE)
            && [(1., 1.), (1., -1.), (-1., 1.), (-1., -1.)]
                .iter()
                .all(|(a, b)| {
                    let p = self.straighten(Point {
                        x: a * self.center_px.x / self.radius_px,
                        y: b * self.center_px.y / self.radius_px,
                    });
                    self.nearness(p) >= MIN_NEARNESS
                })
        {
            Ok(())
        } else {
            Err(Error::View(
                "these guides do not describe one flat scene. Remove the last one and check that each edge is really straight and each length is the same object",
            ))
        }
    }

    fn nearness(&self, p: Point) -> f64 {
        1. + self.tilt_x * p.x + self.tilt_y * p.y
    }

    // The polynomial applies inside the picture. Beyond its corners continue
    // along the tangent, so predictions that leave the frame stay well defined.
    fn straighten(&self, p: Point) -> Point {
        let r = p.x.hypot(p.y);
        let c = self.corner();
        let gain = if r <= c {
            let r2 = r * r;
            1. + r2 * (self.k1 + r2 * self.k2)
        } else {
            (self.bend(c) + self.slope(c) * (r - c)) / r
        };
        Point {
            x: p.x * gain,
            y: p.y * gain,
        }
    }

    /// Reference picture to flat pixels. Unchanged at the middle of the picture.
    pub fn flatten(&self, p: Point) -> Point {
        let q = self.straighten(Point {
            x: (p.x - self.center_px.x) / self.radius_px,
            y: (p.y - self.center_px.y) / self.radius_px,
        });
        let w = self.nearness(q);
        Point {
            x: self.center_px.x + self.radius_px * q.x / w,
            y: self.center_px.y + self.radius_px * q.y / w,
        }
    }

    /// The inverse, for drawing predictions over the movie. A point past the
    /// plane's horizon has no picture and lands far outside the frame.
    pub fn unflatten(&self, p: Point) -> Point {
        let x = (p.x - self.center_px.x) / self.radius_px;
        let y = (p.y - self.center_px.y) / self.radius_px;
        let w = (1. - self.tilt_x * x - self.tilt_y * y).max(0.02);
        let (x, y) = (x / w, y / w);
        let target = x.hypot(y);
        let c = self.corner();
        let edge = self.bend(c);
        let r = if target >= edge {
            c + (target - edge) / self.slope(c)
        } else {
            // Bisection safeguards Newton where the slope is shallow.
            let (mut lo, mut hi) = (0., c);
            let mut r = target.min(c);
            for _ in 0..60 {
                let error = self.bend(r) - target;
                if error > 0. {
                    hi = r;
                } else {
                    lo = r;
                }
                let next = r - error / self.slope(r);
                let next = if next > lo && next < hi {
                    next
                } else {
                    (lo + hi) / 2.
                };
                if (next - r).abs() < 1e-14 {
                    break;
                }
                r = next;
            }
            r
        };
        let gain = if target > 0. { r / target } else { 1. };
        Point {
            x: self.center_px.x + self.radius_px * x * gain,
            y: self.center_px.y + self.radius_px * y * gain,
        }
    }
}

/// Something that is really straight, traced in one frame of the movie.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EdgeGuide {
    pub frame: usize,
    pub points: Vec<Point>,
}

/// The same real length, seen at different places in the picture.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LengthGuide {
    pub frame: usize,
    pub a: Point,
    pub b: Point,
}

/// What the correction was worked out from. Kept so guides can be reviewed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ViewGuides {
    pub edges: Vec<EdgeGuide>,
    pub lengths: Vec<LengthGuide>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GuideKind {
    Edge,
    Length,
}

/// How far one guide is from ideal, before and after the correction.
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Agreement {
    pub before: f64,
    pub after: f64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ViewReport {
    /// Largest departure from a straight line for each edge, in pixels.
    pub edges_px: Vec<Agreement>,
    /// Signed difference of each length from their average, as a fraction of it.
    pub lengths: Vec<Agreement>,
}

impl ViewGuides {
    pub fn is_empty(&self) -> bool {
        self.edges.is_empty() && self.lengths.is_empty()
    }

    pub(crate) fn validate(&self, media: &Media) -> Result<(), Error> {
        let bad = |p: &Point| !media.contains_pixel(*p);
        let count = media.timestamps.len();
        if self.edges.len() > 32
            || self.lengths.len() > 64
            || self.edges.iter().any(|e| {
                e.frame >= count
                    || !(6..=2000).contains(&e.points.len())
                    || e.points.iter().any(bad)
                    || extent(&e.points) < 20.
            })
        {
            return Err(Error::View("trace a longer straight edge"));
        }
        if self.lengths.iter().any(|l| {
            l.frame >= count || bad(&l.a) || bad(&l.b) || (l.a.x - l.b.x).hypot(l.a.y - l.b.y) < 10.
        }) {
            return Err(Error::View("draw a longer line across the object"));
        }
        Ok(())
    }

    // Every guide in the coordinates of the reference picture.
    fn in_reference(&self, motion: Option<&CameraMotion>) -> Result<Self, Error> {
        let pose = |frame: usize| match motion {
            None => Ok(crate::CameraPose::default()),
            Some(m) => m.poses.get(frame).copied().flatten().ok_or(Error::View(
                "the camera correction lost this frame. Choose another one",
            )),
        };
        Ok(Self {
            edges: self
                .edges
                .iter()
                .map(|e| {
                    let pose = pose(e.frame)?;
                    Ok(EdgeGuide {
                        frame: e.frame,
                        points: e.points.iter().map(|&p| pose.to_reference(p)).collect(),
                    })
                })
                .collect::<Result<_, Error>>()?,
            lengths: self
                .lengths
                .iter()
                .map(|l| {
                    let pose = pose(l.frame)?;
                    Ok(LengthGuide {
                        a: pose.to_reference(l.a),
                        b: pose.to_reference(l.b),
                        ..*l
                    })
                })
                .collect::<Result<_, Error>>()?,
        })
    }

    pub(crate) fn report(
        &self,
        view: Option<View>,
        motion: Option<&CameraMotion>,
    ) -> Result<ViewReport, Error> {
        let guides = self.in_reference(motion)?;
        let flat = |p| view.map_or(p, |v| v.flatten(p));
        let sizes = |map: &dyn Fn(Point) -> Point| -> Vec<f64> {
            let sizes: Vec<_> = guides
                .lengths
                .iter()
                .map(|l| {
                    let (a, b) = (map(l.a), map(l.b));
                    (a.x - b.x).hypot(a.y - b.y)
                })
                .collect();
            let mean = sizes.iter().sum::<f64>() / sizes.len() as f64;
            sizes.iter().map(|l| l / mean - 1.).collect()
        };
        Ok(ViewReport {
            edges_px: guides
                .edges
                .iter()
                .map(|e| Agreement {
                    before: bow(&e.points),
                    after: bow(&e.points.iter().map(|&p| flat(p)).collect::<Vec<_>>()),
                })
                .collect(),
            lengths: sizes(&|p| p)
                .into_iter()
                .zip(sizes(&flat))
                .map(|(before, after)| Agreement { before, after })
                .collect(),
        })
    }

    /// Edges determine the lens. Two or more equal lengths determine the angle.
    /// Fit both together, because each affects the other's evidence.
    pub(crate) fn solve(
        &self,
        media: &Media,
        motion: Option<&CameraMotion>,
    ) -> Result<Option<View>, Error> {
        self.validate(media)?;
        let guides = self.in_reference(motion)?;
        let lens = !guides.edges.is_empty();
        let angle = guides.lengths.len() > 1;
        if !lens && !angle {
            return Ok(None);
        }
        let free: Vec<usize> = (0..4)
            .filter(|&i| if i < 2 { lens } else { angle })
            .collect();
        let mut p = [0.; 4];
        let mut cost = guides.cost(&View::new(media, p));
        let mut damping = 1e-3;
        for _ in 0..80 {
            let r = guides.residuals(&View::new(media, p));
            // Traced edges can include a few points from a neighboring line.
            let weights: Vec<f64> = r.iter().map(|v| 1. / (1. + v * v).sqrt()).collect();
            let columns: Vec<Vec<f64>> = free
                .iter()
                .map(|&i| {
                    let step = 1e-6;
                    let at = |d: f64| {
                        let mut q = p;
                        q[i] += d;
                        guides.residuals(&View::new(media, q))
                    };
                    at(step)
                        .iter()
                        .zip(at(-step))
                        .map(|(a, b)| (a - b) / (2. * step))
                        .collect()
                })
                .collect();
            let dot = |a: &[f64], b: &[f64]| -> f64 {
                a.iter()
                    .zip(b)
                    .zip(&weights)
                    .map(|((a, b), w)| a * b * w)
                    .sum()
            };
            let mut improved = false;
            for _ in 0..12 {
                let mut m = [[0.; 5]; 4];
                for (i, a) in columns.iter().enumerate() {
                    for (j, b) in columns.iter().enumerate() {
                        m[i][j] = dot(a, b);
                    }
                    m[i][i] *= 1. + damping;
                    m[i][4] = -dot(a, &r);
                }
                let Some(delta) = gauss(&mut m, free.len()) else {
                    return Err(Error::Numeric);
                };
                let mut next = p;
                for (&i, d) in free.iter().zip(delta) {
                    // Stay near the region where the mapping makes sense.
                    next[i] = (p[i] + d).clamp(-1., 1.);
                }
                let c = guides.cost(&View::new(media, next));
                if c.is_finite() && c < cost {
                    improved = cost - c > 1e-13 * cost;
                    p = next;
                    cost = c;
                    damping = (damping * 0.2).max(1e-12);
                    break;
                }
                damping *= 8.;
            }
            if !improved {
                break;
            }
        }
        let view = View::new(media, p);
        view.validate(media)?;
        for edge in &guides.edges {
            let flat: Vec<_> = edge.points.iter().map(|&p| view.flatten(p)).collect();
            if bow(&flat) > (0.01 * extent(&flat)).max(4.) {
                return Err(Error::View(
                    "that edge stays curved even after correcting the lens. Trace something that is really straight",
                ));
            }
        }
        Ok(Some(view))
    }

    fn cost(&self, view: &View) -> f64 {
        self.residuals(view)
            .iter()
            .map(|r| (1. + r * r).sqrt() - 1.)
            .sum()
    }

    fn residuals(&self, view: &View) -> Vec<f64> {
        let mut out = Vec::new();
        // An angled view keeps straight lines straight, so edges speak only for
        // the lens. Letting them vote on the angle would reward any tilt that
        // shrinks their noise. Undo the lens's own magnification likewise.
        let lens = View {
            tilt_x: 0.,
            tilt_y: 0.,
            ..*view
        };
        for edge in &self.edges {
            let flat: Vec<_> = edge.points.iter().map(|&p| lens.flatten(p)).collect();
            let size = extent(&edge.points) / extent(&flat).max(1e-6);
            let gain = size * (EDGE_READINGS / flat.len() as f64).sqrt().min(1.) / EDGE_SIGMA;
            out.extend(off_line(&flat).into_iter().map(|(_, d)| d * gain));
        }
        if self.lengths.len() > 1 {
            // Compare ratios, so that shrinking the whole picture gains nothing.
            let logs: Vec<_> = self
                .lengths
                .iter()
                .map(|l| {
                    let (a, b) = (view.flatten(l.a), view.flatten(l.b));
                    let raw = (l.a.x - l.b.x).hypot(l.a.y - l.b.y);
                    ((a.x - b.x).hypot(a.y - b.y).ln(), raw / LENGTH_SIGMA)
                })
                .collect();
            let total: f64 = logs.iter().map(|(_, w)| w * w).sum();
            let mean = logs.iter().map(|(v, w)| v * w * w).sum::<f64>() / total;
            out.extend(logs.iter().map(|(v, w)| (v - mean) * w));
        }
        out.extend(
            [view.k1, view.k2, view.tilt_x, view.tilt_y]
                .iter()
                .zip(PRIOR)
                .map(|(v, s)| v / s),
        );
        out
    }
}

/// Position along, and signed distance from, the best line through the points.
fn off_line(points: &[Point]) -> Vec<(f64, f64)> {
    let n = points.len() as f64;
    let cx = points.iter().map(|p| p.x).sum::<f64>() / n;
    let cy = points.iter().map(|p| p.y).sum::<f64>() / n;
    let (mut xx, mut xy, mut yy) = (0., 0., 0.);
    for p in points {
        let (x, y) = (p.x - cx, p.y - cy);
        xx += x * x;
        xy += x * y;
        yy += y * y;
    }
    let (s, c) = (0.5 * (2. * xy).atan2(xx - yy)).sin_cos();
    points
        .iter()
        .map(|p| {
            let (x, y) = (p.x - cx, p.y - cy);
            (c * x + s * y, c * y - s * x)
        })
        .collect()
}

fn extent(points: &[Point]) -> f64 {
    let along = off_line(points);
    let (lo, hi) = along
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), (t, _)| {
            (lo.min(*t), hi.max(*t))
        });
    hi - lo
}

// Average stretches of the edge so that pixel noise is not reported as a bend.
fn bow(points: &[Point]) -> f64 {
    let mut along = off_line(points);
    along.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let size = along.len().div_ceil(12).max(1);
    let means = along
        .chunks(size)
        .filter(|c| 2 * c.len() >= size)
        .map(|c| c.iter().map(|(_, d)| d).sum::<f64>() / c.len() as f64);
    let (lo, hi) = means.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), d| {
        (lo.min(d), hi.max(d))
    });
    hi - lo
}

fn gauss(m: &mut [[f64; 5]; 4], n: usize) -> Option<Vec<f64>> {
    for i in 0..n {
        let pivot = (i..n).max_by(|&a, &b| m[a][i].abs().total_cmp(&m[b][i].abs()))?;
        m.swap(i, pivot);
        if m[i][i] == 0. || !m[i][i].is_finite() {
            return None;
        }
        let row = m[i];
        for other in m.iter_mut().take(n).skip(i + 1) {
            let f = other[i] / row[i];
            for (v, r) in other.iter_mut().zip(row) {
                *v -= f * r;
            }
        }
    }
    let mut x = vec![0.; n];
    for i in (0..n).rev() {
        let tail: f64 = (i + 1..n).map(|j| m[i][j] * x[j]).sum();
        x[i] = (m[i][4] - tail) / m[i][i];
    }
    x.iter().all(|v| v.is_finite()).then_some(x)
}
