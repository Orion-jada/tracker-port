use crate::{
    ConservationDiagnostics, SimError, SimulatedBodyResult, SimulationDiagnostics, SimulationEvent,
    SimulationWarning, SolverMethod, SystemSample, types::pt,
};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug)]
pub struct ConservationExpectations {
    pub energy: bool,
    pub momentum: bool,
    pub angular_momentum: bool,
}

/// Build per-timestamp system aggregates from simulated body trajectories.
/// `interaction_potential_j` supplies pairwise/shared potential energy (e.g., gravitational,
/// Coulomb, or spring coupling) that is NOT already included in per-body `potential_j`.
pub fn build_system_samples(
    bodies: &[SimulatedBodyResult],
    times: &[f64],
    interaction_potential_j: Option<&[f64]>,
    dissipated_energy_j: Option<&[f64]>,
) -> Result<Vec<SystemSample>, SimError> {
    let n = times.len();
    let total_mass: f64 = bodies.iter().map(|b| b.mass_kg).sum();
    let inv_mass = if total_mass > 0.0 {
        1.0 / total_mass
    } else {
        0.0
    };

    let mut out = Vec::with_capacity(n);
    for (i, &t_s) in times.iter().enumerate() {
        let mut com_x = 0.0;
        let mut com_y = 0.0;
        let mut com_vx = 0.0;
        let mut com_vy = 0.0;
        let mut com_ax = 0.0;
        let mut com_ay = 0.0;
        let mut px = 0.0;
        let mut py = 0.0;
        let mut lz = 0.0;
        let mut ke = 0.0;
        let mut pe = interaction_potential_j.map_or(0.0, |v| v[i]);

        for body in bodies {
            let s = &body.samples[i];
            if !s.is_finite() {
                return Err(SimError::NumericalInstability(format!(
                    "non-finite sample for body '{}' at t = {t_s} s",
                    body.id
                )));
            }
            let m = body.mass_kg;
            com_x += m * s.position_m.x;
            com_y += m * s.position_m.y;
            com_vx += m * s.velocity_m_s.x;
            com_vy += m * s.velocity_m_s.y;
            com_ax += m * s.acceleration_m_s2.x;
            com_ay += m * s.acceleration_m_s2.y;
            px += s.momentum_kg_m_s.x;
            py += s.momentum_kg_m_s.y;
            lz += s.angular_momentum_kg_m2_s;
            ke += s.kinetic_j;
            pe += s.potential_j;
        }

        let sample = SystemSample {
            t_s,
            com_position_m: pt(com_x * inv_mass, com_y * inv_mass),
            com_velocity_m_s: pt(com_vx * inv_mass, com_vy * inv_mass),
            com_acceleration_m_s2: pt(com_ax * inv_mass, com_ay * inv_mass),
            total_momentum_kg_m_s: pt(px, py),
            total_angular_momentum_kg_m2_s: lz,
            kinetic_j: ke,
            potential_j: pe,
            total_energy_j: ke + pe,
            dissipated_energy_j: dissipated_energy_j.map_or(0.0, |v| v[i]),
        };
        if !sample.is_finite() {
            return Err(SimError::NumericalInstability(format!(
                "non-finite system aggregate at t = {t_s} s"
            )));
        }
        out.push(sample);
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub fn build_diagnostics(
    system: &[SystemSample],
    solver_used: SolverMethod,
    analytical: bool,
    physics_dt_s: f64,
    substeps_taken: u64,
    expectations: ConservationExpectations,
    mut warnings: Vec<SimulationWarning>,
    derived_metrics: BTreeMap<String, f64>,
    events: Vec<SimulationEvent>,
) -> Result<SimulationDiagnostics, SimError> {
    let first = system.first().copied().unwrap_or(SystemSample {
        t_s: 0.0,
        com_position_m: pt(0.0, 0.0),
        com_velocity_m_s: pt(0.0, 0.0),
        com_acceleration_m_s2: pt(0.0, 0.0),
        total_momentum_kg_m_s: pt(0.0, 0.0),
        total_angular_momentum_kg_m2_s: 0.0,
        kinetic_j: 0.0,
        potential_j: 0.0,
        total_energy_j: 0.0,
        dissipated_energy_j: 0.0,
    });
    let last = system.last().copied().unwrap_or(first);

    let e0 = first.total_energy_j;
    let p0 = first.total_momentum_kg_m_s;
    let l0 = first.total_angular_momentum_kg_m2_s;

    let mut max_e_drift = 0.0_f64;
    let mut max_p_drift = 0.0_f64;
    let mut max_l_drift = 0.0_f64;
    let mut max_e_scale = e0.abs();

    for s in system {
        max_e_drift = max_e_drift.max((s.total_energy_j - e0).abs());
        max_e_scale = max_e_scale
            .max(s.kinetic_j.abs())
            .max(s.potential_j.abs())
            .max(s.total_energy_j.abs());
        let dp = (s.total_momentum_kg_m_s.x - p0.x).hypot(s.total_momentum_kg_m_s.y - p0.y);
        max_p_drift = max_p_drift.max(dp);
        max_l_drift = max_l_drift.max((s.total_angular_momentum_kg_m2_s - l0).abs());
    }

    let relative_energy_drift = if max_e_scale > 1e-12 {
        Some(max_e_drift / max_e_scale)
    } else {
        None
    };

    let mut stable = true;
    if expectations.energy
        && let Some(rel) = relative_energy_drift
    {
        if rel > 0.25 {
            stable = false;
            warnings.push(SimulationWarning {
                code: "numerical_energy_drift".into(),
                message: format!(
                    "Relative mechanical energy drift reached {:.2}%; reduce physics_dt_s or switch to velocity_verlet/adaptive_rk45.",
                    rel * 100.0
                ),
                t_s: None,
            });
        } else if rel > 1e-2 {
            warnings.push(SimulationWarning {
                code: "energy_drift".into(),
                message: format!(
                    "Mechanical energy drifted by {:.3}% over the simulation; consider a smaller physics_dt_s.",
                    rel * 100.0
                ),
                t_s: None,
            });
        }
    }

    // Ensure every derived metric is finite
    for (k, v) in &derived_metrics {
        if !v.is_finite() {
            return Err(SimError::NumericalInstability(format!(
                "non-finite derived metric '{k}'"
            )));
        }
    }

    Ok(SimulationDiagnostics {
        solver_used,
        analytical,
        physics_dt_s,
        substeps_taken,
        sample_count: system.len(),
        stable,
        warnings,
        conservation: ConservationDiagnostics {
            energy_expected_conserved: expectations.energy,
            initial_energy_j: e0,
            final_energy_j: last.total_energy_j,
            max_energy_drift_j: max_e_drift,
            relative_energy_drift,
            momentum_expected_conserved: expectations.momentum,
            initial_momentum_kg_m_s: p0,
            final_momentum_kg_m_s: last.total_momentum_kg_m_s,
            max_momentum_drift_kg_m_s: max_p_drift,
            angular_momentum_expected_conserved: expectations.angular_momentum,
            initial_angular_momentum_kg_m2_s: l0,
            final_angular_momentum_kg_m2_s: last.total_angular_momentum_kg_m2_s,
            max_angular_momentum_drift_kg_m2_s: max_l_drift,
        },
        derived_metrics,
        events,
    })
}
