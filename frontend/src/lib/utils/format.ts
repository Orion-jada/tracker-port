import type { Clip, CurveFit, Fit, FitTarget, Media } from "../adapter/types";

export function formatNum(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  // Avoid displaying "-0.000"
  const clean = Math.abs(value) < 0.5 * Math.pow(10, -digits) ? 0 : value;
  const abs = Math.abs(clean);
  if (abs !== 0 && (abs >= 1e5 || abs < 1e-3)) {
    return clean.toExponential(Math.max(2, digits - 1));
  }
  return clean.toFixed(digits);
}

export function formatSigned(value: number, digits = 3): string {
  const clean = Math.abs(value) < 0.5 * Math.pow(10, -digits) ? 0 : value;
  const sign = clean >= 0 ? "+ " : "− ";
  return `${sign}${formatNum(Math.abs(clean), digits)}`;
}

export function formatMinus(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const str = formatNum(value, digits);
  return str.startsWith("-") ? `−${str.slice(1)}` : str;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  return `${formatMinus(seconds, 3)} s`;
}

export function formatDegrees(rad: number): string {
  const deg = (rad * 180) / Math.PI;
  return `${formatMinus(deg, 1)}°`;
}

export function formatFitEquation(fit: Fit): string {
  const axisVar = fit.axis === "X" ? "x" : "y";
  const tRef = formatNum(fit.reference_s, 3);
  const u = Math.abs(fit.reference_s) < 1e-4 ? "t" : `(t − ${tRef})`;
  const c0 = formatMinus(fit.c0_m, 4);
  const c1 = formatSigned(fit.c1_m_s, 4);
  if (fit.model === "Linear") {
    return `${axisVar}(t) = ${c0} ${c1}·${u}`;
  }
  const c2 = formatSigned(fit.c2_m_s2, 4);
  return `${axisVar}(t) = ${c0} ${c1}·${u} ${c2}·${u}²`;
}

/**
 * One typeset piece of an equation. `var` renders as a math-italic variable,
 * `num` as a tabular number, `op` as upright text (operators, parentheses,
 * spacing) and `sup` as a superscript exponent.
 */
export interface EquationPart {
  kind: "var" | "num" | "op" | "sup" | "sub";
  text: string;
}

export function fitTargetSymbol(target: FitTarget): { base: string; sub?: string; plain: string } {
  switch (target) {
    case "X":
      return { base: "x", plain: "x" };
    case "Y":
      return { base: "y", plain: "y" };
    case "Vx":
      return { base: "v", sub: "x", plain: "vx" };
    case "Vy":
      return { base: "v", sub: "y", plain: "vy" };
    case "Angle":
      return { base: "θ", plain: "θ" };
    case "Omega":
      return { base: "ω", plain: "ω" };
  }
}

export function evaluateCurveFit(fit: CurveFit, t: number): number {
  const u = t - fit.reference_s;
  if (fit.model === "Sinusoidal") {
    return fit.offset + fit.amplitude * Math.sin(fit.omega_rad_s * u + fit.phase_rad);
  }
  return fit.c0 + u * (fit.c1 + u * fit.c2);
}

export function formatCurveFitEquation(fit: CurveFit): string {
  const sym = fitTargetSymbol(fit.target).plain;
  const tRef = formatNum(fit.reference_s, 3);
  const u = Math.abs(fit.reference_s) < 1e-4 ? "t" : `(t − ${tRef})`;
  if (fit.model === "Sinusoidal") {
    const off = formatMinus(fit.offset, 4);
    const amp = formatNum(fit.amplitude, 4);
    const omega = formatNum(fit.omega_rad_s, 3);
    const phase = formatSigned(fit.phase_rad, 3);
    return `${sym}(t) = ${off} + ${amp}·sin(${omega}·${u} ${phase})`;
  }
  const c0 = formatMinus(fit.c0, 4);
  const c1 = formatSigned(fit.c1, 4);
  if (fit.model === "Linear") {
    return `${sym}(t) = ${c0} ${c1}·${u}`;
  }
  const c2 = formatSigned(fit.c2, 4);
  return `${sym}(t) = ${c0} ${c1}·${u} ${c2}·${u}²`;
}

export function curveFitEquationParts(fit: CurveFit): EquationPart[] {
  const sym = fitTargetSymbol(fit.target);
  const parts: EquationPart[] = [{ kind: "var", text: sym.base }];
  if (sym.sub) parts.push({ kind: "sub", text: sym.sub });
  parts.push(
    { kind: "op", text: "(" },
    { kind: "var", text: "t" },
    { kind: "op", text: ")" },
    { kind: "op", text: " = " }
  );

  const refText = formatNum(Math.abs(fit.reference_s), 3);
  const shifted = Number(refText) !== 0;

  const pushTime = () => {
    if (!shifted) {
      parts.push({ kind: "var", text: "t" });
      return;
    }
    parts.push(
      { kind: "op", text: "(" },
      { kind: "var", text: "t" },
      { kind: "op", text: fit.reference_s > 0 ? " − " : " + " },
      { kind: "num", text: refText },
      { kind: "op", text: ")" }
    );
  };

  if (fit.model === "Sinusoidal") {
    parts.push(
      { kind: "num", text: formatMinus(fit.offset, 4) },
      { kind: "op", text: " + " },
      { kind: "num", text: formatNum(fit.amplitude, 4) },
      { kind: "op", text: " sin(" },
      { kind: "num", text: formatNum(fit.omega_rad_s, 3) },
      { kind: "op", text: " " }
    );
    pushTime();
    const phaseMag = formatNum(Math.abs(fit.phase_rad), 3);
    if (Number(phaseMag) !== 0) {
      parts.push(
        { kind: "op", text: fit.phase_rad < 0 ? " − " : " + " },
        { kind: "num", text: phaseMag }
      );
    }
    parts.push({ kind: "op", text: ")" });
    return parts;
  }

  parts.push({ kind: "num", text: formatMinus(fit.c0, 4) });
  const pushTerm = (coef: number, squared: boolean) => {
    const magnitude = formatNum(Math.abs(coef), 4);
    const negative = coef < 0 && Number(magnitude) !== 0;
    parts.push(
      { kind: "op", text: negative ? " − " : " + " },
      { kind: "num", text: magnitude },
      { kind: "op", text: " " }
    );
    pushTime();
    if (squared) parts.push({ kind: "sup", text: "2" });
  };

  pushTerm(fit.c1, false);
  if (fit.model === "Quadratic") pushTerm(fit.c2, true);
  return parts;
}

/**
 * Structured form of `formatFitEquation` for typesetting, e.g.
 * y(t) = 0.2305 − 0.9884 (t − 0.462) − 5.1345 (t − 0.462)²
 * Uses real minus signs and an implicit (thin-space) product.
 */
export function fitEquationParts(fit: Fit): EquationPart[] {
  const axisVar = fit.axis === "X" ? "x" : "y";
  const parts: EquationPart[] = [
    { kind: "var", text: axisVar },
    { kind: "op", text: "(" },
    { kind: "var", text: "t" },
    { kind: "op", text: ")" },
    { kind: "op", text: " = " },
    { kind: "num", text: formatMinus(fit.c0_m, 4) },
  ];

  const refText = formatNum(Math.abs(fit.reference_s), 3);
  const shifted = Number(refText) !== 0;

  const pushTime = () => {
    if (!shifted) {
      parts.push({ kind: "var", text: "t" });
      return;
    }
    parts.push(
      { kind: "op", text: "(" },
      { kind: "var", text: "t" },
      { kind: "op", text: fit.reference_s > 0 ? " − " : " + " },
      { kind: "num", text: refText },
      { kind: "op", text: ")" }
    );
  };

  const pushTerm = (coef: number, squared: boolean) => {
    const magnitude = formatNum(Math.abs(coef), 4);
    const negative = coef < 0 && Number(magnitude) !== 0;
    parts.push(
      { kind: "op", text: negative ? " − " : " + " },
      { kind: "num", text: magnitude },
      { kind: "op", text: " " }
    );
    pushTime();
    if (squared) parts.push({ kind: "sup", text: "2" });
  };

  pushTerm(fit.c1_m_s, false);
  if (fit.model === "Quadratic") pushTerm(fit.c2_m_s2, true);
  return parts;
}

/** "Vertical Position vs Time" → "Vertical position vs time" (single letters kept as-is). */
export function sentenceCase(title: string): string {
  return title
    .split(" ")
    .map((word, i) => (i === 0 || word.length <= 1 ? word : word.toLowerCase()))
    .join(" ");
}

export function evaluateFit(fit: Fit, t: number): number {
  const u = t - fit.reference_s;
  return fit.c0_m + u * (fit.c1_m_s + u * fit.c2_m_s2);
}

/**
 * Display helper for frame time on the timeline when uncalibrated or between queries.
 * Mirrors Rust Clip::time for display readouts only; scientific series always come from Rust.
 */
export function frameTimeDisplay(frame: number, clip: Clip, media: Media): number {
  const startTs = media.timestamps[clip.start];
  const frameTs = media.timestamps[frame];
  if (!startTs || !frameTs) return 0;
  if (clip.capture_fps !== null && clip.capture_fps > 0) {
    return clip.t0_s + (frame - clip.start) / clip.capture_fps;
  }
  const elapsed =
    (frameTs.ticks * startTs.scale - startTs.ticks * frameTs.scale) /
    (frameTs.scale * startTs.scale);
  return clip.t0_s + elapsed;
}

export function estimateNativeFps(media: Media): number | null {
  if (media.timestamps.length < 2) return null;
  const first = media.timestamps[0]!;
  const last = media.timestamps[media.timestamps.length - 1]!;
  const totalSec =
    (last.ticks * first.scale - first.ticks * last.scale) / (last.scale * first.scale);
  if (totalSec <= 0) return null;
  return (media.timestamps.length - 1) / totalSec;
}

export function clipIncludes(clip: Clip, frame: number): boolean {
  return (
    clip.stride > 0 &&
    frame >= clip.start &&
    frame <= clip.end &&
    (frame - clip.start) % clip.stride === 0
  );
}

export function nearestClipFrame(clip: Clip, frame: number): number {
  if (frame <= clip.start) return clip.start;
  const maxStep = Math.floor((clip.end - clip.start) / clip.stride);
  if (frame >= clip.start + maxStep * clip.stride) {
    return clip.start + maxStep * clip.stride;
  }
  const step = Math.round((frame - clip.start) / clip.stride);
  return clip.start + Math.max(0, Math.min(maxStep, step)) * clip.stride;
}

export function humanizeBackendError(err: unknown): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  switch (raw) {
    case "stale_revision":
      return "Experiment state changed before this edit finished. State has been refreshed.";
    case "stale_frame":
      return "Frame changed before marking completed. Reloading the exact frame.";
    case "frame_pending":
      return "Waiting for the full-resolution frame to finish decoding before marking.";
    case "video_offline":
      return "Relink the source video before marking or calibrating on frames.";
    case "unsaved_changes":
      return "This experiment has unsaved changes.";
    case "session_closed":
      return "This experiment session is closed.";
    case "superseded":
      return "";
    default:
      return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
}

/** Student-facing wording for backend text: the UI calls a track an "object". */
export function objectWording(text: string): string {
  return text.replace(/\b([Tt])rack(s?)\b/g, (_m, t: string, s: string) =>
    `${t === "T" ? "O" : "o"}bject${s}`
  );
}

/** Student copy for a curve-fit error (`doc.fitError`). */
export function studentFitError(raw: string): string {
  if (/distinct marked times|enough distinct|enough marked/i.test(raw)) {
    return "Need more valid samples in the selected range for this fit model.";
  }
  if (/at least one cycle|frequency range/i.test(raw)) {
    return "Sinusoidal fits need at least 8 samples spanning one full cycle (narrow min/max Hz if needed).";
  }
  return objectWording(raw);
}

/** Student copy for a series or interval error (`doc.analysisError`, `doc.intervalError`). */
export function studentAnalysisError(raw: string): string {
  if (/must have a mass/i.test(raw)) {
    return "Give each selected object a mass to see the system's center of mass.";
  }
  if (/consecutive frames with defined velocities/i.test(raw)) {
    return "Mark at least 4 frames in a row in the range to measure an interval.";
  }
  return objectWording(raw);
}
