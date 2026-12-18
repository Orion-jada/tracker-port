import { BlobSource, EncodedPacketSink, Input, MP4, QTFF, VideoSampleSink, WEBM } from "mediabunny";
import type { Args, Media, Source } from "../adapter/types";
import { call } from "./engine";

const SCALE = 1_000_000;
const MAX_FRAMES = 100_000;

export class Movie {
  private canvas = document.createElement("canvas");
  private latest = 0;
  private tail = Promise.resolve();
  private displayed: Args["lab_frame"] | null = null;

  private constructor(
    private input: Input,
    private sink: VideoSampleSink,
    readonly media: Media,
    readonly source: Source
  ) {}

  static async open(file: File) {
    if (!("VideoDecoder" in globalThis)) {
      throw "Video needs WebCodecs in Chrome on HTTPS or localhost. You can still open project data.";
    }
    const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw "This device cannot decode this movie. Try H.264 MP4.";
      const width = await track.getDisplayWidth();
      const height = await track.getDisplayHeight();
      if (width > 4096 || height > 4096 || width * height > 4096 * 2160) {
        throw "Use a smaller movie on this device (up to 4K).";
      }
      const packets = new EncodedPacketSink(track);
      const timestamps: Media["timestamps"] = [];
      for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
        if (timestamps.length >= MAX_FRAMES) throw "Use a shorter clip (up to 100,000 frames).";
        timestamps.push({ ticks: Math.round(packet.timestamp * SCALE), scale: SCALE });
      }
      // Packets can be stored in decode order. Never infer a constant frame rate.
      timestamps.sort((a, b) => a.ticks - b.ticks);
      if (!timestamps.length || timestamps.some((t, i) =>
          !Number.isSafeInteger(t.ticks) || (i && t.ticks <= timestamps[i - 1]!.ticks))) {
        throw "Cannot identify each frame from this video's timestamps.";
      }
      const blake3 = await call<string>("fingerprint", {}, file);
      return new Movie(input, new VideoSampleSink(track), { width, height, timestamps },
        { name: file.name, bytes: file.size, blake3 });
    } catch (error) {
      input.dispose();
      throw error;
    }
  }

  frame(request: Args["lab_frame"]) {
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
    const sample = await this.sink.getSample((t.ticks + Math.min(100, next ? (next.ticks - t.ticks) / 2 : 100)) / SCALE);
    try {
      if (request.request !== this.latest) throw "superseded";
      if (!sample || Math.abs(sample.timestamp * SCALE - t.ticks) > 1) {
        throw "Chrome could not verify the requested frame. Marking is disabled for this frame.";
      }
      const ratio = request.size === "full" ? 1 : Math.min(1, 960 / Math.max(this.media.width, this.media.height));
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

  confirm(display: number | null | undefined, frame?: number) {
    if (!this.displayed || this.displayed.request !== display ||
        (frame !== undefined && frame !== this.displayed.frame)) throw "Wait for the full frame before marking.";
  }

  close() {
    this.latest = -1;
    this.displayed = null;
    this.input.dispose();
    this.canvas.width = this.canvas.height = 0;
  }
}
