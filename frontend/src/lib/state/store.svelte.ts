import { getAdapter } from "../adapter";
import type {
  Calibration,
  CameraRegion,
  Clip,
  CurveFit,
  CurveRequest,
  Edit,
  FitModel,
  FitTarget,
  Interval,
  MeasurementOptions,
  Measurements,
  Mechanics,
  Media,
  Opened,
  Point,
  RecoveryEntry,
  Snapshot,
  Track,
  Version,
  VideoPlayback,
} from "../adapter/types";
import { shakeWarning } from "../tracking/shake";
import { flatSpan } from "../video/coords";
import {
  defaultMeasurementSettings,
  measurementRequestKey,
  toMeasurementOptions,
  validBreaks,
  type MeasurementSettings,
  type MeasurementView,
  type UncertaintyStyle,
} from "../measure/measurements";
import { pngDimensions } from "../plots/pngSize";
import type { ObjectAutoFit } from "../plots/autoFit";
import type { QuantityId } from "../plots/metrics";
import { QUANTITY_MAP } from "../plots/metrics";
import { graphInspector } from "../plots/inspectorState.svelte";
import {
  buildTrackingOptions,
  firstReviewFrame,
  MAX_BATCH_TRACKS,
  resolvedEnd,
  seedInfo,
  totalAccepted,
  wasCancelled,
  type BatchRun,
  type TrackingBatchSummary,
  type TrackingOverride,
} from "../tracking/batch";
import { clipIncludes, estimateNativeFps, frameTimeDisplay, humanizeBackendError, nearestClipFrame } from "../utils/format";
import { decodeFramePacket, type DecodedFrame } from "../video/frameDecoder";
import { prefs } from "./prefs.svelte";

export type AnalysisScope = "single" | "compare" | "system";

export interface RulerDraft {
  a: Point;
  b: Point;
  length_m: number;
}

export interface FitConfig {
  enabled: boolean;
  target: FitTarget;
  /** "Auto" splits the frames into simple motions and fits every shown object. */
  model: FitModel | "Auto";
  first: number | null;
  last: number | null;
  showResiduals: boolean;
  minHz: number | null;
  maxHz: number | null;
}

export interface TutorialActivity {
  scrubbedOrPlayed: boolean;
  steppedFrame: boolean;
  changedPlaybackSpeed: boolean;
  openedClipSettings: boolean;
  adjustedAxes: boolean;
  usedUndoOrRedo: boolean;
  toggledOverlay: boolean;
  exportedOrCopied: boolean;
  toggledDualGraph: boolean;
  changedTableGroup: boolean;
  /** Ran one tracking pass for two or more objects. */
  ranMultiTrack: boolean;
  /** Opened a lost or converged marker from the tracking results. */
  reviewedTrackingIssue: boolean;
  /** Switched the graph to the smoothed or overlaid measurement view. */
  usedSmoothing: boolean;
  /** Turned on the ±1σ uncertainty display. */
  toggledUncertainty: boolean;
}

export interface TrackingConfig {
  radius: number;
  search: number;
  minimum: number;
  endFrame: number | null;
}

export type { TrackingBatchSummary } from "../tracking/batch";

/** Debounce for recalculating measurements while a setting is being adjusted. */
export const MEASUREMENT_DEBOUNCE_MS = 280;

export interface ToastMessage {
  id: number;
  kind: "info" | "success" | "warning" | "error";
  text: string;
}

/**
 * Non-reactive frame pixel holder kept outside Svelte runes to prevent
 * proxying multi-megabyte RGBA typed arrays.
 */
export interface FrameBufferSlot {
  frame: DecodedFrame | null;
  canvas: HTMLCanvasElement | null;
}

export class LabSession {
  readonly session: number;
  readonly media: Media;
  readonly iphoneTiming: Opened["iphone_timing"];
  stabilizing = $state(false);
  readonly isExample: boolean;
  readonly isTutorial: boolean;

  snapshot = $state<Snapshot>(null as unknown as Snapshot);
  currentFrame = $state<number>(0);
  hoveredFrame = $state<number | null>(null);
  activeTrackId = $state<number>(1);
  analysisScope = $state<AnalysisScope>("single");
  selectedTrackIds = $state<number[]>([1]);

  primaryQuantity = $state<QuantityId>("y_t");
  secondaryQuantity = $state<QuantityId>("vy_t");
  inspectorTab = $state<"fit" | "interval">("fit");
  tutorialOpen = $state<boolean>(false);
  tutorialStepIndex = $state<number>(0);
  tutorialActivity = $state<TutorialActivity>({
    scrubbedOrPlayed: false,
    steppedFrame: false,
    changedPlaybackSpeed: false,
    openedClipSettings: false,
    adjustedAxes: false,
    usedUndoOrRedo: false,
    toggledOverlay: false,
    exportedOrCopied: false,
    toggledDualGraph: false,
    changedTableGroup: false,
    ranMultiTrack: false,
    reviewedTrackingIssue: false,
    usedSmoothing: false,
    toggledUncertainty: false,
  });

  // Video frame synchronization state
  latestRequestId = $state<number>(0);
  displayedRequestId = $state<number | null>(null);
  displayedFrame = $state<number | null>(null);
  displayedSize = $state<"full" | "proxy" | null>(null);
  frameLoading = $state<boolean>(false);
  frameError = $state<string | null>(null);
  frameVersion = $state<number>(0);

  // Ruler endpoints persisted in UI state for direct manipulation
  ruler = $state<RulerDraft>({
    a: { x: 80, y: 120 },
    b: { x: 280, y: 120 },
    length_m: 1,
  });
  draftOriginPx = $state<Point>({ x: 80, y: 360 });
  draftAngleRad = $state<number>(0);

  // Scientific analysis state (strictly populated from Rust lab_query)
  primarySeries = $state<Mechanics | null>(null);
  trackSeries = $state<Record<number, Mechanics>>({});
  analysisError = $state<string | null>(null);

  fitConfig = $state<FitConfig>({
    enabled: false,
    target: "Y",
    model: "Quadratic",
    first: null,
    last: null,
    showResiduals: false,
    minHz: null,
    maxHz: null,
  });
  curveFitResult = $state<CurveFit | null>(null);
  /** One automatic fit per plotted object (the "Auto" model). */
  autoFits = $state<ObjectAutoFit[]>([]);
  fitError = $state<string | null>(null);

  intervalRange = $state<{ first: number; last: number } | null>(null);
  effectiveIntervalRange = $state<{ first: number; last: number } | null>(null);
  intervalResult = $state<Interval | null>(null);
  intervalError = $state<string | null>(null);

  // Assisted tracking state
  trackingConfig = $state<TrackingConfig>({
    radius: 7,
    search: 48,
    minimum: 0.6,
    endFrame: null,
  });
  trackingActive = $state<boolean>(false);
  /** Objects chosen for the next tracking run (the active object by default). */
  trackingSelection = $state<number[]>([]);
  /** Per-object values that replace the shared tracking settings. */
  trackingOverrides = $state<Record<number, TrackingOverride>>({});
  /** Objects in the run in progress, for the running state. */
  trackingRunIds = $state<number[]>([]);
  /** Result of the most recent run, single or batch; cleared when dismissed. */
  lastTrackingBatch = $state<TrackingBatchSummary | null>(null);

  // Measurement noise and uncertainty (read-only view from the Rust `measurements` query)
  /** Raw measurements are the default; smoothing is opt-in. */
  measurementView = $state<MeasurementView>("raw");
  showUncertainty = $state<boolean>(false);
  showImpactMarkers = $state<boolean>(false);
  uncertaintyStyle = $state<UncertaintyStyle>("auto");
  measurementSettings = $state<MeasurementSettings>(defaultMeasurementSettings());
  /** Latest response for `measurementsKey`. Held raw: large arrays never need deep reactivity. */
  measurements = $state.raw<Measurements | null>(null);
  measurementsKey = $state<string | null>(null);
  measurementsLoading = $state<boolean>(false);
  measurementsError = $state<string | null>(null);

  // Playback state
  playing = $state<boolean>(false);
  private slowMotionSpeed = $state<number | "slow">("slow");

  get hasSlowMotion(): boolean {
    return !!getAdapter().startPlayback && this.snapshot.linked &&
      (!!this.iphoneTiming || (this.snapshot.clip.capture_fps ?? estimateNativeFps(this.media) ?? 0) >= 100);
  }

  get playbackSpeed(): number | "slow" {
    return this.hasSlowMotion ? this.slowMotionSpeed : prefs.playbackSpeed;
  }

  set playbackSpeed(speed: number | "slow") {
    if (this.hasSlowMotion) this.slowMotionSpeed = speed;
    else if (speed !== "slow") prefs.playbackSpeed = speed;
    this.playAccumulatorS = 0;
  }

  // Non-reactive internals
  readonly frameBuffer: FrameBufferSlot = { frame: null, canvas: null };
  private nextRequestCounter = 0;
  private editQueue: Promise<void> = Promise.resolve();
  private queryCounter = 0;
  private measureSeq = 0;
  private measureTimer: ReturnType<typeof setTimeout> | null = null;
  /** The measurement request in flight, so an identical refresh waits for it instead of querying again. */
  private measurePending: { key: string; seq: number; done: Promise<void> } | null = null;
  private trackingRunCounter = 0;
  private playback?: VideoPlayback;
  private playRafId: number | null = null;
  private playLastTs = 0;
  private playAccumulatorS = 0;
  private scrubSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private notify: (kind: ToastMessage["kind"], text: string) => void;
  private lastRecoveryError: string | null = null;

  constructor(
    opened: Opened,
    isExample: boolean,
    notify: (kind: ToastMessage["kind"], text: string) => void,
    isTutorial = false
  ) {
    this.session = opened.state.session;
    this.media = opened.media;
    this.iphoneTiming = opened.iphone_timing;
    this.isExample = isExample;
    this.isTutorial = isTutorial;
    this.tutorialOpen = isTutorial;
    this.snapshot = opened.state;
    this.notify = notify;

    const firstTrack = opened.state.tracks[0];
    this.activeTrackId = firstTrack ? firstTrack.id : 1;
    this.selectedTrackIds = opened.state.tracks.map((t) => t.id);
    this.trackingSelection = [this.activeTrackId];

    // Choose sensible starting frame: first marked frame inside clip, else clip.start
    const firstMarkInClip = firstTrack?.marks.find((m) =>
      clipIncludes(opened.state.clip, m.frame)
    );
    this.currentFrame = firstMarkInClip ? firstMarkInClip.frame : opened.state.clip.start;

    this.draftOriginPx = opened.state.calibration?.origin_px ?? {
      x: opened.media.width * 0.15,
      y: opened.media.height * 0.85,
    };
    this.draftAngleRad = opened.state.calibration?.angle_rad ?? 0;
    if (opened.state.ruler) {
      this.ruler = {
        a: { ...opened.state.ruler.a },
        b: { ...opened.state.ruler.b },
        length_m: opened.state.ruler.length_m,
      };
    } else {
      this.initDefaultRuler();
    }

    // If opening a calibrated experiment with marks (like Ball Toss example), pre-configure fit range
    if (opened.state.calibration && firstTrack && firstTrack.marks.length >= 3) {
      const inClip = firstTrack.marks.filter((m) => clipIncludes(opened.state.clip, m.frame));
      if (inClip.length >= 3) {
        const first = inClip[0]!.frame;
        const last = inClip[inClip.length - 1]!.frame;
        this.fitConfig = {
          enabled: true,
          target: "Y",
          model: "Quadratic",
          first,
          last,
          showResiduals: false,
          minHz: null,
          maxHz: null,
        };
        this.intervalRange = { first, last };
      }
    }
  }

  get title(): string {
    if (this.snapshot.filename) {
      return this.snapshot.filename.replace(/\.json$/i, "");
    }
    if (this.isTutorial) return "Ball Toss Tutorial";
    if (this.isExample) return "Ball Toss (Example)";
    if (this.snapshot.source?.name) {
      return this.snapshot.source.name.replace(/\.[^.]+$/, "");
    }
    return `Experiment ${this.session}`;
  }

  get activeTrack(): Track | undefined {
    return (
      this.snapshot.tracks.find((t) => t.id === this.activeTrackId) ?? this.snapshot.tracks[0]
    );
  }

  get canMarkCurrentFrame(): boolean {
    return (
      this.snapshot.linked &&
      !this.frameLoading &&
      !this.trackingActive &&
      !this.stabilizing &&
      this.displayedSize === "full" &&
      this.displayedRequestId !== null &&
      this.displayedRequestId === this.latestRequestId &&
      this.displayedFrame === this.currentFrame &&
      clipIncludes(this.snapshot.clip, this.currentFrame)
    );
  }

  get canCalibrateOnFrame(): boolean {
    return (
      this.snapshot.linked &&
      !this.frameLoading &&
      !this.trackingActive &&
      !this.stabilizing &&
      this.displayedSize === "full" &&
      this.displayedRequestId !== null &&
      this.displayedRequestId === this.latestRequestId
    );
  }

  get currentFrameInClip(): boolean {
    return clipIncludes(this.snapshot.clip, this.currentFrame);
  }

  get currentTimeS(): number {
    // Prefer exact Rust sample timestamp when available
    const sample = this.primarySeries?.samples.find((s) => s.frame === this.currentFrame);
    if (sample) return sample.t_s;
    return frameTimeDisplay(this.currentFrame, this.snapshot.clip, this.media);
  }

  get activeQueryTrackIds(): number[] {
    if (this.analysisScope === "system") {
      const valid = this.selectedTrackIds.filter((id) =>
        this.snapshot.tracks.some((t) => t.id === id)
      );
      return valid.length > 0 ? valid : [this.activeTrackId];
    }
    return [this.activeTrackId];
  }

  /** No distance calibration: kinematics come from the measurement view, in pixels. */
  get pixelMode(): boolean {
    return !this.snapshot.calibration;
  }

  /** Objects whose measurement rows the graph and table need, in a stable order. */
  get measurementTrackIds(): number[] {
    const ids = new Set<number>([this.activeTrackId]);
    if (this.analysisScope === "compare") {
      for (const id of this.selectedTrackIds) ids.add(id);
    }
    return [...ids]
      .filter((id) => this.snapshot.tracks.some((t) => t.id === id))
      .sort((a, b) => a - b);
  }

  /** Objects written by "Export measurements with uncertainty": each is analyzed on its own. */
  get measurementExportTrackIds(): number[] {
    if (this.analysisScope === "single") return [this.activeTrackId];
    const valid = this.selectedTrackIds.filter((id) => this.snapshot.tracks.some((t) => t.id === id));
    return valid.length > 0 ? valid : [this.activeTrackId];
  }

  /**
   * The measurement query only runs while something on screen uses it. Segment breaks count:
   * raw derivatives are split at them, so even the Raw view must come from the measurements.
   */
  get measurementsWanted(): boolean {
    return (
      this.measurementView !== "raw" ||
      this.showUncertainty ||
      this.showImpactMarkers ||
      prefs.tableGroup === "smoothed" ||
      this.pixelMode ||
      this.hasMeasurementBreaks
    );
  }

  /** At least one valid segment break is set. */
  get hasMeasurementBreaks(): boolean {
    return validBreaks(this.measurementSettings.breaks, this.snapshot.clip).length > 0;
  }

  /** Current settings as query options (percent → fraction, valid breaks only). */
  get measurementOptions(): MeasurementOptions {
    return toMeasurementOptions(
      this.measurementSettings,
      this.snapshot.clip,
      this.snapshot.calibration !== null
    );
  }

  /** The stored response matches the current revision, objects and settings. */
  get measurementsCurrent(): boolean {
    return (
      this.measurements !== null &&
      this.measurementsKey ===
        measurementRequestKey(
          this.snapshot.history.revision,
          this.measurementTrackIds,
          this.measurementOptions
        )
    );
  }

  /** Selected objects that still exist (the active object when none are chosen). */
  get trackingSelectionIds(): number[] {
    const valid = this.trackingSelection.filter((id) => this.snapshot.tracks.some((t) => t.id === id));
    return valid.length > 0 ? valid : [this.activeTrackId];
  }

  /** Last frame a run of this object may reach. */
  trackingEndFor(trackId: number): number {
    return resolvedEnd(this.trackingConfig, this.trackingOverrides[trackId], this.snapshot.clip);
  }

  /** Selected objects with a start mark on the current frame and room to continue. */
  get trackingTargets(): number[] {
    return this.trackingSelectionIds.filter((id) => {
      const track = this.snapshot.tracks.find((t) => t.id === id);
      return (
        seedInfo(track, this.currentFrame, this.snapshot.clip, this.trackingEndFor(id)).status ===
        "ready"
      );
    });
  }

  private initDefaultRuler(): void {
    const w = this.media.width;
    const h = this.media.height;
    const cal = this.snapshot.calibration;
    if (cal) {
      // Pick a clean ruler length (1m, 0.5m, 0.2m, 2m...) that spans ~35% of frame width
      const targetPx = w * 0.38;
      const rawMeters = targetPx / cal.pixels_per_meter;
      const niceLengths = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10];
      let bestLen = niceLengths[0]!;
      let bestDiff = Infinity;
      for (const len of niceLengths) {
        const diff = Math.abs(len - rawMeters);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestLen = len;
        }
      }
      const spanPx = Math.min(w * 0.72, bestLen * cal.pixels_per_meter);
      const cx = Math.min(Math.max(w * 0.5, spanPx / 2 + 16), w - spanPx / 2 - 16);
      const cy = Math.min(h * 0.85, h - 24);
      const a = { x: Math.max(8, cx - spanPx / 2), y: cy };
      const b = { x: Math.min(w - 8, cx + spanPx / 2), y: cy };
      this.ruler = {
        a,
        b,
        length_m: Number((flatSpan(a, b, cal.view) / cal.pixels_per_meter).toPrecision(4)),
      };
    } else {
      this.ruler = {
        a: { x: w * 0.25, y: h * 0.78 },
        b: { x: w * 0.65, y: h * 0.78 },
        length_m: 1,
      };
    }
  }

  /**
   * Request a decoded frame from the native macOS backend.
   * Immediately disables marking until the exact full frame is drawn.
   */
  async requestFrame(frame: number, size: "full" | "proxy"): Promise<void> {
    if (!this.snapshot.linked) return;
    const clamped = Math.max(0, Math.min(this.media.timestamps.length - 1, Math.round(frame)));
    this.currentFrame = clamped;

    if (this.playback) this.stopPlayback();
    const reqId = ++this.nextRequestCounter;
    this.latestRequestId = reqId;
    // Immediately invalidate displayed full-frame authorization until response arrives
    this.frameLoading = true;
    this.frameError = null;
    if (size === "proxy") {
      this.displayedSize = "proxy";
    }

    try {
      const buf = await getAdapter().invoke("lab_frame", {
        session: this.session,
        request: reqId,
        frame: clamped,
        size,
      });

      // Discard stale responses strictly
      if (reqId !== this.latestRequestId) return;

      const decoded = decodeFramePacket(buf, this.session, reqId);
      this.uploadFrameToOffscreen(decoded);

      this.displayedRequestId = reqId;
      this.displayedFrame = decoded.frame;
      this.displayedSize = size;
      this.frameLoading = false;
      this.frameVersion += 1;
    } catch (err) {
      if (reqId !== this.latestRequestId) return;
      const msg = typeof err === "string" ? err : String(err);
      if (msg === "superseded") return;
      this.frameLoading = false;
      this.displayedRequestId = null;
      this.displayedSize = null;
      this.frameError = humanizeBackendError(err);
    }
  }

  private uploadFrameToOffscreen(decoded: DecodedFrame): void {
    this.frameBuffer.frame = decoded;
    if (typeof document === "undefined") return;
    let canvas = this.frameBuffer.canvas;
    if (!canvas) {
      canvas = document.createElement("canvas");
      this.frameBuffer.canvas = canvas;
    }
    if (canvas.width !== decoded.width || canvas.height !== decoded.height) {
      canvas.width = decoded.width;
      canvas.height = decoded.height;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      // Create ImageData view without extra copy where possible
      const safeRgba = new Uint8ClampedArray(
        decoded.rgba.buffer as ArrayBuffer,
        decoded.rgba.byteOffset,
        decoded.rgba.byteLength
      );
      const imgData = new ImageData(safeRgba, decoded.width, decoded.height);
      ctx.putImageData(imgData, 0, 0);
    }
  }

  seekFrame(frame: number, mode: "full" | "scrub" = "full"): void {
    const clamped = Math.max(0, Math.min(this.media.timestamps.length - 1, Math.round(frame)));
    if (mode === "scrub" && clamped !== this.currentFrame) {
      this.tutorialActivity.scrubbedOrPlayed = true;
    }
    this.currentFrame = clamped;

    if (this.scrubSettleTimer) {
      clearTimeout(this.scrubSettleTimer);
      this.scrubSettleTimer = null;
    }

    if (!this.snapshot.linked) return;

    if (mode === "scrub") {
      void this.requestFrame(clamped, "proxy");
      this.scrubSettleTimer = setTimeout(() => {
        this.scrubSettleTimer = null;
        if (!this.playing && this.currentFrame === clamped) {
          void this.requestFrame(clamped, "full");
        }
      }, 110);
    } else {
      void this.requestFrame(clamped, "full");
    }
  }

  settleCurrentFrame(): void {
    if (this.scrubSettleTimer) {
      clearTimeout(this.scrubSettleTimer);
      this.scrubSettleTimer = null;
    }
    if (
      this.snapshot.linked &&
      (this.displayedSize !== "full" ||
        this.displayedFrame !== this.currentFrame ||
        this.displayedRequestId !== this.latestRequestId)
    ) {
      void this.requestFrame(this.currentFrame, "full");
    }
  }

  stepByStride(direction: 1 | -1): void {
    this.pause();
    this.tutorialActivity.steppedFrame = true;
    const { start, end, stride } = this.snapshot.clip;
    if (!clipIncludes(this.snapshot.clip, this.currentFrame)) {
      const snapped = nearestClipFrame(this.snapshot.clip, this.currentFrame);
      this.seekFrame(snapped, "full");
      return;
    }
    const next = this.currentFrame + direction * stride;
    if (next >= start && next <= end) {
      this.seekFrame(next, "full");
    }
  }

  jumpToClipEdge(edge: "start" | "end"): void {
    this.pause();
    const { start, end, stride } = this.snapshot.clip;
    const target =
      edge === "start" ? start : start + Math.floor((end - start) / stride) * stride;
    this.seekFrame(target, "full");
  }

  slowMotionClock() {
    // Rendered iPhone movies already contain the slowdown. A native high-rate
    // file instead needs its presentation intervals stretched for viewing.
    const presentation = this.iphoneTiming?.presentation ?? this.media.timestamps;
    const fileFps = estimateNativeFps(this.media) ?? 0;
    const stretch = !this.iphoneTiming && fileFps >= 100 ? fileFps / 30 : 1;
    return (frame: number) => {
      const t = presentation[frame]!;
      return (t.ticks / t.scale) * stretch;
    };
  }

  togglePlay(): void {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  play(): void {
    if (this.playing) return;
    this.tutorialActivity.scrubbedOrPlayed = true;
    const { start, end, stride } = this.snapshot.clip;
    const lastValid = start + Math.floor((end - start) / stride) * stride;
    const previous = this.currentFrame;
    if (previous >= lastValid || previous < start) {
      this.currentFrame = start;
    } else if (!clipIncludes(this.snapshot.clip, previous)) {
      this.currentFrame = nearestClipFrame(this.snapshot.clip, previous);
    }

    const adapter = getAdapter();
    if (this.snapshot.linked && adapter.startPlayback) {
      if (this.scrubSettleTimer) {
        clearTimeout(this.scrubSettleTimer);
        this.scrubSettleTimer = null;
      }
      try {
        this.playback = adapter.startPlayback(this.session, this.currentFrame, lastValid, stride);
      } catch (err) {
        this.notify("error", humanizeBackendError(err));
        this.settleCurrentFrame();
        return;
      }
      // Invalidate any seek already in flight. Preview pixels never authorize a mark.
      this.latestRequestId = ++this.nextRequestCounter;
      this.displayedRequestId = null;
      this.displayedSize = "proxy";
      this.frameLoading = false;
      this.frameError = null;
    } else if (this.snapshot.linked && previous !== this.currentFrame) {
      void this.requestFrame(this.currentFrame, "proxy");
    }

    this.playing = true;
    this.playLastTs = performance.now();
    this.playAccumulatorS = 0;

    const movieTime = this.slowMotionClock();
    let firstPicture = true;

    const tick = (now: number) => {
      if (!this.playing) return;
      const dtReal = Math.max(0, Math.min(0.1, (now - this.playLastTs) / 1000));
      this.playLastTs = now;
      const speed = this.playbackSpeed;
      this.playAccumulatorS += dtReal * (speed === "slow" ? 1 : speed);

      const clip = this.snapshot.clip;
      const time = speed === "slow" ? movieTime : (f: number) => frameTimeDisplay(f, clip, this.media);
      const currentTime = time(this.currentFrame);
      const elapsed = (frame: number) => time(frame) - currentTime;
      let target = this.currentFrame;
      // Slo-mo shows every selected picture, even after a late decode or
      // missed screen refresh. Numeric rates can still catch up to real time.
      const limit = this.playback && firstPicture ? target
        : speed === "slow" ? Math.min(clip.end, target + clip.stride) : clip.end;
      // Allow for rounding of Chrome's animation timestamps. Otherwise two
      // 16.65 ms ticks miss a 30 fps deadline and alternate long/short holds.
      const deadline = this.playAccumulatorS + (this.playback ? 0.001 : 0);
      while (target + clip.stride <= limit && elapsed(target + clip.stride) <= deadline) {
        target += clip.stride;
      }

      if (this.playback) {
        try {
          const drawn = this.playback.drawThrough(target);
          if (drawn) {
            this.playAccumulatorS -= elapsed(drawn.frame);
            if (firstPicture || (speed === "slow" && this.playAccumulatorS > 1 / 30)) {
              this.playAccumulatorS = 0;
            }
            firstPicture = false;
            this.currentFrame = drawn.frame;
            this.displayedFrame = drawn.frame;
            this.frameBuffer.frame = null;
            this.frameBuffer.canvas = drawn.canvas;
            this.frameVersion++;
          }
          // A slow decoder should slow the preview, never leave the playhead
          // running far ahead of the picture or cause a long burst on recovery.
          if (target > this.currentFrame) this.playAccumulatorS = Math.min(0.1, this.playAccumulatorS);
        } catch (err) {
          this.pause();
          this.notify("error", humanizeBackendError(err));
          return;
        }
      } else if (target !== this.currentFrame) {
        this.playAccumulatorS -= elapsed(target);
        this.currentFrame = target;
        if (this.snapshot.linked) {
          const useProxy = Math.max(this.media.width, this.media.height) > 960;
          void this.requestFrame(target, useProxy ? "proxy" : "full");
        }
      }
      if (this.currentFrame + clip.stride > clip.end) {
        this.pause();
        return;
      }
      this.playRafId = requestAnimationFrame(tick);
    };

    this.playRafId = requestAnimationFrame(tick);
  }

  private stopPlayback(): void {
    this.playing = false;
    this.playback?.close();
    this.playback = undefined;
    if (this.playRafId !== null) {
      cancelAnimationFrame(this.playRafId);
      this.playRafId = null;
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.stopPlayback();
    this.settleCurrentFrame();
  }

  /**
   * Serialized edit runner ensuring monotonic revision checks and clean error recovery.
   */
  async commitEdit(edit: Edit, display?: number | null): Promise<boolean> {
    return this.runEdit((version) =>
      getAdapter().invoke("lab_edit", { ...version, edit, display: display ?? null })
    );
  }

  private async runEdit(request: (version: Version) => Promise<Snapshot>): Promise<boolean> {
    let ok = false;
    const task = this.editQueue.then(async () => {
      try {
        this.applySnapshot(
          await request({ session: this.session, revision: this.snapshot.history.revision })
        );
        ok = true;
      } catch (err) {
        const raw = typeof err === "string" ? err : String(err);
        if (raw === "stale_revision") {
          try {
            const fresh = await getAdapter().invoke("lab_state", { session: this.session });
            this.applySnapshot(fresh);
          } catch {
            // Ignore secondary refresh errors
          }
          this.notify("warning", humanizeBackendError(raw));
        } else if (raw === "stale_frame" || raw === "frame_pending") {
          this.notify("warning", humanizeBackendError(raw));
          if (this.snapshot.linked) {
            void this.requestFrame(this.currentFrame, "full");
          }
        } else {
          this.notify("error", humanizeBackendError(err));
        }
      }
    });
    this.editQueue = task.catch(() => {});
    await task;
    return ok;
  }

  private applySnapshot(next: Snapshot): void {
    const clip = this.snapshot.clip;
    if (this.playback && (clip.start !== next.clip.start || clip.end !== next.clip.end ||
        clip.stride !== next.clip.stride || clip.capture_fps !== next.clip.capture_fps)) this.pause();
    this.snapshot = next;

    // Restore persisted ruler endpoints on open, edit, undo and redo
    if (next.ruler) {
      this.ruler = {
        a: { ...next.ruler.a },
        b: { ...next.ruler.b },
        length_m: next.ruler.length_m,
      };
    }
    if (next.calibration) {
      this.draftOriginPx = { ...next.calibration.origin_px };
      this.draftAngleRad = next.calibration.angle_rad;
    }

    // Warn once per distinct recovery checkpoint error
    const recErr = next.recovery_error ?? null;
    if (recErr && recErr !== this.lastRecoveryError) {
      this.lastRecoveryError = recErr;
      this.notify("warning", `Autosave recovery checkpoint failed (${recErr}). Save your project manually.`);
    } else if (!recErr) {
      this.lastRecoveryError = null;
    }

    // Ensure activeTrackId still exists
    if (!next.tracks.some((t) => t.id === this.activeTrackId)) {
      this.activeTrackId = next.tracks[0]?.id ?? 1;
    }
    this.selectedTrackIds = this.selectedTrackIds.filter((id) =>
      next.tracks.some((t) => t.id === id)
    );
    if (this.selectedTrackIds.length === 0 && next.tracks[0]) {
      this.selectedTrackIds = [next.tracks[0].id];
    }
    // Tracking choices follow deleted objects out
    const keptSelection = this.trackingSelection.filter((id) => next.tracks.some((t) => t.id === id));
    if (keptSelection.length !== this.trackingSelection.length || keptSelection.length === 0) {
      this.trackingSelection = keptSelection.length > 0 ? keptSelection : [this.activeTrackId];
    }
    if (Object.keys(this.trackingOverrides).some((id) => !next.tracks.some((t) => t.id === Number(id)))) {
      this.trackingOverrides = Object.fromEntries(
        Object.entries(this.trackingOverrides).filter(([id]) => next.tracks.some((t) => t.id === Number(id)))
      );
    }

    void this.refreshAnalysis();
  }

  async placeMark(pixel: Point, advanceIfEnabled: boolean): Promise<boolean> {
    if (!this.canMarkCurrentFrame || this.displayedRequestId === null) {
      if (!this.snapshot.linked) {
        this.notify(
          "warning",
          this.isExample
            ? "The example has no video to mark. Use Link video… or open a video."
            : "Relink the source video before placing marks."
        );
      } else if (!this.currentFrameInClip) {
        this.notify("warning", "This frame is outside the selected clip or stride.");
      } else {
        this.notify("warning", "Waiting for exact full-resolution frame before marking.");
      }
      return false;
    }

    const frame = this.currentFrame;
    const display = this.displayedRequestId;
    const ok = await this.commitEdit(
      {
        type: "place",
        track: this.activeTrackId,
        frame,
        pixel,
      },
      display
    );

    if (ok && advanceIfEnabled && prefs.autoAdvance) {
      const next = frame + this.snapshot.clip.stride;
      if (next <= this.snapshot.clip.end) {
        this.seekFrame(next, "full");
      }
    }
    return ok;
  }

  async eraseMark(frame: number, trackId = this.activeTrackId): Promise<boolean> {
    return this.commitEdit({ type: "erase", track: trackId, frame });
  }

  async clearTrackMarks(trackId = this.activeTrackId): Promise<boolean> {
    return this.commitEdit({ type: "clear", track: trackId });
  }

  async applyRulerCalibration(a: Point, b: Point, lengthM: number): Promise<boolean> {
    this.ruler = { a, b, length_m: lengthM };
    const existing = this.snapshot.calibration;
    const origin_px = existing?.origin_px ?? this.draftOriginPx;
    const angle_rad = existing?.angle_rad ?? this.draftAngleRad;

    if (this.canCalibrateOnFrame && this.displayedRequestId !== null) {
      return this.commitEdit(
        {
          type: "calibrate",
          a,
          b,
          length_m: lengthM,
          origin_px,
          angle_rad,
        },
        this.displayedRequestId
      );
    }

    // Offline numerical update when video is not linked
    const spanPx = flatSpan(a, b, existing?.view);
    if (spanPx <= 0 || lengthM <= 0 || !Number.isFinite(lengthM)) {
      this.notify("error", "Enter a positive ruler length and non-zero span.");
      return false;
    }
    return this.commitEdit({
      type: "set_calibration",
      calibration: {
        origin_px,
        angle_rad,
        pixels_per_meter: spanPx / lengthM,
      },
    });
  }

  /** Trace the real edge under a drawn line. It should be straight, so its bend shows the lens. */
  async addStraightEdge(a: Point, b: Point): Promise<boolean> {
    const display = this.displayedRequestId;
    if (!this.canCalibrateOnFrame || display === null) return false;
    const line = { frame: this.currentFrame, a, b };
    return this.runEdit((version) => getAdapter().invoke("lab_straighten", { ...version, display, line }));
  }

  /** The same real length at another place. How its size changes shows the camera's angle. */
  async addSameLength(a: Point, b: Point): Promise<boolean> {
    if (!this.canCalibrateOnFrame) return false;
    return this.commitEdit({ type: "add_length", frame: this.currentFrame, a, b }, this.displayedRequestId);
  }

  async updateAxes(originPx: Point, angleRad: number): Promise<boolean> {
    this.tutorialActivity.adjustedAxes = true;
    this.draftOriginPx = originPx;
    this.draftAngleRad = angleRad;
    const existing = this.snapshot.calibration;
    if (!existing) {
      this.notify("info", "Origin & axes positioned — set a ruler scale in Calibrate to activate meters.");
      return true;
    }
    return this.updateCalibrationNumerical({
      ...existing,
      origin_px: originPx,
      angle_rad: angleRad,
    });
  }

  async updateCalibrationNumerical(cal: Calibration | null): Promise<boolean> {
    const ok = await this.commitEdit({ type: "set_calibration", calibration: cal });
    if (ok && cal) {
      this.draftOriginPx = cal.origin_px;
      this.draftAngleRad = cal.angle_rad;
      // Keep visual ruler length synchronized with new pixels_per_meter
      const spanPx = flatSpan(this.ruler.a, this.ruler.b, this.snapshot.calibration?.view);
      if (spanPx > 1) {
        this.ruler = {
          ...this.ruler,
          length_m: Number((spanPx / cal.pixels_per_meter).toPrecision(4)),
        };
      }
    }
    return ok;
  }

  async updateClip(clip: Clip): Promise<boolean> {
    const ok = await this.commitEdit({ type: "set_clip", clip });
    if (ok) {
      if (!clipIncludes(clip, this.currentFrame)) {
        this.seekFrame(nearestClipFrame(clip, this.currentFrame), "full");
      }
    }
    return ok;
  }

  async addTrack(name: string, massKg: number | null): Promise<boolean> {
    const maxId = this.snapshot.tracks.reduce((acc, t) => Math.max(acc, t.id), 0);
    const id = maxId + 1;
    const ok = await this.commitEdit({ type: "add_track", id, name, mass_kg: massKg });
    if (ok) {
      if (this.trackingSelection.length <= 1) this.trackingSelection = [id];
      this.activeTrackId = id;
      if (!this.selectedTrackIds.includes(id)) {
        this.selectedTrackIds = [...this.selectedTrackIds, id];
      }
      // The refresh inside the edit ran for the previous objects
      void this.refreshAnalysis();
    }
    return ok;
  }

  async updateTrack(id: number, name: string, massKg: number | null): Promise<boolean> {
    return this.commitEdit({ type: "set_track", id, name, mass_kg: massKg });
  }

  async deleteTrack(id: number): Promise<boolean> {
    return this.commitEdit({ type: "delete_track", id });
  }

  async undo(): Promise<boolean> {
    if (!this.snapshot.history.can_undo) return false;
    const ok = await this.commitEdit({ type: "undo" });
    if (ok) this.tutorialActivity.usedUndoOrRedo = true;
    return ok;
  }

  async redo(): Promise<boolean> {
    if (!this.snapshot.history.can_redo) return false;
    const ok = await this.commitEdit({ type: "redo" });
    if (ok) this.tutorialActivity.usedUndoOrRedo = true;
    return ok;
  }

  /**
   * Track one object forward from the current frame with `lab_track` (the original
   * single-object workflow). Defaults to the active object.
   */
  async runAutoTrack(trackId: number = this.activeTrackId): Promise<boolean> {
    if (this.trackingActive) return false;
    await this.editQueue;
    if (!this.canMarkCurrentFrame || this.displayedRequestId === null) {
      this.notify(
        "warning",
        "Display a full-resolution frame inside the clip with a starting mark before tracking."
      );
      return false;
    }

    const track = this.snapshot.tracks.find((t) => t.id === trackId);
    if (!track || !track.marks.some((m) => m.frame === this.currentFrame)) {
      this.notify("warning", "Place a starting mark on the current frame first.");
      return false;
    }

    const startFrame = this.currentFrame;
    const [options] = buildTrackingOptions(
      [trackId],
      startFrame,
      this.trackingConfig,
      this.trackingOverrides,
      this.snapshot.clip
    );
    if (!options || options.end <= startFrame) {
      this.notify("warning", "Tracking end frame must be after the current frame.");
      return false;
    }

    const display = this.displayedRequestId;
    this.trackingActive = true;
    this.trackingRunIds = [trackId];
    this.lastTrackingBatch = null;

    try {
      const tracked = await getAdapter().invoke("lab_track", {
        session: this.session,
        revision: this.snapshot.history.revision,
        display,
        options,
      });

      this.trackingActive = false;
      this.trackingRunIds = [];
      this.applySnapshot(tracked.state);
      const run: BatchRun = {
        track: trackId,
        accepted: tracked.run.accepted,
        stop: tracked.run.stop,
        ...(tracked.run.reacquired ? { reacquired: tracked.run.reacquired } : {}),
      };
      this.lastTrackingBatch = {
        id: ++this.trackingRunCounter,
        startFrame,
        tracks: [trackId],
        runs: [run],
        batch: false,
        revision: tracked.state.history.revision,
      };

      const stop = tracked.run.stop;
      if (stop.reason === "complete") {
        this.notify("success", `Auto-tracked ${tracked.run.accepted} frames.`);
        // Jump to last accepted frame so student can review immediately
        const marks = tracked.state.tracks.find((t) => t.id === trackId)?.marks ?? [];
        const lastNew = marks.filter((m) => m.frame <= options.end).at(-1);
        if (lastNew) {
          this.setActiveTrack(trackId);
          this.seekFrame(lastNew.frame, "full");
        }
      } else if (stop.reason === "lost") {
        this.notify(
          "warning",
          `Tracked ${tracked.run.accepted} frames; paused at frame ${stop.frame} (score ${(stop.score * 100).toFixed(0)}%). Mark manually to resume.`
        );
        // A click on the video marks the active object: make it the one that stopped
        this.setActiveTrack(trackId);
        this.seekFrame(stop.frame, "full");
      } else if (stop.reason === "existing") {
        this.notify(
          "info",
          `Tracked ${tracked.run.accepted} frames; stopped before existing mark at frame ${stop.frame}.`
        );
        this.setActiveTrack(trackId);
        this.seekFrame(stop.frame, "full");
      } else if (stop.reason === "cancelled") {
        this.notify("info", "Assisted tracking cancelled. No points were added.");
      }
      return tracked.run.accepted > 0;
    } catch (err) {
      this.trackingActive = false;
      this.trackingRunIds = [];
      this.handleTrackingError(err);
      return false;
    }
  }

  /**
   * Track several objects from the current frame in one `lab_track_many` call (one
   * video pass, one undo step). Every object needs a mark on this frame.
   */
  async runAutoTrackMany(trackIds: readonly number[]): Promise<boolean> {
    if (this.trackingActive) return false;
    const ids = [...new Set(trackIds)].filter((id) => this.snapshot.tracks.some((t) => t.id === id));
    if (ids.length === 0) return false;
    if (ids.length > MAX_BATCH_TRACKS) {
      this.notify("warning", `Track at most ${MAX_BATCH_TRACKS} objects at once.`);
      return false;
    }
    await this.editQueue;
    if (!this.canMarkCurrentFrame || this.displayedRequestId === null) {
      this.notify(
        "warning",
        "Display a full-resolution frame inside the clip with starting marks before tracking."
      );
      return false;
    }

    const startFrame = this.currentFrame;
    const clip = this.snapshot.clip;
    const nameOf = (id: number) => this.snapshot.tracks.find((t) => t.id === id)?.name ?? `Object ${id}`;
    const notReady = ids.filter((id) => {
      const track = this.snapshot.tracks.find((t) => t.id === id);
      return seedInfo(track, startFrame, clip, this.trackingEndFor(id)).status !== "ready";
    });
    if (notReady.length > 0) {
      this.notify(
        "warning",
        `${notReady.map(nameOf).join(", ")} ${notReady.length === 1 ? "needs" : "need"} a starting mark on frame ${startFrame} (and a later end frame).`
      );
      return false;
    }

    const options = buildTrackingOptions(ids, startFrame, this.trackingConfig, this.trackingOverrides, clip);
    const display = this.displayedRequestId;
    this.trackingActive = true;
    this.trackingRunIds = ids;
    this.lastTrackingBatch = null;

    try {
      const batch = await getAdapter().invoke("lab_track_many", {
        session: this.session,
        revision: this.snapshot.history.revision,
        display,
        options,
      });

      this.trackingActive = false;
      this.trackingRunIds = [];
      // The whole run is one state and one undo step: apply it once.
      this.applySnapshot(batch.state);
      this.lastTrackingBatch = {
        id: ++this.trackingRunCounter,
        startFrame,
        tracks: ids,
        runs: batch.runs,
        batch: true,
        revision: batch.state.history.revision,
      };

      const added = totalAccepted(batch.runs);
      if (wasCancelled(batch.runs)) {
        this.notify("info", "Tracking cancelled. No points were added.");
        return false;
      }
      // A cancelled pass, or one that added nothing, does not count as running one
      if (added > 0) this.tutorialActivity.ranMultiTrack = true;
      const issues = batch.runs.filter((r) => r.stop.reason === "lost" || r.stop.reason === "conflict").length;
      if (issues > 0) {
        this.notify(
          "warning",
          `Added ${added} points for ${ids.length} objects. ${issues} ${issues === 1 ? "needs" : "need"} review.`
        );
      } else if (added === 0) {
        // Nothing changed, so there is no undo step for this run
        this.notify("info", "No points added. Each object stopped at an existing mark.");
      } else {
        this.notify("success", `Added ${added} points for ${ids.length} objects. ⌘Z undoes the whole run.`);
      }

      const review = firstReviewFrame(batch.runs);
      if (review !== null) {
        // A click on the video marks the active object: make it the one to correct
        const owner = batch.runs.find(
          (r) => (r.stop.reason === "lost" || r.stop.reason === "conflict") && r.stop.frame === review
        );
        if (owner) this.setActiveTrack(owner.track);
        this.seekFrame(review, "full");
      } else if (added > 0) {
        // Show the furthest frame reached so the student can check the result
        let furthest = startFrame;
        for (const run of batch.runs) {
          if (run.accepted === 0) continue;
          const end = this.trackingEndFor(run.track);
          const marks = batch.state.tracks.find((t) => t.id === run.track)?.marks ?? [];
          const last = marks.filter((m) => m.frame > startFrame && m.frame <= end).at(-1);
          if (last && last.frame > furthest) furthest = last.frame;
        }
        if (furthest !== startFrame) this.seekFrame(furthest, "full");
      }
      return added > 0;
    } catch (err) {
      this.trackingActive = false;
      this.trackingRunIds = [];
      this.handleTrackingError(err);
      return false;
    }
  }

  /** Track the selected objects that can start here: one object, or one batch call for several. */
  async runTracking(): Promise<boolean> {
    const targets = this.trackingTargets;
    if (targets.length === 0) {
      const clip = this.snapshot.clip;
      const noRoom = this.trackingSelectionIds.every((id) => {
        const track = this.snapshot.tracks.find((t) => t.id === id);
        return seedInfo(track, this.currentFrame, clip, this.trackingEndFor(id)).status === "no-room";
      });
      this.notify(
        "warning",
        !this.currentFrameInClip
          ? "This frame is outside the selected clip or stride."
          : noRoom
            ? "No frames left to track before the end frame."
            : "Place a starting mark on the current frame first."
      );
      return false;
    }
    return targets.length === 1 ? this.runAutoTrack(targets[0]) : this.runAutoTrackMany(targets);
  }

  private handleTrackingError(err: unknown): void {
    const raw = typeof err === "string" ? err : String(err);
    if (raw === "stale_revision") {
      void getAdapter()
        .invoke("lab_state", { session: this.session })
        .then((fresh) => this.applySnapshot(fresh))
        .catch(() => {});
      this.notify("warning", humanizeBackendError(raw));
    } else if (raw === "stale_frame" || raw === "frame_pending") {
      this.notify("warning", "The frame changed before tracking started. Nothing was added.");
      if (this.snapshot.linked) void this.requestFrame(this.currentFrame, "full");
    } else {
      this.notify("error", humanizeBackendError(err));
    }
  }

  /**
   * Follow the background, in one box or the whole picture. Replaces any earlier
   * correction. "retry" means another area is worth trying.
   */
  async correctShake(region: CameraRegion | null): Promise<"done" | "retry" | "stopped"> {
    if (this.trackingActive || this.stabilizing) return "stopped";
    await this.editQueue;
    if (!this.canCalibrateOnFrame || this.displayedRequestId === null) return "stopped";
    this.stabilizing = true;
    try {
      const next = await getAdapter().invoke("lab_stabilize", {
        session: this.session, revision: this.snapshot.history.revision,
        display: this.displayedRequestId, options: { reference: this.currentFrame, region }
      });
      if (!next) return "stopped";
      this.applySnapshot(next);
      const warning = shakeWarning(next.camera_steady ?? 1, region, next.tracks);
      this.notify(warning ? "warning" : "success", warning ?? "Camera shake corrected in the measurements.");
      return warning ? "retry" : "done";
    } catch (err) {
      if (err === "stale_frame") {
        this.notify("info", "Camera scan cancelled.");
        return "stopped";
      }
      this.notify("error", humanizeBackendError(err));
      return "retry";
    } finally {
      this.stabilizing = false;
    }
  }

  cancelAutoTrack(): void {
    if (!this.trackingActive) return;
    // Per HANDOFF.md: requesting another frame cancels the running search cleanly
    void this.requestFrame(this.currentFrame, "full");
  }

  setTrackingSelected(trackId: number, selected: boolean): void {
    const current = this.trackingSelectionIds;
    if (selected) {
      if (!current.includes(trackId)) this.trackingSelection = [...current, trackId];
    } else {
      this.trackingSelection = current.filter((id) => id !== trackId);
    }
  }

  /** Replace some of the shared values for one object; null clears every override. */
  setTrackingOverride(trackId: number, patch: TrackingOverride | null): void {
    const next = { ...this.trackingOverrides };
    if (patch === null) {
      delete next[trackId];
    } else {
      const merged: TrackingOverride = { ...next[trackId], ...patch };
      for (const key of Object.keys(merged) as (keyof TrackingOverride)[]) {
        if (merged[key] === undefined) delete merged[key];
      }
      if (Object.keys(merged).length === 0) delete next[trackId];
      else next[trackId] = merged;
    }
    this.trackingOverrides = next;
  }

  /** Jump to a frame a run stopped on, with that object active so a click re-marks it. */
  reviewTrackingStop(trackId: number, frame: number): void {
    this.tutorialActivity.reviewedTrackingIssue = true;
    this.pause();
    if (this.snapshot.tracks.some((t) => t.id === trackId)) this.setActiveTrack(trackId);
    this.seekFrame(frame, "full");
  }

  dismissTrackingResult(): void {
    this.lastTrackingBatch = null;
  }

  // -------------------------------------------------------------------------
  // Measurement noise and uncertainty
  // -------------------------------------------------------------------------

  setMeasurementView(view: MeasurementView): void {
    if (this.measurementView === view) return;
    this.measurementView = view;
    if (view !== "raw") this.tutorialActivity.usedSmoothing = true;
    void this.refreshMeasurements();
  }

  setShowUncertainty(show: boolean): void {
    this.showUncertainty = show;
    if (show) this.tutorialActivity.toggledUncertainty = true;
    void this.refreshMeasurements();
  }

  setShowImpactMarkers(show: boolean): void {
    this.showImpactMarkers = show;
    void this.refreshMeasurements();
  }

  /** Settings change while a control is being adjusted: recalculate after a short pause. */
  updateMeasurementSettings(patch: Partial<MeasurementSettings>, immediate = false): void {
    this.measurementSettings = { ...this.measurementSettings, ...patch };
    this.scheduleMeasurements(immediate ? 0 : MEASUREMENT_DEBOUNCE_MS);
  }

  resetMeasurementSettings(): void {
    this.measurementSettings = defaultMeasurementSettings();
    this.scheduleMeasurements(0);
  }

  /** Start a new segment at `frame` (an included frame after the clip start). */
  addMeasurementBreak(frame: number): boolean {
    const clip = this.snapshot.clip;
    if (!(frame > clip.start) || !clipIncludes(clip, frame)) {
      this.notify("warning", "A segment break must be a frame inside the clip, after its first frame.");
      return false;
    }
    if (this.measurementSettings.breaks.includes(frame)) return true;
    this.updateMeasurementSettings(
      { breaks: validBreaks([...this.measurementSettings.breaks, frame], clip) },
      true
    );
    return true;
  }

  removeMeasurementBreak(frame: number): void {
    this.updateMeasurementSettings(
      { breaks: this.measurementSettings.breaks.filter((f) => f !== frame) },
      true
    );
  }

  private scheduleMeasurements(delayMs: number): void {
    if (this.measureTimer) clearTimeout(this.measureTimer);
    // Any response for the previous settings is now stale
    this.measureSeq += 1;
    if (!this.measurementsWanted) {
      this.measureTimer = null;
      return;
    }
    this.measurementsLoading = true;
    this.measureTimer = setTimeout(() => {
      this.measureTimer = null;
      void this.refreshMeasurements();
    }, delayMs);
  }

  /**
   * Fetch the measurement view for the objects on screen. Skips duplicate requests and
   * ignores responses for an older revision, object set or settings.
   */
  async refreshMeasurements(force = false): Promise<void> {
    if (this.measureTimer) {
      clearTimeout(this.measureTimer);
      this.measureTimer = null;
    }
    if (!this.measurementsWanted) {
      // Any response still on its way is no longer needed
      this.measureSeq += 1;
      this.measurementsLoading = false;
      return;
    }
    const tracks = this.measurementTrackIds;
    if (tracks.length === 0) {
      this.measureSeq += 1;
      this.measurements = null;
      this.measurementsKey = null;
      this.measurementsLoading = false;
      return;
    }
    const revision = this.snapshot.history.revision;
    const options = this.measurementOptions;
    const key = measurementRequestKey(revision, tracks, options);
    if (!force) {
      // The same request is already running and its answer will be current: wait for it
      const pending = this.measurePending;
      if (pending && pending.key === key && pending.seq === this.measureSeq) {
        this.measurementsLoading = true;
        return pending.done;
      }
      if (key === this.measurementsKey && this.measurements) {
        this.measureSeq += 1;
        this.measurementsLoading = false;
        return;
      }
    }

    const seq = ++this.measureSeq;
    this.measurementsLoading = true;
    // Recorded before the call so a synchronous failure cannot leave a stale entry behind
    const pending = { key, seq, done: Promise.resolve() };
    this.measurePending = pending;
    pending.done = this.fetchMeasurements(seq, revision, tracks, options, key);
    return pending.done;
  }

  private async fetchMeasurements(
    seq: number,
    revision: number,
    tracks: number[],
    options: MeasurementOptions,
    key: string
  ): Promise<void> {
    try {
      const result = await getAdapter().invoke("lab_query", {
        session: this.session,
        revision,
        tracks,
        query: { type: "measurements", ...options },
      });
      if (seq !== this.measureSeq || revision !== this.snapshot.history.revision) return;
      this.measurements = result;
      this.measurementsKey = key;
      this.measurementsError = null;
    } catch (err) {
      if (seq !== this.measureSeq || revision !== this.snapshot.history.revision) return;
      this.measurements = null;
      this.measurementsKey = null;
      this.measurementsError = humanizeBackendError(err);
    } finally {
      if (seq === this.measureSeq) this.measurementsLoading = false;
      if (this.measurePending?.seq === seq) this.measurePending = null;
    }
  }

  async relinkVideo(): Promise<boolean> {
    try {
      const next = await getAdapter().invoke("lab_relink", {
        session: this.session,
        revision: this.snapshot.history.revision,
      });
      if (!next) return false;
      this.displayedRequestId = null;
      this.displayedFrame = null;
      this.displayedSize = null;
      this.applySnapshot(next);
      this.notify("success", "Source video relinked.");
      void this.requestFrame(this.currentFrame, "full");
      return true;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      return false;
    }
  }

  async save(saveAs: boolean): Promise<boolean> {
    try {
      const next = await getAdapter().invoke("lab_save", {
        session: this.session,
        revision: this.snapshot.history.revision,
        saveAs,
      });
      if (!next) return false;
      this.applySnapshot(next);
      this.notify("success", `Saved ${next.filename ?? "experiment"}.`);
      return true;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      return false;
    }
  }

  /**
   * Export CSV through the native save dialog. `withUncertainty` writes the measurement
   * view (raw and smoothed derivatives with one-sigma estimates) using the current
   * smoothing settings; otherwise the original measurements are written.
   */
  async exportCsv(withUncertainty = false): Promise<boolean> {
    try {
      const version = { session: this.session, revision: this.snapshot.history.revision };
      const saved = withUncertainty
        ? await getAdapter().invoke("lab_export", {
            ...version,
            tracks: this.measurementExportTrackIds,
            measurements: this.measurementOptions,
          })
        : await getAdapter().invoke("lab_export", { ...version, tracks: this.activeQueryTrackIds });
      if (saved) {
        this.tutorialActivity.exportedOrCopied = true;
        this.notify(
          "success",
          withUncertainty
            ? "Exported measurements with smoothing and uncertainty to CSV."
            : "Exported measurements to CSV."
        );
      }
      return saved;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      return false;
    }
  }

  async exportGraphImage(
    format: "png" | "svg",
    suggestedName: string,
    bytes: Uint8Array
  ): Promise<boolean> {
    try {
      const saved = await getAdapter().invoke("lab_export_image", {
        session: this.session,
        revision: this.snapshot.history.revision,
        format,
        suggestedName,
        bytes: Array.from(bytes),
      });
      if (saved) {
        this.tutorialActivity.exportedOrCopied = true;
        this.notify(
          "success",
          format === "svg" ? "Saved vector graph SVG." : `Saved graph PNG (${pngDimensions(bytes)}).`
        );
      }
      return saved;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      return false;
    }
  }

  async copyCsvToClipboard(): Promise<void> {
    try {
      const csv = await getAdapter().invoke("lab_query", {
        session: this.session,
        revision: this.snapshot.history.revision,
        tracks: this.activeQueryTrackIds,
        query: { type: "csv" },
      });
      await navigator.clipboard.writeText(csv);
      this.tutorialActivity.exportedOrCopied = true;
      this.notify("success", "Copied CSV table to clipboard.");
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
    }
  }

  setPrimaryQuantity(q: QuantityId): void {
    this.primaryQuantity = q;
    const def = QUANTITY_MAP[q];
    if (def.fitTarget) {
      this.fitConfig = { ...this.fitConfig, target: def.fitTarget };
    }
    void this.refreshFitAndInterval();
  }

  setAnalysisScope(scope: AnalysisScope): void {
    this.analysisScope = scope;
    void this.refreshAnalysis();
  }

  setActiveTrack(id: number): void {
    if (this.activeTrackId === id) return;
    const followsActive =
      this.trackingSelection.length <= 1 ||
      (this.trackingSelection.length === 1 && this.trackingSelection[0] === this.activeTrackId);
    this.activeTrackId = id;
    // The single-object workflow tracks whichever object is active
    if (followsActive) this.trackingSelection = [id];
    void this.refreshAnalysis();
  }

  toggleSelectedTrack(id: number): void {
    if (this.selectedTrackIds.includes(id)) {
      if (this.selectedTrackIds.length <= 1) return;
      this.selectedTrackIds = this.selectedTrackIds.filter((x) => x !== id);
    } else {
      this.selectedTrackIds = [...this.selectedTrackIds, id];
    }
    void this.refreshAnalysis();
  }

  setFitConfig(patch: Partial<FitConfig>): void {
    this.fitConfig = { ...this.fitConfig, ...patch };
    void this.refreshFitAndInterval();
  }

  setSelectionRange(first: number, last: number): void {
    const lo = Math.min(first, last);
    const hi = Math.max(first, last);
    this.fitConfig = { ...this.fitConfig, first: lo, last: hi };
    this.intervalRange = { first: lo, last: hi };
    void this.refreshFitAndInterval();
  }

  resetRangeToAllMarks(): void {
    const samples = this.primarySeries?.samples.filter((s) => s.position_m !== null) ?? [];
    if (samples.length >= 2) {
      const first = samples[0]!.frame;
      const last = samples[samples.length - 1]!.frame;
      this.setSelectionRange(first, last);
    } else {
      this.fitConfig = { ...this.fitConfig, first: null, last: null };
      this.intervalRange = null;
      void this.refreshFitAndInterval();
    }
  }

  async refreshAnalysis(): Promise<void> {
    const seq = ++this.queryCounter;
    const revision = this.snapshot.history.revision;

    // The measurement view also works without a scale (in pixels), so it runs first
    void this.refreshMeasurements();

    if (!this.snapshot.calibration) {
      this.primarySeries = null;
      this.trackSeries = {};
      this.analysisError = null;
      this.curveFitResult = null;
      this.autoFits = [];
      this.fitError = null;
      this.intervalResult = null;
      this.intervalError = null;
      return;
    }

    const adapter = getAdapter();

    // Fetch individual series for all tracks (needed for overlays, vectors, compare mode)
    const individualEntries = await Promise.all(
      this.snapshot.tracks.map(async (t) => {
        try {
          const series = await adapter.invoke("lab_query", {
            session: this.session,
            revision,
            tracks: [t.id],
            query: { type: "series" },
          });
          return [t.id, series] as const;
        } catch {
          return null;
        }
      })
    );

    if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;

    const nextMap: Record<number, Mechanics> = {};
    for (const entry of individualEntries) {
      if (entry) nextMap[entry[0]] = entry[1];
    }
    this.trackSeries = nextMap;

    // Fetch primary series (either active single track or combined multi-track system)
    const primaryTracks = this.activeQueryTrackIds;
    if (primaryTracks.length === 1) {
      this.primarySeries = nextMap[primaryTracks[0]!] ?? null;
      this.analysisError = null;
    } else {
      try {
        const sys = await adapter.invoke("lab_query", {
          session: this.session,
          revision,
          tracks: primaryTracks,
          query: { type: "series" },
        });
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.primarySeries = sys;
        this.analysisError = null;
      } catch (err) {
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.primarySeries = null;
        this.analysisError = humanizeBackendError(err);
      }
    }

    await this.refreshFitAndInterval(seq, revision);
  }

  /** Fit every object on the graph, each over its own marks. One bad object never hides the rest. */
  private async refreshAutoFits(seq: number, revision: number): Promise<void> {
    const name = (id: number) =>
      this.snapshot.tracks.find((t) => t.id === id)?.name ?? `Object ${id}`;
    const objects =
      this.analysisScope === "system"
        ? [{ key: "system", label: "System", tracks: this.activeQueryTrackIds }]
        : (this.analysisScope === "compare" ? this.selectedTrackIds : [this.activeTrackId])
            .filter((id) => this.snapshot.tracks.some((t) => t.id === id))
            .map((id) => ({ key: String(id), label: name(id), tracks: [id] }));
    const { target, first, last } = this.fitConfig;
    let error: string | null = null;
    const fits = await Promise.all(
      objects.map(async ({ key, label, tracks }) => {
        try {
          const fit = await getAdapter().invoke("lab_query", {
            session: this.session,
            revision,
            tracks,
            query: {
              type: "auto_fit",
              target,
              first: first ?? this.snapshot.clip.start,
              last: last ?? this.snapshot.clip.end,
            },
          });
          return { key, label, fit };
        } catch (err) {
          error ??= humanizeBackendError(err);
          return null;
        }
      })
    );
    if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
    this.autoFits = fits.filter((f) => f !== null);
    this.curveFitResult = null;
    this.fitError = this.autoFits.length === 0 ? error : null;
  }

  async refreshFitAndInterval(existingSeq?: number, existingRev?: number): Promise<void> {
    const seq = existingSeq ?? ++this.queryCounter;
    const revision = existingRev ?? this.snapshot.history.revision;

    if (!this.snapshot.calibration || !this.primarySeries) {
      this.curveFitResult = null;
      this.autoFits = [];
      this.fitError = null;
      this.intervalResult = null;
      this.intervalError = null;
      return;
    }

    const markedSamples = this.primarySeries.samples.filter((s) => s.position_m !== null);
    const defaultFirst = markedSamples[0]?.frame ?? this.snapshot.clip.start;
    const defaultLast =
      markedSamples[markedSamples.length - 1]?.frame ?? this.snapshot.clip.end;

    const fitFirst = this.fitConfig.first ?? defaultFirst;
    const fitLast = this.fitConfig.last ?? defaultLast;
    const tracks = this.activeQueryTrackIds;
    const adapter = getAdapter();

    // Generalized curve fit query (position, velocity, angle, omega; Linear, Quadratic, Sinusoidal)
    const model = this.fitConfig.model;
    if (this.fitConfig.enabled && model === "Auto") {
      await this.refreshAutoFits(seq, revision);
      if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
    } else if (this.fitConfig.enabled && model !== "Auto" && fitFirst <= fitLast) {
      try {
        const request: CurveRequest =
          model === "Sinusoidal"
            ? {
                target: this.fitConfig.target,
                model: "Sinusoidal",
                first: fitFirst,
                last: fitLast,
                ...(this.fitConfig.minHz !== null ? { min_hz: this.fitConfig.minHz } : {}),
                ...(this.fitConfig.maxHz !== null ? { max_hz: this.fitConfig.maxHz } : {}),
              }
            : {
                target: this.fitConfig.target,
                model,
                first: fitFirst,
                last: fitLast,
              };
        const fit = await adapter.invoke("lab_query", {
          session: this.session,
          revision,
          tracks,
          query: {
            type: "curve_fit",
            ...request,
          },
        });
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.curveFitResult = fit;
        this.autoFits = [];
        this.fitError = null;
      } catch (err) {
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.curveFitResult = null;
        this.autoFits = [];
        this.fitError = humanizeBackendError(err);
      }
    } else {
      this.curveFitResult = null;
      this.autoFits = [];
      this.fitError = null;
    }

    // Interval physics query: narrow to velocity-bearing endpoints inside the chosen range
    // (velocity requires 3 adjacent marks, so arc endpoints lack velocity while inner frames have it)
    const rangeStart = this.intervalRange?.first ?? defaultFirst;
    const rangeEnd = this.intervalRange?.last ?? defaultLast;
    const velInside = this.primarySeries.samples.filter(
      (s) => s.frame >= rangeStart && s.frame <= rangeEnd && s.velocity_m_s !== null
    );
    const intFirst = velInside[0]?.frame;
    const intLast = velInside[velInside.length - 1]?.frame;

    if (intFirst !== undefined && intLast !== undefined && intFirst < intLast) {
      this.effectiveIntervalRange = { first: intFirst, last: intLast };
      try {
        const interval = await adapter.invoke("lab_query", {
          session: this.session,
          revision,
          tracks,
          query: {
            type: "interval",
            first: intFirst,
            last: intLast,
          },
        });
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.intervalResult = interval;
        this.intervalError = null;
      } catch (err) {
        if (seq !== this.queryCounter || revision !== this.snapshot.history.revision) return;
        this.intervalResult = null;
        this.intervalError = humanizeBackendError(err);
      }
    } else {
      this.effectiveIntervalRange = null;
      this.intervalResult = null;
      this.intervalError =
        markedSamples.length >= 2
          ? "Interval analysis needs at least 2 consecutive frames with defined velocities (4+ consecutive marks)."
          : null;
    }
  }

  dispose(): void {
    this.stopPlayback();
    if (this.measureTimer) {
      clearTimeout(this.measureTimer);
      this.measureTimer = null;
    }
    if (this.scrubSettleTimer) {
      clearTimeout(this.scrubSettleTimer);
      this.scrubSettleTimer = null;
    }
    this.frameBuffer.frame = null;
    this.frameBuffer.canvas = null;
  }
}

export interface PendingClosePrompt {
  title: string;
  message: string;
  resolve: (choice: "save" | "discard" | "cancel") => void;
}

class WorkspaceStore {
  sessions = $state<LabSession[]>([]);
  activeSessionId = $state<number | null>(null);
  recoveries = $state<RecoveryEntry[]>([]);
  toasts = $state<ToastMessage[]>([]);
  statusAnnouncement = $state<string>("");
  closePrompt = $state<PendingClosePrompt | null>(null);
  opening = $state<boolean>(false);

  private toastCounter = 0;

  active = $derived(this.sessions.find((s) => s.session === this.activeSessionId) ?? null);

  get isDesktop(): boolean {
    return getAdapter().isDesktop;
  }

  async loadRecoveries(): Promise<void> {
    if (!this.isDesktop && import.meta.env.MODE !== "chromebook") return;
    try {
      this.recoveries = await getAdapter().invoke("lab_recovery_list", {});
    } catch {
      this.recoveries = [];
    }
  }

  async recoverSession(id: string): Promise<LabSession | null> {
    if (this.opening) return null;
    this.opening = true;
    try {
      const opened = await getAdapter().invoke("lab_recover", { id });
      const doc = new LabSession(opened, false, this.notify, false);
      this.sessions = [...this.sessions, doc];
      this.activeSessionId = doc.session;
      prefs.tool = opened.state.calibration ? "mark" : "calibrate";
      await doc.refreshAnalysis();
      this.recoveries = this.recoveries.filter((r) => r.id !== id);
      this.notify(
        "info",
        "Recovered unsaved experiment. Use Save As and relink the video if needed."
      );
      return doc;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      await this.loadRecoveries();
      return null;
    } finally {
      this.opening = false;
    }
  }

  async discardRecovery(id: string): Promise<void> {
    try {
      await getAdapter().invoke("lab_discard_recovery", { id });
      this.recoveries = this.recoveries.filter((r) => r.id !== id);
      this.notify("info", "Discarded recovery copy.");
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      await this.loadRecoveries();
    }
  }

  notify = (kind: ToastMessage["kind"], text: string): void => {
    if (!text) return;
    const id = ++this.toastCounter;
    // A repeated message replaces its earlier copy (restarting its timer) instead of stacking.
    const others = this.toasts.filter((t) => !(t.kind === kind && t.text === text));
    this.toasts = [...others.slice(-2), { id, kind, text }];
    this.statusAnnouncement = text;
    setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== id);
    }, kind === "error" ? 5500 : 3500);
  };

  dismissToast(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  async open(kind: "video" | "project" | "example" | "tutorial"): Promise<LabSession | null> {
    if (this.opening) return null;
    this.opening = true;
    try {
      const opened = await getAdapter().invoke("lab_open", { kind });
      if (!opened) return null;

      const doc = new LabSession(opened, kind === "example", this.notify, kind === "tutorial");
      this.sessions = [...this.sessions, doc];
      this.activeSessionId = doc.session;

      // Default tool for brand new uncalibrated video: keep Mark ready on tutorial, Calibrate on new video
      if (kind === "video" && !opened.state.calibration) {
        prefs.tool = "calibrate";
      } else {
        prefs.tool = "mark";
      }

      await doc.refreshAnalysis();
      if (doc.snapshot.linked) {
        void doc.requestFrame(doc.currentFrame, "full");
      }
      return doc;
    } catch (err) {
      this.notify("error", humanizeBackendError(err));
      return null;
    } finally {
      this.opening = false;
    }
  }

  selectSession(sessionId: number): void {
    if (this.activeSessionId === sessionId) return;
    this.active?.pause();
    if (graphInspector.target && graphInspector.target.kind !== "sim") {
      graphInspector.close();
    }
    this.activeSessionId = sessionId;
    const next = this.sessions.find((s) => s.session === sessionId);
    if (next && next.snapshot.linked && !next.frameBuffer.frame) {
      void next.requestFrame(next.currentFrame, "full");
    }
  }

  private askUnsavedConfirmation(doc: LabSession): Promise<"save" | "discard" | "cancel"> {
    return new Promise((resolve) => {
      this.closePrompt = {
        title: `Save changes to "${doc.title}"?`,
        message: "Your marks, calibration, or settings will be lost if you close without saving.",
        resolve: (choice) => {
          this.closePrompt = null;
          resolve(choice);
        },
      };
    });
  }

  async closeSession(sessionId: number): Promise<boolean> {
    const doc = this.sessions.find((s) => s.session === sessionId);
    if (!doc) return true;
    doc.pause();

    let discard = false;
    if (doc.snapshot.history.dirty) {
      this.activeSessionId = doc.session;
      const choice = await this.askUnsavedConfirmation(doc);
      if (choice === "cancel") return false;
      if (choice === "save") {
        const saved = await doc.save(false);
        if (!saved) return false;
      } else {
        discard = true;
      }
    }

    try {
      await getAdapter().invoke("lab_close", {
        session: doc.session,
        revision: doc.snapshot.history.revision,
        discard,
      });
    } catch (err) {
      const raw = typeof err === "string" ? err : String(err);
      if (raw === "unsaved_changes" && !discard) {
        const choice = await this.askUnsavedConfirmation(doc);
        if (choice === "cancel") return false;
        if (choice === "save") {
          const saved = await doc.save(false);
          if (!saved) return false;
        }
        await getAdapter().invoke("lab_close", {
          session: doc.session,
          revision: doc.snapshot.history.revision,
          discard: choice === "discard",
        });
      } else if (raw !== "session_closed") {
        this.notify("error", humanizeBackendError(err));
        return false;
      }
    }

    doc.dispose();
    graphInspector.clearSession(sessionId);
    const idx = this.sessions.findIndex((s) => s.session === sessionId);
    this.sessions = this.sessions.filter((s) => s.session !== sessionId);
    if (this.activeSessionId === sessionId) {
      const fallback = this.sessions[Math.min(idx, this.sessions.length - 1)];
      this.activeSessionId = fallback?.session ?? null;
    }
    return true;
  }

  /**
   * Window close handler: gracefully reviews every open session before destroying the window.
   */
  async handleWindowClose(): Promise<boolean> {
    const ids = this.sessions.map((s) => s.session);
    for (const id of ids) {
      const closed = await this.closeSession(id);
      if (!closed) return false;
    }
    return true;
  }
}

export const workspace = new WorkspaceStore();
