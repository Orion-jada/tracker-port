<script lang="ts">
  import { onDestroy } from "svelte";
  import type { MiniLab } from "../../sim/labs";
  import { simPrefs } from "../../sim/simPrefs.svelte";
  import { getSimDoc } from "../../sim/workspace.svelte";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import LabGuide from "./LabGuide.svelte";
  import SimGraphs from "./SimGraphs.svelte";
  import SimInspector from "./SimInspector.svelte";
  import SimLibrary from "./SimLibrary.svelte";
  import SimReadouts from "./SimReadouts.svelte";
  import SimStage from "./SimStage.svelte";
  import SimTransport from "./SimTransport.svelte";
  import { simUi } from "../../sim/ui.svelte";

  const doc = getSimDoc();
  let centerEl = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);
  let splitDragSession: DragSession | null = null;
  let innerWidth = $state(1280);
  const narrow = $derived(innerWidth < 1000);

  function openLab(lab: MiniLab) {
    simUi.lab = lab;
    doc.openConfig(lab.setup(), `Open lab: ${lab.title}`);
    doc.showGraphs(lab.graphs);
    doc.showReadout("values");
  }

  function startSplit(e: PointerEvent) {
    if (e.button !== 0) return;
    splitDragSession?.end();
    dragging = true;
    splitDragSession = beginDrag({
      event: e,
      element: e.currentTarget as HTMLElement,
      cursor: "row-resize",
      onCancel: () => {
        dragging = false;
        splitDragSession = null;
      },
    });
  }
  function moveSplit(e: PointerEvent) {
    if (!dragging || !centerEl) return;
    const r = centerEl.getBoundingClientRect();
    const ratio = (r.bottom - e.clientY) / Math.max(1, r.height);
    simPrefs.analysisRatio = Math.max(0.18, Math.min(0.62, ratio));
  }
  function endSplit() {
    if (!dragging && !splitDragSession) return;
    dragging = false;
    splitDragSession?.end();
    splitDragSession = null;
  }

  onDestroy(() => {
    splitDragSession?.end();
    splitDragSession = null;
  });

  // On narrow windows the library is a drawer (closed until asked for); the docked
  // preference in simPrefs stays as the user left it
  $effect(() => {
    simUi.narrow = narrow;
  });
  $effect(() => {
    if (!narrow) simUi.drawerOpen = false;
  });

  // Close the drawer after picking a model
  let lastType = doc.config.model.type;
  $effect(() => {
    const t = doc.config.model.type;
    if (t !== lastType) {
      lastType = t;
      if (narrow) simUi.drawerOpen = false;
    }
  });
</script>

<svelte:window bind:innerWidth />

<div class="sim-workspace" class:narrow>
  {#if simUi.lab}
    <div class="left lab" class:drawer={narrow}>
      <LabGuide lab={simUi.lab} {doc} onClose={() => (simUi.lab = null)} />
    </div>
  {:else if simUi.libraryVisible}
    <div class="left" class:drawer={narrow}>
      <SimLibrary {doc} onOpenLab={openLab} />
    </div>
    {#if narrow}
      <button type="button" class="scrim" aria-label="Close library" onclick={() => (simUi.drawerOpen = false)}></button>
    {/if}
  {/if}

  <div class="center" bind:this={centerEl}>
    <SimStage {doc} />
    <SimTransport {doc} />
    <div
      class="h-splitter"
      class:active={dragging}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize graphs"
      onpointerdown={startSplit}
      onpointermove={moveSplit}
      onpointerup={endSplit}
      onpointercancel={endSplit}
    ></div>
    <div class="analysis" style={`height: ${(simPrefs.analysisRatio * 100).toFixed(1)}%`}>
      <SimGraphs {doc} />
      <div class="readouts-col">
        <SimReadouts {doc} />
      </div>
    </div>
  </div>

  {#if simPrefs.inspectorOpen}
    <div class="right">
      <SimInspector {doc} />
    </div>
  {/if}
</div>

<style>
  .sim-workspace {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
    background: var(--bg-chrome);
  }
  .left {
    width: 256px;
    flex: 0 0 256px;
    min-height: 0;
    border-right: 1px solid var(--border);
    overflow: hidden;
  }
  .left.lab {
    width: 300px;
    flex-basis: 300px;
  }
  .left.drawer {
    position: absolute;
    z-index: 40;
    top: 0;
    bottom: 0;
    left: 0;
    box-shadow: var(--shadow-popover);
  }
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 39;
    background: rgba(0, 0, 0, 0.12);
    border: none;
    border-radius: 0;
  }
  .center {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .analysis {
    container: analysis / inline-size;
    min-height: 150px;
    flex-shrink: 0;
    display: flex;
    background: var(--bg-surface);
  }
  .readouts-col {
    width: 250px;
    flex: 0 0 250px;
    min-height: 0;
    border-left: 1px solid var(--border);
  }
  .right {
    width: 288px;
    flex: 0 0 288px;
    min-height: 0;
    border-left: 1px solid var(--border);
  }
  .h-splitter {
    position: relative;
    z-index: 20;
    height: 1px;
    flex-shrink: 0;
    background: var(--border);
    cursor: row-resize;
    touch-action: none;
  }
  .h-splitter::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: -3px;
    bottom: -3px;
  }
  .h-splitter::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: -0.5px;
    height: 2px;
    background: transparent;
    pointer-events: none;
  }
  @media (hover: hover) {
    .h-splitter:hover::after {
      background: color-mix(in srgb, var(--accent) 35%, transparent);
    }
  }
  .h-splitter.active::after {
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  @container analysis (max-width: 700px) {
    .readouts-col {
      width: 210px;
      flex-basis: 210px;
    }
  }
  @media (max-width: 1180px) {
    .right {
      width: 268px;
      flex-basis: 268px;
    }
  }
  @media (max-height: 640px) {
    .analysis {
      min-height: 120px;
    }
  }
</style>
