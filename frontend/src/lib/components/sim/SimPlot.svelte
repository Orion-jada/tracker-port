<script lang="ts">
  /** Canvas wrapper around PlotRenderer: sizing, theme, hover and click-to-seek. */
  import { onDestroy, onMount } from "svelte";
  import { PlotRenderer, type PlotInput } from "../../sim/plot/plotRenderer";
  import { theme } from "../../state/theme.svelte";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";

  interface Props {
    input: Omit<PlotInput, "hoverT">;
    label: string;
    onSeek?: (t: number) => void;
    onHover?: (t: number | null) => void;
    /** Hover time shared across synchronized plots */
    sharedHover?: number | null;
    /** Optional handler invoked on double-click to open the enlarged Graph Inspector. */
    onExpand?: () => void;
  }
  let { input, label, onSeek, onHover, sharedHover = null, onExpand }: Props = $props();

  let host = $state<HTMLDivElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let renderer: PlotRenderer | null = null;
  let width = $state(0);
  let height = $state(0);
  let localHover = $state<number | null>(null);
  let dragging = false;
  let dragSession: DragSession | null = null;

  function endPlotDrag() {
    if (!dragging && !dragSession) return;
    dragging = false;
    dragSession?.end();
    dragSession = null;
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });

  $effect(() => {
    void theme.revision;
    const s: PlotInput = { ...input, hoverT: localHover ?? sharedHover };
    if (!renderer || !width || !height) return;
    renderer.resize(width, height);
    renderer.render(s);
  });

  onMount(() => {
    if (!canvas || !host) return;
    renderer = new PlotRenderer(canvas);
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      width = Math.floor(r.width);
      height = Math.floor(r.height);
    });
    ro.observe(host);
    return () => ro.disconnect();
  });

  function at(e: PointerEvent): number | null {
    if (!renderer || !canvas) return null;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (!renderer.inPlot(x, y) && !dragging) return null;
    const timeAxis = input.series.every((s) => s.xs === s.ts);
    if (!timeAxis) return null;
    return renderer.canvasToX(x);
  }
</script>

<div class="plot" bind:this={host}>
  <canvas
    bind:this={canvas}
    aria-label={label}
    onpointermove={(e) => {
      const t = at(e);
      localHover = t;
      onHover?.(t);
      if (dragging && t !== null) onSeek?.(t);
    }}
    onpointerleave={() => {
      localHover = null;
      onHover?.(null);
    }}
    onpointerdown={(e) => {
      if (e.button !== 0) return;
      const t = at(e);
      if (t === null) return;
      dragSession?.end();
      dragging = true;
      dragSession = beginDrag({
        event: e,
        element: e.currentTarget as HTMLElement,
        cursor: "ew-resize",
        onCancel: () => {
          dragging = false;
          dragSession = null;
        },
      });
      onSeek?.(t);
    }}
    onpointerup={endPlotDrag}
    onpointercancel={endPlotDrag}
    ondblclick={() => onExpand?.()}
  ></canvas>
</div>

<style>
  .plot {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
</style>
