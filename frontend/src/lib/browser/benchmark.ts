import { BlobSource, Input, MP4, VideoSampleSink } from "mediabunny";
import { getAdapter } from "../adapter";
import type { Edit, Fit, Opened, Snapshot } from "../adapter/types";
import { LabSession } from "../state/store.svelte";
import { call } from "./engine";
import type { Profile } from "./performance";

export const steps = [
  "Browser & codecs", "Physics", "540p playback", "Two-object tracking",
  "1080p decoding", "1080p slow motion", "Lightweight playback",
] as const;
type Step = typeof steps[number];
export type Row = { name: Step; status: "ok" | "limited" | "failed"; detail: string };
export type Playback = {
  expected: number; shown: number; missed: number; durationMs: number; firstMs: number;
  worstGapMs: number; late: number; fps: number; previewWidth: number; seekMs: number;
};
export type Report = {
  benchmark: number; browser: string; platform: string; viewport: number[];
  checks: Row[]; codecs?: Record<string, boolean>; wasm: boolean; webCodecs: boolean;
  decoding?: { frames: number; ms: number; fps: number };
  tracking?: { ms: number; accepted: number[]; framesPerSecond: number };
  physics?: { acceleration: number; fits: number; ms: number };
  tutorial?: Playback; standard?: Playback; light?: Playback;
  recommendation?: Profile;
};

const round = Math.round;
function stats(times: number[], expected: number, start: number, previewWidth: number, seekMs: number): Playback {
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const duration = times.at(-1)! - times[0]!;
  return {
    expected, shown: times.length, missed: expected - times.length,
    durationMs: round(duration), firstMs: round(times[0]! - start),
    worstGapMs: round(Math.max(...gaps)), late: gaps.filter(g => g > 50).length,
    fps: round(1000 * (times.length - 1) / duration * 10) / 10, previewWidth, seekMs,
  };
}

export function smooth(p: Playback) {
  return !p.missed && p.fps >= 28 && p.late <= p.expected * 0.05 && p.worstGapMs < 150;
}

// Automatic changes require a completed comparison. Prefer full quality on a tie.
export function chooseProfile(standard: Playback, light: Playback): Profile {
  if (smooth(standard)) return "standard";
  if (smooth(light) || light.missed < standard.missed ||
      (light.missed === standard.missed && (light.fps > standard.fps + 1 ||
        (light.fps >= standard.fps - 0.5 && light.late < standard.late)))) return "light";
  return "standard";
}

async function codecs() {
  const formats = { "H.264": "avc1.4d401f", HEVC: "hvc1.1.6.L93.B0", VP9: "vp09.00.31.08", AV1: "av01.0.05M.08" };
  const results: Record<string, boolean> = {};
  for (const [name, codec] of Object.entries(formats)) {
    try {
      const config = await VideoDecoder.isConfigSupported({ codec, codedWidth: 1280, codedHeight: 720 });
      results[name] = !!config.supported;
    } catch { results[name] = false; }
  }
  return results;
}

// Known ballistic trajectory in an isolated in-memory project. Time the same
// request/response path as the graph inspector, including worker overhead.
async function physics(signal: AbortSignal) {
  const timestamps = Array.from({ length: 121 }, (_, ticks) => ({ ticks, scale: 120 }));
  const text = JSON.stringify({
    version: 1, media: { width: 960, height: 540, timestamps },
    clip: { start: 0, end: 120, stride: 1, t0_s: 0, capture_fps: null },
    calibration: { origin_px: { x: 0, y: 480 }, angle_rad: 0, pixels_per_meter: 100 },
    marks: timestamps.map(({ ticks: frame }) => {
      const t = frame / 120;
      return { frame, pixel: { x: 100 + 300 * t, y: 480 - 100 * (5 * t - 4.905 * t * t) } };
    }),
  });
  // Browser adapter sessions start at 1. Reserve a separate ID for the fixture.
  const session = 1_000_000;
  const { state } = await call<Opened>("open_project", { name: "test.json", session, text });
  const version = { session, revision: state.history.revision };
  try {
    const fit = () => call<Fit>("lab_query", { ...version, tracks: [1],
      query: { type: "fit", axis: "Y", model: "Quadratic", first: 0, last: 120 } });
    await fit();
    const fits = 100;
    const start = performance.now();
    let acceleration = 0;
    for (let i = 0; i < fits; i++) {
      signal.throwIfAborted();
      acceleration = 2 * (await fit()).c2_m_s2;
      if (Math.abs(acceleration + 9.81) > 1e-6 || !Number.isFinite(acceleration)) throw Error();
    }
    return { fits, acceleration: round(acceleration * 100) / 100, ms: round(performance.now() - start) };
  } finally {
    await call("lab_close", { ...version, discard: true });
  }
}

async function sample(name: string, signal: AbortSignal) {
  const response = await fetch(new URL(name, document.baseURI), { signal });
  if (!response.ok) throw Error();
  return new File([await response.blob()], name, { type: "video/mp4" });
}

// Run without display pacing to separate decoder throughput from repaint time.
async function decode(file: File, signal: AbortSignal) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4] });
  const stop = () => input.dispose();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw Error();
    const sink = new VideoSampleSink(track);
    let frames = 0;
    const start = performance.now();
    for await (const sample of sink.samples()) {
      try {
        signal.throwIfAborted();
        if (Math.abs(sample.timestamp - frames / 120) > 1.01e-6) throw Error();
        frames++;
      } finally { sample.close(); }
    }
    const ms = Math.max(1, round(performance.now() - start));
    if (frames !== 180) throw Error();
    return { frames, ms, fps: round(frames * 1000 / ms) };
  } finally {
    signal.removeEventListener("abort", stop);
    input.dispose();
  }
}

async function playback(opened: Opened, canvas: HTMLCanvasElement, signal: AbortSignal) {
  const doc = new LabSession(opened, false, () => {});
  const end = opened.media.timestamps.length - 1;
  const ctx = canvas.getContext("2d")!;
  const times: number[] = [];
  let previous = -1, width = 0;
  try {
    const startSeek = performance.now();
    for (const frame of [Math.floor(end / 2), end, 0]) {
      signal.throwIfAborted();
      await doc.requestFrame(frame, "full");
      if (doc.displayedFrame !== frame || doc.frameError) throw Error();
    }
    const seekMs = round((performance.now() - startSeek) / 3);
    signal.throwIfAborted();
    const start = performance.now();
    doc.play();
    await new Promise<void>((resolve, reject) => {
      let id = 0;
      const abort = () => { cancelAnimationFrame(id); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      function paint() {
        try {
          // Observe the real playback scheduler. A new counter value alone
          // does not count as a picture unless a preview canvas is ready.
          const src = doc.frameBuffer.canvas;
          if (src && doc.frameBuffer.frame === null && doc.displayedFrame !== null &&
              doc.displayedFrame !== previous) {
            ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
            previous = doc.displayedFrame;
            width = src.width;
            times.push(performance.now());
          }
          if (doc.playing) { id = requestAnimationFrame(paint); return; }
          if (doc.currentFrame !== end || times.length < 2) throw Error();
          resolve();
        } catch (e) { reject(e); }
        signal.removeEventListener("abort", abort);
      }
      id = requestAnimationFrame(paint);
    });
    return stats(times, end + 1, start, width, seekMs);
  } finally {
    doc.dispose();
  }
}

async function track(opened: Opened, signal: AbortSignal) {
  const { invoke } = getAdapter();
  let state = opened.state;
  const version = () => ({ session: state.session, revision: state.history.revision });
  const display = 1000;
  await invoke("lab_frame", { session: state.session, frame: 5, request: display, size: "full" });
  const edit = async (edit: Edit) => { state = await invoke("lab_edit", { ...version(), edit, display }); };
  await edit({ type: "add_track", name: "Blue", id: 2, mass_kg: null });
  await edit({ type: "place", track: 1, frame: 5, pixel: { x: 110, y: 396 } });
  await edit({ type: "place", track: 2, frame: 5, pixel: { x: 745, y: 396 } });
  signal.throwIfAborted();
  const start = performance.now();
  const result = await invoke("lab_track_many", { ...version(), display,
    options: [1, 2].map(track => ({ track, start: 5, end: 59, radius: 7, search: 68, minimum: 0.6, max_gap: 5 })) });
  const ms = Math.max(1, round(performance.now() - start));
  const accepted = result.runs.map(run => run.accepted);
  return { ms, accepted, framesPerSecond: round(10000 * Math.max(...accepted) / ms) / 10 };
}

async function close(state: Snapshot) {
  const { invoke } = getAdapter();
  const fresh = await invoke("lab_state", { session: state.session });
  await invoke("lab_close", { session: state.session, revision: fresh.history.revision, discard: true });
}

export async function benchmark(canvas: HTMLCanvasElement, signal: AbortSignal,
  progress: (name: Step, completed: Row[]) => void): Promise<Report> {
  const report: Report = {
    benchmark: 1, browser: navigator.userAgent.match(/(?:Chrome|Firefox|Version)\/\d+/)?.[0] ?? "Other",
    platform: /CrOS/.test(navigator.userAgent) ? "ChromeOS" : /Macintosh/.test(navigator.userAgent) ? "Mac" : "Other",
    viewport: [innerWidth, innerHeight], checks: [],
    wasm: typeof WebAssembly === "object", webCodecs: typeof VideoDecoder !== "undefined",
  };
  async function check(name: Step, task: () => Promise<[string, boolean]>, fallback: string) {
    signal.throwIfAborted();
    progress(name, [...report.checks]);
    try {
      const [detail, ok] = await task();
      report.checks.push({ name, status: ok ? "ok" : "limited", detail });
    } catch {
      signal.throwIfAborted();
      // Never include raw errors, URLs or local file details in a shared report.
      report.checks.push({ name, status: "failed", detail: fallback });
    }
  }
  await check(steps[0], async () => {
    report.codecs = await codecs();
    const supported = Object.keys(report.codecs).filter(k => report.codecs![k]);
    return [report.webCodecs ? supported.join(" · ") || "No supported codecs" : "WebCodecs unavailable",
      report.webCodecs && report.wasm && !!report.codecs["H.264"]];
  }, "Codec check unavailable");
  await check(steps[1], async () => {
    const p = report.physics = await physics(signal);
    return [p.fits + " fits in " + p.ms + " ms · " + p.acceleration + " m/s²", true];
  }, "Could not verify the Rust calculation");

  let hd: File | undefined;
  for (const key of ["tutorial", "standard", "light"] as const) {
    const small = key === "tutorial";
    const name = small ? steps[2] : key === "standard" ? steps[5] : steps[6];
    if (key === "standard") {
      await check(steps[4], async () => {
        hd = await sample("benchmark-120.mp4", signal);
        const d = report.decoding = await decode(hd, signal);
        return [d.frames + " frames in " + d.ms + " ms · " + d.fps + " fps", d.fps >= 30];
      }, "HD sample unavailable or unsupported");
    }
    let opened: Opened | undefined;
    try {
      await check(name, async () => {
        const file = small ? await sample("ball-toss-tutorial.mp4", signal)
          : hd;
        if (!file) throw Error();
        signal.throwIfAborted();
        opened = await getAdapter().openSample!(file, key === "light", signal);
        const p = report[key] = await playback(opened, canvas, signal);
        return [p.shown + "/" + p.expected + " frames · " + p.fps + " fps · " + p.worstGapMs + " ms max gap", smooth(p)];
      }, "Sample unavailable or unsupported");
      if (small) {
        await check(steps[3], async () => {
          if (!opened) throw Error();
          const t = report.tracking = await track(opened, signal);
          const complete = t.accepted.length === 2 && t.accepted.every(n => n === 54);
          return [t.accepted.reduce((a,b) => a + b, 0) + "/108 marks · " + t.ms + " ms", complete];
        }, "Could not track the sample");
      }
    } finally {
      if (opened) await close(opened.state);
    }
  }
  signal.throwIfAborted();
  if (report.standard && report.light) report.recommendation = chooseProfile(report.standard, report.light);
  return report;
}
