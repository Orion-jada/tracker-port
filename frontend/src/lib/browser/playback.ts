import type { VideoSample, VideoSampleSink } from "mediabunny";
import type { Media, VideoPlayback } from "../adapter/types";

// Enough for 120 fps on a 60 Hz screen at 2×. Keep only decoder surfaces,
// never a queue of full-resolution RGBA copies.
const LOOKAHEAD = 5;
const TIME_TOLERANCE = 1.01e-6;

export function streamPlayback(
  sink: Pick<VideoSampleSink, "samples">, media: Media, first: number, last: number, stride: number, light = false
): VideoPlayback {
  const canvas = document.createElement("canvas");
  const lookahead = light ? 3 : LOOKAHEAD;
  const ratio = Math.min(1, (light ? 720 : 1280) / Math.max(media.width, media.height));
  canvas.width = Math.max(1, Math.round(media.width * ratio));
  canvas.height = Math.max(1, Math.round(media.height * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw "Unable to display video.";
  const time = (frame: number) => {
    const t = media.timestamps[frame]!;
    return t.ticks / t.scale;
  };
  // One decoder per play, including across keyframes and variable-rate segments.
  const samples = sink.samples(time(first) - TIME_TOLERANCE);
  const ready: { frame: number; sample: VideoSample }[] = [];
  let next = first;
  let filling = false;
  let closed = false;
  let error: unknown;

  async function fill() {
    if (closed || filling || error || next > last) return;
    filling = true;
    try {
      while (!closed && ready.length < lookahead && next <= last) {
        const result = await samples.next();
        if (result.done) {
          if (!closed) throw "The video ended before the last requested frame.";
          return;
        }
        const sample = result.value;
        // Ignore decoder preroll and frames skipped by the clip stride.
        const delta = sample.timestamp - time(next);
        if (closed || delta < -TIME_TOLERANCE) {
          sample.close();
          continue;
        }
        if (delta > TIME_TOLERANCE) {
          sample.close();
          throw "Playback stopped because a frame timestamp was missing.";
        }
        ready.push({ frame: next, sample });
        next += stride;
      }
    } catch (err) {
      error = err || "Video playback failed.";
    } finally {
      filling = false;
    }
  }

  void fill();
  return {
    drawThrough(target) {
      if (closed) return null;
      if (error) throw error;
      if (!ready.length || ready[0]!.frame > target) return null;
      // Draw only the newest due frame. Keep future frames for the next refresh.
      while (ready.length > 1 && ready[1]!.frame <= target) ready.shift()!.sample.close();
      const { frame, sample } = ready.shift()!;
      try {
        sample.draw(ctx, 0, 0, canvas.width, canvas.height);
        return { frame, canvas };
      } finally {
        sample.close();
        void fill();
      }
    },
    close() {
      if (closed) return;
      closed = true;
      for (const entry of ready) entry.sample.close();
      ready.length = 0;
      void samples.return().catch(() => {});
    },
  };
}
