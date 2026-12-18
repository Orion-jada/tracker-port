<script lang="ts">
  /** Which measurements to compare, and which model: the top of the Compare inspector. */
  import { COMPARE_MODELS, type CompareDoc } from "../../compare/compareDoc.svelte";
  import { catalogEntry, viewFor } from "../../sim/models";
  import type { ModelType } from "../../sim/types";
  import { theme } from "../../state/theme.svelte";
  import { trackColor } from "../../utils/palette";
  import Disclosure from "../sim/Disclosure.svelte";
  import MathSym from "../sim/MathSym.svelte";
  import Icons from "../Icons.svelte";

  interface Props {
    cmp: CompareDoc;
  }
  let { cmp }: Props = $props();

  let dataOpen = $state(true);
  let modelOpen = $state(true);

  const lab = $derived(cmp.lab);
  const tracks = $derived(lab.snapshot.tracks);
  const markedTracks = $derived(tracks.filter((t) => t.marks.length > 0));
  const trackValue = $derived(cmp.trackIds.length > 1 ? "com" : String(cmp.trackIds[0] ?? ""));
  const range = $derived(cmp.range);
  const frames = $derived(cmp.markedFrames);
  const inRange = $derived(range ? frames.filter((f) => f >= range.first && f <= range.last).length : 0);
  const type = $derived(cmp.model.config.model.type);
  const bodies = $derived(cmp.model.bodies);

  function timeOf(frame: number): string {
    const s = cmp.sampleAtFrame(frame);
    if (s) return `${s.t_s.toFixed(3)} s`;
    return "";
  }

  function chooseTrack(v: string) {
    if (v === "com") cmp.setTracks(markedTracks.map((t) => t.id));
    else cmp.setTracks([Number(v)]);
  }

  function chooseModel(v: string) {
    const t = v as ModelType;
    if (t === type) return;
    void cmp.derive(t);
  }

  const derivable = $derived(catalogEntry(type)?.supports_ic_derivation !== false);

  function frameInput(which: "first" | "last", e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const v = Math.round(Number(el.value));
    if (!range || !Number.isFinite(v)) {
      el.value = String(range?.[which] ?? "");
      return;
    }
    if (which === "first") cmp.setRange(v, range.last);
    else cmp.setRange(range.first, v);
  }
</script>

<Disclosure title="Measured data" bind:open={() => dataOpen, (v) => (dataOpen = v)}>
  <div class="row">
    <span class="label">Object</span>
    <select aria-label="Measured object" value={trackValue} onchange={(e) => chooseTrack((e.currentTarget as HTMLSelectElement).value)}>
      {#each tracks as t (t.id)}
        <option value={String(t.id)} disabled={t.marks.length < 3}>{t.name}{t.marks.length < 3 ? " (too few marks)" : ""}</option>
      {/each}
      {#if markedTracks.length > 1}
        <option value="com">All objects (center of mass)</option>
      {/if}
    </select>
    {#if cmp.trackIds.length === 1}
      <span class="swatch" style={`background: ${(void theme.revision, trackColor(cmp.trackIds[0]!, theme.resolvedDark))}`} aria-hidden="true"></span>
    {/if}
  </div>
  <div class="row">
    <span class="label">Frames</span>
    <div class="range">
      <input class="num" type="number" aria-label="First frame" value={range?.first ?? ""} onchange={(e) => frameInput("first", e)} />
      <span class="dash">–</span>
      <input class="num" type="number" aria-label="Last frame" value={range?.last ?? ""} onchange={(e) => frameInput("last", e)} />
      <button type="button" class="btn-ghost text-btn" disabled={!cmp.manualRange} onclick={() => cmp.resetRange()} title="Use every marked frame">All</button>
    </div>
  </div>
  <p class="meta">
    {inRange} measured {inRange === 1 ? "position" : "positions"}{#if range && cmp.comparison}, <MathSym sym={{ base: "t" }} /> {timeOf(range.first)} to {timeOf(range.last)}{/if}
  </p>
  <p class="meta muted">Times are the video's physical frame times, slow motion included. Marks are edited in Video Analysis.</p>
</Disclosure>

<Disclosure title="Model" bind:open={() => modelOpen, (v) => (modelOpen = v)}>
  <div class="row">
    <span class="label">Model</span>
    <select aria-label="Model" value={type} onchange={(e) => chooseModel((e.currentTarget as HTMLSelectElement).value)}>
      {#each COMPARE_MODELS as m (m)}
        <option value={m}>{viewFor(m).title}</option>
      {/each}
    </select>
  </div>
  {#if bodies.length > 1 && cmp.trackIds.length === 1}
    <div class="row">
      <span class="label">Compare with</span>
      <select aria-label="Simulated object compared with the measurements" value={cmp.bodyId} onchange={(e) => cmp.setBody((e.currentTarget as HTMLSelectElement).value)}>
        {#each bodies as b (b.id)}
          <option value={b.id}>{b.name}</option>
        {/each}
        <option value="com">Center of mass</option>
      </select>
    </div>
  {/if}
  <div class="fit">
    <button type="button" class="btn" disabled={!derivable || cmp.status === "deriving"} onclick={() => cmp.derive(type)}>
      <Icons name="spark" size={13} />
      {cmp.derived ? "Refit to data" : "Fit to data"}
    </button>
    <span class="fit-note">
      {#if !derivable}
        Set this model's values by hand.
      {:else}
        Starting values from measured positions.
      {/if}
    </span>
  </div>
  {#if cmp.derived}
    {@const used = cmp.derived.source_frames_used}
    <ul class="notes">
      <li>{#if used.length > 12}From {used.length} marked frames ({used[0]}–{used.at(-1)}).{:else}From frames {used.join(", ")}.{/if}</li>
      {#each cmp.derived.notes as n, i (i)}
        <li>{n}</li>
      {/each}
    </ul>
  {/if}
</Disclosure>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 0 12px;
  }
  .label {
    width: 84px;
    flex-shrink: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  select {
    flex: 1;
    min-width: 0;
    height: var(--control-h);
    font-size: var(--text-xs);
  }
  .swatch {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .range {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .range input {
    width: 58px;
    height: var(--control-h);
    text-align: right;
    font-size: var(--text-xs);
  }
  .dash {
    color: var(--text-muted);
  }
  .text-btn {
    height: 22px;
    padding: 0 8px;
    font-size: var(--text-xs);
    margin-left: auto;
  }
  .meta {
    margin: 2px 12px 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .meta.muted {
    margin-top: 4px;
    margin-bottom: 6px;
    color: var(--text-muted);
    font-size: var(--text-2xs);
    line-height: 1.4;
  }
  .fit {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px 4px;
  }
  .fit .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .fit-note {
    font-size: var(--text-2xs);
    color: var(--text-muted);
    line-height: 1.35;
  }
  .notes {
    margin: 4px 12px 8px;
    padding-left: 14px;
    font-size: var(--text-2xs);
    line-height: 1.45;
    color: var(--text-secondary);
  }
</style>
