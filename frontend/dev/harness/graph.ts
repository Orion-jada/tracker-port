// Dev-only visual harness: draws real engine fixtures with the live graph renderer and the
// SVG export, so the measurement view can be inspected in a browser. Not part of the app.
import type { Measurements } from "../../src/lib/adapter/types";
import {
  measurementSeries,
  resolveUncertaintyStyle,
  rowsToSamples,
  trackRows,
  withLengthUnit,
  type MeasurementView,
} from "../../src/lib/measure/measurements";
import { buildGraphSvg } from "../../src/lib/plots/graphExport";
import { GraphRenderer, type PlotSeries, type StyleKeyItem } from "../../src/lib/plots/graphRenderer";
import { QUANTITY_MAP, type QuantityId } from "../../src/lib/plots/metrics";
import { trackColor } from "../../src/lib/utils/palette";
import auto from "../../src/lib/measure/__tests__/fixtures/tutorial-orange-auto.json";
import manual from "../../src/lib/measure/__tests__/fixtures/tutorial-orange-manual-0p5.json";
import brk from "../../src/lib/measure/__tests__/fixtures/tutorial-orange-break39.json";
import px from "../../src/lib/measure/__tests__/fixtures/clip3-px-excerpt.json";
import ball from "../../src/lib/measure/__tests__/fixtures/ball-toss-auto.json";

const params = new URLSearchParams(location.search);
const dark = params.get("theme") !== "light";
document.querySelector('meta[name="color-scheme"]')!.setAttribute("content", dark ? "dark" : "light");
document.body.className = dark ? "dark" : "light";
const width = Number(params.get("w") ?? 520);
const height = Number(params.get("h") ?? 300);

interface Scenario {
  title: string;
  data: Measurements;
  track?: number;
  quantity: QuantityId;
  view: MeasurementView;
  sigma: boolean;
  style?: "bars" | "band" | "auto";
  hover?: number;
  current?: number;
  compareSecond?: boolean;
}

const scenarios: Scenario[] = [
  { title: "ay Both ±1σ auto (tutorial)", data: auto as Measurements, quantity: "ay_t", view: "both", sigma: true, hover: 20, current: 20 },
  { title: "ay Smoothed band (tutorial)", data: auto as Measurements, quantity: "ay_t", view: "smoothed", sigma: true, style: "band", current: 41 },
  { title: "ay Both manual 0.5 px (smear)", data: manual as Measurements, quantity: "ay_t", view: "both", sigma: true, hover: 41, current: 41 },
  { title: "ay Both break 39", data: brk as Measurements, quantity: "ay_t", view: "both", sigma: true, current: 30 },
  { title: "vy Both ±1σ px (clip 3)", data: px as Measurements, quantity: "vy_t", view: "both", sigma: true, hover: 150, current: 150 },
  { title: "y vs x ±1σ (trajectory)", data: auto as Measurements, quantity: "y_x", view: "both", sigma: true, current: 20 },
  { title: "vy Smoothed gaps (ball toss)", data: ball as Measurements, quantity: "vy_t", view: "smoothed", sigma: true, current: 5 },
  { title: "vx Raw ±1σ (raw has none)", data: auto as Measurements, quantity: "vx_t", view: "raw", sigma: true, current: 20 },
  { title: "vy compare two objects px", data: px as Measurements, quantity: "vy_t", view: "smoothed", sigma: true, compareSecond: true, current: 150 },
];

const grid = document.getElementById("grid")!;
for (const sc of scenarios) {
  const ids = sc.data.tracks.map((t) => t.track);
  const plotIds = sc.compareSecond ? ids : [sc.track ?? ids[0]!];
  const quantity = withLengthUnit(QUANTITY_MAP[sc.quantity], sc.data.length_unit);
  const series: PlotSeries[] = [];
  for (const id of plotIds) {
    const rows = trackRows(sc.data, id) ?? [];
    series.push(
      ...measurementSeries({
        rows,
        quantity: sc.quantity,
        view: sc.view,
        showSigma: sc.sigma,
        id: String(id),
        label: id === 1 ? "Orange Ball" : `Object ${id}`,
        color: trackColor(id, dark),
        breaks: sc.data.options.break_before ?? [],
      })
    );
  }
  const primaryRows = trackRows(sc.data, plotIds[0]!) ?? [];
  const base = rowsToSamples(primaryRows, "raw");
  const points = base.filter((s) => s.position_m !== null).length;
  const uncertainty = sc.sigma ? (sc.quantity === "y_x" ? "bars" : resolveUncertaintyStyle(sc.style ?? "auto", points)) : null;
  const held = series.some((s) => (s.heldRaw?.size ?? 0) > 0);
  const styleKey: StyleKeyItem[] = [];
  if (sc.view === "both") styleKey.push("raw", "smoothed");
  if (sc.view === "smoothed") styleKey.push("smoothed");
  if (held) styleKey.push("held");
  if (sc.sigma) styleKey.push("sigma");
  const boundaries = (sc.data.options.break_before ?? []).map((f) => ({
    frame: f,
    t_s: primaryRows.find((r) => r.frame === f)?.t_s ?? 0,
  }));

  const fig = document.createElement("figure");
  const cap = document.createElement("figcaption");
  cap.textContent = sc.title;
  const canvas = document.createElement("canvas");
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  fig.append(cap, canvas);
  grid.append(fig);
  const r = new GraphRenderer(canvas);
  r.resize(width, height);
  const state = {
    quantity,
    series,
    currentFrame: sc.current ?? 0,
    hoveredFrame: null as number | null,
    fit: null,
    curveFit: null,
    fitRange: null,
    showResiduals: false,
    dragSelectX: null,
    pointerCanvas: null as { x: number; y: number } | null,
    showLegend: true,
    baseSamples: base,
    uncertainty,
    boundaries,
    caption: held ? "Points kept raw · smoothing withheld (poor fit)" : null,
    styleKey: styleKey.length ? styleKey : null,
  };
  r.render(state);
  if (sc.hover !== undefined) {
    // Find the hovered point's canvas position from the hit points, then render with the pointer there
    for (let x = 0; x < width; x += 2) {
      for (let y = 0; y < height; y += 2) {
        if (r.findNearestFrame(x, y, 3) === sc.hover) {
          state.hoveredFrame = sc.hover;
          state.pointerCanvas = { x, y };
          x = width;
          break;
        }
      }
    }
    r.render(state);
  }

  if (params.get("svg") === "1") {
    const svg = buildGraphSvg({
      experimentTitle: "Harness",
      subtitle: sc.title,
      quantity,
      series,
      fit: null,
      curveFit: null,
      fitRange: null,
      baseSamples: base,
      uncertainty,
      boundaries,
      styleKey: styleKey.length ? styleKey : null,
      notes: ["Smoothed with local fits · window up to 11 frames", "±1σ estimates (not guaranteed accuracy)"],
    });
    const img = document.createElement("img");
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    img.style.width = `${width}px`;
    fig.append(img);
  }
}
