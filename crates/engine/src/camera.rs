//! Similarity transforms in upright source pixels. Marks always
//! belong to the actual movie. Calibrated measurements use the reference.
use crate::{Error, Media, Point};
use serde::{Deserialize, Serialize};

/// Mapping from the reference to one displayed frame, about top left.
/// Positive rotation is clockwise in the y-down pixel coordinate system.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CameraPose {
    pub dx: f64,
    pub dy: f64,
    pub angle_rad: f64,
    pub scale: f64,
}

impl Default for CameraPose {
    fn default() -> Self {
        Self {
            dx: 0.,
            dy: 0.,
            angle_rad: 0.,
            scale: 1.,
        }
    }
}

impl CameraPose {
    pub fn to_image(self, p: Point) -> Point {
        let (s, c) = self.angle_rad.sin_cos();
        Point {
            x: self.scale * (c * p.x - s * p.y) + self.dx,
            y: self.scale * (s * p.x + c * p.y) + self.dy,
        }
    }

    pub fn to_reference(self, p: Point) -> Point {
        let (s, c) = self.angle_rad.sin_cos();
        let (x, y) = (p.x - self.dx, p.y - self.dy);
        Point {
            x: (c * x + s * y) / self.scale,
            y: (c * y - s * x) / self.scale,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CameraMotion {
    pub reference: usize,
    /// Indexed by source frame, independent of any subsequent clip edits.
    /// Missing poses are gaps, never mixed with uncorrected measurements.
    pub poses: Vec<Option<CameraPose>>,
    /// The part of the reference frame that was followed. Absent for all of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<CameraRegion>,
}

/// A box in whole pixels of the reference frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CameraRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl CameraRegion {
    pub fn fits(&self, width: u32, height: u32) -> bool {
        self.x <= width
            && self.y <= height
            && self.width <= width - self.x
            && self.height <= height - self.y
    }
}

impl CameraMotion {
    pub(crate) fn validate(&self, media: &Media) -> Result<(), Error> {
        let bound = f64::from(media.width).hypot(f64::from(media.height));
        if self.poses.len() != media.timestamps.len()
            || self.poses.get(self.reference) != Some(&Some(CameraPose::default()))
            || self.poses.iter().flatten().any(|pose| {
                !(pose.dx.hypot(pose.dy) <= bound
                    && pose.angle_rad.abs() <= 0.15
                    && (0.95..=1.05).contains(&pose.scale))
            })
            || self
                .region
                .is_some_and(|r| !r.fits(media.width, media.height))
        {
            return Err(Error::Camera);
        }
        Ok(())
    }
}
