import { describe, expect, it } from "vitest";
import { packedSize, unpackFrame, type Layout } from "../browser/windows";

describe("tracking pixel transfer", () => {
  const layout: Layout = { width: 5, height: 4, windows: [[0, 0, 2], [4, 3, 1]] };
  it("places unequal squares at source coordinates and skips the padding", () => {
    expect(packedSize(layout.windows)).toEqual({ columns: 2, rows: 3 });
    const pixels = new Uint8Array(80).fill(255);
    const packed = Uint8Array.from({ length: 24 }, (_, i) => i);
    unpackFrame(pixels, packed, layout);
    expect(pixels.slice(0, 8)).toEqual(packed.slice(0, 8));
    expect(pixels.slice(20, 28)).toEqual(packed.slice(8, 16));
    expect(pixels.slice(76)).toEqual(packed.slice(16, 20));
    expect(pixels.filter(p => p === 255)).toHaveLength(60);
  });
  it("rejects truncated readbacks and windows crossing an edge", () => {
    expect(() => unpackFrame(new Uint8Array(80), new Uint8Array(23), layout)).toThrow();
    expect(() => unpackFrame(new Uint8Array(80), new Uint8Array(16),
      { ...layout, windows: [[4, 0, 2]] })).toThrow();
  });
});
