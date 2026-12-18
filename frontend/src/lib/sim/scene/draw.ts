/**
 * Canvas drawing primitives for physical objects and annotations. All coordinates are
 * CSS pixels (the caller applies the device-pixel-ratio transform). Purely visual.
 */
import type { Sym } from "../quantities";
import type { SceneTheme } from "./theme";

const TAU = Math.PI * 2;

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Mix a hex color toward black (amount < 0) or white (amount > 0). */
export function shade(hex: string, amount: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const t = amount < 0 ? 0 : 255;
  const k = Math.abs(amount);
  const c = rgb.map((v) => Math.round(v + (t - v) * k));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function withAlpha(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

export interface BodyStyle {
  alpha?: number;
  selected?: boolean;
  hovered?: boolean;
  ghost?: boolean;
}

function selectionRing(ctx: CanvasRenderingContext2D, th: SceneTheme, draw: () => void, style: BodyStyle) {
  if (!style.selected && !style.hovered) return;
  ctx.save();
  ctx.strokeStyle = style.selected ? th.selection : th.inkSoft;
  ctx.lineWidth = 1.25;
  ctx.setLineDash(style.selected ? [] : [3, 3]);
  draw();
  ctx.restore();
}

/** A sphere: flat fill, darker rim, one soft highlight. Ghosts are hollow. */
export function drawBall(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  th: SceneTheme,
  style: BodyStyle = {}
): void {
  ctx.save();
  ctx.globalAlpha *= style.alpha ?? 1;
  if (style.ghost) {
    ctx.fillStyle = withAlpha(color, th.dark ? 0.16 : 0.12);
    ctx.strokeStyle = withAlpha(color, 0.7);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  if (r >= 5) {
    ctx.fillStyle = "rgba(255, 255, 255, 0.32)";
    ctx.beginPath();
    ctx.ellipse(x - r * 0.33, y - r * 0.38, r * 0.34, r * 0.22, -0.6, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = shade(color, -0.32);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(x, y, r - 0.5, 0, TAU);
  ctx.stroke();
  selectionRing(ctx, th, () => {
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, TAU);
    ctx.stroke();
  }, style);
  ctx.restore();
}

/**
 * Rectangular block resting with its bottom-center at (x, y), rotated by `angle`
 * (radians, counterclockwise on screen, i.e. world convention).
 */
export function drawBlock(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  color: string,
  th: SceneTheme,
  style: BodyStyle = {}
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-angle);
  ctx.globalAlpha *= style.alpha ?? 1;
  const r = Math.min(3, w * 0.08, h * 0.12);
  if (style.ghost) {
    ctx.fillStyle = withAlpha(color, th.dark ? 0.16 : 0.12);
    ctx.strokeStyle = withAlpha(color, 0.7);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h, w, h, r);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h, w, h, r);
  ctx.fill();
  // Lit top face and a darker base edge read as a solid object
  ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
  ctx.fillRect(-w / 2 + r, -h + 1, w - 2 * r, Math.max(1.5, h * 0.12));
  ctx.strokeStyle = shade(color, -0.3);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 0.5, -h + 0.5, w - 1, h - 1, r);
  ctx.stroke();
  selectionRing(ctx, th, () => {
    ctx.beginPath();
    ctx.roundRect(-w / 2 - 4, -h - 4, w + 8, h + 8, r + 3);
    ctx.stroke();
  }, style);
  ctx.restore();
}

/**
 * Lab cart: colored body on two wheels whose spokes turn with `wheelTurn` (radians).
 * (x, y) is the point where the wheels meet the track.
 */
export function drawCart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  wheelTurn: number,
  color: string,
  th: SceneTheme,
  style: BodyStyle = {}
): void {
  const wr = Math.max(3, Math.min(h * 0.36, w * 0.16));
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-angle);
  ctx.globalAlpha *= style.alpha ?? 1;
  const bodyBottom = -wr * 1.15;
  const bodyH = Math.max(4, h - wr * 1.15);
  if (style.ghost) {
    ctx.strokeStyle = withAlpha(color, 0.7);
    ctx.fillStyle = withAlpha(color, th.dark ? 0.16 : 0.12);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(-w / 2, bodyBottom - bodyH, w, bodyH, 3);
    ctx.fill();
    ctx.stroke();
    for (const wx of [-w * 0.3, w * 0.3]) {
      ctx.beginPath();
      ctx.arc(wx, -wr, wr, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  // Body
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-w / 2, bodyBottom - bodyH, w, bodyH, 3);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
  ctx.fillRect(-w / 2 + 3, bodyBottom - bodyH + 1, w - 6, Math.max(1.5, bodyH * 0.14));
  ctx.strokeStyle = shade(color, -0.3);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 0.5, bodyBottom - bodyH + 0.5, w - 1, bodyH - 1, 3);
  ctx.stroke();
  // Wheels with spokes so rotation is visible
  for (const wx of [-w * 0.3, w * 0.3]) {
    ctx.fillStyle = th.rubber;
    ctx.beginPath();
    ctx.arc(wx, -wr, wr, 0, TAU);
    ctx.fill();
    ctx.fillStyle = th.hub;
    ctx.beginPath();
    ctx.arc(wx, -wr, wr * 0.55, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = th.rubber;
    ctx.lineWidth = Math.max(1, wr * 0.16);
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      const a = -wheelTurn + (k * TAU) / 3;
      ctx.moveTo(wx, -wr);
      ctx.lineTo(wx + Math.cos(a) * wr * 0.55, -wr + Math.sin(a) * wr * 0.55);
    }
    ctx.stroke();
    ctx.fillStyle = th.rubber;
    ctx.beginPath();
    ctx.arc(wx, -wr, Math.max(1, wr * 0.14), 0, TAU);
    ctx.fill();
  }
  selectionRing(ctx, th, () => {
    ctx.beginPath();
    ctx.roundRect(-w / 2 - 4, bodyBottom - bodyH - 4, w + 8, bodyH + wr * 2.15 + 8, 5);
    ctx.stroke();
  }, style);
  ctx.restore();
}

/**
 * Helical spring between two points. The coil count stays fixed, so the pitch visibly
 * tightens under compression and opens under extension. `lead` px of straight wire at
 * each end.
 */
export function drawSpring(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  th: SceneTheme,
  opts: { coils?: number; width?: number; lead?: number; alpha?: number; color?: string } = {}
): void {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1) return;
  const coils = opts.coils ?? 12;
  const width = opts.width ?? 12;
  const lead = Math.min(opts.lead ?? 8, len * 0.18);
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  const nx = -uy;
  const ny = ux;
  const body = Math.max(0, len - 2 * lead);
  const steps = coils * 16;
  ctx.save();
  ctx.globalAlpha *= opts.alpha ?? 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const path = (front: boolean) => {
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + ux * lead, ay + uy * lead);
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const phase = f * coils * TAU;
      const s = Math.sin(phase);
      const c = Math.cos(phase);
      // Back half of each turn drawn first and lighter: a hint of depth
      if (!front && c > 0) {
        ctx.moveTo(ax + ux * (lead + body * f) + nx * (width / 2) * s, ay + uy * (lead + body * f) + ny * (width / 2) * s);
        continue;
      }
      const along = lead + body * f + c * Math.min(2.2, body / coils / 3);
      ctx.lineTo(ax + ux * along + nx * (width / 2) * s, ay + uy * along + ny * (width / 2) * s);
    }
    ctx.lineTo(bx - ux * lead * 0.2, by - uy * lead * 0.2);
    ctx.lineTo(bx, by);
  };
  ctx.strokeStyle = opts.color ?? th.steel;
  ctx.lineWidth = 1.6;
  path(true);
  ctx.stroke();
  ctx.restore();
}

/** Ground line with engineering hatch below it. */
export function drawGround(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  y: number,
  th: SceneTheme,
  depth = 10
): void {
  ctx.save();
  ctx.strokeStyle = th.hatch;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const start = Math.floor(x0 / 8) * 8;
  for (let x = start; x <= x1 + depth; x += 8) {
    ctx.moveTo(x, y + 1);
    ctx.lineTo(x - depth, y + 1 + depth);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y, x1 - x0, depth + 2);
  ctx.clip();
  ctx.beginPath();
  for (let x = start; x <= x1 + depth; x += 8) {
    ctx.moveTo(x, y + 1);
    ctx.lineTo(x - depth, y + 1 + depth);
  }
  ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = th.surfaceEdge;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x0, y + 0.5);
  ctx.lineTo(x1, y + 0.5);
  ctx.stroke();
  ctx.restore();
}

/** Ceiling or wall mount: a short bar with hatch on the far side. `angle` = direction the hatch faces. */
export function drawMount(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  halfWidth: number,
  side: "up" | "down" | "left" | "right",
  th: SceneTheme
): void {
  ctx.save();
  ctx.translate(x, y);
  const rot = side === "up" ? 0 : side === "down" ? Math.PI : side === "left" ? -Math.PI / 2 : Math.PI / 2;
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.rect(-halfWidth, -9, halfWidth * 2, 9);
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = th.hatch;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = -halfWidth - 10; k <= halfWidth + 10; k += 6) {
    ctx.moveTo(k, 0);
    ctx.lineTo(k + 9, -9);
  }
  ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = th.surfaceEdge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-halfWidth, 0);
  ctx.lineTo(halfWidth, 0);
  ctx.stroke();
  ctx.restore();
}

export function drawPivot(ctx: CanvasRenderingContext2D, x: number, y: number, th: SceneTheme): void {
  ctx.save();
  ctx.fillStyle = th.paper;
  ctx.strokeStyle = th.steelDark;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = th.steelDark;
  ctx.beginPath();
  ctx.arc(x, y, 1.5, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Filled polygon for a ramp/wedge with a crisp top edge. */
export function drawWedge(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  topEdge: [{ x: number; y: number }, { x: number; y: number }],
  th: SceneTheme
): void {
  if (pts.length < 3) return;
  ctx.save();
  ctx.fillStyle = th.surface;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = th.surfaceEdge;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.moveTo(topEdge[0].x, topEdge[0].y);
  ctx.lineTo(topEdge[1].x, topEdge[1].y);
  ctx.stroke();
  ctx.restore();
}

export interface MathFont {
  size: number;
}

/** Italic serif symbol with optional subscript and an optional vector arrow over it. */
export function measureSym(ctx: CanvasRenderingContext2D, sym: Sym, th: SceneTheme, size = 13): number {
  ctx.font = `italic 400 ${size}px ${th.fontMath}`;
  let w = ctx.measureText(sym.base).width;
  if (sym.sub) {
    ctx.font = `italic 400 ${Math.round(size * 0.72)}px ${th.fontMath}`;
    w += ctx.measureText(sym.sub).width + 1;
  }
  return w;
}

export function drawSym(
  ctx: CanvasRenderingContext2D,
  sym: Sym,
  x: number,
  baseline: number,
  color: string,
  th: SceneTheme,
  opts: { size?: number; halo?: boolean; vector?: boolean; align?: "left" | "center" } = {}
): number {
  const size = opts.size ?? 13;
  const w = measureSym(ctx, sym, th, size);
  const x0 = opts.align === "center" ? x - w / 2 : x;
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  const parts: { text: string; font: string; dx: number; dy: number }[] = [];
  ctx.font = `italic 400 ${size}px ${th.fontMath}`;
  const bw = ctx.measureText(sym.base).width;
  parts.push({ text: sym.base, font: ctx.font, dx: 0, dy: 0 });
  if (sym.sub) {
    parts.push({ text: sym.sub, font: `italic 400 ${Math.round(size * 0.72)}px ${th.fontMath}`, dx: bw + 1, dy: size * 0.26 });
  }
  for (const p of parts) {
    ctx.font = p.font;
    if (opts.halo !== false) {
      ctx.strokeStyle = th.halo;
      ctx.lineWidth = 3.5;
      ctx.strokeText(p.text, x0 + p.dx, baseline + p.dy);
    }
    ctx.fillStyle = color;
    ctx.fillText(p.text, x0 + p.dx, baseline + p.dy);
  }
  if (opts.vector) {
    // Over-arrow on the base letter
    const ay = baseline - size * 0.86;
    const ax0 = x0 + 1;
    const ax1 = x0 + bw + 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ax0, ay);
    ctx.lineTo(ax1, ay);
    ctx.moveTo(ax1 - 2.5, ay - 2);
    ctx.lineTo(ax1, ay);
    ctx.lineTo(ax1 - 2.5, ay + 2);
    ctx.stroke();
  }
  ctx.restore();
  return w;
}

/**
 * Vector arrow from (x0, y0) to (x1, y1) with a symbol label near the tip.
 * Returns false when it is too short to draw.
 */
export function drawArrow(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  th: SceneTheme,
  opts: { width?: number; label?: Sym | null; dashed?: boolean; alpha?: number; head?: number; labelOffset?: number } = {}
): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 2) return false;
  const ux = dx / len;
  const uy = dy / len;
  const width = opts.width ?? 2;
  const head = Math.min(opts.head ?? 9, len * 0.6);
  const hw = head * 0.48;
  const bx = x1 - ux * head;
  const by = y1 - uy * head;
  ctx.save();
  ctx.globalAlpha *= opts.alpha ?? 1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Halo for legibility over trails and objects
  ctx.strokeStyle = th.halo;
  ctx.lineWidth = width + 3;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (opts.dashed) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(bx + ux * 1, by + uy * 1);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(bx - uy * hw, by + ux * hw);
  ctx.lineTo(bx + uy * hw, by - ux * hw);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  if (opts.label) {
    const off = opts.labelOffset ?? 9;
    const lx = x1 + ux * off;
    const ly = y1 + uy * off + 4;
    drawSym(ctx, opts.label, lx, ly, color, th, { vector: true, align: "center", size: 13 });
  }
  return true;
}

/** Arc marking an angle between two canvas directions with a label at its bisector. */
export function drawAngleArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  fromCanvasAngle: number,
  toCanvasAngle: number,
  label: string,
  th: SceneTheme,
  sym: Sym = { base: "θ" }
): void {
  ctx.save();
  ctx.strokeStyle = th.inkSoft;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const ccw = toCanvasAngle < fromCanvasAngle;
  ctx.arc(cx, cy, r, fromCanvasAngle, toCanvasAngle, ccw);
  ctx.stroke();
  ctx.restore();
  // Label sits outside the arc on the bisector, extending away from the vertex so it
  // never crosses the rays (or an axis drawn through the vertex)
  const mid = (fromCanvasAngle + toCanvasAngle) / 2;
  const dx = Math.cos(mid);
  const dy = Math.sin(mid);
  ctx.save();
  ctx.font = `400 11px ${th.fontSans}`;
  const text = ` ${label}`;
  const symW = measureSym(ctx, sym, th, 12);
  const w = symW + ctx.measureText(text).width;
  ctx.restore();
  const h = 12;
  const ax = cx + dx * (r + 6);
  const ay = cy + dy * (r + 6);
  // Anchor the box corner nearest the vertex at (ax, ay)
  const lx = dx >= 0 ? ax : ax - w;
  const ly = (dy >= 0 ? ay + h : ay) + (Math.abs(dy) < 0.3 ? h / 2 - (dy >= 0 ? h : 0) : 0);
  drawSym(ctx, sym, lx, ly, th.ink, th, { size: 12 });
  ctx.save();
  ctx.font = `400 11px ${th.fontSans}`;
  ctx.fillStyle = th.hudMuted;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = th.halo;
  ctx.lineWidth = 3;
  ctx.strokeText(text, lx + symW, ly);
  ctx.fillText(text, lx + symW, ly);
  ctx.restore();
}

/** Small floating label (same look as the video stage HUD). */
export function drawHud(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  th: SceneTheme,
  opts: { align?: "center" | "left" | "right"; secondary?: string; color?: string } = {}
): { w: number; h: number } {
  ctx.save();
  ctx.font = `500 11px ${th.fontSans}`;
  const tw = ctx.measureText(text).width;
  ctx.font = `400 11px ${th.fontSans}`;
  const sw = opts.secondary ? ctx.measureText(` ${opts.secondary}`).width : 0;
  const w = Math.ceil(tw + sw + 12);
  const h = 18;
  const x0 = opts.align === "left" ? x : opts.align === "right" ? x - w : x - w / 2;
  const y0 = y - h / 2;
  ctx.fillStyle = th.hudBg;
  ctx.strokeStyle = th.hudBorder;
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  ctx.roundRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, w, h, 4);
  ctx.fill();
  ctx.stroke();
  if (opts.color) {
    ctx.fillStyle = opts.color;
  } else {
    ctx.fillStyle = th.hudText;
  }
  ctx.font = `500 11px ${th.fontSans}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, Math.round(x0) + 6.5, Math.round(y0) + h / 2 + 1);
  if (opts.secondary) {
    ctx.font = `400 11px ${th.fontSans}`;
    ctx.fillStyle = th.hudMuted;
    ctx.fillText(` ${opts.secondary}`, Math.round(x0) + 6.5 + tw, Math.round(y0) + h / 2 + 1);
  }
  ctx.restore();
  return { w, h };
}

/** Draggable handle: a small ring that fills when hovered/active. */
export function drawHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  th: SceneTheme,
  state: "idle" | "hover" | "active" = "idle",
  color?: string
): void {
  ctx.save();
  const r = state === "idle" ? 4.5 : 5.5;
  ctx.fillStyle = state === "idle" ? th.paper : (color ?? th.ink);
  ctx.strokeStyle = color ?? th.ink;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
