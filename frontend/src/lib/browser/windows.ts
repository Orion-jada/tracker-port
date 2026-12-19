// Squares in upright source pixels, stacked vertically for a single readback.
// Rust computes their bounds from the same predictions used for matching.
export type Square = [x: number, y: number, side: number];
export type Layout = { width: number; height: number; windows: Square[] };

export function packedSize(windows: Square[]) {
  return {
    columns: Math.max(...windows.map(w => w[2])),
    rows: windows.reduce((sum, w) => sum + w[2], 0),
  };
}

export function unpackFrame(target: Uint8Array, source: Uint8Array, layout: Layout) {
  const { width, height, windows } = layout;
  const { columns, rows } = packedSize(windows);
  if (!windows.length || target.length !== width * height * 4 || source.length !== rows * columns * 4)
    throw Error("Unexpected tracking frame size.");
  let offset = 0;
  for (const [x, y, side] of windows) {
    if (x < 0 || y < 0 || side <= 0 || x + side > width || y + side > height)
      throw Error("Tracking region outside video.");
    for (let row = 0; row < side; row++) {
      target.set(source.subarray(offset, offset + side * 4), ((y + row) * width + x) * 4);
      offset += columns * 4;
    }
  }
}
