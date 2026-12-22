use crate::{Analysis, Error, Point, Sample, fit};
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, TAU};

/// Exact presentation timestamp. Tick counts must also round-trip through JavaScript.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Timestamp {
    pub ticks: i64,
    pub scale: i32,
}

impl Timestamp {
    pub fn elapsed(self, start: Self) -> f64 {
        let a = i128::from(self.ticks) * i128::from(start.scale);
        let b = i128::from(start.ticks) * i128::from(self.scale);
        (a - b) as f64 / (f64::from(self.scale) * f64::from(start.scale))
    }
}

/// No file handles, paths or platform-specific video objects belong in a project.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Media {
    pub width: u32,
    pub height: u32,
    pub timestamps: Vec<Timestamp>,
}

impl Media {
    pub fn contains_pixel(&self, p: Point) -> bool {
        (0.0..f64::from(self.width)).contains(&p.x) && (0.0..f64::from(self.height)).contains(&p.y)
    }

    pub fn validate_mark(&self, mark: Mark) -> Result<(), Error> {
        if mark.frame >= self.timestamps.len() || !self.contains_pixel(mark.pixel) {
            return Err(Error::Mark(mark.frame));
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), Error> {
        if self.width == 0 || self.height == 0 || self.timestamps.is_empty() {
            return Err(Error::Media);
        }
        for (i, t) in self.timestamps.iter().enumerate() {
            if t.scale <= 0
                || t.ticks.unsigned_abs() >= (1 << 53)
                || (i > 0 && t.elapsed(self.timestamps[i - 1]) <= 0.)
            {
                return Err(Error::Time(i));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Clip {
    pub start: usize,
    pub end: usize,
    pub stride: usize,
    /// Experiment time of the first selected frame.
    pub t0_s: f64,
    /// Uniform physical frame rate, independent of playback speed.
    pub capture_fps: Option<f64>,
}

impl Clip {
    pub fn includes(self, frame: usize) -> bool {
        self.stride != 0
            && (self.start..=self.end).contains(&frame)
            && (frame - self.start).is_multiple_of(self.stride)
    }

    pub fn next(self, frame: usize) -> Option<usize> {
        frame.checked_add(self.stride).filter(|&i| self.includes(i))
    }

    pub(crate) fn validate(self, media: &Media) -> Result<(), Error> {
        if self.start > self.end
            || self.end >= media.timestamps.len()
            || self.stride == 0
            || !self.t0_s.is_finite()
            || self
                .capture_fps
                .is_some_and(|fps| !fps.is_finite() || fps <= 0.)
        {
            return Err(Error::Clip);
        }
        let mut previous = f64::NEG_INFINITY;
        for i in (self.start..=self.end).step_by(self.stride) {
            let t = self.time(i, media);
            if !t.is_finite() || t <= previous {
                return Err(Error::Time(i));
            }
            previous = t;
        }
        Ok(())
    }

    pub(crate) fn time(self, frame: usize, media: &Media) -> f64 {
        self.t0_s
            + match self.capture_fps {
                Some(fps) => (frame - self.start) as f64 / fps,
                None => media.timestamps[frame].elapsed(media.timestamps[self.start]),
            }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Calibration {
    pub origin_px: Point,
    pub pixels_per_meter: f64,
    /// Positive counterclockwise from screen-right with y pointing up.
    pub angle_rad: f64,
    /// Lens and viewing angle. The scale and axis angle then apply to the flat picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<crate::View>,
}

impl Calibration {
    pub(crate) fn validate(&self) -> Result<(), Error> {
        if self.origin_px.finite()
            && self.angle_rad.is_finite()
            && self.pixels_per_meter.is_finite()
            && self.pixels_per_meter > 0.
        {
            Ok(())
        } else {
            Err(Error::Calibration)
        }
    }

    /// Reference picture to the plane where a single scale applies.
    pub fn flatten(&self, pixel: Point) -> Point {
        self.view.map_or(pixel, |v| v.flatten(pixel))
    }

    pub fn world(&self, pixel: Point) -> Result<Point, Error> {
        self.validate()?;
        let origin = self.flatten(self.origin_px);
        let pixel = self.flatten(pixel);
        let x = (pixel.x - origin.x) / self.pixels_per_meter;
        let y = (origin.y - pixel.y) / self.pixels_per_meter;
        let (sin, cos) = self.angle_rad.sin_cos();
        let p = Point {
            x: x * cos + y * sin,
            y: y * cos - x * sin,
        };
        p.finite().then_some(p).ok_or(Error::Numeric)
    }

    /// The inverse of `world`, back to the picture as filmed.
    pub fn pixel(&self, world: Point) -> Result<Point, Error> {
        self.validate()?;
        let (sin, cos) = self.angle_rad.sin_cos();
        let origin = self.flatten(self.origin_px);
        let flat = Point {
            x: origin.x + (world.x * cos - world.y * sin) * self.pixels_per_meter,
            y: origin.y - (world.x * sin + world.y * cos) * self.pixels_per_meter,
        };
        let p = self.view.map_or(flat, |v| v.unflatten(flat));
        p.finite().then_some(p).ok_or(Error::Numeric)
    }

    // Keep the axes on the same line in the picture when its shape changes. Go
    // through the line as filmed, so that repeated changes cannot add up.
    pub(crate) fn with_view(self, view: Option<crate::View>) -> Self {
        let mut angle = self.angle_rad;
        if let Some(old) = self.view {
            for _ in 0..50 {
                let miss =
                    (self.angle_rad - self.axis_through(old, angle) + PI).rem_euclid(TAU) - PI;
                angle += miss;
                if miss.abs() < 1e-15 {
                    break;
                }
            }
        }
        if let Some(new) = view {
            angle = self.axis_through(new, angle);
        }
        if view == self.view || !angle.is_finite() {
            angle = self.angle_rad;
        }
        Self {
            view,
            angle_rad: angle,
            ..self
        }
    }

    // Flat direction of a line drawn through the origin, from where it enters
    // the picture to where it leaves.
    fn axis_through(&self, view: crate::View, angle: f64) -> f64 {
        let (sin, cos) = angle.sin_cos();
        let o = self.origin_px;
        let (mut from, mut to) = (f64::NEG_INFINITY, f64::INFINITY);
        for (d, at, size) in [
            (cos, o.x, 2. * view.center_px.x),
            (-sin, o.y, 2. * view.center_px.y),
        ] {
            if d.abs() > 1e-12 {
                let (a, b) = (-at / d, (size - at) / d);
                from = from.max(a.min(b));
                to = to.min(a.max(b));
            }
        }
        let short = 0.1 * view.radius_px;
        if (to - from).is_nan() || to - from < short {
            (from, to) = (-short, short);
        }
        let end = |t: f64| {
            view.flatten(Point {
                x: o.x + t * cos,
                y: o.y - t * sin,
            })
        };
        let (a, b) = (end(from), end(to));
        (a.y - b.y).atan2(b.x - a.x)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Mark {
    pub frame: usize,
    pub pixel: Point,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub version: u32,
    pub media: Media,
    pub clip: Clip,
    pub calibration: Option<Calibration>,
    pub marks: Vec<Mark>,
}

impl Project {
    pub fn new(media: Media) -> Result<Self, Error> {
        media.validate()?;
        Ok(Self {
            version: 1,
            clip: Clip {
                start: 0,
                end: media.timestamps.len() - 1,
                stride: 1,
                t0_s: 0.,
                capture_fps: None,
            },
            media,
            calibration: None,
            marks: Vec::new(),
        })
    }

    pub fn validate(&self) -> Result<(), Error> {
        if self.version != 1 {
            return Err(Error::Version(self.version));
        }
        self.media.validate()?;
        self.clip.validate(&self.media)?;
        if let Some(cal) = self.calibration {
            cal.validate()?;
            if let Some(view) = cal.view {
                view.validate(&self.media)?;
            }
        }
        let mut seen = vec![false; self.media.timestamps.len()];
        for mark in &self.marks {
            self.media.validate_mark(*mark)?;
            if seen[mark.frame] {
                return Err(Error::Mark(mark.frame));
            }
            seen[mark.frame] = true;
        }
        Ok(())
    }

    /// Rebuild the sampled timeline without modifying any source observations.
    pub fn analyze(&self) -> Result<Analysis, Error> {
        self.validate()?;
        analyze(&self.media, self.clip, self.calibration, &self.marks, None)
    }
}

pub(crate) fn analyze(
    media: &Media,
    clip: Clip,
    calibration: Option<Calibration>,
    marks: &[Mark],
    motion: Option<&crate::CameraMotion>,
) -> Result<Analysis, Error> {
    let calibration = calibration.ok_or(Error::Calibration)?;
    let mut samples = positions(media, clip, calibration, marks, motion)?;
    fit::differentiate(&mut samples)?;
    Ok(Analysis { samples })
}

pub(crate) fn positions(
    media: &Media,
    clip: Clip,
    calibration: Calibration,
    marks: &[Mark],
    motion: Option<&crate::CameraMotion>,
) -> Result<Vec<Sample>, Error> {
    let Clip {
        start, end, stride, ..
    } = clip;
    let mut samples = Vec::with_capacity((end - start) / stride + 1);
    for frame in (start..=end).step_by(stride) {
        let t_s = clip.time(frame, media);
        samples.push(Sample {
            frame,
            t_s,
            position_m: None,
            velocity_m_s: None,
            acceleration_m_s2: None,
        });
    }
    for mark in marks {
        if clip.includes(mark.frame) {
            let pixel = if let Some(motion) = motion {
                let Some(pose) = motion.poses[mark.frame] else {
                    continue;
                };
                pose.to_reference(mark.pixel)
            } else {
                mark.pixel
            };
            samples[(mark.frame - start) / stride].position_m = Some(calibration.world(pixel)?);
        }
    }
    Ok(samples)
}
