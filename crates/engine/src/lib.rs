//! Portable physics analysis. Coordinates refer to the upright, full-resolution image.
mod auto;
mod camera;
mod curve;
mod fit;
mod measurement;
mod mechanics;
mod oscillation;
mod project;
mod session;
mod view;

pub use auto::{AutoFit, AutoRequest, AutoSegment, Motion};
pub use camera::{CameraMotion, CameraPose, CameraRegion};
pub use curve::{CurveFit, CurveParameters, CurveRequest, FitModel, FitTarget};
pub use fit::{Axis, Fit, FitStatistics, Model, PolynomialFit};
pub use measurement::{
    MeasurementOptions, MeasurementRow, MeasurementStatus, Measurements, TrackMeasurements,
};
pub use mechanics::{Interval, MechanicalSample, Mechanics};
pub use oscillation::SinusoidalFit;
pub use project::{Calibration, Clip, Mark, Media, Project, Timestamp};
pub use session::{Edit, Experiment, History, Ruler, Session, Track};
pub use view::{Agreement, EdgeGuide, GuideKind, LengthGuide, View, ViewGuides, ViewReport};

use serde::Serialize;
use std::fmt::Write;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("unsupported project version {0}")]
    Version(u32),
    #[error("missing image dimensions or frame times")]
    Media,
    #[error("frame {0} has an invalid or non-increasing timestamp")]
    Time(usize),
    #[error("expected an inclusive frame range, positive stride and valid time settings")]
    Clip,
    #[error("set a finite origin, axis angle and positive scale before analyzing in meters")]
    Calibration,
    #[error("invalid camera motion or reference frame")]
    Camera,
    #[error("{0}")]
    View(&'static str),
    #[error("mark at frame {0} is out of bounds or duplicated")]
    Mark(usize),
    #[error("fit requires enough distinct marked times inside its inclusive frame range")]
    Fit,
    #[error(
        "choose a frequency range spanning at least one cycle and less than half a cycle per sampling gap"
    )]
    FrequencyRange,
    #[error("frequency limits apply only to sinusoidal fits")]
    FrequencyBounds,
    #[error("select a shorter interval or narrower frequency range for the sinusoidal fit")]
    FrequencyBudget,
    #[error("calculation out of numeric range")]
    Numeric,
    #[error("unknown or duplicate track ID {0}")]
    Track(u32),
    #[error("use a nonempty track name and a positive mass in kg when provided")]
    TrackProperties,
    #[error("the experiment needs at least one track")]
    LastTrack,
    #[error("frame {0} is not a sampled step in the current clip")]
    Step(usize),
    #[error("nothing to undo or redo")]
    History,
    #[error("each selected track must have a mass for system measurements")]
    MissingMass,
    #[error("no complete interval of measurements in this selection")]
    Incomplete,
    #[error(
        "choose an odd measurement window from 5 to 31 steps, a positive pixel uncertainty if supplied, and nonnegative fractional uncertainties"
    )]
    MeasurementOptions,
    #[error("measurement breaks must be increasing sampled frames after the clip start")]
    MeasurementBreak,
}

#[derive(Clone, Copy, Debug, serde::Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Sample {
    pub frame: usize,
    pub t_s: f64,
    pub position_m: Option<Point>,
    pub velocity_m_s: Option<Point>,
    pub acceleration_m_s2: Option<Point>,
}

#[derive(Debug, Serialize)]
pub struct Analysis {
    pub samples: Vec<Sample>,
}

impl Analysis {
    /// Missing measurements are blank, including at observation gaps and endpoints.
    pub fn csv(&self) -> String {
        let mut csv = String::from("frame,t_s,x_m,y_m,vx_m_s,vy_m_s,ax_m_s2,ay_m_s2\n");
        for row in &self.samples {
            write!(csv, "{},{}", row.frame, row.t_s).unwrap();
            for value in [row.position_m, row.velocity_m_s, row.acceleration_m_s2] {
                match value {
                    Some(p) => write!(csv, ",{},{}", p.x, p.y).unwrap(),
                    None => csv.push_str(",,"),
                }
            }
            csv.push('\n');
        }
        csv
    }
}
