<script lang="ts">
  import type { LabSession } from "../state/store.svelte";
  import { estimateNativeFps, formatNum } from "../utils/format";

  interface Props {
    doc: LabSession;
    onClose: () => void;
  }

  let { doc, onClose }: Props = $props();

  let start = $state(0);
  let end = $state(0);
  let stride = $state(1);
  let t0 = $state(0);
  let useOverride = $state(false);
  let captureFps = $state("240");

  $effect(() => {
    const c = doc.snapshot.clip;
    start = c.start;
    end = c.end;
    stride = c.stride;
    t0 = c.t0_s;
    useOverride = c.capture_fps !== null;
    captureFps = c.capture_fps !== null ? String(c.capture_fps) : "240";
  });

  const maxFrame = $derived(Math.max(0, doc.media.timestamps.length - 1));
  const nativeFps = $derived(estimateNativeFps(doc.media));

  const PRESETS = [60, 120, 240];

  async function apply(e: SubmitEvent) {
    e.preventDefault();
    const s = Math.max(0, Math.min(maxFrame, Math.round(start)));
    const en = Math.max(s, Math.min(maxFrame, Math.round(end)));
    const st = Math.max(1, Math.round(stride));
    const t0Val = Number.isFinite(t0) ? t0 : 0;
    const fpsVal = useOverride ? Number(captureFps) : null;
    if (fpsVal !== null && (!Number.isFinite(fpsVal) || fpsVal <= 0)) return;

    const ok = await doc.updateClip({
      start: s,
      end: en,
      stride: st,
      t0_s: t0Val,
      capture_fps: fpsVal,
    });
    if (ok) onClose();
  }

  let rootEl = $state<HTMLDivElement | null>(null);

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    // A modal dialog owns Escape while it is open
    if (document.querySelector("dialog[open]")) return;
    // Focus inside another popover or menu: that layer closes first
    const host = (document.activeElement as Element | null)?.closest(".popover, .menu");
    if (host && host !== rootEl) return;
    e.preventDefault();
    onClose();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="popover clip-popover" role="region" aria-label="Clip & timing" bind:this={rootEl}>
  <div class="popover-title">Clip & timing</div>

  <form class="form" onsubmit={apply}>
    <div class="fields">
      <label class="field">
        <span class="field-label">Start frame</span>
        <input type="number" min="0" max={maxFrame} bind:value={start} />
      </label>
      <label class="field">
        <span class="field-label">End frame</span>
        <input type="number" min="0" max={maxFrame} bind:value={end} />
      </label>
      <label class="field" title="Frame stride: analyse every nth frame of the clip">
        <span class="field-label">Every <span class="math">n</span>th frame</span>
        <input type="number" min="1" max={Math.max(1, maxFrame)} bind:value={stride} />
      </label>
      <label class="field">
        <span class="field-label">Start time <span class="math">t</span>₀ (s)</span>
        <input type="number" step="any" bind:value={t0} />
      </label>
    </div>

    <div class="slowmo">
      <label class="check-row">
        <input type="checkbox" bind:checked={useOverride} />
        <span>Slow-motion video — set the capture rate</span>
      </label>

      {#if useOverride}
        <div class="fps-row">
          <span class="fps-field">
            <input
              type="number"
              step="any"
              min="1"
              bind:value={captureFps}
              aria-label="Capture frames per second"
              class="fps-input"
            />
            <span class="unit">fps</span>
          </span>
          <div class="seg" role="group" aria-label="Common capture rates">
            {#each PRESETS as preset}
              <button
                type="button"
                class="seg-item num"
                aria-pressed={Number(captureFps) === preset}
                onclick={() => (captureFps = String(preset))}
              >
                {preset}
              </button>
            {/each}
          </div>
        </div>
        <p class="note">
          Frames are spaced 1/{captureFps || "fps"} s apart from the clip start — use the rate the
          phone recorded at.
        </p>
      {:else if doc.iphoneTiming}
        <p class="note">Estimated iPhone timing is active. Frames {doc.iphoneTiming.first_slow}–{doc.iphoneTiming.last_slow}
          use {doc.iphoneTiming.estimated_capture_fps} fps. The regular-speed ends and transitions use their own timing.
          A manual rate overrides the whole clip.</p>
      {:else}
        <p class="note">
          Times come from the video’s own timestamps{#if nativeFps !== null}{" "}(about {formatNum(nativeFps, 2)} fps){/if}.
        </p>
      {/if}
    </div>

    <div class="footer">
      <button
        type="button"
        class="btn-ghost"
        onclick={() => {
          start = 0;
          end = maxFrame;
          stride = 1;
          t0 = 0;
          useOverride = false;
        }}
      >
        Reset
      </button>
      <div class="footer-right">
        <button type="button" class="btn" onclick={onClose}>Cancel</button>
        <button type="submit" class="btn btn-primary">Apply</button>
      </div>
    </div>
  </form>
</div>

<style>
  .clip-popover {
    bottom: calc(100% + 8px);
    right: 0;
    width: 300px;
    padding: 14px;
    gap: 12px;
  }

  .form {
    display: flex;
    flex-direction: column;
  }

  .fields {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px 10px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .field-label {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .field-label .math {
    font-size: 12px;
  }

  .field input {
    width: 100%;
  }

  .slowmo {
    margin-top: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--text-sm);
    color: var(--text-primary);
  }

  .fps-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-left: 20px;
  }

  .fps-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .fps-input {
    width: 64px;
  }

  .unit {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .seg-item {
    min-width: 34px;
  }

  .note {
    margin: 0;
    padding-left: 20px;
    font-size: var(--text-xs);
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .footer {
    margin-top: 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .footer .btn-ghost {
    margin-left: -7px;
  }

  .footer-right {
    display: flex;
    gap: 8px;
  }
</style>
