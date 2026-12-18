/**
 * Model views: everything the interface needs to present one `PhysicsModel` type —
 * library entry, inspector fields, canvas drawing, drag handles, default graphs and
 * equations. Adding a model (rotation, orbits, E&M, circuits…) means adding one view
 * file and registering it in ./index.ts; nothing else in the workspace changes.
 *
 * Views never compute physics. Drawing reads sample positions returned by Rust;
 * handles map pointer positions to initial-condition inputs; equations substitute
 * inputs and show Rust-computed results.
 */
import type { GraphSpec, QuantityId, Sym } from "../quantities";
import type { BodyStyle } from "../scene/draw";
import type { SceneTheme, VectorKind } from "../scene/theme";
import type { Bounds, WorldView } from "../scene/view";
import type {
  BodySample,
  ModelType,
  PhysicsModel,
  Point,
  SimulationConfig,
  SimulationResult,
  SystemSample,
} from "../types";

export type BodyKind =
  | "ball"
  | "cart"
  | "block"
  | "bob"
  | "puck"
  | "star"
  | "planet"
  | "charge"
  | "disk"
  | "wheel"
  | "particle";

export interface BodyInfo {
  index: number;
  id: string;
  name: string;
  kind: BodyKind;
  /** Visual radius (or half width) in meters, from the config where one exists. */
  sizeM: number;
  /** Smallest on-screen radius in CSS px so tiny objects stay visible. */
  minPx: number;
  /** 1-based palette slot shared with Video Analysis object colors. */
  slot: number;
  fixed?: boolean;
  /** Electric charge in coulombs (charges are drawn with their sign). */
  charge?: number;
}

export type LibraryGroup =
  | "Motion"
  | "Forces"
  | "Oscillations"
  | "Momentum"
  | "Rotation & gravitation"
  | "Electricity & magnetism"
  | "Custom";

/* --- Inspector fields --------------------------------------------------- */

export interface NumberParam {
  kind: "number";
  path: string;
  label: string;
  sym: Sym;
  /** Display unit; "°" converts radians on the wire to degrees in the field. */
  unit: string;
  min: number;
  max: number;
  step: number;
  digits: number;
  /** Values that may be typed beyond the slider range (wire units). */
  hardMin?: number;
  hardMax?: number;
  hint?: string;
  /** Quick values shown in a menu beside the field (display units). */
  presets?: { label: string; value: number }[];
  /** Logarithmic slider for quantities spanning decades. */
  log?: boolean;
}

export interface ToggleParam {
  kind: "toggle";
  path: string;
  label: string;
  hint?: string;
}

/** A nullable number with an on/off switch (e.g. an optional ground plane). */
export interface OptionalParam {
  kind: "optional";
  path: string;
  label: string;
  sym: Sym;
  unit: string;
  min: number;
  max: number;
  step: number;
  digits: number;
  defaultValue: number;
  hint?: string;
}

export interface ChoiceParam {
  kind: "choice";
  id: string;
  label: string;
  options: { value: string; label: string }[];
  get(model: PhysicsModel): string;
  set(model: PhysicsModel, value: string): PhysicsModel;
}

export type Param = NumberParam | ToggleParam | OptionalParam | ChoiceParam;

/** An editable initial vector (position or velocity) for the selected body. */
export interface VectorParam {
  id: "position" | "velocity" | "acceleration";
  label: string;
  sym: Sym;
  unit: string;
  xPath: string;
  /** null for one-dimensional quantities (only x / along-axis component). */
  yPath: string | null;
  /** Typical magnitude for slider ranges. */
  range: number;
  digits: number;
  /** Component labels, e.g. ["x", "y"] or ["s"] along an incline. */
  components: [string] | [string, string];
}

export interface ParamSection {
  id: string;
  title: string;
  params: Param[];
}

/* --- Canvas -------------------------------------------------------------- */

export interface BodyTrack {
  samples: BodySample[];
  times: Float64Array;
}

export interface DrawContext {
  ctx: CanvasRenderingContext2D;
  th: SceneTheme;
  view: WorldView;
  width: number;
  height: number;
  model: PhysicsModel;
  result: SimulationResult | null;
  t: number;
  t0: number;
  bodies: BodyInfo[];
  track(index: number): BodyTrack | null;
  /** Drawn world position of body `index` at time `t` (blended for smooth motion). */
  pos(index: number, t: number): Point | null;
  scalar(index: number, t: number, get: (s: BodySample) => number | null | undefined): number | null;
  px(x: number, y: number): Point;
  /** Meters → CSS px */
  len(m: number): number;
  bodyRadiusPx(body: BodyInfo): number;
  color(body: BodyInfo): string;
  selected: number | null;
  hovered: number | null;
  /** Meters of arrow per m/s, for velocity arrows and handles. */
  velocityScale: number;
}

export interface DragStart {
  model: PhysicsModel;
  world: Point;
  /** Offset from the grabbed handle's world position to the pointer. */
  offset: Point;
}

export interface Handle {
  id: string;
  body: number | null;
  kind: "move" | "velocity" | "angle" | "length";
  /** World position of the grab target at the initial time. */
  at(d: DrawContext): Point | null;
  /** Tail of an editable vector (velocity handles draw an arrow from here to `at`). */
  origin?(d: DrawContext): Point | null;
  cursor: string;
  drag(model: PhysicsModel, world: Point, start: DragStart, d: DrawContext): PhysicsModel;
  /** Live readout while dragging. */
  hud?(model: PhysicsModel): string;
  /** Only show the grab ring when the body is selected. */
  selectedOnly?: boolean;
  color?: VectorKind;
}

/* --- Equations ------------------------------------------------------------ */

export type EqTok =
  | { k: "v"; s: string; sub?: string; vec?: boolean; hat?: boolean }
  | { k: "n"; v: number | null | undefined; d?: number; paren?: boolean }
  | { k: "o"; s: string }
  | { k: "u"; s: string }
  | { k: "f"; num: EqTok[]; den: EqTok[] }
  | { k: "sqrt"; body: EqTok[] }
  | { k: "sup"; body: EqTok[]; sup: string };

export interface EquationLine {
  caption: string;
  symbolic: EqTok[];
  /** The same relation with this run's inputs substituted. */
  substituted?: EqTok[];
  /** Value returned by Rust for this relation at the playhead (or a derived metric). */
  result?: { value: number | null | undefined; unit: string; digits?: number };
}

export interface EqContext {
  model: PhysicsModel;
  config: SimulationConfig;
  result: SimulationResult | null;
  /** Exact Rust sample nearest the playhead for the selected body. */
  sample: BodySample | null;
  samples: (BodySample | null)[];
  system: SystemSample | null;
  metrics: Record<string, number>;
  bodyIndex: number;
  t: number;
}

/* --- The view -------------------------------------------------------------- */

export interface ModelView {
  type: ModelType;
  title: string;
  blurb: string;
  group: LibraryGroup;
  /** Coordinates that matter for this model, for the graph defaults and readouts. */
  defaultConfig(): SimulationConfig;
  /** Keep conventions consistent after any edit (e.g. the pendulum's zero of potential energy). */
  normalize?(config: SimulationConfig): SimulationConfig;
  /** Models whose bodies can be added or removed in the inspector. */
  bodyList?: { min: number; max: number; add(model: PhysicsModel): PhysicsModel; remove(model: PhysicsModel, index: number): PhysicsModel };
  bodies(model: PhysicsModel): BodyInfo[];
  /** Body position at t₀ from the config, used before the first result arrives. */
  initialPosition(model: PhysicsModel, index: number): Point | null;
  sections(model: PhysicsModel, bodyIndex: number): ParamSection[];
  vectors(model: PhysicsModel, bodyIndex: number): VectorParam[];
  graphs(model: PhysicsModel): [GraphSpec, GraphSpec];
  readouts(model: PhysicsModel): QuantityId[];
  /** Add environment geometry (ramps, pivots, anchors) to the fit bounds. */
  extent(model: PhysicsModel, b: Bounds): void;
  drawEnvironment?(d: DrawContext): void;
  /** Springs, strings and rods at time t (drawn under bodies). */
  drawConnectors?(d: DrawContext, t: number, style: BodyStyle): void;
  /** Draw connectors on strobe images too (a pendulum's fan of strings); default true. */
  ghostConnectors?: boolean;
  drawBody(d: DrawContext, body: BodyInfo, t: number, style: BodyStyle): void;
  /** Annotations over everything (angle arcs, labels), only at the playhead. */
  drawAnnotations?(d: DrawContext): void;
  /** Where vectors start for a body (defaults to its sample position). */
  vectorOrigin?(d: DrawContext, body: BodyInfo, t: number): Point | null;
  handles(model: PhysicsModel): Handle[];
  equations(e: EqContext): EquationLine[];
  /** Whether the model has a spatial scene (circuits do not). */
  spatial?: boolean;
  /** Bodies are clamped to one axis on the canvas (for grid snapping hints). */
  axis?: "x" | "y" | "incline" | "free";
}
