import { afterEach, describe, expect, it, vi } from "vitest";
import type { VideoSample } from "mediabunny";
import { streamPlayback } from "./playback";

const media = {
  width: 3840, height: 2160,
  timestamps: [0, 33, 66, 74, 82, 90, 98, 106].map(ticks => ({ ticks, scale: 1000 })),
};

function fixture(times: number[]) {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({}) }) });
  const frames = times.map(ms => ({ timestamp: ms / 1000, close: vi.fn(), draw: vi.fn() }));
  const samples = vi.fn(async function* () {
    for (const frame of frames) yield frame as unknown as VideoSample;
  });
  return { sink: { samples }, frames };
}

describe("streamed video previews", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("skips preroll and stride gaps, drops late frames and holds future frames", async () => {
    const { sink, frames } = fixture([0, 33, 66, 74, 82, 90]);
    const playback = streamPlayback(sink, media, 1, 5, 2);
    await vi.waitFor(() => expect(frames[4]!.close).toHaveBeenCalledOnce());
    expect(playback.drawThrough(0)).toBeNull();
    const drawn = playback.drawThrough(4);
    expect(drawn?.frame).toBe(3);
    expect(drawn?.canvas.width).toBe(1280);
    expect(frames[3]!.draw).toHaveBeenCalledOnce();
    expect(frames[1]!.draw).not.toHaveBeenCalled();
    expect(frames[5]!.close).not.toHaveBeenCalled();
    expect(playback.drawThrough(5)?.frame).toBe(5);
    playback.close();
    playback.close();
    for (const frame of frames) expect(frame.close).toHaveBeenCalledOnce();
    expect(sink.samples).toHaveBeenCalledOnce();
  });

  it("releases queued samples on a seek and never draws after cancellation", async () => {
    const { sink, frames } = fixture([0, 33, 66, 74, 82, 90, 98, 106]);
    const playback = streamPlayback(sink, media, 0, 7, 1);
    await vi.waitFor(() => expect(playback.drawThrough(0)?.frame).toBe(0));
    playback.close();
    expect(playback.drawThrough(7)).toBeNull();
    await vi.waitFor(() => expect(frames[5]!.close).toHaveBeenCalledOnce());
    expect(frames[6]!.close).not.toHaveBeenCalled();
    for (const frame of frames.slice(0, 5)) expect(frame.close).toHaveBeenCalledOnce();
  });

  it("rejects a missing timestamp instead of relabeling the following image", async () => {
    const { sink, frames } = fixture([0, 66]);
    const playback = streamPlayback(sink, media, 0, 2, 1);
    await vi.waitFor(() => expect(frames[1]!.close).toHaveBeenCalledOnce());
    expect(() => playback.drawThrough(1)).toThrow(/timestamp/);
    playback.close();
    expect(frames[0]!.close).toHaveBeenCalledOnce();
  });
});
