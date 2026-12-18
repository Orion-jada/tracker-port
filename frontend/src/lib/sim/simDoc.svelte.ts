/**
 * The open simulation: its configuration, the latest Rust result, playback, selection,
 * undo/redo and persistence. Every physical number shown anywhere in the Simulation
 * workspace comes from `result`, which only `sim_run` produces.
 */
import { ConfigHistory } from "./history";
import { Coalescer, getSimHost, SimChannel, simErrorMessage } from "./host";
import { CORE_MODELS, setCatalog, viewFor, type BodyTrack, type ModelView } from "./models";
import { clone } from "./paths";
import { simPrefs } from "./simPrefs.svelte";
import { nearestIndex, sampleTimes } from "./timeline";
import type {
  BodySample,
  ModelType,
  SimCatalog,
  SimulationConfig,
  SimulationPreset,
  SimulationResult,
  SystemSample,
} from "./types";
import { niceStep } from "./scene/view";
import type { GraphSpec } from "./quantities";
import { graphInspector } from "../plots/inspectorState.svelte";

const AUTOSAVE_KEY = "sim-last-config";
const MAX_SAMPLES = 2400;

export type RunStatus = "idle" | "running" | "error";

export interface Toaster {
  (kind: "info" | "success" | "warning" | "error", text: string): void;
}

function duration(c: SimulationConfig): number {
  return c.time.type === "uniform" ? c.time.t_end_s - c.time.t0_s : (c.time.times_s.at(-1) ?? 0) - c.time.t0_s;
}

/** Keep output sampling fine enough for smooth curves and bounded in size. */
export function retime(c: SimulationConfig, seconds: number): SimulationConfig {
  const t0 = c.time.t0_s;
  const dt = Math.max(1e-4, niceStep(seconds / 900));
  const capped = seconds / dt > MAX_SAMPLES ? niceStep(seconds / MAX_SAMPLES) * 2 : dt;
  return { ...c, time: { type: "uniform", t0_s: t0, t_end_s: t0 + seconds, sample_dt_s: capped } };
}

export interface SimDocumentOptions {
  /** Request channel; latest-wins request ids are kept per channel. */
  channel?: string;
  /** localStorage key for autosave/restore; null keeps the document in memory only. */
  autosaveKey?: string | null;
  /** Starting configuration (otherwise the autosaved one, else the default projectile). */
  initial?: SimulationConfig;
  /**
   * Replaces `sim_run`. Compare runs `sim_compare_experiment` here and hands back the
   * simulation it contains, so editing, undo and the inspector work unchanged.
   */
  runner?: (config: SimulationConfig, requestId: number, channel: string) => Promise<SimulationResult>;
  /** Called with each accepted result and the configuration that produced it. */
  onResult?: (result: SimulationResult, config: SimulationConfig) => void;
  /** Called when a run fails (after the document records the error). */
  onError?: (err: unknown, config: SimulationConfig) => void;
  /** Whether to run as soon as the document is created. Default true. */
  runOnCreate?: boolean;
}

export class SimDocument {
  config = $state.raw<SimulationConfig>(null as unknown as SimulationConfig);
  result = $state.raw<SimulationResult | null>(null);
  tracks = $state.raw<BodyTrack[]>([]);
  systemTimes = $state.raw<Float64Array>(new Float64Array());
  status = $state<RunStatus>("idle");
  error = $state<string | null>(null);

  t = $state(0);
  playing = $state(false);
  speed = $state(1);
  selectedBody = $state(0);
  hoveredBody = $state<number | null>(null);
  hoverT = $state<number | null>(null);
  fileName = $state<string | null>(null);
  dirty = $state(false);
  /** Bumped when the view should refit to the scene (model change, reset). */
  fitRequest = $state(0);
  /** Set while a drag/slider gesture is editing the configuration. */
  gesture = $state<string | null>(null);
  historyVersion = $state(0);
  catalog = $state.raw<SimCatalog | null>(null);
  /** Scale for drawing velocity arrows (meters of arrow per m/s), frozen during gestures. */
  velocityScale = $state(0.15);
  /** Requests from guided labs to the graphs and readouts panes. */
  graphRequest = $state.raw<{ specs: GraphSpec[]; n: number } | null>(null);
  readoutRequest = $state.raw<{ tab: "values" | "energy" | "equations"; n: number } | null>(null);
  accelerationScale = $state(0.02);
  forceScale = $state(0.05);

  view: ModelView = $derived(viewFor(this.config.model.type));
  bodies = $derived(this.view.bodies(this.config.model));
  t0 = $derived(this.config.time.t0_s);
  tEnd = $derived(this.t0 + duration(this.config));

  private history = new ConfigHistory();
  private gestureStart: SimulationConfig | null = null;
  private channel: SimChannel;
  private runner: Coalescer<SimulationConfig, SimulationResult>;
  private raf: number | null = null;
  private lastTs = 0;
  private notify: Toaster;
  private autosaveKey: string | null;
  private opts: SimDocumentOptions;

  constructor(notify: Toaster, opts: SimDocumentOptions = {}) {
    this.notify = notify;
    this.opts = opts;
    this.channel = new SimChannel(opts.channel ?? "standalone");
    this.autosaveKey = opts.autosaveKey === undefined ? AUTOSAVE_KEY : opts.autosaveKey;
    const custom = opts.runner;
    this.runner = new Coalescer(
      async (config) => {
        const id = this.channel.next();
        if (custom) return custom(config, id, this.channel.name);
        return getSimHost().invoke("sim_run", { requestId: id, channel: this.channel.name, config });
      },
      (result, config) => this.acceptResult(result, config),
      (err, config) => {
        this.status = "error";
        this.error = simErrorMessage(err);
        opts.onError?.(err, config);
      }
    );
    this.config = opts.initial ?? this.restore() ?? viewFor("projectile").defaultConfig();
    if (opts.runOnCreate !== false) this.run();
  }

  /* --- Catalog ------------------------------------------------------------ */

  async loadCatalog(): Promise<void> {
    if (this.catalog) return;
    try {
      const c = await getSimHost().invoke("sim_catalog", {});
      setCatalog(c);
      this.catalog = c;
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  presetsFor(type: ModelType): SimulationPreset[] {
    return this.catalog?.presets.filter((p) => p.config.model.type === type) ?? [];
  }

  /* --- Running -------------------------------------------------------------- */

  run(): void {
    this.status = "running";
    this.runner.push(this.config);
  }

  private acceptResult(result: SimulationResult, config: SimulationConfig): void {
    if (config !== this.config) {
      // A newer config is already queued; its result will follow.
      if (this.runner.busy) return;
    }
    this.result = result;
    this.opts.onResult?.(result, config);
    this.tracks = result.bodies.map((b) => ({ samples: b.samples, times: sampleTimes(b.samples) }));
    this.systemTimes = sampleTimes(result.system);
    this.status = "idle";
    this.error = null;
    if (!this.gesture) this.updateScales(result);
    if (this.t > this.tEnd) this.t = this.tEnd;
    if (this.t < this.t0) this.t = this.t0;
  }

  private updateScales(result: SimulationResult): void {
    let span = 0;
    let vmax = 0;
    let amax = 0;
    let fmax = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const b of result.bodies) {
      for (const s of b.samples) {
        const p = s.position_m;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        vmax = Math.max(vmax, s.speed_m_s);
        amax = Math.max(amax, Math.hypot(s.acceleration_m_s2.x, s.acceleration_m_s2.y));
        fmax = Math.max(fmax, Math.hypot(s.force_n.x, s.force_n.y));
        for (const f of s.forces ?? []) fmax = Math.max(fmax, Math.hypot(f.force_n.x, f.force_n.y));
      }
    }
    span = Math.max(maxX - minX, maxY - minY, 0.5);
    // Arrows at most ~a quarter of the scene; never let a still scene collapse the scale
    if (vmax > 1e-9) this.velocityScale = (span * 0.22) / vmax;
    if (amax > 1e-9) this.accelerationScale = (span * 0.18) / amax;
    if (fmax > 1e-9) this.forceScale = (span * 0.18) / fmax;
  }

  /* --- Editing ----------------------------------------------------------------- */

  private normalized(next: SimulationConfig): SimulationConfig {
    const v = viewFor(next.model.type);
    return v.normalize ? v.normalize(next) : next;
  }

  /** A discrete edit (typed value, toggle, menu choice): one undo step. */
  apply(next: SimulationConfig, label: string): void {
    if (this.gesture) {
      this.config = this.normalized(next);
      this.run();
      return;
    }
    this.history.push(this.config, label);
    this.historyVersion++;
    this.config = this.normalized(next);
    this.afterEdit();
  }

  beginGesture(label: string): void {
    if (this.gesture) return;
    this.pause();
    this.gesture = label;
    this.gestureStart = this.config;
  }

  /** Live update during a gesture: recompute immediately, record undo at the end. */
  preview(next: SimulationConfig): void {
    this.config = this.normalized(next);
    this.run();
  }

  endGesture(): void {
    if (!this.gesture) return;
    const start = this.gestureStart;
    const label = this.gesture;
    this.gesture = null;
    this.gestureStart = null;
    if (start && JSON.stringify(start) !== JSON.stringify(this.config)) {
      this.history.push(start, label);
      this.historyVersion++;
      this.afterEdit();
    }
    if (this.result) this.updateScales(this.result);
  }

  cancelGesture(): void {
    if (!this.gesture || !this.gestureStart) return;
    this.config = this.gestureStart;
    this.gesture = null;
    this.gestureStart = null;
    this.run();
  }

  private afterEdit(): void {
    this.dirty = true;
    this.autosave();
    this.run();
  }

  setDuration(seconds: number): void {
    const s = Math.max(0.05, Math.min(600, seconds));
    this.apply(retime(this.config, s), "Change duration");
  }

  setSolver(method: NonNullable<SimulationConfig["solver"]>["method"]): void {
    this.apply({ ...this.config, solver: { ...(this.config.solver ?? {}), method } }, "Change solver");
  }

  rename(name: string): void {
    const n = name.trim() || viewFor(this.config.model.type).title;
    if (n === this.config.name) return;
    this.apply({ ...this.config, name: n }, "Rename");
  }

  get canUndo(): boolean {
    void this.historyVersion;
    return this.history.canUndo;
  }
  get canRedo(): boolean {
    void this.historyVersion;
    return this.history.canRedo;
  }
  get undoLabel(): string | null {
    void this.historyVersion;
    return this.history.undoLabel;
  }
  get redoLabel(): string | null {
    void this.historyVersion;
    return this.history.redoLabel;
  }

  undo(): void {
    const e = this.history.undo(this.config);
    if (!e) return;
    this.historyVersion++;
    const typeChanged = e.config.model.type !== this.config.model.type;
    this.config = e.config;
    if (typeChanged) this.onModelChanged();
    this.afterEdit();
  }

  redo(): void {
    const e = this.history.redo(this.config);
    if (!e) return;
    this.historyVersion++;
    const typeChanged = e.config.model.type !== this.config.model.type;
    this.config = e.config;
    if (typeChanged) this.onModelChanged();
    this.afterEdit();
  }

  /* --- Opening models ------------------------------------------------------------ */

  openConfig(config: SimulationConfig, label = "Open simulation", fileName: string | null = null): void {
    this.pause();
    this.history.push(this.config, label);
    this.historyVersion++;
    this.config = this.normalized(clone(config));
    this.fileName = fileName;
    this.onModelChanged();
    this.dirty = fileName === null;
    this.autosave();
    this.run();
  }

  openModel(type: ModelType): void {
    this.openConfig(viewFor(type).defaultConfig(), `Open ${viewFor(type).title}`);
  }

  openPreset(preset: SimulationPreset): void {
    const cfg = clone(preset.config);
    const secs = duration(cfg);
    // Presets may sample coarsely; resample for smooth animation and curves
    this.openConfig({ ...retime(cfg, secs), name: preset.title }, `Open ${preset.title}`);
  }

  resetModel(): void {
    this.apply(viewFor(this.config.model.type).defaultConfig(), "Reset to defaults");
    this.onModelChanged();
  }

  private onModelChanged(): void {
    this.result = null;
    this.tracks = [];
    this.t = this.config.time.t0_s;
    this.selectedBody = 0;
    this.fitRequest++;
    graphInspector.clearSimulation();
  }

  /* --- Playback ---------------------------------------------------------------------- */

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  play(): void {
    if (this.playing || !this.result) return;
    if (this.t >= this.tEnd - 1e-9) this.t = this.t0;
    this.playing = true;
    this.lastTs = performance.now();
    const tick = (now: number) => {
      if (!this.playing) return;
      const dt = Math.min(0.1, (now - this.lastTs) / 1000);
      this.lastTs = now;
      let next = this.t + dt * this.speed;
      if (next >= this.tEnd) {
        if (simPrefs.loop) next = this.t0 + ((next - this.t0) % Math.max(1e-6, this.tEnd - this.t0));
        else {
          this.t = this.tEnd;
          this.pause();
          return;
        }
      }
      this.t = next;
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.snapToSample();
  }

  /** Paused readouts always correspond to an exact returned sample. */
  snapToSample(): void {
    const tr = this.tracks[0];
    const times = tr?.times ?? this.systemTimes;
    if (!times.length) return;
    this.t = times[nearestIndex(times, this.t)]!;
  }

  seek(t: number, snap = true): void {
    this.t = Math.max(this.t0, Math.min(this.tEnd, t));
    if (snap && !this.playing) this.snapToSample();
  }

  step(direction: 1 | -1): void {
    this.pause();
    const times = this.tracks[0]?.times ?? this.systemTimes;
    if (!times.length) return;
    const i = nearestIndex(times, this.t);
    const j = Math.max(0, Math.min(times.length - 1, i + direction));
    this.t = times[j]!;
  }

  reset(): void {
    this.pause();
    this.t = this.t0;
  }

  jumpToEnd(): void {
    this.pause();
    this.t = this.tEnd;
    this.snapToSample();
  }

  showGraphs(specs: GraphSpec[]): void {
    this.graphRequest = { specs, n: (this.graphRequest?.n ?? 0) + 1 };
  }

  showReadout(tab: "values" | "energy" | "equations"): void {
    this.readoutRequest = { tab, n: (this.readoutRequest?.n ?? 0) + 1 };
  }

  /* --- Exact values at the playhead ---------------------------------------------------- */

  sampleAt(body: number, t = this.t): BodySample | null {
    const tr = this.tracks[body];
    if (!tr || !tr.samples.length) return null;
    return tr.samples[nearestIndex(tr.times, t)] ?? null;
  }

  systemAt(t = this.t): SystemSample | null {
    const sys = this.result?.system;
    if (!sys || !sys.length) return null;
    return sys[nearestIndex(this.systemTimes, t)] ?? null;
  }

  get atStart(): boolean {
    return Math.abs(this.t - this.t0) < 1e-9;
  }

  get isCore(): boolean {
    return CORE_MODELS.includes(this.config.model.type);
  }

  /* --- Persistence ------------------------------------------------------------------------ */

  private autosave(): void {
    if (!this.autosaveKey) return;
    try {
      localStorage.setItem(this.autosaveKey, JSON.stringify({ config: this.config, fileName: this.fileName }));
    } catch {
      // Ignore quota or privacy errors
    }
  }

  private restore(): SimulationConfig | null {
    if (!this.autosaveKey) return null;
    try {
      const raw = localStorage.getItem(this.autosaveKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { config?: SimulationConfig; fileName?: string | null };
      if (!parsed.config?.model?.type) return null;
      this.fileName = parsed.fileName ?? null;
      return parsed.config;
    } catch {
      return null;
    }
  }

  private suggestedName(ext: string): string {
    const base = (this.fileName ?? this.config.name).replace(/\.(sim\.json|json|csv)$/i, "");
    return `${base}.${ext}`;
  }

  async save(): Promise<void> {
    const host = getSimHost();
    try {
      if (host.supports("sim_save_config")) {
        const ok = await host.invoke("sim_save_config", { config: this.config, suggestedName: this.suggestedName("sim.json") });
        if (ok) {
          this.dirty = false;
          this.notify("success", "Simulation saved.");
        }
        return;
      }
      downloadText(this.suggestedName("sim.json"), JSON.stringify(this.config, null, 2), "application/json");
      this.dirty = false;
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  async open(): Promise<void> {
    const host = getSimHost();
    try {
      if (host.supports("sim_load_config")) {
        const cfg = await host.invoke("sim_load_config", {});
        if (cfg) this.openConfig(cfg, "Open simulation", cfg.name);
        return;
      }
      const text = await pickTextFile(".json,.sim.json,application/json");
      if (!text) return;
      const cfg = JSON.parse(text.text) as SimulationConfig;
      if (!cfg?.model?.type || !cfg.time) throw "invalid_config: not a simulation file";
      this.openConfig(cfg, "Open simulation", text.name);
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  async exportCsv(): Promise<void> {
    const host = getSimHost();
    try {
      if (host.supports("sim_export_csv")) {
        const ok = await host.invoke("sim_export_csv", { config: this.config, suggestedName: this.suggestedName("csv") });
        if (ok) this.notify("success", "CSV exported.");
        return;
      }
      const csv = await host.invoke("sim_csv", { config: this.config });
      downloadText(this.suggestedName("csv"), csv, "text/csv");
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  async copyCsv(): Promise<void> {
    try {
      const csv = await getSimHost().invoke("sim_csv", { config: this.config });
      await navigator.clipboard.writeText(csv);
      this.notify("success", "Copied simulation data as CSV.");
    } catch (err) {
      this.notify("error", simErrorMessage(err));
    }
  }

  dispose(): void {
    this.pause();
  }
}

function downloadText(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = async () => {
      const f = input.files?.[0];
      resolve(f ? { name: f.name, text: await f.text() } : null);
    };
    input.click();
  });
}
