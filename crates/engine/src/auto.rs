//! Choose a physical description of a whole recording without being told where
//! a push, collision or stop happened.
//!
//! The search runs on the original positions (or polar angles). Their errors are
//! nearly independent, unlike neighboring finite-difference velocities, which
//! share marks. Each stretch is at rest, moving at constant velocity, moving at
//! constant acceleration, or oscillating. Velocity graphs show the derivative of
//! the same description, so x(t) and vx(t) always tell the same story.
use crate::{
    CurveFit, CurveParameters, Error, FitModel, FitTarget, Mechanics, Model, PolynomialFit,
    SinusoidalFit, fit, oscillation,
};
use serde::{Deserialize, Serialize};

/// Fewest marks in a stretch before neighbors are taken into account.
const MIN_RUN: usize = 5;
/// Fewest marks once a stretch is tied to its neighbors.
const MIN_PART: usize = 3;
/// Longest gap between marks one stretch may cross, in typical steps.
const MAX_GAP: f64 = 15.;
/// Bound the quadratic-time search. Longer clips use a coarse grid of possible
/// boundaries first. The joint refinement then moves each one.
const MAX_WORK: usize = 8_000_000;
/// Tracking errors wander over several frames, so each extra parameter must
/// earn more than the textbook information criterion asks for.
const CAUTION: f64 = 2.;
/// Deviations below this fraction of the whole travel are not worth a new stretch.
const NEGLIGIBLE: f64 = 1.2e-3;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutoRequest {
    pub target: FitTarget,
    pub first: usize,
    pub last: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Motion {
    Rest,
    ConstantVelocity,
    ConstantAcceleration,
    Oscillation,
}

#[derive(Debug, Serialize)]
pub struct AutoSegment {
    pub first: usize,
    pub last: usize,
    /// Drawing limits. Neighbors meet at the estimated time of the change.
    pub start_s: f64,
    pub end_s: f64,
    pub motion: Motion,
    /// Sudden change in the rate (velocity, or angular velocity) at `start_s`.
    /// Null at the beginning, after a gap, and where the motion changes smoothly.
    pub jump: Option<f64>,
    pub fit: CurveFit,
}

#[derive(Debug, Serialize)]
pub struct AutoFit {
    /// One object, or every member of a combined system.
    pub tracks: Vec<u32>,
    pub target: FitTarget,
    pub unit: &'static str,
    pub count: usize,
    pub rms: f64,
    pub r_squared: Option<f64>,
    pub segments: Vec<AutoSegment>,
}

#[derive(Clone, Copy)]
struct Row {
    frame: usize,
    t: f64,
    base: f64,
    shown: Option<f64>,
}

/// Least squares for degree 0, 1 and 2 at once, one observation at a time.
/// Givens rotations keep a triangular system, so no sums of large powers of time
/// are ever subtracted. The last column holds the projected observations.
#[derive(Clone, Copy, Default)]
struct Growing {
    r: [[f64; 4]; 3],
    rest: f64,
}

impl Growing {
    fn push(&mut self, t: f64, y: f64) {
        self.push_row([1., t, t * t, y]);
    }
    /// Add everything another system holds, whose times start `shift` later.
    fn absorb(&mut self, other: &Self, shift: f64) {
        for [a, b, c, y] in other.r {
            self.push_row([a, a * shift + b, (a * shift + 2. * b) * shift + c, y]);
        }
        self.rest += other.rest;
    }
    fn push_row(&mut self, mut row: [f64; 4]) {
        for k in 0..3 {
            if row[k] == 0. {
                continue;
            }
            let norm = self.r[k][k].hypot(row[k]);
            let (c, s) = (self.r[k][k] / norm, row[k] / norm);
            for (a, b) in self.r[k][k..].iter_mut().zip(&mut row[k..]) {
                (*a, *b) = (c * *a + s * *b, c * *b - s * *a);
            }
        }
        self.rest += row[3] * row[3];
    }
    /// Squared error left by a constant, a line or a parabola.
    fn sse(&self, degree: usize) -> f64 {
        self.rest
            + self.r[degree + 1..]
                .iter()
                .map(|r| r[3] * r[3])
                .sum::<f64>()
    }
}

/// Marks with each block of them already reduced, so a long stretch can be
/// fitted without visiting every mark again.
struct Marks<'a> {
    rows: &'a [Row],
    blocks: Vec<Growing>,
}

const BLOCK: usize = 32;

impl std::ops::Deref for Marks<'_> {
    type Target = [Row];
    fn deref(&self) -> &[Row] {
        self.rows
    }
}

impl<'a> Marks<'a> {
    fn new(rows: &'a [Row]) -> Self {
        let mut marks = Self {
            rows,
            blocks: Vec::new(),
        };
        marks.blocks = rows
            .chunks(BLOCK)
            .map(|chunk| {
                let mut g = Growing::default();
                for r in chunk {
                    marks.push(&mut g, r, chunk[0].t);
                }
                g
            })
            .collect();
        marks
    }
    fn span(&self) -> f64 {
        self.rows[self.rows.len() - 1].t - self.rows[0].t
    }
    fn push(&self, g: &mut Growing, r: &Row, start: f64) {
        g.push((r.t - start) / self.span(), r.base - self.rows[0].base);
    }
    /// Reduce rows[lo..hi] with times measured from `start`.
    fn reduce(&self, lo: usize, hi: usize, start: f64) -> Growing {
        let mut g = Growing::default();
        let mut i = lo;
        while i < hi {
            if i.is_multiple_of(BLOCK) && i + BLOCK <= hi {
                let shift = (self.rows[i].t - start) / self.span();
                g.absorb(&self.blocks[i / BLOCK], shift);
                i += BLOCK;
            } else {
                self.push(&mut g, &self.rows[i], start);
                i += 1;
            }
        }
        g
    }
}

#[derive(Clone, Copy)]
struct Scale {
    /// Typical variance of one position, never zero.
    noise: f64,
    log_n: f64,
}

impl Scale {
    fn new(rows: &[Row]) -> Self {
        // Third divided differences cancel steady acceleration. The median
        // ignores the few that straddle an impact or a tracking glitch.
        let mut d: Vec<f64> = rows
            .windows(4)
            .map(|w| {
                let span = w[3].t - w[0].t;
                let (mut sum, mut norm) = (0., 0_f64);
                for (i, a) in w.iter().enumerate() {
                    let weight = w
                        .iter()
                        .enumerate()
                        .filter(|(j, _)| *j != i)
                        .map(|(_, b)| span / (a.t - b.t))
                        .product::<f64>();
                    sum += weight * (a.base - w[0].base);
                    norm = norm.hypot(weight);
                }
                (sum / norm).abs()
            })
            .collect();
        d.sort_by(f64::total_cmp);
        let jitter = d.get(d.len() / 2).copied().unwrap_or(0.) / 0.6745;
        let lo = rows.iter().map(|r| r.base).fold(f64::INFINITY, f64::min);
        let hi = rows
            .iter()
            .map(|r| r.base)
            .fold(f64::NEG_INFINITY, f64::max);
        let floor = ((hi - lo) * NEGLIGIBLE).max(hi.abs().max(1e-9) * 1e-9);
        Self {
            noise: jitter.max(floor).powi(2),
            log_n: (rows.len() as f64).ln(),
        }
    }
    /// Twice the negative log likelihood with the stretch's own noise level.
    /// Hands, shadows and blur make tracking noisier in some stretches.
    fn misfit(&self, n: usize, sse: f64) -> f64 {
        n as f64 * (sse / n as f64 / self.noise).ln_1p()
    }
    fn variance(&self, n: usize, sse: f64) -> f64 {
        sse / n as f64 + self.noise
    }
    fn price(&self, parameters: usize) -> f64 {
        CAUTION * self.log_n * parameters as f64
    }
}

/// How a stretch connects to the previous one.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Join {
    /// The velocity carries on. Only the force changed.
    Smooth,
    /// An impact changed the velocity. The position is still continuous.
    Jump,
    /// The marks themselves moved, as after a tracking error. Costly on purpose.
    Slip,
}

#[derive(Clone, Copy)]
struct Part {
    /// rows[lo..hi]
    lo: usize,
    hi: usize,
    /// Time of the change, between the marks on either side.
    start: f64,
    degree: usize,
    join: Join,
    data: Growing,
}

impl Part {
    fn new(rows: &Marks, start: f64, end: f64, degree: usize, join: Join) -> Option<Self> {
        let lo = rows.partition_point(|r| r.t < start);
        let hi = if end.is_finite() {
            rows.partition_point(|r| r.t < end)
        } else {
            rows.len()
        };
        if hi < lo + MIN_PART {
            return None;
        }
        Some(Self {
            lo,
            hi,
            start,
            degree,
            join,
            data: rows.reduce(lo, hi, start),
        })
    }
    fn len(&self) -> usize {
        self.hi - self.lo
    }
}

const BAND: usize = 6;

/// All stretches solved together. Each has its own position, velocity and half
/// acceleration at its start, in units of the full time span. Exact joins are
/// heavily weighted equations, so the system couples neighbors only.
struct Joint {
    coefficients: Vec<[f64; 3]>,
    cost: f64,
}

impl Joint {
    fn solve(rows: &[Row], parts: &[Part], scale: &Scale) -> Option<Self> {
        let span = rows[rows.len() - 1].t - rows[0].t;
        let size = 3 * parts.len();
        let mut upper = vec![[0_f64; BAND + 1]; size];
        // Skip any column the shape fixes at zero.
        let mut add = |first: usize, mut row: [f64; BAND + 1]| {
            for c in 0..size - first {
                if row[..BAND].iter().all(|v| *v == 0.) {
                    break;
                }
                let pivot = &mut upper[first + c];
                if row[0] != 0. {
                    let norm = pivot[0].hypot(row[0]);
                    let (cos, sin) = (pivot[0] / norm, row[0] / norm);
                    for (a, b) in pivot.iter_mut().zip(&mut row) {
                        (*a, *b) = (cos * *a + sin * *b, cos * *b - sin * *a);
                    }
                }
                row[..BAND].rotate_left(1);
                row[BAND - 1] = 0.;
            }
        };
        let exact = 1e5 / scale.noise.sqrt();
        let mut parameters = 0;
        for (k, p) in parts.iter().enumerate() {
            let weight = 1. / scale.variance(p.len(), p.data.sse(p.degree)).sqrt();
            for r in &p.data.r {
                let mut row = [0.; BAND + 1];
                for (i, v) in r[..=p.degree].iter().enumerate() {
                    row[i] = v * weight;
                }
                row[BAND] = r[3] * weight;
                add(3 * k, row);
            }
            for fixed in p.degree + 1..3 {
                let mut row = [0.; BAND + 1];
                row[0] = 1.;
                add(3 * k + fixed, row);
            }
            // Its curve, one noise level and, after the first, one location.
            parameters += p.degree + 2 + usize::from(k > 0);
            let Some(next) = parts.get(k + 1) else {
                continue;
            };
            let h = (next.start - p.start) / span;
            let mut place = [1., h, h * h, -1., 0., 0., 0.];
            let mut speed = [0., 1., 2. * h, 0., -1., 0., 0.];
            for i in p.degree + 1..3 {
                place[i] = 0.;
                speed[i] = 0.;
            }
            if next.degree == 0 {
                speed[4] = 0.;
            }
            if next.join == Join::Slip {
                parameters += 4;
            } else {
                add(3 * k, place.map(|v| v * exact));
                parameters -= 1;
            }
            if next.join == Join::Smooth {
                add(3 * k, speed.map(|v| v * exact));
                // Joining two stretches at rest adds no information.
                parameters -= usize::from(p.degree + next.degree > 0);
            }
        }
        let mut x = vec![0.; size];
        for c in (0..size).rev() {
            let r = &upper[c];
            if r[0].abs() < 1e-9 / scale.noise.sqrt() && r[0].abs() < 1e-9 {
                return None;
            }
            let known: f64 = (1..BAND.min(size - c)).map(|i| r[i] * x[c + i]).sum();
            x[c] = (r[BAND] - known) / r[0];
            if !x[c].is_finite() {
                return None;
            }
        }
        let coefficients: Vec<[f64; 3]> = x.chunks(3).map(|c| [c[0], c[1], c[2]]).collect();
        let cost = parts
            .iter()
            .zip(&coefficients)
            .map(|(p, c)| {
                let off = p
                    .data
                    .r
                    .iter()
                    .map(|r| (r[0] * c[0] + r[1] * c[1] + r[2] * c[2] - r[3]).powi(2))
                    .sum::<f64>();
                scale.misfit(p.len(), p.data.rest + off)
            })
            .sum::<f64>()
            + scale.price(parameters);
        Some(Self { coefficients, cost })
    }
}

/// First guess. Exact optimal partition into unconnected polynomial stretches.
fn partition(rows: &Marks, scale: &Scale) -> Vec<Part> {
    let n = rows.len();
    let step = (n * n / 2).div_ceil(MAX_WORK).max(1);
    let span = rows[n - 1].t - rows[0].t;
    // Best total cost, where its last stretch starts and that stretch's degree.
    let mut best: Vec<Option<(f64, usize, usize)>> = vec![None; n + 1];
    for start in (0..n).step_by(step) {
        let before = match best[start] {
            Some((cost, ..)) => cost,
            None if start == 0 => 0.,
            None => continue,
        };
        let mut g = Growing::default();
        for end in start + 1..=n {
            let r = rows[end - 1];
            g.push((r.t - rows[start].t) / span, r.base - rows[start].base);
            let count = end - start;
            if count < MIN_RUN || (end != n && end % step != 0) {
                continue;
            }
            for degree in 0..3 {
                let total = before + scale.misfit(count, g.sse(degree)) + scale.price(degree + 2);
                if best[end].is_none_or(|(c, ..)| total < c) {
                    best[end] = Some((total, start, degree));
                }
            }
        }
    }
    let mut parts = Vec::new();
    let mut end = n;
    while end > 0 {
        let (_, start, degree) = best[end].unwrap();
        let time = |i: usize| match i {
            0 => rows[0].t,
            i if i == n => f64::INFINITY,
            i => (rows[i - 1].t + rows[i].t) / 2.,
        };
        parts.extend(Part::new(rows, time(start), time(end), degree, Join::Jump));
        end = start;
    }
    parts.reverse();
    parts
}

/// Improve the whole description one small change at a time. Move a boundary,
/// simplify a stretch, merge neighbors, or turn an instant kick into a push that
/// lasts several frames. Keep only changes that lower the total cost.
fn improve(rows: &Marks, mut parts: Vec<Part>, scale: &Scale) -> Option<(Vec<Part>, Joint)> {
    let mut joint = Joint::solve(rows, &parts, scale)?;
    let step = (rows[rows.len() - 1].t - rows[0].t) / (rows.len() - 1) as f64;
    for _ in 0..60 {
        let mut best: Option<(Vec<Part>, Joint)> = None;
        let mut consider = |range: std::ops::Range<usize>, new: &[Option<Part>]| {
            let Some(new) = new.iter().copied().collect::<Option<Vec<_>>>() else {
                return;
            };
            let mut trial = parts.clone();
            trial.splice(range, new);
            if let Some(j) = Joint::solve(rows, &trial, scale)
                && j.cost < best.as_ref().map_or(joint.cost - 1e-6, |b| b.1.cost)
            {
                best = Some((trial, j));
            }
        };
        let end = |k: usize| parts.get(k).map_or(f64::INFINITY, |p| p.start);
        for (k, &p) in parts.iter().enumerate() {
            for degree in 0..3 {
                if degree != p.degree {
                    consider(k..k + 1, &[Some(Part { degree, ..p })]);
                }
            }
            // Split a stretch where the force changed partway through.
            for i in 1..8 {
                let cut = rows[p.lo + p.len() * i / 8].t - step / 2.;
                let left = Part::new(rows, p.start, cut, p.degree, p.join);
                let right = Part::new(rows, cut, end(k + 1), p.degree, Join::Smooth);
                for (a, b) in [(p.degree, 2), (2, p.degree), (p.degree, 1)] {
                    let with = |part: Option<Part>, degree| part.map(|q| Part { degree, ..q });
                    consider(k..k + 1, &[with(left, a), with(right, b)]);
                }
            }
            if k == 0 {
                continue;
            }
            let q = parts[k - 1];
            let make = |start, end, degree, join| Part::new(rows, start, end, degree, join);
            const JOINS: [Join; 3] = [Join::Smooth, Join::Jump, Join::Slip];
            for join in JOINS {
                if join != p.join {
                    consider(k..k + 1, &[Some(Part { join, ..p })]);
                }
            }
            // Impacts need fine steps. At several m/s a millisecond is visible.
            for shift in [
                0.01_f64, 0.03, 0.1, 0.25, 0.5, 1., 2., 3., 5., 8., 13., 21., 34.,
            ] {
                for cut in [p.start - shift * step, p.start + shift * step] {
                    if cut > q.start && cut < end(k + 1) {
                        let left = make(q.start, cut, q.degree, q.join);
                        let right = make(cut, end(k + 1), p.degree, p.join);
                        for join in JOINS {
                            consider(k - 1..k + 1, &[left, right.map(|r| Part { join, ..r })]);
                        }
                    }
                }
            }
            let merged = make(q.start, end(k + 1), 0, q.join);
            for degree in 0..3 {
                consider(k - 1..k + 1, &[merged.map(|m| Part { degree, ..m })]);
            }
            // Two abrupt kicks in a row are usually one push seen up close.
            if let Some(&next) = parts.get(k + 1) {
                for before in [-3., -2., -1., 0., 1., 2., 3., 5.] {
                    for after in [-3., -2., -1., 0., 1., 2., 3., 5.] {
                        let (a, b) = (p.start + before * step, next.start + after * step);
                        if a > q.start && b > a && b < end(k + 2) {
                            consider(
                                k - 1..k + 2,
                                &[
                                    make(q.start, a, q.degree, q.join),
                                    make(a, b, 2, Join::Smooth),
                                    make(b, end(k + 2), next.degree, Join::Smooth),
                                ],
                            );
                        }
                    }
                }
                // A brief disturbance may not separate two motions at all.
                let merged = make(q.start, end(k + 2), 0, q.join);
                for degree in 0..3 {
                    consider(k - 1..k + 2, &[merged.map(|m| Part { degree, ..m })]);
                }
            }
            // A push or a soft contact is a brief steady acceleration.
            for before in [0., 1., 2., 4., 8.] {
                for after in [1., 2., 4., 8., 16.] {
                    let (a, b) = (p.start - before * step, p.start + after * step);
                    if a > q.start && b < end(k + 1) {
                        consider(
                            k - 1..k + 1,
                            &[
                                make(q.start, a, q.degree, q.join),
                                make(a, b, 2, Join::Smooth),
                                make(b, end(k + 1), p.degree, Join::Smooth),
                            ],
                        );
                    }
                }
            }
        }
        let Some((next, solved)) = best else { break };
        parts = next;
        joint = solved;
    }
    Some((parts, joint))
}

fn wave(rows: &[Row], pieces: usize) -> Option<SinusoidalFit> {
    let data: Vec<_> = rows.iter().map(|r| (r.t, r.base)).collect();
    // At least a cycle and a half: one hump is as well explained by a parabola.
    // Six marks per cycle keeps tracking jitter from posing as vibration.
    let span = data[data.len() - 1].0 - data[0].0;
    let low = 1.5 / span;
    let gap = data.windows(2).map(|w| w[1].0 - w[0].0).fold(0., f64::max);
    // Parabolas need about two pieces per cycle, so the count limits the search.
    let high = (rows.len() as f64 / 6. / span)
        .min(0.49 / gap)
        .min((pieces + 1) as f64 / span);
    if high <= low {
        return None;
    }
    oscillation::oscillation(data, Some(low), Some(high))
        .ok()
        .filter(|f| !f.at_search_limit)
}

/// The chosen curve for the base quantity.
#[derive(Clone)]
enum Curve {
    Polynomial(PolynomialFit),
    Wave(SinusoidalFit),
}

impl Curve {
    fn value(&self, t: f64) -> f64 {
        match self {
            Self::Polynomial(f) => {
                let u = t - f.reference_s;
                f.c0 + u * (f.c1 + u * f.c2)
            }
            Self::Wave(f) => {
                f.offset + f.amplitude * (f.omega_rad_s * (t - f.reference_s) + f.phase_rad).sin()
            }
        }
    }
    /// Describe the rate of change of the same motion.
    fn derivative(self) -> Self {
        match self {
            Self::Polynomial(f) => Self::Polynomial(PolynomialFit {
                model: Model::Linear,
                c0: f.c1,
                c1: 2. * f.c2,
                c2: 0.,
                slope_se: f.second_derivative_se,
                second_derivative: None,
                second_derivative_se: None,
                ..f
            }),
            Self::Wave(f) => Self::Wave(SinusoidalFit {
                offset: 0.,
                amplitude: f.amplitude * f.omega_rad_s,
                phase_rad: f.phase_rad + std::f64::consts::FRAC_PI_2,
                ..f
            }),
        }
    }
}

struct Stretch {
    /// rows[lo..hi]
    lo: usize,
    hi: usize,
    start: f64,
    end: f64,
    motion: Motion,
    jump: Option<f64>,
    curve: Curve,
}

/// Independent-error formulas are too optimistic when residuals wander. Widen
/// the standard errors by the usual first-order autocorrelation factor.
fn correlation(residuals: &[f64]) -> f64 {
    let power = residuals.iter().map(|v| v * v).sum::<f64>();
    let lagged = residuals.windows(2).map(|w| w[0] * w[1]).sum::<f64>();
    let rho = if power > 0. { lagged / power } else { 0. }.clamp(0., 0.95);
    ((1. + rho) / (1. - rho)).sqrt()
}

/// Turn the joint solution into ordinary curves with real units.
fn stretches(rows: &[Row], parts: &[Part], joint: &Joint) -> Vec<Stretch> {
    let span = rows[rows.len() - 1].t - rows[0].t;
    let speed = |k: usize, t: f64| {
        let [_, b, c] = joint.coefficients[k];
        (b + 2. * c * (t - parts[k].start) / span) / span
    };
    parts
        .iter()
        .enumerate()
        .map(|(k, p)| {
            let marks = &rows[p.lo..p.hi];
            let end = parts
                .get(k + 1)
                .map_or(marks[marks.len() - 1].t, |next| next.start);
            // Report coefficients at the middle, where they are best known.
            let reference_s = (p.start + end) / 2.;
            let u = (reference_s - p.start) / span;
            let [a, b, c] = joint.coefficients[k];
            let mut f = PolynomialFit {
                model: if p.degree == 2 {
                    Model::Quadratic
                } else {
                    Model::Linear
                },
                count: marks.len(),
                reference_s,
                c0: rows[0].base + a + u * (b + u * c),
                c1: (b + 2. * c * u) / span,
                c2: c / span / span,
                rms: 0.,
                degrees_of_freedom: marks.len().saturating_sub(p.degree + 1),
                r_squared: None,
                slope_se: None,
                second_derivative: None,
                second_derivative_se: None,
            };
            let residuals: Vec<_> = marks
                .iter()
                .map(|r| r.base - Curve::Polynomial(f.clone()).value(r.t))
                .collect();
            // The ties to the neighbors would make a short push look far too
            // certain, because its start and end times are estimates as well.
            // Quote what this stretch's own marks can support.
            let free = marks.len().saturating_sub(p.degree + 1);
            let error = (free > 0).then(|| {
                let spread = (p.data.sse(p.degree) / free as f64).sqrt();
                correlation(&residuals) * spread / p.data.r[p.degree][p.degree].abs()
            });
            if p.degree == 1 {
                f.slope_se = error.map(|e| e / span);
            } else if p.degree == 2 {
                f.second_derivative = Some(2. * f.c2);
                f.second_derivative_se = error.map(|e| 2. * e / span / span);
            }
            Stretch {
                lo: p.lo,
                hi: p.hi,
                start: p.start,
                end,
                motion: match p.degree {
                    0 => Motion::Rest,
                    1 => Motion::ConstantVelocity,
                    _ => Motion::ConstantAcceleration,
                },
                jump: (k > 0 && p.join == Join::Jump)
                    .then(|| speed(k, p.start) - speed(k - 1, p.start)),
                curve: Curve::Polynomial(f),
            }
        })
        .collect()
}

/// A chain of parabolas can imitate a spring or pendulum. Prefer one oscillation
/// wherever it explains the same marks more simply. It can begin after a release
/// or end at a collision, so also try leaving off a few stretches at either end.
fn oscillating(
    rows: &[Row],
    parts: &[Part],
    cost: f64,
    scale: &Scale,
) -> Option<(usize, usize, SinusoidalFit)> {
    let count = parts.len();
    if count < 3 {
        return None;
    }
    let mut limit = cost;
    let mut best = None;
    for a in 0..count.min(4) {
        for b in (count.saturating_sub(3).max(a + 3)..=count).rev() {
            let marks = &rows[parts[a].lo..parts[b - 1].hi];
            let Some(f) = wave(marks, b - a) else {
                continue;
            };
            let n = marks.len();
            let mut cost = scale.misfit(n, f.rms * f.rms * n as f64) + scale.price(6);
            for side in [&parts[..a], &parts[b..]] {
                if !side.is_empty() {
                    cost += Joint::solve(rows, side, scale).map_or(f64::INFINITY, |j| j.cost);
                }
            }
            if cost < limit {
                limit = cost;
                best = Some((a, b, f));
            }
        }
    }
    best
}

/// Describe one run of marks without long gaps.
fn describe(rows: &[Row], scale: &Scale) -> Result<Vec<Stretch>, Error> {
    let polynomials = |rows: &[Row]| {
        let rows = &Marks::new(rows);
        let (parts, joint) = improve(rows, partition(rows, scale), scale).ok_or(Error::Fit)?;
        Ok((stretches(rows, &parts, &joint), parts, joint))
    };
    // Look for an oscillation first. Polishing its many imitations is slow.
    let rough = partition(&Marks::new(rows), scale);
    let cost = Joint::solve(rows, &rough, scale).map_or(f64::INFINITY, |j| j.cost);
    let (parts, (a, b, f)) = match oscillating(rows, &rough, cost, scale) {
        Some(found) => (rough, found),
        None => {
            let (plain, parts, joint) = polynomials(rows)?;
            match oscillating(rows, &parts, joint.cost, scale) {
                Some(found) => (parts, found),
                None => return Ok(plain),
            }
        }
    };
    let (lo, hi) = (parts[a].lo, parts[b - 1].hi);
    let mut out = Vec::new();
    if lo >= MIN_RUN {
        out = polynomials(&rows[..lo])?.0;
        out.last_mut().unwrap().end = parts[a].start;
    }
    out.push(Stretch {
        lo,
        hi,
        start: parts[a].start,
        end: parts.get(b).map_or(rows[hi - 1].t, |p| p.start),
        motion: Motion::Oscillation,
        jump: None,
        curve: Curve::Wave(f),
    });
    if rows.len() - hi >= MIN_RUN {
        let mut after = polynomials(&rows[hi..])?.0;
        after[0].start = parts[b].start;
        for s in &mut after {
            s.lo += hi;
            s.hi += hi;
        }
        out.extend(after);
    }
    Ok(out)
}

/// Never infer motion across a long gap. Polar angle restarts at every gap.
fn runs(rows: &[Row], strict: bool) -> Vec<std::ops::Range<usize>> {
    let mut steps: Vec<_> = rows.windows(2).map(|w| w[1].t - w[0].t).collect();
    steps.sort_by(f64::total_cmp);
    let limit = steps[steps.len() / 2] * if strict { 1.5 } else { MAX_GAP };
    let mut out = Vec::new();
    let mut start = 0;
    for i in 1..rows.len() {
        if rows[i].t - rows[i - 1].t > limit {
            out.push(start..i);
            start = i;
        }
    }
    out.push(start..rows.len());
    out
}

impl Mechanics {
    /// Explain the selected frames as a short sequence of simple motions.
    pub fn auto_fit(&self, request: AutoRequest) -> Result<AutoFit, Error> {
        use FitTarget::*;
        let AutoRequest {
            target,
            first,
            last,
        } = request;
        let rate = matches!(target, Vx | Vy | Omega);
        let rows: Vec<_> = self
            .samples
            .iter()
            .filter_map(|s| {
                let k = s.kinematics;
                if !(first..=last).contains(&k.frame) {
                    return None;
                }
                let base = match target {
                    X | Vx => k.position_m?.x,
                    Y | Vy => k.position_m?.y,
                    Angle | Omega => s.angle_rad?,
                };
                let shown = match target {
                    Vx => k.velocity_m_s.map(|v| v.x),
                    Vy => k.velocity_m_s.map(|v| v.y),
                    Omega => s.omega_rad_s,
                    _ => Some(base),
                };
                Some(Row {
                    frame: k.frame,
                    t: k.t_s,
                    base,
                    shown,
                })
            })
            .collect();
        if rows.len() < MIN_RUN {
            return Err(Error::Fit);
        }
        let scale = Scale::new(&rows);
        let (unit, slope_unit, curvature_unit) = target.units();
        let mut residuals = 0.;
        let mut observed = Vec::new();
        let mut segments = Vec::new();
        for run in runs(&rows, matches!(target, Angle | Omega)) {
            let rows = &rows[run];
            // A few stray marks between long gaps cannot support a model.
            if rows.len() < MIN_RUN {
                continue;
            }
            for s in describe(rows, &scale)? {
                let marks = &rows[s.lo..s.hi];
                let curve = if rate { s.curve.derivative() } else { s.curve };
                // A finite difference next to a boundary mixes both motions.
                let edge = usize::from(rate && marks.len() > 4);
                let data: Vec<_> = marks[edge..marks.len() - edge]
                    .iter()
                    .filter_map(|r| Some((r.t, r.shown?)))
                    .collect();
                let sse = data
                    .iter()
                    .map(|&(t, v)| (v - curve.value(t)).powi(2))
                    .sum::<f64>();
                if !sse.is_finite() || data.is_empty() {
                    return Err(Error::Numeric);
                }
                residuals += sse;
                let rms = (sse / data.len() as f64).sqrt();
                let r_squared = fit::r_squared(&data, sse);
                let count = data.len();
                observed.extend(data);
                let parameters = match curve {
                    Curve::Polynomial(f) => CurveParameters::Polynomial(PolynomialFit {
                        count,
                        rms,
                        r_squared,
                        ..f
                    }),
                    Curve::Wave(f) => CurveParameters::Sinusoidal(SinusoidalFit {
                        model: FitModel::Sinusoidal,
                        count,
                        rms,
                        r_squared: r_squared.unwrap_or(f.r_squared),
                        ..f
                    }),
                };
                segments.push(AutoSegment {
                    first: marks[0].frame,
                    last: marks[marks.len() - 1].frame,
                    start_s: s.start,
                    end_s: s.end,
                    motion: s.motion,
                    jump: s.jump,
                    fit: CurveFit {
                        target,
                        unit,
                        slope_unit,
                        curvature_unit,
                        parameters,
                    },
                });
            }
        }
        if segments.is_empty() {
            return Err(Error::Fit);
        }
        Ok(AutoFit {
            tracks: self.tracks.clone(),
            target,
            unit,
            count: observed.len(),
            rms: (residuals / observed.len() as f64).sqrt(),
            r_squared: fit::r_squared(&observed, residuals),
            segments,
        })
    }
}
