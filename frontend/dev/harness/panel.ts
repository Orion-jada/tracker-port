// Dev-only visual harness: mounts the real analysis panel and tracking controls against a
// scripted backend that answers with recorded engine output, so layouts can be inspected in
// a browser at any width and theme. Not part of the app or its build.
//
// URL parameters: w, h (panel size), theme (light|dark), data (tutorial|px),
// group (table group), view (raw|smoothed|both), sigma (0|1), quantity (graph quantity id)
import { mount } from "svelte";
import "../../src/app.css";
import { setAdapterForTests } from "../../src/lib/adapter";
import type { HostAdapter, Measurements, Opened, Snapshot, Track } from "../../src/lib/adapter/types";
import AnalysisPanel from "../../src/lib/components/AnalysisPanel.svelte";
import TrackingControls from "../../src/lib/components/TrackingControls.svelte";
import { rowsToSamples } from "../../src/lib/measure/measurements";
import type { MeasurementView } from "../../src/lib/measure/measurements";
import { prefs, type TableGroup } from "../../src/lib/state/prefs.svelte";
import { LabSession } from "../../src/lib/state/store.svelte";
import { theme } from "../../src/lib/state/theme.svelte";
import { FRAME_HEADER_BYTES } from "../../src/lib/video/frameDecoder";
import tutorial from "../../src/lib/measure/__tests__/fixtures/tutorial-orange-auto.json";
import px from "../../src/lib/measure/__tests__/fixtures/clip3-px-excerpt.json";

const params = new URLSearchParams(location.search);
theme.set(params.get("theme") === "light" ? "light" : "dark");
const width = Number(params.get("w") ?? 402);
const height = Number(params.get("h") ?? 700);
const pixelData = params.get("data") === "px";
const data = (pixelData ? px : tutorial) as Measurements;

const firstRows = data.tracks[0]!.samples;
const start = firstRows[0]!.frame;
const end = firstRows[firstRows.length - 1]!.frame;
const CAL = { origin_px: { x: 100, y: 700 }, pixels_per_meter: 200, angle_rad: 0 };

function trackFrom(id: number, name: string): Track {
  const rows = data.tracks.find((t) => t.track === id)?.samples ?? [];
  return {
    id,
    name,
    mass_kg: null,
    marks: rows
      .filter((r) => r.position)
      .map((r) => ({
        frame: r.frame,
        pixel: pixelData ? { x: r.position!.x, y: r.position!.y } : { x: 100 + 200 * r.position!.x, y: 700 - 200 * r.position!.y },
      })),
    automatic: {},
  };
}

const tracks = data.tracks.map((t, i) => trackFrom(t.track, i === 0 ? "Orange Ball" : "Blue Ball"));
// A second object that needs a starting mark, for the tracking popover
if (!pixelData) tracks.push({ id: 2, name: "Blue Ball", mass_kg: null, marks: [], automatic: {} });

const snapshot: Snapshot = {
  session: 1,
  history: { revision: 3, dirty: false, can_undo: true, can_redo: false },
  filename: "harness.tracker",
  source: { name: "harness.mov", bytes: 1000, blake3: "0".repeat(64) },
  linked: true,
  clip: { start, end, stride: 1, t0_s: 0, capture_fps: null },
  calibration: pixelData ? null : CAL,
  tracks,
};

function frameBuf(session: number, request: number, frame: number): ArrayBuffer {
  const buf = new ArrayBuffer(FRAME_HEADER_BYTES + 4 * 4 * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, session, true);
  dv.setUint32(4, request, true);
  dv.setUint32(8, frame, true);
  dv.setUint32(12, 4, true);
  dv.setUint32(16, 4, true);
  return buf;
}

const invoke = async (cmd: string, args: Record<string, unknown>): Promise<unknown> => {
  if (cmd === "lab_frame") return frameBuf(args.session as number, args.request as number, args.frame as number);
  if (cmd === "lab_query") {
    const q = args.query as { type: string };
    const ids = args.tracks as number[];
    if (q.type === "measurements") {
      return { ...data, tracks: data.tracks.filter((t) => ids.includes(t.track)) };
    }
    if (q.type === "series") {
      const rows = data.tracks.find((t) => t.track === ids[0])?.samples ?? [];
      return { tracks: ids, total_mass_kg: null, samples: rowsToSamples(rows, "raw") };
    }
    throw "Not available in the harness";
  }
  throw `Not available in the harness: ${cmd}`;
};

setAdapterForTests({
  isDesktop: true,
  invoke: invoke as unknown as HostAdapter["invoke"],
  window: { onCloseRequested: async () => () => {}, destroyWindow: async () => {} },
});

const fps = pixelData ? 1 / ((firstRows[1]!.t_s - firstRows[0]!.t_s) || 1 / 30) : 30;
const opened: Opened = {
  media: {
    width: 1920,
    height: 1080,
    timestamps: Array.from({ length: end + 5 }, (_, i) => ({ ticks: Math.round((i * 30000) / fps), scale: 30000 })),
  },
  state: snapshot,
};

const doc = new LabSession(opened, false, (kind, text) => console.log(`[${kind}] ${text}`));

prefs.tableGroup = (params.get("group") as TableGroup | null) ?? "smoothed";
const root = document.getElementById("root")!;
root.style.cssText = "display:flex;gap:16px;align-items:flex-start;padding:12px;";

const panelBox = document.createElement("div");
panelBox.style.cssText = `width:${width}px;height:${height}px;display:flex;flex-direction:column;border:1px solid var(--border-subtle,#888);overflow:hidden;`;
const controlsBox = document.createElement("div");
controlsBox.style.cssText = "width:560px;position:relative;background:var(--bg-surface);";
root.append(panelBox, controlsBox);

mount(AnalysisPanel, { target: panelBox, props: { doc } });
if (params.get("controls") !== "0") mount(TrackingControls, { target: controlsBox, props: { doc } });

const quantity = params.get("quantity");
setTimeout(() => {
  if (quantity) doc.primaryQuantity = quantity as typeof doc.primaryQuantity;
  doc.setMeasurementView((params.get("view") as MeasurementView | null) ?? "both");
  doc.setShowUncertainty(params.get("sigma") !== "0");
  doc.seekFrame(Number(params.get("frame") ?? start + 15));
  void doc.refreshAnalysis();
}, 50);

(window as unknown as { harnessDoc: LabSession }).harnessDoc = doc;
