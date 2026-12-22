/** Wire types for the Tauri commands registered in src-tauri/src/lib.rs.
 * Top-level command argument keys are camelCase. Nested Rust data uses snake_case.
 * All frame numbers refer to presentation order in the source video.
 */
export type Point = { x: number; y: number };
export type Timestamp = { ticks: number; scale: number };
export type Media = { width: number; height: number; timestamps: Timestamp[] };
export type Clip = {
  start: number; end: number; stride: number; t0_s: number; capture_fps: number | null;
};
/** Lens bend and viewing angle of the reference picture. Lengths in units of radius_px from center_px. */
export type View = {
  center_px: Point; radius_px: number; k1: number; k2: number; tilt_x: number; tilt_y: number;
};
/** The origin is a point in the movie. With a view, scale and angle apply to the flattened picture. */
export type Calibration = {
  origin_px: Point; pixels_per_meter: number; angle_rad: number;
  /** Read only. set_calibration keeps the current one, whatever is sent. */
  view?: View;
};
/** Something straight, traced in the movie. */
export type EdgeGuide = { frame: number; points: Point[] };
/** The same real length at different places. */
export type LengthGuide = { frame: number; a: Point; b: Point };
export type ViewGuides = { edges: EdgeGuide[]; lengths: LengthGuide[] };
/** One entry per guide. Edges: bend in pixels. Lengths: signed fraction from their average. */
export type ViewReport = {
  edges_px: { before: number; after: number }[];
  lengths: { before: number; after: number }[];
};
/** Reference to source pixels. Rotate clockwise around top left, scale, then translate. */
export type CameraPose = { dx: number; dy: number; angle_rad: number; scale: number };
export type CameraRegion = { x: number; y: number; width: number; height: number };
export type CameraMotion = {
  reference: number; poses: (CameraPose | null)[];
  /** The scanned box in the reference frame. Absent when the whole picture was used. */
  region?: CameraRegion;
};
export type CameraOptions = {
  reference: number;
  region?: CameraRegion | null;
};
export type Ruler = { a: Point; b: Point; length_m: number };
export type Mark = { frame: number; pixel: Point };
export type TrackInfo = { id: number; name: string; mass_kg: number | null };
export type Track = TrackInfo & {
  marks: Mark[];
  /** Scores by frame number. A missing key means a manual mark or an unmarked frame. */
  automatic: Partial<Record<string, number>>;
};
export type Source = { name: string; bytes: number; blake3: string };
export type History = { revision: number; dirty: boolean; can_undo: boolean; can_redo: boolean };
export type Snapshot = {
  recovery_error?: string | null;
  session: number; history: History; filename: string | null; source: Source | null;
  linked: boolean; clip: Clip; calibration: Calibration | null; ruler?: Ruler | null; tracks: Track[];
  camera_motion?: CameraMotion;
  /** Only in the reply to lab_stabilize: share of background details that moved together, 0 to 1. */
  camera_steady?: number;
  view_guides?: ViewGuides;
  view_report?: ViewReport;
};
/** When present, media.timestamps are estimated physical times. The original
 * presentation times stay separate. A uniform clip.capture_fps overrides both. */
export type IphoneTiming = {
  estimated_capture_fps: number; first_slow: number; last_slow: number;
  presentation: Timestamp[];
};
export type Opened = { state: Snapshot; media: Media; iphone_timing?: IphoneTiming };
export type RecoveryEntry = {
  id: string; updated_ms: number; source_name: string | null; tracks: number; marks: number;
};
export type Edit =
  | { type: "clear_camera_motion" }
  | { type: "set_clip"; clip: Clip }
  | { type: "set_calibration"; calibration: Calibration | null }
  | { type: "calibrate"; a: Point; b: Point; length_m: number; origin_px: Point; angle_rad: number }
  | ({ type: "add_length" } & LengthGuide)
  | { type: "remove_guide"; kind: "edge" | "length"; index: number }
  | { type: "clear_view" }
  | ({ type: "add_track" | "set_track" } & TrackInfo)
  | { type: "delete_track"; id: number }
  | ({ type: "place"; track: number } & Mark)
  | { type: "erase"; track: number; frame: number }
  | { type: "clear"; track: number }
  | { type: "undo" | "redo" };
export type TrackingOptions = {
  track: number; start: number; end: number; radius: number; search: number; minimum: number;
  /** Max missing sampled steps, 0–15. Defaults to 5. Zero stops on first loss. */
  max_gap?: number;
};
export type Reacquisition = { lost_at: number; resumed_at: number };
export type TrackingStop =
  | { reason: "complete" | "cancelled" }
  | { reason: "existing"; frame: number }
  | { reason: "lost"; frame: number; score: number };
export type Tracked = { state: Snapshot; run: { accepted: number; stop: TrackingStop; reacquired?: Reacquisition[] } };
export type TrackedBatch = {
  state: Snapshot;
  runs: { track: number; accepted: number; stop: TrackingStop | { reason: "conflict"; frame: number }; reacquired?: Reacquisition[] }[];
};
export type Sample = {
  frame: number; t_s: number; position_m: Point | null; velocity_m_s: Point | null;
  acceleration_m_s2: Point | null; speed_m_s: number | null; momentum_kg_m_s: Point | null;
  kinetic_j: number | null; angular_momentum_kg_m2_s: number | null;
  angle_rad: number | null; omega_rad_s: number | null; alpha_rad_s2: number | null;
};
export type Mechanics = { tracks: number[]; total_mass_kg: number | null; samples: Sample[] };
export type MeasurementOptions = {
  /** For acceleration: odd maximum from 5 to 31 selected steps. Defaults to 11. */
  window?: number;
  /** One sigma per axis, in source pixels. Omit for automatic jitter estimation. */
  position_sigma_px?: number | null;
  scale_sigma_fraction?: number;
  time_sigma_fraction?: number;
  /** First frame of each new segment, in increasing source order. */
  break_before?: number[];
};
export type MeasurementRow = {
  frame: number; t_s: number; position: Point | null;
  raw_velocity: Point | null; raw_acceleration: Point | null;
  velocity: Point | null; acceleration: Point | null;
  position_sigma: Point | null; velocity_sigma: Point | null; acceleration_sigma: Point | null;
  /** Marks behind the acceleration estimate. 0 when it is the raw value. */
  window_used: number;
  /** Marks behind the velocity estimate. 0 when it is the raw value. Older snapshots omit this. */
  velocity_marks?: number;
  /** Describes the acceleration. The velocity is an estimate whenever velocity_marks > 0. */
  status: "fit" | "edge" | "missing" | "poor_fit" | "unverified";
};
export type Measurements = {
  length_unit: "m" | "px"; options: Required<MeasurementOptions>;
  tracks: {
    track: number;
    position_sigma_px: number | null;
    /** Candidate abrupt changes in velocity, in source frames. Older snapshots omit this. */
    impact_frames?: number[];
    samples: MeasurementRow[];
  }[];
};
export type Model = "Linear" | "Quadratic";
export type Axis = "X" | "Y";
export type FitTarget = Axis | "Vx" | "Vy" | "Angle" | "Omega";
export type FitModel = Model | "Sinusoidal";
export type CurveRequest = {
  target: FitTarget; first: number; last: number;
} & ({ model: Model } | { model: "Sinusoidal"; min_hz?: number; max_hz?: number });
export type CurveSummary = {
  target: FitTarget; count: number; reference_s: number; rms: number;
  unit: string; slope_unit: string; curvature_unit: string;
};
export type PolynomialFit = CurveSummary & {
  model: Model; c0: number; c1: number; c2: number;
  degrees_of_freedom: number; r_squared: number | null; slope_se: number | null;
  second_derivative: number | null; second_derivative_se: number | null;
};
export type SinusoidalFit = CurveSummary & {
  model: "Sinusoidal"; offset: number; amplitude: number; phase_rad: number;
  frequency_hz: number; omega_rad_s: number; period_s: number; r_squared: number;
  at_search_limit: boolean;
};
export type CurveFit = PolynomialFit | SinusoidalFit;
export type AutoRequest = { target: FitTarget; first: number; last: number };
export type AutoSegment = {
  /** Source frames of the marks in this stretch. */
  first: number; last: number;
  /** Stretches that meet share a time, usually between two frames. */
  start_s: number; end_s: number;
  /** What the object does, whichever quantity is fitted. */
  motion: "rest" | "constant_velocity" | "constant_acceleration" | "oscillation";
  /** Sudden change of velocity (or angular velocity) at the start, as in a collision. */
  jump: number | null;
  fit: CurveFit;
};
export type AutoFit = {
  tracks: number[]; target: FitTarget; unit: string; count: number;
  rms: number; r_squared: number | null; segments: AutoSegment[];
};
export type Fit = {
  axis: Axis; model: Model; count: number; reference_s: number; c0_m: number;
  c1_m_s: number; c2_m_s2: number; rms_m: number;
  /** Available from the current engine. Omitted in earlier fixtures. */
  statistics?: FitStatistics;
};
export type FitStatistics = {
  degrees_of_freedom: number; r_squared: number | null;
  slope_se_m_s: number | null; acceleration_m_s2: number | null;
  acceleration_se_m_s2: number | null;
};
export type Interval = {
  duration_s: number; displacement_m: Point; velocity_integral_m: Point;
  average_velocity_m_s: Point; impulse_kg_m_s: Point | null; kinetic_change_j: number | null;
  average_acceleration_m_s2: Point; average_force_n: Point | null;
};
export type Query =
  | { type: "series" | "csv" }
  | ({ type: "measurements" } & MeasurementOptions)
  | ({ type: "curve_fit" } & CurveRequest)
  | ({ type: "auto_fit" } & AutoRequest)
  | { type: "interval"; first: number; last: number }
  | { type: "fit"; axis: Axis; model: Model; first: number; last: number };
export type QueryResult = { series: Mechanics; csv: string; interval: Interval; fit: Fit; curve_fit: CurveFit; auto_fit: AutoFit; measurements: Measurements };
export type Version = { session: number; revision: number };
export type Args = {
  lab_recovery_list: Record<string, never>;
  lab_recover: { id: string };
  lab_discard_recovery: { id: string };
  lab_open: { kind: "project" | "video" | "example" | "tutorial" };
  lab_state: { session: number };
  lab_frame: { session: number; request: number; frame: number; size: "full" | "proxy" };
  lab_edit: Version & { edit: Edit; display?: number | null };
  lab_stabilize: Version & { display: number; options: CameraOptions };
  lab_straighten: Version & { display: number; line: LengthGuide };
  lab_track: Version & { display: number; options: TrackingOptions };
  lab_track_many: Version & { display: number; options: TrackingOptions[] };
  lab_save: Version & { saveAs: boolean };
  lab_export: Version & { tracks: number[]; measurements?: MeasurementOptions };
  lab_export_image: Version & { format: "png" | "svg"; suggestedName: string; bytes: number[] };
  lab_relink: Version;
  lab_close: Version & { discard: boolean };
  lab_query: Version & { tracks: number[]; query: Query };
};
export type Returns = {
  lab_recovery_list: RecoveryEntry[];
  lab_recover: Opened;
  lab_discard_recovery: null;
  lab_open: Opened | null;
  lab_state: Snapshot;
  lab_frame: ArrayBuffer;
  lab_edit: Snapshot;
  lab_stabilize: Snapshot | null;
  lab_straighten: Snapshot;
  lab_track: Tracked;
  lab_track_many: TrackedBatch;
  lab_save: Snapshot | null;
  lab_export: boolean;
  lab_export_image: boolean;
  lab_relink: Snapshot | null;
  lab_close: null;
  lab_query: QueryResult[keyof QueryResult];
};
export type ResultFor<K extends keyof Args, A extends Args[K]> =
  A extends { query: infer Q extends Query } ? QueryResult[Q["type"]] : Returns[K];
export type LabInvoke = <K extends keyof Args, A extends Args[K]>(
  command: K, args: A
) => Promise<ResultFor<K,A>>;
