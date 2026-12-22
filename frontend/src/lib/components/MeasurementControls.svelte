<script lang="ts">
  import { isDefaultSettings, type MeasurementView } from "../measure/measurements";
  import type { LabSession } from "../state/store.svelte";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
    /** A select in place of the segmented control, where the header is tight. */
    compact?: boolean;
    /** Smoothing and ±1σ apply to what is plotted (a measurement quantity of single objects). */
    enabled: boolean;
    settingsOpen: boolean;
    /** Id of the settings popover, for aria-controls. */
    settingsId: string;
    onToggleSettings: () => void;
    /** Natural width of the segmented control, for GraphView's header layout. */
    segWidth?: number;
    /** Natural width of the ±1σ and settings buttons. */
    restWidth?: number;
    settingsButton?: HTMLButtonElement | null;
  }

  let {
    doc,
    compact = false,
    enabled,
    settingsOpen,
    settingsId,
    onToggleSettings,
    segWidth = $bindable(0),
    restWidth = $bindable(0),
    settingsButton = $bindable(null),
  }: Props = $props();

  const OFF_TIP =
    "Smoothing and ±1σ apply to position, velocity and acceleration of individual objects";

  const VIEWS: { id: MeasurementView; label: string; tip: string }[] = [
    { id: "raw", label: "Raw", tip: "The original measurements" },
    {
      id: "smoothed",
      label: "Smoothed",
      tip: "Velocity from all the marks, acceleration from local fits; positions stay the original marks",
    },
    { id: "both", label: "Both", tip: "Smoothed values over the raw measurements" },
  ];

  /** Any setting away from its default, shown as a dot on the settings button. */
  const changed = $derived(
    !isDefaultSettings(doc.measurementSettings) || doc.uncertaintyStyle !== "auto"
  );

  function setView(view: MeasurementView) {
    if (!enabled) return;
    doc.setMeasurementView(view);
  }

  function toggleSigma() {
    if (!enabled) return;
    doc.setShowUncertainty(!doc.showUncertainty);
  }
</script>

<div class="measure-tools" title={enabled ? undefined : OFF_TIP}>
  {#if compact}
    <select
      class="view-select"
      aria-label="Measurement view"
      data-tutorial-target="measure-view"
      title={enabled ? "Measurement view: raw, smoothed, or both" : OFF_TIP}
      disabled={!enabled}
      value={doc.measurementView}
      onchange={(e) => setView(e.currentTarget.value as MeasurementView)}
    >
      {#each VIEWS as v (v.id)}
        <option value={v.id}>{v.label}</option>
      {/each}
    </select>
  {:else}
    <div
      class="seg view-seg"
      role="group"
      aria-label="Measurement view"
      data-tutorial-target="measure-view"
      bind:clientWidth={segWidth}
    >
      {#each VIEWS as v (v.id)}
        <button
          type="button"
          class="seg-item"
          aria-pressed={doc.measurementView === v.id}
          aria-disabled={enabled ? undefined : "true"}
          title={enabled ? v.tip : OFF_TIP}
          onclick={() => setView(v.id)}
        >
          {v.label}
        </button>
      {/each}
    </div>
  {/if}

  <div class="measure-rest" bind:clientWidth={restWidth}>
    <button
      type="button"
      class="btn-ghost sigma-btn"
      aria-pressed={doc.showUncertainty}
      aria-disabled={enabled ? undefined : "true"}
      aria-label="±1σ uncertainty estimates"
      title={enabled ? "Show ±1σ uncertainty estimates" : OFF_TIP}
      data-tutorial-target="uncertainty"
      onclick={toggleSigma}
    >
      ±1<span class="math">σ</span>
    </button>

    <button
      type="button"
      class="btn-ghost icon-btn settings-btn"
      bind:this={settingsButton}
      aria-haspopup="dialog"
      aria-expanded={settingsOpen}
      aria-controls={settingsOpen ? settingsId : undefined}
      aria-label={changed ? "Measurement settings (changed from defaults)" : "Measurement settings"}
      title="Measurement settings: smoothing window, noise, segment breaks"
      data-tutorial-target="measure-settings"
      onclick={onToggleSettings}
    >
      <Icons name="sliders" size={14} />
      {#if changed}
        <span class="changed-dot" aria-hidden="true"></span>
      {/if}
    </button>
  </div>
</div>

<style>
  /* Keep the gap and the select width in step with GraphView's header layout constants */
  .measure-tools {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .measure-rest {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .view-seg .seg-item[aria-disabled="true"]:hover {
    color: var(--text-secondary);
  }

  /* Echoes the segmented control's recessed track, so both forms read alike */
  .view-select {
    width: 84px;
    height: 24px;
    padding: 0 20px 0 8px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
    background-color: var(--bg-subtle);
    border-color: transparent;
    border-radius: var(--radius-md);
    box-shadow: none;
    background-position: right 7px center;
  }

  .view-select:disabled {
    opacity: 0.38;
  }

  .sigma-btn {
    height: var(--control-h);
    padding: 0 7px;
    gap: 0;
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  .sigma-btn .math {
    font-size: 13.5px;
    line-height: 1;
    margin-left: 0.5px;
  }

  .settings-btn {
    position: relative;
    width: var(--control-h);
    height: var(--control-h);
  }

  /* Ink, not hue: chrome stays neutral */
  .changed-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 1.5px var(--bg-surface);
    pointer-events: none;
  }
</style>
