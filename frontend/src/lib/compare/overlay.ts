/**
 * The model drawn over tracked footage. Measured marks keep the Video Analysis look
 * (filled dots in the object's color, drawn by StageRenderer); the prediction is ink:
 * a dashed smooth path from Rust's dense run, hollow rings at each compared frame, and
 * hairline residual links from each measured mark to the predicted position. All
 * positions are image pixels Rust projected through the video calibration.
 */
import type { Point } from "../adapter/types";
import type { ExperimentComparison } from "../sim/types";
import type { StageOverlayStyle } from "../video/stageRenderer";
import { imageToCanvas, type ViewportTransform } from "../video/coords";

export interface CompareOverlayInput {
  comparison: ExperimentComparison;
  /** Measured image pixel by frame for the compared object (single-object comparisons). */
  measured: Map<number, Point> | null;
  currentFrame: number;
  hoveredFrame: number | null;
  showPath: boolean;
  showMarkers: boolean;
  showResiduals: boolean;
}

const TAU = Math.PI * 2;

function formatDistance(m: number): string {
  const a = Math.abs(m);
  if (a < 0.01) return `${(m * 1000).toFixed(1)} mm`;
  if (a < 1) return `${(m * 100).toFixed(1)} cm`;
  return `${m.toFixed(3)} m`;
}

export function drawCompareOverlay(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  style: StageOverlayStyle,
  input: CompareOverlayInput
): void {
  const c = input.comparison;
  const ink = style.ink;
  const halo = style.halo;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Residual links under everything else
  if (input.showResiduals && input.measured) {
    ctx.save();
    for (const o of c.overlay_pixels) {
      if (!o.pixel) continue;
      const m = input.measured.get(o.frame);
      if (!m) continue;
      const a = imageToCanvas(m, vp);
      const b = imageToCanvas(o.pixel, vp);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1.5) continue;
      const current = o.frame === input.currentFrame || o.frame === input.hoveredFrame;
      ctx.strokeStyle = halo;
      ctx.lineWidth = current ? 4 : 3;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = ink;
      ctx.globalAlpha = current ? 1 : 0.62;
      ctx.lineWidth = current ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  // Smooth predicted path
  const dense = c.dense_overlay_pixels;
  if (input.showPath && dense && dense.length > 1) {
    ctx.save();
    ctx.beginPath();
    let started = false;
    for (const p of dense) {
      const q = imageToCanvas(p, vp);
      if (!started) {
        ctx.moveTo(q.x, q.y);
        started = true;
      } else ctx.lineTo(q.x, q.y);
    }
    ctx.strokeStyle = halo;
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.75;
    ctx.stroke();
    ctx.restore();
  }

  // Predicted position at each compared frame
  if (input.showMarkers) {
    ctx.save();
    for (const o of c.overlay_pixels) {
      if (!o.pixel || !o.in_bounds) continue;
      if (o.frame === input.currentFrame) continue;
      const q = imageToCanvas(o.pixel, vp);
      const hovered = o.frame === input.hoveredFrame;
      const r = hovered ? 6 : 4.25;
      ctx.beginPath();
      ctx.arc(q.x, q.y, r, 0, TAU);
      ctx.strokeStyle = halo;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }

  // The playhead frame: a heavier ring with a center dot and the residual distance
  const cur = c.overlay_pixels.find((o) => o.frame === input.currentFrame);
  if (cur?.pixel) {
    const q = imageToCanvas(cur.pixel, vp);
    ctx.save();
    ctx.beginPath();
    ctx.arc(q.x, q.y, 7.5, 0, TAU);
    ctx.strokeStyle = halo;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(q.x, q.y, 2, 0, TAU);
    ctx.fillStyle = ink;
    ctx.fill();

    const sample = c.samples.find((s) => s.frame === input.currentFrame);
    const err = sample?.position_error_m;
    if (err !== null && err !== undefined && Number.isFinite(err) && Math.abs(err) >= 5e-5) {
      const text = `Δr ${formatDistance(err)}`;
      ctx.font = `500 11px ${style.fontSans}`;
      const w = ctx.measureText(text).width + 12;
      const x = q.x + 12;
      const y = q.y - 22;
      ctx.fillStyle = style.videoShown || style.dark ? "rgba(20, 20, 22, 0.78)" : "rgba(255, 255, 255, 0.92)";
      ctx.beginPath();
      ctx.roundRect(x, y, w, 18, 4);
      ctx.fill();
      ctx.fillStyle = style.videoShown || style.dark ? "#ffffff" : "#1d1d1f";
      ctx.textBaseline = "middle";
      ctx.fillText(text, x + 6, y + 9.5);
    }
    ctx.restore();
  }
}
