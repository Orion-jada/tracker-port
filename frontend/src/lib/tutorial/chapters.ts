import type { Point, Track } from "../adapter/types";
import {
  defaultMeasurementSettings,
  estimateValue,
  isDefaultSettings,
  lengthUnitLabel,
  measureSpec,
  rawValue,
  sigmaValue,
  trackRows,
} from "../measure/measurements";
import { formatSig, formatWithSigma } from "../measure/uncertaintyFormat";
import { prefs } from "../state/prefs.svelte";
import type { LabSession } from "../state/store.svelte";
import { describeStop, totalAccepted } from "../tracking/batch";

export type TutorialSection =
  | "Getting Started"
  | "Calibration & Tracking"
  | "Graphs & Curve Fitting"
  | "Dynamics, Systems & Rotation"
  | "Export & Mastery"
  | "Multi-Object Tracking"
  | "Noise & Uncertainty";

export interface TutorialTask {
  id: string;
  label: string;
  check(doc: LabSession): boolean;
}

export interface TutorialNote {
  label: string;
  text: string;
}

/** A live step. It may return one short line describing the engine's actual result. */
export type TutorialDemoRun = (doc: LabSession) => Promise<string | void>;

export interface TutorialDemoAction {
  /** Fixed text, or text that follows the lab (e.g. "Show …" then "Remove …"). */
  label: string | ((doc: LabSession) => string);
  run: TutorialDemoRun;
}

export function demoActionLabel(action: TutorialDemoAction, doc: LabSession): string {
  return typeof action.label === "function" ? action.label(doc) : action.label;
}

export interface TutorialChapter {
  id: string;
  number: number;
  section: TutorialSection;
  title: string;
  summary: string;
  targets: string[];
  tasks: TutorialTask[];
  notes: TutorialNote[];
  demoLabel: string;
  demo(doc: LabSession): Promise<string | void>;
  /** Optional second live step, shown as a quieter button under the main one. */
  secondaryDemo?: TutorialDemoAction;
}

// Exact coordinates matching assets/ball-toss-tutorial.mp4 (960x540 @ 30 fps, 60 frames)
export const TUTORIAL_SCENE = {
  rulerA: { x: 120, y: 478 },
  rulerB: { x: 320, y: 478 },
  rulerLengthM: 1.0,
  originPx: { x: 110, y: 420 },
  orangeLaunchFrame: 5,
  orangeLaunchPx: { x: 110, y: 396 },
  orangeMassKg: 0.25,
  blueLaunchFrame: 5,
  blueLaunchPx: { x: 745, y: 396 },
  blueMassKg: 0.35,
  springStartFrame: 0,
  springStartPx: { x: 870, y: 240 },
  springMassKg: 0.15,
  // Both balls just after the bounce, from an engine run with Search ±68 px
  bounceFrame: 39,
  orangeBouncePx: { x: 450, y: 399 },
  blueBouncePx: { x: 745, y: 399 },
  clipEnd: 59,
} as const;

async function ensureFrameFull(doc: LabSession, frame: number): Promise<void> {
  if (
    doc.displayedSize === "full" &&
    doc.displayedFrame === frame &&
    doc.displayedRequestId === doc.latestRequestId
  ) {
    return;
  }
  await doc.requestFrame(frame, "full");
}

async function ensureClipRange(doc: LabSession, start: number, end: number): Promise<void> {
  const c = doc.snapshot.clip;
  if (c.start !== start || c.end !== end || c.stride !== 1 || c.capture_fps !== null) {
    await doc.updateClip({ start, end, stride: 1, t0_s: 0, capture_fps: null });
  }
}

async function ensureCalibrated(doc: LabSession): Promise<void> {
  const cal = doc.snapshot.calibration;
  const scaleOk = cal && Math.abs(cal.pixels_per_meter - 200) < 6;
  const originOk =
    cal &&
    Math.hypot(
      cal.origin_px.x - TUTORIAL_SCENE.originPx.x,
      cal.origin_px.y - TUTORIAL_SCENE.originPx.y
    ) < 8 &&
    Math.abs(cal.angle_rad) < 0.02;
  if (scaleOk && originOk) return;
  await ensureFrameFull(doc, Math.max(doc.snapshot.clip.start, TUTORIAL_SCENE.orangeLaunchFrame));
  doc.draftOriginPx = { ...TUTORIAL_SCENE.originPx };
  doc.draftAngleRad = 0;
  await doc.applyRulerCalibration(
    { ...TUTORIAL_SCENE.rulerA },
    { ...TUTORIAL_SCENE.rulerB },
    TUTORIAL_SCENE.rulerLengthM
  );
  if (!originOk) {
    await doc.updateAxes({ ...TUTORIAL_SCENE.originPx }, 0);
  }
}

async function ensureOrangeTracked(
  doc: LabSession,
  opts: { throughBounce: boolean; withMass?: boolean }
): Promise<void> {
  await ensureCalibrated(doc);
  const clipStart = Math.min(doc.snapshot.clip.start, TUTORIAL_SCENE.orangeLaunchFrame);
  await ensureClipRange(doc, clipStart, 59);

  const track1 = doc.snapshot.tracks.find((t) => t.id === 1) ?? doc.snapshot.tracks[0];
  if (!track1) return;
  const desiredMass = opts.withMass ? TUTORIAL_SCENE.orangeMassKg : track1.mass_kg;
  if (track1.name !== "Orange Ball" || track1.mass_kg !== desiredMass) {
    await doc.updateTrack(track1.id, "Orange Ball", desiredMass);
  }
  doc.setActiveTrack(track1.id);

  const targetEnd = opts.throughBounce ? 59 : 38;
  const neededCount = opts.throughBounce ? 50 : 32;
  const current = doc.snapshot.tracks.find((t) => t.id === track1.id);
  const inRange = current?.marks.filter((m) => m.frame >= 5 && m.frame <= targetEnd).length ?? 0;
  if (inRange >= neededCount) return;

  if (current && current.marks.length > 0) {
    await doc.clearTrackMarks(track1.id);
  }
  await ensureFrameFull(doc, TUTORIAL_SCENE.orangeLaunchFrame);
  await doc.placeMark({ ...TUTORIAL_SCENE.orangeLaunchPx }, false);
  doc.trackingConfig = {
    radius: 7,
    search: opts.throughBounce ? 68 : 48,
    minimum: 0.6,
    endFrame: targetEnd,
  };
  // Custom settings left from the objects chooser would replace these
  doc.setTrackingOverride(track1.id, null);
  await doc.runAutoTrack();
}

async function ensureNamedObjectTracked(
  doc: LabSession,
  spec: {
    name: string;
    massKg: number;
    startFrame: number;
    endFrame: number;
    seedPx: { x: number; y: number };
    search: number;
    minMarks: number;
  }
): Promise<number> {
  await ensureCalibrated(doc);
  const clipStart = Math.min(doc.snapshot.clip.start, spec.startFrame);
  await ensureClipRange(doc, clipStart, 59);

  let track = doc.snapshot.tracks.find((t) => t.name.toLowerCase() === spec.name.toLowerCase());
  if (!track) {
    await doc.addTrack(spec.name, spec.massKg);
    track = doc.snapshot.tracks.find((t) => t.name.toLowerCase() === spec.name.toLowerCase());
  } else if (track.mass_kg !== spec.massKg) {
    await doc.updateTrack(track.id, spec.name, spec.massKg);
  }
  if (!track) return doc.activeTrackId;

  doc.setActiveTrack(track.id);
  const fresh = doc.snapshot.tracks.find((t) => t.id === track!.id);
  if ((fresh?.marks.length ?? 0) >= spec.minMarks) return track.id;

  if (fresh && fresh.marks.length > 0) {
    await doc.clearTrackMarks(track.id);
  }
  await ensureFrameFull(doc, spec.startFrame);
  await doc.placeMark({ ...spec.seedPx }, false);
  doc.trackingConfig = {
    radius: 7,
    search: spec.search,
    minimum: 0.6,
    endFrame: spec.endFrame,
  };
  doc.setTrackingOverride(track.id, null);
  await doc.runAutoTrack();
  return track.id;
}

function findTrackByApproxX(doc: LabSession, targetX: number, tol = 55) {
  return doc.snapshot.tracks.find((t) =>
    t.marks.some((m) => Math.abs(m.pixel.x - targetX) <= tol)
  );
}

// --- Multi-object tracking and measurement helpers (chapters 15–18) ---------

interface BallIds {
  orangeId: number;
  blueId: number;
}

/** The Orange Ball is the first object, as in `ensureOrangeTracked`. */
function orangeTrackId(doc: LabSession): number {
  return (doc.snapshot.tracks.find((t) => t.id === 1) ?? doc.snapshot.tracks[0])?.id ?? 1;
}

function trackById(doc: LabSession, id: number): Track | undefined {
  return doc.snapshot.tracks.find((t) => t.id === id);
}

/** Calibrated 5–59 clip with an Orange Ball and a Blue Ball (created or renamed if needed). */
async function ensureBothBalls(doc: LabSession): Promise<BallIds | null> {
  await ensureCalibrated(doc);
  const clipStart = Math.min(doc.snapshot.clip.start, TUTORIAL_SCENE.orangeLaunchFrame);
  await ensureClipRange(doc, clipStart, TUTORIAL_SCENE.clipEnd);

  const orange = doc.snapshot.tracks.find((t) => t.id === 1) ?? doc.snapshot.tracks[0];
  if (!orange) return null;
  const orangeId = orange.id;
  if (orange.name !== "Orange Ball") {
    await doc.updateTrack(orangeId, "Orange Ball", orange.mass_kg);
  }
  const isBlue = (t: Track) => t.id !== orangeId && t.name.toLowerCase() === "blue ball";
  if (!doc.snapshot.tracks.some(isBlue)) {
    await doc.addTrack("Blue Ball", TUTORIAL_SCENE.blueMassKg);
  }
  const blue = doc.snapshot.tracks.find(isBlue);
  return blue ? { orangeId, blueId: blue.id } : null;
}

/**
 * Leave a single manual seed at `px` on `frame` and no marks after it. Marks before the
 * seed (for example the launch phase) are kept.
 */
async function resetToSeed(doc: LabSession, trackId: number, frame: number, px: Point): Promise<void> {
  const track = trackById(doc, trackId);
  if (!track) return;
  const later = track.marks.filter((m) => m.frame > frame);
  const hasEarlier = track.marks.some((m) => m.frame < frame);
  const seed = track.marks.find((m) => m.frame === frame);
  let seeded =
    !!seed &&
    Math.hypot(seed.pixel.x - px.x, seed.pixel.y - px.y) < 0.01 &&
    track.automatic[String(frame)] === undefined;

  if (later.length > 0) {
    if (!hasEarlier) {
      // One edit instead of one per frame
      await doc.clearTrackMarks(trackId);
      seeded = false;
    } else {
      for (const m of later) await doc.eraseMark(m.frame, trackId);
    }
  }
  if (!seeded) {
    doc.setActiveTrack(trackId);
    await ensureFrameFull(doc, frame);
    await doc.placeMark({ ...px }, false);
  }
}

/** Choose exactly these objects for the next run, all on the shared settings. */
function selectForTracking(doc: LabSession, ids: readonly number[], search: number): void {
  for (const id of ids) {
    if (doc.trackingOverrides[id]) doc.setTrackingOverride(id, null);
  }
  doc.trackingConfig = { radius: 7, search, minimum: 0.6, endFrame: TUTORIAL_SCENE.clipEnd };
  doc.trackingSelection = [...ids];
}

/** Chapter 15's run: both balls seeded on frame 5 and tracked together with Search ±48 px. */
async function trackBothFromLaunch(doc: LabSession): Promise<BallIds | null> {
  const ids = await ensureBothBalls(doc);
  if (!ids) return null;
  const start = TUTORIAL_SCENE.orangeLaunchFrame;
  await resetToSeed(doc, ids.orangeId, start, TUTORIAL_SCENE.orangeLaunchPx);
  await resetToSeed(doc, ids.blueId, start, TUTORIAL_SCENE.blueLaunchPx);
  doc.setActiveTrack(ids.orangeId);
  selectForTracking(doc, [ids.orangeId, ids.blueId], 48);
  await ensureFrameFull(doc, start);
  await doc.runAutoTrackMany([ids.orangeId, ids.blueId]);
  return ids;
}

/** Tracked through the free flight and stopped at the bounce, with nothing marked after it. */
function stoppedAtBounce(doc: LabSession, id: number): boolean {
  const track = trackById(doc, id);
  if (!track) return false;
  const bounce = TUTORIAL_SCENE.bounceFrame;
  const flight = track.marks.filter(
    (m) => m.frame >= TUTORIAL_SCENE.orangeLaunchFrame && m.frame < bounce
  );
  return (
    flight.length >= 30 &&
    flight.some((m) => m.frame === bounce - 1) &&
    !track.marks.some((m) => m.frame >= bounce && m.frame <= TUTORIAL_SCENE.clipEnd)
  );
}

/** Chapter 16's starting point: both balls lost at the bounce (re-run chapter 15 if not). */
async function ensureLostAtBounce(doc: LabSession): Promise<BallIds | null> {
  const ids = await ensureBothBalls(doc);
  if (!ids) return null;
  if (stoppedAtBounce(doc, ids.orangeId) && stoppedAtBounce(doc, ids.blueId)) return ids;
  return trackBothFromLaunch(doc);
}

/** Marked on the bounce frame and through to (nearly) the end of the clip. */
function trackedPastBounce(doc: LabSession, id: number | undefined): boolean {
  const track = id === undefined ? undefined : trackById(doc, id);
  if (!track) return false;
  return (
    track.marks.some((m) => m.frame === TUTORIAL_SCENE.bounceFrame) &&
    track.marks.some((m) => m.frame >= TUTORIAL_SCENE.clipEnd - 1)
  );
}

function blueBallId(doc: LabSession): number | undefined {
  const orangeId = orangeTrackId(doc);
  return doc.snapshot.tracks.find((t) => t.id !== orangeId && t.name.toLowerCase() === "blue ball")?.id;
}

/** Orange Ball alone on ay(t), as the measurement chapters show it. */
function showOrangeAcceleration(doc: LabSession, orangeId: number): void {
  doc.setAnalysisScope("single");
  doc.setActiveTrack(orangeId);
  prefs.splitGraphs = false;
  doc.setPrimaryQuantity("ay_t");
}

/**
 * Wait for the measurement view that matches the current revision, objects and settings.
 * A response can be superseded by a newer request; ask again a few times.
 */
async function currentMeasurements(doc: LabSession): Promise<boolean> {
  for (let attempt = 0; attempt < 4 && !doc.measurementsCurrent; attempt++) {
    await doc.refreshMeasurements(true);
  }
  return doc.measurementsCurrent;
}

/** "value ± σ" of the smoothed ay on each frame, exactly as Rust returned it (rounded). */
function smoothedAy(doc: LabSession, trackId: number, frames: readonly number[]) {
  const spec = measureSpec("ay_t");
  const rows = trackRows(doc.measurements, trackId);
  if (!spec || !rows || !doc.measurements) return null;
  const values = frames.map((f) => {
    const row = rows.find((r) => r.frame === f);
    const est = row ? estimateValue(row, spec) : null;
    const text = row ? (formatWithSigma(est, sigmaValue(row, spec))?.text ?? null) : null;
    return { frame: f, est, text };
  });
  return { values, unit: lengthUnitLabel(doc.measurements.length_unit, 2) };
}

function frameRange(frames: readonly number[]): string {
  return frames.length > 1 ? `${frames[0]}–${frames[frames.length - 1]}` : String(frames[0] ?? "");
}

const DUPLICATE_NAME = "Duplicate marker";

/** The temporary object chapter 16 adds to show a converged run, if it is still there. */
function duplicateMarkerId(doc: LabSession): number | null {
  return doc.snapshot.tracks.find((t) => t.name === DUPLICATE_NAME)?.id ?? null;
}
/** Manual position uncertainty that lets smoothing reach across the bounce. */
const LOOSE_SIGMA_PX = 0.5;

export const TUTORIAL_CHAPTERS: TutorialChapter[] = [
  {
    id: "playback",
    number: 1,
    section: "Getting Started",
    title: "Meet the Lab & Playback",
    summary:
      "This synthetic 960 × 540, 30 fps lab video contains three physics experiments at once: a tossed Orange Ball that bounces, a synchronous vertical Blue Ball, and a Green Spring-Mass oscillator — plus a 1.00 m calibration meter stick.",
    targets: ["transport", "timeline"],
    tasks: [
      {
        id: "play-scrub",
        label: "Play the video (Space) or drag the timeline scrubber",
        check: (doc) => doc.tutorialActivity.scrubbedOrPlayed,
      },
      {
        id: "step-frame",
        label: "Step frame-by-frame with → / ← (or . / ,)",
        check: (doc) => doc.tutorialActivity.steppedFrame,
      },
      {
        id: "change-speed",
        label: "Try a slower viewing speed (0.25× or 0.5×) in the transport bar",
        check: (doc) => doc.tutorialActivity.changedPlaybackSpeed || prefs.playbackSpeed !== 1,
      },
    ],
    notes: [
      {
        label: "Frame-by-frame decoding",
        text: "Scrubbing requests fast proxy previews; pausing settles onto an exact full-resolution frame. Stale or pending frames can never accept a mark.",
      },
      {
        label: "Viewing speed vs physics time",
        text: "Changing the 0.1×–2× playback selector only alters viewing speed — physical timestamps (t) and calculated velocities never change.",
      },
      {
        label: "Workspace layout",
        text: "Drag the vertical and horizontal splitters to resize the video stage, graph, and table. Toggle Light/Dark mode or press ? for all shortcuts.",
      },
    ],
    demoLabel: "Preview in 0.5× slow motion",
    async demo(doc) {
      doc.pause();
      prefs.playbackSpeed = 0.5;
      doc.tutorialActivity.changedPlaybackSpeed = true;
      await doc.requestFrame(0, "full");
      doc.stepByStride(1);
      doc.play();
    },
  },
  {
    id: "clip-timing",
    number: 2,
    section: "Getting Started",
    title: "Trimming, Stride & Timing",
    summary:
      "Frames 0–4 show the mechanical launcher accelerating the Orange Ball upward before release at frame 5. Trim the clip so analysis starts in pure free flight, and inspect stride and slow-motion capture rate settings.",
    targets: ["clip-settings", "timeline"],
    tasks: [
      {
        id: "trim-start",
        label: "Drag the left trim bracket (or set Start frame) to frame 5",
        check: (doc) => doc.snapshot.clip.start >= 4 && doc.snapshot.clip.start <= 6,
      },
      {
        id: "open-clip",
        label: "Open Clip & timing to inspect stride, t₀, and capture fps",
        check: (doc) => doc.tutorialActivity.openedClipSettings,
      },
    ],
    notes: [
      {
        label: "Stride preserves source frame IDs",
        text: "Setting Every nth frame to 2 or 3 skips intermediate frames while keeping each frame's original zero-based presentation ID.",
      },
      {
        label: "Slow-motion capture-rate override",
        text: "A 240 fps phone clip retimed to 30 fps looks 8× slower and makes measured acceleration 64× too small. Check for an estimated iPhone correction first. Only override the frame rate for a uniformly slowed clip.",
      },
      {
        label: "Non-destructive clip edits",
        text: "Trimming or changing stride never deletes marks outside the clip — they dim on the timeline and return immediately if you widen the range.",
      },
    ],
    demoLabel: "Trim clip to frames 5–59",
    async demo(doc) {
      doc.pause();
      await ensureClipRange(doc, 5, 59);
      doc.tutorialActivity.openedClipSettings = true;
      await ensureFrameFull(doc, 5);
    },
  },
  {
    id: "calibrate",
    number: 3,
    section: "Calibration & Tracking",
    title: "Scale Calibration",
    summary:
      "All physics is computed in SI meters from upright image pixels. Align the scale ruler onto the yellow-and-black 1.00 m meter stick at the bottom left of the lab bench to convert pixels into meters.",
    targets: ["tool-calibrate"],
    tasks: [
      {
        id: "pick-calibrate",
        label: "Choose the Calibrate tool (C)",
        check: () => prefs.tool === "calibrate",
      },
      {
        id: "apply-scale",
        label: "Align the ruler ends onto the 1.00 m meter stick and press Apply (~200 px/m)",
        check: (doc) => {
          const cal = doc.snapshot.calibration;
          return cal !== null && Math.abs(cal.pixels_per_meter - 200) <= 15;
        },
      },
    ],
    notes: [
      {
        label: "Direct manipulation + 5× Loupe",
        text: "Drag either endpoint ring, drag the bar to translate it, or click-and-drag anywhere to draw a fresh ruler. Hovering shows the 5× Magnifier Loupe (L) for subpixel alignment.",
      },
      {
        label: "Persisted ruler & non-destructive recalibration",
        text: "Exact ruler endpoints (a, b, length_m) are saved in the v2 JSON and restored across Undo/Redo. Changing the scale recomputes every metric series without shifting saved marks.",
      },
    ],
    demoLabel: "Calibrate on 1.00 m meter stick",
    async demo(doc) {
      doc.pause();
      prefs.tool = "calibrate";
      await ensureFrameFull(doc, Math.max(doc.snapshot.clip.start, 5));
      await doc.applyRulerCalibration(
        { ...TUTORIAL_SCENE.rulerA },
        { ...TUTORIAL_SCENE.rulerB },
        TUTORIAL_SCENE.rulerLengthM
      );
    },
  },
  {
    id: "axes",
    number: 4,
    section: "Calibration & Tracking",
    title: "Coordinate Axes & Rotation",
    summary:
      "Place the coordinate origin at the reference cross below the left launcher (110, 420) so y = 0 sits right at tabletop bounce level, and try rotating the positive +x axis for inclined-plane labs.",
    targets: ["tool-axes"],
    tasks: [
      {
        id: "pick-axes",
        label: "Choose the Axes tool (A)",
        check: () => prefs.tool === "axes",
      },
      {
        id: "move-or-rotate-axes",
        label: "Drag the origin ring or rotation handle (hold Shift to snap to 15°), then reset to 0°",
        check: (doc) => doc.tutorialActivity.adjustedAxes,
      },
    ],
    notes: [
      {
        label: "Right-handed physics convention",
        text: "Image coordinates start at top-left (+y down), while calibrated physics always uses +y up and counterclockwise positive angles θ.",
      },
      {
        label: "Precision controls",
        text: "Type an exact angle in degrees in the stage HUD, click Reset to 0°, or click Origin at mark to snap (0, 0) onto the active frame's mark.",
      },
    ],
    demoLabel: "Align origin at (110, 420), 0°",
    async demo(doc) {
      doc.pause();
      await ensureCalibrated(doc);
      prefs.tool = "axes";
      await ensureFrameFull(doc, Math.max(doc.snapshot.clip.start, 5));
      await doc.updateAxes({ ...TUTORIAL_SCENE.originPx }, 0);
    },
  },
  {
    id: "manual-marking",
    number: 5,
    section: "Calibration & Tracking",
    title: "Manual Marking, Loupe & Undo",
    summary:
      "Place subpixel marks directly with ordinary clicks — no Shift key needed. With Auto-advance enabled, each click commits the point and steps forward by the clip stride.",
    targets: ["tool-mark", "history"],
    tasks: [
      {
        id: "pick-mark",
        label: "Choose the Mark tool (M) on frame 5",
        check: () => prefs.tool === "mark",
      },
      {
        id: "place-marks",
        label: "Click the center of the Orange Ball on at least 2 frames",
        check: (doc) => (doc.snapshot.tracks[0]?.marks.length ?? 0) >= 2,
      },
      {
        id: "try-undo",
        label: "Try Undo (⌘Z) or Redo (⇧⌘Z) — or drag a mark to refine it",
        check: (doc) => doc.tutorialActivity.usedUndoOrRedo,
      },
    ],
    notes: [
      {
        label: "Subpixel editing & erasing",
        text: "Drag the current frame's reticle to fine-tune its pixel position (committed as one edit on release). Right-click any mark or press Delete/Backspace to erase it.",
      },
      {
        label: "256-step delta history",
        text: "Every edit — clips, calibrations, tracks, manual clicks, and whole auto-track batches — is stored as a reversible delta with strict revision checks.",
      },
    ],
    demoLabel: "Place launch marks & step",
    async demo(doc) {
      doc.pause();
      await ensureCalibrated(doc);
      await ensureClipRange(doc, 5, 59);
      prefs.tool = "mark";
      const t1 = doc.snapshot.tracks[0];
      if (t1) doc.setActiveTrack(t1.id);
      await ensureFrameFull(doc, 5);
      await doc.placeMark({ ...TUTORIAL_SCENE.orangeLaunchPx }, true);
      await ensureFrameFull(doc, 6);
      await doc.placeMark({ x: 120.0, y: 361.8 }, false);
      await doc.undo();
      await doc.redo();
    },
  },
  {
    id: "auto-track",
    number: 6,
    section: "Calibration & Tracking",
    title: "Assisted Auto-Tracking",
    summary:
      "Instead of clicking 55 frames by hand, let the fixed-template tracker follow the Orange Ball automatically. Watch how Search ±48 px tracks all of Arc 1 cleanly and pauses right at the frame 39 bounce!",
    targets: ["tool-track"],
    tasks: [
      {
        id: "pick-track",
        label: "Switch to Auto-track (T) on a marked frame",
        check: () => prefs.tool === "track",
      },
      {
        id: "run-autotrack",
        label: "Run Track forward to auto-track at least 25 frames of the Orange Ball",
        check: (doc) => Object.keys(doc.snapshot.tracks[0]?.automatic ?? {}).length >= 25,
      },
    ],
    notes: [
      {
        label: "Template box & search window",
        text: "The solid square is the fixed RGB template (±radius px, 2–48) sampled from the seed frame; the dashed square is the search region (±search px, 2–128) centered on the constant-velocity prediction.",
      },
      {
        label: "Honest stop conditions & single undo",
        text: "Auto-track stops before any existing mark or weak match (< Min match), scores every accepted point (diamonds on stage, confidence % in table), and commits as one undoable edit. Manually adjusting a point clears its automatic score.",
      },
      {
        label: "Tracking through the bounce",
        text: "Because velocity reverses sharply at the tabletop bounce (frame 38 → 39), Search ±48 px pauses safely at frame 39 so you can inspect or widen Search to 68 px to continue through frame 59.",
      },
    ],
    demoLabel: "Auto-track Orange Ball (frames 5–59)",
    async demo(doc) {
      doc.pause();
      prefs.tool = "track";
      await ensureOrangeTracked(doc, { throughBounce: true });
    },
  },
  {
    id: "overlays-zoom",
    number: 7,
    section: "Calibration & Tracking",
    title: "Stage Overlays, Vectors & Zoom",
    summary:
      "Turn the video canvas into an analytical instrument. Display live velocity (v) and acceleration (a) vectors directly on the flying ball, overlay a calibrated metric grid, and zoom up to 1200%.",
    targets: ["overlays", "tool-pan"],
    tasks: [
      {
        id: "enable-vectors",
        label: "Open Overlays (layers icon) and enable Motion vectors",
        check: () => prefs.showVectors,
      },
      {
        id: "enable-grid",
        label: "Enable the calibrated metric Grid (or toggle Loupe with L)",
        check: (doc) => prefs.showGrid || doc.tutorialActivity.toggledOverlay,
      },
    ],
    notes: [
      {
        label: "Live physics vectors on video",
        text: "Solid arrows show velocity v (tangent to the parabola); dashed arrows show acceleration a (pointing straight down at constant −9.81 m/s² throughout flight!).",
      },
      {
        label: "Zoom & Pan navigation",
        text: "Scroll-wheel zooms toward your cursor (50%–1200%). Hold Space or choose Pan (V) to drag around the frame, double-click to fit, or click any trajectory dot in Pan mode to jump straight to its frame.",
      },
    ],
    demoLabel: "Show vectors & metric grid at frame 15",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true });
      prefs.showVectors = true;
      prefs.showGrid = true;
      prefs.tool = "pan";
      doc.tutorialActivity.toggledOverlay = true;
      await ensureFrameFull(doc, 15);
    },
  },
  {
    id: "graphs-dual",
    number: 8,
    section: "Graphs & Curve Fitting",
    title: "Interactive Graphs & Dual Plots",
    summary:
      "Explore 15 derived physics quantities across Kinematics, Dynamics & Energy, and Rotation. Stack two synchronized plots simultaneously and hover or click any data point to seek the video.",
    targets: ["graph-header", "dual-graph"],
    tasks: [
      {
        id: "toggle-split",
        label: "Click Show two graphs (split icon) to stack y(t) above vy(t)",
        check: (doc) => prefs.splitGraphs || doc.tutorialActivity.toggledDualGraph,
      },
      {
        id: "explore-quantity",
        label: "Switch the primary plot to vy(t), x(t), ay(t), or ax(t)",
        check: (doc) => doc.primaryQuantity !== "y_t",
      },
    ],
    notes: [
      {
        label: "Centered numerical derivatives",
        text: "Velocity uses 3 adjacent sampled positions (1st derivative); acceleration uses 5 adjacent positions (local quadratic least-squares). Missing marks leave honest gaps — zero is never treated as missing.",
      },
      {
        label: "Bidirectional synchronization",
        text: "Hovering a point highlights the matching mark on the video stage and row in the Data Table; clicking seeks directly to that exact video frame.",
      },
    ],
    demoLabel: "Stack y(t) and vy(t) plots",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true });
      prefs.splitGraphs = true;
      doc.tutorialActivity.toggledDualGraph = true;
      doc.secondaryQuantity = "y_t";
      doc.setPrimaryQuantity("vy_t");
      await ensureFrameFull(doc, 21);
    },
  },
  {
    id: "curve-fitting",
    number: 9,
    section: "Graphs & Curve Fitting",
    title: "Curve Fitting & Residuals",
    summary:
      "Fit Linear, Quadratic, or Sinusoidal models directly in the Rust engine with standard errors, R², RMS, and residual plots. Drag across the graph to isolate pure free-flight frames (5–38) before the bounce!",
    targets: ["inspector", "graph-header"],
    tasks: [
      {
        id: "fit-arc1",
        label: "Fit y(t) with Quadratic over frames 5–38 to measure ay ≈ −9.81 m/s²",
        check: (doc) =>
          doc.fitConfig.enabled &&
          doc.curveFitResult !== null &&
          doc.curveFitResult.target === "Y" &&
          doc.curveFitResult.model === "Quadratic" &&
          Math.abs((doc.curveFitResult.second_derivative ?? 0) + 9.81) < 0.25,
      },
      {
        id: "toggle-residuals",
        label: "Toggle Residuals on to inspect sub-millimeter fit errors",
        check: (doc) => doc.fitConfig.showResiduals,
      },
    ],
    notes: [
      {
        label: "Why drag-selecting the range matters",
        text: "Including post-bounce frames (39–59) ruins a single parabola fit. Drag horizontally across frames 5–38 on y(t) and watch RMS drop to ~0.0003 m with R² ≈ 1.0000.",
      },
      {
        label: "Velocity-vs-time linear fit (AP Physics C)",
        text: "Switch to vy(t) and pick Linear on frames 6–37 (excluding frame 38 whose 3-point velocity window crosses the bounce!) — the slope c₁ directly returns −9.81 m/s².",
      },
      {
        label: "Centered time epoch & uncertainty",
        text: "Polynomial fits expand around reference_s (u = t − t_ref) for numerical stability and compute ordinary least-squares standard errors from residual degrees of freedom.",
      },
    ],
    demoLabel: "Fit y(t) Quadratic (5–38) + Residuals",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true });
      prefs.splitGraphs = false;
      doc.inspectorTab = "fit";
      doc.setPrimaryQuantity("y_t");
      doc.setFitConfig({
        enabled: true,
        target: "Y",
        model: "Quadratic",
        first: 5,
        last: 38,
        showResiduals: true,
      });
      await doc.refreshFitAndInterval();
    },
  },
  {
    id: "dynamics-interval",
    number: 10,
    section: "Dynamics, Systems & Rotation",
    title: "Mass, Dynamics & Bounce Impulse",
    summary:
      "Assign the Orange Ball its mass (0.25 kg) in Objects to unlock momentum p, kinetic energy K, and angular momentum L. Then use the Interval tab across the bounce (frames 36–41) to measure Impulse J = Δp and energy loss ΔK!",
    targets: ["objects", "inspector"],
    tasks: [
      {
        id: "set-mass",
        label: "Open Objects and set Orange Ball's mass to 0.25 kg",
        check: (doc) => (doc.snapshot.tracks[0]?.mass_kg ?? null) !== null,
      },
      {
        id: "open-interval",
        label: "Switch the inspector to the Interval tab to read Impulse J, Force, and ΔK",
        check: (doc) => doc.inspectorTab === "interval" && doc.intervalResult !== null,
      },
    ],
    notes: [
      {
        label: "Impulse-Momentum & Work-Energy across impact",
        text: "Across frames 36–41 (with 3-frame velocity windows cleanly before and after the tabletop bounce), the bench delivers an upward impulse Jy ≈ +2.2 kg·m/s while kinetic energy drops by ΔK ≈ −2.1 J (restitution e = 0.65).",
      },
      {
        label: "Trapezoidal area check",
        text: "Hover Displacement in the Interval readout to compare Δr against ∫v dt (trapezoidal velocity integration) — a core AP Physics C calculus connection.",
      },
    ],
    demoLabel: "Set 0.25 kg & measure bounce impulse",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true, withMass: true });
      doc.inspectorTab = "interval";
      doc.setPrimaryQuantity("py_t");
      doc.setSelectionRange(36, 41);
      await ensureFrameFull(doc, 38);
    },
  },
  {
    id: "multi-object-system",
    number: 11,
    section: "Dynamics, Systems & Rotation",
    title: "Multi-Object Compare & System (CM)",
    summary:
      "Add and track the Blue Ball (0.35 kg, tossed straight up on the right). Use Compare mode to verify Galileo's independence of x and y motion, then switch to System mode to see the live Center-of-Mass marker on the video!",
    targets: ["objects", "scope"],
    tasks: [
      {
        id: "add-blue-track",
        label: "Add a second object (Blue Ball, 0.35 kg) and track it",
        check: (doc) =>
          doc.snapshot.tracks.length >= 2 &&
          doc.snapshot.tracks.filter((t) => t.marks.length >= 10).length >= 2,
      },
      {
        id: "use-compare-or-system",
        label: "Switch Graph scope between Compare and System to inspect Center of Mass",
        check: (doc) => doc.analysisScope === "compare" || doc.analysisScope === "system",
      },
    ],
    notes: [
      {
        label: "Compare mode: Independence of axes",
        text: "On y(t), Orange Ball and Blue Ball trace the exact same vertical parabola (ay = −9.81 m/s²), proving horizontal motion does not affect free-fall acceleration.",
      },
      {
        label: "System mode: Center of Mass & total energy",
        text: "Requires a positive mass on every selected object. Draws the quartered-circle CM symbol on the video stage, computes total linear momentum p, total kinetic energy K (including relative motion), and summed angular momentum L.",
      },
    ],
    demoLabel: "Track Blue Ball & show System CM",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true, withMass: true });
      const blueId = await ensureNamedObjectTracked(doc, {
        name: "Blue Ball",
        massKg: TUTORIAL_SCENE.blueMassKg,
        startFrame: TUTORIAL_SCENE.blueLaunchFrame,
        endFrame: 59,
        seedPx: TUTORIAL_SCENE.blueLaunchPx,
        search: 68,
        minMarks: 50,
      });
      const orangeId = doc.snapshot.tracks[0]?.id ?? 1;
      doc.selectedTrackIds = [orangeId, blueId];
      doc.setAnalysisScope("system");
      doc.inspectorTab = "fit";
      doc.setPrimaryQuantity("y_t");
      doc.setFitConfig({
        enabled: true,
        target: "Y",
        model: "Quadratic",
        first: 5,
        last: 38,
        showResiduals: false,
      });
      await doc.refreshAnalysis();
      await ensureFrameFull(doc, 21);
    },
  },
  {
    id: "sinusoidal-shm",
    number: 12,
    section: "Dynamics, Systems & Rotation",
    title: "Harmonic Oscillation & Sinusoidal Fit",
    summary:
      "Track the Green Spring-Mass bobbing on the right ring stand (frames 0–59) and apply the Rust engine's Sinusoidal curve fitter to extract frequency f, period T, angular frequency ω, and amplitude A.",
    targets: ["inspector", "objects"],
    tasks: [
      {
        id: "track-spring",
        label: "Add & track the Green Spring-Mass (0.15 kg) across frames 0–59",
        check: (doc) => {
          const spring = findTrackByApproxX(doc, TUTORIAL_SCENE.springStartPx.x, 45);
          return (spring?.marks.length ?? 0) >= 25;
        },
      },
      {
        id: "fit-sinusoid",
        label: "Select Sinusoidal in Curve fit on y(t) to recover f ≈ 1.25 Hz (T ≈ 0.80 s)",
        check: (doc) =>
          doc.curveFitResult !== null &&
          doc.curveFitResult.model === "Sinusoidal" &&
          Math.abs(doc.curveFitResult.frequency_hz - 1.25) < 0.08,
      },
    ],
    notes: [
      {
        label: "Global frequency search + linear quadratures",
        text: "For each candidate frequency, the Rust engine solves offset and sine/cosine quadratures exactly, then refines the best frequency with ternary search. Requires ≥ 8 valid samples spanning at least one full cycle.",
      },
      {
        label: "Spring constant from period",
        text: "With m = 0.15 kg and T = 0.800 s (ω = 7.854 rad/s), students can immediately verify k = m·ω² ≈ 9.25 N/m from a single video clip!",
      },
    ],
    demoLabel: "Track Spring Mass & fit Sinusoid",
    async demo(doc) {
      doc.pause();
      const springId = await ensureNamedObjectTracked(doc, {
        name: "Spring Mass",
        massKg: TUTORIAL_SCENE.springMassKg,
        startFrame: TUTORIAL_SCENE.springStartFrame,
        endFrame: 59,
        seedPx: TUTORIAL_SCENE.springStartPx,
        search: 48,
        minMarks: 55,
      });
      doc.setAnalysisScope("single");
      doc.setActiveTrack(springId);
      doc.inspectorTab = "fit";
      doc.setPrimaryQuantity("y_t");
      doc.setFitConfig({
        enabled: true,
        target: "Y",
        model: "Sinusoidal",
        first: 0,
        last: 59,
        showResiduals: false,
      });
      await doc.refreshAnalysis();
      await ensureFrameFull(doc, 15);
    },
  },
  {
    id: "rotation-table",
    number: 13,
    section: "Dynamics, Systems & Rotation",
    title: "Polar Rotation & Data Table",
    summary:
      "Every calibrated track automatically computes polar angle θ(t), angular velocity ω(t), and angular acceleration α(t) about the origin. Inspect full-precision values in the synchronized Data Table.",
    targets: ["table", "graph-header"],
    tasks: [
      {
        id: "view-rotation",
        label: "Plot Polar angle θ(t) or Angular velocity ω(t) from the graph's More menu",
        check: (doc) =>
          doc.primaryQuantity === "angle_t" ||
          doc.primaryQuantity === "omega_t" ||
          doc.primaryQuantity === "alpha_t",
      },
      {
        id: "switch-table-group",
        label: "Explore Kinematics, Dynamics, Rotation, All, and Pixels columns in the Data Table",
        check: (doc) => doc.tutorialActivity.changedTableGroup || prefs.tableGroup !== "kinematics",
      },
    ],
    notes: [
      {
        label: "Automatic angle unwrapping",
        text: "θ is measured counterclockwise from +x and unwraps seamlessly across ±π (assuming less than half a turn per step), restarting cleanly across gaps or at the origin.",
      },
      {
        label: "Data Table ergonomics",
        text: "Rows outside your fit/interval selection dim gracefully, auto-tracked rows display color-coded confidence %, and clicking any row seeks the video immediately.",
      },
    ],
    demoLabel: "Inspect θ(t) & Rotation table",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true, withMass: true });
      const orangeId = doc.snapshot.tracks[0]?.id ?? 1;
      doc.setAnalysisScope("single");
      doc.setActiveTrack(orangeId);
      doc.setPrimaryQuantity("angle_t");
      doc.inspectorTab = "fit";
      doc.setFitConfig({
        enabled: true,
        target: "Angle",
        model: "Quadratic",
        first: 5,
        last: 38,
        showResiduals: false,
      });
      prefs.tableGroup = "rotation";
      doc.tutorialActivity.changedTableGroup = true;
      await doc.refreshAnalysis();
      await ensureFrameFull(doc, 21);
    },
  },
  {
    id: "save-export-mastery",
    number: 14,
    section: "Export & Mastery",
    title: "Save, Export, Import & Recovery",
    summary:
      "Share lab reports cleanly with PNG (up to 5760 × 3600) & vector SVG graphs, full-precision CSV tables, versioned JSON projects with BLAKE3 video relinking, classic Tracker .trk/.trz import, and recovery copies.",
    targets: ["save-export", "graph-export"],
    tasks: [
      {
        id: "export-action",
        label: "Try Copy CSV, Export CSV…, or Export Graph (PNG / SVG / Copy image)",
        check: (doc) => doc.tutorialActivity.exportedOrCopied,
      },
    ],
    notes: [
      {
        label: "Publication-ready graph exports",
        text: "Click the Graph image icon to choose an image size, then save a PNG or a vector SVG (including fit equations, R², RMS, and broken-gap curves), or Copy image straight into a lab report.",
      },
      {
        label: "Version 2 JSON & offline analysis",
        text: "Save (⌘S) writes a compact JSON storing observations, ruler endpoints, and a BLAKE3 source fingerprint. Keep the original video. On Chrome, select Relink after reopening the project. You can inspect the measurements without the movie.",
      },
      {
        label: "Classic Tracker .trk & .trz import",
        text: "Open Project reads compatible .trk and .trz measurements. Use the Mac app to open an embedded movie. Save a new JSON file to keep your changes.",
      },
      {
        label: "Background recovery & CLI",
        text: "On Chrome, refresh the same tab to restore recent edits if tab storage is available. Save before closing the tab. The Mac app keeps recovery copies in Application Support.",
      },
    ],
    demoLabel: "Prepare final y(t) lab report view",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true, withMass: true });
      const orangeId = doc.snapshot.tracks[0]?.id ?? 1;
      doc.setAnalysisScope("single");
      doc.setActiveTrack(orangeId);
      prefs.showVectors = true;
      prefs.showGrid = false;
      prefs.splitGraphs = false;
      doc.inspectorTab = "fit";
      doc.setPrimaryQuantity("y_t");
      doc.setFitConfig({
        enabled: true,
        target: "Y",
        model: "Quadratic",
        first: 5,
        last: 38,
        showResiduals: true,
      });
      prefs.tableGroup = "all";
      await doc.refreshAnalysis();
      await ensureFrameFull(doc, 21);
    },
  },
  {
    id: "multi-track",
    number: 15,
    section: "Multi-Object Tracking",
    title: "Track Several Objects at Once",
    summary:
      "Follow the Orange Ball and the Blue Ball in a single pass. Mark both on frame 5, select both in the Track tool's objects chooser, and press Track once. With Search ±48 px, watch where each ball stops.",
    targets: ["tool-track", "tracking-objects", "tracking-results"],
    tasks: [
      {
        id: "select-two",
        label: "In the Track tool (T), open the objects chooser and select Orange Ball and Blue Ball",
        check: (doc) => doc.trackingSelectionIds.length >= 2,
      },
      {
        id: "run-together",
        label: "On frame 5, where both are marked, press Track 2 objects",
        check: (doc) => doc.tutorialActivity.ranMultiTrack,
      },
    ],
    notes: [
      {
        label: "One pass, one undo step",
        text: "Each frame is read once and searched for every selected object. All points from the run form a single edit, so ⌘Z removes the whole run.",
      },
      {
        label: "Same start frame, separate results",
        text: "Every selected object needs a mark on the frame you start from. Each object then reports its own stop in the results panel; losing one never stops the others.",
      },
      {
        label: "Shared and per-object settings",
        text: "Template, Search, Min match and Through frame apply to every selected object, but any object can have custom values in the objects chooser, for example a wider search for a faster object.",
      },
      {
        label: "Two marks predict fast motion",
        text: "Mark an object by hand on two consecutive frames and start on the second: the tracker predicts its first step from that motion instead of assuming it starts at rest.",
      },
    ],
    demoLabel: "Track both balls from frame 5",
    async demo(doc) {
      doc.pause();
      prefs.tool = "track";
      await trackBothFromLaunch(doc);
    },
  },
  {
    id: "review-stops",
    number: 16,
    section: "Multi-Object Tracking",
    title: "Review Lost & Converged Markers",
    summary:
      "Both balls were lost at frame 39, right after the bounce. Review jumps to the stop frame with that ball active, so one click re-marks it. Mark both balls there and Track again to finish the clip.",
    targets: ["tracking-results", "tracking-objects"],
    tasks: [
      {
        id: "press-review",
        label: "Press Review next to a stopped ball to jump to its frame",
        check: (doc) => doc.tutorialActivity.reviewedTrackingIssue,
      },
      {
        id: "resume-both",
        label: "Mark both balls on frame 39, then Track again through frame 59",
        check: (doc) =>
          trackedPastBounce(doc, orangeTrackId(doc)) && trackedPastBounce(doc, blueBallId(doc)),
      },
    ],
    notes: [
      {
        label: "Lost",
        text: "No candidate inside the search box scored above Min match. At the bounce each ball ends up more than 48 px from where its steady fall predicted, so Search ±48 px misses it. Search ±68 px tracks straight through.",
      },
      {
        label: "Resuming after a correction",
        text: "The new run starts from rest at your corrected mark. Just after the bounce each ball rises about 21 px per frame, well inside ±48 px, so both reach frame 59.",
      },
      {
        label: "Converged",
        text: "If two markers' matches land within one pixel of each other, both stop before that frame and no duplicate points are written. It usually means the same object was marked twice or a seed was placed on the wrong object.",
      },
      {
        label: "Only objects in the same run are compared",
        text: "A duplicate tracked on its own happily follows the same ball. Watch for two markers stacked on one object, and delete or re-mark the extra one.",
      },
    ],
    demoLabel: "Re-mark frame 39 & resume tracking",
    async demo(doc) {
      doc.pause();
      prefs.tool = "track";
      const ids = await ensureLostAtBounce(doc);
      if (!ids) return;
      const frame = TUTORIAL_SCENE.bounceFrame;
      // Review makes the Orange Ball active on its stop frame
      doc.reviewTrackingStop(ids.orangeId, frame);
      await ensureFrameFull(doc, frame);
      await doc.placeMark({ ...TUTORIAL_SCENE.orangeBouncePx }, false);
      doc.setActiveTrack(ids.blueId);
      await doc.placeMark({ ...TUTORIAL_SCENE.blueBouncePx }, false);
      doc.setActiveTrack(ids.orangeId);
      selectForTracking(doc, [ids.orangeId, ids.blueId], 48);
      await ensureFrameFull(doc, frame);
      await doc.runAutoTrackMany([ids.orangeId, ids.blueId]);
    },
    secondaryDemo: {
      // The duplicate stays on screen so its result can be read; the same button removes it
      label: (doc) =>
        duplicateMarkerId(doc) !== null ? "Remove the duplicate marker" : "Show a converged marker",
      async run(doc) {
        doc.pause();
        prefs.tool = "track";
        const orangeId = orangeTrackId(doc);

        const existing = duplicateMarkerId(doc);
        if (existing !== null) {
          await doc.deleteTrack(existing);
          if (doc.lastTrackingBatch?.tracks.includes(existing)) doc.dismissTrackingResult();
          if (trackById(doc, orangeId)) doc.setActiveTrack(orangeId);
          const selection = doc.trackingSelectionIds.filter((id) => !!trackById(doc, id));
          doc.trackingSelection = selection.length > 0 ? selection : [doc.activeTrackId];
          return `Removed the ${DUPLICATE_NAME.toLowerCase()}. The Orange Ball's points are unchanged.`;
        }

        await ensureCalibrated(doc);
        const clipStart = Math.min(doc.snapshot.clip.start, TUTORIAL_SCENE.orangeLaunchFrame);
        await ensureClipRange(doc, clipStart, TUTORIAL_SCENE.clipEnd);
        if (!trackById(doc, orangeId)) return;
        const frame = TUTORIAL_SCENE.orangeLaunchFrame;

        await ensureFrameFull(doc, frame);
        let seed = trackById(doc, orangeId)?.marks.find((m) => m.frame === frame)?.pixel;
        if (!seed) {
          doc.setActiveTrack(orangeId);
          await doc.placeMark({ ...TUTORIAL_SCENE.orangeLaunchPx }, false);
          seed = TUTORIAL_SCENE.orangeLaunchPx;
        }

        if (!(await doc.addTrack(DUPLICATE_NAME, null))) {
          return "Could not add the duplicate marker, so nothing was tracked.";
        }
        const duplicateId = Math.max(...doc.snapshot.tracks.map((t) => t.id));
        // The same ball marked twice, half a pixel apart
        doc.setActiveTrack(duplicateId);
        await ensureFrameFull(doc, frame);
        await doc.placeMark({ x: seed.x + 0.4, y: seed.y + 0.3 }, false);

        const ids = [orangeId, duplicateId];
        selectForTracking(doc, ids, 48);
        await ensureFrameFull(doc, frame);
        await doc.runAutoTrackMany(ids);

        const batch = doc.lastTrackingBatch;
        const runs = batch && batch.tracks.includes(duplicateId) ? batch.runs : [];
        if (runs.length === 0) return "The run did not start. Remove the duplicate marker and try again.";
        const nameOf = (id: number) => trackById(doc, id)?.name ?? `Object ${id}`;
        const stops = runs.map((r) => `${nameOf(r.track)}: ${describeStop(r, runs, nameOf).title}`);
        const added = totalAccepted(runs);
        return `${stops.join(" · ")}. ${added === 0 ? "No points were added" : `${added} points were added`}. The duplicate's seed stays on frame ${frame} so you can see it; remove it when you are done.`;
      },
    },
  },
  {
    id: "noise-uncertainty",
    number: 17,
    section: "Noise & Uncertainty",
    title: "Noise, Smoothing & ±1σ",
    summary:
      "Every mark carries a little noise, and derivatives amplify it. Trim the clip to the first arc, plot ay(t), then compare the raw values with the smoothed estimates and their ±1σ uncertainty. The Data Table's Smoothed group lists the same values.",
    targets: ["measure-view", "uncertainty"],
    tasks: [
      {
        id: "plot-ay",
        label: "Trim the clip to frames 5–38 and plot ay(t)",
        check: (doc) => doc.primaryQuantity === "ay_t" && doc.snapshot.clip.end <= 38,
      },
      {
        id: "view-both",
        label: "Choose Both in the graph header's Raw / Smoothed / Both control",
        check: (doc) => doc.tutorialActivity.usedSmoothing,
      },
      {
        id: "show-sigma",
        label: "Turn on ±1σ to draw an uncertainty bar on each smoothed point",
        check: (doc) => doc.tutorialActivity.toggledUncertainty,
      },
    ],
    notes: [
      {
        label: "Why raw derivatives are noisy",
        text: "Velocity and acceleration divide small position differences by short time steps, so tiny marking errors grow. Here the automatic noise estimate is only about 0.03 px, yet raw ay still scatters between about −9.6 and −10.0 m/s².",
      },
      {
        label: "Local polynomial smoothing",
        text: "For each frame's acceleration, Rust fits a quadratic to up to 11 neighbouring marks (the window) and reads its curvature at that frame. Mid-flight this gives ay ≈ −9.80 m/s². Near the ends of the clip the window shrinks, and frames without enough neighbours have no value. Velocity is steadier, so it uses every mark between gaps and has a value on every marked frame.",
      },
      {
        label: "What ±1σ means",
        text: "A one-standard-deviation estimate from the noise model: if the model holds, about 68% of such intervals contain the true value. It is not a guaranteed bound, and it covers random marking noise only, not a misplaced ruler or a wrong frame rate.",
      },
      {
        label: "Neighbours share data",
        text: "Adjacent smoothed points reuse most of the same marks, so they are not independent measurements. Don't average them to shrink the uncertainty. Curve fits, intervals, energy and momentum always use the original measurements.",
      },
    ],
    demoLabel: "Show ay(t) smoothed with ±1σ",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true });
      const orangeId = orangeTrackId(doc);
      // Free flight only, so the bounce spike doesn't set the graph's scale
      await ensureClipRange(doc, TUTORIAL_SCENE.orangeLaunchFrame, TUTORIAL_SCENE.bounceFrame - 1);
      showOrangeAcceleration(doc, orangeId);
      prefs.tableGroup = "smoothed";
      if (!isDefaultSettings(doc.measurementSettings)) doc.resetMeasurementSettings();
      if (doc.uncertaintyStyle === "band") doc.uncertaintyStyle = "bars";
      doc.setMeasurementView("both");
      doc.setShowUncertainty(true);
      await ensureFrameFull(doc, 20);
      if (!(await currentMeasurements(doc))) return;

      const spec = measureSpec("ay_t");
      const rows = trackRows(doc.measurements, orangeId);
      if (!spec || !rows || !doc.measurements) return;
      const row =
        rows.find((r) => r.frame === 20 && r.status === "fit") ?? rows.find((r) => r.status === "fit");
      const raw = row ? rawValue(row, spec) : null;
      const smoothed = row ? formatWithSigma(estimateValue(row, spec), sigmaValue(row, spec)) : null;
      if (!row || raw === null || !smoothed) return;
      const unit = lengthUnitLabel(doc.measurements.length_unit, 2);
      return `Frame ${row.frame}: raw ay ${formatSig(raw, 4)} ${unit}; smoothed ${smoothed.text} ${unit} (${row.window_used}-point fit).`;
    },
  },
  {
    id: "smoothing-limits",
    number: 18,
    section: "Noise & Uncertainty",
    title: "When Smoothing Hides Physics",
    summary:
      "Smoothing assumes motion changes gently, but at the frame 38 → 39 bounce it changes abruptly. See how Rust refuses to smooth across the impact, how a looser noise setting smears it, and how a segment break keeps the physics intact.",
    targets: ["measure-view", "measure-settings"],
    tasks: [
      {
        id: "find-held",
        label: "With the clip back at frames 5–59, find the hollow kept-raw points at 37–40 on ay(t)",
        check: (doc) =>
          doc.primaryQuantity === "ay_t" &&
          doc.measurementView !== "raw" &&
          doc.snapshot.clip.start <= 37 &&
          doc.snapshot.clip.end >= 43,
      },
      {
        id: "manual-sigma",
        label: "In Measurement settings, set Position noise to Manual, 0.5 px, and look at frames 40–43",
        check: (doc) => doc.measurementSettings.sigmaMode === "manual",
      },
      {
        id: "add-break",
        label: "Add a segment break at frame 39, the first frame after the bounce",
        check: (doc) => doc.measurementSettings.breaks.includes(TUTORIAL_SCENE.bounceFrame),
      },
    ],
    notes: [
      {
        label: "Kept raw at the bounce",
        text: "With Auto noise, every window touching the bounce fails the residual check, so frames 37–40 keep their raw values (about +62, +104, +71 and −3.4 m/s²) and draw hollow. The spike is real: the bench pushing the ball back up.",
      },
      {
        label: "A looser noise setting smears the impact",
        text: "Manual 0.5 px tells Rust the marks are about 15 times noisier than they are, so fits across the bounce now pass. Frames 40–43 read about −3.4, −7.2, −8.5 and −9.0 m/s² instead of −9.8, and their ±1σ bars don't reach −9.8: σ describes random noise, not a wrong model.",
      },
      {
        label: "Segment breaks",
        text: "A break at frame 39 starts a new segment, so no fit or raw difference spans the bounce. Frames 37–40 sit at segment edges and have no acceleration; from frame 41 on, ay is back near −9.8 m/s².",
      },
      {
        label: "A view, not an edit",
        text: "Window, noise and breaks change only this view, never your marks. Reset to defaults in Measurement settings returns to Auto noise with no breaks.",
      },
    ],
    demoLabel: "Smooth across the bounce (0.5 px)",
    async demo(doc) {
      doc.pause();
      await ensureOrangeTracked(doc, { throughBounce: true });
      const orangeId = orangeTrackId(doc);
      showOrangeAcceleration(doc, orangeId);
      doc.setMeasurementView("both");
      doc.setShowUncertainty(true);
      doc.updateMeasurementSettings(
        { ...defaultMeasurementSettings(), sigmaMode: "manual", positionSigmaPx: LOOSE_SIGMA_PX },
        true
      );
      await ensureFrameFull(doc, 41);
      if (!(await currentMeasurements(doc))) return;
      const ay = smoothedAy(doc, orangeId, [40, 41, 42, 43]);
      if (!ay) return;
      const list = ay.values.map((v) => v.text ?? "no value").join(", ");
      return `Smoothed ay at frames ${frameRange([40, 43])}: ${list} ${ay.unit}.`;
    },
    secondaryDemo: {
      label: "Add a segment break at frame 39",
      async run(doc) {
        doc.pause();
        await ensureOrangeTracked(doc, { throughBounce: true });
        const orangeId = orangeTrackId(doc);
        showOrangeAcceleration(doc, orangeId);
        if (doc.measurementView === "raw") doc.setMeasurementView("both");
        if (!doc.addMeasurementBreak(TUTORIAL_SCENE.bounceFrame)) return;
        await ensureFrameFull(doc, 41);
        if (!(await currentMeasurements(doc))) return;
        const edges = smoothedAy(doc, orangeId, [37, 38, 39, 40]);
        const after = smoothedAy(doc, orangeId, [41, 42, 43]);
        if (!edges || !after) return;
        const blank = edges.values.every((v) => v.est === null);
        const list = after.values.map((v) => v.text ?? "no value").join(", ");
        return `${blank ? "Frames 37–40 now sit at segment edges with no ay. " : ""}Frames ${frameRange([41, 43])} read ${list} ${after.unit}.`;
      },
    },
  },
];
