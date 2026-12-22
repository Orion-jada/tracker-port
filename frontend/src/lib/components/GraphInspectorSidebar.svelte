<script lang="ts">
  /**
   * Collapsible right-hand inspector sidebar for the enlarged Graph Inspector.
   * Presents pinned/hovered point diagnostics, two-point Δ comparisons, display
   * & measurement toggles, curve fit / interval controls, and manual axis bounds.
   */
  import type { FitModel } from "../adapter/types";
  import { isMeasurementQuantity, measureSpec, type MeasurementView } from "../measure/measurements";
  import { formatSig, formatWithSigma } from "../measure/uncertaintyFormat";
  import { detailStatusText } from "../plots/graphRenderer";
  import type { InspectedPoint, MissingDataNotice, PointComparison } from "../plots/inspection";
  import type { QuantityDef } from "../plots/metrics";
  import type { AxisLock, ViewportBounds } from "../plots/viewport";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import {
    curveFitEquationParts,
    formatCurveFitEquation,
    formatMinus,
    formatNum,
    studentFitError,
  } from "../utils/format";
  import { trackColor } from "../utils/palette";
  import AutoFitTable from "./AutoFitTable.svelte";
  import Icons from "./Icons.svelte";

  export interface SeriesToggleItem {
    id: string;
    label: string;
    color: string;
    visible: boolean;
  }

  interface Props {
    kind: "video" | "sim" | "compare";
    videoDoc?: LabSession | null;
    videoQuantity?: QuantityDef | null;
    xSymbol: string;
    ySymbol: string;
    xUnit: string;
    yUnit: string;
    /** Currently active inspected point (pinned A, else hovered). */
    activePoint: InspectedPoint | null;
    pinnedA: InspectedPoint | null;
    pinnedB: InspectedPoint | null;
    comparison: PointComparison | null;
    missingNotice: MissingDataNotice | null;
    /** Series visibility items (for simulation / compare multi-series plots). */
    seriesToggles?: SeriesToggleItem[];
    onToggleSeries?: (id: string) => void;
    /** Inspector display options */
    snapToPoints: boolean;
    showGrid: boolean;
    showMarkers: boolean;
    axisLock: AxisLock;
    viewport: ViewportBounds | null;
    impactCount: number;
    timePlot: boolean;
    onSnapChange: (v: boolean) => void;
    onGridChange: (v: boolean) => void;
    onMarkersChange: (v: boolean) => void;
    onAxisLockChange: (axis: "x" | "y", locked: boolean) => void;
    onApplyManualBounds: (bounds: ViewportBounds) => void;
    onResetView: () => void;
    onStepPoint: (dir: -1 | 1) => void;
    onJumpToPoint: (pt: InspectedPoint) => void;
    onCopyPoint: (pt: InspectedPoint) => void;
    onClearPins: () => void;
    onSwapPins: () => void;
    onCopyComparison: () => void;
    onApplyComparisonRange?: () => void;
  }

  let {
    kind,
    videoDoc = null,
    videoQuantity = null,
    xSymbol,
    ySymbol,
    xUnit,
    yUnit,
    activePoint,
    pinnedA,
    pinnedB,
    comparison,
    missingNotice,
    seriesToggles = [],
    onToggleSeries,
    snapToPoints,
    showGrid,
    showMarkers,
    axisLock,
    viewport,
    impactCount,
    timePlot,
    onSnapChange,
    onGridChange,
    onMarkersChange,
    onAxisLockChange,
    onApplyManualBounds,
    onResetView,
    onStepPoint,
    onJumpToPoint,
    onCopyPoint,
    onClearPins,
    onSwapPins,
    onCopyComparison,
    onApplyComparisonRange,
  }: Props = $props();

  let xMinText = $state("");
  let xMaxText = $state("");
  let yMinText = $state("");
  let yMaxText = $state("");
  let editingField = $state<"xMin" | "xMax" | "yMin" | "yMax" | null>(null);
  let boundsError = $state<string | null>(null);

  function fmtBound(v: number): string {
    if (!Number.isFinite(v)) return "";
    if (Math.abs(v) < 1e-12) return "0";
    const abs = Math.abs(v);
    if (abs >= 1e5 || abs < 1e-4) return v.toExponential(3);
    return String(Number(v.toPrecision(6)));
  }

  $effect(() => {
    if (!viewport) return;
    if (editingField !== "xMin") xMinText = fmtBound(viewport.xMin);
    if (editingField !== "xMax") xMaxText = fmtBound(viewport.xMax);
    if (editingField !== "yMin") yMinText = fmtBound(viewport.yMin);
    if (editingField !== "yMax") yMaxText = fmtBound(viewport.yMax);
  });

  function parseBound(raw: string): number | null {
    const cleaned = raw.trim().replace(/−/g, "-");
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  function commitBounds() {
    editingField = null;
    if (!viewport) return;
    const xMin = parseBound(xMinText);
    const xMax = parseBound(xMaxText);
    const yMin = parseBound(yMinText);
    const yMax = parseBound(yMaxText);
    if (xMin === null || xMax === null || yMin === null || yMax === null) {
      boundsError = "Enter finite numeric bounds.";
      return;
    }
    if (xMax <= xMin) {
      boundsError = "X max must be greater than X min.";
      return;
    }
    if (yMax <= yMin) {
      boundsError = "Y max must be greater than Y min.";
      return;
    }
    boundsError = null;
    onApplyManualBounds({ xMin, xMax, yMin, yMax });
  }

  function onBoundKey(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitBounds();
      (e.currentTarget as HTMLInputElement).blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      editingField = null;
      boundsError = null;
      if (viewport) {
        xMinText = fmtBound(viewport.xMin);
        xMaxText = fmtBound(viewport.xMax);
        yMinText = fmtBound(viewport.yMin);
        yMaxText = fmtBound(viewport.yMax);
      }
      (e.currentTarget as HTMLInputElement).blur();
    }
  }

  const measureApplicable = $derived(
    kind === "video" &&
      !!videoDoc &&
      !!videoQuantity &&
      videoDoc.analysisScope !== "system" &&
      isMeasurementQuantity(videoQuantity.id)
  );

  const fitApplies = $derived(
    kind === "video" &&
      !!videoDoc &&
      !!videoQuantity &&
      videoQuantity.fitTarget !== null &&
      !!videoDoc.snapshot.calibration
  );

  const activeFit = $derived(
    fitApplies &&
      videoDoc?.fitConfig.enabled &&
      videoDoc.curveFitResult &&
      videoQuantity &&
      videoDoc.curveFitResult.target === videoQuantity.fitTarget
      ? videoDoc.curveFitResult
      : null
  );

  const VIEWS: { id: MeasurementView; label: string }[] = [
    { id: "raw", label: "Raw" },
    { id: "smoothed", label: "Smoothed" },
    { id: "both", label: "Both" },
  ];

  const FIT_MODELS: { id: "off" | "Auto" | FitModel; label: string }[] = [
    { id: "off", label: "Off" },
    { id: "Auto", label: "Auto" },
    { id: "Linear", label: "Linear" },
    { id: "Quadratic", label: "Quad" },
    { id: "Sinusoidal", label: "Sine" },
  ];

  const autoFits = $derived(
    (fitApplies && videoDoc?.fitConfig.enabled && videoDoc.fitConfig.model === "Auto" ? videoDoc.autoFits : [])
      .filter((f) => f.fit.target === videoQuantity?.fitTarget)
      .map((fit) => ({
        fit,
        color: fit.key === "system" ? "var(--text-primary)" : trackColor(Number(fit.key), theme.resolvedDark),
      }))
  );

  function setFitModel(m: "off" | "Auto" | FitModel) {
    if (!videoDoc || !videoQuantity?.fitTarget) return;
    if (m === "off") {
      videoDoc.setFitConfig({ enabled: false });
    } else {
      videoDoc.setFitConfig({ enabled: true, target: videoQuantity.fitTarget, model: m });
    }
  }

  function statusSummary(pt: InspectedPoint): { text: string; warn: boolean } | null {
    if (!pt.status) return null;
    const kindTag = videoQuantity ? (measureSpec(videoQuantity.id)?.kind ?? "velocity") : "velocity";
    const text = detailStatusText({
      frame: pt.frame ?? 0,
      t_s: pt.t,
      raw: pt.rawY,
      estimate: pt.smoothedY,
      sigma: pt.sigmaY,
      status: pt.status,
      windowUsed: pt.windowUsed ?? 0,
      kind: kindTag,
    });
    return { text, warn: pt.status === "poor_fit" || pt.status === "missing" };
  }

  const displayFirst = $derived(
    videoDoc
      ? (videoDoc.fitConfig.first ??
        videoDoc.primarySeries?.samples.find((s) => s.position_m !== null)?.frame ??
        videoDoc.snapshot.clip.start)
      : 0
  );
  const displayLast = $derived(
    videoDoc
      ? (videoDoc.fitConfig.last ??
        videoDoc.primarySeries?.samples.filter((s) => s.position_m !== null).at(-1)?.frame ??
        videoDoc.snapshot.clip.end)
      : 0
  );
</script>

<aside class="sidebar" aria-label="Graph Inspector Controls">
  <!-- 1. Active / Pinned Measurement -->
  <section class="sec">
    <div class="sec-head">
      <h2 class="sec-title">
        {pinnedA ? "Pinned measurement" : "Measurement readout"}
      </h2>
      <div class="mini-actions">
        <button
          type="button"
          class="btn-ghost mini-icon"
          title="Previous measurement (←)"
          aria-label="Previous measurement"
          onclick={() => onStepPoint(-1)}
        >
          <Icons name="chevron-left" size={12} />
        </button>
        <button
          type="button"
          class="btn-ghost mini-icon"
          title="Next measurement (→)"
          aria-label="Next measurement"
          onclick={() => onStepPoint(1)}
        >
          <Icons name="chevron-right" size={12} />
        </button>
        {#if pinnedA || pinnedB}
          <button
            type="button"
            class="btn-ghost mini-text"
            title="Clear pinned points"
            onclick={onClearPins}
          >
            Clear
          </button>
        {/if}
      </div>
    </div>

    {#if missingNotice && !pinnedA}
      <p class="notice warn">{missingNotice.message}</p>
    {:else if activePoint}
      {@const st = statusSummary(activePoint)}
      <div class="point-head selectable">
        <span class="dot" style:background={activePoint.color}></span>
        <span class="track-name">{activePoint.trackName}</span>
        {#if activePoint.frame !== null}
          <span class="frame-tag num">Frame {activePoint.frame}</span>
        {:else}
          <span class="frame-tag num">#{activePoint.sampleIndex}</span>
        {/if}
      </div>

      <dl class="kv selectable">
        <div class="kv-row">
          <dt><span class="math">t</span></dt>
          <dd class="num">{formatMinus(activePoint.t, 4)} <span class="u">s</span></dd>
        </div>
        {#if xSymbol !== "t"}
          <div class="kv-row">
            <dt><span class="math">{xSymbol}</span></dt>
            <dd class="num">
              {activePoint.sigmaX !== null
                ? (formatWithSigma(activePoint.x, activePoint.sigmaX, 5)?.text ?? formatSig(activePoint.x, 5))
                : formatSig(activePoint.x, 5)}
              <span class="u">{xUnit}</span>
            </dd>
          </div>
        {/if}
        {#if activePoint.smoothedY !== null}
          {#if activePoint.rawY !== null}
            <div class="kv-row">
              <dt>Raw <span class="math">{ySymbol}</span></dt>
              <dd class="num">{formatSig(activePoint.rawY, 5)} <span class="u">{yUnit}</span></dd>
            </div>
          {/if}
          <div class="kv-row">
            <dt>Smoothed</dt>
            <dd class="num">
              {formatWithSigma(activePoint.smoothedY, activePoint.sigmaY, 5)?.text ??
                formatSig(activePoint.smoothedY, 5)}
              <span class="u">{yUnit}</span>
            </dd>
          </div>
        {:else}
          <div class="kv-row">
            <dt><span class="math">{ySymbol}</span></dt>
            <dd class="num">
              {formatWithSigma(activePoint.y, activePoint.sigmaY, 5)?.text ??
                formatSig(activePoint.y, 5)}
              <span class="u">{yUnit}</span>
            </dd>
          </div>
        {/if}
        {#if activePoint.sigmaY !== null}
          <div class="kv-row">
            <dt>±1<span class="math">σ</span></dt>
            <dd class="num">{formatSig(activePoint.sigmaY, 3)} <span class="u">{yUnit}</span></dd>
          </div>
        {/if}
        {#if activePoint.fitY !== null}
          <div class="kv-row">
            <dt>Fit</dt>
            <dd class="num">
              {formatSig(activePoint.fitY, 5)} <span class="u">{activePoint.fitUnit ?? yUnit}</span>
            </dd>
          </div>
          {#if activePoint.residual !== null}
            <div class="kv-row">
              <dt>Residual</dt>
              <dd class="num">
                {formatSig(activePoint.residual, 4)} <span class="u">{activePoint.fitUnit ?? yUnit}</span>
              </dd>
            </div>
          {/if}
        {/if}
      </dl>

      {#if st}
        <p class="status-line" class:warn={st.warn}>{st.text}</p>
      {/if}
      {#if activePoint.isImpactCandidate}
        <p class="status-line warn">Potential velocity change (inferred)</p>
      {/if}

      <div class="action-row">
        <button
          type="button"
          class="btn action-btn"
          title={activePoint.frame !== null ? `Jump video to frame ${activePoint.frame}` : "Seek simulation to this time"}
          onclick={() => onJumpToPoint(activePoint)}
        >
          <Icons name="jump" size={12} />
          <span>{activePoint.frame !== null ? `Frame ${activePoint.frame}` : "Seek time"}</span>
        </button>
        <button
          type="button"
          class="btn action-btn"
          title="Copy selected measurement values to clipboard"
          onclick={() => onCopyPoint(activePoint)}
        >
          <Icons name="copy" size={12} />
          <span>Copy</span>
        </button>
      </div>
    {:else}
      <p class="muted-note">Hover over the graph to inspect points, or click to pin a measurement.</p>
    {/if}
  </section>

  <!-- 2. Two-Point Difference & Secant Slope -->
  {#if comparison || pinnedB}
    <section class="sec">
      <div class="sec-head">
        <h2 class="sec-title">Difference (A → B)</h2>
        <div class="mini-actions">
          <button type="button" class="btn-ghost mini-text" title="Swap A and B" onclick={onSwapPins}>
            Swap
          </button>
          <button type="button" class="btn-ghost mini-text" title="Copy differences" onclick={onCopyComparison}>
            Copy
          </button>
        </div>
      </div>

      {#if comparison}
        <div class="ab-summary num selectable">
          <span>
            <strong>A</strong>
            {comparison.a.frame !== null ? `F${comparison.a.frame}` : `${formatMinus(comparison.a.t, 3)} s`}
          </span>
          <span class="sep">→</span>
          <span>
            <strong>B</strong>
            {comparison.b.frame !== null ? `F${comparison.b.frame}` : `${formatMinus(comparison.b.t, 3)} s`}
          </span>
        </div>
        <dl class="kv selectable">
          <div class="kv-row">
            <dt>Δ<span class="math">t</span></dt>
            <dd class="num">{formatSig(comparison.dt, 5)} <span class="u">s</span></dd>
          </div>
          {#if xSymbol !== "t"}
            <div class="kv-row">
              <dt>Δ<span class="math">{xSymbol}</span></dt>
              <dd class="num">{formatSig(comparison.dx, 5)} <span class="u">{xUnit}</span></dd>
            </div>
          {/if}
          <div class="kv-row">
            <dt>Δ<span class="math">{ySymbol}</span></dt>
            <dd class="num">{formatSig(comparison.dy, 5)} <span class="u">{yUnit}</span></dd>
          </div>
          <div class="kv-row emphasis">
            <dt>{comparison.slopeLabel}</dt>
            <dd class="num">
              {#if comparison.meaningfulSlope && comparison.slope !== null}
                {formatSig(comparison.slope, 5)}
                {#if comparison.slopeUnit}<span class="u">{comparison.slopeUnit}</span>{/if}
              {:else}
                <span class="muted">undefined</span>
              {/if}
            </dd>
          </div>
        </dl>
        {#if comparison.hasGapBetween}
          <p class="status-line warn">Missing frames lie between A and B.</p>
        {/if}
        {#if kind === "video" && onApplyComparisonRange && comparison.a.frame !== null && comparison.b.frame !== null && comparison.a.frame !== comparison.b.frame}
          <button type="button" class="btn full-btn" onclick={onApplyComparisonRange}>
            Apply A–B to curve fit &amp; interval
          </button>
        {/if}
      {/if}
    </section>
  {/if}

  <!-- 3. Display & Measurement View -->
  <section class="sec">
    <h2 class="sec-title">Display &amp; data</h2>

    {#if measureApplicable && videoDoc}
      <div class="control-row">
        <span class="row-label">Series</span>
        <div class="seg" role="group" aria-label="Measurement view">
          {#each VIEWS as v (v.id)}
            <button
              type="button"
              class="seg-item"
              aria-pressed={videoDoc.measurementView === v.id}
              onclick={() => videoDoc.setMeasurementView(v.id)}
            >
              {v.label}
            </button>
          {/each}
        </div>
      </div>

      <label class="toggle-row">
        <span>Show ±1<span class="math">σ</span> uncertainty</span>
        <input
          type="checkbox"
          checked={videoDoc.showUncertainty}
          onchange={(e) => videoDoc.setShowUncertainty(e.currentTarget.checked)}
        />
      </label>

      {#if timePlot}
        <label
          class="toggle-row"
          title="Display subtle dashed verticals at automatically inferred candidate velocity changes (tracks[].impact_frames). These are heuristic candidates, not confirmed collisions."
        >
          <span class="toggle-stack">
            <span>Potential impacts</span>
            <span class="sub-hint">
              {#if videoDoc.showImpactMarkers}
                {impactCount > 0 ? `${impactCount} candidate${impactCount === 1 ? "" : "s"} (inferred)` : "None detected"}
              {:else}
                Inferred velocity changes
              {/if}
            </span>
          </span>
          <input
            type="checkbox"
            checked={videoDoc.showImpactMarkers}
            onchange={(e) => videoDoc.setShowImpactMarkers(e.currentTarget.checked)}
          />
        </label>
      {/if}
    {/if}

    <label class="toggle-row">
      <span>Snap to data points</span>
      <input
        type="checkbox"
        checked={snapToPoints}
        onchange={(e) => onSnapChange(e.currentTarget.checked)}
      />
    </label>

    <label class="toggle-row">
      <span>Grid lines</span>
      <input
        type="checkbox"
        checked={showGrid}
        onchange={(e) => onGridChange(e.currentTarget.checked)}
      />
    </label>

    <label class="toggle-row">
      <span>Data point markers</span>
      <input
        type="checkbox"
        checked={showMarkers}
        onchange={(e) => onMarkersChange(e.currentTarget.checked)}
      />
    </label>
  </section>

  <!-- 4. Tracks / Series -->
  {#if kind === "video" && videoDoc && videoDoc.snapshot.tracks.length > 1}
    <section class="sec">
      <div class="sec-head">
        <h2 class="sec-title">Objects</h2>
        <div class="seg" role="group" aria-label="Track analysis scope">
          <button
            type="button"
            class="seg-item"
            aria-pressed={videoDoc.analysisScope === "single"}
            onclick={() => videoDoc.setAnalysisScope("single")}
          >
            Active
          </button>
          <button
            type="button"
            class="seg-item"
            aria-pressed={videoDoc.analysisScope === "compare"}
            onclick={() => videoDoc.setAnalysisScope("compare")}
          >
            Compare
          </button>
          <button
            type="button"
            class="seg-item"
            aria-pressed={videoDoc.analysisScope === "system"}
            onclick={() => videoDoc.setAnalysisScope("system")}
          >
            System
          </button>
        </div>
      </div>
      <div class="track-list">
        {#each videoDoc.snapshot.tracks as t (t.id)}
          {@const active =
            videoDoc.analysisScope === "single"
              ? videoDoc.activeTrackId === t.id
              : videoDoc.selectedTrackIds.includes(t.id)}
          <button
            type="button"
            class="track-row"
            aria-pressed={active}
            onclick={() => {
              if (videoDoc.analysisScope === "single") videoDoc.setActiveTrack(t.id);
              else videoDoc.toggleSelectedTrack(t.id);
            }}
          >
            <span class="dot" style:background={trackColor(t.id, theme.resolvedDark)}></span>
            <span class="track-row-name">{t.name}</span>
            <span class="track-row-meta num">{t.marks.length} pts</span>
          </button>
        {/each}
      </div>
    </section>
  {:else if seriesToggles.length > 1 && onToggleSeries}
    <section class="sec">
      <h2 class="sec-title">Series</h2>
      <div class="track-list">
        {#each seriesToggles as st (st.id)}
          <button
            type="button"
            class="track-row"
            aria-pressed={st.visible}
            onclick={() => onToggleSeries(st.id)}
          >
            <span class="dot" style:background={st.color}></span>
            <span class="track-row-name">{st.label}</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  <!-- 5. Curve Fit & Interval (Video Analysis) -->
  {#if kind === "video" && videoDoc && videoDoc.snapshot.calibration}
    <section class="sec">
      <div class="sec-head">
        <h2 class="sec-title">Curve fit &amp; interval</h2>
        {#if videoDoc.measurementView !== "raw"}
          <span class="sub-badge" title="Fits and interval mechanics always use the original experimental marks">
            Original data
          </span>
        {/if}
      </div>

      {#if fitApplies}
        <div class="seg fit-seg" role="group" aria-label="Fit model">
          {#each FIT_MODELS as m (m.id)}
            {@const pressed =
              m.id === "off"
                ? !videoDoc.fitConfig.enabled
                : videoDoc.fitConfig.enabled && videoDoc.fitConfig.model === m.id}
            <button
              type="button"
              class="seg-item"
              aria-pressed={pressed}
              onclick={() => setFitModel(m.id)}
            >
              {m.label}
            </button>
          {/each}
        </div>
      {/if}

      {#if timePlot}
        <div class="range-row">
          <span class="row-label">Frames</span>
          <input
            type="number"
            class="range-input"
            min={videoDoc.snapshot.clip.start}
            max={videoDoc.snapshot.clip.end}
            value={displayFirst}
            aria-label="Selection start frame"
            onchange={(e) => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v)) videoDoc.setSelectionRange(Math.round(v), displayLast);
            }}
          />
          <span class="sep">–</span>
          <input
            type="number"
            class="range-input"
            min={videoDoc.snapshot.clip.start}
            max={videoDoc.snapshot.clip.end}
            value={displayLast}
            aria-label="Selection end frame"
            onchange={(e) => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v)) videoDoc.setSelectionRange(displayFirst, Math.round(v));
            }}
          />
          <button
            type="button"
            class="btn-ghost mini-text"
            title="Reset range to all marked frames"
            onclick={() => videoDoc.resetRangeToAllMarks()}
          >
            All
          </button>
        </div>
      {/if}

      {#if fitApplies && videoDoc.fitConfig.enabled}
        <label class="toggle-row">
          <span>Show residuals</span>
          <input
            type="checkbox"
            checked={videoDoc.fitConfig.showResiduals}
            onchange={(e) => videoDoc.setFitConfig({ showResiduals: e.currentTarget.checked })}
          />
        </label>

        {#if autoFits.length > 0}
          <div class="fit-box">
            <AutoFitTable fits={autoFits} onSeek={(frame) => videoDoc.seekFrame(frame)} />
          </div>
        {:else if activeFit}
          <div class="fit-box selectable">
            <div class="fit-eq" role="math" aria-label={formatCurveFitEquation(activeFit)}>
              {#each curveFitEquationParts(activeFit) as part, i (i)}
                {#if part.kind === "var"}<span class="math">{part.text}</span>{:else if part.kind === "num"}<span class="num">{part.text}</span>{:else if part.kind === "sup"}<sup>{part.text}</sup>{:else if part.kind === "sub"}<sub>{part.text}</sub>{:else}{part.text}{/if}
              {/each}
            </div>
            <div class="fit-stats num">
              {#if activeFit.model === "Quadratic"}
                <span>2c₂ = {formatMinus(activeFit.second_derivative ?? 2 * activeFit.c2, 4)} {activeFit.curvature_unit}</span>
              {:else if activeFit.model === "Linear"}
                <span>c₁ = {formatMinus(activeFit.c1, 4)} {activeFit.slope_unit}</span>
              {:else if activeFit.model === "Sinusoidal"}
                <span>f = {formatNum(activeFit.frequency_hz, 4)} Hz</span>
              {/if}
              <span>RMS = {formatNum(activeFit.rms, 4)} {activeFit.unit}</span>
              {#if activeFit.r_squared !== null}
                <span>R² = {formatNum(activeFit.r_squared, 5)}</span>
              {/if}
              <span>n = {activeFit.count}</span>
            </div>
          </div>
        {:else if videoDoc.fitError}
          <p class="status-line warn">{studentFitError(videoDoc.fitError)}</p>
        {/if}
      {/if}
    </section>
  {/if}

  <!-- 6. Axis Bounds & Locking -->
  <section class="sec">
    <div class="sec-head">
      <h2 class="sec-title">Axes &amp; bounds</h2>
      <button type="button" class="btn-ghost mini-text" title="Fit all data (0)" onclick={onResetView}>
        Fit all
      </button>
    </div>

    <div class="axis-group">
      <div class="axis-head">
        <span class="axis-name">
          <span class="math">{xSymbol}</span>
          {#if xUnit}<span class="u">({xUnit})</span>{/if}
        </span>
        <button
          type="button"
          class="btn-ghost lock-btn"
          aria-pressed={axisLock.x}
          title={axisLock.x ? "Unlock horizontal axis" : "Lock horizontal axis during navigation"}
          onclick={() => onAxisLockChange("x", !axisLock.x)}
        >
          <Icons name={axisLock.x ? "lock" : "unlock"} size={11} />
          <span>{axisLock.x ? "Locked" : "Lock"}</span>
        </button>
      </div>
      <div class="bounds-pair">
        <label class="bound-field">
          <span>Min</span>
          <input
            type="text"
            inputmode="decimal"
            class="num"
            aria-label="X axis minimum"
            bind:value={xMinText}
            onfocus={() => (editingField = "xMin")}
            onblur={commitBounds}
            onkeydown={onBoundKey}
          />
        </label>
        <label class="bound-field">
          <span>Max</span>
          <input
            type="text"
            inputmode="decimal"
            class="num"
            aria-label="X axis maximum"
            bind:value={xMaxText}
            onfocus={() => (editingField = "xMax")}
            onblur={commitBounds}
            onkeydown={onBoundKey}
          />
        </label>
      </div>
    </div>

    <div class="axis-group">
      <div class="axis-head">
        <span class="axis-name">
          <span class="math">{ySymbol}</span>
          {#if yUnit}<span class="u">({yUnit})</span>{/if}
        </span>
        <button
          type="button"
          class="btn-ghost lock-btn"
          aria-pressed={axisLock.y}
          title={axisLock.y ? "Unlock vertical axis" : "Lock vertical axis during navigation"}
          onclick={() => onAxisLockChange("y", !axisLock.y)}
        >
          <Icons name={axisLock.y ? "lock" : "unlock"} size={11} />
          <span>{axisLock.y ? "Locked" : "Lock"}</span>
        </button>
      </div>
      <div class="bounds-pair">
        <label class="bound-field">
          <span>Min</span>
          <input
            type="text"
            inputmode="decimal"
            class="num"
            aria-label="Y axis minimum"
            bind:value={yMinText}
            onfocus={() => (editingField = "yMin")}
            onblur={commitBounds}
            onkeydown={onBoundKey}
          />
        </label>
        <label class="bound-field">
          <span>Max</span>
          <input
            type="text"
            inputmode="decimal"
            class="num"
            aria-label="Y axis maximum"
            bind:value={yMaxText}
            onfocus={() => (editingField = "yMax")}
            onblur={commitBounds}
            onkeydown={onBoundKey}
          />
        </label>
      </div>
    </div>

    {#if boundsError}
      <p class="status-line warn">{boundsError}</p>
    {/if}
  </section>
</aside>

<style>
  .sidebar {
    width: 280px;
    flex: 0 0 280px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--bg-chrome);
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
  }

  .sec {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 11px 12px;
    border-bottom: 1px solid var(--border);
  }

  .sec:last-child {
    border-bottom: none;
  }

  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .sec-title {
    margin: 0;
    font-size: var(--text-2xs);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .mini-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .mini-icon {
    width: 20px;
    min-width: 20px;
    height: 20px;
    padding: 0;
  }

  .mini-text {
    height: 20px;
    min-width: 0;
    padding: 0 6px;
    font-size: var(--text-2xs);
  }

  .point-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .track-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .frame-tag {
    margin-left: auto;
    font-weight: 500;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .kv {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .kv-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--text-xs);
    line-height: 1.4;
  }

  .kv-row dt {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .kv-row dd {
    margin: 0;
    color: var(--text-primary);
    text-align: right;
    white-space: nowrap;
  }

  .kv-row.emphasis dd {
    font-weight: 600;
  }

  .u {
    color: var(--text-muted);
    font-weight: 400;
  }

  .muted {
    color: var(--text-muted);
  }

  .status-line {
    margin: 0;
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    line-height: 1.35;
  }

  .status-line.warn,
  .notice.warn {
    color: var(--status-warn);
  }

  .notice {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.4;
  }

  .muted-note {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
    line-height: 1.4;
  }

  .action-row {
    display: flex;
    gap: 6px;
    margin-top: 2px;
  }

  .action-btn {
    flex: 1;
    height: 24px;
    padding: 0 8px;
    font-size: var(--text-xs);
  }

  .full-btn {
    width: 100%;
    height: 24px;
    font-size: var(--text-xs);
    margin-top: 2px;
  }

  .ab-summary {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .ab-summary strong {
    color: var(--text-primary);
    margin-right: 3px;
  }

  .sep {
    color: var(--text-muted);
  }

  .control-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .row-label {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 22px;
    font-size: var(--text-xs);
    color: var(--text-primary);
  }

  .toggle-stack {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .sub-hint {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .sub-badge {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .track-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .track-row {
    height: 24px;
    padding: 0 6px;
    justify-content: flex-start;
    gap: 7px;
    font-size: var(--text-xs);
    color: var(--text-muted);
    border-radius: var(--radius-xs);
  }

  .track-row[aria-pressed="true"] {
    color: var(--text-primary);
    background: var(--bg-hover);
  }

  .track-row[aria-pressed="false"] .dot {
    opacity: 0.3;
  }

  .track-row-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .track-row-meta {
    margin-left: auto;
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .fit-seg {
    width: 100%;
  }

  .fit-seg .seg-item {
    flex: 1;
    padding: 0 4px;
  }

  .range-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .range-input {
    width: 54px;
    height: var(--control-h-sm);
    padding: 0 6px;
    font-size: var(--text-xs);
    text-align: right;
  }

  .fit-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    cursor: text;
  }

  .fit-eq {
    font-size: var(--text-xs);
    color: var(--text-primary);
    line-height: 1.4;
    word-break: break-word;
  }

  .fit-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    font-size: var(--text-2xs);
    color: var(--text-secondary);
  }

  .axis-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .axis-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .axis-name {
    font-size: var(--text-xs);
    color: var(--text-primary);
  }

  .lock-btn {
    height: 20px;
    min-width: 0;
    padding: 0 6px;
    gap: 4px;
    font-size: var(--text-2xs);
  }

  .bounds-pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }

  .bound-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .bound-field input {
    width: 100%;
    height: var(--control-h-sm);
    padding: 0 6px;
    font-size: var(--text-xs);
    text-align: right;
  }
</style>
