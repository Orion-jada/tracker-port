<script lang="ts">
  /**
   * A precise numeric control: label and symbol, an editable number with its unit,
   * and a slider underneath. Dragging the slider previews live; releasing commits one
   * undo step. Arrow keys nudge (⇧ ×10, ⌥ ×0.1). Escape reverts a typed value.
   */
  import { onDestroy } from "svelte";
  import type { Sym } from "../../sim/quantities";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import Icons from "../Icons.svelte";
  import MathSym from "./MathSym.svelte";

  interface Props {
    label: string;
    sym?: Sym | null;
    unit: string;
    value: number;
    min: number;
    max: number;
    step: number;
    digits: number;
    log?: boolean;
    hardMin?: number;
    hardMax?: number;
    hint?: string;
    presets?: { label: string; value: number }[];
    disabled?: boolean;
    compact?: boolean;
    onBegin?: () => void;
    onPreview: (v: number) => void;
    onEnd?: () => void;
    onCommit: (v: number) => void;
  }

  let {
    label,
    sym = null,
    unit,
    value,
    min,
    max,
    step,
    digits,
    log = false,
    hardMin,
    hardMax,
    hint,
    presets,
    disabled = false,
    compact = false,
    onBegin,
    onPreview,
    onEnd,
    onCommit,
  }: Props = $props();

  const id = `nf-${Math.random().toString(36).slice(2, 8)}`;
  let text = $state("");
  let editing = $state(false);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let sliderDragSession: DragSession | null = null;
  let presetsOpen = $state(false);

  function fmt(v: number): string {
    if (!Number.isFinite(v)) return "";
    const s = v.toFixed(digits);
    return (Number(s) === 0 ? (0).toFixed(digits) : s).replace("-", "−");
  }

  $effect(() => {
    if (!editing) text = fmt(value);
  });

  const SLIDER_N = 1000;
  const lmin = $derived(Math.log(Math.max(min, 1e-12)));
  const lmax = $derived(Math.log(Math.max(max, min * 10, 1e-11)));
  const sliderPos = $derived.by(() => {
    const v = Math.max(min, Math.min(max, value));
    if (log && min > 0) return ((Math.log(v) - lmin) / (lmax - lmin)) * SLIDER_N;
    return ((v - min) / (max - min || 1)) * SLIDER_N;
  });

  function fromSlider(pos: number): number {
    const f = pos / SLIDER_N;
    let v = log && min > 0 ? Math.exp(lmin + f * (lmax - lmin)) : min + f * (max - min);
    if (log && min > 0) {
      // Round to 2–3 significant figures on log scales
      const p = Math.pow(10, Math.floor(Math.log10(v)) - 1);
      v = Math.round(v / p) * p;
    } else {
      v = Math.round(v / step) * step;
    }
    return Number(v.toFixed(Math.max(digits, 6)));
  }

  function parse(s: string): number | null {
    const cleaned = s.replace(/−/g, "-").replace(/,/g, ".").replace(/\s+/g, "").replace(/[a-zA-Z°/²³·]+$/, "");
    if (!cleaned) return null;
    const v = Number(cleaned);
    return Number.isFinite(v) ? v : null;
  }

  function validate(v: number): string | null {
    if (hardMin !== undefined && v < hardMin) return `Must be at least ${fmt(hardMin)} ${unit}`.trim();
    if (hardMax !== undefined && v > hardMax) return `Must be at most ${fmt(hardMax)} ${unit}`.trim();
    return null;
  }

  function commitText() {
    const v = parse(text);
    if (v === null) {
      error = "Enter a number";
      return;
    }
    const e = validate(v);
    if (e) {
      error = e;
      return;
    }
    error = null;
    editing = false;
    if (v !== value) onCommit(v);
    else text = fmt(value);
  }

  function nudge(dir: 1 | -1, mult: number) {
    const base = parse(text) ?? value;
    let v = base + dir * step * mult;
    v = Number(v.toFixed(Math.max(digits, 6)));
    if (hardMin !== undefined) v = Math.max(hardMin, v);
    if (hardMax !== undefined) v = Math.min(hardMax, v);
    text = fmt(v);
    error = null;
    onCommit(v);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitText();
      (e.currentTarget as HTMLInputElement).select();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      editing = false;
      error = null;
      text = fmt(value);
      (e.currentTarget as HTMLInputElement).blur();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
    }
  }

  function sliderPointerDown(e: PointerEvent) {
    if (e.button !== 0 || disabled) return;
    sliderDragSession?.end();
    sliderDragSession = beginDrag({
      event: e,
      preventDefault: false,
      pointerId: e.pointerId,
      onCancel: () => {
        sliderDragSession = null;
        sliderEnd();
      },
    });
  }

  function sliderInput(e: Event) {
    const pos = Number((e.currentTarget as HTMLInputElement).value);
    if (!dragging) {
      dragging = true;
      onBegin?.();
    }
    onPreview(fromSlider(pos));
  }

  function sliderEnd() {
    sliderDragSession?.end();
    sliderDragSession = null;
    if (!dragging) return;
    dragging = false;
    onEnd?.();
  }

  onDestroy(() => {
    sliderDragSession?.end();
    sliderDragSession = null;
  });
</script>

<div class="field" class:compact class:disabled class:has-error={error !== null}>
  <div class="row">
    <label class="label" for={id} title={hint}>
      <span class="label-text">{label}</span>
      {#if sym}<span class="label-sym"><MathSym {sym} /></span>{/if}
    </label>
    <div class="value">
      <input
        {id}
        type="text"
        inputmode="decimal"
        autocomplete="off"
        spellcheck="false"
        {disabled}
        aria-invalid={error !== null}
        aria-describedby={error ? `${id}-err` : undefined}
        bind:value={text}
        onfocus={(e) => {
          editing = true;
          (e.currentTarget as HTMLInputElement).select();
        }}
        onblur={() => {
          if (editing) commitText();
          if (error) {
            error = null;
            editing = false;
            text = fmt(value);
          }
        }}
        onkeydown={onKey}
      />
      <span class="unit">{unit}</span>
      {#if presets?.length}
        <div class="preset-anchor">
          <button
            type="button"
            class="btn-ghost icon-btn preset-btn"
            aria-label={`${label} presets`}
            aria-haspopup="menu"
            aria-expanded={presetsOpen}
            {disabled}
            onclick={() => (presetsOpen = !presetsOpen)}
          >
            <Icons name="chevron-down" size={10} />
          </button>
          {#if presetsOpen}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="menu preset-menu" role="menu" tabindex="-1" onmouseleave={() => (presetsOpen = false)}>
              {#each presets as p (p.label)}
                <button
                  type="button"
                  role="menuitem"
                  class="menu-item"
                  onclick={() => {
                    presetsOpen = false;
                    onCommit(p.value);
                  }}
                >
                  <span>{p.label}</span>
                  <kbd>{fmt(p.value)} {unit}</kbd>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  <input
    class="slider"
    type="range"
    min="0"
    max={SLIDER_N}
    step="1"
    value={sliderPos}
    {disabled}
    aria-label={`${label} slider`}
    aria-valuetext={`${fmt(value)} ${unit}`}
    style={`--fill: ${(Math.max(0, Math.min(SLIDER_N, sliderPos)) / SLIDER_N) * 100}%`}
    onpointerdown={sliderPointerDown}
    oninput={sliderInput}
    onchange={sliderEnd}
    onpointerup={sliderEnd}
    onpointercancel={sliderEnd}
    onblur={sliderEnd}
  />
  {#if error}
    <p class="error" id={`${id}-err`} role="alert">{error}</p>
  {/if}
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .label {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .label-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .label-sym {
    color: var(--text-primary);
    font-size: 13px;
    flex-shrink: 0;
  }
  .value {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .value input {
    width: 70px;
    height: 22px;
    padding: 0 6px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .unit {
    min-width: 30px;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .preset-anchor {
    position: relative;
    margin-left: -6px;
  }
  .preset-btn {
    width: 18px;
    min-width: 18px;
    height: 20px;
  }
  .preset-menu {
    right: 0;
    top: calc(100% + 4px);
    min-width: 180px;
  }
  .has-error .value input {
    border-color: var(--status-err);
  }
  .error {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--status-err);
  }

  /* Slider: hairline rail, ink fill, small raised knob */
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
    background: linear-gradient(to right, var(--text-secondary) var(--fill), var(--bg-subtle) var(--fill));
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
  .disabled {
    opacity: 0.45;
  }
  .compact .value input {
    width: 62px;
  }
</style>
