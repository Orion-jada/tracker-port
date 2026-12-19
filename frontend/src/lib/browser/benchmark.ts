import { BlobSource, Input, MP4, VideoSampleSink } from "mediabunny";
import { getAdapter } from "../adapter";
import type { Edit, Fit, Measurements, Opened, Snapshot } from "../adapter/types";
import { frameTimeDisplay } from "../utils/format";
import { LabSession } from "../state/store.svelte";
import { call } from "./engine";
import { useLightPreview, type Profile } from "./performance";

export const steps = [
  "Browser & codecs", "Physics", "540p playback", "Two-object tracking",
  "1080p decoding", "1080p slow motion", "Lightweight playback",
  "4K playback", "4K tracking", "HEVC playback",
] as const;
type Step = typeof steps[number] | typeof labSteps[number];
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
  uhd?: Playback; hevc?: Playback;
  uhdTracking?: Report["tracking"];
  lab?: {
    width: number; height: number; openMs: number; light: boolean; captureFps: number | null;
    playback?: Playback & { targetMs: number }; analysis?: { rows: number; ms: number }; roundTripMs?: number;
    tracking?: { ms: number; accepted: number[]; expected: number; stops: string[] };
  };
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
  const { start: first, stride, end } = opened.state.clip;
  const intervals = Math.floor((end - first) / stride);
  const last = first + intervals * stride;
  const ctx = canvas.getContext("2d")!;
  const times: number[] = [];
  let previous = -1, width = 0;
  try {
    const startSeek = performance.now();
    for (const frame of [first + Math.floor(intervals / 2) * stride, last, first]) {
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
          if (doc.currentFrame !== last || times.length < 2) throw Error();
          resolve();
        } catch (e) { reject(e); }
        signal.removeEventListener("abort", abort);
      }
      id = requestAnimationFrame(paint);
    });
    const rate = doc.playbackSpeed;
    const time = rate === "slow" ? doc.slowMotionClock()
      : (f: number) => frameTimeDisplay(f, opened.state.clip, opened.media) / rate;
    const targetMs = round((time(last) - time(first)) * 1000);
    return { ...stats(times, intervals + 1, start, width, seekMs), targetMs };
  } finally {
    doc.dispose();
  }
}

async function track(opened: Opened, signal: AbortSignal) {
  const { invoke } = getAdapter();
  let state = opened.state;
  const version = () => ({ session: state.session, revision: state.history.revision });
  const scale = opened.media.width / 960;
  const display = 1000;
  await invoke("lab_frame", { session: state.session, frame: 5, request: display, size: "full" });
  const edit = async (edit: Edit) => { state = await invoke("lab_edit", { ...version(), edit, display }); };
  await edit({ type: "add_track", name: "Blue", id: 2, mass_kg: null });
  await edit({ type: "place", track: 1, frame: 5, pixel: { x: 110 * scale, y: 396 * scale } });
  await edit({ type: "place", track: 2, frame: 5, pixel: { x: 745 * scale, y: 396 * scale } });
  signal.throwIfAborted();
  const start = performance.now();
  const result = await invoke("lab_track_many", { ...version(), display,
    options: [1, 2].map(track => ({ track, start: 5, end: 59, radius: scale > 1 ? 9 : 7, search: scale > 1 ? 92 : 68, minimum: 0.6, max_gap: 5 })) });
  const ms = Math.max(1, round(performance.now() - start));
  const accepted = result.runs.map(run => run.accepted);
  return { ms, accepted, framesPerSecond: round(10000 * Math.max(...accepted) / ms) / 10 };
}

async function close(state: Snapshot) {
  const { invoke } = getAdapter();
  const fresh = await invoke("lab_state", { session: state.session });
  await invoke("lab_close", { session: state.session, revision: fresh.history.revision, discard: true });
}

export const labSteps = ["Match original video", "Lab playback", "Measurements & CSV", "Save & reopen", "Repeat tracking"] as const;
type Check = (name: Step, task: () => Promise<[string, boolean]>, fallback: string) => Promise<void>;

// Work only on an isolated copy. Measure the saved tracks before replacing
// their marks so that even a failed re-track exercises the actual lab data.
async function replay(files: File[], canvas: HTMLCanvasElement, signal: AbortSignal, report: Report, check: Check) {
  let opened: Opened | undefined;
  const light = useLightPreview();
  try {
    await check(labSteps[0], async () => {
      const video = files.find(f => /\.(mp4|mov|m4v|webm)$/i.test(f.name));
      const project = files.find(f => /\.json$/i.test(f.name));
      if (!video || !project || files.length !== 2 || project.size > 16 * 1024 * 1024) throw Error();
      const start = performance.now();
      opened = await getAdapter().openSample!(video, light, signal, await project.text());
      const { width, height } = opened.media;
      const ms = round(performance.now() - start);
      report.lab = { width, height, openMs: ms, light, captureFps: opened.state.clip.capture_fps ??
        opened.iphone_timing?.estimated_capture_fps ?? null };
      return [width + " × " + height + " · " + ms + " ms", true];
    }, "Choose a Tracker Port JSON (up to 16 MiB) and its matching original movie together.");
    if (!opened) return;
    const original = opened;
    let state = opened.state;
    const version = () => ({ session: state.session, revision: state.history.revision });
    const { start, end, stride } = state.clip;
    const tracks = state.tracks.filter(t => t.marks.length).slice(0, 2);
    await check(labSteps[1], async () => {
      const p = await playback(original, canvas, signal);
      report.lab!.playback = p;
      // A decoder can retain every picture while falling behind movie time.
      const onTime = p.durationMs <= p.targetMs * 1.1 + 50;
      return [p.shown + "/" + p.expected + " frames · " + p.fps + " fps · " + p.worstGapMs + " ms max gap",
        !p.missed && onTime];
    }, "Could not play the saved clip.");
    await check(labSteps[2], async () => {
      if (!tracks.length) throw Error();
      const t = performance.now();
      const args = { ...version(), tracks: tracks.map(t => t.id) };
      const data = await call<Measurements>("lab_query", { ...args, query: { type: "measurements" } });
      const csv = await call<string>("lab_export", { ...args, measurements: {} });
      const rows = csv.trim().split("\n").length - 1;
      if (rows < 1 || data.tracks.length !== tracks.length) throw Error();
      const ms = round(performance.now() - t);
      report.lab!.analysis = { rows, ms };
      return [rows + " rows · " + ms + " ms", true];
    }, "Could not analyze the saved marks.");
    await check(labSteps[3], async () => {
      const t = performance.now();
      const text = await call<string>("project_json", version());
      const session = 1_000_001;
      const restored = await call<Opened>("open_project", { session, name: "copy.json", text });
      const copy = { session, revision: restored.state.history.revision };
      try {
        if (await call<string>("project_json", copy) !== text) throw Error();
      } finally { await call("lab_close", { ...copy, discard: true }); }
      report.lab!.roundTripMs = round(performance.now() - t);
      return ["Verified in memory · " + report.lab!.roundTripMs + " ms", true];
    }, "Could not verify the saved copy.");
    await check(labSteps[4], async () => {
      const { invoke } = getAdapter();
      const seeds = new Map(tracks[1]?.marks.map(m => [m.frame, m.pixel]));
      const seed = tracks[0]?.marks.find(m => m.frame >= start && m.frame + stride <= end &&
        (m.frame - start) % stride === 0 && (tracks.length === 1 || seeds.has(m.frame)));
      if (!seed) throw Error();
      const display = 1000;
      const edit = async (edit: Edit) => { state = await invoke("lab_edit", { ...version(), edit, display }); };
      await invoke("lab_frame", { session: state.session, frame: seed.frame, request: display, size: "full" });
      for (const [i, { id }] of tracks.entries()) {
        await edit({ type: "clear", track: id });
        await edit({ type: "place", track: id, frame: seed.frame, pixel: i ? seeds.get(seed.frame)! : seed.pixel });
      }
      signal.throwIfAborted();
      const t = performance.now();
      const result = await invoke("lab_track_many", { ...version(), display,
        options: tracks.map(({id}) => ({ track: id, start: seed.frame, end, radius: 7, search: 48, minimum: 0.6, max_gap: 5 })) });
      const ms = round(performance.now() - t);
      const accepted = result.runs.map(r => r.accepted);
      const stops = result.runs.map(r => r.stop.reason);
      const expected = Math.floor((end - seed.frame) / stride) * tracks.length;
      report.lab!.tracking = { ms, accepted, expected, stops };
      const total = accepted.reduce((a,b) => a + b, 0);
      return [total + "/" + expected + " marks · " + ms + " ms", total === expected];
    }, "Tracking needs a shared starting mark and a recognizable target.");
  } finally {
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    if (opened) await close(opened.state);
  }
}

export async function benchmark(canvas: HTMLCanvasElement, signal: AbortSignal,
  progress: (name: Step, completed: Row[]) => void, files?: File[]): Promise<Report> {
  const report: Report = {
    benchmark: 2, browser: navigator.userAgent.match(/(?:Chrome|Firefox|Version)\/\d+/)?.[0] ?? "Other",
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
  if (files) {
    await replay(files, canvas, signal, report, check);
    return report;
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
  for (const key of ["tutorial", "standard", "light", "uhd", "hevc"] as const) {
    const small = key === "tutorial";
    const name = { tutorial: steps[2], standard: steps[5], light: steps[6], uhd: steps[7], hevc: steps[9] }[key];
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
          : key === "uhd" ? await sample("benchmark-4k.mp4", signal)
          : key === "hevc" ? await sample("benchmark-hevc.mp4", signal) : hd;
        if (!file) throw Error();
        signal.throwIfAborted();
        opened = await getAdapter().openSample!(file, key === "light", signal);
        const p = report[key] = await playback(opened, canvas, signal);
        return [p.shown + "/" + p.expected + " frames · " + p.fps + " fps · " + p.worstGapMs + " ms max gap", smooth(p)];
      }, "Sample unavailable or unsupported");
      if (small || key === "uhd") {
        await check(small ? steps[3] : steps[8], async () => {
          if (!opened) throw Error();
          const t = await track(opened, signal);
          if (small) report.tracking = t;
          else report.uhdTracking = t;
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
