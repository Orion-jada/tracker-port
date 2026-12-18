/**
 * One comparison between a tracked video (a LabSession) and a theoretical model.
 *
 * The model is an ordinary SimDocument whose runner calls `sim_compare_experiment`
 * instead of `sim_run`, so parameter editing, gestures, undo and the inspector are the
 * same as in the Simulation workspace. Rust evaluates the model at the experiment's
 * exact physical timestamps (iPhone slow motion and irregular frames included),
 * projects it through the video calibration and computes residuals and fit statistics.
 * Nothing here recomputes physics.
 */
import { getSimHost, simErrorMessage } from "../sim/host";
import { catalogEntry, viewFor } from "../sim/models";
import { SimDocument, type Toaster } from "../sim/simDoc.svelte";
import type {
  ComparisonOptions,
  ComparisonSample,
  DerivedInitialConditions,
  ExperimentComparison,
  ModelType,
  SimulationConfig,
  SimulationResult,
} from "../sim/types";
import type { LabSession } from "../state/store.svelte";
import { clipIncludes } from "../utils/format";

export type CompareStatus = "idle" | "deriving" | "running" | "error";

/** Models that can be compared with video, in menu order. */
export const COMPARE_MODELS: ModelType[] = [
  "projectile",
  "free_fall",
  "constant_acceleration",
  "inclined_plane",
  "rolling_without_slipping",
  "spring_mass",
  "pendulum",
  "uniform_circular_motion",
  "collision",
  "driven_oscillator",
  "coupled_springs",
  "custom_ode",
];

export interface Blocker {
  kind: "desktop" | "calibration" | "track" | "marks" | "mass";
  title: string;
  detail: string;
}

export interface CompareRequest {
  tracks: number[];
  first: number;
  last: number;
}

export class CompareDoc {
  readonly lab: LabSession;
  readonly model: SimDocument;

  comparison = $state.raw<ExperimentComparison | null>(null);
  derived = $state.raw<DerivedInitialConditions | null>(null);
  status = $state<CompareStatus>("idle");
  error = $state<string | null>(null);
  /** Measured track(s). Several tracks compare their center of mass. */
  trackIds = $state.raw<number[]>([]);
  /** Frame range; null follows the marks of the chosen track(s). */
  manualRange = $state.raw<{ first: number; last: number } | null>(null);
  /** Simulated body compared with the measured track ("com" = center of mass). */
  private selectedBody = $state<string | null>(null);
  get bodyId(): string {
    const bodies = this.model.bodies;
    const id = this.selectedBody;
    if (id && (bodies.some((b) => b.id === id) || (id === "com" && bodies.length > 1))) return id;
    return bodies[0]?.id ?? "body_1";
  }
  /** Optional per-point position uncertainty (m) for χ². */
  positionSigmaM = $state<number | null>(null);
  /** True once a model is set up (derived or chosen); comparisons run only then. */
  ready = $state(false);

  private notify: Toaster;
  private results = new WeakMap<SimulationConfig, ExperimentComparison>();
  private staleRetries = 0;
  private derivation = 0;

  constructor(lab: LabSession, notify: Toaster) {
    this.lab = lab;
    this.notify = notify;
    const first = lab.snapshot.tracks.find((t) => t.marks.length >= 3) ?? lab.snapshot.tracks[0];
    this.trackIds = first ? [first.id] : [];
    this.model = new SimDocument(notify, {
      channel: `compare:${lab.session}`,
      autosaveKey: null,
      initial: viewFor("projectile").defaultConfig(),
      runOnCreate: false,
      runner: (config, requestId, channel) => this.runComparison(config, requestId, channel),
      onResult: (_result, config) => {
        const c = this.results.get(config);
        if (c && !this.blocker) this.comparison = c;
        this.status = "idle";
        this.error = null;
        this.staleRetries = 0;
      },
      onError: (err) => this.onFailure(err),
    });
  }

  /* --- What can be compared ------------------------------------------------------- */

  get isDesktop(): boolean {
    return getSimHost().supports("sim_compare_experiment");
  }

  /** A measured center of mass exists only on frames marked on every track. */
  get markedFrames(): number[] {
    const counts = new Map<number, number>();
    for (const id of this.trackIds) {
      const t = this.lab.snapshot.tracks.find((x) => x.id === id);
      for (const m of t?.marks ?? []) {
        if (clipIncludes(this.lab.snapshot.clip, m.frame)) counts.set(m.frame, (counts.get(m.frame) ?? 0) + 1);
      }
    }
    return [...counts.keys()].filter((f) => counts.get(f) === this.trackIds.length).sort((a, b) => a - b);
  }

  get range(): { first: number; last: number } | null {
    if (this.manualRange) return this.manualRange;
    const f = this.markedFrames;
    return f.length ? { first: f[0]!, last: f[f.length - 1]! } : null;
  }

  get blocker(): Blocker | null {
    if (!this.isDesktop)
      return {
        kind: "desktop",
        title: "Comparison runs in the desktop app",
        detail: "Rust evaluates the model at the video's exact frame times. Open Tracker Port to compare a model with tracked footage.",
      };
    if (!this.lab.snapshot.calibration)
      return {
        kind: "calibration",
        title: "Set the scale first",
        detail: "Calibrate the video in Video Analysis so measured positions are in meters.",
      };
    if (this.trackIds.length === 0)
      return { kind: "track", title: "No object to compare", detail: "Add an object and mark its positions in Video Analysis." };
    if (this.trackIds.length > 1 && this.trackIds.some((id) => this.lab.snapshot.tracks.find((t) => t.id === id)?.mass_kg == null))
      return { kind: "mass", title: "Missing object mass", detail: "The center of mass needs a measured mass for every selected object." };
    const range = this.manualRange;
    if (this.markedFrames.filter((f) => !range || (f >= range.first && f <= range.last)).length < 3)
      return {
        kind: "marks",
        title: "Too few measured positions",
        detail: "All selected objects need marks on at least three shared frames in this range.",
      };
    return null;
  }

  request(): CompareRequest | null {
    const r = this.range;
    if (!r || this.trackIds.length === 0) return null;
    // An irreversible model cannot integrate backwards before its first mark.
    const first = this.markedFrames.find((f) => f >= r.first && f <= r.last);
    if (first === undefined) return null;
    return { tracks: [...this.trackIds], first, last: Math.min(r.last, this.lab.snapshot.clip.end) };
  }

  private options(): ComparisonOptions {
    const multi = this.trackIds.length > 1;
    return {
      body_id: multi ? "com" : this.bodyId,
      dense_sample_count: 400,
      position_uncertainty_m: this.positionSigmaM,
      velocity_uncertainty_m_s: null,
    };
  }

  /* --- Running ----------------------------------------------------------------------- */

  private async runComparison(config: SimulationConfig, requestId: number, channel: string): Promise<SimulationResult> {
    const req = this.request();
    if (!req) throw "insufficient_data: choose an object with at least three marks";
    this.status = "running";
    const out = await getSimHost().invoke("sim_compare_experiment", {
      requestId,
      channel,
      session: this.lab.session,
      revision: this.lab.snapshot.history.revision,
      tracks: req.tracks,
      first: req.first,
      last: req.last,
      config,
      options: this.options(),
    });
    this.results.set(config, out);
    return out.dense_simulation ?? out.simulation;
  }

  private onFailure(err: unknown): void {
    this.comparison = null;
    const raw = typeof err === "string" ? err : "";
    // The video was edited while the request was in flight: try again on the new revision
    if (raw === "stale_revision" && this.staleRetries < 3) {
      this.staleRetries++;
      setTimeout(() => this.refresh(), 120);
      return;
    }
    this.status = "error";
    this.error = simErrorMessage(err);
  }

  /** Re-run the comparison (marks, range or options changed). */
  refresh(): void {
    if (this.blocker) {
      this.comparison = null;
      return;
    }
    if (!this.ready) return;
    this.model.run();
  }

  /** Fit initial conditions to the measured marks and compare the result. */
  async derive(type: ModelType = this.model.config.model.type): Promise<void> {
    const req = this.request();
    if (!req || this.blocker) return;
    const entry = catalogEntry(type);
    if (entry && !entry.supports_ic_derivation) {
      // No derivation for this model: start from its defaults and let the user tune it
      this.choose(type);
      return;
    }
    const generation = ++this.derivation;
    this.status = "deriving";
    this.error = null;
    try {
      const d = await getSimHost().invoke("sim_derive_initial_conditions", {
        session: this.lab.session,
        revision: this.lab.snapshot.history.revision,
        tracks: req.tracks,
        first: req.first,
        last: req.last,
        modelType: type,
        hints: null,
      });
      if (generation !== this.derivation) return;
      this.comparison = null;
      this.selectedBody = null;
      this.derived = d;
      this.ready = true;
      this.model.openConfig({ ...d.config, name: d.config.name || viewFor(type).title }, `Fit ${viewFor(type).title} to data`);
    } catch (err) {
      if (generation !== this.derivation) return;
      this.comparison = null;
      this.status = "error";
      this.error = simErrorMessage(err);
    }
  }

  /** Use a model's default parameters without fitting. */
  choose(type: ModelType): void {
    this.derivation++;
    this.comparison = null;
    this.selectedBody = null;
    this.derived = null;
    this.ready = true;
    this.model.openConfig(viewFor(type).defaultConfig(), `Use ${viewFor(type).title}`);
  }

  setTracks(ids: number[]): void {
    this.derivation++;
    if (this.status === "deriving") this.status = "idle";
    this.comparison = null;
    this.derived = null;
    this.trackIds = ids;
    this.manualRange = null;
    this.refresh();
  }

  setRange(first: number, last: number): void {
    this.derivation++;
    if (this.status === "deriving") this.status = "idle";
    const lo = Math.min(first, last);
    const hi = Math.max(first, last);
    this.manualRange = { first: lo, last: hi };
    this.refresh();
  }

  resetRange(): void {
    this.derivation++;
    if (this.status === "deriving") this.status = "idle";
    this.manualRange = null;
    this.refresh();
  }

  setBody(id: string): void {
    this.selectedBody = id;
    this.refresh();
  }

  setUncertainty(sigmaM: number | null): void {
    this.positionSigmaM = sigmaM !== null && sigmaM > 0 ? sigmaM : null;
    this.refresh();
  }

  /* --- Reading ------------------------------------------------------------------------- */

  /** Comparison sample at a video frame, if that frame was compared. */
  sampleAtFrame(frame: number): ComparisonSample | null {
    return this.comparison?.samples.find((s) => s.frame === frame) ?? null;
  }

  /** Nearest compared frame to a physical time (for plot scrubbing). */
  frameNearTime(t: number): number | null {
    const s = this.comparison?.samples;
    if (!s?.length) return null;
    let best = s[0]!;
    for (const x of s) if (Math.abs(x.t_s - t) < Math.abs(best.t_s - t)) best = x;
    return best.frame;
  }

  /** Physical time of the video playhead, from Rust's mechanics when available. */
  get cursorT(): number | null {
    const s = this.sampleAtFrame(this.lab.currentFrame);
    if (s) return s.t_s;
    return this.lab.currentTimeS;
  }

  /* --- Export ----------------------------------------------------------------------- */

  async exportCsv(): Promise<void> {
    const req = this.request();
    if (!req || this.blocker || !this.comparison || this.status !== "idle") return;
    try {
      const ok = await getSimHost().invoke("sim_export_comparison_csv", {
        session: this.lab.session,
        revision: this.lab.snapshot.history.revision,
        tracks: req.tracks,
        first: req.first,
        last: req.last,
        config: this.model.config,
        options: this.options(),
        suggestedName: `${this.lab.title} — ${this.model.config.name} comparison.csv`,
      });
      if (ok) this.notify("success", "Comparison exported.");
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  dispose(): void {
    this.derivation++;
    this.model.dispose();
  }
}
