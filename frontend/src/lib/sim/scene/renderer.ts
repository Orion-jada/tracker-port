/**
 * Simulation stage renderer. Draws a Rust result into a Retina-aware canvas:
 * paper, grid and axes, environment, trails, stroboscopic ghosts, bodies, vectors,
 * forces, handles, the measuring tape and a free-body inset. Purely visual — all
 * positions and vectors are returned samples, blended between samples only for drawing.
 */
import { forceComponents, type ForceComponent } from "../forces";
import type { BodyInfo, BodyTrack, DrawContext, Handle, ModelView } from "../models/types";
import type { GridMode, TrailMode } from "../simPrefs.svelte";
import { blend, drawnPosition, drawnScalar, nearestIndex } from "../timeline";
import type { BodySample, Point, SimulationConfig, SimulationResult } from "../types";
import { drawArrow, drawHandle, drawHud, drawSym, withAlpha, type BodyStyle } from "./draw";
import { bodyColor, readSceneTheme, VECTOR_SYMBOL, type SceneTheme } from "./theme";
import { niceStep, toPx, toWorld, type WorldView } from "./view";

const TAU = Math.PI * 2;

export interface SceneInput {
  view: ModelView;
  config: SimulationConfig;
  result: SimulationResult | null;
  tracks: BodyTrack[];
  bodies: BodyInfo[];
  t: number;
  t0: number;
  tEnd: number;
  atStart: boolean;
  playing: boolean;
  selected: number | null;
  hovered: number | null;
  world: WorldView;
  trail: TrailMode;
  ghosts: boolean;
  grid: GridMode;
  axes: boolean;
  showVelocity: boolean;
  showAcceleration: boolean;
  showForce: boolean;
  showFbd: boolean;
  velocityScale: number;
  accelerationScale: number;
  forceScale: number;
  /** Handles are interactive (Move tool) */
  editable: boolean;
  handleHover: string | null;
  handleActive: string | null;
  measure: { a: Point; b: Point } | null;
  dragHud: { text: string; x: number; y: number } | null;
  /** Dimmed while a recompute is outstanding after an edit */
  stale: boolean;
}

export class SceneRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;
  private dpr = 1;
  th: SceneTheme = readSceneTheme();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
  }

  resize(width: number, height: number): void {
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    const bw = Math.round(this.width * this.dpr);
    const bh = Math.round(this.height * this.dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
  }

  /** A drawing context for model views (also used for hit testing). */
  context(s: SceneInput, t = s.t): DrawContext {
    const th = this.th;
    const view = s.world;
    const model = s.config.model;
    const tracks = s.tracks;
    const ctx = this.ctx;
    const d: DrawContext = {
      ctx,
      th,
      view,
      width: this.width,
      height: this.height,
      model,
      result: s.result,
      t,
      t0: s.t0,
      bodies: s.bodies,
      track: (i) => tracks[i] ?? null,
      pos: (i, tt) => {
        const tr = tracks[i];
        if (tr && tr.samples.length) return drawnPosition(tr.samples, tr.times, tt);
        return s.view.initialPosition(model, i);
      },
      scalar: (i, tt, get) => {
        const tr = tracks[i];
        if (!tr || !tr.samples.length) return null;
        return drawnScalar(tr.samples, tr.times, tt, get);
      },
      px: (x, y) => toPx(view, x, y),
      len: (m) => m * view.scale,
      bodyRadiusPx: (b) => Math.max(b.minPx, b.sizeM * view.scale),
      color: (b) => bodyColor(b.slot, th.dark),
      selected: s.selected,
      hovered: s.hovered,
      velocityScale: s.velocityScale,
    };
    return d;
  }

  /** Context positioned at t₀ with config-derived positions (for handles). */
  private startContext(s: SceneInput): DrawContext {
    const d = this.context(s, s.t0);
    return {
      ...d,
      pos: (i, tt) => (Math.abs(tt - s.t0) < 1e-12 ? (s.view.initialPosition(s.config.model, i) ?? d.pos(i, tt)) : d.pos(i, tt)),
    };
  }

  render(s: SceneInput): void {
    const th = (this.th = readSceneTheme());
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = th.paper;
    ctx.fillRect(0, 0, w, h);

    const spatial = s.view.spatial !== false;
    const d = this.context(s);

    if (spatial) {
      if (s.grid !== "off") this.drawGrid(s.world, s.grid);
      if (s.axes) this.drawAxes(s.world);
    }

    ctx.save();
    if (s.stale) ctx.globalAlpha = 0.55;
    s.view.drawEnvironment?.(d);

    if (spatial) {
      if (s.trail !== "off") this.drawTrails(s, d);
      if (s.ghosts && s.result) this.drawGhosts(s, d);
      this.drawEvents(s, d);

      s.view.drawConnectors?.(d, s.t, {});
      s.bodies.forEach((b) => {
        const style: BodyStyle = { selected: s.selected === b.index && s.bodies.length > 1, hovered: s.hovered === b.index };
        s.view.drawBody(d, b, s.t, style);
      });
      s.view.drawAnnotations?.(d);
    }
    ctx.restore();

    if (spatial) {
      this.drawVectors(s, d);
      this.drawHandles(s);
      if (s.showFbd && s.selected !== null) this.drawFbd(s, d, s.selected);
      if (s.measure) this.drawMeasure(s.world, s.measure);
    }
    if (s.dragHud) drawHud(ctx, s.dragHud.text, s.dragHud.x, s.dragHud.y, th);
  }

  /* --- Grid and axes ------------------------------------------------------- */

  private gridSteps(v: WorldView, mode: GridMode): { major: number; minor: number | null } {
    const major = niceStep(90 / v.scale);
    const lead = Number(major.toExponential().charAt(0));
    const minor = mode === "fine" ? major / (lead === 2 ? 4 : 5) : null;
    return { major, minor };
  }

  private drawGrid(v: WorldView, mode: GridMode): void {
    const ctx = this.ctx;
    const th = this.th;
    const { major, minor } = this.gridSteps(v, mode);
    const tl = toWorld(v, 0, 0);
    const br = toWorld(v, this.width, this.height);
    const lines = (step: number, color: string, skipMajor: boolean) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const x0 = Math.floor(tl.x / step) * step;
      for (let x = x0; x <= br.x + step; x += step) {
        if (skipMajor && Math.abs(x / major - Math.round(x / major)) < 1e-6) continue;
        const px = Math.round(toPx(v, x, 0).x) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, this.height);
      }
      const y0 = Math.floor(br.y / step) * step;
      for (let y = y0; y <= tl.y + step; y += step) {
        if (skipMajor && Math.abs(y / major - Math.round(y / major)) < 1e-6) continue;
        const py = Math.round(toPx(v, 0, y).y) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(this.width, py);
      }
      ctx.stroke();
    };
    if (minor && minor * v.scale >= 8) lines(minor, th.gridMinor, true);
    lines(major, th.gridMajor, false);
  }

  /** Axes through the origin with labels on the axis lines, pinned to the edge when off screen. */
  private drawAxes(v: WorldView): void {
    const ctx = this.ctx;
    const th = this.th;
    const { major } = this.gridSteps(v, "major");
    const o = toPx(v, 0, 0);
    const ax = Math.min(this.width - 1, Math.max(0, Math.round(o.x) + 0.5));
    const ay = Math.min(this.height - 1, Math.max(0, Math.round(o.y) + 0.5));
    ctx.save();
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (o.y >= 0 && o.y <= this.height) {
      ctx.moveTo(0, ay);
      ctx.lineTo(this.width, ay);
    }
    if (o.x >= 0 && o.x <= this.width) {
      ctx.moveTo(ax, 0);
      ctx.lineTo(ax, this.height);
    }
    ctx.stroke();

    const digits = Math.max(0, -Math.floor(Math.log10(major) + 1e-9));
    const label = (n: number) => {
      const s = Math.abs(n) < major * 1e-6 ? "0" : n.toFixed(digits);
      return s.replace("-", "−");
    };
    ctx.font = `400 10.5px ${th.fontSans}`;
    ctx.fillStyle = th.axisText;
    ctx.lineJoin = "round";
    ctx.strokeStyle = th.paper;
    ctx.lineWidth = 3;
    const tl = toWorld(v, 0, 0);
    const br = toWorld(v, this.width, this.height);
    // x labels below the x axis (or along the bottom edge)
    const ly = Math.min(this.height - 6, Math.max(14, ay + 13));
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (let x = Math.ceil(tl.x / major) * major; x <= br.x; x += major) {
      if (Math.abs(x) < major * 1e-6) continue;
      const px = toPx(v, x, 0).x;
      if (px < 18 || px > this.width - 60) continue;
      const s = label(x);
      ctx.strokeText(s, px, ly);
      ctx.fillText(s, px, ly);
    }
    // y labels left of the y axis (or along the left edge)
    const lx = Math.max(6, Math.min(this.width - 8, ax - 6));
    ctx.textAlign = ax - 6 < 30 ? "left" : "right";
    const lxx = ax - 6 < 30 ? Math.max(6, ax + 6) : lx;
    ctx.textBaseline = "middle";
    for (let y = Math.ceil(br.y / major) * major; y <= tl.y; y += major) {
      if (Math.abs(y) < major * 1e-6) continue;
      const py = toPx(v, 0, y).y;
      if (py < 26 || py > this.height - 18) continue;
      const s = label(y);
      ctx.strokeText(s, lxx, py);
      ctx.fillText(s, lxx, py);
    }
    // Axis titles: italic symbol + muted unit
    const xTitleY = Math.min(this.height - 6, Math.max(14, ay - 7));
    const xw = drawSym(ctx, { base: "x" }, this.width - 30, xTitleY, th.ink, th, { size: 13 });
    ctx.font = `400 11px ${th.fontSans}`;
    ctx.fillStyle = th.axisText;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("m", this.width - 30 + xw + 4, xTitleY);
    const yTitleX = Math.max(8, Math.min(this.width - 30, ax + 7));
    const yw = drawSym(ctx, { base: "y" }, yTitleX, 16, th.ink, th, { size: 13 });
    ctx.font = `400 11px ${th.fontSans}`;
    ctx.fillStyle = th.axisText;
    ctx.fillText("m", yTitleX + yw + 4, 16);
    ctx.restore();
  }

  /* --- Trails, ghosts, events ------------------------------------------------- */

  private drawTrails(s: SceneInput, d: DrawContext): void {
    const ctx = this.ctx;
    const v = s.world;
    s.bodies.forEach((b) => {
      const tr = s.tracks[b.index];
      if (!tr || tr.samples.length < 2 || b.fixed) return;
      const color = d.color(b);
      const { i, f } = blend(tr.times, s.t);
      const cut = Math.max(0, i);
      const path = (from: number, to: number, start?: Point, end?: Point) => {
        ctx.beginPath();
        let lx = NaN;
        let ly = NaN;
        if (start) {
          const p = toPx(v, start.x, start.y);
          ctx.moveTo(p.x, p.y);
          lx = p.x;
          ly = p.y;
        }
        for (let k = from; k <= to; k++) {
          const q = tr.samples[k]!.position_m;
          const px = v.ox + q.x * v.scale;
          const py = v.oy - q.y * v.scale;
          if (Number.isNaN(lx)) ctx.moveTo(px, py);
          else if (Math.abs(px - lx) + Math.abs(py - ly) < 0.75 && k !== to) continue;
          else ctx.lineTo(px, py);
          lx = px;
          ly = py;
        }
        if (end) {
          const p = toPx(v, end.x, end.y);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      };
      const now = f > 0 ? d.pos(b.index, s.t) ?? undefined : undefined;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (s.trail === "full" && cut < tr.samples.length - 1) {
        ctx.strokeStyle = withAlpha(color, 0.38);
        ctx.lineWidth = 1.25;
        ctx.setLineDash([2, 4]);
        path(cut + 1, tr.samples.length - 1, now ?? tr.samples[cut]!.position_m);
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = s.selected === b.index ? 2 : 1.6;
      ctx.globalAlpha = 0.9;
      path(0, cut, undefined, now);
      ctx.restore();
    });
  }

  /** Stroboscopic copies at a round time interval, up to the playhead. */
  private drawGhosts(s: SceneInput, d: DrawContext): void {
    const span = s.tEnd - s.t0;
    if (!(span > 0)) return;
    const step = niceStep(span / 10);
    const ctx = this.ctx;
    ctx.save();
    let n = 0;
    for (let tt = s.t0; tt < s.t - step * 0.25 && n < 40; tt += step, n++) {
      const gd: DrawContext = { ...d, t: tt };
      if (s.view.ghostConnectors !== false) s.view.drawConnectors?.(gd, tt, { ghost: true });
      s.bodies.forEach((b) => {
        if (b.fixed) return;
        s.view.drawBody(gd, b, tt, { ghost: true });
      });
    }
    ctx.restore();
  }

  private drawEvents(s: SceneInput, d: DrawContext): void {
    const events = s.result?.diagnostics.events ?? [];
    if (!events.length) return;
    const ctx = this.ctx;
    ctx.save();
    for (const ev of events) {
      if (ev.t_s > s.t + 1e-9) continue;
      s.bodies.forEach((b) => {
        if (b.fixed) return;
        const p = d.pos(b.index, ev.t_s);
        if (!p) return;
        const c = toPx(s.world, p.x, p.y);
        ctx.fillStyle = this.th.paper;
        ctx.strokeStyle = this.th.inkSoft;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(c.x, c.y - 4);
        ctx.lineTo(c.x + 4, c.y);
        ctx.lineTo(c.x, c.y + 4);
        ctx.lineTo(c.x - 4, c.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      });
    }
    ctx.restore();
  }

  /* --- Vectors and forces -------------------------------------------------------- */

  private sampleAt(s: SceneInput, i: number): BodySample | null {
    const tr = s.tracks[i];
    if (!tr || !tr.samples.length) return null;
    return tr.samples[nearestIndex(tr.times, s.t)] ?? null;
  }

  private drawVectors(s: SceneInput, d: DrawContext): void {
    const ctx = this.ctx;
    const th = this.th;
    const editingStart = s.editable && s.atStart && !s.playing;
    const vHandles = editingStart ? s.view.handles(s.config.model).filter((h) => h.kind === "velocity") : [];
    const sd = editingStart ? this.startContext(s) : d;
    for (const b of s.bodies) {
      if (b.fixed) continue;
      const sample = this.sampleAt(s, b.index);
      const origin = s.view.vectorOrigin?.(d, b, s.t) ?? d.pos(b.index, s.t);
      if (!origin) continue;
      const o = toPx(s.world, origin.x, origin.y);
      const vh = vHandles.find((h) => h.body === b.index);
      if (vh) {
        // Editable initial velocity v₀ (the handle sits on its tip)
        const tail = vh.origin?.(sd) ?? origin;
        const tip = vh.at(sd);
        if (tip) {
          const a = toPx(s.world, tail.x, tail.y);
          const z = toPx(s.world, tip.x, tip.y);
          drawArrow(ctx, a.x, a.y, z.x, z.y, th.vector.velocity, th, { width: 2, label: { base: "v", sub: "0" }, labelOffset: 15 });
        }
      } else if (s.showVelocity && sample) {
        const k = s.velocityScale * s.world.scale;
        drawArrow(ctx, o.x, o.y, o.x + sample.velocity_m_s.x * k, o.y - sample.velocity_m_s.y * k, th.vector.velocity, th, { width: 2, label: VECTOR_SYMBOL.velocity });
      }
      if (s.showAcceleration && sample) {
        const k = s.accelerationScale * s.world.scale;
        drawArrow(ctx, o.x, o.y, o.x + sample.acceleration_m_s2.x * k, o.y - sample.acceleration_m_s2.y * k, th.vector.acceleration, th, { width: 2, label: VECTOR_SYMBOL.acceleration, dashed: false });
      }
      if (s.showForce && sample) this.drawForces(s, d, b, sample, origin);
    }
  }

  private components(s: SceneInput, sample: BodySample): ForceComponent[] {
    return forceComponents(s.config.model, sample, s.result?.diagnostics.derived_metrics ?? {});
  }

  private drawForces(s: SceneInput, d: DrawContext, b: BodyInfo, sample: BodySample, center: Point): void {
    const ctx = this.ctx;
    const th = this.th;
    const k = s.forceScale * s.world.scale;
    const comps = this.components(s, sample);
    const c = toPx(s.world, center.x, center.y);
    const contactW = d.pos(b.index, s.t) ?? center;
    const contact = toPx(s.world, contactW.x, contactW.y);
    for (const f of comps) {
      const o = f.at === "contact" ? contact : c;
      drawArrow(ctx, o.x, o.y, o.x + f.vec.x * k, o.y - f.vec.y * k, th.vector[f.kind], th, { width: 2, label: f.label });
    }
    const F = sample.force_n;
    drawArrow(ctx, c.x, c.y, c.x + F.x * k, c.y - F.y * k, th.vector.force, th, {
      width: comps.length ? 1.5 : 2.25,
      dashed: comps.length > 0,
      label: VECTOR_SYMBOL.force,
    });
  }

  /** Free-body inset for the selected body, scaled to its largest force. */
  private drawFbd(s: SceneInput, d: DrawContext, index: number): void {
    const b = s.bodies[index];
    const sample = this.sampleAt(s, index);
    if (!b || !sample || b.fixed) return;
    const ctx = this.ctx;
    const th = this.th;
    const comps = this.components(s, sample);
    const net = sample.force_n;
    const size = comps.length
      ? Math.min(184, Math.max(132, Math.min(this.width, this.height) * 0.32))
      : Math.min(150, Math.max(112, Math.min(this.width, this.height) * 0.26));
    const x0 = this.width - size - 12;
    const y0 = 12;
    ctx.save();
    ctx.fillStyle = th.hudBg;
    ctx.strokeStyle = th.hudBorder;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.roundRect(x0 + 0.5, y0 + 0.5, size, size, 7);
    ctx.fill();
    ctx.stroke();
    ctx.font = `500 11px ${th.fontSans}`;
    ctx.fillStyle = th.hudText;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(comps.length ? "Free-body diagram" : "Net force", x0 + 9, y0 + 17);
    ctx.font = `400 10.5px ${th.fontSans}`;
    ctx.fillStyle = th.hudMuted;
    ctx.fillText(comps.length ? b.name : `${b.name} · net force only`, x0 + 9, y0 + 30, size - 18);
    const cx = x0 + size / 2;
    const cy = y0 + size / 2 + 12;
    let fmax = Math.hypot(net.x, net.y);
    for (const f of comps) fmax = Math.max(fmax, Math.hypot(f.vec.x, f.vec.y));
    const r = size / 2 - 26;
    const k = fmax > 1e-12 ? r / fmax : 0;
    ctx.fillStyle = d.color(b);
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, TAU);
    ctx.fill();
    for (const f of comps) drawArrow(ctx, cx, cy, cx + f.vec.x * k, cy - f.vec.y * k, th.vector[f.kind], th, { width: 1.75, label: f.label, head: 7 });
    if (!drawArrow(ctx, cx, cy, cx + net.x * k, cy - net.y * k, th.vector.force, th, { width: comps.length ? 1.25 : 2, dashed: comps.length > 0, label: VECTOR_SYMBOL.force, head: 7 })) {
      ctx.font = `400 10.5px ${th.fontSans}`;
      ctx.fillStyle = th.hudMuted;
      ctx.textAlign = "center";
      ctx.fillText("Net force is zero", cx, y0 + size - 10);
    }
    ctx.restore();
  }

  /* --- Handles, measuring ------------------------------------------------------------ */

  /** Handles drawn as rings (bodies themselves are the grab target for moving). */
  private ringHandles(s: SceneInput): Handle[] {
    return s.view.handles(s.config.model).filter((h) => !isBodyGrab(h) && (!h.selectedOnly || h.body === null || h.body === s.selected));
  }

  private drawHandles(s: SceneInput): void {
    // Handles edit the start; they appear when the playhead is there
    if (!s.editable || s.playing || !s.atStart) return;
    const ctx = this.ctx;
    const th = this.th;
    const d = this.startContext(s);
    ctx.save();
    for (const h of this.ringHandles(s)) {
      const p = h.at(d);
      if (!p) continue;
      const c = toPx(s.world, p.x, p.y);
      const state = s.handleActive === h.id ? "active" : s.handleHover === h.id ? "hover" : "idle";
      drawHandle(ctx, c.x, c.y, th, state, h.color ? th.vector[h.color] : undefined);
    }
    ctx.restore();
  }

  hitHandle(s: SceneInput, px: number, py: number): Handle | null {
    const d = this.startContext(s);
    let best: { h: Handle; dist: number } | null = null;
    for (const h of this.ringHandles(s)) {
      const p = h.at(d);
      if (!p) continue;
      const c = toPx(s.world, p.x, p.y);
      const dist = Math.hypot(c.x - px, c.y - py);
      if (dist <= 11 && (!best || dist < best.dist)) best = { h, dist };
    }
    return best?.h ?? null;
  }

  /** Body under the pointer at the playhead (topmost first). */
  hitBody(s: SceneInput, px: number, py: number): number | null {
    const d = this.context(s);
    for (let k = s.bodies.length - 1; k >= 0; k--) {
      const b = s.bodies[k]!;
      const p = s.view.vectorOrigin?.(d, b, s.t) ?? d.pos(b.index, s.t);
      if (!p) continue;
      const c = toPx(s.world, p.x, p.y);
      const r = d.bodyRadiusPx(b) + 5;
      if (Math.hypot(c.x - px, c.y - py) <= r) return b.index;
    }
    return null;
  }

  /** The handle that moves a body when the body itself is dragged. */
  bodyGrab(s: SceneInput, body: number): Handle | null {
    return s.view.handles(s.config.model).find((h) => h.body === body && isBodyGrab(h)) ?? null;
  }

  startContextFor(s: SceneInput): DrawContext {
    return this.startContext(s);
  }

  private drawMeasure(v: WorldView, m: { a: Point; b: Point }): void {
    const ctx = this.ctx;
    const th = this.th;
    const a = toPx(v, m.a.x, m.a.y);
    const b = toPx(v, m.b.x, m.b.y);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = th.halo;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.strokeStyle = th.ink;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    if (len > 1) {
      const nx = -(b.y - a.y) / len;
      const ny = (b.x - a.x) / len;
      for (const p of [a, b]) {
        ctx.moveTo(p.x - nx * 6, p.y - ny * 6);
        ctx.lineTo(p.x + nx * 6, p.y + ny * 6);
      }
    }
    ctx.stroke();
    // Δx, Δy legs (faint)
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = th.inkFaint;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
    const dx = m.b.x - m.a.x;
    const dy = m.b.y - m.a.y;
    const dist = Math.hypot(dx, dy);
    const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
    const digits = dist >= 10 ? 2 : dist >= 1 ? 3 : 4;
    const minus = (n: number, dg: number) => n.toFixed(dg).replace("-", "−");
    drawHud(ctx, `${minus(dist, digits)} m`, (a.x + b.x) / 2, (a.y + b.y) / 2 - 16, th, {
      secondary: `Δx ${minus(dx, digits)}  Δy ${minus(dy, digits)}  ${minus(ang, 1)}°`,
    });
  }
}

export function isBodyGrab(h: Handle): boolean {
  return h.body !== null && (h.kind === "move" || h.id.startsWith("move-"));
}
