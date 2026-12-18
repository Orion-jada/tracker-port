<script lang="ts">
  /**
   * Edits an initial vector as components (x, y) or as magnitude and direction.
   * The polar form is only a different way to type the same two numbers.
   */
  import type { VectorParam } from "../../sim/models/types";
  import NumberField from "./NumberField.svelte";
  import MathSym from "./MathSym.svelte";

  interface Props {
    param: VectorParam;
    x: number;
    y: number;
    onBegin: (label: string) => void;
    onPreview: (x: number, y: number) => void;
    onEnd: () => void;
    onCommit: (x: number, y: number, label: string) => void;
  }
  let { param, x, y, onBegin, onPreview, onEnd, onCommit }: Props = $props();

  const twoD = $derived(param.yPath !== null);
  let polar = $state(false);
  const mag = $derived(Math.hypot(x, y));
  const ang = $derived((Math.atan2(y, x) * 180) / Math.PI);
  const r = $derived(param.range);
  const fine = $derived(Math.pow(10, -param.digits));
  // Position components read x₀, y₀; other vectors v₀ₓ-style (vₓ₀)
  const compSym = (c: string) => (param.id === "position" ? { base: c, sub: param.sym.sub } : { base: param.sym.base, sub: `${c}${param.sym.sub ?? ""}` });
  const label = $derived(param.id === "position" ? "Move start" : param.id === "velocity" ? "Change initial velocity" : "Change vector");

  function fromPolar(m: number, deg: number): [number, number] {
    const a = (deg * Math.PI) / 180;
    const round = (v: number) => Number(v.toFixed(Math.max(param.digits + 2, 4)));
    return [round(m * Math.cos(a)), round(m * Math.sin(a))];
  }
</script>

<div class="vector">
  <div class="head">
    <span class="title">{param.label}</span>
    <span class="sym"><MathSym sym={param.sym} vector={twoD} /></span>
    {#if twoD}
      <div class="seg mode" role="group" aria-label={`${param.label} entry`}>
        <button type="button" class="seg-item" aria-pressed={!polar} onclick={() => (polar = false)}>x, y</button>
        <button type="button" class="seg-item" aria-pressed={polar} onclick={() => (polar = true)} title="Magnitude and direction">
          <span class="math">r</span>, <span class="math">θ</span>
        </button>
      </div>
    {/if}
  </div>
  {#if !twoD || !polar}
    <NumberField
      label={twoD ? `${param.components[0]} component` : param.components[0] === "s" ? "Along ramp" : "Value"}
      sym={compSym(param.components[0])}
      unit={param.unit}
      value={x}
      min={-r}
      max={r}
      step={fine}
      digits={param.digits}
      compact
      onBegin={() => onBegin(label)}
      onPreview={(v) => onPreview(v, y)}
      {onEnd}
      onCommit={(v) => onCommit(v, y, label)}
    />
    {#if twoD}
      <NumberField
        label={`${param.components[1]} component`}
        sym={compSym(param.components[1] ?? "y")}
        unit={param.unit}
        value={y}
        min={-r}
        max={r}
        step={fine}
        digits={param.digits}
        compact
        onBegin={() => onBegin(label)}
        onPreview={(v) => onPreview(x, v)}
        {onEnd}
        onCommit={(v) => onCommit(x, v, label)}
      />
    {/if}
  {:else}
    <NumberField
      label="Magnitude"
      sym={{ base: param.sym.base === "r" ? "r" : `|${param.sym.base}|` }}
      unit={param.unit}
      value={mag}
      min={0}
      max={r * 1.5}
      step={fine}
      digits={param.digits}
      hardMin={0}
      compact
      onBegin={() => onBegin(label)}
      onPreview={(v) => onPreview(...fromPolar(v, ang))}
      {onEnd}
      onCommit={(v) => {
        const [a, b] = fromPolar(v, ang);
        onCommit(a, b, label);
      }}
    />
    <NumberField
      label="Direction"
      sym={{ base: "θ" }}
      unit="°"
      value={ang}
      min={-180}
      max={180}
      step={0.5}
      digits={1}
      compact
      hint="Measured counterclockwise from +x"
      onBegin={() => onBegin(label)}
      onPreview={(v) => onPreview(...fromPolar(mag, v))}
      {onEnd}
      onCommit={(v) => {
        const [a, b] = fromPolar(mag, v);
        onCommit(a, b, label);
      }}
    />
  {/if}
</div>

<style>
  .vector {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
  }
  .title {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
  }
  .sym {
    font-size: 13px;
    color: var(--text-primary);
  }
  .mode {
    margin-left: auto;
  }
  .mode .seg-item {
    height: 18px;
    padding: 0 7px;
  }
</style>
