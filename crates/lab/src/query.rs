//! Identical query vocabulary and calculations for native IPC and the browser worker.
use serde::{Deserialize, Serialize};
use tracker_engine::{
    AutoFit, AutoRequest, Axis, CurveFit, CurveRequest, Fit, Interval, MeasurementOptions,
    Measurements, Mechanics, Model, Session,
};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Query {
    Series,
    Measurements(MeasurementOptions),
    CurveFit(CurveRequest),
    AutoFit(AutoRequest),
    Fit {
        axis: Axis,
        model: Model,
        first: usize,
        last: usize,
    },
    Interval {
        first: usize,
        last: usize,
    },
    Csv,
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum Data {
    Series(Mechanics),
    Measurements(Measurements),
    CurveFit(CurveFit),
    AutoFit(AutoFit),
    Fit(Fit),
    Interval(Interval),
    Csv(String),
}

impl Query {
    pub fn run(self, session: &Session, tracks: &[u32]) -> Result<Data, tracker_engine::Error> {
        let series = || session.mechanics(tracks);
        Ok(match self {
            Self::Series => Data::Series(series()?),
            Self::Measurements(options) => {
                Data::Measurements(session.measurements(tracks, options)?)
            }
            Self::CurveFit(request) => Data::CurveFit(series()?.curve_fit(request)?),
            Self::AutoFit(request) => Data::AutoFit(series()?.auto_fit(request)?),
            Self::Fit {
                axis,
                model,
                first,
                last,
            } => Data::Fit(series()?.motion().fit(axis, model, first..=last)?),
            Self::Interval { first, last } => Data::Interval(series()?.interval(first..=last)?),
            Self::Csv => Data::Csv(series()?.csv()),
        })
    }
}
