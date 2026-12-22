//! Velocity from every mark between two gaps.
//!
//! The position follows a quadratic whose acceleration may drift. How fast it
//! drifts, how noisy the marks are and how far the errors of neighboring marks
//! resemble each other all come from the marks themselves. Each plausible
//! combination contributes in proportion to its likelihood, so the uncertainty
//! includes not knowing them. The cost grows linearly with the marks.
//!
//! During a contact, such as a bounce or a push, velocity and acceleration may
//! change by any amount. The marks also decide how many steps a contact lasts.
use crate::Error;
use std::ops::Range;

type Vector = [f64; 4];
type Matrix = [Vector; 4];

/// Correlation of position errors one step apart. Trackers often repeat an error.
const CORRELATIONS: [f64; 4] = [0., 0.3, 0.6, 0.85];
/// How many marks the prior noise estimate counts for.
const PRIOR_WEIGHT: f64 = 4.;
/// log10 of the acceleration drift. Below this every arc is one quadratic.
const STEADY: f64 = -4.;
const STEP: f64 = 0.5;
/// Marks around an impact used to judge the change in velocity.
const REACH: usize = 8;
/// Marks on each side used to judge how long a contact lasts.
const AROUND: usize = 40;

pub(super) struct Noise {
    /// One-sigma position error, in the units of the positions.
    pub sigma: f64,
    /// Measured by the user, rather than guessed from the marks.
    pub known: bool,
}

/// Steps between marks during which something pushed, `k` meaning from mark `k`
/// to the next, with the size of the change in velocity.
#[derive(Clone, Debug)]
pub(super) struct Contact {
    pub steps: Range<usize>,
    pub change: f64,
}

/// How the velocities near an impact shift, and gain variance, because the
/// length of the contact is uncertain.
pub(super) struct Doubt {
    pub start: usize,
    pub axes: [Vec<(f64, f64)>; 2],
}

/// What one filter pass assumes about the motion and the marks.
#[derive(Clone, Copy)]
struct Model<'a> {
    /// Acceleration drift in units of the noise, and its size step by step.
    drift: f64,
    profile: &'a [f64],
    correlation: f64,
    contacts: &'a [Contact],
}

struct Step {
    /// Predicted state, for the marks and for three polynomial starting motions.
    state: Matrix,
    spread: Matrix,
    advance: Matrix,
    /// Prediction errors matching the columns of `state`, and their variance.
    error: Vector,
    variance: f64,
}

struct Pass {
    steps: Vec<Step>,
    start: [f64; 3],
    start_spread: Small,
    /// Combinations of the starting motions that the marks tell apart equally well
    basis: Small,
    scale: f64,
    log_likelihood: f64,
}

fn multiply(a: &Matrix, b: &Matrix) -> Matrix {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..4).map(|k| a[i][k] * b[k][j]).sum()))
}
/// Covariance added over a time `d` when the acceleration drifts at unit rate.
fn wander(d: f64) -> [[f64; 3]; 3] {
    let (d2, d3) = (d * d, d * d * d);
    [
        [d3 * d2 / 20., d2 * d2 / 8., d3 / 6.],
        [d2 * d2 / 8., d3 / 3., d2 / 2.],
        [d3 / 6., d2 / 2., d],
    ]
}
fn transpose(a: &Matrix) -> Matrix {
    std::array::from_fn(|i| std::array::from_fn(|j| a[j][i]))
}

type Small = [[f64; 3]; 3];

/// `W` with `W m W^T = 1` for a symmetric positive matrix, and `ln det m`.
fn whiten(m: &Small) -> Option<(Small, f64)> {
    let mut w: Small = [[0.; 3]; 3];
    let mut log_det = 0.;
    for i in 0..3 {
        // Gram-Schmidt on the unit vectors, with lengths measured by `m`
        let inner = |a: &[f64; 3], b: &[f64; 3]| {
            (0..3)
                .map(|p| a[p] * (0..3).map(|q| m[p][q] * b[q]).sum::<f64>())
                .sum::<f64>()
        };
        let mut row: [f64; 3] = std::array::from_fn(|j| f64::from(u8::from(i == j)));
        for _ in 0..2 {
            for before in w.iter().take(i) {
                let along = inner(before, &row);
                for (value, b) in row.iter_mut().zip(before) {
                    *value -= along * b;
                }
            }
        }
        let square = inner(&row, &row);
        if !(square.is_finite() && square > 0.) {
            return None;
        }
        log_det += square.ln();
        w[i] = row.map(|v| v / square.sqrt());
    }
    Some((w, log_det))
}

/// A Kalman filter over position, its two derivatives and the correlated mark
/// error. The unknown starting motion is solved for exactly afterwards.
fn filter(
    u: &[f64],
    x: &[Option<f64>],
    model: Model,
    noise: &Noise,
    basis: Option<&Small>,
) -> Option<Pass> {
    let Model {
        drift,
        profile,
        correlation,
        contacts,
    } = model;
    let step = (u[u.len() - 1] - u[0]) / (u.len() - 1) as f64;
    // Legendre polynomials on -1..1 keep the starting motion well conditioned.
    let s = u[0];
    let motions = [[1., s, 1.5 * s * s - 0.5], [0., 1., 3. * s], [0., 0., 3.]];
    let mut state = [[0.; 4]; 4];
    for i in 0..3 {
        for j in 0..3 {
            state[i][j + 1] = basis.map_or(motions[i][j], |b| {
                (0..3).map(|k| motions[i][k] * b[j][k]).sum()
            });
        }
    }
    let keep = basis.is_some();
    let mut spread = [[0.; 4]; 4];
    spread[3][3] = 1.;
    let mut steps = Vec::with_capacity(if keep { u.len() } else { 0 });
    let mut moments = [[0.; 4]; 4];
    let mut log_variance = 0.;
    let mut count = 0;
    for (k, mark) in x.iter().enumerate() {
        let seen: Vector = std::array::from_fn(|i| spread[i][0] + spread[i][3]);
        let variance = seen[0] + seen[3];
        let mut error = [0.; 4];
        let mut correct: Matrix =
            std::array::from_fn(|i| std::array::from_fn(|j| f64::from(u8::from(i == j))));
        if let Some(x) = mark {
            if !(variance.is_finite() && variance > 0.) {
                return None;
            }
            error = std::array::from_fn(|j| -state[0][j] - state[3][j]);
            error[0] += x;
            for i in 0..4 {
                for j in 0..4 {
                    moments[i][j] += error[i] * error[j] / variance;
                }
                correct[i][0] -= seen[i] / variance;
                correct[i][3] -= seen[i] / variance;
            }
            log_variance += variance.ln();
            count += 1;
        }
        let mut advance = [[0.; 4]; 4];
        let mut next_state = state;
        let mut next_spread = spread;
        if k + 1 < u.len() {
            let d = u[k + 1] - u[k];
            let repeat = if correlation > 0. {
                correlation.powf(d / step)
            } else {
                0.
            };
            let motion = [
                [1., d, d * d / 2., 0.],
                [0., 1., d, 0.],
                [0., 0., 1., 0.],
                [0., 0., 0., repeat],
            ];
            advance = multiply(&motion, &correct);
            next_state = multiply(&motion, &state);
            if mark.is_some() {
                for i in 0..4 {
                    let gain = (0..4).map(|j| motion[i][j] * seen[j]).sum::<f64>() / variance;
                    for j in 0..4 {
                        next_state[i][j] += gain * error[j];
                    }
                }
            }
            next_spread = multiply(&multiply(&advance, &spread), &transpose(&advance));
            let drift = drift * profile.get(k).unwrap_or(&1.);
            for (row, add) in next_spread.iter_mut().zip(wander(d)) {
                for (value, add) in row.iter_mut().zip(add) {
                    *value += drift * add;
                }
            }
            let d2 = d * d;
            for c in contacts.iter().filter(|c| c.steps.contains(&k)) {
                let share = d / (u[c.steps.end] - u[c.steps.start]);
                let v = (c.change / noise.sigma).powi(2) * share;
                next_spread[0][0] += v * d2 / 3.;
                next_spread[0][1] += v * d / 2.;
                next_spread[1][0] += v * d / 2.;
                next_spread[1][1] += v;
                next_spread[2][2] += v / (REACH as f64 * step).powi(2);
            }
            next_spread[3][3] += 1. - repeat * repeat;
            let flipped = transpose(&next_spread);
            next_spread = std::array::from_fn(|i| {
                std::array::from_fn(|j| (next_spread[i][j] + flipped[i][j]) / 2.)
            });
        }
        if keep {
            steps.push(Step {
                state,
                spread,
                advance,
                error,
                variance: if mark.is_some() {
                    variance
                } else {
                    f64::INFINITY
                },
            });
        }
        state = next_state;
        spread = next_spread;
    }
    let (whitened, log_det) = whiten(&std::array::from_fn(|i| {
        std::array::from_fn(|j| moments[i + 1][j + 1])
    }))?;
    let start_spread: Small = std::array::from_fn(|i| {
        std::array::from_fn(|j| (0..3).map(|k| whitened[k][i] * whitened[k][j]).sum())
    });
    let start: [f64; 3] = std::array::from_fn(|i| {
        -(0..3)
            .map(|j| start_spread[i][j] * moments[j + 1][0])
            .sum::<f64>()
    });
    let misfit =
        (moments[0][0] + (0..3).map(|i| start[i] * moments[i + 1][0]).sum::<f64>()).max(0.);
    let prior = noise.sigma * noise.sigma;
    let free = f64::from(count) - 3. + PRIOR_WEIGHT;
    let (scale, fit) = if noise.known {
        (prior, misfit / prior)
    } else {
        let total = misfit + PRIOR_WEIGHT * prior;
        (total / free, free * total.ln())
    };
    let log_likelihood = -(log_variance + log_det + fit) / 2.;
    log_likelihood.is_finite().then_some(Pass {
        steps,
        start,
        start_spread,
        basis: whitened,
        scale,
        log_likelihood,
    })
}

/// A pass that keeps every step. When the drift is large, only the first marks
/// tell the starting motions apart, so combine those motions to stay accurate.
fn detailed(u: &[f64], x: &[Option<f64>], model: Model, noise: &Noise) -> Option<Pass> {
    let rough = filter(u, x, model, noise, None)?;
    filter(u, x, model, noise, Some(&rough.basis))
}

impl Pass {
    /// Combine what comes before and after each mark into its velocity.
    /// `evidence` receives the drift each step needed and expected: equal
    /// numbers mean the assumed drift was right.
    fn combine(&self, u: &[f64], mut evidence: Option<&mut Vec<(f64, f64)>>) -> Vec<(f64, f64)> {
        let mut out = vec![(0., 0.); self.steps.len()];
        // Later evidence, as a pull on each state column and its precision
        let mut pull = [[0.; 4]; 4];
        let mut precision = [[0.; 4]; 4];
        for (k, (step, out)) in self.steps.iter().zip(&mut out).enumerate().rev() {
            if let Some(evidence) = &mut evidence
                && k + 1 < u.len()
            {
                let total: Vector = std::array::from_fn(|i| {
                    pull[i][0] + (0..3).map(|j| self.start[j] * pull[i][j + 1]).sum::<f64>()
                });
                let mut sums = (0., 0.);
                for (i, row) in wander(u[k + 1] - u[k]).iter().enumerate() {
                    for (j, w) in row.iter().enumerate() {
                        let mut expected = precision[i][j];
                        for a in 0..3 {
                            for b in 0..3 {
                                expected -=
                                    pull[i][a + 1] * self.start_spread[a][b] * pull[j][b + 1];
                            }
                        }
                        sums.0 += w * total[i] * total[j] / self.scale;
                        sums.1 += w * expected;
                    }
                }
                evidence.push(sums);
            }
            let back = transpose(&step.advance);
            pull = multiply(&back, &pull);
            precision = multiply(&multiply(&back, &precision), &step.advance);
            // Only position and the correlated error affect a mark
            for i in [0, 3] {
                for (pull, error) in pull[i].iter_mut().zip(step.error) {
                    *pull += error / step.variance;
                }
                precision[i][0] += step.variance.recip();
                precision[i][3] += step.variance.recip();
            }
            let p = step.spread[1];
            let column =
                |j: usize| step.state[1][j] + (0..4).map(|i| p[i] * pull[i][j]).sum::<f64>();
            let basis: [f64; 3] = std::array::from_fn(|j| column(j + 1));
            let mean = column(0) + (0..3).map(|j| self.start[j] * basis[j]).sum::<f64>();
            let mut variance = p[1];
            for i in 0..4 {
                for j in 0..4 {
                    variance -= p[i] * precision[i][j] * p[j];
                }
            }
            variance = variance.max(0.);
            for i in 0..3 {
                for j in 0..3 {
                    variance += basis[i] * self.start_spread[i][j] * basis[j];
                }
            }
            *out = (mean, self.scale * variance);
        }
        out
    }
}

/// Velocities of a pass. Inside a contact the marks say little beyond the
/// average velocity between neighbors, so report that instead of a curve that
/// swings around it. The uncertainty stays.
fn velocities_of(
    pass: &Pass,
    u: &[f64],
    x: &[Option<f64>],
    contacts: &[Contact],
) -> Vec<(f64, f64)> {
    let mut out = pass.combine(u, None);
    for c in contacts {
        for k in c.steps.start + 1..c.steps.end {
            if let (Some(a), Some(b), Some(c)) = (x[k - 1], x[k], x[k + 1]) {
                let (left, right) = (u[k] - u[k - 1], u[k + 1] - u[k]);
                out[k].0 = ((b - a) / left * right + (c - b) / right * left) / (left + right);
            }
        }
    }
    out
}

/// How much the drift differs from step to step, such as a push between two
/// stretches of coasting. Each round multiplies it by needed over expected
/// drift nearby, which climbs the likelihood.
fn profile(u: &[f64], x: &[Option<f64>], model: Model, noise: &Noise) -> Vec<f64> {
    /// Steps on each side that share evidence, and the weight of no change.
    const NEARBY: usize = 8;
    const INERTIA: f64 = 2.;
    let mut profile = vec![1.; u.len() - 1];
    for _ in 0..30 {
        let mut evidence = vec![];
        let tried = Model {
            profile: &profile,
            ..model
        };
        let Some(pass) = detailed(u, x, tried, noise) else {
            break;
        };
        pass.combine(u, Some(&mut evidence));
        evidence.reverse();
        for (e, p) in evidence.iter_mut().zip(&profile) {
            *e = (e.0 * p * model.drift, e.1 * p * model.drift);
        }
        profile = (0..profile.len())
            .map(|k| {
                let near = k.saturating_sub(NEARBY)..(k + NEARBY + 1).min(profile.len());
                let (needed, expected) = evidence[near]
                    .iter()
                    .fold((INERTIA, INERTIA), |a, e| (a.0 + e.0, a.1 + e.1.max(0.)));
                (profile[k] * (needed / expected).sqrt()).clamp(1e-5, 1e5)
            })
            .collect();
    }
    profile
}

/// Rescale time to -1..1 and measure positions from the first mark.
fn normalize(t: &[f64], x: &[Option<f64>]) -> Option<(Vec<f64>, Vec<Option<f64>>, f64)> {
    let half = (t[t.len() - 1] - t[0]) / 2.;
    let middle = t[0] + half;
    let origin = x.iter().flatten().next()?;
    Some((
        t.iter().map(|t| (t - middle) / half).collect(),
        x.iter().map(|x| x.map(|x| x - origin)).collect(),
        half,
    ))
}
fn scaled(contacts: &[Contact], half: f64) -> Vec<Contact> {
    contacts
        .iter()
        .map(|c| Contact {
            steps: c.steps.clone(),
            change: c.change * half,
        })
        .collect()
}
fn loosest(marks: usize) -> f64 {
    5. * (marks as f64 / 2.).log10() + 2.
}

/// The steps an impact near mark `i` lasted, or `None` when gradual motion
/// explains the marks at least as well, and what the other candidates imply.
pub(super) fn contact(
    t: &[f64],
    axes: &[Vec<Option<f64>>; 2],
    i: usize,
    between: Range<usize>,
    noise: &Noise,
) -> (Option<Contact>, Option<Doubt>) {
    let start = between.start.max(i.saturating_sub(AROUND));
    let end = between.end.min(i + AROUND + 1);
    let near = start.max(i.saturating_sub(REACH))..end.min(i + REACH + 1);
    let mut change = 0_f64;
    for axis in axes {
        // Compare the average velocities before and after
        let slope = |r: Range<usize>| {
            let mut marks = r.filter_map(|k| Some((t[k], axis[k]?)));
            let (a, b) = (marks.next()?, marks.next_back()?);
            Some((b.1 - a.1) / (b.0 - a.0))
        };
        if let (Some(a), Some(b)) = (slope(near.start..i), slope(i + 1..near.end)) {
            change = change.hypot(b - a);
        }
    }
    let around = |steps: Range<usize>| Contact { steps, change };
    let ([Some(x), Some(y)], true) = (
        [0, 1].map(|k| normalize(&t[start..end], &axes[k][start..end])),
        change > 0. && i >= start + 3 && i + 4 <= end,
    ) else {
        return (Some(around(i - 1..i + 1)), None);
    };
    let local = [x, y];
    struct Candidate {
        steps: Option<Range<usize>>,
        /// Drift and correlation of each axis
        settings: [(f64, f64); 2],
        score: f64,
    }
    let inside = |steps: &Option<Range<usize>>, half: f64| -> Vec<Contact> {
        let shifted = steps.iter().map(|s| around(s.start - start..s.end - start));
        scaled(&shifted.collect::<Vec<_>>(), half)
    };
    let judge = |steps: Option<Range<usize>>, share: f64| {
        let mut score = share.ln();
        let settings = [0, 1].map(|k| {
            let (u, x, half) = &local[k];
            let contacts = inside(&steps, *half);
            let mut best = (f64::NEG_INFINITY, (STEADY, 0.));
            let mut drift = STEADY;
            while drift < loosest(u.len()) {
                for r in [0., 0.6] {
                    let q = 10_f64.powf(drift);
                    let model = Model {
                        drift: q,
                        profile: &[],
                        correlation: r,
                        contacts: &contacts,
                    };
                    if let Some(p) = filter(u, x, model, noise, None)
                        && p.log_likelihood > best.0
                    {
                        best = (p.log_likelihood, (drift, r));
                    }
                }
                drift += 2.;
            }
            score += best.0;
            best.1
        });
        Candidate {
            steps,
            settings,
            score,
        }
    };
    let mut tried = vec![judge(None, 1.)];
    for length in [1, 2, 3, 4, 5, 6, 8, 11, 15] {
        // Every start that keeps the impact inside, coarser for long contacts
        let starts: Vec<_> = (0..=length)
            .step_by(1 + length / 6)
            .filter_map(|lead| i.checked_sub(lead))
            .filter(|from| *from >= start + 2 && from + length + 3 <= end)
            .collect();
        let share = 1. / starts.len().max(1) as f64;
        tried.extend(
            starts
                .iter()
                .map(|&from| judge(Some(from..from + length), share)),
        );
    }
    tried.sort_by(|a, b| b.score.total_cmp(&a.score));
    let top = tried[0].score;
    if !top.is_finite() {
        return (Some(around(i - 1..i + 1)), None);
    }
    let likely = || {
        tried
            .iter()
            .map(|c| (c, (c.score - top).exp()))
            .take_while(|(_, w)| *w > 0.02)
            .take(16)
    };
    let spread = [0, 1].map(|k| {
        let (u, x, half) = &local[k];
        let mut first = vec![];
        let mut sums = vec![(0., 0., 0.); u.len()];
        let mut total = 0.;
        for (c, weight) in likely() {
            let (drift, r) = c.settings[k];
            let contacts = inside(&c.steps, *half);
            let model = Model {
                drift: 10_f64.powf(drift),
                profile: &[],
                correlation: r,
                contacts: &contacts,
            };
            let Some(pass) = detailed(u, x, model, noise) else {
                continue;
            };
            let v = velocities_of(&pass, u, x, &contacts);
            total += weight;
            for (sum, (v, variance)) in sums.iter_mut().zip(&v) {
                sum.0 += weight * v;
                sum.1 += weight * v * v;
                sum.2 += weight * variance;
            }
            if first.is_empty() {
                first = v;
            }
        }
        let shifts = sums.iter().zip(&first).map(|(sum, first)| {
            let mean = sum.0 / total;
            let variance = (sum.1 + sum.2) / total - mean * mean;
            (
                (mean - first.0) / half,
                (variance - first.1).max(0.) / half / half,
            )
        });
        shifts.collect()
    });
    let doubt = Doubt {
        start,
        axes: spread,
    };
    (tried[0].steps.clone().map(around), Some(doubt))
}

/// Velocity and its one-sigma random error at every time, for at least five
/// marks. Skipped marks are `None` and get a velocity from the others.
pub(super) fn velocities(
    t: &[f64],
    x: &[Option<f64>],
    noise: &Noise,
    contacts: &[Contact],
) -> Result<Vec<(f64, f64)>, Error> {
    let (u, x, half) = normalize(t, x).ok_or(Error::Numeric)?;
    let contacts = scaled(contacts, half);
    let survey = |profile: &[f64]| {
        // From one quadratic to a separate acceleration for every few marks
        let last = ((loosest(t.len()) - STEADY) / STEP).ceil() as i32;
        let mut passes: Vec<(f64, f64, f64)> = vec![];
        for correlation in CORRELATIONS {
            let mut tried = std::collections::BTreeMap::new();
            let mut score = |i: i32| {
                *tried.entry(i).or_insert_with(|| {
                    let model = Model {
                        drift: 10_f64.powf(STEADY + STEP * f64::from(i)),
                        profile,
                        correlation,
                        contacts: &contacts,
                    };
                    filter(&u, &x, model, noise, None)
                        .map_or(f64::NEG_INFINITY, |p| p.log_likelihood)
                })
            };
            let best = (0..=last)
                .step_by(4)
                .max_by(|&a, &b| score(a).total_cmp(&score(b)))
                .unwrap_or(0);
            for i in (best - 6).max(0)..=(best + 6).min(last) {
                score(i);
            }
            passes.extend(
                tried
                    .into_iter()
                    .map(|(i, l)| (STEADY + STEP * f64::from(i), correlation, l)),
            );
        }
        passes
    };
    let peak = |passes: &[(f64, f64, f64)]| {
        passes
            .iter()
            .copied()
            .max_by(|a, b| a.2.total_cmp(&b.2))
            .unwrap_or((STEADY, 0., f64::NEG_INFINITY))
    };
    let mut varying = vec![];
    let mut passes = survey(&varying);
    let mut top = peak(&passes);
    if !top.2.is_finite() {
        return Err(Error::Numeric);
    }
    let model = Model {
        drift: 10_f64.powf(top.0),
        profile: &[],
        correlation: top.1,
        contacts: &contacts,
    };
    let candidate = profile(&u, &x, model, noise);
    let again = survey(&candidate);
    if peak(&again).2 > top.2 + 3. {
        top = peak(&again);
        passes = again;
        varying = candidate;
    }
    let mut total = 0.;
    let mut sums = vec![(0., 0., 0.); t.len()];
    for (drift, correlation, l) in passes {
        let weight = (l - top.2).exp();
        if weight < 0.01 {
            continue;
        }
        let model = Model {
            drift: 10_f64.powf(drift),
            profile: &varying,
            correlation,
            contacts: &contacts,
        };
        let Some(pass) = detailed(&u, &x, model, noise) else {
            continue;
        };
        total += weight;
        let v = velocities_of(&pass, &u, &x, &contacts);
        for (sum, (v, variance)) in sums.iter_mut().zip(v) {
            sum.0 += weight * v;
            sum.1 += weight * v * v;
            sum.2 += weight * variance;
        }
    }
    sums.into_iter()
        .map(|(v, vv, variance)| {
            let v = v / total;
            let sigma = (variance / total + (vv / total - v * v).max(0.)).sqrt();
            let pair = (v / half, sigma / half);
            (pair.0.is_finite() && pair.1.is_finite())
                .then_some(pair)
                .ok_or(Error::Numeric)
        })
        .collect()
}
