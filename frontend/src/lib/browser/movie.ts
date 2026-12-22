import { BlobSource, EncodedPacketSink, Input, MP4, QTFF, VideoSampleSink, WEBM } from "mediabunny";
import { packedSize, type Square } from "./windows";
import { quickTime } from "./quicktime";
import type { Args, Media, Source, Version, TrackedBatch, Snapshot, VideoPlayback } from "../adapter/types";
import { call } from "./engine";
import { useLightPreview } from "./performance";
import { streamPlayback } from "./playback";

const SCALE = 1_000_000;
const MAX_FRAMES = 100_000;
type NextFrame = null | number | { frame: number; windows: Square[] };

export class Movie {
  private canvas = document.createElement("canvas");
  private latest = 0;
  private tail = Promise.resolve();
  private displayed: Args["lab_frame"] | null = null;
  private playback?: VideoPlayback;

  private constructor(
    private input: Input,
    private sink: VideoSampleSink,
    readonly media: Media,
    readonly clock: number[],
    readonly source: Source
  ) {}

  static async open(file: File) {
    if (typeof VideoDecoder === "undefined") {
      throw "Video needs WebCodecs in Chrome on HTTPS or localhost. You can still open project data.";
    }
    const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw "No video track found.";
      if (!(await track.canDecode())) {
        if (await track.getCodec() !== "hevc") throw "This device cannot decode this movie. Try H.264 MP4.";
        // Load the software decoder only for unsupported HEVC profiles.
        const { registerHevcDecoder } = await import("@hevcjs/mediabunny-plugin");
        await registerHevcDecoder({ workerUrl: new URL("assets/decode-worker.js", document.baseURI).href });
        if (!(await track.canDecode())) throw "Unsupported HEVC profile. Try an H.264 copy of the original movie.";
      }
      const width = await track.getDisplayWidth();
      const height = await track.getDisplayHeight();
      if (width > 4096 || height > 4096 || width * height > 4096 * 2160) {
        throw "Use a smaller movie on this device (up to 4K).";
      }
      const timing = await quickTime(file);
      const resolution = await track.getTimeResolution();
      const scale = Number.isInteger(resolution) && resolution > 0 && resolution < 2 ** 31 ? resolution : SCALE;
      const packets = new EncodedPacketSink(track);
      const timestamps: Media["timestamps"] = [];
      for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
        // A simple edit list trims decoder preroll and samples beyond the visible segment.
        if (Number.isFinite(timing.duration) && (packet.timestamp < -1e-9 || packet.timestamp >= timing.duration - 1e-9)) continue;
        if (timestamps.length >= MAX_FRAMES) throw "Use a shorter clip (up to 100,000 frames).";
        timestamps.push({ ticks: Math.round(packet.timestamp * scale), scale });
      }
      // Packets can be stored in decode order. Never infer a constant frame rate.
      timestamps.sort((a, b) => a.ticks - b.ticks);
      if (!timestamps.length || timestamps.some((t, i) =>
          !Number.isSafeInteger(t.ticks) || (i && t.ticks <= timestamps[i - 1]!.ticks))) {
        throw "Cannot identify each frame from this video's timestamps.";
      }
      const blake3 = await call<string>("fingerprint", {}, file);
      return new Movie(input, new VideoSampleSink(track), { width, height, timestamps }, timing.clock,
        { name: file.name, bytes: file.size, blake3 });
    } catch (error) {
      input.dispose();
      throw error;
    }
  }

  play(first: number, last: number, stride: number, light = useLightPreview()) {
    this.playback?.close();
    this.latest = -1;
    this.displayed = null;
    this.playback = streamPlayback(this.sink, this.media, first, last, stride, light);
    return this.playback;
  }

  frame(request: Args["lab_frame"]) {
    this.playback?.close();
    this.playback = undefined;
    this.latest = request.request;
    this.displayed = null;
    // At most one active seek. Skip obsolete work when a student scrubs quickly.
    const next = this.tail.then(() => this.decode(request));
    this.tail = next.then(() => {}, () => {});
    return next;
  }

  private async decode(request: Args["lab_frame"]) {
    if (request.request !== this.latest) throw "superseded";
    const t = this.media.timestamps[request.frame];
    if (!t) throw "Frame outside this video.";
    const next = this.media.timestamps[request.frame + 1];
    // Seek just inside the frame, then check what actually came back from WebCodecs.
    const sample = await this.sink.getSample(t.ticks / t.scale + Math.min(0.0001, next ? (next.ticks - t.ticks) / (2 * t.scale) : 0.0001));
    try {
      if (request.request !== this.latest) throw "superseded";
      if (!sample || Math.abs(sample.timestamp - t.ticks / t.scale) > 1.01e-6) {
        throw "Chrome could not verify the requested frame. Marking is disabled for this frame.";
      }
      const ratio = request.size === "full" ? 1 : Math.min(1, (useLightPreview() ? 640 : 960) / Math.max(this.media.width, this.media.height));
      const width = Math.max(1, Math.round(this.media.width * ratio));
      const height = Math.max(1, Math.round(this.media.height * ratio));
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw "Unable to read video pixels.";
      sample.draw(ctx, 0, 0, width, height);
      const result = new ArrayBuffer(20 + width * height * 4);
      const view = new DataView(result);
      [request.session, request.request, request.frame, width, height].forEach((v, i) => view.setUint32(i * 4, v, true));
      new Uint8Array(result, 20).set(ctx.getImageData(0, 0, width, height).data);
      if (request.size === "full") this.displayed = request;
      return result;
    } finally {
      sample?.close();
    }
  }

  private scanning = false;

  async scan(args: Args["lab_track_many"] | Args["lab_stabilize"]) {
    if (this.scanning) throw "Another scan is still running.";
    const { session, revision, display, options } = args;
    const version: Version = { session, revision };
    const tracking = Array.isArray(options);
    const frame = tracking ? options[0]?.start : options.reference;
    if (frame === undefined) throw "Choose a starting point.";
    this.confirm(display, frame);
    const { width, height, timestamps } = this.media;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
    const pixels = () => ctx.getImageData(0, 0, width, height).data.buffer as ArrayBuffer;
    const config = tracking ? { options } : { camera: options };
    this.scanning = true;
    try {
      // The displayed canvas is already the verified seed. Later scans need a
      // separate canvas so retries cannot silently reuse the last matched image.
      let next = await call<NextFrame>("scan_begin", { ...version, frame, ...config, windowed: tracking }, undefined, pixels());
      if (next !== null) {
        const canvas = new OffscreenCanvas(1, 1);
        const draw = canvas.getContext("2d", { willReadFrequently: true })!;
        const first = timestamps[typeof next === "number" ? next : next.frame]!;
        for await (const sample of this.sink.samples(first.ticks / first.scale - 0.000001)) {
          const index: number = typeof next === "number" ? next : next.frame;
          const windows: Square[] | undefined = typeof next === "number" ? undefined : next.windows;
          try {
            this.confirm(display, frame);
            const t = timestamps[index]!;
            const delta = sample.timestamp - t.ticks / t.scale;
            if (delta < -1.01e-6) continue;
            if (delta > 1.01e-6) throw "A video frame is missing. Scan cancelled without changes.";
            const { columns, rows } = windows ? packedSize(windows) : { columns: width, rows: height };
            if (canvas.width !== columns) canvas.width = columns;
            if (canvas.height !== rows) canvas.height = rows;
            if (windows) {
              let top = 0;
              for (const [x, y, side] of windows) {
                sample.draw(draw, x, y, side, side, 0, top, side, side);
                top += side;
              }
            } else sample.draw(draw, 0, 0, width, height);
          } finally { sample.close(); }
          const bytes = draw.getImageData(0, 0, canvas.width, canvas.height).data.buffer as ArrayBuffer;
          next = await call<NextFrame>("scan_frame", {
            ...version, frame: index, windowed: tracking, layout: windows && { width, height, windows },
          }, undefined, bytes);
          if (next === null) break;
        }
      }
      if (next !== null) throw "The movie ended early. No changes were made.";
      this.confirm(display, frame);
      return await call<TrackedBatch | Snapshot>("scan_commit", version);
    } catch (e) {
      await call("scan_abort", version).catch(() => {});
      throw e;
    } finally {
      this.scanning = false;
    }
  }

  /** Full-resolution pixels of the frame on screen. */
  pixels(display: number, frame: number): ArrayBuffer {
    this.confirm(display, frame);
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
    return ctx.getImageData(0, 0, this.media.width, this.media.height).data.buffer as ArrayBuffer;
  }

  confirm(display: number | null | undefined, frame?: number) {
    if (!this.displayed || this.displayed.request !== display ||
        (frame !== undefined && frame !== this.displayed.frame)) throw "stale_frame";
  }

  close() {
    this.playback?.close();
    this.latest = -1;
    this.displayed = null;
    this.input.dispose();
    this.canvas.width = this.canvas.height = 0;
  }
}
