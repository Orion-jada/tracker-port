//! Oscillations versus actual experiment time for a spring or small-angle pendulum.
//! At each trial frequency, solve the offset and both quadratures linearly.
//! Only the frequency needs a one-dimensional search.
use crate::{Error, FitModel, fit};
use serde::Serialize;
use std::f64::consts::TAU;

/// value = offset + amplitude * sin(omega * (time - reference) + phase)
#[derive(Debug, Clone, Serialize)]
pub struct SinusoidalFit {
    pub model: FitModel,
    pub count: usize,
    pub reference_s: f64,
    pub offset: f64,
    pub amplitude: f64,
    pub phase_rad: f64,
    pub frequency_hz: f64,
    pub period_s: f64,
    pub omega_rad_s: f64,
    pub rms: f64,
    pub r_squared: f64,
    pub at_search_limit: bool,
}

#[derive(Clone, Copy)]
struct Trial {
    hz: f64,
    offset: f64,
    cos: f64,
    sin: f64,
    sse: f64,
}

fn evaluate(data: &[(f64, f64)], basis: &mut [(f64, f64)], hz: f64) -> Option<Trial> {
    let mut mean = (0., 0., 0.);
    for (&(t, y), row) in data.iter().zip(basis.iter_mut()) {
        *row = (TAU * hz * t).sin_cos();
        mean.0 += row.0;
        mean.1 += row.1;
        mean.2 += y;
    }
    let n = data.len() as f64;
    let (s, c, m) = (mean.0 / n, mean.1 / n, mean.2 / n);
    let (mut ss, mut cc, mut sc, mut sy, mut cy) = (0., 0., 0., 0., 0.);
    for (&(_, y), &(a, b)) in data.iter().zip(basis.iter()) {
        let (u, v) = (a - s, b - c);
        ss += u * u;
        cc += v * v;
        sc += u * v;
        sy += u * (y - m);
        cy += v * (y - m);
    }
    let det = ss * cc - sc * sc;
    if det <= 1e-12 * n * n {
        return None;
    }
    let sin = (sy * cc - cy * sc) / det;
    let cos = (cy * ss - sy * sc) / det;
    let offset = m - sin * s - cos * c;
    let sse = data
        .iter()
        .zip(basis.iter())
        .map(|(&(_, y), &(a, b))| (y - (offset + sin * a + cos * b)).powi(2))
        .sum::<f64>();
    sse.is_finite().then_some(Trial {
        hz,
        offset,
        cos,
        sin,
        sse,
    })
}

pub(crate) fn oscillation(
    mut pairs: Vec<(f64, f64)>,
    min_hz: Option<f64>,
    max_hz: Option<f64>,
) -> Result<SinusoidalFit, Error> {
    let count = pairs.len();
    if count < 8
        || pairs.windows(2).any(|p| p[0].0 >= p[1].0)
        || pairs.iter().all(|p| p.1 == pairs[0].1)
    {
        return Err(Error::Fit);
    }
    let reference_s = pairs[0].0;
    for pair in &mut pairs {
        pair.0 -= reference_s;
    }
    let span = pairs[count - 1].0;
    let longest_gap = pairs
        .windows(2)
        .map(|pair| pair[1].0 - pair[0].0)
        .fold(0., f64::max);
    // Demand at least one full cycle in the selection and less than a
    // half turn between consecutive observations, including across gaps.
    let floor = 1. / span;
    let ceiling = 0.5 / longest_gap;
    let lo = min_hz.unwrap_or(floor);
    let hi = max_hz.unwrap_or(ceiling * (1. - 1e-6));
    if !lo.is_finite() || !hi.is_finite() || lo < floor || hi >= ceiling || hi <= lo || lo <= 0. {
        return Err(Error::FrequencyRange);
    }
    // Eight trials per natural frequency interval. Limit CPU per query
    // so long experiments can still be fitted with tighter user bounds.
    let bins = (((hi - lo) * span * 8.).ceil() as usize).max(16);
    if bins.saturating_add(100).saturating_mul(count) > 8_000_000 {
        return Err(Error::FrequencyBudget);
    }
    let mut basis = vec![(0., 0.); count];
    let step = (hi - lo) / bins as f64;
    let mut best = (0..=bins)
        .filter_map(|i| evaluate(&pairs, &mut basis, lo + step * i as f64))
        .min_by(|a, b| a.sse.total_cmp(&b.sse))
        .ok_or(Error::Fit)?;
    let (mut a, mut b) = ((best.hz - step).max(lo), (best.hz + step).min(hi));
    // Refine the winning grid cell. Track the endpoints too, so a
    // too-narrow search interval is always detectable by the caller.
    for _ in 0..48 {
        let d = (b - a) / 3.;
        let left = evaluate(&pairs, &mut basis, a + d);
        let right = evaluate(&pairs, &mut basis, b - d);
        for candidate in [left, right].into_iter().flatten() {
            if candidate.sse < best.sse {
                best = candidate;
            }
        }
        if left.map_or(f64::INFINITY, |t| t.sse) < right.map_or(f64::INFINITY, |t| t.sse) {
            b -= d;
        } else {
            a += d;
        }
    }
    let amplitude = best.sin.hypot(best.cos);
    let period_s = 1. / best.hz;
    let omega_rad_s = TAU * best.hz;
    if !amplitude.is_finite() || !period_s.is_finite() || !omega_rad_s.is_finite() {
        return Err(Error::Numeric);
    }
    Ok(SinusoidalFit {
        model: FitModel::Sinusoidal,
        count,
        reference_s,
        offset: best.offset,
        amplitude,
        phase_rad: best.cos.atan2(best.sin),
        frequency_hz: best.hz,
        period_s,
        omega_rad_s,
        rms: (best.sse / count as f64).sqrt(),
        r_squared: fit::r_squared(&pairs, best.sse).ok_or(Error::Fit)?,
        at_search_limit: (best.hz - lo).min(hi - best.hz) <= step * 1e-5,
    })
}
