use crate::{Analysis, Error, Point, Sample, Session};
use serde::Serialize;
use std::{collections::BTreeSet, fmt::Write, ops::RangeInclusive};

#[derive(Debug, Clone, Serialize)]
pub struct MechanicalSample {
    #[serde(flatten)]
    pub kinematics: Sample,
    pub speed_m_s: Option<f64>,
    pub momentum_kg_m_s: Option<Point>,
    pub kinetic_j: Option<f64>,
    pub angular_momentum_kg_m2_s: Option<f64>,
    pub angle_rad: Option<f64>,
    pub omega_rad_s: Option<f64>,
    pub alpha_rad_s2: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct Mechanics {
    pub tracks: Vec<u32>,
    pub total_mass_kg: Option<f64>,
    pub samples: Vec<MechanicalSample>,
}

#[derive(Debug, Serialize)]
pub struct Interval {
    pub duration_s: f64,
    pub displacement_m: Point,
    pub velocity_integral_m: Point,
    pub average_velocity_m_s: Point,
    pub average_acceleration_m_s2: Point,
    pub average_force_n: Option<Point>,
    pub impulse_kg_m_s: Option<Point>,
    pub kinetic_change_j: Option<f64>,
}

impl Point {
    fn add(self, p: Self) -> Self {
        Self {
            x: self.x + p.x,
            y: self.y + p.y,
        }
    }
    fn scaled(self, k: f64) -> Self {
        Self {
            x: self.x * k,
            y: self.y * k,
        }
    }
    fn difference(self, p: Self) -> Self {
        self.add(p.scaled(-1.))
    }
}

impl Session {
    /// A system's position and velocity refer to the center of mass. Its
    /// kinetic energy is the sum over particles, including relative motion.
    pub fn mechanics(&self, ids: &[u32]) -> Result<Mechanics, Error> {
        if ids.is_empty() {
            return Err(Error::LastTrack);
        }
        let mut seen = BTreeSet::new();
        let mut parts = Vec::new();
        let mut total_mass = Some(0.);
        for &id in ids {
            if !seen.insert(id) {
                return Err(Error::Track(id));
            }
            let mass = self.track(id)?.mass_kg;
            total_mass = total_mass.zip(mass).map(|(a, b)| a + b);
            if ids.len() > 1 && mass.is_none() {
                return Err(Error::MissingMass);
            }
            parts.push((mass.unwrap_or(1.), self.analyze(id)?));
        }
        let divisor = total_mass.unwrap_or(1.);
        if !divisor.is_finite() {
            return Err(Error::Numeric);
        }
        let mut samples = Vec::with_capacity(parts[0].1.samples.len());
        for (i, src) in parts[0].1.samples.iter().enumerate() {
            let weighted = |f: fn(&Sample) -> Option<Point>| {
                parts
                    .iter()
                    .try_fold(Point { x: 0., y: 0. }, |sum, (m, a)| {
                        Some(sum.add(f(&a.samples[i])?.scaled(*m / divisor)))
                    })
            };
            let position_m = weighted(|s| s.position_m);
            let velocity_m_s = weighted(|s| s.velocity_m_s);
            let acceleration_m_s2 = weighted(|s| s.acceleration_m_s2);
            let speed_m_s = velocity_m_s.map(|v| v.x.hypot(v.y));
            let momentum_kg_m_s = total_mass.zip(velocity_m_s).map(|(m, v)| v.scaled(m));
            let kinetic_j = total_mass.and_then(|_| {
                parts.iter().try_fold(0., |sum, (m, a)| {
                    let v = a.samples[i].velocity_m_s?;
                    Some(sum + 0.5 * m * (v.x * v.x + v.y * v.y))
                })
            });
            let angular_momentum_kg_m2_s = total_mass.and_then(|_| {
                parts.iter().try_fold(0., |sum, (m, a)| {
                    let row = &a.samples[i];
                    let r = row.position_m?;
                    let v = row.velocity_m_s?;
                    Some(sum + m * (r.x * v.y - r.y * v.x))
                })
            });
            if [speed_m_s, kinetic_j, angular_momentum_kg_m2_s]
                .into_iter()
                .flatten()
                .any(|n| !n.is_finite())
                || [position_m, velocity_m_s, acceleration_m_s2, momentum_kg_m_s]
                    .into_iter()
                    .flatten()
                    .any(|v| !v.finite())
            {
                return Err(Error::Numeric);
            }
            samples.push(MechanicalSample {
                kinematics: Sample {
                    position_m,
                    velocity_m_s,
                    acceleration_m_s2,
                    ..*src
                },
                speed_m_s,
                momentum_kg_m_s,
                kinetic_j,
                angular_momentum_kg_m2_s,
                angle_rad: None,
                omega_rad_s: None,
                alpha_rad_s2: None,
            });
        }
        rotation(&mut samples, Point { x: 0., y: 0. }, 0.)?;
        Ok(Mechanics {
            tracks: ids.to_vec(),
            total_mass_kg: total_mass,
            samples,
        })
    }
}

/// Do not infer a revolution count across a gap or at the pivot.
fn rotation(rows: &mut [MechanicalSample], pivot: Point, zero_rad: f64) -> Result<(), Error> {
    use std::f64::consts::{PI, TAU};
    let mut previous: Option<(f64, f64)> = None;
    let mut angles = Vec::with_capacity(rows.len());
    let (sin, cos) = zero_rad.sin_cos();
    for row in rows.iter_mut() {
        let s = row.kinematics;
        previous = s.position_m.filter(|p| *p != pivot).map(|p| {
            let (x, y) = (p.x - pivot.x, p.y - pivot.y);
            let wrapped = (y * cos - x * sin).atan2(x * cos + y * sin);
            let theta = if let Some((last, angle)) = previous {
                let jump = wrapped - last;
                angle
                    + if jump > PI {
                        jump - TAU
                    } else if jump < -PI {
                        jump + TAU
                    } else {
                        jump
                    }
            } else {
                wrapped
            };
            (wrapped, theta)
        });
        row.angle_rad = previous.map(|(_, theta)| theta);
        angles.push(Sample {
            position_m: row.angle_rad.map(|x| Point { x, y: 0. }),
            velocity_m_s: None,
            acceleration_m_s2: None,
            ..s
        });
    }
    crate::fit::differentiate(&mut angles)?;
    for (row, angle) in rows.iter_mut().zip(angles) {
        row.omega_rad_s = angle.velocity_m_s.map(|p| p.x);
        row.alpha_rad_s2 = angle.acceleration_m_s2.map(|p| p.x);
    }
    Ok(())
}

impl Mechanics {
    /// Recompute only polar angle and its derivatives about a model pivot.
    /// Cartesian positions and angular momentum stay in the calibration frame.
    pub fn samples_with_polar_origin(
        &self,
        pivot: Point,
        zero_rad: f64,
    ) -> Result<Vec<MechanicalSample>, Error> {
        if !pivot.x.is_finite() || !pivot.y.is_finite() || !zero_rad.is_finite() {
            return Err(Error::Numeric);
        }
        let mut rows = self.samples.clone();
        rotation(&mut rows, pivot, zero_rad)?;
        Ok(rows)
    }

    pub fn motion(&self) -> Analysis {
        Analysis {
            samples: self.samples.iter().map(|s| s.kinematics).collect(),
        }
    }

    /// Integrate only over exact selected endpoints with no missing velocities.
    pub fn interval(&self, frames: RangeInclusive<usize>) -> Result<Interval, Error> {
        let find = |frame| {
            self.samples
                .binary_search_by_key(frame, |r| r.kinematics.frame)
                .map_err(|_| Error::Step(*frame))
        };
        let (start, end) = (find(frames.start())?, find(frames.end())?);
        if start >= end {
            return Err(Error::Incomplete);
        }
        let a = &self.samples[start];
        let b = &self.samples[end];
        let duration_s = b.kinematics.t_s - a.kinematics.t_s;
        let displacement_m = b
            .kinematics
            .position_m
            .zip(a.kinematics.position_m)
            .map(|(b, a)| b.difference(a))
            .ok_or(Error::Incomplete)?;
        let mut area = Point { x: 0., y: 0. };
        for pair in self.samples[start..=end].windows(2) {
            let (l, r) = (&pair[0].kinematics, &pair[1].kinematics);
            let v = l
                .velocity_m_s
                .zip(r.velocity_m_s)
                .map(|(u, v)| u.add(v))
                .ok_or(Error::Incomplete)?;
            area = area.add(v.scaled((r.t_s - l.t_s) / 2.));
        }
        let average_velocity_m_s = displacement_m.scaled(1. / duration_s);
        let average_acceleration_m_s2 = b
            .kinematics
            .velocity_m_s
            .zip(a.kinematics.velocity_m_s)
            .map(|(b, a)| b.difference(a).scaled(1. / duration_s))
            .ok_or(Error::Incomplete)?;
        let impulse_kg_m_s = b
            .momentum_kg_m_s
            .zip(a.momentum_kg_m_s)
            .map(|(b, a)| b.difference(a));
        let average_force_n = impulse_kg_m_s.map(|p| p.scaled(1. / duration_s));
        if !duration_s.is_finite()
            || !area.finite()
            || !average_velocity_m_s.finite()
            || impulse_kg_m_s.is_some_and(|p| !p.finite())
            || !average_acceleration_m_s2.finite()
            || average_force_n.is_some_and(|p| !p.finite())
        {
            return Err(Error::Numeric);
        }
        Ok(Interval {
            duration_s,
            displacement_m,
            velocity_integral_m: area,
            average_velocity_m_s,
            average_acceleration_m_s2,
            average_force_n,
            impulse_kg_m_s,
            kinetic_change_j: b.kinetic_j.zip(a.kinetic_j).map(|(b, a)| b - a),
        })
    }

    pub fn csv(&self) -> String {
        let mut out = String::from(
            "frame,t_s,x_m,y_m,vx_m_s,vy_m_s,ax_m_s2,ay_m_s2,speed_m_s,px_kg_m_s,py_kg_m_s,kinetic_j,angular_momentum_kg_m2_s,angle_rad,omega_rad_s,alpha_rad_s2\n",
        );
        for row in &self.samples {
            let k = row.kinematics;
            write!(out, "{},{}", k.frame, k.t_s).unwrap();
            let x = |p: Point| p.x;
            let y = |p: Point| p.y;
            for field in [
                k.position_m.map(x),
                k.position_m.map(y),
                k.velocity_m_s.map(x),
                k.velocity_m_s.map(y),
                k.acceleration_m_s2.map(x),
                k.acceleration_m_s2.map(y),
                row.speed_m_s,
                row.momentum_kg_m_s.map(x),
                row.momentum_kg_m_s.map(y),
                row.kinetic_j,
                row.angular_momentum_kg_m2_s,
                row.angle_rad,
                row.omega_rad_s,
                row.alpha_rad_s2,
            ] {
                out.push(',');
                if let Some(n) = field {
                    write!(out, "{n}").unwrap();
                }
            }
            out.push('\n');
        }
        out
    }
}
