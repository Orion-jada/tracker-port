<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { trackColor } from "../utils/palette";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
    onClose: () => void;
    /** Start editing this object with its mass field focused (seq re-triggers). */
    editRequest?: { trackId: number; seq: number } | null;
  }

  let { doc, onClose, editRequest = null }: Props = $props();

  let newName = $state("");
  let newMass = $state<string | number | null>("");
  let editingId = $state<number | null>(null);
  let editName = $state("");
  let editMass = $state<string | number | null>("");
  // Which field of the inline editor takes focus when it opens
  let editFocus = $state<"name" | "mass">("name");
  let editMassEl = $state<HTMLInputElement | null>(null);

  function parseOptionalMass(raw: string | number | null): { valid: boolean; value: number | null } {
    if (raw === null || raw === undefined) return { valid: true, value: null };
    const str = String(raw).trim();
    if (str === "") return { valid: true, value: null };
    const num = Number(str);
    if (!Number.isFinite(num) || num <= 0) return { valid: false, value: null };
    return { valid: true, value: num };
  }

  function startEdit(
    id: number,
    name: string,
    massKg: number | null,
    focus: "name" | "mass" = "name"
  ) {
    editFocus = focus;
    editingId = id;
    editName = name;
    editMass = massKg !== null ? String(massKg) : "";
    if (focus === "mass") {
      // The editor may already be open for this object, so focus explicitly
      void tick().then(() => {
        editMassEl?.focus();
        editMassEl?.select();
      });
    }
  }

  // Requests from outside ("tracker:open-objects" with editTrackId)
  let handledEditSeq = -1;
  $effect(() => {
    const req = editRequest;
    if (!req || req.seq === handledEditSeq) return;
    handledEditSeq = req.seq;
    untrack(() => {
      const track = doc.snapshot.tracks.find((t) => t.id === req.trackId);
      if (track) startEdit(track.id, track.name, track.mass_kg, "mass");
    });
  });

  let rootEl = $state<HTMLDivElement | null>(null);

  async function saveEdit(id: number) {
    const trimmed = editName.trim();
    if (!trimmed) return;
    const parsed = parseOptionalMass(editMass);
    if (!parsed.valid) return;
    const ok = await doc.updateTrack(id, trimmed, parsed.value);
    if (ok) void endEdit(id);
  }

  /** Leave edit mode and put focus back on that row's Edit button, not on <body>. */
  async function endEdit(id: number) {
    editingId = null;
    await tick();
    rootEl?.querySelector<HTMLElement>(`[data-edit-id="${id}"]`)?.focus();
  }

  async function handleAdd(e: SubmitEvent) {
    e.preventDefault();
    const fallback = `Object ${doc.snapshot.tracks.length + 1}`;
    const name = newName.trim() || fallback;
    const parsed = parseOptionalMass(newMass);
    if (!parsed.valid) return;
    const ok = await doc.addTrack(name, parsed.value);
    if (ok) {
      newName = "";
      newMass = "";
    }
  }

  // Escape cancels an inline edit first, then closes the panel.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return;
    // Focus inside another popover or menu: that layer closes first
    const host = (document.activeElement as Element | null)?.closest(".popover, .menu");
    if (host && host !== rootEl) return;
    e.preventDefault();
    if (editingId !== null) void endEdit(editingId);
    else onClose();
  }

  function focusOnMount(node: HTMLInputElement, enabled: boolean) {
    if (!enabled) return;
    node.focus();
    node.select();
  }

  function marksLabel(n: number): string {
    return `${n} ${n === 1 ? "mark" : "marks"}`;
  }

  const canDelete = $derived(doc.snapshot.tracks.length > 1);
</script>

<svelte:window onkeydown={onKeydown} />

<div class="popover track-popover" role="region" aria-label="Object Tracks" bind:this={rootEl}>
  <div class="head">
    <span class="popover-title">Objects</span>
    <button
      type="button"
      class="btn-ghost icon-btn head-close"
      aria-label="Close tracks panel"
      title="Close (Esc)"
      onclick={onClose}
    >
      <Icons name="close" size={11} />
    </button>
  </div>

  <div class="track-list" class:can-delete={canDelete}>
    {#each doc.snapshot.tracks as track (track.id)}
      {@const isActive = track.id === doc.activeTrackId}
      {@const color = trackColor(track.id, theme.resolvedDark)}
      <div class="track-row" class:active={isActive} class:editing={editingId === track.id}>
        {#if editingId === track.id}
          <form
            class="edit-form"
            onsubmit={(e) => {
              e.preventDefault();
              void saveEdit(track.id);
            }}
          >
            <span class="swatch" style="background: {color};"></span>
            <input
              type="text"
              bind:value={editName}
              placeholder="Track name"
              aria-label="Track name"
              class="name-input"
              use:focusOnMount={editFocus === "name"}
            />
            <input
              type="number"
              step="any"
              min="0.0001"
              bind:value={editMass}
              bind:this={editMassEl}
              placeholder="kg"
              aria-label="Mass in kilograms"
              class="mass-input"
            />
            <button type="submit" class="btn btn-primary sm">Save</button>
            <button type="button" class="btn-ghost sm" onclick={() => (editingId = null)}>Cancel</button>
          </form>
        {:else}
          <button
            type="button"
            class="track-select"
            aria-pressed={isActive}
            onclick={() => doc.setActiveTrack(track.id)}
          >
            <span class="check-slot">
              {#if isActive}<Icons name="check" size={12} />{/if}
            </span>
            <span class="swatch" style="background: {color};"></span>
            <span class="track-name">{track.name}</span>
            <span class="track-meta num">
              {marksLabel(track.marks.length)}{#if track.mass_kg !== null}<span class="meta-sep">{" · "}</span>{track.mass_kg} kg{/if}
            </span>
          </button>
          <button
            type="button"
            class="btn-ghost sm row-act"
            data-edit-id={track.id}
            onclick={() => startEdit(track.id, track.name, track.mass_kg)}
            title="Rename or set mass (kg)"
          >
            Edit
          </button>
          {#if track.marks.length > 0}
            <button
              type="button"
              class="btn-ghost sm row-act"
              onclick={() => void doc.clearTrackMarks(track.id)}
              title="Clear all marks in this track"
            >
              Clear
            </button>
          {:else}
            <!-- Reserves Clear's column so actions line up across rows -->
            <span class="btn-ghost sm row-act placeholder" aria-hidden="true">Clear</span>
          {/if}
          {#if canDelete}
            <button
              type="button"
              class="btn-ghost icon-btn sm-icon row-act danger-icon"
              aria-label={`Delete ${track.name}`}
              title="Delete track"
              onclick={() => void doc.deleteTrack(track.id)}
            >
              <Icons name="trash" size={13} />
            </button>
          {/if}
        {/if}
      </div>
    {/each}
  </div>

  <form class="add-form" onsubmit={handleAdd}>
    <input
      type="text"
      bind:value={newName}
      placeholder={`Object ${doc.snapshot.tracks.length + 1}`}
      aria-label="New track name"
      class="name-input"
    />
    <input
      type="number"
      step="any"
      min="0.0001"
      bind:value={newMass}
      placeholder="kg"
      aria-label="New track mass in kilograms (optional)"
      class="mass-input"
    />
    <button type="submit" class="btn add-btn">Add</button>
  </form>

  <p class="hint">
    Give each object a mass to see momentum, energy and system (center of mass) results.
  </p>
</div>

<style>
  .track-popover {
    top: calc(100% + 6px);
    left: 0;
    width: 336px;
    padding: 10px 12px 12px;
    gap: 8px;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 22px;
  }

  .head-close {
    width: 22px;
    min-width: 22px;
    height: 22px;
    margin-right: -5px;
    color: var(--text-muted);
  }

  /* --- Rows --------------------------------------------------------------- */
  .track-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: 222px;
    overflow-y: auto;
    margin: 0 -6px;
  }

  /* Fixed columns: object | Edit | Clear | delete, identical on every row */
  .track-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    column-gap: 0;
    height: 30px;
    flex-shrink: 0;
    padding: 0 4px 0 0;
    border-radius: var(--radius-sm);
  }

  .can-delete .track-row {
    grid-template-columns: minmax(0, 1fr) auto auto 22px;
  }

  /* Selection is the checkmark and weight; the fill means hover only */
  @media (hover: hover) {
    .track-row:hover:not(.editing) {
      background: var(--bg-hover);
    }
  }

  .track-row.editing {
    display: flex;
    background: transparent;
    padding: 0 4px 0 6px;
  }

  .track-select {
    min-width: 0;
    align-self: stretch;
    justify-content: flex-start;
    gap: 0;
    padding: 0 6px 0 6px;
    border: none;
    border-radius: var(--radius-sm);
  }

  /* The list scrolls, so keep the ring inside the row */
  .track-select:focus-visible {
    outline-offset: -2px;
  }

  .check-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    flex-shrink: 0;
    margin-right: 6px;
    color: var(--text-primary);
  }

  .swatch {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .track-select .swatch {
    margin-right: 8px;
  }

  .track-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-sm);
    font-weight: 400;
    color: var(--text-primary);
  }

  .active .track-name {
    font-weight: 600;
  }

  .track-meta {
    margin-left: auto;
    padding-left: 8px;
    flex-shrink: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  /* Row actions are always visible (quietly) so first-timers can find them */
  .row-act {
    opacity: 0.55;
  }

  .track-row:hover .row-act,
  .track-row:focus-within .row-act {
    opacity: 1;
  }

  .placeholder {
    visibility: hidden;
    display: inline-flex;
    align-items: center;
    border: 1px solid transparent;
  }

  .sm {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 7px;
    font-size: 11.5px;
    flex-shrink: 0;
  }

  .btn.sm {
    padding: 0 10px;
  }

  .sm-icon {
    width: 22px;
    min-width: 22px;
    height: 22px;
  }

  @media (hover: hover) {
    .danger-icon:hover {
      color: var(--status-err) !important;
    }
  }

  /* --- Forms -------------------------------------------------------------- */
  .edit-form,
  .add-form {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
  }

  .edit-form .swatch {
    margin-left: 18px;
    margin-right: 2px;
  }

  .edit-form input {
    height: var(--control-h-sm);
    padding: 0 6px;
  }

  .add-form {
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }

  .name-input {
    flex: 1;
    min-width: 0;
  }

  .mass-input {
    width: 60px;
    flex-shrink: 0;
  }

  .add-btn {
    flex-shrink: 0;
  }

  .hint {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.4;
    color: var(--text-secondary);
  }

  @media (prefers-reduced-motion: no-preference) {
    .row-act {
      transition: opacity 90ms ease;
    }
  }
</style>
