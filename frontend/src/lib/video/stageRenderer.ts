import type { Calibration, CameraRegion, Clip, Mechanics, Media, Point, Track, View, ViewGuides } from "../adapter/types";
import type { ToolMode } from "../state/prefs.svelte";
import type { AnalysisScope, FrameBufferSlot, RulerDraft, TrackingConfig } from "../state/store.svelte";
import { resolvedSettings, type TrackingOverride } from "../tracking/batch";
import { formatNum } from "../utils/format";
import { readCanvasTheme, trackColor, type CanvasTheme } from "../utils/palette";
import {
  axisDirsImage,
  computeViewport,
  flatSpan,
  imageToCanvas,
  isInsideMedia,
  worldToImagePx,
  type ViewportTransform,
} from "./coords";

export interface StageRenderState {
  media: Media;
  linked: boolean;
  frameBuffer: FrameBufferSlot;
  clip: Clip;
  calibration: Calibration | null;
  draftOriginPx: Point;
  draftAngleRad: number;
  ruler: RulerDraft;
  tracks: Track[];
  activeTrackId: number;
  currentFrame: number;
  hoveredFrame: number | null;
  fitRange: { first: number; last: number } | null;
  trackSeries: Record<number, Mechanics>;
  primarySeries: Mechanics | null;
  analysisScope: AnalysisScope;
  tool: ToolMode;
  trackingConfig: TrackingConfig;
  /**
   * Objects whose template and search windows the Track tool outlines, each in its
   * own color (the video workspace passes the selected objects ready on this frame).
   * Unset: the active object's windows only, as before (the Compare stage).
   */
  trackingTargets?: readonly number[];
  /** Per-object template/search values that replace `trackingConfig` for that object. */
  trackingOverrides?: Readonly<Record<number, TrackingOverride>>;
  /** Objects in a running pass: their windows are drawn dimmed until it finishes. */
  trackingRunIds?: readonly number[];
  showTrajectory: boolean;
  showAxes: boolean;
  showRuler: boolean;
  showGrid: boolean;
  showVectors: boolean;
  showLoupe: boolean;
  zoom: number;
  panX: number;
  panY: number;
  pointerCanvas: Point | null;
  pointerImage: Point | null;
  /** Temporary drag preview overrides for 60 FPS manipulation without backend spam */
  dragMarkPreview: { trackId: number; frame: number; pixel: Point } | null;
  dragRulerPreview: { a: Point; b: Point } | null;
  dragAxesPreview: { origin_px: Point; angle_rad: number } | null;
  /** Set while the lens and angle tool is open: its guides, and the line being drawn. */
  /** The box the shake correction follows, while choosing it. */
  shakeRegion?: { region: CameraRegion; drawing: boolean } | null;
  viewGuides?: { guides: ViewGuides | null; preview: { a: Point; b: Point } | null } | null;
  /**
   * Extra drawing above the measured tracks, inside the media frame (the Compare
   * workspace draws the model's prediction here). Optional: the video workspace
   * leaves it unset.
   */
  overlay?: ((ctx: CanvasRenderingContext2D, vp: ViewportTransform, style: StageOverlayStyle) => void) | null;
}

/** Ink the stage resolved for the current frame, so overlays read the same way. */
export interface StageOverlayStyle {
  /** Video pixels are showing (otherwise the offline paper). */
  videoShown: boolean;
  ink: string;
  halo: string;
  fontSans: string;
  dark: boolean;
}

const TAU = Math.PI * 2;
const SERIF = `"New York", ui-serif, Georgia, serif`;

/** Halo behind ink geometry on the light offline paper. */
const PAPER_HALO = "rgba(255, 255, 255, 0.8)";
/** Halo behind colored trajectories over video or in dark theme. */
const TRACK_HALO = "rgba(0, 0, 0, 0.35)";
/** Separator ring around marks drawn over video. */
const MARK_RING_VIDEO = "rgba(0, 0, 0, 0.55)";

/** Instrument geometry: hairline ink over a halo. */
const LINE = 1.25;
const LINE_ACTIVE = 1.75;
const HALO = 3;
const HALO_ACTIVE = 3.5;

/** Coordinate axes. VideoStage hit-tests the origin at ±15 px and the handle at 105 px along +x. */
const AXIS_ARROW_DIST = 64;
const AXIS_ARROW_DIST_ACTIVE = 82;
const AXIS_ROTATE_HANDLE_DIST = 105;

/** Floating HUD labels */
const HUD_H = 18;
const HUD_PAD_X = 6;
const HUD_GAP = 5;
const HUD_RADIUS = 4;

/** Current-frame reticle ring radius (VideoStage grabs the current mark within 13 px). */
const RETICLE_R = 9;

const LOUPE_RADIUS = 60;
const LOUPE_OFFSET = 92;
const LOUPE_ZOOM = 5;

/** Tick layout along the coordinate axes (reused across frames). */
interface AxisTicks {
  step: number;
  count: number;
  arrowDist: number;
  arrowSize: number;
  /** Rotation handle distance along +x, or 0 when the handle isn't shown */
  handleDist: number;
}

interface StageFonts {
  caption: string;
  hud: string;
  hudSecondary: string;
  math: string;
}

function fontsFor(theme: CanvasTheme): StageFonts {
  return {
    caption: `400 11px ${theme.fontSans}`,
    hud: `500 11px ${theme.fontSans}`,
    hudSecondary: `400 11px ${theme.fontSans}`,
    math: `italic 400 12px ${SERIF}`,
  };
}

export class StageRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private lastViewport: ViewportTransform | null = null;

  // Per-render style, resolved once from the theme and whether video pixels are showing.
  private theme: CanvasTheme = readCanvasTheme();
  private fonts: StageFonts = fontsFor(this.theme);
  private lightPaper = false;
  private ink = "#ffffff";
  private halo = "rgba(0, 0, 0, 0.62)";
  private trackHalo = TRACK_HALO;
  private markRing = MARK_RING_VIDEO;
  private metricGrid = "rgba(255, 255, 255, 0.2)";
  private readonly axisTicks: AxisTicks = { step: 0, count: 0, arrowDist: 0, arrowSize: 0, handleDist: 0 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
  }

  resize(width: number, height: number): void {
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.cssWidth = Math.max(1, Math.floor(width));
    this.cssHeight = Math.max(1, Math.floor(height));
    const backingW = Math.round(this.cssWidth * this.dpr);
    const backingH = Math.round(this.cssHeight * this.dpr);
    if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
      this.canvas.width = backingW;
      this.canvas.height = backingH;
    }
  }

  getViewport(): ViewportTransform | null {
    return this.lastViewport;
  }

  render(s: StageRenderState): void {
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;
    if (w <= 0 || h <= 0) return;

    const theme = readCanvasTheme();
    if (theme !== this.theme) {
      this.theme = theme;
      this.fonts = fontsFor(theme);
    }
    const videoShown = s.linked && s.frameBuffer.canvas !== null;
    this.resolveInk(theme, videoShown);

    const vp = computeViewport(w, h, s.media.width, s.media.height, s.zoom, s.panX, s.panY, 18);
    this.lastViewport = vp;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Stage surround
    ctx.fillStyle = theme.stageBg;
    ctx.fillRect(0, 0, w, h);

    // 2. Media frame: decoded video pixels or the offline paper
    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.offsetX, vp.offsetY, vp.drawWidth, vp.drawHeight);
    ctx.clip();

    if (videoShown && s.frameBuffer.canvas) {
      // Crisp nearest-neighbor when zoomed closely for subpixel marking accuracy
      ctx.imageSmoothingEnabled = vp.scale < 2.2;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        s.frameBuffer.canvas,
        0,
        0,
        s.frameBuffer.canvas.width,
        s.frameBuffer.canvas.height,
        vp.offsetX,
        vp.offsetY,
        vp.drawWidth,
        vp.drawHeight
      );
    } else {
      // The decorative paper grid gives way to the calibrated metric grid
      this.drawOfflinePaper(ctx, vp, s, !(s.showGrid && s.calibration));
    }

    // 3. Optional calibrated metric grid
    const effectiveOrigin = s.dragAxesPreview?.origin_px ?? s.calibration?.origin_px ?? s.draftOriginPx;
    const effectiveAngle = s.dragAxesPreview?.angle_rad ?? s.calibration?.angle_rad ?? s.draftAngleRad;

    if (s.showGrid && s.calibration) {
      this.drawMetricGrid(
        ctx,
        vp,
        effectiveOrigin,
        effectiveAngle,
        s.calibration.pixels_per_meter,
        s.calibration.view
      );
    }

    // 4. Coordinate axes
    // Guides are drawn against the bare picture; nothing may cover the edge being traced
    const bare = !!s.viewGuides;
    if (!bare && (s.showAxes || s.tool === "axes")) {
      this.drawCoordinateAxes(
        ctx,
        vp,
        effectiveOrigin,
        effectiveAngle,
        s.calibration?.pixels_per_meter ?? null,
        s.tool === "axes",
        s.calibration?.view
      );
    }

    // 5. Trajectories, marks, vectors, and center of mass
    if (!bare) this.drawTracks(ctx, vp, s);

    if (!bare && s.analysisScope === "system" && s.calibration && s.primarySeries) {
      this.drawCenterOfMass(ctx, vp, s.calibration, s.primarySeries, s.currentFrame);
    }

    if (s.overlay) {
      ctx.save();
      s.overlay(ctx, vp, { videoShown, ink: this.ink, halo: this.halo, fontSans: theme.fontSans, dark: theme.dark });
      ctx.restore();
    }

    // 6. Assisted tracking template & search window, above the seed mark
    if (s.tool === "track") {
      this.drawTrackingOverlay(ctx, vp, s);
    }

    // 7. Calibration ruler
    if (!bare && (s.showRuler || s.tool === "calibrate")) {
      const a = s.dragRulerPreview?.a ?? s.ruler.a;
      const b = s.dragRulerPreview?.b ?? s.ruler.b;
      this.drawCalibrationRuler(
        ctx,
        vp,
        a,
        b,
        s.ruler.length_m,
        s.calibration !== null,
        s.tool === "calibrate",
        s.calibration?.view
      );
    }

    if (s.shakeRegion) this.drawShakeRegion(ctx, vp, s.shakeRegion.region, s.shakeRegion.drawing);
    if (s.viewGuides) this.drawViewGuides(ctx, vp, s.viewGuides, s.currentFrame);

    if (!videoShown) this.drawOfflineCaption(ctx, vp, s);

    ctx.restore(); // end media clip

    // Hairline frame outline
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      Math.round(vp.offsetX) - 0.5,
      Math.round(vp.offsetY) - 0.5,
      Math.round(vp.drawWidth) + 1,
      Math.round(vp.drawHeight) + 1
    );

    // 8. Precision loupe
    const shouldShowLoupe =
      s.showLoupe &&
      s.pointerCanvas !== null &&
      s.pointerImage !== null &&
      isInsideMedia(s.pointerImage, s.media.width, s.media.height) &&
      (s.tool === "mark" ||
        s.tool === "calibrate" ||
        s.dragMarkPreview !== null ||
        s.dragRulerPreview !== null);

    // Without a decoded frame there is nothing to magnify.
    if (shouldShowLoupe && videoShown && s.pointerCanvas && s.pointerImage) {
      this.drawLoupe(ctx, s, s.pointerCanvas, s.pointerImage, videoShown);
    }

    ctx.restore();
  }

  /**
   * Viewfinder ink: white over a dark halo on video and in dark theme; graphite over a
   * white halo on the light offline paper.
   */
  private resolveInk(theme: CanvasTheme, videoShown: boolean): void {
    const lightPaper = !videoShown && !theme.dark;
    this.lightPaper = lightPaper;
    this.ink = lightPaper ? theme.ink : theme.overlayInk;
    this.halo = lightPaper ? PAPER_HALO : theme.overlayHalo;
    this.trackHalo = lightPaper ? PAPER_HALO : TRACK_HALO;
    this.markRing = lightPaper ? "#ffffff" : videoShown ? MARK_RING_VIDEO : theme.stagePaper;
    this.metricGrid = lightPaper
      ? "rgba(0, 0, 0, 0.09)"
      : videoShown
        ? "rgba(255, 255, 255, 0.22)"
        : "rgba(255, 255, 255, 0.085)";
  }

  // ---------------------------------------------------------------------------
  // Frame background
  // ---------------------------------------------------------------------------

  private drawOfflinePaper(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    s: StageRenderState,
    withGrid: boolean
  ): void {
    const theme = this.theme;
    ctx.fillStyle = theme.stagePaper;
    ctx.fillRect(vp.offsetX, vp.offsetY, vp.drawWidth, vp.drawHeight);
    if (!withGrid) return;

    // 40-pixel drafting grid in image space
    const step = 40;
    ctx.strokeStyle = theme.stagePaperGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < s.media.width; x += step) {
      const cx = Math.round(vp.offsetX + x * vp.scale) + 0.5;
      ctx.moveTo(cx, vp.offsetY);
      ctx.lineTo(cx, vp.offsetY + vp.drawHeight);
    }
    for (let y = step; y < s.media.height; y += step) {
      const cy = Math.round(vp.offsetY + y * vp.scale) + 0.5;
      ctx.moveTo(vp.offsetX, cy);
      ctx.lineTo(vp.offsetX + vp.drawWidth, cy);
    }
    ctx.stroke();
  }

  /** Quiet caption on the offline paper, drawn above overlays with a paper halo. */
  private drawOfflineCaption(ctx: CanvasRenderingContext2D, vp: ViewportTransform, s: StageRenderState): void {
    const theme = this.theme;
    const label = s.linked ? "Loading frame…" : `No video linked · ${s.media.width} × ${s.media.height}`;
    const x = Math.round(vp.offsetX) + 10;
    const y = Math.round(vp.offsetY) + 9;
    ctx.font = this.fonts.caption;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme.stagePaper;
    ctx.strokeText(label, x, y);
    ctx.fillStyle = theme.axisText;
    ctx.fillText(label, x, y);
  }

  private drawMetricGrid(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    originPx: Point,
    angleRad: number,
    ppm: number,
    view: View | undefined
  ): void {
    // Choose a clean meter spacing so grid lines are ~50–100 CSS px apart
    const pxPerMeterCss = ppm * vp.scale;
    const candidates = [0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10];
    let spacingM = 0.2;
    for (const c of candidates) {
      if (c * pxPerMeterCss >= 48) {
        spacingM = c;
        break;
      }
    }
    const step = spacingM * pxPerMeterCss;
    if (!(step > 0)) return;
    if (view) {
      this.drawBentGrid(ctx, vp, { origin_px: originPx, angle_rad: angleRad, pixels_per_meter: ppm, view }, spacingM);
      return;
    }

    const ox = vp.offsetX + originPx.x * vp.scale;
    const oy = vp.offsetY + originPx.y * vp.scale;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    // +x and +y world directions on screen (y down)
    const xdx = cos;
    const xdy = -sin;
    const ydx = -sin;
    const ydy = -cos;

    // Farthest frame corner from the origin bounds how many lines are visible
    const left = vp.offsetX - ox;
    const right = vp.offsetX + vp.drawWidth - ox;
    const top = vp.offsetY - oy;
    const bottom = vp.offsetY + vp.drawHeight - oy;
    const reach = Math.sqrt(Math.max(left * left, right * right) + Math.max(top * top, bottom * bottom));
    const count = Math.min(160, Math.ceil(reach / step));
    const aligned = Math.abs(sin) < 1e-9 || Math.abs(cos) < 1e-9;

    ctx.strokeStyle = this.metricGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -count; i <= count; i++) {
      if (i === 0) continue;
      const d = i * step;
      // Line parallel to +y through a point on the x axis
      let px = ox + xdx * d;
      let py = oy + xdy * d;
      if (aligned) {
        px = Math.round(px) + 0.5;
        py = Math.round(py) + 0.5;
      }
      ctx.moveTo(px - ydx * reach, py - ydy * reach);
      ctx.lineTo(px + ydx * reach, py + ydy * reach);
      // Line parallel to +x through a point on the y axis
      let qx = ox + ydx * d;
      let qy = oy + ydy * d;
      if (aligned) {
        qx = Math.round(qx) + 0.5;
        qy = Math.round(qy) + 0.5;
      }
      ctx.moveTo(qx - xdx * reach, qy - xdy * reach);
      ctx.lineTo(qx + xdx * reach, qy + xdy * reach);
    }
    ctx.stroke();
  }

  /** Lines that are straight and evenly spaced in the scene, as the lens and angle show them. */
  private drawBentGrid(ctx: CanvasRenderingContext2D, vp: ViewportTransform, cal: Calibration, spacingM: number): void {
    const count = Math.min(160, Math.ceil(this.reachPx(vp, cal) / cal.pixels_per_meter / spacingM));
    const pieces = 32;
    ctx.strokeStyle = this.metricGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -count; i <= count; i++) {
      if (i === 0) continue;
      for (const vertical of [true, false]) {
        for (let j = 0; j <= pieces; j++) {
          const along = count * spacingM * ((2 * j) / pieces - 1);
          const at = vertical ? { x: i * spacingM, y: along } : { x: along, y: i * spacingM };
          const p = imageToCanvas(worldToImagePx(at, cal), vp);
          if (j === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
      }
    }
    ctx.stroke();
  }

  /** Farthest picture corner from the origin, in flat pixels. */
  private reachPx(vp: ViewportTransform, cal: Calibration): number {
    const w = vp.drawWidth / vp.scale;
    const h = vp.drawHeight / vp.scale;
    return Math.max(
      ...[[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => flatSpan(cal.origin_px, { x: x!, y: y! }, cal.view))
    );
  }

  // ---------------------------------------------------------------------------
  // Coordinate axes
  // ---------------------------------------------------------------------------

  private drawCoordinateAxes(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    originPx: Point,
    angleRad: number,
    ppm: number | null,
    interactive: boolean,
    view: View | undefined
  ): void {
    const ox = vp.offsetX + originPx.x * vp.scale;
    const oy = vp.offsetY + originPx.y * vp.scale;
    const dirs = axisDirsImage(angleRad, view, originPx);
    const xdx = dirs.x.x;
    const xdy = dirs.x.y;
    const ydx = dirs.y.x;
    const ydy = dirs.y.y;
    const cal = view && ppm !== null ? { origin_px: originPx, angle_rad: angleRad, pixels_per_meter: ppm, view } : null;
    const trace = () =>
      cal
        ? this.pathBentAxes(ctx, vp, cal, gap, ticks)
        : this.pathAxes(ctx, ox, oy, xdx, xdy, ydx, ydy, extent, gap, ticks);
    const extent = Math.hypot(vp.drawWidth, vp.drawHeight) * 1.4 + Math.hypot(vp.offsetX - ox, vp.offsetY - oy);

    const lw = interactive ? LINE_ACTIVE : LINE;
    const hw = interactive ? HALO_ACTIVE : HALO;
    const ringR = interactive ? 6.5 : 4.5;
    // Lines stop short of the origin ring so the origin pixel stays visible
    const gap = ringR + lw * 0.5;
    const arrowDist = interactive ? AXIS_ARROW_DIST_ACTIVE : AXIS_ARROW_DIST;
    const arrowSize = interactive ? 7 : 6;

    // Tick spacing in calibrated meters
    let tickStep = 0;
    if (ppm !== null) {
      const tickStepM = ppm * vp.scale >= 120 ? 0.2 : ppm * vp.scale >= 50 ? 0.5 : 1;
      const css = tickStepM * ppm * vp.scale;
      if (css >= 16) tickStep = css;
    }

    // Ticks run to the farthest frame corner
    let tickCount = 0;
    if (tickStep > 0) {
      const left = vp.offsetX - ox;
      const right = vp.offsetX + vp.drawWidth - ox;
      const top = vp.offsetY - oy;
      const bottom = vp.offsetY + vp.drawHeight - oy;
      const reach = Math.sqrt(Math.max(left * left, right * right) + Math.max(top * top, bottom * bottom));
      tickCount = Math.min(200, Math.ceil(reach / tickStep));
    }
    const ticks = this.axisTicks;
    ticks.step = tickStep;
    ticks.count = tickCount;
    ticks.arrowDist = arrowDist;
    ticks.arrowSize = arrowSize;
    ticks.handleDist = interactive ? AXIS_ROTATE_HANDLE_DIST : 0;

    const hx = ox + xdx * AXIS_ROTATE_HANDLE_DIST;
    const hy = oy + xdy * AXIS_ROTATE_HANDLE_DIST;
    const handleAngle = Math.atan2(xdy, xdx);

    ctx.save();
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";

    // Halo pass (everything), then ink pass, so no halo ever covers ink.
    ctx.strokeStyle = this.halo;
    ctx.fillStyle = this.halo;
    ctx.lineWidth = hw;
    trace();
    ctx.stroke();
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    this.pathArrowhead(ctx, ox + xdx * arrowDist, oy + xdy * arrowDist, xdx, xdy, arrowSize);
    this.pathArrowhead(ctx, ox + ydx * arrowDist, oy + ydy * arrowDist, ydx, ydy, arrowSize);
    ctx.stroke();
    ctx.lineWidth = hw;
    ctx.beginPath();
    ctx.arc(ox, oy, ringR, 0, TAU);
    ctx.stroke();
    if (interactive) {
      ctx.beginPath();
      ctx.arc(hx, hy, 6.5, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 3;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.arc(ox, oy, AXIS_ROTATE_HANDLE_DIST, handleAngle - 0.36, handleAngle + 0.36);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Ink pass
    ctx.strokeStyle = this.ink;
    ctx.fillStyle = this.ink;
    ctx.lineWidth = lw;
    trace();
    ctx.stroke();
    ctx.beginPath();
    this.pathArrowhead(ctx, ox + xdx * arrowDist, oy + xdy * arrowDist, xdx, xdy, arrowSize);
    this.pathArrowhead(ctx, ox + ydx * arrowDist, oy + ydy * arrowDist, ydx, ydy, arrowSize);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ox, oy, ringR, 0, TAU);
    ctx.stroke();

    if (interactive) {
      // Faint dashed arc through the handle suggests rotation
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.arc(ox, oy, AXIS_ROTATE_HANDLE_DIST, handleAngle - 0.36, handleAngle + 0.36);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, TAU);
      ctx.fill();
    }

    // Axis names in math italics, set beside each arrowhead
    const labelOut = arrowDist + 2;
    this.drawMathLabel(ctx, "x", ox + xdx * labelOut - ydx * 12, oy + xdy * labelOut - ydy * 12, this.ink);
    this.drawMathLabel(ctx, "y", ox + ydx * labelOut + xdx * 12, oy + ydy * labelOut + xdy * 12, this.ink);

    ctx.restore();
  }

  private pathAxes(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    xdx: number,
    xdy: number,
    ydx: number,
    ydy: number,
    extent: number,
    gap: number,
    ticks: AxisTicks
  ): void {
    ctx.beginPath();
    ctx.moveTo(ox - xdx * extent, oy - xdy * extent);
    ctx.lineTo(ox - xdx * gap, oy - xdy * gap);
    ctx.moveTo(ox + xdx * gap, oy + xdy * gap);
    ctx.lineTo(ox + xdx * extent, oy + xdy * extent);
    ctx.moveTo(ox - ydx * extent, oy - ydy * extent);
    ctx.lineTo(ox - ydx * gap, oy - ydy * gap);
    ctx.moveTo(ox + ydx * gap, oy + ydy * gap);
    ctx.lineTo(ox + ydx * extent, oy + ydy * extent);

    const step = ticks.step;
    if (step > 0) {
      const t = 3;
      // Ticks give way to the arrowheads and the rotation handle so neither reads as a blob
      const arrowMid = ticks.arrowDist - ticks.arrowSize / 2;
      const arrowClear = ticks.arrowSize / 2 + 3;
      for (let k = -ticks.count; k <= ticks.count; k++) {
        if (k === 0) continue;
        const d = k * step;
        const nearArrow = d > 0 && Math.abs(d - arrowMid) < arrowClear;
        const nearHandle = ticks.handleDist > 0 && Math.abs(d - ticks.handleDist) < 9;
        if (!nearArrow && !nearHandle) {
          const tx = ox + xdx * d;
          const ty = oy + xdy * d;
          ctx.moveTo(tx - ydx * t, ty - ydy * t);
          ctx.lineTo(tx + ydx * t, ty + ydy * t);
        }
        if (!nearArrow) {
          const ux = ox + ydx * d;
          const uy = oy + ydy * d;
          ctx.moveTo(ux - xdx * t, uy - xdy * t);
          ctx.lineTo(ux + xdx * t, uy + xdy * t);
        }
      }
    }
  }

  /** `pathAxes` through the lens and angle, so a tick marks the same distance everywhere. */
  private pathBentAxes(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    cal: Calibration,
    gap: number,
    ticks: AxisTicks
  ): void {
    const unit = cal.pixels_per_meter * vp.scale;
    const reach = this.reachPx(vp, cal) * vp.scale;
    const pieces = 40;
    ctx.beginPath();
    for (const alongX of [true, false]) {
      const at = (d: number) =>
        imageToCanvas(worldToImagePx(alongX ? { x: d / unit, y: 0 } : { x: 0, y: d / unit }, cal), vp);
      for (const side of [-1, 1]) {
        for (let j = 0; j <= pieces; j++) {
          const p = at(side * (gap + ((reach - gap) * j) / pieces));
          if (j === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
      }
      for (let k = -ticks.count; k <= ticks.count && ticks.step > 0; k++) {
        const d = k * ticks.step;
        const arrowClear = ticks.arrowSize / 2 + 3;
        if (k === 0 || (d > 0 && Math.abs(d - ticks.arrowDist + ticks.arrowSize / 2) < arrowClear)) continue;
        if (alongX && ticks.handleDist > 0 && Math.abs(d - ticks.handleDist) < 9) continue;
        const p = at(d);
        const q = at(d + 1);
        const n = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const tx = (-(q.y - p.y) / n) * 3;
        const ty = ((q.x - p.x) / n) * 3;
        ctx.moveTo(p.x - tx, p.y - ty);
        ctx.lineTo(p.x + tx, p.y + ty);
      }
    }
  }

  /** The picture outside the box fades, since the scan ignores it. */
  private drawShakeRegion(ctx: CanvasRenderingContext2D, vp: ViewportTransform, r: CameraRegion, drawing: boolean): void {
    const { x, y } = imageToCanvas(r, vp);
    const w = r.width * vp.scale;
    const h = r.height * vp.scale;
    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
    ctx.beginPath();
    ctx.rect(vp.offsetX, vp.offsetY, vp.drawWidth, vp.drawHeight);
    ctx.rect(x, y, w, h);
    ctx.fill("evenodd");
    for (const halo of [true, false]) {
      ctx.strokeStyle = halo ? this.halo : this.ink;
      ctx.lineWidth = halo ? HALO : LINE;
      ctx.setLineDash(drawing && !halo ? [5, 4] : []);
      ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Lens and angle guides
  // ---------------------------------------------------------------------------

  /** Traced edges and repeated lengths. Those from other frames stay visible but dimmed. */
  private drawViewGuides(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    { guides, preview }: NonNullable<StageRenderState["viewGuides"]>,
    currentFrame: number
  ): void {
    const line = (points: Point[], caps: boolean, dashed: boolean) => {
      const at = points.map((p) => imageToCanvas(p, vp));
      const first = at[0]!;
      const last = at[at.length - 1]!;
      const n = Math.hypot(last.x - first.x, last.y - first.y) || 1;
      const nx = (-(last.y - first.y) / n) * 6;
      const ny = ((last.x - first.x) / n) * 6;
      for (const halo of [true, false]) {
        ctx.strokeStyle = halo ? this.halo : this.ink;
        ctx.lineWidth = halo ? HALO : LINE;
        ctx.setLineDash(dashed ? [5, 4] : []);
        ctx.beginPath();
        at.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.setLineDash([]);
        if (!caps) continue;
        ctx.beginPath();
        for (const p of [first, last]) {
          ctx.moveTo(p.x - nx, p.y - ny);
          ctx.lineTo(p.x + nx, p.y + ny);
        }
        ctx.stroke();
      }
      return { x: (first.x + last.x) / 2, y: Math.min(at[at.length >> 1]!.y, (first.y + last.y) / 2) - HUD_H };
    };

    ctx.save();
    ctx.lineJoin = "round";
    const all = [
      ...(guides?.edges ?? []).map((g, i) => ({ frame: g.frame, points: g.points, caps: false, name: `Edge ${i + 1}` })),
      ...(guides?.lengths ?? []).map((g, i) => ({ frame: g.frame, points: [g.a, g.b], caps: true, name: `Length ${i + 1}` })),
    ];
    for (const g of all) {
      ctx.globalAlpha = g.frame === currentFrame ? 1 : 0.45;
      const label = line(g.points, g.caps, false);
      this.drawHudLabel(ctx, g.name, null, label.x, label.y);
    }
    ctx.globalAlpha = 1;
    if (preview) line([preview.a, preview.b], true, true);
    ctx.restore();
  }

  /** Adds a closed arrowhead sub-path with its tip at (tx, ty) pointing along (dx, dy). */
  private pathArrowhead(
    ctx: CanvasRenderingContext2D,
    tx: number,
    ty: number,
    dx: number,
    dy: number,
    size: number
  ): void {
    const half = size * 0.46;
    const bx = tx - dx * size;
    const by = ty - dy * size;
    ctx.moveTo(tx, ty);
    ctx.lineTo(bx - dy * half, by + dx * half);
    ctx.lineTo(bx + dy * half, by - dx * half);
    ctx.closePath();
  }

  // ---------------------------------------------------------------------------
  // Calibration ruler
  // ---------------------------------------------------------------------------

  private drawCalibrationRuler(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    aPx: Point,
    bPx: Point,
    lengthM: number,
    isCalibrated: boolean,
    interactive: boolean,
    view: View | undefined
  ): void {
    const ax = vp.offsetX + aPx.x * vp.scale;
    const ay = vp.offsetY + aPx.y * vp.scale;
    const bx = vp.offsetX + bPx.x * vp.scale;
    const by = vp.offsetY + bPx.y * vp.scale;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;

    const lw = interactive ? LINE_ACTIVE : LINE;
    const hw = interactive ? HALO_ACTIVE : HALO;
    const ringR = 7;
    // Keep the ring interiors clear so the endpoint pixels stay visible
    const inset = interactive ? ringR : 0;
    const hasShaft = len > inset * 2 + 2;
    const dash = isCalibrated ? null : [5, 4];

    ctx.save();
    ctx.lineCap = "butt";

    for (let pass = 0; pass < 2; pass++) {
      const isHalo = pass === 0;
      ctx.strokeStyle = isHalo ? this.halo : this.ink;
      ctx.fillStyle = isHalo ? this.halo : this.ink;

      // Shaft
      if (hasShaft) {
        ctx.lineWidth = isHalo ? hw : lw;
        if (dash) ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(ax + ux * inset, ay + uy * inset);
        ctx.lineTo(bx - ux * inset, by - uy * inset);
        ctx.stroke();
        if (dash) ctx.setLineDash([]);
      }

      // Perpendicular end caps (outside the rings while editing)
      ctx.lineWidth = isHalo ? hw : lw;
      ctx.beginPath();
      if (interactive) {
        const c0 = ringR + 2;
        const c1 = ringR + 6;
        for (let e = 0; e < 2; e++) {
          const px = e === 0 ? ax : bx;
          const py = e === 0 ? ay : by;
          ctx.moveTo(px + nx * c0, py + ny * c0);
          ctx.lineTo(px + nx * c1, py + ny * c1);
          ctx.moveTo(px - nx * c0, py - ny * c0);
          ctx.lineTo(px - nx * c1, py - ny * c1);
        }
      } else {
        const c = 5;
        ctx.moveTo(ax - nx * c, ay - ny * c);
        ctx.lineTo(ax + nx * c, ay + ny * c);
        ctx.moveTo(bx - nx * c, by - ny * c);
        ctx.lineTo(bx + nx * c, by + ny * c);
      }
      ctx.stroke();

      // Open endpoint rings with a fine center dot
      if (interactive) {
        ctx.lineWidth = isHalo ? hw : lw;
        ctx.beginPath();
        ctx.arc(ax, ay, ringR, 0, TAU);
        ctx.moveTo(bx + ringR, by);
        ctx.arc(bx, by, ringR, 0, TAU);
        ctx.stroke();
        const dotR = isHalo ? 1.9 : 1;
        ctx.beginPath();
        ctx.arc(ax, ay, dotR, 0, TAU);
        ctx.moveTo(bx + dotR, by);
        ctx.arc(bx, by, dotR, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // HUD readout off the midpoint, along the normal on the lower side
    const spanPx = flatSpan(aPx, bPx, view);
    const primary = `${formatNum(lengthM, 3)} m`;
    const secondary = isCalibrated
      ? `${formatNum(spanPx / Math.max(1e-6, lengthM), 1)} px/m`
      : `${Math.round(spanPx)} px — press Apply`;
    const labelW = this.hudWidth(ctx, primary, secondary);
    let sx = nx;
    let sy = ny;
    if (sy < 0 || (Math.abs(sy) < 1e-6 && sx < 0)) {
      sx = -sx;
      sy = -sy;
    }
    const reachN = Math.abs(sx) * labelW * 0.5 + Math.abs(sy) * HUD_H * 0.5;
    const off = (interactive ? 12 : 9) + reachN;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    let lx = mx + sx * off;
    let ly = my + sy * off;
    const frameBottom = vp.offsetY + vp.drawHeight;
    if (ly + HUD_H / 2 > Math.min(frameBottom, this.cssHeight) - 4) {
      lx = mx - sx * off;
      ly = my - sy * off;
    }
    this.drawHudLabel(ctx, primary, secondary, lx, ly);
  }

  // ---------------------------------------------------------------------------
  // Assisted tracking
  // ---------------------------------------------------------------------------

  private drawTrackingOverlay(ctx: CanvasRenderingContext2D, vp: ViewportTransform, s: StageRenderState): void {
    if (s.trackingTargets === undefined) {
      this.drawTrackingWindows(ctx, vp, s, s.activeTrackId, s.trackingConfig.radius, s.trackingConfig.search, null, true);
      return;
    }

    // While a pass runs, its objects keep their (dimmed) windows on the start frame
    const running = s.trackingRunIds !== undefined && s.trackingRunIds.length > 0;
    const ids = running ? s.trackingRunIds! : s.trackingTargets;
    if (ids.length === 0) return;
    const shown = s.tracks.filter((t) => ids.includes(t.id));
    if (shown.length === 0) return;
    // One object alone keeps the familiar ink windows; several are told apart by color
    const colored = shown.length > 1 || shown[0]!.id !== s.activeTrackId;
    const captionId = shown.some((t) => t.id === s.activeTrackId) ? s.activeTrackId : shown[0]!.id;
    // The caption's object draws last, on top of its neighbours
    shown.sort((a, b) => Number(a.id === captionId) - Number(b.id === captionId));

    ctx.save();
    if (running) ctx.globalAlpha = 0.45;
    for (const track of shown) {
      const r = resolvedSettings(s.trackingConfig, s.trackingOverrides?.[track.id], s.clip);
      const color = colored ? trackColor(track.id, this.theme.dark) : null;
      this.drawTrackingWindows(ctx, vp, s, track.id, r.radius, r.search, color, !running && track.id === captionId);
    }
    ctx.restore();
  }

  /** Template (solid) and search (dashed) windows around one object's mark on this frame. */
  private drawTrackingWindows(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    s: StageRenderState,
    trackId: number,
    radius: number,
    searchRadius: number,
    color: string | null,
    withCaption: boolean
  ): void {
    let seed: Point | null = null;
    for (const track of s.tracks) {
      if (track.id !== trackId) continue;
      for (const m of track.marks) {
        if (m.frame === s.currentFrame) {
          seed = m.pixel;
          break;
        }
      }
      break;
    }
    if (!seed) return;

    const cx = vp.offsetX + seed.x * vp.scale;
    const cy = vp.offsetY + seed.y * vp.scale;
    const tpl = radius * vp.scale;
    const search = searchRadius * vp.scale;

    ctx.save();
    ctx.lineJoin = "miter";
    for (let pass = 0; pass < 2; pass++) {
      const isHalo = pass === 0;
      ctx.strokeStyle = isHalo ? this.halo : (color ?? this.ink);
      ctx.lineWidth = isHalo ? HALO : LINE;
      // Search window: dashed
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(cx - search, cy - search, search * 2, search * 2);
      ctx.setLineDash([]);
      // Template: solid
      ctx.strokeRect(cx - tpl, cy - tpl, tpl * 2, tpl * 2);
    }
    ctx.restore();

    if (!withCaption) return;
    // Caption under the search window (the axis names usually sit above a seed at the origin)
    const primary = `Template ±${radius} px`;
    const secondary = `· Search ±${searchRadius} px`;
    const halfW = this.hudWidth(ctx, primary, secondary) / 2;
    const below = cy + search + 8 + HUD_H / 2;
    const frameBottom = Math.min(vp.offsetY + vp.drawHeight, this.cssHeight);
    const ly = below + HUD_H / 2 < frameBottom - 4 ? below : cy - search - 8 - HUD_H / 2;
    const lx = Math.max(vp.offsetX + halfW + 4, Math.min(vp.offsetX + vp.drawWidth - halfW - 4, cx));
    this.drawHudLabel(ctx, primary, secondary, lx, ly);
  }

  // ---------------------------------------------------------------------------
  // Tracks
  // ---------------------------------------------------------------------------

  private drawTracks(ctx: CanvasRenderingContext2D, vp: ViewportTransform, s: StageRenderState): void {
    const theme = this.theme;
    const sc = vp.scale;
    const offX = vp.offsetX;
    const offY = vp.offsetY;
    const drag = s.dragMarkPreview;
    const fit = s.fitRange;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const track of s.tracks) {
      const isActive = track.id === s.activeTrackId;
      const color = trackColor(track.id, theme.dark);
      const dragFrame = drag && drag.trackId === track.id ? drag.frame : null;
      const marks = track.marks;

      // Trajectory polyline (breaks across non-adjacent frame gaps)
      if (s.showTrajectory && marks.length >= 2) {
        // Keep the active reticle's interior clear so the marked pixel stays visible
        let clipped = false;
        if (isActive) {
          for (const m of marks) {
            if (m.frame !== s.currentFrame) continue;
            const p = m.frame === dragFrame && drag ? drag.pixel : m.pixel;
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, this.cssWidth, this.cssHeight);
            ctx.arc(offX + p.x * sc, offY + p.y * sc, RETICLE_R, 0, TAU);
            ctx.clip("evenodd");
            clipped = true;
            break;
          }
        }
        ctx.beginPath();
        let started = false;
        let prevFrame = -999999;
        for (const m of marks) {
          const p = m.frame === dragFrame && drag ? drag.pixel : m.pixel;
          const px = offX + p.x * sc;
          const py = offY + p.y * sc;
          if (!started || m.frame - prevFrame !== s.clip.stride) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
          prevFrame = m.frame;
        }
        ctx.globalAlpha = isActive ? 1 : 0.6;
        ctx.strokeStyle = this.trackHalo;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.globalAlpha = isActive ? 0.85 : 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (clipped) ctx.restore();
      }

      // Marks
      let currentX = 0;
      let currentY = 0;
      let hasCurrent = false;
      for (const m of marks) {
        const p = m.frame === dragFrame && drag ? drag.pixel : m.pixel;
        const px = offX + p.x * sc;
        const py = offY + p.y * sc;
        const isCurrent = m.frame === s.currentFrame;
        if (isCurrent) {
          currentX = px;
          currentY = py;
          hasCurrent = true;
          if (isActive) continue; // the reticle replaces the dot
        }

        const outsideFit = isActive && fit !== null && (m.frame < fit.first || m.frame > fit.last);
        ctx.globalAlpha = !isActive ? 0.6 : outsideFit ? 0.4 : 1;

        if (m.frame === s.hoveredFrame && !isCurrent) {
          ctx.lineWidth = 3;
          ctx.strokeStyle = this.trackHalo;
          ctx.beginPath();
          ctx.arc(px, py, 8, 0, TAU);
          ctx.stroke();
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = color;
          ctx.stroke();
        }

        const score = track.automatic[String(m.frame)];
        if (score !== undefined) {
          // Auto-tracked: diamond, ringed in status color when the match is weak
          const weak = score < 0.72;
          const ring = weak ? (score < 0.6 ? theme.err : theme.warn) : this.markRing;
          const r = 4.4;
          ctx.fillStyle = ring;
          this.pathDiamond(ctx, px, py, r + (weak ? 2.6 : 2.1));
          ctx.fill();
          ctx.fillStyle = color;
          this.pathDiamond(ctx, px, py, r);
          ctx.fill();
        } else {
          ctx.fillStyle = this.markRing;
          ctx.beginPath();
          ctx.arc(px, py, 5, 0, TAU);
          ctx.fill();
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      if (hasCurrent) {
        if (isActive) {
          this.drawReticle(ctx, currentX, currentY, color);
        } else {
          ctx.globalAlpha = 0.75;
          ctx.lineWidth = 3;
          ctx.strokeStyle = this.trackHalo;
          ctx.beginPath();
          ctx.arc(currentX, currentY, 6.5, 0, TAU);
          ctx.stroke();
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = color;
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(currentX, currentY, 2.5, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // Velocity & acceleration at the current frame (values from the backend)
      if (s.showVectors && s.calibration && hasCurrent) {
        this.drawVectors(ctx, vp, s, s.trackSeries[track.id], s.calibration, currentX, currentY, color);
      }
    }

    ctx.restore();
  }

  private pathDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }

  /** Current-frame reticle: ring, four outside ticks, and a fine center dot. */
  private drawReticle(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
    const r = RETICLE_R;
    const t0 = r + 2;
    const t1 = r + 6;
    ctx.lineCap = "butt";
    for (let pass = 0; pass < 2; pass++) {
      const isHalo = pass === 0;
      ctx.strokeStyle = isHalo ? this.halo : color;
      ctx.lineWidth = isHalo ? HALO_ACTIVE : LINE_ACTIVE;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.moveTo(x - t1, y);
      ctx.lineTo(x - t0, y);
      ctx.moveTo(x + t0, y);
      ctx.lineTo(x + t1, y);
      ctx.moveTo(x, y - t1);
      ctx.lineTo(x, y - t0);
      ctx.moveTo(x, y + t0);
      ctx.lineTo(x, y + t1);
      ctx.stroke();
    }
    ctx.lineCap = "round";
    // On the light paper a white dot would vanish; use the track color there.
    ctx.fillStyle = this.lightPaper ? "#ffffff" : this.halo;
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = this.lightPaper ? color : "#ffffff";
    ctx.beginPath();
    ctx.arc(x, y, 1.25, 0, TAU);
    ctx.fill();
  }

  private drawVectors(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    s: StageRenderState,
    mech: Mechanics | undefined,
    cal: Calibration,
    ox: number,
    oy: number,
    color: string
  ): void {
    if (!mech) return;
    let sample: Mechanics["samples"][number] | null = null;
    let maxSpeed = 0.1;
    let maxAcc = 0.1;
    for (const row of mech.samples) {
      if (row.frame === s.currentFrame) sample = row;
      const sp = row.speed_m_s ?? 0;
      if (sp > maxSpeed) maxSpeed = sp;
      const acc = row.acceleration_m_s2;
      if (acc) {
        const am = Math.hypot(acc.x, acc.y);
        if (am > maxAcc) maxAcc = am;
      }
    }
    if (!sample) return;

    const at = { x: (ox - vp.offsetX) / vp.scale, y: (oy - vp.offsetY) / vp.scale };
    const dirs = axisDirsImage(cal.angle_rad, cal.view, at);
    const xdx = dirs.x.x;
    const xdy = dirs.x.y;
    const ydx = dirs.y.x;
    const ydy = dirs.y.y;

    if (sample.velocity_m_s) {
      const k = 72 / maxSpeed;
      const vx = sample.velocity_m_s.x;
      const vy = sample.velocity_m_s.y;
      this.drawVectorArrow(ctx, ox, oy, ox + (vx * xdx + vy * ydx) * k, oy + (vx * xdy + vy * ydy) * k, color, "v", false);
    }
    if (sample.acceleration_m_s2) {
      const k = 56 / maxAcc;
      const ax = sample.acceleration_m_s2.x;
      const ay = sample.acceleration_m_s2.y;
      this.drawVectorArrow(ctx, ox, oy, ox + (ax * xdx + ay * ydx) * k, oy + (ax * xdy + ay * ydy) * k, color, "a", true);
    }
  }

  private drawVectorArrow(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    ex: number,
    ey: number,
    color: string,
    label: string,
    dashed: boolean
  ): void {
    const dx = ex - sx;
    const dy = ey - sy;
    const len = Math.hypot(dx, dy);
    if (len < 6) return;
    const ux = dx / len;
    const uy = dy / len;
    const head = 7;
    // Start just outside the reticle ring so the marked pixel stays clear
    const start = Math.max(0, Math.min(len - head - 4, RETICLE_R + 2));
    const shaftEnd = len - head * 0.7;

    ctx.save();
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    for (let pass = 0; pass < 2; pass++) {
      const isHalo = pass === 0;
      ctx.strokeStyle = isHalo ? this.halo : color;
      ctx.fillStyle = color;
      if (shaftEnd > start) {
        ctx.lineWidth = isHalo ? HALO_ACTIVE : LINE_ACTIVE;
        if (dashed) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx + ux * start, sy + uy * start);
        ctx.lineTo(sx + ux * shaftEnd, sy + uy * shaftEnd);
        ctx.stroke();
        if (dashed) ctx.setLineDash([]);
      }
      ctx.beginPath();
      this.pathArrowhead(ctx, ex, ey, ux, uy, head);
      if (isHalo) {
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else {
        ctx.fill();
      }
    }
    ctx.restore();

    this.drawMathLabel(ctx, label, ex + ux * 10, ey + uy * 10, color);
  }

  // ---------------------------------------------------------------------------
  // Center of mass
  // ---------------------------------------------------------------------------

  private drawCenterOfMass(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    cal: Calibration,
    series: Mechanics,
    currentFrame: number
  ): void {
    ctx.save();
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";

    // Dashed trail of center-of-mass positions
    ctx.beginPath();
    let started = false;
    let curX = 0;
    let curY = 0;
    let hasCurrent = false;
    for (const row of series.samples) {
      const p = row.position_m;
      if (!p) {
        started = false;
        continue;
      }
      const { x, y } = imageToCanvas(worldToImagePx(p, cal), vp);
      if (row.frame === currentFrame) {
        curX = x;
        curY = y;
        hasCurrent = true;
      }
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = this.halo;
    ctx.lineWidth = HALO;
    ctx.stroke();
    ctx.strokeStyle = this.ink;
    ctx.lineWidth = LINE;
    ctx.stroke();
    ctx.setLineDash([]);

    if (hasCurrent) {
      // Classic quartered-circle center-of-mass symbol
      const r = 7;
      ctx.fillStyle = this.halo;
      ctx.beginPath();
      ctx.arc(curX, curY, r + 2, 0, TAU);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(curX, curY, r, 0, TAU);
      ctx.fill();
      ctx.fillStyle = "#1d1d1f";
      ctx.beginPath();
      ctx.moveTo(curX, curY);
      ctx.arc(curX, curY, r, -Math.PI / 2, 0);
      ctx.closePath();
      ctx.moveTo(curX, curY);
      ctx.arc(curX, curY, r, Math.PI / 2, Math.PI);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#1d1d1f";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(curX, curY, r, 0, TAU);
      ctx.stroke();
      ctx.restore();
      this.drawHudLabel(ctx, "CM", null, curX, curY - r - 6 - HUD_H / 2);
      return;
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Loupe
  // ---------------------------------------------------------------------------

  private drawLoupe(
    ctx: CanvasRenderingContext2D,
    s: StageRenderState,
    pointerCanvas: Point,
    pointerImage: Point,
    videoShown: boolean
  ): void {
    const theme = this.theme;
    const radius = LOUPE_RADIUS;
    let cx = pointerCanvas.x + LOUPE_OFFSET;
    let cy = pointerCanvas.y - LOUPE_OFFSET;
    if (cx + radius + 12 > this.cssWidth) cx = pointerCanvas.x - LOUPE_OFFSET;
    if (cy - radius - 12 < 0) cy = pointerCanvas.y + LOUPE_OFFSET;
    cx = Math.round(Math.max(radius + 10, Math.min(this.cssWidth - radius - 10, cx)));
    cy = Math.round(Math.max(radius + 10, Math.min(this.cssHeight - radius - HUD_H - 18, cy)));

    ctx.save();
    // Soft shadow under the lens
    ctx.shadowColor = theme.dark ? "rgba(0, 0, 0, 0.5)" : "rgba(0, 0, 0, 0.22)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = theme.stagePaper;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.clip();

    const srcCanvas = s.frameBuffer.canvas;
    if (videoShown && srcCanvas) {
      // 5× nearest-neighbor crop of the decoded frame
      const sxRatio = srcCanvas.width / s.media.width;
      const syRatio = srcCanvas.height / s.media.height;
      const halfSrcW = (radius / LOUPE_ZOOM) * sxRatio;
      const halfSrcH = (radius / LOUPE_ZOOM) * syRatio;
      const srcX = pointerImage.x * sxRatio - halfSrcW;
      const srcY = pointerImage.y * syRatio - halfSrcH;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(srcCanvas, srcX, srcY, halfSrcW * 2, halfSrcH * 2, cx - radius, cy - radius, radius * 2, radius * 2);
    } else {
      // Offline paper: magnify the 40 px drafting grid so the lens reads as the same surface
      ctx.strokeStyle = theme.stagePaperGrid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const span = radius / LOUPE_ZOOM;
      const step = 40;
      for (let gx = Math.ceil((pointerImage.x - span) / step) * step; gx <= pointerImage.x + span; gx += step) {
        if (gx <= 0 || gx >= s.media.width) continue;
        const x = Math.round(cx + (gx - pointerImage.x) * LOUPE_ZOOM) + 0.5;
        ctx.moveTo(x, cy - radius);
        ctx.lineTo(x, cy + radius);
      }
      for (let gy = Math.ceil((pointerImage.y - span) / step) * step; gy <= pointerImage.y + span; gy += step) {
        if (gy <= 0 || gy >= s.media.height) continue;
        const y = Math.round(cy + (gy - pointerImage.y) * LOUPE_ZOOM) + 0.5;
        ctx.moveTo(cx - radius, y);
        ctx.lineTo(cx + radius, y);
      }
      ctx.stroke();
    }

    // Fine crosshair with a center gap; 1 px ink over a halo
    const gap = 6;
    ctx.lineCap = "butt";
    for (let pass = 0; pass < 2; pass++) {
      const isHalo = pass === 0;
      ctx.strokeStyle = isHalo ? this.halo : this.ink;
      ctx.lineWidth = isHalo ? 3 : 1;
      ctx.beginPath();
      ctx.moveTo(cx - radius, cy);
      ctx.lineTo(cx - gap, cy);
      ctx.moveTo(cx + gap, cy);
      ctx.lineTo(cx + radius, cy);
      ctx.moveTo(cx, cy - radius);
      ctx.lineTo(cx, cy - gap);
      ctx.moveTo(cx, cy + gap);
      ctx.lineTo(cx, cy + radius);
      ctx.stroke();
    }
    ctx.restore(); // end lens clip

    // Bezel: hairline border, plus a faint inner highlight that defines the edge over dark footage
    if (!this.lightPaper) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius - 0.5, 0, TAU);
      ctx.stroke();
    }
    ctx.strokeStyle = theme.hudBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 0.5, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Pixel readout under the lens
    const coord = `${pointerImage.x.toFixed(1)}, ${pointerImage.y.toFixed(1)}`;
    this.drawHudLabel(ctx, coord, "px", cx, cy + radius + 8 + HUD_H / 2);
  }

  // ---------------------------------------------------------------------------
  // Labels
  // ---------------------------------------------------------------------------

  private hudWidth(ctx: CanvasRenderingContext2D, primary: string, secondary: string | null): number {
    ctx.font = this.fonts.hud;
    let w = ctx.measureText(primary).width;
    if (secondary) {
      ctx.font = this.fonts.hudSecondary;
      w += HUD_GAP + ctx.measureText(secondary).width;
    }
    return Math.ceil(w) + HUD_PAD_X * 2;
  }

  /**
   * Floating HUD label centered on (cx, cy): a translucent rounded chip with a primary
   * value and an optional muted secondary part. Kept inside the canvas.
   */
  private drawHudLabel(
    ctx: CanvasRenderingContext2D,
    primary: string,
    secondary: string | null,
    cx: number,
    cy: number
  ): void {
    const theme = this.theme;
    const w = this.hudWidth(ctx, primary, secondary);
    const h = HUD_H;
    const x = Math.round(Math.max(4, Math.min(this.cssWidth - w - 4, cx - w / 2)));
    const y = Math.round(Math.max(4, Math.min(this.cssHeight - h - 4, cy - h / 2)));

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.18)";
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = theme.hudBg;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, HUD_RADIUS);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = theme.hudBorder;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.roundRect(x + 0.25, y + 0.25, w - 0.5, h - 0.5, HUD_RADIUS - 0.25);
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const ty = y + h / 2 + 0.5;
    ctx.font = this.fonts.hud;
    ctx.fillStyle = theme.hudText;
    ctx.fillText(primary, x + HUD_PAD_X, ty);
    if (secondary) {
      const pw = ctx.measureText(primary).width;
      ctx.font = this.fonts.hudSecondary;
      ctx.fillStyle = theme.hudMuted;
      ctx.fillText(secondary, x + HUD_PAD_X + pw + HUD_GAP, ty);
    }
    ctx.restore();
  }

  /** Italic serif variable name (x, y, v, a) with a halo instead of a pill. */
  private drawMathLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
    ctx.save();
    ctx.font = this.fonts.math;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = this.halo;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
}
