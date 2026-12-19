import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseProfile, smooth, type Playback } from "./benchmark";
import { saveProfile, useLightPreview } from "./performance";

const normal: Playback = {
  expected: 180, shown: 180, missed: 0, durationMs: 5967, firstMs: 20,
  worstGapMs: 38, late: 0, fps: 30, previewWidth: 1280, seekMs: 15,
};

describe("preview selection", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the standard preview when both modes work", () => {
    expect(chooseProfile(normal, normal)).toBe("standard");
    expect(smooth({ ...normal, missed: 1 })).toBe(false);
    expect(smooth({ ...normal, worstGapMs: 160 })).toBe(false);
    expect(smooth({ ...normal, late: 15 })).toBe(false);
  });

  it("switches for a measured improvement and stays standard on a tie", () => {
    const slow = { ...normal, fps: 21, late: 16 };
    expect(chooseProfile(slow, normal)).toBe("light");
    expect(chooseProfile(slow, slow)).toBe("standard");
    expect(chooseProfile(slow, { ...slow, fps: 25 })).toBe("light");
  });

  it("respects a manual setting across automatic updates", () => {
    const map = new Map();
    vi.stubGlobal("localStorage", { getItem: map.get.bind(map), setItem: map.set.bind(map) });
    expect(useLightPreview()).toBe(false);
    saveProfile("standard");
    saveProfile("light", true);
    expect(useLightPreview()).toBe(false);
    saveProfile("auto");
    expect(useLightPreview()).toBe(true);
  });

  it("still plays videos when a managed browser denies storage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(saveProfile("light")).toBe(false);
    expect(useLightPreview()).toBe(false);
  });
});
