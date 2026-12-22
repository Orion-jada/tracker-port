import { describe, expect, it } from "vitest";
import type { Track } from "../../adapter/types";
import { motionCovered, regionBetween, shakeWarning } from "../shake";

const track = (points: [number, number][]) =>
  ({ id: 1, name: "Cart", mass_kg: null, automatic: {}, marks: points.map(([x, y], frame) => ({ frame, pixel: { x, y } })) }) as unknown as Track;
const cart = [track([[400, 300], [2000, 310], [3400, 290]])];
const box = (x: number, width: number) => ({ x, y: 1400, width, height: 400 });

describe("shake area", () => {
  it("makes whole-pixel boxes in any drag direction, inside the picture", () => {
    expect(regionBetween({ x: 700.6, y: 90 }, { x: -20, y: 30.2 }, 640, 480)).toEqual({ x: 0, y: 30, width: 640, height: 60 });
  });

  it("measures how much of the motion the box spans", () => {
    expect(motionCovered(box(400, 3000), cart)).toBe(1);
    expect(motionCovered(box(400, 1500), cart)).toBeCloseTo(0.5);
    expect(motionCovered(box(0, 100), cart)).toBe(0);
    expect(motionCovered(box(0, 3500), [track([[10, 10]])])).toBeNull();
    // A ball rising beside a tall box
    expect(motionCovered({ x: 900, y: 0, width: 50, height: 400 }, [track([[10, 0], [20, 400]])])).toBe(1);
  });

  it("warns about moving backgrounds and narrow boxes only", () => {
    expect(shakeWarning(0.98, box(300, 3200), cart)).toBeNull();
    // Typical for a classroom, and accurate in practice
    expect(shakeWarning(0.55, null, cart)).toBeNull();
    expect(shakeWarning(0.35, null, cart)).toMatch(/box around something fixed/);
    expect(shakeWarning(0.35, box(300, 3200), cart)).toMatch(/without people/);
    expect(shakeWarning(0.99, box(1300, 700), cart)).toMatch(/as wide as the motion/);
  });
});
