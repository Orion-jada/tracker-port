<script lang="ts" module>
  import type { Mark, Track } from "../adapter/types";
  import type { TrackingBatchSummary } from "../tracking/batch";

  type AddedMark = { track: number; frame: number; x: number; y: number };

  /**
   * Marks each result added, captured when the result first shows (the snapshot is
   * then exactly the run's). History revisions only ever grow (undo too), so an undo
   * is recognised by those marks disappearing, and a redo by them coming back.
   */
  const addedBySummary = new WeakMap<TrackingBatchSummary, AddedMark[]>();

  function stopFrame(stop: { reason: string; frame?: number }): number {
    return typeof stop.frame === "number" ? stop.frame : Number.POSITIVE_INFINITY;
  }

  function captureAdded(summary: TrackingBatchSummary, tracks: readonly Track[]): AddedMark[] {
    const out: AddedMark[] = [];
    for (const run of summary.runs) {
      if (run.accepted <= 0) continue;
      const track = tracks.find((t) => t.id === run.track);
      if (!track) continue;
      // A run never passes an existing mark, so every scored mark between its start
      // and where it stopped is one it added
      const limit = stopFrame(run.stop);
      const added = track.marks
        .filter(
          (m: Mark) =>
            m.frame > summary.startFrame &&
            m.frame < limit &&
            track.automatic[String(m.frame)] !== undefined
        )
        .sort((a, b) => a.frame - b.frame)
        .slice(0, run.accepted);
      for (const m of added) out.push({ track: run.track, frame: m.frame, x: m.pixel.x, y: m.pixel.y });
    }
    return out;
  }
</script>

<script lang="ts">
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { conflictPartners, describeStop, totalAccepted, wasCancelled, type StopTone } from "../tracking/batch";
  import { trackColor } from "../utils/palette";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
    /** Distance from the top of the stage, below any guidance card there. */
    top?: number;
    /** Tallest the panel may grow before its list scrolls. */
    maxHeight?: number | null;
  }

  let { doc, top = 12, maxHeight = null }: Props = $props();

  const summary = $derived(doc.lastTrackingBatch);

  // The run's own marks, recorded once per result
  const added = $derived.by(() => {
    const s = summary;
    if (!s) return null;
    const known = addedBySummary.get(s);
    if (known) return known;
    if (doc.snapshot.history.revision !== s.revision) return null;
    const marks = captureAdded(s, doc.snapshot.tracks);
    addedBySummary.set(s, marks);
    return marks;
  });

  // Undone: none of the run's marks are left (they all come back on redo)
  const undone = $derived.by(() => {
    const s = summary;
    if (!s) return false;
    if (doc.snapshot.history.revision < s.revision) return true;
    if (!added || added.length === 0) return false;
    return !added.some((a) => {
      const track = doc.snapshot.tracks.find((t) => t.id === a.track);
      const m = track?.marks.find((mk) => mk.frame === a.frame);
      return !!m && m.pixel.x === a.x && m.pixel.y === a.y;
    });
  });

  const nameOf = (id: number) =>
    doc.snapshot.tracks.find((t) => t.id === id)?.name ?? `Object ${id}`;

  interface ResultRow {
    track: number;
    name: string;
    color: string;
    accepted: number;
    countText: string;
    tone: StopTone;
    title: string;
    detail: string;
    gapText: string | null;
    gapTitle: string;
    reviewFrame: number | null;
  }

  const view = $derived.by(() => {
    const s = summary;
    if (!s || doc.trackingActive || undone) return null;
    // Objects deleted since the run drop out of the list
    const runs = s.runs.filter((r) => doc.snapshot.tracks.some((t) => t.id === r.track));
    if (runs.length === 0) return null;
    const cancelled = wasCancelled(s.runs);
    // One object that finished cleanly keeps only its toast, as before; gaps still need a look
    if (!s.batch) {
      const run = runs[0]!;
      const gapless = (run.reacquired?.length ?? 0) === 0;
      if (run.stop.reason === "cancelled" || (run.stop.reason === "complete" && gapless)) return null;
    }

    const rows: ResultRow[] = runs.map((run) => {
      const d = describeStop(run, s.runs, nameOf);
      let title = d.title;
      if (run.stop.reason === "conflict") {
        const partners = conflictPartners(s.runs, run).map(nameOf);
        title = partners.length
          ? `Converged with ${partners.join(" and ")} at frame ${run.stop.frame}`
          : d.title;
      } else if (run.stop.reason === "cancelled") {
        title = "Cancelled · no points added";
      }
      const gaps = run.reacquired ?? [];
      const gapTitle = gaps
        .map((g) => `Lost at frame ${g.lost_at}, found again at frame ${g.resumed_at}`)
        .join("\n");
      return {
        track: run.track,
        name: nameOf(run.track),
        color: trackColor(run.track, theme.resolvedDark),
        accepted: run.accepted,
        countText: run.stop.reason === "cancelled" ? "" : `+${run.accepted}`,
        tone: d.tone,
        title,
        detail: gaps.length ? `${d.detail} Check the frames after each gap.` : d.detail,
        gapText: gaps.length ? `${gaps.length} ${gaps.length === 1 ? "gap" : "gaps"}` : null,
        gapTitle,
        // Review where it stopped, else where it came back after a gap
        reviewFrame: d.frame ?? gaps[0]?.resumed_at ?? null,
      };
    });

    const total = totalAccepted(runs);
    const review = runs.filter((r) => r.stop.reason === "lost" || r.stop.reason === "conflict").length;
    const withGaps = rows.filter((r) => r.gapText !== null).length;
    const n = runs.length;
    const points = `${total} ${total === 1 ? "point" : "points"}`;

    const header = cancelled
      ? "Tracking cancelled"
      : s.batch
        ? `Tracked ${n} ${n === 1 ? "object" : "objects"} from frame ${s.startFrame}`
        : `Tracked ${rows[0]!.name} from frame ${s.startFrame}`;
    const summaryText = cancelled
      ? `No points added for ${n} ${n === 1 ? "object" : "objects"}.`
      : review > 0
        ? `+${points} · ${review} ${review === 1 ? "needs" : "need"} review`
        : withGaps > 0
          ? `+${points} · ${n === 1 ? `${rows[0]!.gapText} to check` : `${withGaps} with gaps to check`}`
          : rows.every((r) => r.tone === "ok")
            ? `+${points} · all complete`
            : `+${points}`;
    const collapsedText = cancelled
      ? "Tracking cancelled"
      : `${s.batch ? `${n} ${n === 1 ? "object" : "objects"}` : rows[0]!.name} · +${total}${review > 0 ? ` · ${review} to review` : withGaps > 0 ? ` · ${withGaps === 1 && n === 1 ? "gap" : `${withGaps} with gaps`} to check` : ""}`;
    const tone: StopTone = cancelled
      ? "muted"
      : rows.some((r) => r.tone === "err")
        ? "err"
        : rows.some((r) => r.tone === "warn")
          ? "warn"
          : rows.every((r) => r.tone === "ok")
            ? "ok"
            : "info";

    return { id: s.id, rows, header, summaryText, collapsedText, tone, needsAttention: review > 0 || withGaps > 0 };
  });

  // A fresh result opens when something needs review, otherwise it stays a single line
  let collapsed = $state(false);
  let shownKey = "";
  $effect.pre(() => {
    const v = view;
    if (!v) return;
    const key = `${doc.session}:${v.id}`;
    if (key === shownKey) return;
    shownKey = key;
    collapsed = !v.needsAttention && v.rows.length > 1;
  });

  const listId = $derived(`tracking-results-${doc.session}`);
</script>

{#if view}
  <div
    class="results hud"
    role="region"
    aria-label="Tracking results"
    data-tutorial-target="tracking-results"
    style:top="{top}px"
    style:max-height={maxHeight !== null ? `${Math.max(64, maxHeight)}px` : undefined}
  >
    <div class="head">
      <button
        type="button"
        class="btn-ghost disclose"
        aria-expanded={!collapsed}
        aria-controls={listId}
        title={collapsed ? "Show each object" : "Collapse to one line"}
        onclick={() => (collapsed = !collapsed)}
      >
        <span class="chev" class:open={!collapsed}><Icons name="chevron-right" size={10} /></span>
        {#if collapsed}
          <span class="status {view.tone} line num">{view.collapsedText}</span>
        {:else}
          <span class="title">{view.header}</span>
        {/if}
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn close"
        aria-label="Dismiss tracking results"
        title="Dismiss"
        onclick={() => doc.dismissTrackingResult()}
      >
        <Icons name="close" size={10} />
      </button>
    </div>

    <!-- Announced once per result; collapsing doesn't change it -->
    <span class="sr-only" aria-live="polite">{view.header}: {view.summaryText}</span>
    {#if !collapsed}
      <p class="summary num" aria-hidden="true">{view.summaryText}</p>
    {/if}

    {#if !collapsed}
      <ul class="rows" id={listId}>
        {#each view.rows as row (row.track)}
          {@const current =
            row.reviewFrame !== null &&
            doc.activeTrackId === row.track &&
            doc.currentFrame === row.reviewFrame}
          <li class="row" class:current>
            <span class="dot" style:background={row.color} aria-hidden="true"></span>
            <span class="name" title={row.name}>{row.name}</span>
            {#if row.countText}
              <span
                class="count num"
                class:zero={row.accepted === 0}
                title={`${row.accepted} ${row.accepted === 1 ? "point" : "points"} added`}
              >
                {row.countText}
              </span>
            {/if}
            <span class="stop">
              <span class="status {row.tone} stop-title" title={row.detail}>{row.title}</span>
              {#if row.gapText}
                <span class="gap num" title={row.gapTitle}>· {row.gapText}</span>
              {/if}
              <span class="sr-only">. {row.detail}</span>
            </span>
            {#if row.reviewFrame !== null}
              <button
                type="button"
                class="btn review"
                aria-label={`Review ${row.name} at frame ${row.reviewFrame}`}
                title={`Go to frame ${row.reviewFrame} with ${row.name} active, so a click re-marks it`}
                onclick={() => doc.reviewTrackingStop(row.track, row.reviewFrame!)}
              >
                Review
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  /* Floats over the stage's top-left corner; only the panel takes pointer events */
  .results {
    position: absolute;
    left: 12px;
    z-index: 3;
    width: max-content;
    min-width: 200px;
    max-width: min(260px, calc(100% - 24px));
    display: flex;
    flex-direction: column;
    padding: 3px 3px 5px;
    border-radius: var(--radius-md);
    pointer-events: auto;
    overflow: hidden;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .disclose {
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    justify-content: flex-start;
    gap: 6px;
    padding: 0 6px 0 5px;
    border-radius: var(--radius-sm);
    color: var(--text-primary);
  }

  .chev {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .chev.open {
    transform: rotate(90deg);
  }

  .title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
    font-weight: 600;
  }

  .line {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-xs);
  }

  .close {
    width: 22px;
    min-width: 22px;
    height: 22px;
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .summary {
    margin: 0;
    padding: 0 8px 4px 23px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  /* --- Rows --------------------------------------------------------------- */
  .rows {
    list-style: none;
    margin: 0;
    padding: 4px 0 0;
    border-top: 1px solid var(--border);
    flex: 0 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* dot | name | +n
          status    Review */
  .row {
    display: grid;
    grid-template-columns: 8px minmax(0, 1fr) auto;
    grid-template-areas:
      "dot name count"
      ". stop review";
    align-items: center;
    column-gap: 7px;
    row-gap: 1px;
    padding: 4px 6px 5px 8px;
    border-radius: var(--radius-sm);
  }

  .row.current {
    background: var(--bg-active);
  }

  .dot {
    grid-area: dot;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .name {
    grid-area: name;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
  }

  .count {
    grid-area: count;
    justify-self: end;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
  }

  .count.zero {
    color: var(--text-muted);
  }

  .stop {
    grid-area: stop;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 4px;
  }

  .stop-title {
    min-width: 0;
    white-space: normal;
    line-height: 14px;
  }

  .gap {
    font-size: var(--text-xs);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .review {
    grid-area: review;
    justify-self: end;
    height: 20px;
    min-width: 0;
    padding: 0 8px;
    font-size: var(--text-xs);
    border-radius: var(--radius-xs);
  }

  @media (prefers-reduced-motion: no-preference) {
    .chev {
      transition: transform 120ms ease;
    }
  }
</style>
