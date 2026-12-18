/**
 * Simulation wire types, re-exported from the shared contract (api/simulation.d.ts).
 * Nothing here computes physics: the frontend only reads what Rust returns.
 */
export type {
  BodySample,
  CircuitSample,
  CollisionBody,
  ComparisonOptions,
  ComparisonSample,
  ComparisonStats,
  ConservationDiagnostics,
  DerivationHints,
  DerivedInitialConditions,
  ElectricFieldGridResult,
  ElectricFieldGridSpec,
  ExperimentComparison,
  ExpressionValidation,
  MetricFitStats,
  ModelCatalogEntry,
  ModelType,
  OverlayPoint,
  ParameterMeta,
  PhysicsModel,
  SimArgs,
  SimCatalog,
  SimInvoke,
  SimReturns,
  SimulatedBodyResult,
  SimulationConfig,
  SimulationDiagnostics,
  SimulationEvent,
  SimulationPreset,
  SimulationResult,
  SimulationWarning,
  SolverMethod,
  SpringAxis,
  SystemSample,
  TimeSpec,
} from "../../../../api/simulation";

export type { Point } from "../../../../api/tracker";

import type { PhysicsModel } from "../../../../api/simulation";

/** Narrow a PhysicsModel union member by its `type` tag. */
export type ModelOf<T extends PhysicsModel["type"]> = Extract<PhysicsModel, { type: T }>;
