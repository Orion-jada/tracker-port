/** Model view registry. Register a view here to add a model to the whole workspace. */
import type { ModelType } from "../types";
import {
  chargedParticleView,
  circuitView,
  coulombView,
  coupledView,
  customView,
  drivenView,
  forceFieldView,
  orbitalView,
  rollingView,
  rotationalView,
} from "./advanced";
import { circularView } from "./circular";
import { collisionView } from "./collision";
import { constantAccelView } from "./constantAccel";
import { freeFallView } from "./freeFall";
import { inclineView } from "./incline";
import { pendulumView } from "./pendulum";
import { projectileView } from "./projectile";
import { springView } from "./spring";
import type { LibraryGroup, ModelView } from "./types";

export const MODEL_VIEWS: ModelView[] = [
  projectileView,
  freeFallView,
  constantAccelView,
  circularView,
  inclineView,
  forceFieldView,
  springView,
  pendulumView,
  drivenView,
  coupledView,
  collisionView,
  rotationalView,
  rollingView,
  orbitalView,
  coulombView,
  chargedParticleView,
  circuitView,
  customView,
];

const BY_TYPE = new Map(MODEL_VIEWS.map((v) => [v.type, v]));

export function viewFor(type: ModelType): ModelView {
  return BY_TYPE.get(type) ?? customView;
}

export const LIBRARY_GROUPS: LibraryGroup[] = [
  "Motion",
  "Forces",
  "Oscillations",
  "Momentum",
  "Rotation & gravitation",
  "Electricity & magnetism",
  "Custom",
];

/** Phase 1 models: the core curriculum, shown first and fully hand-tuned. */
export const CORE_MODELS: ModelType[] = [
  "projectile",
  "free_fall",
  "inclined_plane",
  "spring_mass",
  "pendulum",
  "collision",
  "uniform_circular_motion",
  "constant_acceleration",
];

export * from "./types";
export { setCatalog, catalogEntry, getCatalog } from "./catalogParams";
