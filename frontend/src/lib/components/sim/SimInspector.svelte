<script lang="ts">
  import type { Snippet } from "svelte";
  import { getNumber, getPath, setPath, setPaths } from "../../sim/paths";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import type { NumberParam, OptionalParam, Param } from "../../sim/models/types";
  import type { SolverMethod } from "../../sim/types";
  import Icons from "../Icons.svelte";
  import Disclosure from "./Disclosure.svelte";
  import NumberField from "./NumberField.svelte";
  import VectorField from "./VectorField.svelte";
  import { bodyColor } from "../../sim/scene/theme";
  import { theme } from "../../state/theme.svelte";

  interface Props {
    doc: SimDocument;
    /** Compare hides examples, reset and duration (time comes from the video). */
    context?: "simulation" | "compare";
    /** Extra sections above the parameters (Compare's data setup). */
    top?: Snippet;
  }
  let { doc, context = "simulation", top }: Props = $props();
  const standalone = $derived(context === "simulation");

  const DEG = 180 / Math.PI;
  const model = $derived(doc.config.model);
  const view = $derived(doc.view);
  const bodies = $derived(doc.bodies);
  const bodyIndex = $derived(Math.max(0, Math.min(bodies.length - 1, doc.selectedBody)));
  const sections = $derived(view.sections(model, bodyIndex));
  const vectors = $derived(view.vectors(model, bodyIndex));
  const presets = $derived(doc.presetsFor(model.type));
  const diag = $derived(doc.result?.diagnostics ?? null);
  const duration = $derived(doc.tEnd - doc.t0);
  let presetsOpen = $state(false);
  let open = $state<Record<string, boolean>>({});

  const conv = (unit: string) => (unit === "°" ? DEG : 1);

  function numberProps(p: NumberParam | OptionalParam) {
    const k = conv(p.unit);
    return {
      label: p.label,
      sym: p.sym,
      unit: p.unit,
      min: p.min,
      max: p.max,
      step: p.step,
      digits: p.digits,
      hint: p.hint,
      onBegin: () => doc.beginGesture(`Change ${p.label.toLowerCase()}`),
      onPreview: (v: number) => doc.preview({ ...doc.config, model: setPath(doc.config.model, p.path, v / k) }),
      onEnd: () => doc.endGesture(),
      onCommit: (v: number) => doc.apply({ ...doc.config, model: setPath(doc.config.model, p.path, v / k) }, `Change ${p.label.toLowerCase()}`),
    };
  }

  function hardMin(p: NumberParam): number | undefined {
    return p.hardMin === undefined ? undefined : p.hardMin * conv(p.unit);
  }
  function hardMax(p: NumberParam): number | undefined {
    return p.hardMax === undefined ? undefined : p.hardMax * conv(p.unit);
  }

  function setVector(xPath: string, yPath: string | null, x: number, y: number) {
    const entries: [string, unknown][] = [[xPath, x]];
    if (yPath) entries.push([yPath, y]);
    return { ...doc.config, model: setPaths(doc.config.model, entries) };
  }

  const solvers: { value: SolverMethod; label: string }[] = [
    { value: "auto", label: "Automatic" },
    { value: "rk4", label: "Runge–Kutta 4" },
    { value: "adaptive_rk45", label: "Adaptive RK45" },
    { value: "velocity_verlet", label: "Velocity Verlet" },
    { value: "symplectic_euler", label: "Symplectic Euler" },
    { value: "analytical", label: "Exact (analytical)" },
    { value: "boris", label: "Boris (charged particles)" },
  ];

  function isOpen(id: string): boolean {
    return open[id] ?? true;
  }
</script>

{#snippet paramRow(p: Param)}
  {#if p.kind === "number"}
    <NumberField {...numberProps(p)} value={getNumber(model, p.path) * conv(p.unit)} log={p.log} hardMin={hardMin(p)} hardMax={hardMax(p)} presets={p.presets} />
  {:else if p.kind === "optional"}
    {@const raw = getPath(model, p.path)}
    {@const on = typeof raw === "number"}
    <div class="optional">
      <label class="check">
        <input
          type="checkbox"
          checked={on}
          onchange={(e) =>
            doc.apply(
              { ...doc.config, model: setPath(doc.config.model, p.path, (e.currentTarget as HTMLInputElement).checked ? p.defaultValue : null) },
              `${(e.currentTarget as HTMLInputElement).checked ? "Add" : "Remove"} ${p.label.toLowerCase()}`
            )}
        />
        <span>{p.label}</span>
      </label>
      {#if on}
        <NumberField {...numberProps(p)} label="Height" value={(raw as number) * conv(p.unit)} />
      {/if}
    </div>
  {:else if p.kind === "toggle"}
    <label class="check" title={p.hint}>
      <input
        type="checkbox"
        checked={Boolean(getPath(model, p.path))}
        onchange={(e) => doc.apply({ ...doc.config, model: setPath(doc.config.model, p.path, (e.currentTarget as HTMLInputElement).checked) }, `Change ${p.label.toLowerCase()}`)}
      />
      <span>{p.label}</span>
    </label>
  {:else if p.kind === "choice"}
    {@const current = p.get(model)}
    <div class="choice">
      <span class="choice-label">{p.label}</span>
      {#if p.options.length <= 3 && p.options.every((o) => o.label.length <= 12)}
        <div class="seg" role="group" aria-label={p.label}>
          {#each p.options as o (o.value)}
            <button type="button" class="seg-item" aria-pressed={current === o.value} onclick={() => current !== o.value && doc.apply({ ...doc.config, model: p.set(doc.config.model, o.value) }, `Change ${p.label.toLowerCase()}`)}>{o.label}</button>
          {/each}
        </div>
      {:else}
        <select
          aria-label={p.label}
          value={current}
          onchange={(e) => doc.apply({ ...doc.config, model: p.set(doc.config.model, (e.currentTarget as HTMLSelectElement).value) }, `Change ${p.label.toLowerCase()}`)}
        >
          {#each p.options as o (o.value)}
            <option value={o.value}>{o.label}</option>
          {/each}
        </select>
      {/if}
    </div>
  {/if}
{/snippet}

<aside class="inspector" aria-label="Inspector">
  <header class="head">
    <div class="titles">
      <input
        class="name"
        type="text"
        aria-label="Simulation name"
        value={doc.config.name}
        onchange={(e) => doc.rename((e.currentTarget as HTMLInputElement).value)}
        onkeydown={(e) => {
          if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
        }}
      />
      <span class="kind">{view.title}</span>
    </div>
    {#if standalone}
    <div class="head-actions">
      <div class="menu-anchor">
        <button
          type="button"
          class="btn-ghost text-btn"
          aria-haspopup="menu"
          aria-expanded={presetsOpen}
          disabled={presets.length === 0}
          title={presets.length ? "Start from a prepared example" : "No examples for this model"}
          onclick={() => (presetsOpen = !presetsOpen)}
        >
          Examples <Icons name="chevron-down" size={10} />
        </button>
        {#if presetsOpen}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="menu examples" role="menu" tabindex="-1" onmouseleave={() => (presetsOpen = false)}>
            {#each presets as p (p.id)}
              <button
                type="button"
                role="menuitem"
                class="menu-item example"
                onclick={() => {
                  presetsOpen = false;
                  doc.openPreset(p);
                }}
              >
                <span class="ex-title">{p.title}</span>
                <span class="ex-desc">{p.description}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <button type="button" class="btn-ghost icon-btn" title="Reset all values to this model's defaults" aria-label="Reset to defaults" onclick={() => doc.resetModel()}>
        <Icons name="reset" size={14} />
      </button>
    </div>
    {/if}
  </header>

  {#if bodies.length > 1}
    <div class="objects" role="listbox" aria-label="Objects">
      {#each bodies as b (b.id)}
        <button
          type="button"
          role="option"
          class="object"
          aria-selected={b.index === bodyIndex}
          onclick={() => (doc.selectedBody = b.index)}
        >
          <span class="dot" style={`background: ${bodyColor(b.slot, theme.resolvedDark)}`}></span>
          <span class="obj-name">{b.name}</span>
        </button>
      {/each}
      {#if view.bodyList}
        {@const bl = view.bodyList}
        <div class="obj-actions">
          <button type="button" class="btn-ghost icon-btn" aria-label="Add object" title="Add object" disabled={bodies.length >= bl.max} onclick={() => doc.apply({ ...doc.config, model: bl.add(doc.config.model) }, "Add object")}>
            <Icons name="plus" size={13} />
          </button>
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label={`Remove ${bodies[bodyIndex]?.name ?? "object"}`}
            title="Remove selected object"
            disabled={bodies.length <= bl.min}
            onclick={() => {
              doc.apply({ ...doc.config, model: bl.remove(doc.config.model, bodyIndex) }, "Remove object");
              doc.selectedBody = Math.max(0, bodyIndex - 1);
            }}
          >
            <Icons name="trash" size={13} />
          </button>
        </div>
      {/if}
    </div>
  {/if}

  <div class="scroll">
    {@render top?.()}
    {#if vectors.length}
      <Disclosure title="Initial conditions" bind:open={() => isOpen("ic"), (v) => (open.ic = v)}>
        {#each vectors as v (v.id)}
          <VectorField
            param={v}
            x={getNumber(model, v.xPath)}
            y={v.yPath ? getNumber(model, v.yPath) : 0}
            onBegin={(label) => doc.beginGesture(label)}
            onPreview={(x, y) => doc.preview(setVector(v.xPath, v.yPath, x, y))}
            onEnd={() => doc.endGesture()}
            onCommit={(x, y, label) => doc.apply(setVector(v.xPath, v.yPath, x, y), label)}
          />
        {/each}
      </Disclosure>
    {/if}

    {#each sections as s (s.id)}
      <Disclosure title={s.title} bind:open={() => isOpen(s.id), (v) => (open[s.id] = v)}>
        {#each s.params as p, i (p.kind === "choice" ? p.id : `${p.path}-${i}`)}
          {@render paramRow(p)}
        {/each}
      </Disclosure>
    {/each}

    <Disclosure title={standalone ? "Time" : "Solver"} bind:open={() => isOpen("time"), (v) => (open.time = v)}>
      {#if standalone}
      <NumberField
        label="Duration"
        sym={{ base: "t", sub: "end" }}
        unit="s"
        value={duration}
        min={0.1}
        max={Math.max(30, Math.ceil(duration * 2))}
        step={0.1}
        digits={2}
        hardMin={0.05}
        hardMax={600}
        onBegin={() => doc.beginGesture("Change duration")}
        onPreview={(v) => doc.preview({ ...doc.config, time: { type: "uniform", t0_s: doc.t0, t_end_s: doc.t0 + Math.max(0.05, v), sample_dt_s: doc.config.time.type === "uniform" ? doc.config.time.sample_dt_s : 0.01 } })}
        onEnd={() => {
          doc.endGesture();
          doc.setDuration(doc.tEnd - doc.t0);
        }}
        onCommit={(v) => doc.setDuration(v)}
      />
      {/if}
      <div class="choice">
        <span class="choice-label">Integrator</span>
        <select aria-label="Integrator" value={doc.config.solver?.method ?? "auto"} onchange={(e) => doc.setSolver((e.currentTarget as HTMLSelectElement).value as SolverMethod)}>
          {#each solvers as s (s.value)}
            <option value={s.value}>{s.label}</option>
          {/each}
        </select>
      </div>
    </Disclosure>

    {#if diag}
      <Disclosure title="Accuracy" bind:open={() => open.diag ?? false, (v) => (open.diag = v)}>
        <dl class="diag">
          <dt>Method</dt>
          <dd>{solvers.find((s) => s.value === diag.solver_used)?.label ?? diag.solver_used}{diag.analytical ? " (exact)" : ""}</dd>
          <dt>Physics step</dt>
          <dd class="num">{(diag.physics_dt_s * 1000).toPrecision(3)} ms · {diag.substeps_taken.toLocaleString()} steps</dd>
          {#if diag.conservation.energy_expected_conserved}
            <dt>Energy drift</dt>
            <dd class="num">{diag.conservation.relative_energy_drift === null ? "—" : `${(diag.conservation.relative_energy_drift * 100).toPrecision(2)} %`}</dd>
          {/if}
          {#if diag.conservation.momentum_expected_conserved}
            <dt>Momentum drift</dt>
            <dd class="num">{diag.conservation.max_momentum_drift_kg_m_s.toExponential(1).replace("-", "−")} kg·m/s</dd>
          {/if}
        </dl>
        {#each diag.warnings as w, i (i)}
          <p class="warning"><Icons name="alert" size={12} /> {w.message}</p>
        {/each}
      </Disclosure>
    {/if}
  </div>
</aside>

<style>
  .inspector {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-width: 0;
    background: var(--bg-surface);
  }
  .head {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 10px 8px 10px 12px;
  }
  .titles {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    width: 100%;
    height: 24px;
    margin-left: -6px;
    padding: 0 5px;
    font-size: var(--text-md);
    font-weight: 600;
    border-color: transparent;
    background: transparent;
    box-shadow: none;
  }
  @media (hover: hover) {
    .name:hover:not(:focus) {
      background: var(--bg-hover);
    }
  }
  .kind {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .head-actions {
    display: flex;
    align-items: center;
    gap: 1px;
  }
  .text-btn {
    height: 26px;
    gap: 4px;
    font-size: var(--text-xs);
  }
  .menu-anchor {
    position: relative;
  }
  .examples {
    right: 0;
    top: calc(100% + 4px);
    width: 280px;
  }
  .example {
    height: auto;
    padding: 6px 8px;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    white-space: normal;
    text-align: left;
  }
  .ex-title {
    font-weight: 500;
  }
  .ex-desc {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .objects {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 0 8px 8px 8px;
  }
  .object {
    height: 24px;
    padding: 0 8px 0 6px;
    gap: 6px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    border-radius: var(--radius-sm);
  }
  .object[aria-selected="true"] {
    background: var(--bg-active);
    color: var(--text-primary);
  }
  @media (hover: hover) {
    .object:hover:not([aria-selected="true"]) {
      background: var(--bg-hover);
    }
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .obj-actions {
    margin-left: auto;
    display: flex;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 12px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .optional {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .choice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .choice-label {
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .choice select {
    height: 22px;
    max-width: 160px;
    font-size: var(--text-xs);
  }
  .diag {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin: 0;
    font-size: var(--text-xs);
  }
  .diag dt {
    color: var(--text-muted);
  }
  .diag dd {
    margin: 0;
    color: var(--text-primary);
    text-align: right;
  }
  .warning {
    display: flex;
    gap: 6px;
    margin: 0;
    font-size: var(--text-xs);
    color: var(--status-warn);
  }
</style>
