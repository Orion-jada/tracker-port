/**
 * Automatic fits: a sequence of simple motions (rest, constant velocity, constant
 * acceleration, oscillation) found by Rust. Shared by the graphs, exports and panels.
 */
import type { AutoFit, AutoSegment, FitTarget } from "../adapter/types";
import { evaluateCurveFit, formatMinus, formatNum } from "../utils/format";

/** One plotted object's automatic fit. `key` is the object's series id. */
export interface ObjectAutoFit {
  key: string;
  label: string;
  fit: AutoFit;
}

type XY = { x: number; y: number };

/** Fits of the plotted quantity, for the objects given. */
export function matchingAutoFits(
  fits: readonly ObjectAutoFit[] | null | undefined,
  target: FitTarget | null,
  keys: ReadonlySet<string>
): ObjectAutoFit[] {
  return (fits ?? []).filter((f) => f.fit.target === target && keys.has(f.key));
}

/** The stretch covering a time, or null in a long gap or outside the fitted frames. */
export function segmentAt(fit: AutoFit, t: number): AutoSegment | null {
  let found: AutoSegment | null = null;
  for (const s of fit.segments) {
    if (t >= s.start_s - 1e-9 && t <= s.end_s + 1e-9) found = s;
  }
  return found;
}

export function evaluateAutoFit(fit: AutoFit, t: number): number | null {
  const s = segmentAt(fit, t);
  return s ? evaluateCurveFit(s.fit, t) : null;
}

export function isRate(target: FitTarget): boolean {
  return target === "Vx" || target === "Vy" || target === "Omega";
}

/**
 * A velocity next to a break is measured across both motions, so it belongs to neither.
 * Rust leaves the same frames out of its RMS.
 */
export function straddlesBreak(fit: AutoFit, frame: number): boolean {
  return (
    isRate(fit.target) &&
    fit.segments.some((s) => s.last - s.first >= 4 && (frame === s.first || frame === s.last))
  );
}

/**
 * Line geometry in data units, limited to the visible times. Stretches that meet are one
 * line; a sudden change breaks it and is returned as a separate vertical step.
 */
export function autoFitLines(fit: AutoFit, tMin: number, tMax: number): { curves: XY[][]; steps: [XY, XY][] } {
  const curves: XY[][] = [];
  const steps: [XY, XY][] = [];
  const ends = fit.segments.flatMap((s) => [s.start_s, s.end_s].map((t) => evaluateCurveFit(s.fit, t)));
  const close = 1e-3 * (Math.max(...ends) - Math.min(...ends)) + 1e-12;
  let previous: { t: number; y: number; line: XY[] } | null = null;
  for (const s of fit.segments) {
    const at = (t: number): XY => ({ x: t, y: evaluateCurveFit(s.fit, t) });
    const start = at(s.start_s);
    const touching: boolean = previous !== null && Math.abs(previous.t - s.start_s) < 1e-9;
    const joined: boolean = touching && Math.abs(previous!.y - start.y) <= close;
    if (touching && !joined && s.start_s >= tMin && s.start_s <= tMax) {
      steps.push([{ x: s.start_s, y: previous!.y }, start]);
    }
    const lo = Math.max(s.start_s, tMin);
    const hi = Math.min(s.end_s, tMax);
    let line: XY[] = joined ? previous!.line : [];
    if (hi > lo) {
      const f = s.fit;
      const n =
        f.model === "Sinusoidal"
          ? Math.min(2000, Math.max(60, Math.ceil((hi - lo) * f.frequency_hz * 40)))
          : f.model === "Quadratic"
            ? 60
            : 1;
      if (line.length === 0) curves.push(line);
      for (let i = line.length === 0 ? 0 : 1; i <= n; i++) line.push(at(lo + ((hi - lo) * i) / n));
    } else {
      line = [];
    }
    previous = { t: s.end_s, y: at(s.end_s).y, line };
  }
  return { curves, steps };
}

/** With one object the fit is plain ink; with several, each is a deeper shade of its object. */
export function autoFitColor(color: string, ink: string, alone: boolean): string {
  const parse = (h: string) => /^#([0-9a-f]{6})$/i.exec(h)?.[1]?.match(/../g)?.map((v) => parseInt(v, 16));
  const a = parse(color);
  const b = parse(ink);
  if (alone || !a || !b) return ink;
  return `#${a.map((v, i) => Math.round(v * 0.55 + b[i]! * 0.45).toString(16).padStart(2, "0")).join("")}`;
}

export const MOTION_LABELS: Record<AutoSegment["motion"], string> = {
  rest: "At rest",
  constant_velocity: "Constant velocity",
  constant_acceleration: "Constant acceleration",
  oscillation: "Oscillation",
};

/** Symbols (`v_x` style) for the first and second rate of change of the fitted motion. */
export function rateSymbols(target: FitTarget): { velocity: string; acceleration: string } {
  if (target === "Angle" || target === "Omega") return { velocity: "ω", acceleration: "α" };
  const axis = target === "X" || target === "Vx" ? "x" : "y";
  return { velocity: `v_${axis}`, acceleration: `a_${axis}` };
}

/** Split `v_x`-style symbols from plain text, so each surface can typeset its subscripts. */
export function factParts(text: string): { text: string; sub?: string }[] {
  return text
    .split(/([va]_[xy])/)
    .filter((t) => t.length > 0)
    .map((t) => (/^[va]_[xy]$/.test(t) ? { text: t[0]!, sub: t[2]! } : { text: t }));
}

function measured(value: number, se: number | null, unit: string): string {
  return `${formatMinus(value, 3)}${se !== null && se >= 5e-4 ? ` ± ${se.toFixed(3)}` : ""} ${unit}`;
}

/** What the stretch says about the motion, in the same terms for x(t) and v(t) graphs. */
export function segmentFacts(s: AutoSegment): string {
  const f = s.fit;
  const sym = rateSymbols(f.target);
  if (f.model === "Sinusoidal") {
    return `f = ${formatNum(f.frequency_hz, 3)} Hz, A = ${formatNum(f.amplitude, 3)} ${f.unit}`;
  }
  const rate = isRate(f.target);
  const velocityUnit = rate ? f.unit : f.slope_unit;
  if (s.motion === "rest") return `${sym.velocity} = 0`;
  if (s.motion === "constant_velocity") {
    return `${sym.velocity} = ${rate ? measured(f.c0, null, velocityUnit) : measured(f.c1, f.slope_se, velocityUnit)}`;
  }
  const velocity = (t: number) => (rate ? evaluateCurveFit(f, t) : f.c1 + 2 * f.c2 * (t - f.reference_s));
  const acceleration = rate
    ? measured(f.c1, f.slope_se, f.slope_unit)
    : measured(2 * f.c2, f.second_derivative_se, f.curvature_unit);
  return `${sym.acceleration} = ${acceleration}, ${sym.velocity} ${formatMinus(velocity(s.start_s), 3)} → ${formatMinus(velocity(s.end_s), 3)} ${velocityUnit}`;
}

/** The sudden change that begins this stretch, or null. */
export function jumpText(s: AutoSegment): string | null {
  if (s.jump === null) return null;
  const f = s.fit;
  const unit = isRate(f.target) ? f.unit : f.slope_unit;
  return `Δ${rateSymbols(f.target).velocity} = ${formatMinus(s.jump, 3)} ${unit}`;
}
