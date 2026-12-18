//! Look for a change in velocity at a sample while keeping position continuous.
//! Only a boundary in the filtered view is inferred. No marks are synthesized.
use crate::{Error, Sample, fit};

const SIDE: usize = 7;
const COUNT: usize = 2 * SIDE + 1;

fn strength(window: &[Sample], sigma: f64) -> Result<(f64, bool), Error> {
    let center = window[SIDE];
    let origin = center.position_m.unwrap();
    // Null model: quadratic position. Alternative: also allow Δv * max(0, t).
    // Project both the hinge and the observations off the quadratic basis.
    // One dot product per axis then measures the extra explained displacement.
    let mut hinge = [(0., 0.); COUNT];
    let mut x = hinge;
    let mut y = hinge;
    for (i, row) in window.iter().enumerate() {
        let dt = row.t_s - center.t_s;
        let p = row.position_m.unwrap();
        hinge[i] = (dt, dt.max(0.));
        x[i] = (dt, p.x - origin.x);
        y[i] = (dt, p.y - origin.y);
    }
    fit::remove_quadratic(&mut hinge)?;
    fit::remove_quadratic(&mut x)?;
    fit::remove_quadratic(&mut y)?;
    let norm = hinge.iter().map(|(_, h)| h * h).sum::<f64>().sqrt();
    if norm <= f64::EPSILON * (window[COUNT - 1].t_s - window[0].t_s) {
        return Ok((0., false));
    }
    let project = |axis: &[(f64, f64)]| {
        let gain = axis
            .iter()
            .zip(hinge)
            .map(|((_, v), (_, h))| v * (h / norm))
            .sum::<f64>();
        let scatter = axis
            .iter()
            .zip(hinge)
            .map(|((_, v), (_, h))| (v - gain * (h / norm)).powi(2))
            .sum::<f64>();
        (gain, scatter)
    };
    let (gx, sx) = project(&x);
    let (gy, sy) = project(&y);
    // Also demand a good local explanation. A single bad click, oscillatory
    // motion or a position discontinuity can dwarf the global jitter estimate.
    let residual = ((sx + sy) / (2 * (COUNT - 4)) as f64).sqrt();
    let score = gx.hypot(gy) / sigma.max(residual);
    Ok((
        if score.is_finite() { score } else { 0. },
        residual > 3. * sigma,
    ))
}

pub(super) fn detect(rows: &[Sample], sigma: f64) -> Result<Vec<usize>, Error> {
    let mut peaks: Vec<(usize, bool)> = Vec::new();
    let mut best = 0.;
    for (start, window) in rows.windows(COUNT).enumerate() {
        let (score, unresolved) = strength(window, sigma)?;
        if score < 6. {
            continue;
        }
        let i = start + SIDE;
        // Neighboring candidates describe the same change. Keep the one
        // that accounts for the velocity jump with the least residual noise.
        if let Some(last) = peaks.last_mut()
            && i - last.0 <= SIDE
        {
            if score > best {
                *last = (i, unresolved);
                best = score;
            }
        } else {
            peaks.push((i, unresolved));
            best = score;
        }
    }
    // A finite-duration or between-frame contact can have its largest
    // sampled acceleration one step away. If the instantaneous model fails
    // the usual residual check, preserve that observed peak for review.
    let magnitude = |i: usize| rows[i].acceleration_m_s2.map_or(0., |a| a.x.hypot(a.y));
    Ok(peaks
        .into_iter()
        .map(|(i, unresolved)| {
            if !unresolved {
                return i;
            }
            [i - 1, i + 1].into_iter().fold(i, |best, j| {
                if magnitude(j) > magnitude(best) {
                    j
                } else {
                    best
                }
            })
        })
        .collect())
}
