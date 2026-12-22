/** Graph images keep the 960 x 600 layout. Only the pixel density changes. */
export const GRAPH_W = 960;
export const GRAPH_H = 600;

export const PNG_WIDTHS = [1920, 2880, 3840, 5760] as const;
export type PngWidth = (typeof PNG_WIDTHS)[number];
export const DEFAULT_PNG_WIDTH: PngWidth = 3840;

export function pngScale(width: PngWidth): number {
  return width / GRAPH_W;
}

export function pngSizeLabel(width: PngWidth): string {
  return `${width} × ${width * (GRAPH_H / GRAPH_W)}`;
}

/** The real size of an encoded PNG, read from its header. */
export function pngDimensions(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return `${view.getUint32(16)} × ${view.getUint32(20)}`;
}
