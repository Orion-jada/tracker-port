use crate::{Error, Mechanics, Model, PolynomialFit, SinusoidalFit, fit, oscillation};
use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, Deserialize, Serialize)]
pub enum FitTarget {
    X,
    Y,
    Vx,
    Vy,
    Angle,
    Omega,
}

impl FitTarget {
    /// Units of the value, its slope and its curvature.
    pub(crate) fn units(self) -> (&'static str, &'static str, &'static str) {
        use FitTarget::*;
        match self {
            X | Y => ("m", "m/s", "m/s²"),
            Vx | Vy => ("m/s", "m/s²", "m/s³"),
            Angle => ("rad", "rad/s", "rad/s²"),
            Omega => ("rad/s", "rad/s²", "rad/s³"),
        }
    }
}

#[derive(Debug, Copy, Clone, Deserialize, Serialize)]
pub enum FitModel {
    Linear,
    Quadratic,
    Sinusoidal,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CurveRequest {
    pub target: FitTarget,
    pub model: FitModel,
    pub first: usize,
    pub last: usize,
    pub min_hz: Option<f64>,
    pub max_hz: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct CurveFit {
    pub target: FitTarget,
    pub unit: &'static str,
    pub slope_unit: &'static str,
    pub curvature_unit: &'static str,
    #[serde(flatten)]
    pub parameters: CurveParameters,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum CurveParameters {
    Polynomial(PolynomialFit),
    Sinusoidal(SinusoidalFit),
}

impl Mechanics {
    /// Select from the same measured series displayed in tables and plots.
    /// Compute derivatives on the full clip before selecting the fit interval.
    pub fn curve_fit(&self, request: CurveRequest) -> Result<CurveFit, Error> {
        use FitTarget::*;
        let CurveRequest {
            target,
            model,
            first,
            last,
            min_hz,
            max_hz,
        } = request;
        let (unit, slope_unit, curvature_unit) = target.units();
        let data: Vec<_> = self
            .samples
            .iter()
            .filter_map(|sample| {
                let k = sample.kinematics;
                if !(first..=last).contains(&k.frame) {
                    return None;
                }
                let v = match target {
                    X => k.position_m?.x,
                    Y => k.position_m?.y,
                    Vx => k.velocity_m_s?.x,
                    Vy => k.velocity_m_s?.y,
                    Angle => sample.angle_rad?,
                    Omega => sample.omega_rad_s?,
                };
                Some((k.t_s, v))
            })
            .collect();
        let parameters = match model {
            FitModel::Sinusoidal => {
                CurveParameters::Sinusoidal(oscillation::oscillation(data, min_hz, max_hz)?)
            }
            FitModel::Linear | FitModel::Quadratic => {
                if min_hz.is_some() || max_hz.is_some() {
                    return Err(Error::FrequencyBounds);
                }
                let m = if matches!(model, FitModel::Quadratic) {
                    Model::Quadratic
                } else {
                    Model::Linear
                };
                CurveParameters::Polynomial(fit::fit_polynomial(&data, m)?)
            }
        };
        Ok(CurveFit {
            target,
            unit,
            slope_unit,
            curvature_unit,
            parameters,
        })
    }
}
