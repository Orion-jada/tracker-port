<script lang="ts">
  /**
   * Measured against predicted, synchronized with the video playhead: overlaid on one
   * set of axes with a residual strip, or side by side on a shared scale.
   */
  import type { CompareDoc } from "../../compare/compareDoc.svelte";
  import { availableCompareQuantities, COMPARE_QUANTITY, type CompareQuantityId } from "../../compare/quantities";
  import { buildCompareSeries } from "../../compare/series";
  import { comparePrefs } from "../../compare/workspace.svelte";
  import { graphInspector } from "../../plots/inspectorState.svelte";
  import { readCanvasTheme, trackColor } from "../../utils/palette";
  import { theme } from "../../state/theme.svelte";
  import GraphInspectorModal from "../GraphInspectorModal.svelte";
  import Icons from "../Icons.svelte";
  import SimPlot from "../sim/SimPlot.svelte";

  interface Props {
    cmp: CompareDoc;
  }
  let { cmp }: Props = $props();

  let hoverT = $state<number | null>(null);
  let version = 0;

  const available = $derived(availableCompareQuantities(cmp.comparison));
  const colors = $derived.by(() => {
    void theme.revision;
    const t = readCanvasTheme();
    return { measured: trackColor(cmp.trackIds[0] ?? 1, t.dark), model: t.ink };
  });

  const panes = $derived.by(() => {
    const c = cmp.comparison;
    const v = ++version;
    return comparePrefs.quantities.map((id, i) => {
      const q = COMPARE_QUANTITY[available.some((a) => a.id === id) ? id : (available[i]?.id ?? "y")];
      return { q, built: c ? buildCompareSeries(c, q, colors) : null, version: v * 4 + i };
    });
  });

  function choose(i: number, id: CompareQuantityId) {
    const next = [...comparePrefs.quantities] as [CompareQuantityId, CompareQuantityId];
    next[i] = id;
    comparePrefs.quantities = next;
  }

  function seek(t: number) {
    const f = cmp.frameNearTime(t);
    if (f === null) return;
    cmp.lab.pause();
    cmp.lab.seekFrame(f, "scrub");
  }
  function hover(t: number | null) {
    hoverT = t;
    cmp.lab.hoveredFrame = t === null ? null : cmp.frameNearTime(t);
  }

  const empty = $derived(
    cmp.status === "error" ? "No comparison: see the message on the video." : cmp.status === "deriving" ? "Fitting initial conditions…" : "Comparing…"
  );

  function openInspector(i: number) {
    if (!cmp.comparison) return;
    graphInspector.open({ kind: "compare", sessionId: cmp.lab.session, paneIndex: i });
  }

  const inspectedCompare = $derived(
    graphInspector.target?.kind === "compare" && graphInspector.target.sessionId === cmp.lab.session
      ? graphInspector.target
      : null
  );
</script>

<div class="graphs">
  <div class="bar">
    <div class="seg" role="group" aria-label="Graph layout">
      <button type="button" class="seg-item" aria-pressed={comparePrefs.graphLayout === "overlay"} onclick={() => (comparePrefs.graphLayout = "overlay")}>Overlaid</button>
      <button type="button" class="seg-item" aria-pressed={comparePrefs.graphLayout === "split"} onclick={() => (comparePrefs.graphLayout = "split")}>Side by side</button>
    </div>
    <label class="check" class:off={comparePrefs.graphLayout === "split"} title={comparePrefs.graphLayout === "split" ? "Residual strips show in the overlaid layout" : "Residual strip under each graph"}>
      <input type="checkbox" bind:checked={comparePrefs.residualStrip} disabled={comparePrefs.graphLayout === "split"} />
      <span>Residuals</span>
    </label>
  </div>

  {#each panes as p, i (i)}
    <section class="pane" aria-label={`Graph ${i + 1}: ${p.q.title}`}>
      <header>
        <select class="picker" aria-label={`Graph ${i + 1} quantity`} value={p.q.id} onchange={(e) => choose(i, (e.currentTarget as HTMLSelectElement).value as CompareQuantityId)}>
          {#each available as q (q.id)}
            <option value={q.id}>{q.title}</option>
          {/each}
        </select>
        {#if p.built && p.built.measuredCount === 0}
          <span class="note">no measured values on these frames</span>
        {/if}
        <button
          type="button"
          class="btn-ghost icon-btn expand-btn"
          disabled={!p.built}
          aria-label={`Expand ${p.q.title} comparison graph`}
          title="Expand graph (double-click graph)"
          onclick={() => openInspector(i)}
        >
          <Icons name="expand" size={13} />
        </button>
      </header>
      {#if comparePrefs.graphLayout === "overlay" || !p.built}
        <SimPlot
          label={`${p.q.title}: measured and model`}
          input={{
            series: p.built ? [p.built.model, p.built.measured] : [],
            x: p.built?.x ?? { sym: { base: "t" }, unit: "s" },
            y: p.built?.y ?? { sym: p.q.sym, unit: p.q.unit },
            xRange: p.built?.xRange ?? null,
            cursorT: cmp.cursorT,
            residuals: comparePrefs.residualStrip ? (p.built?.residuals ?? null) : null,
            showLegend: true,
            dataVersion: p.version,
            emptyText: empty,
          }}
          sharedHover={hoverT}
          onHover={hover}
          onSeek={seek}
          onExpand={() => openInspector(i)}
        />
      {:else}
        <div class="split">
          <div class="half">
            <span class="caption">Measured</span>
            <SimPlot
              label={`${p.q.title}: measured`}
              input={{
                series: [p.built.measured],
                x: p.built.x,
                y: p.built.y,
                xRange: p.built.xRange,
                yRange: p.built.yExtent,
                cursorT: cmp.cursorT,
                residuals: null,
                showLegend: false,
                dataVersion: p.version,
              }}
              sharedHover={hoverT}
              onHover={hover}
              onSeek={seek}
              onExpand={() => openInspector(i)}
            />
          </div>
          <div class="half">
            <span class="caption">Model</span>
            <SimPlot
              label={`${p.q.title}: model`}
              input={{
                series: [p.built.model],
                x: p.built.x,
                y: p.built.y,
                xRange: p.built.xRange,
                yRange: p.built.yExtent,
                cursorT: cmp.cursorT,
                residuals: null,
                showLegend: false,
                dataVersion: p.version,
              }}
              sharedHover={hoverT}
              onHover={hover}
              onSeek={seek}
              onExpand={() => openInspector(i)}
            />
          </div>
        </div>
      {/if}
    </section>
  {/each}
</div>

{#if inspectedCompare}
  {@const p = panes[inspectedCompare.paneIndex]}
  {#if p}
    <GraphInspectorModal
      compareDoc={cmp}
      comparePaneIndex={inspectedCompare.paneIndex}
      graphKey={`compare:${cmp.lab.session}:${p.q.id}`}
      compatKey={p.q.id}
      onClose={() => graphInspector.close()}
    />
  {/if}
{/if}

<style>
  .graphs {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
  }
  .bar {
    height: 34px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 10px;
    border-bottom: 1px solid var(--border);
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .check.off {
    opacity: 0.45;
  }
  .pane {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .pane + .pane {
    border-top: 1px solid var(--border);
  }
  header {
    height: 30px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
  }
  .picker {
    height: 22px;
    max-width: 220px;
    padding: 0 22px 0 6px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
    background-color: transparent;
    border-color: transparent;
    box-shadow: none;
  }
  @media (hover: hover) {
    .picker:hover {
      background-color: var(--bg-hover);
    }
  }
  .note {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .expand-btn {
    margin-left: auto;
    width: 22px;
    min-width: 22px;
    height: 22px;
  }
  .split {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .half {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .half + .half {
    border-left: 1px solid var(--border);
  }
  .caption {
    position: absolute;
    top: 2px;
    right: 12px;
    z-index: 1;
    font-size: var(--text-2xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-muted);
    pointer-events: none;
  }
</style>
