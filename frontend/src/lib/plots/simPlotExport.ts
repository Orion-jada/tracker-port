/**
 * PNG export for Simulation and Compare plots, capturing the
 * currently visible viewport using PlotRenderer on an offscreen canvas.
 */
import { GRAPH_H, GRAPH_W, pngScale, type PngWidth } from "./pngSize";
import { PlotRenderer, type PlotInput } from "../sim/plot/plotRenderer";

export async function renderSimPlotPngBlob(
  input: PlotInput,
  title: string,
  subtitle: string,
  pngWidth: PngWidth
): Promise<Blob> {
  const width = GRAPH_W;
  const height = GRAPH_H;
  const scale = pngScale(pngWidth);
  const headerH = 56;
  const plotW = width;
  const plotH = height - headerH;

  // Render the plot onto an offscreen canvas at the chosen pixel density
  const plotCanvas = document.createElement("canvas");
  const prevDpr = window.devicePixelRatio;
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    value: scale,
  });
  try {
    const renderer = new PlotRenderer(plotCanvas);
    renderer.resize(plotW, plotH);
    renderer.render({
      ...input,
      hoverT: null,
      suppressBuiltInTooltip: true,
      inspectorOverlay: null,
      dataVersion: input.dataVersion + 100000,
    });
  } finally {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: prevDpr,
    });
  }

  const out = document.createElement("canvas");
  out.width = width * scale;
  out.height = height * scale;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  // Match the current surface background so dark/light themes export crisply
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-surface").trim() || "#ffffff";
  const primary = getComputedStyle(document.documentElement).getPropertyValue("--text-primary").trim() || "#1d1d1f";
  const secondary = getComputedStyle(document.documentElement).getPropertyValue("--text-secondary").trim() || "#5f5f66";

  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = primary;
  ctx.font = `600 16px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(title, 20, 26);
  ctx.fillStyle = secondary;
  ctx.font = `400 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
  ctx.fillText(subtitle, 20, 44);
  ctx.drawImage(plotCanvas, 0, headerH, plotW, plotH);
  ctx.restore();

  const png = await new Promise<Blob | null>((resolve) => out.toBlob((b) => resolve(b), "image/png"));
  if (!png) throw new Error("PNG export failed");
  return png;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
