<script lang="ts" module>
  export type GuideTool = "edge" | "length";
</script>

<script lang="ts">
  import type { LabSession } from "../state/store.svelte";
  import Icons from "./Icons.svelte";

  let { doc, tool, maxHeight }: { doc: LabSession; tool: GuideTool; maxHeight: number } = $props();

  // A length this far from the others is more likely a slip than the camera.
  const LENGTH_LIMIT = 0.02;
  const EDGE_LIMIT = 2;

  const guides = $derived(doc.snapshot.view_guides);
  const report = $derived(doc.snapshot.view_report);
  const lengths = $derived(guides?.lengths.length ?? 0);
  const px = (v: number) => `${v.toFixed(1)} px`;
  const percent = (v: number) => {
    const text = (100 * v).toFixed(1);
    return `${Number(text) > 0 ? "+" : ""}${text.replace(/^-0\.0$/, "0.0").replace("-", "−")}%`;
  };

  const rows = $derived([
    ...(guides?.edges ?? []).map((g, index) => {
      const r = report?.edges_px[index];
      return {
        kind: "edge" as const,
        index,
        frame: g.frame,
        name: `Edge ${index + 1}`,
        before: r ? px(r.before) : "",
        after: r ? px(r.after) : "",
        off: !!r && r.after > EDGE_LIMIT,
      };
    }),
    ...(guides?.lengths ?? []).map((g, index) => {
      const r = lengths > 1 ? report?.lengths[index] : undefined;
      return {
        kind: "length" as const,
        index,
        frame: g.frame,
        name: `Length ${index + 1}`,
        before: r ? percent(r.before) : "",
        after: r ? percent(r.after) : "",
        off: !!r && Math.abs(r.after) > LENGTH_LIMIT,
      };
    }),
  ]);
</script>

<div class="panel hud" role="note" aria-label="Lens and angle" style:max-height="{maxHeight}px">
  {#if tool === "edge"}
    <span class="title">Trace something straight</span>
    <p>
      Drag along an edge that is straight in real life, such as the track. Use a long one that runs
      across most of the picture. The line snaps to the edge.
    </p>
  {:else}
    <span class="title">Mark the same length in different places</span>
    <p>
      Drag across the same thing at both ends of the motion, such as a cart or 20 cm of a ruler. Use
      the same two points every time. Longer lengths work better.
    </p>
  {/if}

  {#if rows.length > 0}
    <table class="num">
      <thead><tr><th></th><th>Before</th><th>After</th><th></th></tr></thead>
      <tbody>
        {#each rows as row (row.kind + row.index)}
          <tr>
            <td>
              <button type="button" class="btn-ghost row" title="Go to frame {row.frame}"
                onclick={() => doc.seekFrame(row.frame, "full")}>{row.name}</button>
            </td>
            <td>{row.before}</td>
            <td class:off={row.off}>{row.after}</td>
            <td>
              <button type="button" class="btn-ghost remove" aria-label="Remove {row.name}" title="Remove"
                onclick={() => void doc.commitEdit({ type: "remove_guide", kind: row.kind, index: row.index })}>
                <Icons name="close" size={9} />
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if rows.some((r) => r.off)}
      <p class="warn">
        {rows.find((r) => r.off)?.name} doesn't fit the others. Check it, or remove it and draw it again.
      </p>
    {:else if lengths < 2}
      <p>
        {lengths === 1 ? "Mark that length in one more place" : "Next, mark the same length in two places"}
        to correct the camera's angle. An edge alone only straightens lines.
      </p>
    {:else if lengths === 2}
      <p>Two lengths always end up equal. Mark a third, near the middle, to check the result.</p>
    {:else}
      <p>
        Edges show how far they bend. Lengths show their difference from the average. Smaller is
        better.
      </p>
    {/if}
  {/if}
</div>

<style>
  .panel {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 2;
    width: 264px;
    padding: 9px 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    overflow: hidden;
    border-radius: var(--radius-md);
    /* The student draws underneath; only the buttons and the list take the pointer */
    pointer-events: none;
  }

  .title {
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: 16px;
    color: var(--text-primary);
  }

  p {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 15px;
    color: var(--text-secondary);
    text-wrap: pretty;
  }

  p.warn,
  td.off {
    color: var(--status-warn);
  }

  table {
    margin: 5px 0 3px;
    min-height: 0;
    overflow-y: auto;
    display: block;
    border-collapse: collapse;
    font-size: var(--text-xs);
    color: var(--text-primary);
    pointer-events: auto;
  }

  th {
    font-weight: 400;
    color: var(--text-muted);
  }

  th,
  td {
    height: 21px;
    padding: 0 6px 0 0;
    text-align: right;
    white-space: nowrap;
  }

  th:first-child,
  td:first-child {
    width: 100%;
    text-align: left;
  }

  td:nth-child(2) {
    color: var(--text-muted);
    padding-right: 14px;
  }

  th:nth-child(2) {
    padding-right: 14px;
  }

  th:last-child,
  td:last-child {
    padding: 0;
  }

  .row {
    height: 19px;
    padding: 0 5px;
    margin-left: -5px;
    font-size: var(--text-xs);
  }

  .remove {
    width: 18px;
    min-width: 18px;
    height: 18px;
    padding: 0;
    color: var(--text-muted);
  }
</style>
