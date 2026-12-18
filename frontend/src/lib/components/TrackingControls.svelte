<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { hasOverride, resolvedSettings, seedInfo } from "../tracking/batch";
  import { trackColor } from "../utils/palette";
  import TrackingObjectsPopover from "./TrackingObjectsPopover.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  // Objects chosen for the run (the active object unless the student picks more)
  const selection = $derived(doc.trackingSelectionIds);
  const multi = $derived(selection.length > 1);
  const targets = $derived(doc.trackingTargets);

  const nameOf = (id: number) =>
    doc.snapshot.tracks.find((t) => t.id === id)?.name ?? `Object ${id}`;
  const colorOf = (id: number) => trackColor(id, theme.resolvedDark);

  // A selected object with a mark here shows the run settings (as before for one object)
  const anyMarked = $derived(
    selection.some((id) =>
      doc.snapshot.tracks.find((t) => t.id === id)?.marks.some((m) => m.frame === doc.currentFrame)
    )
  );
  const effectiveEnd = $derived(
    doc.trackingConfig.endFrame !== null
      ? Math.min(doc.snapshot.clip.end, doc.trackingConfig.endFrame)
      : doc.snapshot.clip.end
  );
  const canRun = $derived(doc.canMarkCurrentFrame && targets.length > 0 && !doc.trackingActive);

  // Count on the run button: who will actually be tracked (none ready → plain, disabled "Track")
  const runCount = $derived(targets.length);

  // Selected objects that cannot start here, for the "2 of 3 ready" note
  const notReady = $derived.by(() => {
    if (!multi) return [];
    return selection
      .filter((id) => !targets.includes(id))
      .map((id) => {
        const track = doc.snapshot.tracks.find((t) => t.id === id);
        const status = seedInfo(track, doc.currentFrame, doc.snapshot.clip, doc.trackingEndFor(id)).status;
        return { id, status };
      });
  });
  // After "Mark" in the Objects list: the next click on the video marks this object
  const activeNeedsMark = $derived(
    notReady.some((r) => r.id === doc.activeTrackId && r.status === "needs-mark")
  );

  const readyTitle = $derived.by(() => {
    const needs = notReady.filter((r) => r.status === "needs-mark").map((r) => nameOf(r.id));
    const noRoom = notReady.filter((r) => r.status === "no-room").map((r) => nameOf(r.id));
    const parts: string[] = [];
    if (needs.length) parts.push(`Needs a mark on frame ${doc.currentFrame}: ${needs.join(", ")}`);
    if (noRoom.length) parts.push(`No frames left to track: ${noRoom.join(", ")}`);
    parts.push(
      targets.length === 0
        ? "Click to choose and mark objects."
        : `${targets.length === 1 ? "Only the ready object is" : `The ${targets.length} ready objects are`} tracked. Click to mark the rest.`
    );
    return parts.join("\n");
  });

  // Nothing ready only because no selected object has room left before its end frame
  const allNoRoom = $derived(
    selection.length > 0 &&
      selection.every(
        (id) =>
          seedInfo(
            doc.snapshot.tracks.find((t) => t.id === id),
            doc.currentFrame,
            doc.snapshot.clip,
            doc.trackingEndFor(id)
          ).status === "no-room"
      )
  );

  const runTitle = $derived(
    targets.length === 0
      ? !doc.currentFrameInClip
        ? "This frame is outside the selected clip or stride"
        : allNoRoom
        ? "No frames left to track before the end frame"
        : `Mark the object on frame ${doc.currentFrame} to start`
      : targets.length > 1
      ? `Follow ${targets.length} objects from frame ${doc.currentFrame} in one pass (one undo step)`
      : targets.length === 1 && multi
        ? `Follow ${nameOf(targets[0]!)} from this frame forward`
        : "Follow the object from this frame forward"
  );

  const objectsTitle = $derived(
    multi
      ? `Tracking together: ${selection.map(nameOf).join(", ")}`
      : `Tracking ${nameOf(selection[0] ?? doc.activeTrackId)}. Choose more objects to track together.`
  );

  const runningIds = $derived(doc.trackingRunIds);

  // One object with its own settings (from the Objects list): those replace the fields here
  const soloId = $derived(multi ? null : (selection[0] ?? null));
  const soloCustom = $derived(soloId !== null && hasOverride(doc.trackingOverrides[soloId]));
  const customTitle = $derived.by(() => {
    if (soloId === null || !soloCustom) return "";
    const o = doc.trackingOverrides[soloId]!;
    const r = resolvedSettings(doc.trackingConfig, o, doc.snapshot.clip);
    const parts: string[] = [];
    if (o.radius !== undefined) parts.push(`Template ${r.radius} px`);
    if (o.search !== undefined) parts.push(`Search ${r.search} px`);
    if (o.minimum !== undefined) parts.push(`Min match ${r.minimum.toFixed(2)}`);
    if (o.endFrame !== undefined) parts.push(`Through frame ${r.end}`);
    return `${nameOf(soloId)} uses its own settings: ${parts.join(", ")}. They replace these fields on its run.\nClick to review them, or choose Use shared.`;
  });

  // --- Objects popover -------------------------------------------------------
  let objectsOpen = $state(false);
  let objWrapEl = $state<HTMLDivElement | null>(null);
  let objBtnEl = $state<HTMLButtonElement | null>(null);
  let readyBtnEl = $state<HTMLButtonElement | null>(null);
  // Where focus returns when the popover closes (the button that opened it)
  let returnFocusEl: HTMLElement | null = null;

  // Object whose custom settings the popover opens with (from the "Custom settings" marker)
  let openCustomId = $state<number | null>(null);

  function toggleObjects(invoker: HTMLElement | null, customFor: number | null = null) {
    if (objectsOpen) {
      objectsOpen = false;
      return;
    }
    returnFocusEl = invoker;
    openCustomId = customFor;
    objectsOpen = true;
  }

  function closeObjects(returnFocus: boolean) {
    objectsOpen = false;
    if (!returnFocus) return;
    const el = returnFocusEl?.isConnected ? returnFocusEl : objBtnEl;
    void tick().then(() => el?.focus());
  }

  // A run replaces the fields, so the popover can't stay open
  $effect(() => {
    if (doc.trackingActive) objectsOpen = false;
  });

  // --- Focus across the running state ---------------------------------------
  // Track → Stop → Track: keyboard focus moves to whichever control replaced the
  // one that had it, instead of falling back to <body>.
  let hudEl = $state<HTMLDivElement | null>(null);
  let stopBtnEl = $state<HTMLButtonElement | null>(null);
  let runBtnEl = $state<HTMLButtonElement | null>(null);
  let focusWasInHud = false;

  $effect.pre(() => {
    void doc.trackingActive;
    const el = untrack(() => hudEl);
    focusWasInHud = !!el && el.contains(document.activeElement);
  });

  $effect(() => {
    const active = doc.trackingActive;
    if (!focusWasInHud) return;
    focusWasInHud = false;
    // After the swapped controls are bound
    void tick().then(() => {
      if (doc.trackingActive !== active) return;
      const target = active ? stopBtnEl : runBtnEl && !runBtnEl.disabled ? runBtnEl : objBtnEl;
      target?.focus();
    });
  });
</script>

{#snippet linkIcon()}
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M6.6 9.4l2.8-2.8" />
    <path d="M7.4 4.8l1.1-1.1a2.7 2.7 0 0 1 3.8 3.8l-1.1 1.1" />
    <path d="M8.6 11.2l-1.1 1.1a2.7 2.7 0 0 1-3.8-3.8l1.1-1.1" />
  </svg>
{/snippet}

{#snippet dots(ids: readonly number[])}
  <span class="dots" aria-hidden="true">
    {#each ids.slice(0, 3) as id (id)}
      <span class="dot" style:background={colorOf(id)}></span>
    {/each}
  </span>
{/snippet}

<svelte:window
  onpointerdown={(e) => {
    if (!objectsOpen) return;
    const t = e.target as Node | null;
    if (t && (objWrapEl?.contains(t) || readyBtnEl?.contains(t))) return;
    objectsOpen = false;
  }}
/>

<!-- Labels carry the accessible names: what is visible at this width is what
     is announced (hidden variants use display:none); details go in title. -->
<div class="track-hud" bind:this={hudEl}>
  {#if !doc.snapshot.linked && doc.isExample}
    <span class="note">The example has no video to track</span>
    <button
      type="button"
      class="btn-ghost sm act"
      onclick={() => void doc.relinkVideo()}
      title="Link a video file to run assisted tracking"
    >
      {@render linkIcon()}<span>Link video…</span>
    </button>
  {:else if !doc.snapshot.linked}
    <span class="status warn" title="Assisted tracking needs the original video">Video offline</span>
    <button
      type="button"
      class="btn-ghost sm act"
      onclick={() => void doc.relinkVideo()}
      title="Relink the original video file to run assisted tracking"
    >
      {@render linkIcon()}<span>Relink…</span>
    </button>
  {:else if doc.trackingActive}
    <!-- No progress numbers exist for a native run: an indeterminate activity cue only -->
    <span class="running" role="status">
      {@render dots(runningIds)}
      <span class="running-text">
        {#if runningIds.length > 1}
          Tracking {runningIds.length}<span class="l-long">{" objects"}</span>…
        {:else}
          Tracking…
        {/if}
      </span>
      <span class="activity" aria-hidden="true"><span class="activity-bar"></span></span>
    </span>
    <button
      type="button"
      class="btn btn-danger sm run"
      bind:this={stopBtnEl}
      title="Stop tracking (Esc). No points are added."
      onclick={() => doc.cancelAutoTrack()}
    >
      Stop
    </button>
  {:else}
    <div class="obj-wrap" bind:this={objWrapEl}>
      <button
        type="button"
        class="btn-ghost sm obj-btn"
        class:multi
        bind:this={objBtnEl}
        aria-haspopup="dialog"
        aria-expanded={objectsOpen}
        aria-label={`${selection.length} ${selection.length === 1 ? "object" : "objects"} to track`}
        data-tutorial-target="tracking-objects"
        title={objectsTitle}
        onclick={(e) => toggleObjects(e.currentTarget)}
      >
        {@render dots(selection)}
        {#if multi}
          <span class="obj-label num">{selection.length}<span class="l-long">{" objects"}</span></span>
        {:else}
          <span class="obj-label l-xl">1 object</span>
        {/if}
        <svg class="chev" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M2.5 3.75 5 6.25l2.5-2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      {#if objectsOpen}
        <TrackingObjectsPopover {doc} onClose={closeObjects} initialCustomId={openCustomId} />
      {/if}
    </div>

    {#if !anyMarked}
      <span
        class="prompt"
        title={multi
          ? "Open Objects and use Mark for each object, then click it on the video"
          : "Click the object, or place a mark with the Mark tool"}
      >
        {#if multi}
          Mark the selected objects on frame {doc.currentFrame}
        {:else}
          Click the object on frame {doc.currentFrame} to start
        {/if}
      </span>
    {:else}
      <label class="field" title="Last frame to track (inclusive)">
        <span class="l-long">Through<span class="l-xl">{" frame"}</span></span><span class="l-short">To</span>
        <input
          type="number"
          min={doc.currentFrame + 1}
          max={doc.snapshot.clip.end}
          value={effectiveEnd}
          title="Last frame to track (inclusive)"
          onchange={(e) => {
            const val = Number(e.currentTarget.value);
            if (Number.isFinite(val)) {
              doc.trackingConfig = {
                ...doc.trackingConfig,
                endFrame: Math.max(doc.currentFrame + 1, Math.min(doc.snapshot.clip.end, Math.round(val))),
              };
            }
          }}
        />
      </label>

      <label class="field" title="Template half-width in pixels (2–48)">
        <span class="l-long">Template</span><span class="l-short">Tpl</span>
        <input
          type="number"
          min="2"
          max="48"
          value={doc.trackingConfig.radius}
          title="Template half-width in pixels (2–48)"
          oninput={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && v >= 2 && v <= 48) {
              doc.trackingConfig = { ...doc.trackingConfig, radius: Math.round(v) };
            }
          }}
        />
        <span class="unit">px</span>
      </label>

      <label class="field" title="Search half-width per axis in pixels (2–128)">
        <span>Search</span>
        <input
          type="number"
          min="2"
          max="128"
          value={doc.trackingConfig.search}
          title="Search half-width per axis in pixels (2–128)"
          oninput={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && v >= 2 && v <= 128) {
              doc.trackingConfig = { ...doc.trackingConfig, search: Math.round(v) };
            }
          }}
        />
        <span class="unit">px</span>
      </label>

      <label class="field" title="Minimum match confidence score (0.01–1.00)">
        <span>Min<span class="l-long">{" match"}</span></span>
        <input
          type="number"
          min="0.05"
          max="0.99"
          step="0.05"
          value={doc.trackingConfig.minimum}
          title="Minimum match confidence score (0.01–1.00)"
          oninput={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && v >= 0.01 && v <= 1) {
              doc.trackingConfig = { ...doc.trackingConfig, minimum: v };
            }
          }}
        />
      </label>

      <span class="run-group">
        {#if activeNeedsMark}
          <span class="next" title={`The next click on the video marks ${nameOf(doc.activeTrackId)} on frame ${doc.currentFrame}`}>
            <span class="dot" style:background={colorOf(doc.activeTrackId)}></span>
            <span>Click {nameOf(doc.activeTrackId)}<span class="l-long">{" on the video"}</span></span>
          </span>
        {/if}
        {#if soloCustom && soloId !== null}
          <button
            type="button"
            class="btn-ghost sm custom-note"
            title={customTitle}
            aria-haspopup="dialog"
            aria-expanded={objectsOpen}
            onclick={(e) => toggleObjects(e.currentTarget, soloId)}
          >
            Custom<span class="l-long">{" settings"}</span>
          </button>
        {/if}
        {#if notReady.length > 0}
          <button
            type="button"
            class="btn-ghost sm ready-note num"
            class:none={targets.length === 0}
            bind:this={readyBtnEl}
            aria-haspopup="dialog"
            aria-expanded={objectsOpen}
            title={readyTitle}
            onclick={(e) => toggleObjects(e.currentTarget)}
          >
            {targets.length} of {selection.length}<span class="l-long">{" ready"}</span>
          </button>
        {/if}
        <button
          type="button"
          class="btn btn-primary sm run"
          bind:this={runBtnEl}
          disabled={!canRun}
          title={runTitle}
          onclick={() => void doc.runTracking()}
        >
          {#if runCount > 1}
            <span>Track {runCount}<span class="l-long">{" objects"}</span></span>
          {:else}
            <span>Track<span class="l-long">{" forward"}</span></span>
          {/if}
        </button>
      </span>
    {/if}
  {/if}
</div>

<style>
  /* Shrinks and wraps with the stage bar's tool area rather than overflowing */
  .track-hud {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 12px;
    row-gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
  }

  /* Labels share the input's vertical centre so baselines line up */
  .field {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    height: var(--control-h-sm);
    font-size: var(--text-sm);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .field input {
    width: 46px;
    height: var(--control-h-sm);
    padding: 0 6px;
    font-size: var(--text-sm);
  }

  .unit {
    margin-left: -1px;
    color: var(--text-muted);
  }

  .l-short {
    display: none;
  }

  .note {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .prompt {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--text-primary);
    white-space: nowrap;
  }

  .sm {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 7px;
    font-size: var(--text-sm);
    flex-shrink: 0;
  }

  .act {
    gap: 5px;
    padding: 0 8px 0 6px;
    margin: 0 -3px;
  }

  .act svg {
    flex-shrink: 0;
  }

  .btn.sm {
    padding: 0 10px;
  }

  .status {
    flex-shrink: 0;
  }

  /* --- Objects to track ----------------------------------------------------- */
  .obj-wrap {
    position: relative;
    flex-shrink: 0;
    display: inline-flex;
  }

  .obj-btn {
    gap: 6px;
    padding: 0 5px 0 7px;
    margin-left: -4px;
  }

  .obj-label {
    font-size: var(--text-sm);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .obj-btn.multi .obj-label,
  .obj-btn[aria-expanded="true"] .obj-label {
    color: var(--text-primary);
  }

  /* Up to three overlapping color dots: the objects in the run */
  .dots {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .dot {
    width: 8px;
    height: 8px;
    flex-shrink: 0;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--bg-chrome);
  }

  .dot + .dot {
    margin-left: -2px;
  }

  .chev {
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .run-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .next {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 180px;
    font-size: var(--text-sm);
    color: var(--text-primary);
    white-space: nowrap;
  }

  .next > span:last-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ready-note {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--status-warn);
    padding: 0 6px;
  }

  .ready-note.none {
    color: var(--text-muted);
  }

  .custom-note {
    gap: 5px;
    padding: 0 6px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--accent);
  }

  /* --- Running ---------------------------------------------------------------- */
  .running {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    height: var(--control-h-sm);
    font-size: var(--text-sm);
    color: var(--text-primary);
    white-space: nowrap;
  }

  /* Indeterminate: a short ink segment drifting along a hairline track */
  .activity {
    position: relative;
    width: 44px;
    height: 3px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--bg-active);
    flex-shrink: 0;
  }

  .activity-bar {
    position: absolute;
    inset: 0 auto 0 0;
    width: 40%;
    border-radius: inherit;
    background: var(--text-secondary);
    opacity: 0.55;
  }

  @media (prefers-reduced-motion: no-preference) {
    .activity-bar {
      opacity: 1;
      animation: activity-slide 1.25s ease-in-out infinite;
    }
  }

  /* Reduced motion: a still, half-filled track (the label already says it's running) */
  @media (prefers-reduced-motion: reduce) {
    .activity-bar {
      width: 100%;
      opacity: 0.4;
    }
  }

  @keyframes activity-slide {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(250%);
    }
  }

  /* Width tiers for the stage bar (container "stagebar", declared by VideoStage).
     Full labels with units, then drop units and "frame", then short labels. */
  @container stagebar (max-width: 880px) {
    .track-hud {
      column-gap: 9px;
    }
    .field {
      gap: 4px;
    }
    .field input {
      width: 44px;
    }
    .unit,
    .l-xl {
      display: none;
    }
    .obj-btn {
      gap: 5px;
    }
  }

  @container stagebar (max-width: 765px) {
    .field input {
      width: 40px;
      padding: 0 5px;
    }
    .l-long {
      display: none;
    }
    .l-short {
      display: inline;
    }
    .activity {
      width: 32px;
    }
  }

  @container stagebar (max-width: 460px) {
    .track-hud {
      column-gap: 10px;
    }
    .prompt,
    .note {
      white-space: normal;
    }
  }
</style>
