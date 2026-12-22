use crate::{Analysis, Error, Point, Sample};
use serde::Serialize;
use std::ops::RangeInclusive;

#[derive(Clone, Copy, Debug, serde::Deserialize, Serialize)]
pub enum Model {
    Linear,
    Quadratic,
}

#[derive(Clone, Copy, Debug, serde::Deserialize, Serialize)]
pub enum Axis {
    X,
    Y,
}

/// Position = c0 + c1 * (t - reference_s) + c2 * (t - reference_s)^2.
/// Centering keeps coefficients meaningful even for large time origins.
#[derive(Debug, Serialize)]
pub struct Fit {
    pub axis: Axis,
    pub model: Model,
    pub count: usize,
    pub reference_s: f64,
    pub c0_m: f64,
    pub c1_m_s: f64,
    pub c2_m_s2: f64,
    pub rms_m: f64,
    pub statistics: FitStatistics,
}

/// Ordinary least squares assuming independent position errors of equal variance.
/// Standard errors exclude calibration, frame timing and other systematic errors.
#[derive(Debug, Serialize)]
pub struct FitStatistics {
    pub degrees_of_freedom: usize,
    pub r_squared: Option<f64>,
    pub slope_se_m_s: Option<f64>,
    pub acceleration_m_s2: Option<f64>,
    pub acceleration_se_m_s2: Option<f64>,
}

pub(crate) fn r_squared(data: &[(f64, f64)], sse: f64) -> Option<f64> {
    let y0 = data.first()?.1;
    let delta = data.iter().map(|&(_, v)| v - y0).sum::<f64>() / data.len() as f64;
    let total = data
        .iter()
        .map(|&(_, v)| (v - y0 - delta).powi(2))
        .sum::<f64>();
    if total == 0. || !total.is_finite() {
        return None;
    }
    let r2 = 1. - sse / total;
    r2.is_finite().then_some(r2)
}

impl Analysis {
    pub(crate) fn marked(&self, axis: Axis, frames: RangeInclusive<usize>) -> Vec<(f64, f64)> {
        self.samples
            .iter()
            .filter(|s| frames.contains(&s.frame))
            .filter_map(|s| {
                s.position_m.map(|p| {
                    (
                        s.t_s,
                        match axis {
                            Axis::X => p.x,
                            Axis::Y => p.y,
                        },
                    )
                })
            })
            .collect()
    }

    /// The fit uses only marked frames in the selection. It never fills gaps.
    pub fn fit(
        &self,
        axis: Axis,
        model: Model,
        frames: RangeInclusive<usize>,
    ) -> Result<Fit, Error> {
        let pairs = self.marked(axis, frames);
        let result = fit_polynomial(&pairs, model)?;
        Ok(Fit {
            axis,
            model,
            count: result.count,
            reference_s: result.reference_s,
            c0_m: result.c0,
            c1_m_s: result.c1,
            c2_m_s2: result.c2,
            rms_m: result.rms,
            statistics: FitStatistics {
                degrees_of_freedom: result.degrees_of_freedom,
                r_squared: result.r_squared,
                slope_se_m_s: result.slope_se,
                acceleration_m_s2: result.second_derivative,
                acceleration_se_m_s2: result.second_derivative_se,
            },
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PolynomialFit {
    pub model: Model,
    pub count: usize,
    pub reference_s: f64,
    pub c0: f64,
    pub c1: f64,
    pub c2: f64,
    pub rms: f64,
    pub degrees_of_freedom: usize,
    pub r_squared: Option<f64>,
    pub slope_se: Option<f64>,
    pub second_derivative: Option<f64>,
    pub second_derivative_se: Option<f64>,
}

pub(crate) fn fit_polynomial(pairs: &[(f64, f64)], model: Model) -> Result<PolynomialFit, Error> {
    let regression = polynomial(pairs, model)?;
    let reference_s = regression.reference;
    let [a, b, c] = regression.coefficients;
    let sse = pairs
        .iter()
        .map(|&(t, y)| {
            let u = t - reference_s;
            (y - (a + u * (b + c * u))).powi(2)
        })
        .sum::<f64>();
    let rms = (sse / pairs.len() as f64).sqrt();
    let quadratic = matches!(model, Model::Quadratic);
    let degrees_of_freedom = pairs.len() - if quadratic { 3 } else { 2 };
    let sigma = (degrees_of_freedom > 0).then(|| (sse / degrees_of_freedom as f64).sqrt());
    // The centered linear and orthogonal quadratic basis functions
    // have uncorrelated estimates. Transform back to the reported epoch.
    let slope_se = sigma.map(|s| {
        let extra = if quadratic {
            regression.mix.powi(2) / regression.qq
        } else {
            0.
        };
        s * (1. / regression.xx + extra).sqrt() / regression.span
    });
    let second_derivative = quadratic.then_some(2. * c);
    let second_derivative_se = sigma
        .filter(|_| quadratic)
        .map(|s| 2. * s / regression.qq.sqrt() / regression.span / regression.span);
    if !rms.is_finite()
        || [slope_se, second_derivative, second_derivative_se]
            .into_iter()
            .flatten()
            .any(|v| !v.is_finite())
    {
        return Err(Error::Numeric);
    }
    Ok(PolynomialFit {
        model,
        count: pairs.len(),
        reference_s,
        c0: a,
        c1: b,
        c2: c,
        rms,
        degrees_of_freedom,
        r_squared: r_squared(pairs, sse),
        slope_se,
        second_derivative,
        second_derivative_se,
    })
}

struct Regression {
    reference: f64,
    coefficients: [f64; 3],
    span: f64,
    xx: f64,
    qq: f64,
    mix: f64,
}

// Least squares on a centered, scaled time axis. Orthogonalize the quadratic
// against both lower-order terms to avoid solving normal equations.
fn polynomial(data: &[(f64, f64)], model: Model) -> Result<Regression, Error> {
    let quadratic = matches!(model, Model::Quadratic);
    if data.len() < if quadratic { 3 } else { 2 } {
        return Err(Error::Fit);
    }
    let n = data.len() as f64;
    let first = data[0].0;
    let span = data.last().unwrap().0 - first;
    if !span.is_finite() || span <= 0. {
        return Err(Error::Fit);
    }
    let mean = data.iter().map(|&(t, _)| (t - first) / span).sum::<f64>() / n;
    let avg = data.iter().map(|&(_, y)| y).sum::<f64>() / n;
    let values = || {
        data.iter()
            .map(|&(t, y)| ((t - first) / span - mean, y - avg))
    };
    let xx = values().map(|(x, _)| x * x).sum::<f64>();
    let slope = values().map(|(x, y)| x * y).sum::<f64>() / xx;
    let (c, tilt, qq) = if quadratic {
        let tilt = values().map(|(x, _)| x * x * x).sum::<f64>() / xx;
        let q = |x: f64| x * x - xx / n - tilt * x;
        let qq = values().map(|(x, _)| q(x).powi(2)).sum::<f64>();
        if qq <= f64::EPSILON * xx {
            return Err(Error::Fit);
        }
        (values().map(|(x, y)| q(x) * y).sum::<f64>() / qq, tilt, qq)
    } else {
        (0., 0., 0.)
    };
    let reference = first + mean * span;
    let shift = (reference - first) / span - mean;
    let b = slope - c * tilt;
    let coefficients = [
        avg - c * xx / n + shift * (b + c * shift),
        (b + 2. * c * shift) / span,
        c / span / span,
    ];
    if !reference.is_finite() || !coefficients.iter().all(|v| v.is_finite()) {
        return Err(Error::Numeric);
    }
    Ok(Regression {
        reference,
        coefficients,
        span,
        xx,
        qq,
        mix: 2. * shift - tilt,
    })
}

/// Residualize an observed axis or a candidate extra term against the
/// same time basis used for a local constant-acceleration fit.
pub(crate) fn remove_quadratic(data: &mut [(f64, f64)]) -> Result<(), Error> {
    let fit = polynomial(data, Model::Quadratic)?;
    let [a, b, c] = fit.coefficients;
    for (t, value) in data {
        let dt = *t - fit.reference;
        *value -= a + dt * (b + c * dt);
    }
    Ok(())
}

pub(crate) struct LocalFit {
    pub position: f64,
    pub velocity: f64,
    pub acceleration: f64,
    pub velocity_gain: f64,
    pub acceleration_gain: f64,
    pub residual_sd: f64,
}

/// Times and positions are relative to the sample being evaluated. The
/// derivative at t = 0 generally differs from that at the mean time on a
/// variable-rate clip. Gains are standard errors for unit position noise.
pub(crate) fn local_fit(data: &[(f64, f64)]) -> Result<LocalFit, Error> {
    debug_assert!(data.len() >= 5);
    let fit = polynomial(data, Model::Quadratic)?;
    let [a, b, c] = fit.coefficients;
    let sse = data
        .iter()
        .map(|&(t, y)| {
            let d = t - fit.reference;
            (y - (a + d * (b + c * d))).powi(2)
        })
        .sum::<f64>();
    let position = a - fit.reference * (b - c * fit.reference);
    let velocity = b - 2. * c * fit.reference;
    let acceleration = 2. * c;
    let mix = fit.mix - 2. * fit.reference / fit.span;
    let velocity_gain = (1. / fit.xx + mix.powi(2) / fit.qq).sqrt() / fit.span;
    let acceleration_gain = 2. / fit.qq.sqrt() / fit.span / fit.span;
    let residual_sd = (sse / (data.len() - 3) as f64).sqrt();
    if [
        position,
        velocity,
        acceleration,
        velocity_gain,
        acceleration_gain,
        residual_sd,
    ]
    .iter()
    .any(|v| !v.is_finite())
    {
        return Err(Error::Numeric);
    }
    Ok(LocalFit {
        position,
        velocity,
        acceleration,
        velocity_gain,
        acceleration_gain,
        residual_sd,
    })
}

// Three-point derivative of the local interpolating parabola, including
// unequal sample intervals. Five-point local least squares for acceleration.
pub(crate) fn differentiate(rows: &mut [Sample]) -> Result<(), Error> {
    for i in 1..rows.len().saturating_sub(1) {
        let [a, b, c] = [rows[i - 1], rows[i], rows[i + 1]];
        let (Some(p), Some(q), Some(r)) = (a.position_m, b.position_m, c.position_m) else {
            continue;
        };
        let left = b.t_s - a.t_s;
        let right = c.t_s - b.t_s;
        let speed = |p: f64, q: f64, r: f64| {
            ((q - p) / left * right + (r - q) / right * left) / (left + right)
        };
        let v = Point {
            x: speed(p.x, q.x, r.x),
            y: speed(p.y, q.y, r.y),
        };
        if !v.finite() {
            return Err(Error::Numeric);
        }
        rows[i].velocity_m_s = Some(v);
        if i < 2 || i + 2 >= rows.len() {
            continue;
        }
        let window = &rows[i - 2..=i + 2];
        if window[0].position_m.is_none() || window[4].position_m.is_none() {
            continue;
        }
        let acceleration = |component: fn(Point) -> f64| -> Result<f64, Error> {
            let data: [_; 5] = std::array::from_fn(|j| {
                let s = window[j];
                (s.t_s, component(s.position_m.unwrap()))
            });
            Ok(2. * polynomial(&data, Model::Quadratic)?.coefficients[2])
        };
        let acc = Point {
            x: acceleration(|p| p.x)?,
            y: acceleration(|p| p.y)?,
        };
        if !acc.finite() {
            return Err(Error::Numeric);
        }
        rows[i].acceleration_m_s2 = Some(acc);
    }
    Ok(())
}
