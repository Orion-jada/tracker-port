<script lang="ts">
  import { onMount } from "svelte";
  import type { ModelView } from "../../sim/models/types";
  import { drawPreview, previewResult } from "../../sim/previews";
  import type { SimulationResult } from "../../sim/types";
  import { theme } from "../../state/theme.svelte";

  interface Props {
    view: ModelView;
    width?: number;
    height?: number;
  }
  let { view, width = 76, height = 50 }: Props = $props();
  let canvas = $state<HTMLCanvasElement | null>(null);
  let result = $state.raw<SimulationResult | null | undefined>(undefined);
  let visible = $state(false);

  onMount(() => {
    if (!canvas) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        visible = true;
        io.disconnect();
      }
    });
    io.observe(canvas);
    return () => io.disconnect();
  });

  $effect(() => {
    if (!visible || result !== undefined) return;
    void previewResult(view).then((r) => (result = r));
  });

  $effect(() => {
    void theme.revision;
    if (!canvas || result === undefined) return;
    drawPreview(canvas, view, result, width, height);
  });
</script>

<canvas bind:this={canvas} class="thumb" style={`width:${width}px;height:${height}px`} aria-hidden="true"></canvas>

<style>
  .thumb {
    display: block;
    flex-shrink: 0;
    border-radius: 5px;
    background: var(--bg-subtle);
    box-shadow: inset 0 0 0 0.5px var(--border);
  }
</style>
