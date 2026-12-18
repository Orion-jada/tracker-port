<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { Track } from "../adapter/types";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import {
    MAX_BATCH_TRACKS,
    MINIMUM_RANGE,
    RADIUS_RANGE,
    SEARCH_RANGE,
    hasOverride,
    resolvedEnd,
    seedInfo,
    type SeedInfo,
    type TrackingOverride,
  } from "../tracking/batch";
  import { clipIncludes } from "../utils/format";
  import { trackColor } from "../utils/palette";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
    /** Close; `returnFocus` puts focus back on the control that opened it. */
    onClose: (returnFocus: boolean) => void;
    /** Open with this object's custom settings expanded. */
    initialCustomId?: number | null;
  }

  let { doc, onClose, initialCustomId = null }: Props = $props();

  let rootEl = $state<HTMLDivElement | null>(null);
  let listEl = $state<HTMLDivElement | null>(null);
  // Keeps the panel inside the window when the trigger sits near the right edge
  let shiftX = $state(0);
  // One object's custom settings are open at a time
  // svelte-ignore state_referenced_locally
  let customId = $state<number | null>(initialCustomId);

  const clip = $derived(doc.snapshot.clip);
  const frame = $derived(doc.currentFrame);
  const selected = $derived(doc.trackingSelectionIds);
  const atCap = $derived(selected.length >= MAX_BATCH_TRACKS);
  const sharedEnd = $derived(resolvedEnd(doc.trackingConfig, undefined, clip));

  interface Row {
    track: Track;
    color: string;
    info: SeedInfo;
    checked: boolean;
    custom: boolean;
  }

  const rows = $derived<Row[]>(
    doc.snapshot.tracks.map((track) => ({
      track,
      color: trackColor(track.id, theme.resolvedDark),
      info: seedInfo(track, frame, clip, doc.trackingEndFor(track.id)),
      checked: selected.includes(track.id),
      custom: hasOverride(doc.trackingOverrides[track.id]),
    }))
  );

  // "All" picks the active object first, then the others in list order, up to the cap
  const allIds = $derived.by(() => {
    const ids = doc.snapshot.tracks.map((t) => t.id);
    const ordered = [doc.activeTrackId, ...ids.filter((id) => id !== doc.activeTrackId)];
    return ordered.filter((id) => ids.includes(id)).slice(0, MAX_BATCH_TRACKS);
  });
  const allSelected = $derived(allIds.every((id) => selected.includes(id)));
  const onlyActive = $derived(selected.length === 1 && selected[0] === doc.activeTrackId);

  // Motion prediction hint, from the selected objects that can start here
  const prevStep = $derived(frame - clip.stride);
  const motionTip = $derived.by(() => {
    if (!clipIncludes(clip, frame) || prevStep < clip.start) return null;
    const ready = rows.filter((r) => r.checked && r.info.status === "ready");
    if (ready.length === 0) return null;
    const single = ready.filter((r) => !r.info.twoMarkStart);
    if (single.length === 0) {
      return ready.length === 1
        ? `Using two marks (frames ${prevStep} and ${frame}) to predict motion.`
        : "Using two marks per object to predict motion.";
    }
    const who =
      selected.length === 1 ? "it" : single.length === 1 ? single[0]!.track.name : "them";
    const one = single.length === 1;
    return `Fast ${one ? "object" : "objects"}? Mark ${who} on frame ${prevStep} too — two marks let tracking predict ${one ? "its" : "their"} motion.`;
  });

  function nameOf(id: number): string {
    return doc.snapshot.tracks.find((t) => t.id === id)?.name ?? `Object ${id}`;
  }

  function setChecked(id: number, checked: boolean, input: HTMLInputElement) {
    if (checked) {
      if (atCap) {
        input.checked = false;
        return;
      }
      doc.setTrackingSelected(id, true);
      return;
    }
    if (selected.length <= 1) {
      input.checked = true;
      return;
    }
    doc.setTrackingSelected(id, false);
    // One object left: the single-object workflow tracks the active object, so
    // make that one active (the selection then follows it as before)
    const left = doc.trackingSelectionIds;
    if (left.length === 1 && left[0] !== doc.activeTrackId) doc.setActiveTrack(left[0]!);
  }

  function selectAll() {
    doc.trackingSelection = [...allIds];
  }

  function selectOnlyActive() {
    doc.trackingSelection = [doc.activeTrackId];
  }

  /** Make the object active so the next click on the video marks it. */
  function markObject(id: number) {
    if (!selected.includes(id) && !atCap) doc.setTrackingSelected(id, true);
    doc.setActiveTrack(id);
    onClose(true);
  }

  function addObject() {
    onClose(true);
    // VideoStage opens the object list (with its Add field)
    window.dispatchEvent(new CustomEvent("tracker:open-objects"));
  }

  // --- Per-object settings ------------------------------------------------

  type Field = "radius" | "search" | "minimum" | "endFrame";

  function overrideOf(id: number): TrackingOverride | undefined {
    return doc.trackingOverrides[id];
  }

  function shown(v: number | null | undefined): string {
    return v === undefined || v === null ? "" : String(v);
  }

  function clampInt(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, Math.round(v)));
  }

  function patchFor(field: Field, value: number | undefined): TrackingOverride {
    switch (field) {
      case "radius":
        return { radius: value };
      case "search":
        return { search: value };
      case "minimum":
        return { minimum: value };
      case "endFrame":
        return { endFrame: value };
    }
  }

  /** Empty follows the shared value; anything else is clamped to the valid range. */
  function commit(id: number, field: Field, input: HTMLInputElement) {
    const raw = input.value.trim();
    if (raw === "") {
      doc.setTrackingOverride(id, patchFor(field, undefined));
      return;
    }
    const v = Number(raw);
    const current = overrideOf(id)?.[field];
    if (!Number.isFinite(v)) {
      input.value = shown(current);
      return;
    }
    let next: number;
    if (field === "radius") next = clampInt(v, RADIUS_RANGE.min, RADIUS_RANGE.max);
    else if (field === "search") next = clampInt(v, SEARCH_RANGE.min, SEARCH_RANGE.max);
    else if (field === "minimum") {
      next = Math.round(Math.max(MINIMUM_RANGE.min, Math.min(MINIMUM_RANGE.max, v)) * 100) / 100;
    } else {
      next = clampInt(v, Math.min(frame + 1, clip.end), clip.end);
    }
    doc.setTrackingOverride(id, patchFor(field, next));
    input.value = String(next);
  }

  function onFieldKeydown(e: KeyboardEvent) {
    // Enter commits (change fires) without leaving the field
    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
  }

  function toggleCustom(id: number) {
    customId = customId === id ? null : id;
  }

  // --- Layering: Escape, focus ------------------------------------------------

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return;
    // Focus inside another popover or menu: that layer closes first
    const host = (document.activeElement as Element | null)?.closest(".popover, .menu");
    if (host && host !== rootEl) return;
    e.preventDefault();
    if (customId !== null && rootEl?.contains(document.activeElement)) {
      // Escape folds the open settings first, keeping focus on its toggle
      const id = customId;
      customId = null;
      void tick().then(() => rootEl?.querySelector<HTMLElement>(`[data-custom-id="${id}"]`)?.focus());
      return;
    }
    onClose(true);
  }

  // Tabbing out of the panel closes it, like a menu
  function onFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (!next || !rootEl) return;
    if (rootEl.contains(next)) return;
    const anchor = rootEl.parentElement;
    if (anchor?.contains(next)) return;
    onClose(false);
  }

  onMount(() => {
    if (rootEl) {
      const r = rootEl.getBoundingClientRect();
      const overflow = r.right - (window.innerWidth - 8);
      if (overflow > 0) shiftX = -Math.min(overflow, Math.max(0, r.left - 8));
    }
    // Start on the first selected object's checkbox
    const first =
      listEl?.querySelector<HTMLInputElement>('input[type="checkbox"]:checked') ??
      listEl?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    first?.focus();
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div
  class="popover objects-popover"
  role="dialog"
  aria-label="Track together"
  bind:this={rootEl}
  style:transform={shiftX ? `translateX(${shiftX}px)` : undefined}
  onfocusout={onFocusOut}
>
  <div class="head">
    <span class="popover-title">Track together</span>
    <div class="quick" role="group" aria-label="Quick selection">
      <button
        type="button"
        class="btn-ghost xs"
        disabled={allSelected}
        title={doc.snapshot.tracks.length > MAX_BATCH_TRACKS
          ? `Select the first ${MAX_BATCH_TRACKS} objects`
          : "Select every object"}
        onclick={selectAll}
      >
        All
      </button>
      <button
        type="button"
        class="btn-ghost xs"
        disabled={onlyActive}
        title={`Track only ${nameOf(doc.activeTrackId)}`}
        onclick={selectOnlyActive}
      >
        Only active
      </button>
    </div>
  </div>

  <div class="list" bind:this={listEl}>
    {#each rows as row (row.track.id)}
      {@const id = row.track.id}
      {@const name = row.track.name}
      {@const open = customId === id}
      {@const locked = (!row.checked && atCap) || (row.checked && selected.length <= 1)}
      <div class="row" class:open class:checked={row.checked}>
        <label
          class="pick"
          title={!row.checked && atCap
            ? `Up to ${MAX_BATCH_TRACKS} objects per run`
            : row.checked && selected.length <= 1
              ? "At least one object is tracked"
              : name}
        >
          <input
            type="checkbox"
            checked={row.checked}
            disabled={locked}
            onchange={(e) => setChecked(id, e.currentTarget.checked, e.currentTarget)}
          />
          <span class="swatch" style:background={row.color}></span>
          <span class="name" class:active={id === doc.activeTrackId}>{name}</span>
          {#if row.custom}
            <span class="tag" title="Uses its own tracking settings">custom</span>
          {/if}
        </label>

        <span class="state">
          {#if row.info.status === "ready"}
            <span
              class="status ok"
              title={row.info.twoMarkStart
                ? `Starts from its marks on frames ${prevStep} and ${frame}`
                : `Starts from its mark on frame ${frame}`}
            >
              Ready
            </span>
          {:else if row.info.status === "needs-mark"}
            <span class="status warn" title={`No mark on frame ${frame} yet`}>Needs a mark here</span>
            <button
              type="button"
              class="btn mark-btn"
              disabled={!row.checked && atCap}
              aria-label={`Mark ${name}`}
              title={`Make ${name} the active object, then click it on the video`}
              onclick={() => markObject(id)}
            >
              Mark
            </button>
          {:else if !clipIncludes(clip, frame)}
            <span class="status muted" title={`Frame ${frame} is not part of the clip`}>Outside the clip</span>
          {:else}
            <span
              class="status muted"
              title={`Its end frame (${doc.trackingEndFor(id)}) leaves nothing to track after frame ${frame}`}
            >
              No room before end
            </span>
          {/if}
        </span>

        <button
          type="button"
          class="btn-ghost icon-btn custom-btn"
          class:has-custom={row.custom}
          data-custom-id={id}
          aria-expanded={open}
          aria-controls={`track-custom-${id}`}
          aria-label={`Custom settings for ${name}`}
          title="Custom…"
          onclick={() => toggleCustom(id)}
        >
          <Icons name="sliders" size={13} />
        </button>

        {#if open}
          {@const ov = overrideOf(id)}
          <div class="custom" id={`track-custom-${id}`} role="group" aria-label={`Settings for ${name}`}>
            <label class="cfield" title={`Template half-width in pixels (${RADIUS_RANGE.min}–${RADIUS_RANGE.max})`}>
              <span>Template</span>
              <input
                type="number"
                min={RADIUS_RANGE.min}
                max={RADIUS_RANGE.max}
                step="1"
                value={shown(ov?.radius)}
                placeholder={String(doc.trackingConfig.radius)}
                onchange={(e) => commit(id, "radius", e.currentTarget)}
                onkeydown={onFieldKeydown}
              />
              <span class="unit">px</span>
            </label>
            <label class="cfield" title={`Search half-width per axis in pixels (${SEARCH_RANGE.min}–${SEARCH_RANGE.max})`}>
              <span>Search</span>
              <input
                type="number"
                min={SEARCH_RANGE.min}
                max={SEARCH_RANGE.max}
                step="1"
                value={shown(ov?.search)}
                placeholder={String(doc.trackingConfig.search)}
                onchange={(e) => commit(id, "search", e.currentTarget)}
                onkeydown={onFieldKeydown}
              />
              <span class="unit">px</span>
            </label>
            <label class="cfield" title="Minimum match confidence score (0.01–1.00)">
              <span>Min match</span>
              <input
                type="number"
                min={MINIMUM_RANGE.min}
                max={MINIMUM_RANGE.max}
                step="0.05"
                value={shown(ov?.minimum)}
                placeholder={String(doc.trackingConfig.minimum)}
                onchange={(e) => commit(id, "minimum", e.currentTarget)}
                onkeydown={onFieldKeydown}
              />
            </label>
            <label class="cfield" title="Last frame to track for this object (inclusive)">
              <span>Through</span>
              <input
                type="number"
                min={Math.min(frame + 1, clip.end)}
                max={clip.end}
                value={shown(ov?.endFrame)}
                placeholder={String(sharedEnd)}
                onchange={(e) => commit(id, "endFrame", e.currentTarget)}
                onkeydown={onFieldKeydown}
              />
            </label>
            <div class="custom-foot">
              <span class="custom-note">Empty fields use the shared value.</span>
              <button
                type="button"
                class="btn-ghost xs"
                disabled={!row.custom}
                onclick={() => doc.setTrackingOverride(id, null)}
              >
                Use shared
              </button>
            </div>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  {#if atCap && doc.snapshot.tracks.length > MAX_BATCH_TRACKS}
    <p class="note">Up to {MAX_BATCH_TRACKS} objects per run.</p>
  {/if}

  {#if doc.snapshot.tracks.length === 1}
    <div class="note add-row">
      <span>Add objects to track several at once.</span>
      <button type="button" class="btn-ghost xs" onclick={addObject}>Add object…</button>
    </div>
  {/if}

  <div class="foot">
    {#if motionTip}
      <p class="tip">{motionTip}</p>
    {/if}
    <p class="hint">
      {selected.length > 1 ? "All objects start" : "Tracking starts"} from frame {frame}.
      <kbd>⌘Z</kbd> undoes the whole run.
    </p>
  </div>
</div>

<style>
  .objects-popover {
    top: calc(100% + 6px);
    left: 0;
    width: 324px;
    max-width: calc(100vw - 16px);
    padding: 10px 12px 11px;
    gap: 8px;
    cursor: default;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 22px;
  }

  .quick {
    display: inline-flex;
    gap: 2px;
    margin-right: -5px;
  }

  .xs {
    height: 20px;
    min-width: 0;
    padding: 0 6px;
    font-size: var(--text-xs);
    border-radius: var(--radius-xs);
    flex-shrink: 0;
  }

  .xs:disabled {
    color: var(--text-muted);
    opacity: 0.6;
  }

  /* --- Rows --------------------------------------------------------------- */
  .list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: min(300px, 52vh);
    overflow-y: auto;
    margin: 0 -6px;
    overscroll-behavior: contain;
  }

  /* object | status (+ Mark) | Custom… */
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 24px;
    align-items: center;
    column-gap: 6px;
    min-height: 28px;
    flex-shrink: 0;
    padding: 0 2px 0 6px;
    border-radius: var(--radius-sm);
  }

  @media (hover: hover) {
    .row:hover {
      background: var(--bg-hover);
    }
  }

  .row.open {
    background: var(--bg-hover);
    padding-bottom: 8px;
  }

  .pick {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    height: 28px;
    font-size: var(--text-sm);
    color: var(--text-primary);
  }

  .pick input {
    flex-shrink: 0;
  }

  .pick input:disabled + .swatch {
    opacity: 0.55;
  }

  .swatch {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row:not(.checked) .name {
    color: var(--text-secondary);
  }

  .name.active {
    font-weight: 600;
  }

  .tag {
    flex-shrink: 0;
    padding: 0 4px;
    height: 14px;
    line-height: 13px;
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    border: 1px solid var(--border-strong);
    border-radius: 3px;
  }

  .state {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .mark-btn {
    height: 20px;
    min-width: 0;
    padding: 0 7px;
    font-size: var(--text-xs);
    border-radius: var(--radius-xs);
  }

  .custom-btn {
    width: 24px;
    min-width: 24px;
    height: 22px;
    color: var(--text-muted);
  }

  .custom-btn.has-custom {
    color: var(--text-primary);
  }

  .custom-btn:focus-visible,
  .pick input:focus-visible {
    outline-offset: 1px;
  }

  /* --- Per-object settings -------------------------------------------------- */
  .custom {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 12px;
    padding: 4px 4px 0 20px;
  }

  .cfield {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .cfield > span:first-child {
    flex: 1 1 auto;
    min-width: 0;
  }

  .cfield input {
    width: 48px;
    height: var(--control-h-sm);
    padding: 0 5px;
    font-size: var(--text-sm);
  }

  .cfield input::placeholder {
    color: var(--text-muted);
  }

  .unit {
    margin-left: -1px;
    color: var(--text-muted);
  }

  .custom-foot {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .custom-note {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .custom-foot .xs {
    margin-right: -4px;
  }

  /* --- Footer ------------------------------------------------------------- */
  .note {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .add-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .add-row .xs {
    margin-right: -5px;
  }

  .foot {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }

  .tip,
  .hint {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.4;
    text-wrap: pretty;
  }

  .tip {
    color: var(--text-secondary);
  }

  .hint {
    color: var(--text-muted);
  }

  .hint kbd {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
</style>
