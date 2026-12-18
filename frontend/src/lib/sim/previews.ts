/**
 * Library thumbnails: each model's default setup, run once through the engine and
 * drawn as a strobe image of its real trajectory.
 */
import { getSimHost, SimChannel } from "./host";
import type { BodyTrack, ModelView } from "./models/types";
import { SceneRenderer } from "./scene/renderer";
import { addPoint, emptyBounds, fitView } from "./scene/view";
import { sampleTimes } from "./timeline";
import type { SimulationResult } from "./types";

const cache = new Map<string, Promise<SimulationResult | null>>();

export function previewResult(view: ModelView): Promise<SimulationResult | null> {
  let p = cache.get(view.type);
  if (!p) {
    const channel = new SimChannel(`library-${view.type}`);
    const config = view.defaultConfig();
    p = getSimHost()
      .invoke("sim_run", { requestId: channel.next(), channel: channel.name, config })
      .catch(() => null);
    cache.set(view.type, p);
  }
  return p;
}

export function drawPreview(canvas: HTMLCanvasElement, view: ModelView, result: SimulationResult | null, w: number, h: number): void {
  const r = new SceneRenderer(canvas);
  r.resize(w, h);
  const config = view.defaultConfig();
  const tracks: BodyTrack[] = (result?.bodies ?? []).map((b) => ({ samples: b.samples, times: sampleTimes(b.samples) }));
  const bodies = view.bodies(config.model);
  const b = emptyBounds();
  for (const tr of tracks) for (const s of tr.samples) addPoint(b, s.position_m.x, s.position_m.y);
  for (const body of bodies) {
    const p = view.initialPosition(config.model, body.index);
    if (p) addPoint(b, p.x, p.y, body.sizeM);
  }
  view.extent(config.model, b);
  const pad = Math.max(0, ...bodies.map((x) => x.sizeM));
  b.minX -= pad;
  b.maxX += pad;
  b.minY -= pad;
  b.maxY += pad;
  const world = fitView(b, w, h, { left: 8, right: 8, top: 8, bottom: 8 });
  const t0 = config.time.t0_s;
  const tEnd = config.time.type === "uniform" ? config.time.t_end_s : (config.time.times_s.at(-1) ?? t0);
  r.render({
    view,
    config,
    result,
    tracks,
    bodies: bodies.map((x) => ({ ...x, minPx: Math.max(2.5, x.minPx * 0.45) })),
    t: tEnd,
    t0,
    tEnd,
    atStart: false,
    playing: false,
    selected: null,
    hovered: null,
    world,
    trail: "past",
    ghosts: true,
    grid: "off",
    axes: false,
    showVelocity: false,
    showAcceleration: false,
    showForce: false,
    showFbd: false,
    velocityScale: 0.1,
    accelerationScale: 0.01,
    forceScale: 0.01,
    editable: false,
    handleHover: null,
    handleActive: null,
    measure: null,
    dragHud: null,
    stale: false,
  });
}
