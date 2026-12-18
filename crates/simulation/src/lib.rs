//! Portable, deterministic physics simulation engine for Tracker Port (AP Physics 1 & C).
//! Uses strict SI units and f64 precision internally; WebAssembly-compatible (`wasm32-unknown-unknown`).

mod catalog;
mod csv;
mod diagnostics;
mod experiment;
pub mod expr;
mod phase1;
mod phase2;
mod phase3;
pub mod solver;
mod types;

pub use catalog::catalog;
pub use csv::{comparison_to_csv, result_to_csv};
pub use experiment::{compare_experiment, derive_initial_conditions, world_to_pixel};
pub use expr::validate_expression;
pub use phase3::evaluate_electric_field_grid;
pub use types::*;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum SimError {
    #[error("invalid_config: {0}")]
    InvalidConfig(String),
    #[error("invalid_expression: {0}")]
    InvalidExpression(String),
    #[error("numerical_instability: {0}")]
    NumericalInstability(String),
    #[error("insufficient_data: {0}")]
    InsufficientData(String),
    #[error("cancelled")]
    Cancelled,
    #[error("engine error: {0}")]
    Engine(#[from] tracker_engine::Error),
}

/// Run a physics simulation to completion with deterministic SI calculations.
pub fn run_simulation(config: &SimulationConfig) -> Result<SimulationResult, SimError> {
    run_simulation_cancellable(config, &|| false)
}

/// Run a physics simulation with periodic cooperative cancellation polling.
pub fn run_simulation_cancellable(
    config: &SimulationConfig,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<SimulationResult, SimError> {
    if is_cancelled() {
        return Err(SimError::Cancelled);
    }
    if config.name.trim().is_empty() {
        return Err(SimError::InvalidConfig(
            "simulation name must be nonempty".into(),
        ));
    }
    if !config.energy_reference_y_m.is_finite() {
        return Err(SimError::InvalidConfig(
            "energy_reference_y_m must be finite".into(),
        ));
    }

    let (t0_s, times) = solver::expand_sample_times(&config.time)?;
    let (max_steps, rtol, atol) = solver::validate_solver(&config.solver)?;

    match &config.model {
        // Phase 1
        PhysicsModel::ConstantAcceleration { .. }
        | PhysicsModel::Projectile { .. }
        | PhysicsModel::FreeFall { .. }
        | PhysicsModel::InclinedPlane { .. }
        | PhysicsModel::SpringMass { .. }
        | PhysicsModel::Pendulum { .. }
        | PhysicsModel::Collision { .. }
        | PhysicsModel::UniformCircularMotion { .. } => {
            phase1::run_phase1(config, t0_s, &times, max_steps, rtol, atol, is_cancelled)
        }
        // Phase 2
        PhysicsModel::CoupledSprings { .. }
        | PhysicsModel::DrivenOscillator { .. }
        | PhysicsModel::RotationalDynamics { .. }
        | PhysicsModel::RollingWithoutSlipping { .. }
        | PhysicsModel::OrbitalNbody { .. }
        | PhysicsModel::ForceField { .. }
        | PhysicsModel::CustomOde { .. } => {
            phase2::run_phase2(config, t0_s, &times, max_steps, rtol, atol, is_cancelled)
        }
        // Phase 3
        PhysicsModel::CoulombNbody { .. }
        | PhysicsModel::ChargedParticleEm { .. }
        | PhysicsModel::Circuit { .. } => {
            phase3::run_phase3(config, t0_s, &times, max_steps, rtol, atol, is_cancelled)
        }
    }
}
