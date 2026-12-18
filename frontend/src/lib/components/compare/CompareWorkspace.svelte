<script lang="ts">
  /**
   * Compare: a theoretical model over tracked footage. Left, the video with measured
   * marks and the prediction, sharing Video Analysis's timeline; right, measured-vs-model
   * graphs with residuals and the fit statistics; far right, the data setup and the
   * model's parameters (the Simulation inspector, editing the comparison live).
   */
  import { onDestroy, onMount, untrack } from "svelte";
  import { compareDocFor, comparePrefs, compareUi } from "../../compare/workspace.svelte";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import { getSimHost } from "../../sim/host";
  import { ensureCatalog } from "../../sim/workspace.svelte";
  import { mode } from "../../state/mode.svelte";
  import { workspace } from "../../state/store.svelte";
  import Icons from "../Icons.svelte";
  import SimInspector from "../sim/SimInspector.svelte";
  import TimelineBar from "../TimelineBar.svelte";
  import CompareGraphs from "./CompareGraphs.svelte";
  import CompareSetup from "./CompareSetup.svelte";
  import CompareStage from "./CompareStage.svelte";
  import CompareStats from "./CompareStats.svelte";

  const lab = $derived(workspace.active);
  const cmp = $derived(lab ? compareDocFor(lab) : null);
  const desktop = getSimHost().supports("sim_compare_experiment");

  /**
   * Below 1000 px the inspector floats as a drawer so video and graphs keep the width;
   * only when even that is too narrow do video and graphs stack.
   */
  let compareWidth = $state(1280);
  const compact = $derived(compareWidth < 1000);
  const narrow = $derived(compareWidth < 640);
  $effect(() => {
    compareUi.compact = compact;
  });
  $effect(() => {
    if (!compact) compareUi.drawerOpen = false;
  });
  let mainEl = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);
  let splitDragSession: DragSession | null = null;

  onMount(() => {
    void ensureCatalog();
  });

  // First visit: fit the default model to the marks
  $effect(() => {
    const c = cmp;
    if (!c) return;
    const blocked = c.blocker;
    untrack(() => {
      if (!c.ready && !blocked && c.status !== "deriving") void ensureCatalog().then(() => c.derive("projectile"));
    });
  });

  // Marks, clip or calibration edited in Video Analysis: compare again
  $effect(() => {
    const c = cmp;
    if (!c) return;
    void c.lab.snapshot.history.revision;
    untrack(() => c.refresh());
  });

  function startSplit(e: PointerEvent) {
    if (e.button !== 0) return;
    splitDragSession?.end();
    dragging = true;
    splitDragSession = beginDrag({
      event: e,
      element: e.currentTarget as HTMLElement,
      cursor: narrow ? "row-resize" : "col-resize",
      onCancel: () => {
        dragging = false;
        splitDragSession = null;
      },
    });
  }
  function moveSplit(e: PointerEvent) {
    if (!dragging || !mainEl) return;
    const r = mainEl.getBoundingClientRect();
    const ratio = narrow ? (r.bottom - e.clientY) / Math.max(1, r.height) : (r.right - e.clientX) / Math.max(1, r.width);
    comparePrefs.graphsRatio = Math.max(0.28, Math.min(0.66, ratio));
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
</script>


{#if !lab || !cmp}
  <div class="empty">
    <div class="card">
      <h1>Compare a model with your measurements</h1>
      <p>
        Open a tracked video, then overlay a theoretical model on the footage. Rust evaluates the model at the video's exact frame times and reports how well
        it fits.
      </p>
      {#if desktop}
        <div class="actions">
          <button type="button" class="btn btn-primary" disabled={workspace.opening} onclick={() => workspace.open("video")}>
            <Icons name="video" size={14} /> Open Video…
          </button>
          <button type="button" class="btn" disabled={workspace.opening} onclick={() => workspace.open("example")}>Open Ball Toss Example</button>
        </div>
      {:else}
        <p class="note"><Icons name="alert" size={12} /> Comparison needs the desktop app, which reads the video and its calibration. The Simulation workspace works here.</p>
        <div class="actions">
          <button type="button" class="btn" onclick={() => mode.set("simulation")}>Go to Simulation</button>
        </div>
      {/if}
    </div>
  </div>
{:else}
  <div class="compare" class:narrow bind:clientWidth={compareWidth}>
    <div class="main" bind:this={mainEl}>
      <div class="video">
        <div class="stage-wrap">
          <CompareStage {cmp} />
          {#if cmp.blocker}
            {@const b = cmp.blocker}
            <div class="blocker">
              <div class="card small">
                <h2>{b.title}</h2>
                <p>{b.detail}</p>
                {#if b.kind !== "desktop"}
                  <button type="button" class="btn" onclick={() => mode.set("video")}>Go to Video Analysis</button>
                {/if}
              </div>
            </div>
          {/if}
        </div>
        <TimelineBar doc={lab} />
      </div>
      <div
        class="splitter"
        class:active={dragging}
        role="separator"
        aria-orientation={narrow ? "horizontal" : "vertical"}
        aria-label="Resize video and graphs"
        onpointerdown={startSplit}
        onpointermove={moveSplit}
        onpointerup={endSplit}
        onpointercancel={endSplit}
      ></div>
      <div class="analysis" style={narrow ? `height: ${(comparePrefs.graphsRatio * 100).toFixed(1)}%` : `width: ${(comparePrefs.graphsRatio * 100).toFixed(1)}%`}>
        <CompareGraphs {cmp} />
        <div class="stats-slot">
          <CompareStats {cmp} />
        </div>
      </div>
    </div>
    {#if compareUi.inspectorVisible}
      {#if compact}
        <button type="button" class="scrim" aria-label="Close inspector" onclick={() => (compareUi.drawerOpen = false)}></button>
      {/if}
      <div class="right" class:drawer={compact}>
        <SimInspector doc={cmp.model} context="compare">
          {#snippet top()}
            <CompareSetup {cmp} />
          {/snippet}
        </SimInspector>
      </div>
    {/if}
  </div>
{/if}

<style>
  .compare {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    background: var(--bg-chrome);
  }
  .main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
  }
  .compare.narrow .main {
    flex-direction: column;
  }
  .video {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .stage-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .analysis {
    flex-shrink: 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
  }
  .compare:not(.narrow) .analysis {
    min-width: 340px;
  }
  .stats-slot {
    flex-shrink: 0;
    max-height: 42%;
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--border);
  }
  .splitter {
    flex-shrink: 0;
    width: 1px;
    background: var(--border);
    position: relative;
    cursor: col-resize;
    touch-action: none;
  }
  .splitter::after {
    content: "";
    position: absolute;
    inset: 0 -4px;
  }
  .compare.narrow .splitter {
    width: auto;
    height: 1px;
    cursor: row-resize;
  }
  .compare.narrow .splitter::after {
    inset: -4px 0;
  }
  .splitter.active,
  .splitter:hover {
    background: var(--accent);
  }
  .right {
    width: 300px;
    flex-shrink: 0;
    min-height: 0;
    display: flex;
    border-left: 1px solid var(--border);
  }
  .right.drawer {
    position: absolute;
    z-index: 40;
    top: 0;
    right: 0;
    bottom: 0;
    background: var(--bg-surface);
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
  .right > :global(*) {
    flex: 1;
    min-width: 0;
  }
  .empty {
    flex: 1;
    display: grid;
    place-items: center;
    background: var(--bg-surface);
  }
  .card {
    max-width: 440px;
    padding: 0 24px;
  }
  .card h1 {
    margin: 0 0 8px;
    font-size: var(--text-lg);
    font-weight: 600;
    color: var(--text-primary);
  }
  .card p {
    margin: 0 0 16px;
    font-size: var(--text-sm);
    line-height: 1.5;
    color: var(--text-secondary);
  }
  .card .note {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .actions .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .blocker {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .card.small {
    pointer-events: auto;
    max-width: 320px;
    padding: 14px 16px;
    border-radius: var(--radius-lg);
    background: var(--bg-raised);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-popover);
  }
  .card.small h2 {
    margin: 0 0 4px;
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
  }
  .card.small p {
    margin: 0 0 10px;
    font-size: var(--text-xs);
  }
</style>
