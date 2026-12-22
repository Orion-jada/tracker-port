<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import {
    WINDOW_DEFAULT,
    WINDOW_MAX,
    WINDOW_MIN,
    clampWindow,
    isDefaultSettings,
    type MeasurementSettings,
    type UncertaintyStyle,
  } from "../measure/measurements";
  import { formatSig } from "../measure/uncertaintyFormat";
  import type { LabSession } from "../state/store.svelte";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import { clipIncludes, frameTimeDisplay } from "../utils/format";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
    id: string;
    /** The button that opened the popover: it is placed under it, and clicks on it are not "outside". */
    anchor: HTMLElement | null;
    /** `returnFocus`: put focus back on the anchor (Escape, Close), not on a click elsewhere. */
    onClose: (returnFocus: boolean) => void;
  }

  let { doc, id, anchor, onClose }: Props = $props();

  const WIDTH = 288;
  const EDGE = 8;
  const SIGMA_MIN_PX = 0.01;
  const SIGMA_MAX_PX = 20;
  const PCT_MAX = 50;

  const STYLES: { id: UncertaintyStyle; label: string; tip: string }[] = [
    { id: "auto", label: "Auto", tip: "Bars for up to 120 points, a band for more" },
    { id: "bars", label: "Bars", tip: "A ±1σ bar on every point" },
    { id: "band", label: "Band", tip: "A shaded ±1σ band" },
  ];

  let rootEl = $state<HTMLDivElement | null>(null);
  let addBreakBtn = $state<HTMLButtonElement | null>(null);
  let pos = $state<{ top: number; left: number; maxHeight: number } | null>(measurePlacement());
  let windowDragSession: DragSession | null = null;

  function startWindowSliderDrag(e: PointerEvent) {
    if (e.button !== 0) return;
    windowDragSession?.end();
    windowDragSession = beginDrag({
      event: e,
      preventDefault: false,
      pointerId: e.pointerId,
      onCancel: () => {
        windowDragSession = null;
      },
    });
  }

  function endWindowSliderDrag() {
    windowDragSession?.end();
    windowDragSession = null;
  }

  onDestroy(() => {
    windowDragSession?.end();
    windowDragSession = null;
  });

  const settings = $derived(doc.measurementSettings);
  const clip = $derived(doc.snapshot.clip);
  const pixelMode = $derived(doc.pixelMode);
  const stepNoun = $derived(clip.stride > 1 ? "steps" : "frames");

  /** Mean time between selected steps, only to show a window's rough duration. */
  const stepSeconds = $derived.by((): number | null => {
    const steps = Math.floor((clip.end - clip.start) / Math.max(1, clip.stride));
    if (steps < 1) return null;
    const last = clip.start + steps * clip.stride;
    const span =
      frameTimeDisplay(last, clip, doc.media) - frameTimeDisplay(clip.start, clip, doc.media);
    return Number.isFinite(span) && span > 0 ? span / steps : null;
  });
  /** Time from the first to the last point of a full window. */
  const windowSeconds = $derived(
    stepSeconds === null ? null : (settings.window - 1) * stepSeconds
  );
  const windowFill = $derived(
    ((settings.window - WINDOW_MIN) / (WINDOW_MAX - WINDOW_MIN)) * 100
  );

  /** The engine's automatic jitter estimate for the active object, from the latest response. */
  const estimate = $derived.by(
    (): { kind: "value"; px: number } | { kind: "none" | "loading" | "off" | "error" } => {
      const m = doc.measurements;
      // A response computed with a manual value echoes it back: not an estimate
      if (m && m.options.position_sigma_px == null) {
        const t = m.tracks.find((tr) => tr.track === doc.activeTrackId);
        if (t) {
          return t.position_sigma_px !== null && t.position_sigma_px > 0
            ? { kind: "value", px: t.position_sigma_px }
            : { kind: "none" };
        }
      }
      if (!doc.measurementsWanted) return { kind: "off" };
      return doc.measurementsError ? { kind: "error" } : { kind: "loading" };
    }
  );
  const objectName = $derived(
    doc.snapshot.tracks.length > 1 ? (doc.activeTrack?.name ?? null) : null
  );

  const breaks = $derived([...settings.breaks].sort((a, b) => a - b));
  const frame = $derived(doc.currentFrame);
  /** Why the current frame can't start a segment, or null when it can. */
  const breakBlock = $derived.by((): string | null => {
    if (!clipIncludes(clip, frame)) return "Go to a frame inside the clip to add a break";
    if (frame <= clip.start) return "A break must come after the clip's first frame";
    if (settings.breaks.includes(frame)) return `Frame ${frame} already starts a segment`;
    return null;
  });

  const allDefault = $derived(isDefaultSettings(settings) && doc.uncertaintyStyle === "auto");
  const busy = $derived(doc.measurementsWanted && doc.measurementsLoading);

  // --- Placement: fixed under the anchor, so the panel's clipping never cuts it off -----
  // Measured before the first render too, so the popover is visible (and focusable) at once.
  function measurePlacement(): { top: number; left: number; maxHeight: number } | null {
    if (!anchor) return null;
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(EDGE, Math.min(vw - WIDTH - EDGE, r.right - WIDTH));
    const top = Math.round(r.bottom + 6);
    return { top, left: Math.round(left), maxHeight: Math.max(160, vh - top - EDGE) };
  }

  function place() {
    const next = measurePlacement();
    if (next) pos = next;
  }

  $effect(() => {
    // Re-place when the anchor moves between the header and the object strip
    void anchor;
    place();
  });

  onMount(() => {
    // Focus the panel, not a control: opening it must not change a setting by accident
    void tick().then(() => rootEl?.focus({ preventScroll: true }));
  });

  // --- Dismissal -----------------------------------------------------------------------
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    // A modal dialog owns Escape while it is open
    if (document.querySelector("dialog[open]")) return;
    // Focus inside another popover or menu: that layer closes first
    const active = document.activeElement as Element | null;
    const host = active?.closest(".popover, .menu");
    if (host && host !== rootEl) return;
    e.preventDefault();
    onClose(host === rootEl || active === document.body || active === anchor);
  }

  $effect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || rootEl?.contains(target) || anchor?.contains(target)) return;
      onClose(false);
    };
    // Capture: a canvas or splitter that handles the press still closes the popover
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  });

  // --- Inputs: invalid or empty text is never sent; values are clamped on change ---------
  function parseNum(raw: string): number | null {
    const s = raw.trim();
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  /** Drops floating-point noise from stepping (0.1 + 0.05 …). */
  function tidy(v: number): number {
    return Number(v.toPrecision(6));
  }

  function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
  }

  function onWindowInput(e: Event & { currentTarget: HTMLInputElement }) {
    const w = clampWindow(Number(e.currentTarget.value));
    if (w !== settings.window) doc.updateMeasurementSettings({ window: w });
  }

  function setSigmaMode(mode: MeasurementSettings["sigmaMode"]) {
    if (settings.sigmaMode === mode) return;
    doc.updateMeasurementSettings({ sigmaMode: mode }, true);
  }

  function onSigmaInput(e: Event & { currentTarget: HTMLInputElement }) {
    const v = parseNum(e.currentTarget.value);
    if (v !== null && v >= SIGMA_MIN_PX && v <= SIGMA_MAX_PX && tidy(v) !== settings.positionSigmaPx) {
      doc.updateMeasurementSettings({ positionSigmaPx: tidy(v) });
    }
  }

  function onSigmaChange(e: Event & { currentTarget: HTMLInputElement }) {
    const el = e.currentTarget;
    const v = parseNum(el.value);
    const next = v === null ? settings.positionSigmaPx : tidy(clamp(v, SIGMA_MIN_PX, SIGMA_MAX_PX));
    if (next !== settings.positionSigmaPx) doc.updateMeasurementSettings({ positionSigmaPx: next }, true);
    el.value = String(next);
  }

  function pctPatch(key: "scalePct" | "timePct", v: number): Partial<MeasurementSettings> {
    return key === "scalePct" ? { scalePct: v } : { timePct: v };
  }

  function onPctInput(key: "scalePct" | "timePct", e: Event & { currentTarget: HTMLInputElement }) {
    const v = parseNum(e.currentTarget.value);
    if (v !== null && v >= 0 && v <= PCT_MAX && tidy(v) !== settings[key]) {
      doc.updateMeasurementSettings(pctPatch(key, tidy(v)));
    }
  }

  function onPctChange(key: "scalePct" | "timePct", e: Event & { currentTarget: HTMLInputElement }) {
    const el = e.currentTarget;
    // An emptied field means no systematic uncertainty
    const v = parseNum(el.value) ?? 0;
    const next = tidy(clamp(v, 0, PCT_MAX));
    if (next !== settings[key]) doc.updateMeasurementSettings(pctPatch(key, next), true);
    el.value = String(next);
  }

  function addBreak() {
    if (breakBlock) return;
    doc.addMeasurementBreak(frame);
  }

  async function removeBreak(f: number, index: number) {
    const hadFocus = rootEl?.contains(document.activeElement) ?? false;
    doc.removeMeasurementBreak(f);
    if (!hadFocus) return;
    await tick();
    // Keep keyboard focus in the list: the next chip's remove button, else "Break at frame"
    const chips = rootEl?.querySelectorAll<HTMLButtonElement>(".break-x");
    const next = chips && chips.length > 0 ? chips[Math.min(index, chips.length - 1)] : null;
    (next ?? addBreakBtn ?? rootEl)?.focus();
  }

  function resetAll() {
    doc.resetMeasurementSettings();
    doc.uncertaintyStyle = "auto";
  }
</script>

<svelte:window onkeydown={onWindowKeydown} onresize={place} />

<div
  bind:this={rootEl}
  {id}
  class="popover measure-popover"
  role="dialog"
  aria-label="Measurement settings"
  tabindex="-1"
  style:top={pos ? `${pos.top}px` : null}
  style:left={pos ? `${pos.left}px` : null}
  style:max-height={pos ? `${pos.maxHeight}px` : null}
  style:visibility={pos ? null : "hidden"}
>
  <div class="head">
    <span class="popover-title">Measurement settings</span>
    {#if busy}
      <span class="busy">Updating…</span>
    {/if}
    <button
      type="button"
      class="btn-ghost icon-btn head-close"
      aria-label="Close measurement settings"
      title="Close (Esc)"
      onclick={() => onClose(true)}
    >
      <Icons name="close" size={11} />
    </button>
  </div>

  <!-- 1. Window -->
  <div class="sec">
    <div class="sec-head">
      <label
        class="sec-label"
        for="{id}-window"
        title="Most points in each local fit for acceleration; fewer are used near poor fits and edges. Velocity always uses every mark."
      >
        Acceleration window
      </label>
      <span class="sec-value num">
        {settings.window}
        {stepNoun}{#if windowSeconds !== null}<span class="approx">
            ≈ {formatSig(windowSeconds, 2)} s</span
          >{/if}
      </span>
    </div>
    <input
      id="{id}-window"
      class="slider"
      type="range"
      min={WINDOW_MIN}
      max={WINDOW_MAX}
      step="2"
      value={settings.window}
      aria-valuetext="Up to {settings.window} {stepNoun}{windowSeconds !== null
        ? `, about ${formatSig(windowSeconds, 2)} seconds`
        : ''}"
      style="--fill: {windowFill}%"
      onpointerdown={startWindowSliderDrag}
      onpointerup={endWindowSliderDrag}
      onpointercancel={endWindowSliderDrag}
      onchange={endWindowSliderDrag}
      onblur={endWindowSliderDrag}
      oninput={onWindowInput}
    />
    <p class="hint">Wider: less noise, but quick changes blur.</p>
  </div>

  <!-- 2. Position noise -->
  <div class="sec">
    <div class="sec-head">
      <span class="sec-label" id="{id}-noise">Position noise</span>
      <div class="seg" role="group" aria-labelledby="{id}-noise">
        <button
          type="button"
          class="seg-item"
          aria-pressed={settings.sigmaMode === "auto"}
          title="Estimate the scatter of the marks from the track itself"
          onclick={() => setSigmaMode("auto")}
        >
          Auto
        </button>
        <button
          type="button"
          class="seg-item"
          aria-pressed={settings.sigmaMode === "manual"}
          title="Enter a measured scatter of the marks, in pixels"
          onclick={() => setSigmaMode("manual")}
        >
          Manual
        </button>
      </div>
    </div>
    {#if settings.sigmaMode === "auto"}
      <p class="readout">
        {#if estimate.kind === "value"}
          Estimated <span class="num">{formatSig(estimate.px, 2)}</span> px
        {:else if estimate.kind === "none"}
          Needs more marks
        {:else if estimate.kind === "loading"}
          Estimating…
        {:else if estimate.kind === "error"}
          Estimate unavailable
        {:else}
          Estimated with Smoothed or ±1σ on
        {/if}
        {#if objectName && (estimate.kind === "value" || estimate.kind === "none")}
          <span class="muted">· {objectName}</span>
        {/if}
      </p>
    {:else}
      <div class="inline-field">
        <label for="{id}-sigma">±1σ per axis</label>
        <span class="input-unit">
          <input
            id="{id}-sigma"
            type="number"
            min={SIGMA_MIN_PX}
            max={SIGMA_MAX_PX}
            step="0.05"
            value={settings.positionSigmaPx}
            title="Typical scatter of a mark, one standard deviation per axis, in full-resolution pixels"
            oninput={onSigmaInput}
            onchange={onSigmaChange}
          />
          <span class="unit">px</span>
        </span>
      </div>
    {/if}
  </div>

  <!-- 3. Systematic terms -->
  <div class="pair">
    <div class="field" title={pixelMode ? "Needs a scale" : "Relative ±1σ of the distance scale"}>
      <label class="sec-label" for="{id}-scale">Calibration ±</label>
      <span class="input-unit">
        <input
          id="{id}-scale"
          type="number"
          min="0"
          max={PCT_MAX}
          step="0.1"
          disabled={pixelMode}
          value={settings.scalePct}
          oninput={(e) => onPctInput("scalePct", e)}
          onchange={(e) => onPctChange("scalePct", e)}
        />
        <span class="unit">%</span>
      </span>
      {#if pixelMode}
        <span class="field-note">Needs a scale</span>
      {/if}
    </div>
    <div class="field" title="Relative ±1σ of the video clock (frame timing)">
      <label class="sec-label" for="{id}-time">Timing ±</label>
      <span class="input-unit">
        <input
          id="{id}-time"
          type="number"
          min="0"
          max={PCT_MAX}
          step="0.01"
          value={settings.timePct}
          oninput={(e) => onPctInput("timePct", e)}
          onchange={(e) => onPctChange("timePct", e)}
        />
        <span class="unit">%</span>
      </span>
    </div>
  </div>

  <!-- 4. Segment breaks -->
  <div class="sec">
    <span class="sec-label" id="{id}-breaks">Segment breaks</span>
    {#if breaks.length > 0}
      <ul class="breaks" aria-labelledby="{id}-breaks">
        {#each breaks as f, i (f)}
          {@const valid = clipIncludes(clip, f) && f > clip.start}
          <li class="break-chip" class:invalid={!valid}>
            <button
              type="button"
              class="break-go num"
              title={valid ? `Go to frame ${f}` : `Frame ${f} is not in the clip, so it is ignored`}
              onclick={() => doc.seekFrame(f, "full")}
            >
              Frame {f}
            </button>
            <button
              type="button"
              class="break-x"
              aria-label="Remove the break at frame {f}"
              title="Remove break"
              onclick={() => void removeBreak(f, i)}
            >
              <Icons name="close" size={8} />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    <button
      type="button"
      class="btn add-break"
      bind:this={addBreakBtn}
      aria-disabled={breakBlock ? "true" : undefined}
      title={breakBlock ?? `Start a new segment at frame ${frame}`}
      onclick={addBreak}
    >
      <Icons name="plus" size={11} />
      <span class="num">Break at frame {frame}</span>
    </button>
    <p class="hint">Smoothing never crosses a break. Add one at a collision.</p>
  </div>

  <!-- 5. Uncertainty display -->
  <div class="sec-head">
    <span class="sec-label" id="{id}-style">±1σ display</span>
    <div class="seg" role="group" aria-labelledby="{id}-style">
      {#each STYLES as s (s.id)}
        <button
          type="button"
          class="seg-item"
          aria-pressed={doc.uncertaintyStyle === s.id}
          title={s.tip}
          onclick={() => (doc.uncertaintyStyle = s.id)}
        >
          {s.label}
        </button>
      {/each}
    </div>
  </div>

  <!-- 5b. Potential impact markers -->
  <div class="sec-head">
    <span
      class="sec-label"
      id="{id}-impacts"
      title="Automatically inferred frames with possible abrupt velocity changes (not confirmed collisions)"
    >
      Potential impacts
    </span>
    <div class="seg" role="group" aria-labelledby="{id}-impacts">
      <button
        type="button"
        class="seg-item"
        aria-pressed={!doc.showImpactMarkers}
        onclick={() => doc.setShowImpactMarkers(false)}
      >
        Off
      </button>
      <button
        type="button"
        class="seg-item"
        aria-pressed={doc.showImpactMarkers}
        onclick={() => doc.setShowImpactMarkers(true)}
      >
        Show
      </button>
    </div>
  </div>

  <!-- 6. Footer -->
  <div class="foot">
    <p class="foot-note">
      ±1σ: a one-standard-deviation estimate — about 68% likely to contain the true value if the
      noise model holds; not a guarantee.
    </p>
    <div class="foot-row">
      <button
        type="button"
        class="btn-ghost"
        disabled={allDefault}
        title={allDefault
          ? "All settings are at their defaults"
          : `Window ${WINDOW_DEFAULT} frames, automatic noise, no systematic terms or breaks`}
        onclick={resetAll}
      >
        Reset to defaults
      </button>
    </div>
  </div>
</div>

<style>
  .measure-popover {
    position: fixed;
    width: 288px;
    padding: 12px 14px 10px;
    gap: 14px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* The panel itself takes focus on open; its controls show their own rings */
  .measure-popover:focus,
  .measure-popover:focus-visible {
    outline: none;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -3px -8px -4px 0;
  }

  .head .popover-title {
    flex: 1;
  }

  .busy {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .head-close {
    width: 22px;
    min-width: 22px;
    height: 22px;
  }

  .sec {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 22px;
  }

  .sec-label {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-secondary);
  }

  .sec-value {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
  }

  .approx {
    margin-left: 0.3em;
    font-weight: 400;
    color: var(--text-secondary);
  }

  .hint,
  .readout {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .readout {
    color: var(--text-primary);
  }

  .muted {
    color: var(--text-secondary);
  }

  .seg-item {
    min-width: 40px;
  }

  /* Slider: hairline rail, ink fill, small raised knob (as in the simulation fields) */
  .slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 14px;
    margin: 0;
    background: transparent;
  }
  .slider:focus-visible {
    outline-offset: 0;
  }
  .slider::-webkit-slider-runnable-track {
    height: 3px;
    border-radius: 2px;
    background: linear-gradient(
      to right,
      var(--text-secondary) var(--fill),
      var(--bg-subtle) var(--fill)
    );
    box-shadow: inset 0 0 0 0.5px var(--border);
  }
  .slider::-moz-range-track {
    height: 3px;
    border-radius: 2px;
    background: var(--bg-subtle);
  }
  .slider::-moz-range-progress {
    height: 3px;
    border-radius: 2px;
    background: var(--text-secondary);
  }
  .slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px;
    height: 12px;
    margin-top: -4.5px;
    border-radius: 50%;
    background: var(--bg-raised);
    box-shadow: 0 0 0 0.5px var(--border-strong), 0 1px 2px rgba(0, 0, 0, 0.25);
  }
  .slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: none;
    border-radius: 50%;
    background: var(--bg-raised);
    box-shadow: 0 0 0 0.5px var(--border-strong), 0 1px 2px rgba(0, 0, 0, 0.25);
  }

  .inline-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .input-unit {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .input-unit input {
    width: 68px;
    height: var(--control-h-sm);
    font-size: var(--text-sm);
  }

  .input-unit input:disabled {
    opacity: 0.45;
  }

  .unit {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .field-note {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .breaks {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .break-chip {
    display: inline-flex;
    align-items: center;
    height: 22px;
    border-radius: var(--radius-sm);
    background: var(--bg-subtle);
  }

  .break-chip.invalid {
    opacity: 0.55;
  }

  .break-go {
    height: 22px;
    padding: 0 3px 0 8px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
    border: none;
    border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  }

  .break-x {
    width: 20px;
    height: 22px;
    color: var(--text-secondary);
    border: none;
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }

  @media (hover: hover) {
    .break-go:hover {
      background: var(--bg-hover);
    }
    .break-x:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
  }

  .add-break {
    align-self: flex-start;
    height: var(--control-h-sm);
    padding: 0 9px 0 7px;
    font-size: var(--text-xs);
  }

  .foot {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }

  .foot-note {
    margin: 0;
    font-size: var(--text-2xs);
    line-height: 1.45;
    color: var(--text-secondary);
  }

  .foot-row .btn-ghost {
    margin-left: -7px;
    height: 24px;
    font-size: var(--text-xs);
  }
</style>
