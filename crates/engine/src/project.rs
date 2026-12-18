use crate::{Analysis, Error, Point, Sample, fit};
use serde::{Deserialize, Serialize};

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

    pub fn world(&self, pixel: Point) -> Result<Point, Error> {
        self.validate()?;
        let x = (pixel.x - self.origin_px.x) / self.pixels_per_meter;
        let y = (self.origin_px.y - pixel.y) / self.pixels_per_meter;
        let (sin, cos) = self.angle_rad.sin_cos();
        let p = Point {
            x: x * cos + y * sin,
            y: y * cos - x * sin,
        };
        p.finite().then_some(p).ok_or(Error::Numeric)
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
