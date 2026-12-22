import type { CurveFit, Fit, Sample } from "../adapter/types";
import {
  evaluateCurveFit,
  evaluateFit,
  formatCurveFitEquation,
  formatFitEquation,
  formatMinus,
  formatNum,
} from "../utils/format";
import type { PlotSeries, SeriesPoint, StyleKeyItem } from "./graphRenderer";
import {
  bandRuns,
  boundaryTime,
  connectedRuns,
  drawOrder,
  formatTick,
  heldStep,
  legendSeries,
  markerCover,
  MEASURE_STYLE,
  niceTicks,
  quantitySymbol,
  seriesObjectKey,
  seriesPoints,
  seriesRole,
  sigmaKeyLabel,
  sigmaVisibility,
  smoothStep,
  splitSymbol,
  STYLE_KEY_LABELS,
  styleKeyItems,
  uncertaintyMode,
} from "./graphRenderer";
import {
  autoFitColor,
  autoFitLines,
  factParts,
  jumpText,
  matchingAutoFits,
  MOTION_LABELS,
  segmentFacts,
  type ObjectAutoFit,
} from "./autoFit";
import type { QuantityDef } from "./metrics";
import { GRAPH_H, GRAPH_W, pngScale, type PngWidth } from "./pngSize";
import { isValidViewport, type ViewportBounds } from "./viewport";

export interface GraphExportPayload {
  experimentTitle: string;
  subtitle: string;
  quantity: QuantityDef;
  series: PlotSeries[];
  fit: Fit | null;
  curveFit?: CurveFit | null;
  /** Automatic fits, one per object, as on screen. */
  autoFits?: readonly ObjectAutoFit[] | null;
  fitRange: { first: number; last: number } | null;
  /** Original measurements for the fit curve and range (see GraphRenderState.baseSamples). */
  baseSamples?: Sample[];
  /** Draw series `sigma` as ±1σ error bars or a band, as on screen. */
  uncertainty?: "bars" | "band" | null;
  /** Segment boundaries drawn as dashed verticals on time plots. */
  boundaries?: readonly { frame: number; t_s: number }[];
  /** Candidate velocity-change markers (`tracks[].impact_frames`), inferred automatically. */
  impactMarkers?: readonly { frame: number; t_s: number; trackLabel?: string }[];
  /** Key for the measurement view's styles, as on screen. */
  styleKey?: readonly StyleKeyItem[] | null;
  /**
   * Provenance lines under the title, e.g. "Smoothed velocity · window ≤ 11 · ±1σ" or
   * "Fit uses the original measurements". Plain text.
   */
  notes?: readonly string[];
  /** Optional explicit coordinate viewport (exports the currently visible zoomed region). */
  viewport?: ViewportBounds | null;
  /** Show gridlines (default true). */
  showGrid?: boolean;
  /** Show data point markers (default true). */
  showMarkers?: boolean;
}

/** Layout size. Saved PNGs use the same layout with more pixels. */
const W = GRAPH_W;
const H = GRAPH_H;

// Publication palette: the light theme's ink, greys and hairlines on white.
const INK = "#1d1d1f";
const SECONDARY = "#5f5f66";
const AXIS_TEXT = "#76767d";
const GRID_OPACITY = 0.07;
const ZERO_OPACITY = 0.28;
/** Fit / interval range: the light theme's inkSoft bracket and the interval wash. */
const BRACKET_OPACITY = 0.45;
const BRACKET_OFFSET = 3.5;
const RANGE_WASH_OPACITY = 0.035;

const SANS = `-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif`;
const SERIF = `'New York', 'Iowan Old Style', Charter, Georgia, serif`;

/** Rough advance widths for layout (SVG text can't be measured without a DOM). */
const TICK_CHAR_W = 6.3;
const TITLE_CHAR_W = 6.6;
const NOTE_CHAR_W = 5.9;
const SUBTITLE_CHAR_W = 6.9;

/** Provenance notes under the subtitle: at most this many lines, 15 px apart. */
const MAX_NOTES = 4;
const NOTE_LINE_H = 15;
const NOTE_FIRST_Y = 87;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const f1 = (v: number) => v.toFixed(1);

/** Axis title "symbol  unit": italic serif symbol (with a component subscript) in ink, unit muted. */
function axisTitle(sym: string, unit: string, x: number, y: number, anchor: "start" | "end"): string {
  const [base, sub] = splitSymbol(sym);
  let markup = `<tspan font-family="${SERIF}" font-style="italic" font-size="14">${escapeXml(base)}</tspan>`;
  if (sub) {
    markup += `<tspan font-family="${SERIF}" font-style="italic" font-size="10" dy="3">${escapeXml(sub)}</tspan>`;
  }
  markup += `<tspan fill="${AXIS_TEXT}" dx="6"${sub ? ` dy="-3"` : ""}>${escapeXml(unit)}</tspan>`;
  return `<text x="${f1(x)}" y="${f1(y)}" text-anchor="${anchor}" font-size="12" fill="${INK}">${markup}</text>`;
}

/** Wraps standalone variable letters of an equation in math italics. */
function italicizeVariables(escaped: string): string {
  return escaped.replace(
    /\b([xyt])\b/g,
    `<tspan font-family="${SERIF}" font-style="italic">$1</tspan>`
  );
}

/** Ellipsizes plain text to an estimated width (SVG text can't be measured without a DOM). */
function fitText(text: string, maxW: number, charW: number): string {
  const max = Math.max(4, Math.floor(maxW / charW));
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

type MapFn = (v: number) => number;

function pointList(run: readonly SeriesPoint[], mapX: MapFn, mapY: MapFn): string {
  return run.map((p) => `${f1(mapX(p.x))},${f1(mapY(p.y))}`).join(" ");
}

/**
 * One point's ±1σ error bar as path data: vertical for y, horizontal for x on trajectories.
 * Caps are left off a bar that hides under its marker. Only called for a non-null sigma.
 */
function sigmaBarPath(
  p: SeriesPoint,
  cover: number,
  timePlot: boolean,
  mapX: MapFn,
  mapY: MapFn
): string {
  const cap = MEASURE_STYLE.capHalf;
  const px = mapX(p.x);
  const py = mapY(p.y);
  let d = "";
  if (p.sy !== null) {
    const y0 = mapY(p.y + p.sy);
    const y1 = mapY(p.y - p.sy);
    d += `M${f1(px)} ${f1(y0)}V${f1(y1)}`;
    if (Math.abs(y1 - y0) / 2 > cover + 0.5) {
      d += `M${f1(px - cap)} ${f1(y0)}H${f1(px + cap)}M${f1(px - cap)} ${f1(y1)}H${f1(px + cap)}`;
    }
  }
  if (!timePlot && p.sx !== null) {
    const x0 = mapX(p.x - p.sx);
    const x1 = mapX(p.x + p.sx);
    d += `M${f1(x0)} ${f1(py)}H${f1(x1)}`;
    if (Math.abs(x1 - x0) / 2 > cover + 0.5) {
      d += `M${f1(x0)} ${f1(py - cap)}V${f1(py + cap)}M${f1(x1)} ${f1(py - cap)}V${f1(py + cap)}`;
    }
  }
  return d;
}

/** A group of ±1σ bars for one series, one element per frame. */
function sigmaBarGroup(
  points: readonly SeriesPoint[],
  role: ReturnType<typeof seriesRole>,
  color: string,
  timePlot: boolean,
  mapX: MapFn,
  mapY: MapFn
): string {
  const items: string[] = [];
  for (const p of points) {
    if (p.sy === null && (timePlot || p.sx === null)) continue;
    const d = sigmaBarPath(p, markerCover(role, p.held), timePlot, mapX, mapY);
    if (d) items.push(`<path class="sigma-bar" data-frame="${p.frame}" d="${d}"/>`);
  }
  if (items.length === 0) return "";
  return `<g class="sigma-bars" fill="none" stroke="${color}" stroke-opacity="${MEASURE_STYLE.sigmaAlpha}" stroke-width="${MEASURE_STYLE.sigmaWidth}">${items.join("")}</g>`;
}

/** A kept raw value (smoothing withheld): a hollow circle in the series color. */
function heldMarker(p: SeriesPoint, color: string, px: string, py: string, outside: boolean): string {
  return `<circle class="held" data-frame="${p.frame}" cx="${px}" cy="${py}" r="${MEASURE_STYLE.heldR}" fill="#ffffff" stroke="${color}" stroke-width="${MEASURE_STYLE.heldStroke}"${outside ? ` opacity="${MEASURE_STYLE.outsideAlpha}"` : ""}/>`;
}

/** One style key glyph in ink, 14 px wide, centered on `y`. */
function keyGlyph(key: StyleKeyItem, sigmaMode: "bars" | "band", x: number, y: number): string {
  const st = MEASURE_STYLE;
  const cx = f1(x + 7);
  const cy = f1(y);
  switch (key) {
    case "raw":
      return `<circle cx="${cx}" cy="${cy}" r="${st.overlayDotR}" fill="${INK}" fill-opacity="${st.overlayDotAlpha}"/>`;
    case "smoothed":
      return (
        `<path d="M${f1(x + 1)} ${cy}H${f1(x + 13)}" stroke="${INK}" stroke-opacity="${st.smoothLineAlpha}" stroke-width="${st.smoothLineWidth}" stroke-linecap="round"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${st.smoothDotR}" fill="${INK}"/>`
      );
    case "held":
      return `<circle cx="${cx}" cy="${cy}" r="${st.heldR}" fill="#ffffff" stroke="${INK}" stroke-width="${st.heldStroke}"/>`;
    case "sigma":
      if (sigmaMode === "band") {
        return `<rect x="${f1(x)}" y="${f1(y - 4)}" width="14" height="8" fill="${INK}" fill-opacity="${st.bandAlpha + 0.04}"/>`;
      }
      return `<path d="M${cx} ${f1(y - 5.5)}V${f1(y + 5.5)}M${f1(x + 7 - st.capHalf)} ${f1(y - 5.5)}H${f1(x + 7 + st.capHalf)}M${f1(x + 7 - st.capHalf)} ${f1(y + 5.5)}H${f1(x + 7 + st.capHalf)}" stroke="${INK}" stroke-opacity="${Math.min(1, st.sigmaAlpha + 0.2)}" stroke-width="${st.sigmaWidth}" fill="none"/>`;
  }
}

/** Estimated advance width of 12 px sans text, by character class (no DOM to measure). */
function keyTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    if ("mwMW".includes(ch)) w += 9.6;
    else if (" .,:;·'|!ijlft".includes(ch)) w += 3.6;
    else if (ch === "r") w += 4.4;
    else if (/[A-Z]/.test(ch)) w += 8;
    else if (/[0-9]/.test(ch)) w += 7;
    else w += 6.7;
  }
  return w;
}

/**
 * The measurement view's style key, laid out right-to-left from `right` on the text
 * baseline `y`. Each label starts right after its glyph; estimation error only changes
 * the space between entries.
 */
function styleKeySvg(
  items: readonly StyleKeyItem[],
  sigmaMode: "bars" | "band",
  sigmaLabel: string,
  right: number,
  y: number
): { markup: string; left: number } {
  const glyphW = 14;
  const glyphGap = 5;
  const itemGap = 14;
  const out: string[] = [];
  let cursor = right;
  for (let i = items.length - 1; i >= 0; i--) {
    const k = items[i]!;
    const label = k === "sigma" ? sigmaLabel : STYLE_KEY_LABELS[k];
    const textX = cursor - keyTextWidth(label);
    const glyphX = textX - glyphGap - glyphW;
    out.unshift(
      keyGlyph(k, sigmaMode, glyphX, y - 4) +
        `<text x="${f1(textX)}" y="${f1(y)}" font-size="12" fill="${SECONDARY}">${escapeXml(label)}</text>`
    );
    cursor = glyphX - itemGap;
  }
  return { markup: `<g class="style-key">${out.join("")}</g>`, left: cursor + itemGap };
}

const SUMMARY_LINE_H = 16;
const SUMMARY_INDENT = 92;
const MAX_SUMMARY_LINES = 8;

function typesetFacts(text: string): string {
  let lowered = false;
  return factParts(text)
    .map((p) => {
      const back = lowered ? ` dy="-2.5"` : "";
      lowered = p.sub !== undefined;
      return p.sub
        ? `<tspan font-family="${SERIF}" font-style="italic"${back}>${p.text}</tspan><tspan font-size="8.5" dy="2.5">${p.sub}</tspan>`
        : `<tspan${back}>${escapeXml(p.text)}</tspan>`;
    })
    .join("");
}

/** Each object's motions as wrapped lines of text. A long list ends with what was left out. */
function autoFitSummary(fits: readonly ObjectAutoFit[]): { name: string; text: string }[] {
  const limit = Math.floor((W - 48 - 40 - SUMMARY_INDENT) / 5.6);
  const perObject = Math.max(1, Math.floor(MAX_SUMMARY_LINES / Math.max(1, fits.length)));
  return fits.slice(0, MAX_SUMMARY_LINES).flatMap(({ label, fit }) => {
    const lines: string[] = [""];
    let shown = 0;
    for (const s of fit.segments) {
      const jump = jumpText(s);
      const facts = s.motion === "rest" ? "" : ` ${segmentFacts(s)}`;
      const item = `${formatNum(s.start_s, 2)}–${formatNum(s.end_s, 2)} s: ${jump ? `${jump}, then ` : ""}${jump ? MOTION_LABELS[s.motion].toLowerCase() : MOTION_LABELS[s.motion]}${facts}`;
      const last = lines[lines.length - 1]!;
      const joined = last ? `${last}  ·  ${item}` : item;
      if (joined.length <= limit || !last) lines[lines.length - 1] = joined;
      else if (lines.length < perObject) lines.push(item);
      else break;
      shown += 1;
    }
    const left = fit.segments.length - shown;
    if (left > 0) lines[lines.length - 1] += `  ·  ${left} more`;
    return lines.map((text, i) => ({ name: i === 0 ? fitText(label, SUMMARY_INDENT - 8, NOTE_CHAR_W) : "", text }));
  });
}

/**
 * Generates a crisp publication-ready vector SVG for AP Physics lab reports.
 */
export function buildGraphSvg(payload: GraphExportPayload): string {
  const q = payload.quantity;
  const timePlot = q.id !== "y_x";
  const curveFit =
    payload.curveFit && q.fitTarget !== null && payload.curveFit.target === q.fitTarget
      ? payload.curveFit
      : null;
  const fit = !curveFit && payload.fit && q.fitAxis === payload.fit.axis ? payload.fit : null;
  const autoFits =
    curveFit || fit
      ? []
      : matchingAutoFits(payload.autoFits, q.fitTarget, new Set(payload.series.map(seriesObjectKey)));
  const autoRows = autoFitSummary(autoFits);
  const oneCurve = curveFit !== null || fit !== null;
  const hasFit = oneCurve || autoFits.length > 0;
  const sigmaMode = uncertaintyMode(payload.uncertainty, timePlot);
  // Fit curve and range always use the original measurements, never smoothed values
  const base = payload.baseSamples ?? payload.series[0]?.samples ?? [];

  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;

  for (const ser of payload.series) {
    for (const row of ser.samples) {
      const xv = q.getX(row);
      const yv = q.getY(row);
      if (xv !== null && yv !== null && Number.isFinite(xv) && Number.isFinite(yv)) {
        if (xv < xMin) xMin = xv;
        if (xv > xMax) xMax = xv;
        if (yv < yMin) yMin = yv;
        if (yv > yMax) yMax = yv;
      }
    }
  }

  // ±1σ extents join the range when shown, so bars and bands are never clipped
  if (sigmaMode && Number.isFinite(xMin) && Number.isFinite(yMin)) {
    for (const ser of payload.series) {
      if (!ser.sigma) continue;
      for (const p of seriesPoints(ser, q)) {
        if (p.sy !== null) {
          yMin = Math.min(yMin, p.y - p.sy);
          yMax = Math.max(yMax, p.y + p.sy);
        }
        if (!timePlot && p.sx !== null) {
          xMin = Math.min(xMin, p.x - p.sx);
          xMax = Math.max(xMax, p.x + p.sx);
        }
      }
    }
  }

  if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) {
    xMin = 0;
    xMax = 1;
    yMin = 0;
    yMax = 1;
  }

  const xSpan = Math.max(1e-9, xMax - xMin);
  const ySpan = Math.max(1e-9, yMax - yMin);
  xMin -= xSpan * 0.04;
  xMax += xSpan * 0.04;
  yMin -= ySpan * 0.1;
  yMax += ySpan * 0.1;

  if (isValidViewport(payload.viewport)) {
    xMin = payload.viewport.xMin;
    xMax = payload.viewport.xMax;
    yMin = payload.viewport.yMin;
    yMax = payload.viewport.yMax;
  }

  const showGrid = payload.showGrid !== false;
  const showMarkers = payload.showMarkers !== false;

  const yTicks = niceTicks(yMin, yMax, 7);
  const yStep = yTicks.length >= 2 ? Math.abs(yTicks[1]! - yTicks[0]!) : 1;
  const yLabels = yTicks.map((t) => formatTick(t, yStep));
  const gutter = Math.max(...yLabels.map((l) => l.length)) * TICK_CHAR_W;

  // Layout
  const marginX = 48;
  const plotLeft = Math.round(marginX + gutter + 10);
  const plotRight = W - 40;
  const notes = (payload.notes ?? [])
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
    .slice(0, MAX_NOTES);
  const plotTop = 112 + notes.length * NOTE_LINE_H;
  const footerH = oneCurve ? 66 : autoRows.length > 0 ? 22 + autoRows.length * SUMMARY_LINE_H : 0;
  const plotBottom = H - 44 - footerH;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  const mapX = (x: number) => plotLeft + ((x - xMin) / (xMax - xMin)) * plotW;
  const mapY = (y: number) => plotTop + (1 - (y - yMin) / (yMax - yMin)) * plotH;

  const xTicks = niceTicks(xMin, xMax, 8);
  const xStep = xTicks.length >= 2 ? Math.abs(xTicks[1]! - xTicks[0]!) : 1;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
  );
  parts.push(`<title>${escapeXml(q.title)}</title>`);
  parts.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(`<g font-family="${SANS}" style="font-variant-numeric: tabular-nums">`);

  // Title & subtitle, top-left
  parts.push(
    `<text x="${marginX}" y="46" font-size="19" font-weight="600" letter-spacing="-0.2" fill="${INK}">${escapeXml(q.title)}</text>`
  );
  parts.push(
    `<text x="${marginX}" y="68" font-size="12.5" fill="${SECONDARY}">${escapeXml(payload.experimentTitle)} · ${escapeXml(payload.subtitle)}</text>`
  );

  // Legend, top-right on the title row (only when comparing): one entry per object, so a
  // raw overlay and its smoothed curve share one
  const legend = legendSeries(payload.series);
  if (legend.length > 1) {
    let cursor = plotRight;
    const items: string[] = [];
    for (let i = legend.length - 1; i >= 0; i--) {
      const ser = legend[i]!;
      const tw = ser.label.length * TITLE_CHAR_W;
      const textX = cursor - tw;
      const dotX = textX - 9;
      items.push(
        `<circle cx="${f1(dotX)}" cy="64" r="4" fill="${escapeXml(ser.color)}"/>` +
          `<text x="${f1(textX)}" y="68" font-size="12" fill="${INK}">${escapeXml(ser.label)}</text>`
      );
      cursor = dotX - 4 - 14;
    }
    parts.push(items.join(""));
  }

  // Measurement view style key: on the title row, or under the legend when comparing
  const keyItems = styleKeyItems(payload.styleKey);
  let keyY = legend.length > 1 ? NOTE_FIRST_Y : 68;
  let keyLeft = Infinity;
  if (keyItems.length > 0) {
    const keyMode = sigmaMode ?? "bars";
    const sigmaLabel = keyItems.includes("sigma")
      ? sigmaKeyLabel(sigmaVisibility(payload.series, q, keyMode, timePlot, mapX, mapY))
      : STYLE_KEY_LABELS.sigma;
    let key = styleKeySvg(keyItems, keyMode, sigmaLabel, plotRight, keyY);
    // A long subtitle keeps the title row: the key moves down a row
    const subtitleW = (payload.experimentTitle.length + 3 + payload.subtitle.length) * SUBTITLE_CHAR_W;
    if (keyY !== NOTE_FIRST_Y && key.left < marginX + subtitleW + 16) {
      keyY = NOTE_FIRST_Y;
      key = styleKeySvg(keyItems, keyMode, sigmaLabel, plotRight, keyY);
    }
    parts.push(key.markup);
    keyLeft = key.left;
  }

  // Provenance notes, small and muted under the subtitle (clear of the key on its row)
  notes.forEach((note, i) => {
    const y = NOTE_FIRST_Y + i * NOTE_LINE_H;
    const limit = (y === keyY && Number.isFinite(keyLeft) ? keyLeft - 18 : plotRight) - marginX;
    parts.push(
      `<text class="note" x="${marginX}" y="${y}" font-size="11" fill="${AXIS_TEXT}">${escapeXml(fitText(note, limit, NOTE_CHAR_W))}</text>`
    );
  });

  // Y axis title, unrotated, above the tick column
  parts.push(axisTitle(quantitySymbol(q.yLabel), q.yUnit, marginX, plotTop - 18, "start"));

  // Fit / interval range, as on screen: a quiet 1 px bracket just under the plot with 3 px end
  // ticks. Interval exports (no fit) add a barely-there wash with no edge lines; curve-fit
  // exports leave the plot clear for the fit curve. Omitted when the range covers every
  // plotted point, where it would only restate the plot's extent.
  if (payload.fitRange && timePlot) {
    const fr = payload.fitRange;
    let firstT: number | null = null;
    let lastT: number | null = null;
    let excludesData = false;
    for (const r of base) {
      if (firstT === null && r.frame >= fr.first) firstT = r.t_s;
      if (r.frame <= fr.last) lastT = r.t_s;
      if (!excludesData && (r.frame < fr.first || r.frame > fr.last)) {
        const xv = q.getX(r);
        const yv = q.getY(r);
        excludesData = xv !== null && yv !== null && Number.isFinite(xv) && Number.isFinite(yv);
      }
    }
    if (excludesData && firstT !== null && lastT !== null) {
      const rx0 = Math.max(plotLeft, mapX(firstT));
      const rx1 = Math.min(plotRight, mapX(lastT));
      if (rx1 > rx0) {
        if (!hasFit) {
          parts.push(
            `<rect x="${f1(rx0)}" y="${plotTop}" width="${f1(rx1 - rx0)}" height="${plotH}" fill="${INK}" fill-opacity="${RANGE_WASH_OPACITY}"/>`
          );
        }
        const a = Math.round(rx0) + 0.5;
        const b = Math.max(a, Math.round(rx1) - 0.5);
        const y = plotBottom + BRACKET_OFFSET;
        parts.push(
          `<path d="M${f1(a)} ${f1(y - BRACKET_OFFSET)}V${f1(y)}H${f1(b)}V${f1(y - BRACKET_OFFSET)}" fill="none" stroke="${INK}" stroke-opacity="${BRACKET_OPACITY}" stroke-width="1" stroke-linejoin="miter"/>`
        );
      }
    }
  }

  // Hairline grid; zero lines stronger
  const grid: string[] = [];
  const zero: string[] = [];
  for (const xt of xTicks) {
    const px = mapX(xt);
    if (px < plotLeft - 0.5 || px > plotRight + 0.5) continue;
    (Math.abs(xt) < 1e-12 ? zero : grid).push(`M${f1(px)} ${plotTop}V${plotBottom}`);
  }
  yTicks.forEach((yt, i) => {
    const py = mapY(yt);
    if (py < plotTop - 0.5 || py > plotBottom + 0.5) return;
    (Math.abs(yt) < 1e-12 ? zero : grid).push(`M${plotLeft} ${f1(py)}H${plotRight}`);
    parts.push(
      `<text x="${plotLeft - 10}" y="${f1(py + 4)}" text-anchor="end" font-size="11" fill="${AXIS_TEXT}">${escapeXml(yLabels[i]!)}</text>`
    );
  });
  if (showGrid) {
    if (grid.length) {
      parts.push(`<path d="${grid.join("")}" stroke="#000000" stroke-opacity="${GRID_OPACITY}" stroke-width="1" fill="none"/>`);
    }
    if (zero.length) {
      parts.push(`<path d="${zero.join("")}" stroke="#000000" stroke-opacity="${ZERO_OPACITY}" stroke-width="1" fill="none"/>`);
    }
  } else {
    parts.push(
      `<path d="M${plotLeft} ${plotTop}V${plotBottom}H${plotRight}" stroke="#000000" stroke-opacity="${ZERO_OPACITY}" stroke-width="1" fill="none"/>`
    );
  }

  // Segment boundaries: quiet dashed verticals between segments, each labeled "break"
  if (timePlot && payload.boundaries && payload.boundaries.length > 0) {
    const d: string[] = [];
    const labels: string[] = [];
    const labelW = 5 * 5.6;
    let lastRight = -Infinity;
    const xs = payload.boundaries.map((b) => mapX(boundaryTime(b, base))).sort((a, b) => a - b);
    for (const px of xs) {
      if (px < plotLeft - 0.5 || px > plotRight + 0.5) continue;
      d.push(`M${f1(px)} ${plotTop}V${plotBottom}`);
      let lx = px + 3;
      if (lx + labelW > plotRight - 2) lx = px - 3 - labelW;
      if (lx < lastRight + 6 || lx < plotLeft + 2) continue;
      labels.push(
        `<text class="boundary-label" x="${f1(lx)}" y="${plotTop + 11}" font-size="10" fill="${AXIS_TEXT}">break</text>`
      );
      lastRight = lx + labelW;
    }
    if (d.length) {
      parts.push(
        `<path class="boundary" d="${d.join("")}" stroke="#000000" stroke-opacity="${ZERO_OPACITY}" stroke-width="1" stroke-dasharray="4 4" fill="none"/>`
      );
      parts.push(...labels);
    }
  }

  // Candidate velocity-change markers (`tracks[].impact_frames`), automatically inferred
  if (timePlot && payload.impactMarkers && payload.impactMarkers.length > 0) {
    const d: string[] = [];
    const labels: string[] = [];
    const labelW = 3 * 6.2;
    let lastRight = -Infinity;
    const seen = new Set<string>();
    const xs = payload.impactMarkers.map((m) => mapX(m.t_s)).sort((a, b) => a - b);
    for (const px of xs) {
      if (px < plotLeft - 0.5 || px > plotRight + 0.5) continue;
      const key = f1(px);
      if (seen.has(key)) continue;
      seen.add(key);
      d.push(`M${key} ${plotTop}V${plotBottom}`);
      let lx = px + 3;
      if (lx + labelW > plotRight - 2) lx = px - 3 - labelW;
      if (lx < lastRight + 6 || lx < plotLeft + 2) continue;
      labels.push(
        `<text class="impact-label" x="${f1(lx)}" y="${plotTop + 11}" font-size="10" fill="#a86a00">Δv?</text>`
      );
      lastRight = lx + labelW;
    }
    if (d.length) {
      parts.push(
        `<path class="impact-marker" d="${d.join("")}" stroke="#a86a00" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="3 3" fill="none"/>`
      );
      parts.push(...labels);
    }
  }

  // X axis title at the bottom right, on the tick row; colliding ticks are skipped
  const xSym = quantitySymbol(q.xLabel);
  const xTitleW = xSym.length * 8 + 6 + q.xUnit.length * TITLE_CHAR_W;
  const tickY = plotBottom + 22;
  parts.push(axisTitle(xSym, q.xUnit, plotRight, tickY, "end"));
  for (const xt of xTicks) {
    const px = mapX(xt);
    if (px < plotLeft - 0.5 || px > plotRight + 0.5) continue;
    const label = formatTick(xt, xStep);
    if (px + (label.length * TICK_CHAR_W) / 2 > plotRight - xTitleW - 12) continue;
    parts.push(
      `<text x="${f1(px)}" y="${tickY}" text-anchor="middle" font-size="11" fill="${AXIS_TEXT}">${escapeXml(label)}</text>`
    );
  }

  // Data: thin connecting lines (broken across null gaps), then markers. Clipped a little
  // outside the plot so edge markers stay whole but a steep fit never runs into the labels.
  parts.push(
    `<defs><clipPath id="plot-area"><rect x="${plotLeft - 6}" y="${plotTop - 6}" width="${plotW + 12}" height="${plotH + 12}"/></clipPath></defs>`
  );
  parts.push(`<g clip-path="url(#plot-area)">`);
  const range = payload.fitRange;
  const isOutside = (frame: number) => range !== null && (frame < range.first || frame > range.last);
  // Raw overlays beneath, then data, then smoothed estimates; bands under every line, bars
  // over the lines but under the fit curve and markers
  const bands: string[] = [];
  const lines: string[] = [];
  const bars: string[] = [];
  const markers: string[] = [];
  for (const ser of drawOrder(payload.series)) {
    const color = escapeXml(ser.color);
    const role = seriesRole(ser);
    const pts = seriesPoints(ser, q);
    const dash = ser.dashed ? ` stroke-dasharray="4 3"` : "";
    const polyline = (run: readonly SeriesPoint[], opacity: number, width: number) =>
      `<polyline fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"${dash} points="${pointList(run, mapX, mapY)}"/>`;

    // ±1σ band, split at nulls, breaks and frames without σ; lone points get a bar
    if (sigmaMode === "band" && ser.sigma) {
      const runs = bandRuns(pts);
      let d = "";
      for (const run of runs) {
        if (run.length < 2) continue;
        d += `M${run.map((p) => `${f1(mapX(p.x))} ${f1(mapY(p.y + p.sy!))}`).join("L")}`;
        d += `L${[...run].reverse().map((p) => `${f1(mapX(p.x))} ${f1(mapY(p.y - p.sy!))}`).join("L")}Z`;
      }
      if (d) {
        bands.push(
          `<path class="sigma-band" d="${d}" fill="${color}" fill-opacity="${MEASURE_STYLE.bandAlpha}" stroke="none"/>`
        );
      }
      const lone = runs.filter((r) => r.length === 1).map((r) => r[0]!);
      const group = sigmaBarGroup(lone, role, color, true, mapX, mapY);
      if (group) bars.push(group);
    }

    // Connecting lines, never across a null sample or a segment boundary
    if (role === "smoothed") {
      // Steps touching a kept raw value are ordinary data lines; the emphasis joins estimates only
      for (const run of connectedRuns(pts, heldStep)) {
        lines.push(polyline(run, MEASURE_STYLE.heldLineAlpha, MEASURE_STYLE.heldLineWidth));
      }
      for (const run of connectedRuns(pts, smoothStep)) {
        lines.push(polyline(run, MEASURE_STYLE.smoothLineAlpha, MEASURE_STYLE.smoothLineWidth));
      }
    } else {
      const overlay = role === "raw-overlay";
      for (const run of connectedRuns(pts)) {
        lines.push(
          polyline(
            run,
            overlay ? MEASURE_STYLE.overlayLineAlpha : 0.45,
            overlay ? MEASURE_STYLE.overlayLineWidth : 1.25
          )
        );
      }
    }

    if (sigmaMode === "bars" && ser.sigma) {
      const group = sigmaBarGroup(pts, role, color, timePlot, mapX, mapY);
      if (group) bars.push(group);
    }

    // Markers
    if (!showMarkers) continue;
    if (role === "data") {
      for (const p of pts) {
        const px = f1(mapX(p.x));
        const py = f1(mapY(p.y));
        const outside = isOutside(p.frame);
        if (p.held) {
          markers.push(heldMarker(p, color, px, py, outside));
          continue;
        }
        markers.push(
          `<g${outside ? ` opacity="0.35"` : ""}><circle cx="${px}" cy="${py}" r="5" fill="#ffffff"/><circle cx="${px}" cy="${py}" r="3.5" fill="${color}"/></g>`
        );
      }
      continue;
    }
    // Overlay and smoothed dots in groups, so overlapping translucent dots never darken
    const overlay = role === "raw-overlay";
    const r = overlay ? MEASURE_STYLE.overlayDotR : MEASURE_STYLE.smoothDotR;
    const baseOpacity = overlay ? MEASURE_STYLE.overlayDotAlpha : 1;
    for (const outsidePass of [false, true]) {
      const dots: string[] = [];
      for (const p of pts) {
        if (p.held || isOutside(p.frame) !== outsidePass) continue;
        dots.push(`<circle cx="${f1(mapX(p.x))}" cy="${f1(mapY(p.y))}" r="${r}"/>`);
      }
      if (dots.length === 0) continue;
      const opacity = Number((baseOpacity * (outsidePass ? MEASURE_STYLE.outsideAlpha : 1)).toFixed(3));
      markers.push(
        `<g class="${overlay ? "raw-overlay" : "smoothed"}" fill="${color}"${opacity < 1 ? ` opacity="${opacity}"` : ""}>${dots.join("")}</g>`
      );
    }
    for (const p of pts) {
      if (!p.held) continue;
      markers.push(heldMarker(p, color, f1(mapX(p.x)), f1(mapY(p.y)), isOutside(p.frame)));
    }
  }
  parts.push(...bands, ...lines, ...bars);

  // Fit curve in ink over the fit range
  if (oneCurve) {
    let t0: number | null = null;
    let t1 = 0;
    for (const r of base) {
      const okRange = !range || (r.frame >= range.first && r.frame <= range.last);
      if (!okRange || q.getY(r) === null) continue;
      if (t0 === null) t0 = r.t_s;
      t1 = r.t_s;
    }
    if (t0 !== null && t1 > t0) {
      const visT0 = Math.max(t0, xMin);
      const visT1 = Math.min(t1, xMax);
      if (visT1 > visT0) {
        const steps = curveFit?.model === "Sinusoidal" ? 240 : 120;
        const pts: string[] = [];
        for (let i = 0; i <= steps; i++) {
          const t = visT0 + ((visT1 - visT0) * i) / steps;
          const yv = curveFit ? evaluateCurveFit(curveFit, t) : evaluateFit(fit!, t);
          pts.push(`${f1(mapX(t))},${f1(mapY(yv))}`);
        }
        parts.push(
          `<polyline fill="none" stroke="${INK}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(" ")}"/>`
        );
      }
    }
  }

  parts.push(markers.join(""));

  // Automatic fits above the markers, with a light edge so they stay clear of dense points
  for (const { key, fit: auto } of autoFits) {
    const color = payload.series.find((s) => seriesObjectKey(s) === key)?.color ?? INK;
    const ink = autoFitColor(color, INK, autoFits.length === 1 && legend.length <= 1);
    const { curves, steps } = autoFitLines(auto, xMin, xMax);
    const lines = curves.map(
      (c) => `points="${c.map((p) => `${f1(mapX(p.x))},${f1(mapY(p.y))}`).join(" ")}"`
    );
    const style = `fill="none" stroke-linejoin="round" stroke-linecap="round"`;
    for (const l of lines) parts.push(`<polyline ${style} stroke="#ffffff" stroke-opacity="0.8" stroke-width="3.5" ${l}/>`);
    for (const l of lines) parts.push(`<polyline class="auto-fit" ${style} stroke="${ink}" stroke-width="2" ${l}/>`);
    for (const [a, b] of steps) {
      parts.push(
        `<path d="M${f1(mapX(a.x))} ${f1(mapY(a.y))}V${f1(mapY(b.y))}" fill="none" stroke="${ink}" stroke-width="1.5" stroke-dasharray="3 3"/>`
      );
    }
  }
  parts.push("</g>");

  // Footer: what each automatic fit found
  autoRows.forEach((row, i) => {
    const y = H - 18 - (autoRows.length - 1 - i) * SUMMARY_LINE_H;
    if (row.name) {
      parts.push(`<text x="${marginX}" y="${y}" font-size="11" font-weight="600" fill="${INK}">${escapeXml(row.name)}</text>`);
    }
    parts.push(
      `<text x="${marginX + SUMMARY_INDENT}" y="${y}" font-size="11" fill="${SECONDARY}">${typesetFacts(row.text)}</text>`
    );
  });

  // Footer: fit equation and key statistics
  if (curveFit) {
    const eq = italicizeVariables(escapeXml(formatCurveFitEquation(curveFit)));
    const rms = `RMS = ${formatNum(curveFit.rms, 4)} ${escapeXml(curveFit.unit)}`;
    const n = `<tspan font-family="${SERIF}" font-style="italic">n</tspan> = ${curveFit.count}`;
    let key: string;
    let r2 = "";
    if (curveFit.model === "Sinusoidal") {
      key = `<tspan font-family="${SERIF}" font-style="italic">f</tspan> = <tspan fill="${INK}" font-weight="600">${escapeXml(`${formatNum(curveFit.frequency_hz, 4)} Hz`)}</tspan> · <tspan font-family="${SERIF}" font-style="italic">T</tspan> = ${escapeXml(`${formatNum(curveFit.period_s, 4)} s`)} · <tspan font-family="${SERIF}" font-style="italic">A</tspan> = ${escapeXml(`${formatNum(curveFit.amplitude, 4)} ${curveFit.unit}`)}`;
      r2 = ` · R² = ${formatNum(curveFit.r_squared, 5)}`;
    } else if (curveFit.model === "Quadratic") {
      const val = curveFit.second_derivative ?? 2 * curveFit.c2;
      key = `2c₂ = <tspan fill="${INK}" font-weight="600">${escapeXml(`${formatMinus(val, 4)} ${curveFit.curvature_unit}`)}</tspan>`;
      if (curveFit.r_squared !== null) r2 = ` · R² = ${formatNum(curveFit.r_squared, 5)}`;
    } else {
      key = `c₁ = <tspan fill="${INK}" font-weight="600">${escapeXml(`${formatMinus(curveFit.c1, 4)} ${curveFit.slope_unit}`)}</tspan>`;
      if (curveFit.r_squared !== null) r2 = ` · R² = ${formatNum(curveFit.r_squared, 5)}`;
    }
    const fy = H - 52;
    parts.push(`<text x="${marginX}" y="${fy}" font-size="13.5" fill="${INK}">${eq}</text>`);
    parts.push(
      `<text x="${marginX}" y="${fy + 22}" font-size="12" fill="${SECONDARY}">${key} · ${rms} · ${n}${r2}</text>`
    );
  } else if (fit) {
    const eq = italicizeVariables(escapeXml(formatFitEquation(fit)));
    const stats = fit.statistics;
    const rms = `RMS = ${formatNum(fit.rms_m, 4)} m`;
    const n = `<tspan font-family="${SERIF}" font-style="italic">n</tspan> = ${fit.count}`;
    const r2 = stats && stats.r_squared !== null ? ` · R² = ${formatNum(stats.r_squared, 5)}` : "";
    const key =
      fit.model === "Quadratic"
        ? `<tspan font-family="${SERIF}" font-style="italic">a</tspan> = 2c₂ = <tspan fill="${INK}" font-weight="600">${escapeXml(`${formatMinus(2 * fit.c2_m_s2, 4)} m/s²`)}</tspan>`
        : `<tspan font-family="${SERIF}" font-style="italic">v</tspan> = c₁ = <tspan fill="${INK}" font-weight="600">${escapeXml(`${formatMinus(fit.c1_m_s, 4)} m/s`)}</tspan>`;
    const fy = H - 52;
    parts.push(
      `<text x="${marginX}" y="${fy}" font-size="13.5" fill="${INK}">${eq}</text>`
    );
    parts.push(
      `<text x="${marginX}" y="${fy + 22}" font-size="12" fill="${SECONDARY}">${key} · ${rms} · ${n}${r2}</text>`
    );
  }

  parts.push("</g>");
  parts.push("</svg>");
  return parts.join("\n");
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadGraphSvg(payload: GraphExportPayload): void {
  const svg = buildGraphSvg(payload);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const safeName = payload.experimentTitle.replace(/[^a-z0-9_-]+/gi, "_");
  triggerDownload(blob, `${safeName}_${payload.quantity.id}.svg`);
}

export async function renderGraphPngBlob(payload: GraphExportPayload, width: PngWidth): Promise<Blob> {
  const height = H * pngScale(width);
  // Rasterize the vector graph at its final size, so nothing is enlarged from a smaller image
  const svg = buildGraphSvg(payload).replace(
    `width="${W}" height="${H}" viewBox`,
    `width="${width}" height="${height}" viewBox`
  );
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Failed to rasterize SVG graph"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(img, 0, 0, width, height);
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!png) throw new Error("PNG export failed");
    return png;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadGraphPng(payload: GraphExportPayload, width: PngWidth): Promise<void> {
  const blob = await renderGraphPngBlob(payload, width);
  const safeName = payload.experimentTitle.replace(/[^a-z0-9_-]+/gi, "_");
  triggerDownload(blob, `${safeName}_${payload.quantity.id}.png`);
}

export async function copyGraphPng(payload: GraphExportPayload, width: PngWidth): Promise<void> {
  const blob = await renderGraphPngBlob(payload, width);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
