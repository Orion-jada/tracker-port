<script lang="ts">
  import type { CurveFit, FitModel } from "../adapter/types";
  import { QUANTITY_MAP, type QuantityId } from "../plots/metrics";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import {
    curveFitEquationParts,
    fitTargetSymbol,
    formatCurveFitEquation,
    formatMinus,
    formatNum,
    studentAnalysisError,
    studentFitError,
  } from "../utils/format";

  import { trackColor } from "../utils/palette";
  import AutoFitTable from "./AutoFitTable.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  /** Below this width the band uses its compact tier (keep in step with the @container rules). */
  const COMPACT_W = 600;
  let width = $state(0);
  const compact = $derived(width > 0 && width < COMPACT_W);

  const markedFrames = $derived(
    doc.primarySeries?.samples.filter((s) => s.position_m !== null).map((s) => s.frame) ?? []
  );

  const displayFirst = $derived(doc.fitConfig.first ?? markedFrames[0] ?? doc.snapshot.clip.start);
  const displayLast = $derived(
    doc.fitConfig.last ?? markedFrames[markedFrames.length - 1] ?? doc.snapshot.clip.end
  );

  const targetSym = $derived(fitTargetSymbol(doc.fitConfig.target));

  /** Curve fits apply to position, velocity, polar angle and angular velocity vs time. */
  const fitApplies = $derived(QUANTITY_MAP[doc.primaryQuantity].fitTarget !== null);

  function targetQuantityId(): QuantityId {
    switch (doc.fitConfig.target) {
      case "X":
        return "x_t";
      case "Y":
        return "y_t";
      case "Vx":
        return "vx_t";
      case "Vy":
        return "vy_t";
      case "Angle":
        return "angle_t";
      case "Omega":
        return "omega_t";
    }
  }

  /** The frame range drives the interval, and the fit once a model applies to this graph. */
  const showRange = $derived(
    doc.inspectorTab === "interval" || (doc.fitConfig.enabled && fitApplies)
  );

  /**
   * Nothing to fit or measure until the analysed objects have marks; the graph above
   * already says what to do. Read from the marks themselves so the band does not
   * flicker while a series query is in flight.
   */
  const hasMarks = $derived(
    doc.snapshot.tracks.some((t) => doc.activeQueryTrackIds.includes(t.id) && t.marks.length > 0)
  );

  /** The graph is showing smoothed values; fits and intervals still use the original marks. */
  const smoothingShown = $derived(doc.measurementView !== "raw");

  /** Frames the interval results actually use, when they differ from the chosen range. */
  const intervalShift = $derived.by(() => {
    const eff = doc.effectiveIntervalRange;
    if (!eff || !doc.intervalResult) return null;
    return eff.first !== displayFirst || eff.last !== displayLast ? eff : null;
  });

  /** Hero readout for Polynomial (2c₂ or c₁ with SE) or Sinusoidal (frequency f in Hz). */
  const hero = $derived.by(() => {
    const fit = doc.curveFitResult;
    if (!fit) return null;
    if (fit.model === "Sinusoidal") {
      return {
        value: fit.frequency_hz,
        se: null as number | null,
        unit: "Hz",
      };
    }
    if (fit.model === "Quadratic") {
      return {
        value: fit.second_derivative ?? 2 * fit.c2,
        se: fit.second_derivative_se,
        unit: fit.curvature_unit,
      };
    }
    return {
      value: fit.c1,
      se: fit.slope_se,
      unit: fit.slope_unit,
    };
  });

  const autoFits = $derived(
    (doc.fitConfig.model === "Auto" ? doc.autoFits : [])
      .filter((f) => f.fit.target === doc.fitConfig.target)
      .map((fit) => ({ fit, color: autoFitSwatch(fit.key) }))
  );

  function autoFitSwatch(key: string): string {
    return key === "system" ? "var(--text-primary)" : trackColor(Number(key), theme.resolvedDark);
  }

  function setModel(mode: "off" | FitModel | "Auto") {
    if (mode === "off") {
      doc.setFitConfig({ enabled: false });
    } else {
      doc.setFitConfig({ enabled: true, model: mode });
    }
  }

  const TABS = [
    { id: "fit", label: "Curve fit" },
    { id: "interval", label: "Interval" },
  ] as const;

  /** Arrow keys, Home and End move between the two mode tabs. */
  function onTabKey(e: KeyboardEvent) {
    const order = TABS.map((t) => t.id);
    const i = order.indexOf(doc.inspectorTab);
    let next: (typeof order)[number] | null = null;
    if (e.key === "ArrowRight") next = order[(i + 1) % order.length]!;
    else if (e.key === "ArrowLeft") next = order[(i - 1 + order.length) % order.length]!;
    else if (e.key === "Home") next = order[0]!;
    else if (e.key === "End") next = order[order.length - 1]!;
    if (!next) return;
    e.preventDefault();
    doc.inspectorTab = next;
    const list = (e.currentTarget as HTMLElement).parentElement;
    list?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  }

  function openObjects(editTrackId?: number) {
    window.dispatchEvent(new CustomEvent("tracker:open-objects", { detail: { editTrackId } }));
  }
</script>

{#snippet vec(p: { x: number; y: number }, unit: string, digits = 3)}
  <span class="vec">
    <span class="comp"><span class="math c">x</span><span class="num">{formatMinus(p.x, digits)}</span></span>
    <span class="comp"
      ><span class="math c">y</span><span class="num">{formatMinus(p.y, digits)}</span><span class="unit"
        >{unit}</span
      ></span
    >
  </span>
{/snippet}

{#snippet heroLabel(fit: CurveFit)}
  {#if fit.model === "Sinusoidal"}
    Frequency <span class="math">f</span> (<span class="math">T</span> = <span class="num"
      >{formatNum(fit.period_s, 3)}</span
    > s)
  {:else if fit.model === "Quadratic"}
    {#if fit.target === "X" || fit.target === "Y"}
      Acceleration <span class="math">a</span><sub>{fit.target.toLowerCase()}</sub> = 2<span class="math">c</span
      ><sub>2</sub>
    {:else if fit.target === "Angle"}
      Angular acc. <span class="math">α</span> = 2<span class="math">c</span><sub>2</sub>
    {:else}
      Curvature 2<span class="math">c</span><sub>2</sub>
    {/if}
  {:else if fit.target === "X" || fit.target === "Y"}
    Velocity <span class="math">v</span><sub>{fit.target.toLowerCase()}</sub> = <span class="math">c</span><sub>1</sub>
  {:else if fit.target === "Vx" || fit.target === "Vy"}
    Acceleration <span class="math">a</span><sub>{fit.target === "Vx" ? "x" : "y"}</sub> = <span class="math">c</span
    ><sub>1</sub>
  {:else if fit.target === "Angle"}
    Angular vel. <span class="math">ω</span> = <span class="math">c</span><sub>1</sub>
  {:else}
    Angular acc. <span class="math">α</span> = <span class="math">c</span><sub>1</sub>
  {/if}
{/snippet}

{#snippet heroValue(h: { value: number; se: number | null; unit: string })}
  <span class="hero-num num">{formatMinus(h.value, 3)}</span>
  {#if h.se !== null}
    <span class="hero-se num">± {formatNum(h.se, 3)}</span>
  {/if}
  <span class="hero-unit">{h.unit}</span>
{/snippet}

{#snippet equation(fit: CurveFit)}
  {@const sym = fitTargetSymbol(fit.target)}
  <div class="equation" role="math" aria-label={formatCurveFitEquation(fit)}>
    {#each curveFitEquationParts(fit) as part, i (i)}
      {#if part.kind === "var"}<span class="math">{part.text}</span>{:else if part.kind === "num"}<span
          class="num">{part.text}</span
        >{:else if part.kind === "sup"}<sup>{part.text}</sup>{:else if part.kind === "sub"}<sub>{part.text}</sub
        >{:else}{part.text}{/if}
    {/each}
  </div>
  <div class="stats">
    {#if fit.model === "Sinusoidal"}
      <span><span class="math">A</span> = <span class="num">{formatNum(fit.amplitude, 3)}</span> {fit.unit}</span>
      <span class="dot" aria-hidden="true">·</span>
      <span><span class="math">ω</span> = <span class="num">{formatNum(fit.omega_rad_s, 3)}</span> rad/s</span>
      <span class="dot" aria-hidden="true">·</span>
      <span><span class="math">R</span><sup>2</sup> = <span class="num">{formatNum(fit.r_squared, 4)}</span></span>
      {#if fit.at_search_limit}
        <span class="dot" aria-hidden="true">·</span>
        <span class="status warn">At search limit</span>
      {/if}
    {:else}
      {#if fit.model === "Quadratic"}
        <span
          >Slope(<span class="math">t</span><sub>ref</sub>) =
          <span class="num">{formatMinus(fit.c1, 3)}</span> {fit.slope_unit}</span
        >
      {:else}
        <span
          ><span class="math">{sym.base}</span>{#if sym.sub}<sub>{sym.sub}</sub>{/if}(<span class="math">t</span
          ><sub>ref</sub>) = <span class="num">{formatMinus(fit.c0, 4)}</span> {fit.unit}</span
        >
      {/if}
      {#if fit.r_squared !== null}
        <span class="dot" aria-hidden="true">·</span>
        <span><span class="math">R</span><sup>2</sup> = <span class="num">{formatNum(fit.r_squared, 4)}</span></span>
      {/if}
    {/if}
    <span class="dot" aria-hidden="true">·</span>
    <span>RMS <span class="num">{formatNum(fit.rms, 4)}</span> {fit.unit}</span>
    <span class="dot" aria-hidden="true">·</span>
    <span><span class="math">n</span> = <span class="num">{fit.count}</span></span>
  </div>
{/snippet}

<!-- With no scale, no marks or no series (e.g. a system without masses) there is nothing to fit
     or measure: the band collapses entirely and the graph says what to do -->
{#if doc.snapshot.calibration && hasMarks && !doc.analysisError}
  <section
    class="inspector"
    class:compact
    aria-label="Curve Fit and Interval Analysis"
    data-tutorial-target="inspector"
    bind:clientWidth={width}
  >
    <div class="controls">
      <div class="tabs mode-tabs" role="tablist" aria-label="Analysis mode">
        {#each TABS as tab (tab.id)}
          <button
            type="button"
            role="tab"
            data-tab={tab.id}
            aria-selected={doc.inspectorTab === tab.id}
            class="tab-item mode-tab"
            onmousedown={(e) => e.preventDefault()}
            onclick={() => (doc.inspectorTab = tab.id)}
            onkeydown={onTabKey}
          >
            <span class="tab-text" data-text={tab.label}>{tab.label}</span>
          </button>
        {/each}
      </div>

      {#if doc.inspectorTab === "fit"}
        <span class="vsep" aria-hidden="true"></span>
        <div class="seg model-seg" role="group" aria-label="Curve fit model">
          <button
            type="button"
            class="seg-item"
            aria-pressed={!doc.fitConfig.enabled}
            onclick={() => setModel("off")}
          >
            None
          </button>
          <button
            type="button"
            class="seg-item"
            title="Find rest, steady motion, pushes and collisions for every object shown"
            aria-pressed={doc.fitConfig.enabled && doc.fitConfig.model === "Auto"}
            onclick={() => setModel("Auto")}
          >
            Auto
          </button>
          <button
            type="button"
            class="seg-item"
            aria-pressed={doc.fitConfig.enabled && doc.fitConfig.model === "Linear"}
            onclick={() => setModel("Linear")}
          >
            Linear
          </button>
          <button
            type="button"
            class="seg-item"
            aria-pressed={doc.fitConfig.enabled && doc.fitConfig.model === "Quadratic"}
            onclick={() => setModel("Quadratic")}
          >
            Quadratic
          </button>
          <button
            type="button"
            class="seg-item"
            aria-pressed={doc.fitConfig.enabled && doc.fitConfig.model === "Sinusoidal"}
            onclick={() => setModel("Sinusoidal")}
          >
            Sinusoidal
          </button>
        </div>

        {#if doc.fitConfig.enabled && fitApplies}
          {#if compact}
            <!-- Narrow band: the same toggle as an icon so the row stays on one line -->
            <button
              type="button"
              class="btn-ghost icon-btn resid-btn"
              aria-label="Residuals"
              aria-pressed={doc.fitConfig.showResiduals}
              title={doc.fitConfig.showResiduals ? "Hide residuals" : "Show residuals"}
              onclick={() => doc.setFitConfig({ showResiduals: !doc.fitConfig.showResiduals })}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M1.5 8h13M4 8V4.5M8 8v4M12 8V5.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
                <circle cx="4" cy="4" r="1.4" fill="currentColor" />
                <circle cx="8" cy="12" r="1.4" fill="currentColor" />
                <circle cx="12" cy="5.5" r="1.4" fill="currentColor" />
              </svg>
            </button>
          {:else}
            <label class="check">
              <input
                type="checkbox"
                checked={doc.fitConfig.showResiduals}
                onchange={(e) => doc.setFitConfig({ showResiduals: e.currentTarget.checked })}
              />
              <span>Residuals</span>
            </label>
          {/if}
        {/if}
      {/if}

      {#if showRange}
        <div class="range" title="Drag across the graph to choose frames">
          <span class="range-label">Frames</span>
          <input
            type="number"
            class="frame-num"
            min={doc.snapshot.clip.start}
            max={doc.snapshot.clip.end}
            value={displayFirst}
            aria-label="Interval start frame"
            onchange={(e) => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v)) doc.setSelectionRange(Math.round(v), displayLast);
            }}
          />
          <span class="range-dash" aria-hidden="true">–</span>
          <input
            type="number"
            class="frame-num"
            min={doc.snapshot.clip.start}
            max={doc.snapshot.clip.end}
            value={displayLast}
            aria-label="Interval end frame"
            onchange={(e) => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v)) doc.setSelectionRange(displayFirst, Math.round(v));
            }}
          />
          <button
            type="button"
            class="btn-ghost all-btn"
            title="Reset range to all marked frames"
            onclick={() => doc.resetRangeToAllMarks()}
          >
            All
          </button>
        </div>
      {/if}
    </div>

    {#if smoothingShown}
      <!-- The graph may show smoothed values; this band never uses them -->
      <p class="source-note">
        {doc.inspectorTab === "fit"
          ? "Fits use the original measurements, not smoothed values."
          : "Intervals use the original measurements."}
      </p>
    {/if}

    {#if doc.inspectorTab === "fit"}
      {#if !fitApplies}
        <div class="body note-row">
          <p class="note">
            Curve fits apply to <span class="math">x</span>, <span class="math">y</span>,
            <span class="math">v</span><sub>x</sub>, <span class="math">v</span><sub>y</sub>,
            <span class="math">θ</span> or <span class="math">ω</span> vs time.
          </p>
          <button
            type="button"
            class="btn-ghost note-btn"
            onclick={() => doc.setPrimaryQuantity(targetQuantityId())}
          >
            <span
              >Show <span class="math">{targetSym.base}</span>{#if targetSym.sub}<sub
                  >{targetSym.sub}</sub
                >{/if}(<span class="math">t</span>)</span
            >
          </button>
        </div>
      {:else if !doc.fitConfig.enabled}
        <p class="body note">
          Choose a model to fit <span class="math">{targetSym.base}</span>{#if targetSym.sub}<sub
              >{targetSym.sub}</sub
            >{/if}(<span class="math">t</span>), then drag across the graph to pick the frames.
        </p>
      {:else if autoFits.length > 0}
        <div class="body auto-body">
          <AutoFitTable fits={autoFits} onSeek={(frame) => doc.seekFrame(frame)} />
        </div>
      {:else if doc.curveFitResult && hero}
        {@const fit = doc.curveFitResult}
        {#if compact}
          <div class="body fit-result compact-result">
            <div class="hero inline">
              <span class="hero-label">{@render heroLabel(fit)}</span>
              <span class="hero-value">{@render heroValue(hero)}</span>
            </div>
            <details class="eq-details">
              <summary class="eq-summary">
                Equation
                <svg class="chev" width="10" height="10" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M6 3.5 10.5 8 6 12.5"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </summary>
              <div class="eq-block">{@render equation(fit)}</div>
            </details>
          </div>
        {:else}
          <div class="body fit-result">
            <div class="hero">
              <div class="hero-label">{@render heroLabel(fit)}</div>
              <div class="hero-value">{@render heroValue(hero)}</div>
            </div>
            <div class="eq-block">{@render equation(fit)}</div>
          </div>
        {/if}
      {:else if doc.fitError}
        <p class="body note">{studentFitError(doc.fitError)}</p>
      {/if}
    {:else}
      {#if intervalShift}
        <p class="range-note">
          Velocity needs a neighbouring frame on each side, so results use frames
          <span class="num">{intervalShift.first}–{intervalShift.last}</span>.
        </p>
      {/if}

      {#if doc.intervalResult}
        {@const iv = doc.intervalResult}
        {@const hasMass = !!(iv.impulse_kg_m_s && iv.average_force_n)}
        <dl class="body interval-grid">
          <div class="item">
            <dt>Interval</dt>
            <dd>
              Δ<span class="math">t</span> = <span class="num">{formatNum(iv.duration_s, 3)}</span><span
                class="unit">s</span
              >
            </dd>
          </div>
          <div
            class="item"
            title="∫v dt = ({formatMinus(iv.velocity_integral_m.x, 3)}, {formatMinus(
              iv.velocity_integral_m.y,
              3
            )}) m"
          >
            <dt>Displacement</dt>
            <dd>{@render vec(iv.displacement_m, "m")}</dd>
          </div>
          <div class="item">
            <dt>Average velocity</dt>
            <dd>{@render vec(iv.average_velocity_m_s, "m/s")}</dd>
          </div>
          <div class="item">
            <dt>Average acceleration</dt>
            <dd>{@render vec(iv.average_acceleration_m_s2, "m/s²")}</dd>
          </div>
          {#if iv.impulse_kg_m_s && iv.average_force_n}
            <div class="item">
              <dt>Impulse <span class="math">J</span> = Δ<span class="math">p</span></dt>
              <dd>{@render vec(iv.impulse_kg_m_s, "kg·m/s")}</dd>
            </div>
            <div class="item">
              <dt>Average net force</dt>
              <dd>{@render vec(iv.average_force_n, "N")}</dd>
            </div>
            <div class="item">
              <dt>Δ<span class="math">K</span></dt>
              <dd><span class="num">{formatMinus(iv.kinetic_change_j, 4)}</span><span class="unit">J</span></dd>
            </div>
          {/if}
        </dl>
        {#if !hasMass}
          <div class="body note-row mass-row">
            <p class="note">
              Give {doc.activeTrack?.name ?? "the object"} a mass to see impulse, force and Δ<span
                class="math">K</span
              >.
            </p>
            {#if doc.analysisScope !== "system" && doc.activeTrack}
              {@const trackId = doc.activeTrack.id}
              <button type="button" class="btn-ghost note-btn" onclick={() => openObjects(trackId)}>
                Set mass…
              </button>
            {/if}
          </div>
        {/if}
      {:else if doc.intervalError}
        <p class="body note">{studentAnalysisError(doc.intervalError)}</p>
      {:else}
        <p class="body note">Mark at least 4 frames in a row to measure an interval.</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .inspector {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
    border-top: 1px solid var(--border);
    container-type: inline-size;
    container-name: inspector;
  }

  /* --- Row 1: mode tabs | model, residuals, frame range ------------------- */
  .controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 10px;
    min-height: 36px;
    /* The first tab's text lines up with the results below (12px) */
    padding: 7px 8px 7px 6px;
  }

  /* Quiet text tabs: weight and color mark the selected mode, no fill */
  .mode-tabs {
    gap: 0;
  }

  .mode-tabs .mode-tab {
    padding: 0 6px;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-secondary);
    background: none;
  }

  @media (hover: hover) {
    .mode-tabs .mode-tab:hover:not(:disabled) {
      color: var(--text-primary);
      background: none;
    }
  }

  .mode-tabs .mode-tab[aria-selected="true"] {
    color: var(--text-primary);
    font-weight: 600;
    background: none;
  }

  /* Reserve the semibold width so the row does not shift when the tab changes */
  .tab-text {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
  }

  .tab-text::after {
    content: attr(data-text) / "";
    height: 0;
    overflow: hidden;
    visibility: hidden;
    font-weight: 600;
    pointer-events: none;
  }

  .model-seg .seg-item {
    padding: 0 7px;
  }

  .check {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .range {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }

  .range-label {
    margin-right: 2px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .frame-num {
    width: 44px;
    height: var(--control-h-sm);
    padding: 0 6px;
    font-size: var(--text-xs);
    text-align: right;
  }

  .range-dash {
    color: var(--text-muted);
  }

  .all-btn {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 6px;
    font-size: var(--text-xs);
  }

  .resid-btn {
    width: var(--control-h-sm);
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0;
  }

  /* Narrow band: one row, tighter controls, no "Frames" word, Residuals as an icon */
  @container inspector (max-width: 599px) {
    .controls {
      flex-wrap: nowrap;
      gap: 6px;
      padding: 7px 8px;
    }

    .mode-tabs .mode-tab {
      padding: 0 4px;
    }

    .model-seg .seg-item {
      padding: 0 5px;
    }

    .range {
      gap: 2px;
    }

    .range-label {
      display: none;
    }

    .frame-num {
      width: 38px;
      padding: 0 5px;
    }

    .all-btn {
      padding: 0 5px;
    }
  }

  /* A very narrow panel cannot hold the row: the frame range takes a second line */
  @container inspector (max-width: 449px) {
    .controls {
      flex-wrap: wrap;
    }

    .range {
      margin-left: 0;
    }
  }

  /* --- Below the controls ------------------------------------------------- */
  .body {
    margin: 0;
    padding: 0 12px 12px;
  }

  /* A long list of motions scrolls, so the graph keeps its height */
  .auto-body {
    max-height: 150px;
    overflow-y: auto;
  }

  .fit-result {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 8px 28px;
    -webkit-user-select: text;
    user-select: text;
    cursor: text;
  }

  .hero {
    display: flex;
    flex-direction: column;
    gap: 1px;
    flex-shrink: 0;
  }

  .hero-label {
    font-size: var(--text-xs);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .hero-value {
    display: flex;
    align-items: baseline;
    gap: 5px;
    white-space: nowrap;
  }

  .hero-num {
    font-size: 22px;
    font-weight: 600;
    line-height: 28px;
    letter-spacing: -0.01em;
    color: var(--text-primary);
  }

  .hero-se {
    font-size: var(--text-md);
    color: var(--text-secondary);
  }

  .hero-unit {
    font-size: var(--text-md);
    color: var(--text-secondary);
  }

  /* Compact: label and value share one baseline; the equation folds away */
  .compact-result {
    position: relative;
    display: block;
    padding-bottom: 10px;
  }

  .hero.inline {
    flex-direction: row;
    align-items: baseline;
    flex-wrap: wrap;
    column-gap: 10px;
    padding-right: 84px;
  }

  .hero.inline .hero-num {
    font-size: 20px;
    line-height: 26px;
  }

  .eq-summary {
    position: absolute;
    /* Shares a baseline with the hero label */
    top: 5px;
    right: 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: var(--control-h-sm);
    padding: 0 6px;
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    list-style: none;
    cursor: default;
    -webkit-user-select: none;
    user-select: none;
  }

  .eq-summary::-webkit-details-marker {
    display: none;
  }

  @media (hover: hover) {
    .eq-summary:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
  }

  .eq-details[open] .eq-summary {
    color: var(--text-primary);
  }

  .chev {
    flex-shrink: 0;
  }

  .eq-details[open] .chev {
    transform: rotate(90deg);
  }

  .eq-details .eq-block {
    padding: 6px 0 0;
  }

  .eq-block {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 1 1 260px;
    padding-bottom: 3px;
  }

  .equation {
    font-size: var(--text-md);
    color: var(--text-primary);
    line-height: 18px;
  }

  .equation .num {
    font-variant-numeric: tabular-nums;
  }

  .equation .math {
    font-size: 14.5px;
  }

  .stats {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 6px;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .stats .num {
    color: var(--text-secondary);
  }

  .stats .math {
    font-size: 12.5px;
  }

  .stats .dot {
    color: var(--text-muted);
  }

  sub {
    font-size: 0.72em;
    line-height: 0;
    vertical-align: -0.25em;
  }

  sup {
    font-size: 0.72em;
    line-height: 0;
    vertical-align: 0.5em;
  }

  /* --- Data source -------------------------------------------------------- */
  /* One quiet line under the controls while the graph shows smoothed values */
  .source-note {
    margin: -3px 0 0;
    padding: 0 12px 6px;
    font-size: var(--text-xs);
    color: var(--text-muted);
    text-wrap: pretty;
  }

  /* --- Interval ----------------------------------------------------------- */
  .range-note {
    margin: -2px 0 0;
    padding: 0 12px 8px;
    text-wrap: pretty;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .interval-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 20px;
    -webkit-user-select: text;
    user-select: text;
    cursor: text;
  }

  .item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  dt {
    height: 15px;
    font-size: var(--text-xs);
    line-height: 15px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  dt .math {
    font-size: 12.5px;
  }

  dd {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-primary);
    white-space: nowrap;
  }

  dd .num {
    font-variant-numeric: tabular-nums;
  }

  .vec {
    display: inline-flex;
    align-items: baseline;
    gap: 10px;
  }

  .comp {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
  }

  .comp .unit {
    margin-left: 0;
  }

  .comp .c {
    font-size: 12.5px;
    color: var(--text-muted);
  }

  .unit {
    margin-left: 4px;
    color: var(--text-secondary);
  }

  /* --- Guidance ----------------------------------------------------------- */
  .note {
    margin: 0;
    text-wrap: pretty;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .note .math,
  .note-btn .math {
    font-size: 12.5px;
  }

  .note-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    column-gap: 6px;
    padding-bottom: 8px;
  }

  .mass-row {
    margin-top: -2px;
  }

  .note-btn {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 6px;
    margin-left: -2px;
    gap: 0;
    font-size: var(--text-xs);
    color: var(--text-primary);
  }
</style>
