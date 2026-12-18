/**
 * Shared canvas overlay rendering for the enlarged Graph Inspector:
 * crosshair + axis value pills, rectangular box-zoom preview, pinned point A/B
 * markers with secant line and Δx/Δy projection guides, and missing-data cues.
 *
 * Used by both GraphRenderer (Video Analysis) and PlotRenderer (Simulation/Compare).
 */
import type { CanvasTheme } from "../utils/palette";
import type { PlotRect } from "./viewport";

const TAU = Math.PI * 2;

export interface InspectorCanvasOverlay {
  crosshair?: {
    cx: number;
    cy: number;
    xText: string;
    yText: string;
    snapped?: boolean;
    color?: string;
  } | null;
  boxZoom?: { x0: number; y0: number; x1: number; y1: number } | null;
  pinnedA?: { x: number; y: number; color: string; tag?: string } | null;
  pinnedB?: { x: number; y: number; color: string; tag?: string } | null;
  gapIndicatorX?: number | null;
}

export function drawInspectorOverlay(
  ctx: CanvasRenderingContext2D,
  rect: PlotRect,
  canvasW: number,
  canvasH: number,
  theme: CanvasTheme,
  overlay: InspectorCanvasOverlay,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  xAxisBottomY: number
): void {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;

  ctx.save();

  // 1. Missing-data gap vertical cue
  if (overlay.gapIndicatorX !== null && overlay.gapIndicatorX !== undefined) {
    const gx = Math.round(mapX(overlay.gapIndicatorX)) + 0.5;
    if (gx >= rect.left && gx <= right) {
      ctx.save();
      ctx.strokeStyle = theme.warn;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(gx, rect.top);
      ctx.lineTo(gx, bottom);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Pinned points A & B + secant line + Δx/Δy right-triangle guides (clipped to plot)
  const pinA = overlay.pinnedA ?? null;
  const pinB = overlay.pinnedB ?? null;
  if (pinA || pinB) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left - 8, rect.top - 8, rect.width + 16, rect.height + 16);
    ctx.clip();

    if (pinA && pinB) {
      const ax = mapX(pinA.x);
      const ay = mapY(pinA.y);
      const bx = mapX(pinB.x);
      const by = mapY(pinB.y);

      // Right-triangle Δx / Δy guide legs
      ctx.strokeStyle = theme.inkSoft;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Secant line between A and B
      ctx.strokeStyle = theme.ink;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const drawPin = (pin: { x: number; y: number; color: string; tag?: string }, fallbackTag: string) => {
      const px = mapX(pin.x);
      const py = mapY(pin.y);
      if (px < rect.left - 12 || px > right + 12 || py < rect.top - 12 || py > bottom + 12) return;

      // Halo + ring + core
      ctx.fillStyle = theme.plotBg;
      ctx.beginPath();
      ctx.arc(px, py, 7.5, 0, TAU);
      ctx.fill();

      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, TAU);
      ctx.stroke();

      ctx.fillStyle = pin.color;
      ctx.beginPath();
      ctx.arc(px, py, 3.25, 0, TAU);
      ctx.fill();

      // Compact tag pill ("A" or "B")
      const tag = pin.tag ?? fallbackTag;
      ctx.font = `600 9.5px ${theme.fontSans}`;
      const tw = ctx.measureText(tag).width;
      const pw = Math.max(15, Math.ceil(tw + 7));
      const ph = 14;
      let tx = px + 8;
      let ty = py - ph - 4;
      if (tx + pw > right - 2) tx = px - pw - 8;
      if (ty < rect.top + 2) ty = py + 8;

      ctx.fillStyle = theme.ink;
      ctx.beginPath();
      ctx.roundRect(Math.round(tx), Math.round(ty), pw, ph, 3);
      ctx.fill();
      ctx.fillStyle = theme.plotBg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, Math.round(tx) + pw / 2, Math.round(ty) + ph / 2 + 0.5);
    };

    if (pinA) drawPin(pinA, "A");
    if (pinB) drawPin(pinB, "B");
    ctx.restore();
  }

  // 3. Rectangular box-zoom region
  if (overlay.boxZoom) {
    const bz = overlay.boxZoom;
    const x0 = Math.max(rect.left, Math.min(right, Math.min(bz.x0, bz.x1)));
    const x1 = Math.max(rect.left, Math.min(right, Math.max(bz.x0, bz.x1)));
    const y0 = Math.max(rect.top, Math.min(bottom, Math.min(bz.y0, bz.y1)));
    const y1 = Math.max(rect.top, Math.min(bottom, Math.max(bz.y0, bz.y1)));
    if (x1 - x0 >= 1 || y1 - y0 >= 1) {
      ctx.save();
      ctx.fillStyle = theme.ink;
      ctx.globalAlpha = 0.08;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        Math.round(x0) + 0.5,
        Math.round(y0) + 0.5,
        Math.max(1, Math.round(x1 - x0) - 1),
        Math.max(1, Math.round(y1 - y0) - 1)
      );
      ctx.restore();
    }
  }

  // 4. Interactive crosshair + crisp axis readout pills
  if (overlay.crosshair) {
    const ch = overlay.crosshair;
    const inX = ch.cx >= rect.left - 0.5 && ch.cx <= right + 0.5;
    const inY = ch.cy >= rect.top - 0.5 && ch.cy <= bottom + 0.5;

    if (inX || inY) {
      ctx.save();
      ctx.strokeStyle = theme.inkSoft;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      if (inX) {
        const px = Math.round(ch.cx) + 0.5;
        ctx.moveTo(px, rect.top);
        ctx.lineTo(px, xAxisBottomY);
      }
      if (inY) {
        const py = Math.round(ch.cy) + 0.5;
        ctx.moveTo(rect.left, py);
        ctx.lineTo(right, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Snapped point emphasis ring
      if (ch.snapped && inX && inY) {
        ctx.fillStyle = theme.plotBg;
        ctx.beginPath();
        ctx.arc(ch.cx, ch.cy, 6.5, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = ch.color ?? theme.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ch.cx, ch.cy, 5, 0, TAU);
        ctx.stroke();
      }

      // Axis value pills (TradingView / Apple Instruments style)
      ctx.font = `500 10px ${theme.fontMono}`;
      const pillH = 16;

      if (inY && ch.yText) {
        const tw = ctx.measureText(ch.yText).width;
        const pw = Math.min(rect.left - 4, Math.ceil(tw + 8));
        if (pw >= 16) {
          const px = Math.max(2, rect.left - 4 - pw);
          const py = Math.max(rect.top, Math.min(bottom - pillH, Math.round(ch.cy - pillH / 2)));
          ctx.fillStyle = theme.ink;
          ctx.beginPath();
          ctx.roundRect(px, py, pw, pillH, 3);
          ctx.fill();
          ctx.fillStyle = theme.plotBg;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(ch.yText, px + pw / 2, py + pillH / 2 + 0.5);
        }
      }

      if (inX && ch.xText) {
        const tw = ctx.measureText(ch.xText).width;
        const pw = Math.ceil(tw + 10);
        const px = Math.max(2, Math.min(canvasW - pw - 2, Math.round(ch.cx - pw / 2)));
        const py = Math.min(canvasH - pillH - 2, Math.round(xAxisBottomY + 4));
        ctx.fillStyle = theme.ink;
        ctx.beginPath();
        ctx.roundRect(px, py, pw, pillH, 3);
        ctx.fill();
        ctx.fillStyle = theme.plotBg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(ch.xText, px + pw / 2, py + pillH / 2 + 0.5);
      }
      ctx.restore();
    }
  }

  ctx.restore();
}
