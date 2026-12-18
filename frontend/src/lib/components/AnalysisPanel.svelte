<script lang="ts">
  import { onDestroy } from "svelte";
  import { prefs } from "../state/prefs.svelte";
  import type { LabSession } from "../state/store.svelte";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import DataTable from "./DataTable.svelte";
  import FitInspector from "./FitInspector.svelte";
  import GraphView from "./GraphView.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  let containerEl: HTMLElement | null = null;
  let dragging = $state(false);
  let dragSession: DragSession | null = null;

  function startResize(e: PointerEvent) {
    if (e.button !== 0 || !containerEl) return;
    dragSession?.end();
    dragging = true;
    dragSession = beginDrag({
      event: e,
      element: e.currentTarget as HTMLElement,
      cursor: "row-resize",
      onCancel: () => {
        dragging = false;
        dragSession = null;
      },
    });
  }

  function onResizeMove(e: PointerEvent) {
    if (!dragging || !containerEl) return;
    const rect = containerEl.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
    prefs.graphPaneRatio = Math.max(0.32, Math.min(0.78, ratio));
  }

  function endResize() {
    if (!dragging && !dragSession) return;
    dragging = false;
    dragSession?.end();
    dragSession = null;
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });
</script>

<aside class="analysis-root" bind:this={containerEl} aria-label="Scientific Analysis">
  <div class="top-pane" style="flex-basis: {(prefs.graphPaneRatio * 100).toFixed(2)}%;">
    <GraphView {doc} />
    <FitInspector {doc} />
  </div>

  <!-- Horizontal Splitter between Graph+Fit and Data Table -->
  <div
    class="h-splitter"
    class:active={dragging}
    role="separator"
    aria-orientation="horizontal"
    aria-label="Resize graph and data table"
    onpointerdown={startResize}
    onpointermove={onResizeMove}
    onpointerup={endResize}
    onpointercancel={endResize}
  ></div>

  <div class="bottom-pane">
    <DataTable {doc} />
  </div>
</aside>

<style>
  .analysis-root {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    min-height: 0;
    background: var(--bg-surface);
  }

  /* The graph is the point of this panel: in a short window the table gives up space
     first, so the graph pane keeps a sensible share whatever the stored split ratio. */
  .top-pane {
    display: flex;
    flex-direction: column;
    min-height: max(190px, min(420px, 64%));
    flex-shrink: 0;
    flex-grow: 0;
    overflow: hidden;
  }

  .bottom-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 120px;
    overflow: hidden;
  }

  /* A 1px hairline with an invisible 7px hit area that overlaps both panes */
  .h-splitter {
    position: relative;
    z-index: 5;
    height: 7px;
    margin: -3px 0;
    flex-shrink: 0;
    cursor: row-resize;
    touch-action: none;
  }

  .h-splitter::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 3px;
    height: 1px;
    background: var(--border);
  }

  .h-splitter:hover::before,
  .h-splitter.active::before {
    top: 2px;
    height: 2px;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }

  @media (prefers-reduced-motion: no-preference) {
    .h-splitter::before {
      transition: background-color 90ms ease;
    }
  }
</style>
