//! Optional Cartesian derivative estimates. Input observations and the
//! standard analysis path stay independent of this view.
use crate::{Calibration, Error, Point, Sample, Session, fit, project};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fmt::Write, ops::Range};

mod arc;
mod impact;

const MAX_WINDOW: usize = 31;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct MeasurementOptions {
    /// Maximum odd number of observations. Fits shift away from impacts.
    pub window: usize,
    /// Independent, isotropic one-sigma localization error in source pixels.
    pub position_sigma_px: Option<f64>,
    /// Common relative uncertainties (0.01 means 1%). They do not average down.
    pub scale_sigma_fraction: f64,
    pub time_sigma_fraction: f64,
    /// Each listed source frame begins an independent segment.
    pub break_before: Vec<usize>,
}

impl Default for MeasurementOptions {
    fn default() -> Self {
        Self {
            window: 11,
            position_sigma_px: None,
            scale_sigma_fraction: 0.,
            time_sigma_fraction: 0.,
            break_before: vec![],
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Measurements {
    pub length_unit: &'static str,
    pub options: MeasurementOptions,
    pub tracks: Vec<TrackMeasurements>,
}

#[derive(Debug, Serialize)]
pub struct TrackMeasurements {
    pub track: u32,
    /// None when the data do not resolve a noise level.
    pub position_sigma_px: Option<f64>,
    /// Likely velocity discontinuities, expressed as source frame numbers.
    pub impact_frames: Vec<usize>,
    pub samples: Vec<MeasurementRow>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementStatus {
    Missing,
    Edge,
    Fit,
    PoorFit,
    Unverified,
}

#[derive(Debug, Serialize)]
pub struct MeasurementRow {
    pub frame: usize,
    pub t_s: f64,
    pub position: Option<Point>,
    pub raw_velocity: Option<Point>,
    pub raw_acceleration: Option<Point>,
    pub velocity: Option<Point>,
    pub acceleration: Option<Point>,
    pub position_sigma: Option<Point>,
    pub velocity_sigma: Option<Point>,
    pub acceleration_sigma: Option<Point>,
    /// Marks behind the acceleration estimate, 0 when it is the raw value.
    pub window_used: usize,
    /// Marks behind the velocity estimate, 0 when it is the raw value.
    pub velocity_marks: usize,
    pub status: MeasurementStatus,
}

impl Session {
    /// Independent tracks, even when masses are absent. Pixel mode uses a
    /// lower-left origin and the same right/up convention as calibration.
    pub fn measurements(
        &self,
        ids: &[u32],
        options: MeasurementOptions,
    ) -> Result<Measurements, Error> {
        let e = self.experiment();
        if ids.is_empty() {
            return Err(Error::LastTrack);
        }
        if !(5..=MAX_WINDOW).contains(&options.window)
            || options.window.is_multiple_of(2)
            || options
                .position_sigma_px
                .is_some_and(|v| !v.is_finite() || v <= 0.)
            || [options.scale_sigma_fraction, options.time_sigma_fraction]
                .iter()
                .any(|v| !v.is_finite() || *v < 0.)
        {
            return Err(Error::MeasurementOptions);
        }
        let mut last = e.clip.start;
        for &frame in &options.break_before {
            if frame <= last || !e.clip.includes(frame) {
                return Err(Error::MeasurementBreak);
            }
            last = frame;
        }
        if e.calibration.is_none() && options.scale_sigma_fraction > 0. {
            return Err(Error::Calibration);
        }
        let cal = e.calibration.unwrap_or(Calibration {
            origin_px: Point {
                x: 0.,
                y: f64::from(e.media.height - 1),
            },
            pixels_per_meter: 1.,
            angle_rad: 0.,
            view: None,
        });
        let mut seen = BTreeSet::new();
        let mut tracks = Vec::new();
        for &id in ids {
            if !seen.insert(id) {
                return Err(Error::Track(id));
            }
            let marks = &self.track(id)?.marks;
            let mut raw =
                project::positions(&e.media, e.clip, cal, marks, e.camera_motion.as_ref())?;
            let runs = segments(&raw, &options.break_before);
            let sigma_px = match options.position_sigma_px {
                Some(v) => Some(v),
                None => estimate_jitter(&raw, &runs, cal.pixels_per_meter)?,
            };
            let sigma = sigma_px.map(|s| s / cal.pixels_per_meter);
            if sigma.is_some_and(|s| !s.is_finite() || s <= 0.) {
                return Err(Error::Numeric);
            }
            let mut samples: Vec<_> = raw.iter().map(MeasurementRow::from).collect();
            let mut impact_frames = Vec::new();
            // Integer-step motion can leave a zero median jitter even across
            // a real reversal. Use the scale of rounding to the nearest pixel
            // for detection only. Never report this as measured uncertainty.
            let pixel = cal.pixels_per_meter.recip();
            let detection_scale = sigma.unwrap_or(pixel / 12_f64.sqrt());
            for range in runs {
                let segment = &mut raw[range.clone()];
                fit::differentiate(segment)?;
                let events = impact::detect(segment, detection_scale)?;
                impact_frames.extend(events.iter().map(|&i| segment[i].frame));
                let cuts = events.clone();
                let mut boundaries = events.into_iter();
                let mut arc = 0..boundaries.next().unwrap_or(segment.len());
                let rows = &mut samples[range];
                for (i, row) in rows.iter_mut().enumerate() {
                    *row = estimate(segment, i, arc.clone(), sigma, pixel, &options)?;
                    if i == arc.end {
                        arc = i + 1..boundaries.next().unwrap_or(segment.len());
                    }
                }
                if let Some(sigma) = sigma {
                    smooth(segment, rows, &cuts, sigma, &options)?;
                }
            }
            tracks.push(TrackMeasurements {
                track: id,
                position_sigma_px: sigma_px,
                impact_frames,
                samples,
            });
        }
        Ok(Measurements {
            length_unit: if e.calibration.is_some() { "m" } else { "px" },
            options,
            tracks,
        })
    }
}

// Split the raw derivatives, noise estimation and smoothing at identical boundaries.
fn segments(rows: &[Sample], breaks: &[usize]) -> Vec<Range<usize>> {
    let mut runs = vec![];
    let mut start = 0;
    for (i, row) in rows.iter().enumerate() {
        let missing = row.position_m.is_none();
        if missing || breaks.binary_search(&row.frame).is_ok() {
            if i > start {
                runs.push(start..i);
            }
            start = i + usize::from(missing);
        }
    }
    if start < rows.len() {
        runs.push(start..rows.len());
    }
    runs
}

/// A normalized third divided difference cancels constant acceleration,
/// even across cadence changes. Normalize by the L2 norm of its coefficients
/// so independent per-coordinate noise retains its original variance. The
/// median 2D norm is sigma * sqrt(2 ln 2) under isotropic Gaussian noise.
fn estimate_jitter(
    rows: &[Sample],
    runs: &[Range<usize>],
    pixels_per_unit: f64,
) -> Result<Option<f64>, Error> {
    let mut magnitudes = Vec::new();
    for run in runs {
        for w in rows[run.clone()].windows(4) {
            let span = w[3].t_s - w[0].t_s;
            let p0 = w[0].position_m.unwrap();
            let mut dx = 0.;
            let mut dy = 0.;
            let mut norm: f64 = 0.;
            for s in w {
                let weight = w
                    .iter()
                    .filter(|other| other.frame != s.frame)
                    .map(|other| span / (s.t_s - other.t_s))
                    .product::<f64>();
                let p = s.position_m.unwrap();
                dx += weight * (p.x - p0.x);
                dy += weight * (p.y - p0.y);
                norm = norm.hypot(weight);
            }
            let mag = dx.hypot(dy) / norm;
            if !mag.is_finite() {
                return Err(Error::Numeric);
            }
            magnitudes.push(mag);
        }
    }
    // Reject short or numerically flat sequences instead of assigning zero error.
    let n = magnitudes.len();
    if n < 8 {
        return Ok(None);
    }
    let (lo, mid, _) = magnitudes.select_nth_unstable_by(n / 2, f64::total_cmp);
    let median = if n.is_multiple_of(2) {
        (*mid + lo.iter().copied().fold(0., f64::max)) / 2.
    } else {
        *mid
    };
    let sigma = median * pixels_per_unit / (2. * std::f64::consts::LN_2).sqrt();
    if !sigma.is_finite() {
        return Err(Error::Numeric);
    }
    Ok((sigma > 1e-8).then_some(sigma))
}

impl From<&Sample> for MeasurementRow {
    fn from(raw: &Sample) -> Self {
        Self {
            frame: raw.frame,
            t_s: raw.t_s,
            position: raw.position_m,
            raw_velocity: raw.velocity_m_s,
            raw_acceleration: raw.acceleration_m_s2,
            velocity: raw.velocity_m_s,
            acceleration: raw.acceleration_m_s2,
            position_sigma: None,
            velocity_sigma: None,
            acceleration_sigma: None,
            window_used: 0,
            velocity_marks: 0,
            status: if raw.position_m.is_some() {
                MeasurementStatus::Edge
            } else {
                MeasurementStatus::Missing
            },
        }
    }
}

fn estimate(
    rows: &[Sample],
    i: usize,
    arc: Range<usize>,
    sigma: Option<f64>,
    pixel: f64,
    opts: &MeasurementOptions,
) -> Result<MeasurementRow, Error> {
    use MeasurementStatus::*;
    let raw = &rows[i];
    let mut row = MeasurementRow::from(raw);
    let center = raw.position_m.unwrap();
    let uncertainty = |value: Point, random: Point, order: f64| -> Result<Point, Error> {
        // Derivatives scale as length / time^order. This is first-order
        // propagation of independent scale, timebase and localization terms.
        let common = opts
            .scale_sigma_fraction
            .hypot(order * opts.time_sigma_fraction);
        let u = Point {
            x: random.x.hypot(common * value.x),
            y: random.y.hypot(common * value.y),
        };
        u.finite().then_some(u).ok_or(Error::Numeric)
    };
    let max_radius = (opts.window / 2).min(i).min(rows.len() - i - 1);
    if let Some(s) = sigma {
        row.position_sigma = Some(uncertainty(center, Point { x: s, y: s }, 0.)?);
    } else if i - max_radius >= arc.start && i + max_radius < arc.end {
        // With unresolved noise only intervene where the default window
        // would cross a detected discontinuity.
        if max_radius >= 2 {
            row.status = Unverified;
        }
        return Ok(row);
    }
    if !arc.contains(&i) || (max_radius >= 2 && arc.len() < 5) {
        // There is no finite acceleration at an ideal impulse. Keep the raw
        // observation for review, without giving it a fitted uncertainty.
        row.status = PoorFit;
        return Ok(row);
    }
    let max_radius = max_radius.min(arc.len().saturating_sub(1) / 2);
    let mut data = [(0., 0.); MAX_WINDOW];
    for radius in (2..=max_radius).rev() {
        // Shift the window within this side of the collision rather than
        // fitting through contact. Evaluate at the original sample time.
        let len = 2 * radius + 1;
        let start = (i - radius).clamp(arc.start, arc.end - len);
        let window = &rows[start..start + len];
        let mut axis = |get: fn(Point) -> f64| {
            for (xy, obs) in data.iter_mut().zip(window) {
                *xy = (
                    obs.t_s - raw.t_s,
                    get(obs.position_m.unwrap()) - get(center),
                );
            }
            fit::local_fit(&data[..window.len()])
        };
        let x = axis(|p| p.x)?;
        let y = axis(|p| p.y)?;
        // Only use a wide fit when constant acceleration describes both axes
        // within a few noise scales. Preserve the raw result at sharp impacts.
        if x.residual_sd.max(y.residual_sd) > sigma.map_or(0.5 * pixel, |s| 3. * s) {
            row.status = PoorFit;
            continue;
        }
        let v = Point {
            x: x.velocity,
            y: y.velocity,
        };
        let a = Point {
            x: x.acceleration,
            y: y.acceleration,
        };
        row.velocity = Some(v);
        row.acceleration = Some(a);
        row.window_used = window.len();
        row.status = Fit;
        let Some(s) = sigma else { break };
        let noise = |residual: f64| {
            if opts.position_sigma_px.is_some() {
                s
            } else {
                s.max(residual)
            }
        };
        let random = |gain: f64| Point {
            x: gain * noise(x.residual_sd),
            y: gain * noise(y.residual_sd),
        };
        row.velocity_sigma = Some(uncertainty(v, random(x.velocity_gain), 1.)?);
        row.acceleration_sigma = Some(uncertainty(a, random(x.acceleration_gain), 2.)?);
        break;
    }
    Ok(row)
}

/// Replace the velocities between two gaps by estimates that use all of the
/// marks there. Accelerations keep their local fits.
fn smooth(
    segment: &[Sample],
    rows: &mut [MeasurementRow],
    impacts: &[usize],
    sigma: f64,
    opts: &MeasurementOptions,
) -> Result<(), Error> {
    let noise = arc::Noise {
        sigma,
        known: opts.position_sigma_px.is_some(),
    };
    let stray = stray(segment, sigma)?;
    let used = segment.len() - stray.len();
    if used < 5 {
        return Ok(());
    }
    let t: Vec<_> = segment.iter().map(|s| s.t_s).collect();
    let axes = [|p: Point| p.x, |p: Point| p.y].map(|get| {
        let mark = |(i, s): (usize, &Sample)| {
            let kept = stray.binary_search(&i).is_err();
            s.position_m.filter(|_| kept).map(get)
        };
        segment.iter().enumerate().map(mark).collect::<Vec<_>>()
    });
    let mut contacts = vec![];
    let mut doubts = vec![];
    for (k, &i) in impacts.iter().enumerate() {
        let start = if k > 0 { impacts[k - 1] + 1 } else { 0 };
        let end = impacts.get(k + 1).copied().unwrap_or(segment.len());
        let (contact, doubt) = arc::contact(&t, &axes, i, start..end, &noise);
        contacts.extend(contact);
        doubts.extend(doubt);
    }
    let axis = |k: usize| -> Result<_, Error> {
        let mut out = arc::velocities(&t, &axes[k], &noise, &contacts)?;
        for doubt in &doubts {
            for (row, (shift, variance)) in out[doubt.start..].iter_mut().zip(&doubt.axes[k]) {
                *row = (row.0 + shift, row.1.hypot(variance.sqrt()));
            }
        }
        Ok(out)
    };
    let (x, y) = (axis(0)?, axis(1)?);
    for ((row, x), y) in rows.iter_mut().zip(x).zip(y) {
        let common = opts.scale_sigma_fraction.hypot(opts.time_sigma_fraction);
        row.velocity = Some(Point { x: x.0, y: y.0 });
        row.velocity_sigma = Some(Point {
            x: x.1.hypot(common * x.0),
            y: y.1.hypot(common * y.0),
        });
        row.velocity_marks = used;
    }
    Ok(())
}

/// Marks far from where their neighbors agree the object should be, such as a
/// wrong click. A bounce differs because its neighbors disagree as well.
fn stray(rows: &[Sample], sigma: f64) -> Result<Vec<usize>, Error> {
    const SIDE: usize = 4;
    let mut out: Vec<usize> = vec![];
    for i in SIDE..rows.len().saturating_sub(SIDE) {
        let center = rows[i].position_m.unwrap();
        let mut offset = 0_f64;
        let mut scatter = 0_f64;
        for get in [|p: Point| p.x, |p: Point| p.y] {
            let mut data = [(0., 0.); 2 * SIDE];
            let around = rows[i - SIDE..i].iter().chain(&rows[i + 1..=i + SIDE]);
            for (xy, s) in data.iter_mut().zip(around) {
                *xy = (
                    s.t_s - rows[i].t_s,
                    get(s.position_m.unwrap()) - get(center),
                );
            }
            let fit = fit::local_fit(&data)?;
            offset = offset.hypot(fit.position);
            scatter = scatter.max(fit.residual_sd);
        }
        if offset > 8. * sigma.max(scatter) && scatter < 3. * sigma {
            out.push(i);
        }
    }
    Ok(out)
}

impl Measurements {
    /// Raw and estimated derivatives side by side. Include the length unit
    /// in every column name so pixel-mode exports cannot be read as meters.
    pub fn csv(&self) -> String {
        let u = self.length_unit;
        let mut out = format!(
            "track,frame,t_s,status,window_used,velocity_marks,position_sigma_px,scale_sigma_fraction,time_sigma_fraction,x_{u},y_{u},raw_vx_{u}_s,raw_vy_{u}_s,raw_ax_{u}_s2,raw_ay_{u}_s2,vx_{u}_s,vy_{u}_s,ax_{u}_s2,ay_{u}_s2,sigma_x_{u},sigma_y_{u},sigma_vx_{u}_s,sigma_vy_{u}_s,sigma_ax_{u}_s2,sigma_ay_{u}_s2\n"
        );
        for track in &self.tracks {
            let sigma = track
                .position_sigma_px
                .map(|v| v.to_string())
                .unwrap_or_default();
            for row in &track.samples {
                use MeasurementStatus::*;
                let status = match row.status {
                    Missing => "missing",
                    Edge => "edge",
                    Fit => "fit",
                    PoorFit => "poor_fit",
                    Unverified => "unverified",
                };
                write!(
                    out,
                    "{},{},{},{},{},{},{},{},{}",
                    track.track,
                    row.frame,
                    row.t_s,
                    status,
                    row.window_used,
                    row.velocity_marks,
                    sigma,
                    self.options.scale_sigma_fraction,
                    self.options.time_sigma_fraction
                )
                .unwrap();
                for value in [
                    row.position,
                    row.raw_velocity,
                    row.raw_acceleration,
                    row.velocity,
                    row.acceleration,
                    row.position_sigma,
                    row.velocity_sigma,
                    row.acceleration_sigma,
                ] {
                    if let Some(p) = value {
                        write!(out, ",{},{}", p.x, p.y).unwrap();
                    } else {
                        out.push_str(",,");
                    }
                }
                out.push('\n');
            }
        }
        out
    }
}
