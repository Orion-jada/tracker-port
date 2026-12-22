import { describe, expect, it } from "vitest";
import type { Calibration, View } from "../adapter/types";
import { axisDirsImage, axisXDirImage, flatSpan, flattenPx, unflattenPx, worldToImagePx } from "../video/coords";

const view: View = {
  center_px: { x: 960, y: 540 }, radius_px: 960, k1: -0.05, k2: 0.04, tilt_x: 0.045, tilt_y: 0.015,
};

describe("lens and angle", () => {
  it("matches the engine's mapping", () => {
    // Same numbers as crates/engine/tests/view.rs
    const p = flattenPx({ x: 1800, y: 100 }, view);
    expect(p.x).toBeCloseTo(1765.121041398, 6);
    expect(p.y).toBeCloseTo(118.269930696, 6);
  });

  it("is reversible inside and far outside the picture", () => {
    for (let x = -1000; x <= 3000; x += 125) {
      for (let y = -1000; y <= 2000; y += 125) {
        const q = unflattenPx(flattenPx({ x, y }, view), view);
        expect(Math.hypot(q.x - x, q.y - y)).toBeLessThan(1e-6);
      }
    }
    expect(unflattenPx({ x: 960, y: 540 }, view)).toEqual({ x: 960, y: 540 });
  });

  it("draws equal distances as unequal pixels, and leaves plain calibrations alone", () => {
    const cal: Calibration = { origin_px: { x: 200, y: 700 }, pixels_per_meter: 400, angle_rad: 0.02, view };
    const at = (x: number) => worldToImagePx({ x, y: 0 }, cal);
    expect(Math.hypot(at(0).x - 200, at(0).y - 700)).toBeLessThan(1e-6);
    const left = Math.hypot(at(0.5).x - at(0).x, at(0.5).y - at(0).y);
    const right = Math.hypot(at(4).x - at(3.5).x, at(4).y - at(3.5).y);
    expect(right / left).toBeGreaterThan(1.05);
    expect(flatSpan(at(3.5), at(4), view)).toBeCloseTo(200, 6);
    const x = axisDirsImage(0.02, view, at(0)).x;
    const next = at(0.01);
    expect(Math.atan2(x.y, x.x)).toBeCloseTo(Math.atan2(next.y - 700, next.x - 200), 3);
    expect(axisDirsImage(0.02, undefined, at(0)).x).toEqual(axisXDirImage(0.02));
    expect(flattenPx({ x: 3, y: 4 }, undefined)).toEqual({ x: 3, y: 4 });
  });
});
