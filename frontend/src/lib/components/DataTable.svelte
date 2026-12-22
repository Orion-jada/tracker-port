<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { MeasurementRow } from "../adapter/types";
  import {
    estimateValue,
    lengthUnitLabel,
    rawValue,
    sigmaValue,
    STATUS_HELP,
    quantityStatus,
    statusText,
    trackRows,
    type LengthUnit,
    type MeasureSpec,
    type MeasurementStatus,
  } from "../measure/measurements";
  import { formatSig, formatWithSigma } from "../measure/uncertaintyFormat";
  import { prefs, type TableGroup } from "../state/prefs.svelte";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { formatMinus, frameTimeDisplay } from "../utils/format";
  import { confidenceColor } from "../utils/palette";
  import { QUANTITY_MAP } from "../plots/metrics";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  let wrapperEl: HTMLDivElement | null = null;
  /** True while the table is scrolled sideways: the sticky frame column then shows its edge. */
  let scrolledX = $state(false);

  // Without a scale only the pixel marks and the (pixel) measurement view are available
  const effectiveGroup = $derived<TableGroup>(
    doc.snapshot.calibration
      ? prefs.tableGroup
      : prefs.tableGroup === "smoothed"
        ? "smoothed"
        : "pixels"
  );

  const smoothedGroup = $derived(effectiveGroup === "smoothed");

  // Choosing the group does not run a query by itself. Later edits, object and scope
  // changes refresh the view through refreshAnalysis(), so only the switch is tracked.
  $effect(() => {
    if (!smoothedGroup) return;
    const session = doc;
    untrack(() => {
      if (session.measurementsWanted) void session.refreshMeasurements();
    });
  });

  // Scroll active row into view cleanly when frame steps, and when the rows change
  // (another group, or smoothed rows arriving after the frame was chosen)
  $effect(() => {
    const frame = doc.currentFrame;
    void effectiveGroup;
    void (smoothedGroup ? smoothedRows.length : 0);
    if (!wrapperEl) return;
    const wrapper = wrapperEl;
    void tick().then(() => {
      const row = wrapper.querySelector<HTMLElement>(`tr[data-frame="${frame}"]`);
      row?.scrollIntoView({ block: "nearest" });
    });
  });

  // The same range the graph draws: the Interval tab's range, or the fit range on a position graph
  const rangeBounds = $derived.by(() => {
    const { first, last } = doc.fitConfig;
    if (first === null || last === null) return null;
    const shown =
      doc.inspectorTab === "interval" ||
      (doc.fitConfig.enabled && QUANTITY_MAP[doc.primaryQuantity].fitTarget !== null);
    return shown ? { first, last } : null;
  });

  const pixelRows = $derived.by(() => {
    const { start, end, stride } = doc.snapshot.clip;
    const track = doc.activeTrack;
    const markMap = new Map(track?.marks.map((m) => [m.frame, m.pixel]) ?? []);
    const rows: { frame: number; t_s: number; x_px: number | null; y_px: number | null; score: number | null }[] = [];
    for (let f = start; f <= end; f += stride) {
      const px = markMap.get(f);
      const score = track?.automatic[String(f)] ?? null;
      rows.push({
        frame: f,
        t_s: frameTimeDisplay(f, doc.snapshot.clip, doc.media),
        x_px: px?.x ?? null,
        y_px: px?.y ?? null,
        score,
      });
    }
    return rows;
  });

  const hasAutoScores = $derived(
    Object.keys(doc.activeTrack?.automatic ?? {}).length > 0
  );

  /** Dynamics needs the active object's mass; without it every value is blank. */
  const needsMass = $derived(
    effectiveGroup === "dynamics" &&
      doc.analysisScope !== "system" &&
      !!doc.activeTrack &&
      doc.activeTrack.mass_kg === null
  );

  function openObjects(editTrackId?: number) {
    window.dispatchEvent(new CustomEvent("tracker:open-objects", { detail: { editTrackId } }));
  }

  function groupDisabled(id: TableGroup): boolean {
    return !doc.snapshot.calibration && id !== "pixels" && id !== "smoothed";
  }

  function chooseGroup(id: TableGroup): void {
    prefs.tableGroup = id;
    doc.tutorialActivity.changedTableGroup = true;
  }

  const GROUPS: { id: TableGroup; label: string; title?: string }[] = [
    { id: "kinematics", label: "Kinematics" },
    { id: "dynamics", label: "Dynamics" },
    { id: "rotation", label: "Rotation" },
    {
      id: "smoothed",
      label: "Smoothed",
      title: "Raw and smoothed velocity and acceleration with ±1σ estimates",
    },
    { id: "all", label: "All" },
    { id: "pixels", label: "Pixels" },
  ];

  // --- Smoothed group: the Rust measurement view, one component at a time ----------

  /** One component keeps raw and smoothed columns side by side in a 520–700 px panel. */
  let component = $state<"x" | "y">("y");

  /** Rows of the active object in the latest response (null until it arrives). */
  const measuredRows = $derived(smoothedGroup ? trackRows(doc.measurements, doc.activeTrackId) : null);

  /** Units follow the response: px, px/s, px/s² until the clip has a scale. */
  const lengthUnit = $derived<LengthUnit>(
    doc.measurements?.length_unit ?? (doc.snapshot.calibration ? "m" : "px")
  );

  /** Fixed decimals when no ±1σ sets the rounding (as in the Kinematics and Pixels groups). */
  const DIGITS: Record<LengthUnit, { pos: number; vel: number; acc: number }> = {
    m: { pos: 4, vel: 3, acc: 3 },
    px: { pos: 2, vel: 2, acc: 1 },
  };

  interface ValueCell {
    /** Rounded value, or the whole "(v ± σ) × 10ⁿ" text when a shared exponent is needed. */
    value: string;
    /** Rounded ±1σ without the sign; null when there is none (never shown as ± 0). */
    sigma: string | null;
    /** A raw value standing in for the estimate: Rust withheld smoothing on this frame. */
    held: boolean;
    title: string | null;
  }

  interface SmoothedRow {
    frame: number;
    t_s: number;
    status: MeasurementStatus;
    statusLabel: string;
    statusTitle: string;
    position: ValueCell | null;
    vRaw: number | null;
    velocity: ValueCell | null;
    aRaw: number | null;
    acceleration: ValueCell | null;
  }

  function statusLabel(row: MeasurementRow): string {
    switch (row.status) {
      case "fit":
        return `fit ${row.window_used}`;
      case "poor_fit":
        return "kept raw";
      case "edge":
        return "edge";
      case "unverified":
        return "unverified";
      case "missing":
        return "—";
    }
  }

  /** Why the smoothed column repeats the raw value on this frame, or null when it doesn't. */
  function heldTitle(row: MeasurementRow): string | null {
    switch (row.status) {
      case "poor_fit":
        return "Smoothing withheld: the local fit did not match (collision?) — raw value shown";
      case "edge":
        return "Too close to a segment edge to smooth — raw value shown";
      case "unverified":
        return "Noise could not be verified, so nothing was smoothed — raw value shown";
      default:
        return null;
    }
  }

  /**
   * Smoothed-group numbers: plain decimals, and "4.80 × 10⁵" (as beside ± σ values) where the
   * other groups would print "4.80e+5".
   */
  function sciText(value: number, digits: number): string {
    const a = Math.abs(value);
    const roundsToZero = a < 0.5 * Math.pow(10, -digits);
    if (!roundsToZero && (a >= 1e5 || a < 1e-3)) return formatSig(value, 3);
    return formatMinus(value, digits);
  }

  function valueCell(
    value: number | null,
    sigma: number | null,
    digits: number,
    withSigma: boolean,
    held: string | null = null
  ): ValueCell | null {
    if (value === null) return null;
    if (held !== null) return { value: sciText(value, digits), sigma: null, held: true, title: held };
    if (withSigma && sigma !== null) {
      const f = formatWithSigma(value, sigma);
      if (f) {
        return f.exponent === null
          ? { value: f.value, sigma: f.sigma, held: false, title: null }
          : { value: f.text, sigma: null, held: false, title: null };
      }
    }
    return { value: sciText(value, digits), sigma: null, held: false, title: null };
  }

  /** Built from the response, component and ±1σ choice only: stepping frames never rebuilds it. */
  const smoothedRows = $derived.by((): SmoothedRow[] => {
    if (!measuredRows) return [];
    const axis = component;
    const withSigma = doc.showUncertainty;
    const d = DIGITS[lengthUnit];
    const pos: MeasureSpec = { kind: "position", axis, trajectory: false };
    const vel: MeasureSpec = { kind: "velocity", axis, trajectory: false };
    const acc: MeasureSpec = { kind: "acceleration", axis, trajectory: false };
    const out: SmoothedRow[] = [];
    for (const r of measuredRows) {
      if (r.status === "missing") continue;
      const held = heldTitle(r);
      out.push({
        frame: r.frame,
        t_s: r.t_s,
        status: r.status,
        statusLabel: statusLabel(r),
        statusTitle: `Velocity: ${statusText(r)}. Acceleration: ${statusText(r, "acceleration")}. ${STATUS_HELP[r.status]}`,
        position: valueCell(rawValue(r, pos), sigmaValue(r, pos), d.pos, withSigma),
        vRaw: rawValue(r, vel),
        velocity: valueCell(
          estimateValue(r, vel),
          sigmaValue(r, vel),
          d.vel,
          withSigma,
          quantityStatus(r, "velocity") === "fit" ? null : held
        ),
        aRaw: rawValue(r, acc),
        acceleration: valueCell(estimateValue(r, acc), sigmaValue(r, acc), d.acc, withSigma, held),
      });
    }
    return out;
  });

  const unitLabels = $derived({
    pos: lengthUnitLabel(lengthUnit, 0),
    vel: lengthUnitLabel(lengthUnit, 1),
    acc: lengthUnitLabel(lengthUnit, 2),
  });

  /** Frame, t, position, 2 × velocity, 2 × acceleration, status and the filler. */
  const SMOOTHED_COLS = 9;

  /** The export writes these objects (each analyzed on its own); one needs marks. */
  const smoothingExportable = $derived(
    doc.measurementExportTrackIds.some(
      (id) => (doc.snapshot.tracks.find((t) => t.id === id)?.marks.length ?? 0) > 0
    )
  );
</script>

<!-- Reads and copies as "vx (m/s)"; the parentheses are in the text but take no space -->
{#snippet colHead(sym: string, unit: string, sub: string | null = null, abs = false)}
  <th scope="col">
    <span class="sym"
      >{#if abs}|{/if}<span class="math">{sym}</span>{#if abs}|{/if}{#if sub}<sub>{sub}</sub>{/if}</span
    ><span class="paren">{" ("}</span><span class="u">{unit}</span><span class="paren">)</span>
  </th>
{/snippet}

<!-- The same idiom with a qualifier: reads and copies as "vy smoothed (m/s)" -->
{#snippet measHead(sym: string, unit: string, sub: string | null, qual: string | null, title: string)}
  <th scope="col" {title}>
    <span class="sym"><span class="math">{sym}</span>{#if sub}<sub>{sub}</sub>{/if}</span
    >{#if qual}<span class="qual">{" " + qual}</span>{/if}<span class="paren">{" ("}</span><span class="u"
      >{unit}</span
    ><span class="paren">)</span>
  </th>
{/snippet}

<!-- A position or smoothed value; "± σ" only when Rust gave one -->
{#snippet measCell(c: ValueCell | null)}
  {#if c === null}
    <td class="nil">–</td>
  {:else if c.held}
    <td class="held" title={c.title}><span class="held-mark" aria-hidden="true"></span>{c.value}</td>
  {:else}
    <td>{c.value}{#if c.sigma !== null}<span class="pm">{` ± ${c.sigma}`}</span>{/if}</td>
  {/if}
{/snippet}

{#snippet cell(v: number | null | undefined, digits: number)}
  {#if v === null || v === undefined || !Number.isFinite(v)}
    <td class="nil">–</td>
  {:else}
    <td>{formatMinus(v, digits)}</td>
  {/if}
{/snippet}

{#snippet sciCell(v: number | null | undefined, digits: number)}
  {#if v === null || v === undefined || !Number.isFinite(v)}
    <td class="nil">–</td>
  {:else}
    <td>{sciText(v, digits)}</td>
  {/if}
{/snippet}

{#snippet scoreCell(score: number | null)}
  {#if score !== null}
    <td class="score">
      <span class="score-dot" style="background: {confidenceColor(score, theme.resolvedDark)};"></span
      >{(score * 100).toFixed(0)}%
    </td>
  {:else}
    <td class="nil">–</td>
  {/if}
{/snippet}

<div class="table-shell" data-tutorial-target="table">
  <div class="table-header">
    <div class="tabs" role="group" aria-label="Table column groups">
      {#each GROUPS as g (g.id)}
        <button
          type="button"
          class="tab-item"
          aria-pressed={effectiveGroup === g.id}
          disabled={groupDisabled(g.id)}
          title={g.title}
          onclick={() => chooseGroup(g.id)}
        >
          {g.label}
        </button>
      {/each}
    </div>
    <!-- The same choice as a select where the panel is too narrow for the tabs -->
    <select
      class="group-select"
      aria-label="Table column group"
      value={effectiveGroup}
      onchange={(e) => chooseGroup(e.currentTarget.value as TableGroup)}
    >
      {#each GROUPS as g (g.id)}
        <option value={g.id} disabled={groupDisabled(g.id)}>{g.label}</option>
      {/each}
    </select>

    {#if smoothedGroup}
      <div class="header-tools">
        <div class="seg comp-seg" role="group" aria-label="Component">
          {#each ["x", "y"] as const as c (c)}
            <button
              type="button"
              class="seg-item"
              aria-pressed={component === c}
              title="Show the {c} components"
              onclick={() => (component = c)}
            >
              <span class="math">{c}</span>
            </button>
          {/each}
        </div>
        <label class="check" title="Show ±1σ estimates in the table and on the graph">
          <input
            type="checkbox"
            checked={doc.showUncertainty}
            onchange={(e) => doc.setShowUncertainty(e.currentTarget.checked)}
          />
          <span>±1σ</span>
        </label>
        <button
          type="button"
          class="btn-ghost copy-btn export-btn"
          aria-label="Export CSV with smoothing and ±1σ…"
          title="Export raw and smoothed values with ±1σ to CSV"
          disabled={!smoothingExportable}
          onclick={() => void doc.exportCsv(true)}
        >
          <Icons name="export" size={13} />
          <span class="btn-label">Export…</span>
        </button>
      </div>
    {:else if doc.snapshot.calibration}
      <button
        type="button"
        class="btn-ghost copy-btn"
        title="Copy CSV data to clipboard"
        onclick={() => void doc.copyCsvToClipboard()}
      >
        <Icons name="copy" size={13} />
        <span>Copy CSV</span>
      </button>
    {/if}
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="table-wrapper"
    class:scrolled-x={scrolledX}
    bind:this={wrapperEl}
    role="region"
    aria-label="Experiment measurement table"
    aria-busy={smoothedGroup && doc.measurementsLoading}
    tabindex="0"
    onscroll={(e) => {
      const next = e.currentTarget.scrollLeft > 0;
      if (next !== scrolledX) scrolledX = next;
    }}
  >
    {#if needsMass && doc.activeTrack}
      {@const track = doc.activeTrack}
      <div class="mass-hint">
        <span>Give {track.name} a mass to see momentum and energy.</span>
        <button type="button" class="btn-ghost hint-btn" onclick={() => openObjects(track.id)}>
          Set mass…
        </button>
      </div>
    {/if}
    {#if smoothedGroup && doc.analysisScope === "system" && doc.activeTrack}
      <!-- The other groups show the system here; smoothing is computed per object -->
      <div class="mass-hint">
        <span>Smoothing is per object. Showing {doc.activeTrack.name}.</span>
      </div>
    {/if}
    <table
      class:smoothed={smoothedGroup}
      class:stale={smoothedGroup && doc.measurementsLoading && smoothedRows.length > 0}
    >
      <caption class="sr-only">
        {#if smoothedGroup}
          Raw and smoothed {component} components for {doc.activeTrack?.name ?? doc.title}
        {:else}
          Measurements for {doc.title}
        {/if}
      </caption>
      <thead>
        <tr>
          <th scope="col" class="sticky-col">Frame</th>
          {@render colHead("t", "s")}
          {#if effectiveGroup === "pixels"}
            {@render colHead("x", "px")}
            {@render colHead("y", "px")}
            {#if hasAutoScores}
              <th scope="col">Auto</th>
            {/if}
          {:else if smoothedGroup}
            {@render measHead(
              component,
              unitLabels.pos,
              null,
              null,
              (doc.showUncertainty ? "Marked position with its ±1σ estimate" : "Marked position (never smoothed)") +
                (lengthUnit === "px"
                  ? ". In pixels from the frame's bottom-left corner, y up (the Pixels group uses image coordinates, y down)"
                  : "")
            )}
            {@render measHead("v", unitLabels.vel, component, "raw", "Raw velocity from neighboring marks")}
            {@render measHead(
              "v",
              unitLabels.vel,
              component,
              "smoothed",
              doc.showUncertainty ? "Smoothed velocity with its ±1σ estimate" : "Smoothed velocity"
            )}
            {@render measHead("a", unitLabels.acc, component, "raw", "Raw acceleration from neighboring marks")}
            {@render measHead(
              "a",
              unitLabels.acc,
              component,
              "smoothed",
              doc.showUncertainty ? "Smoothed acceleration with its ±1σ estimate" : "Smoothed acceleration"
            )}
            <th scope="col" class="status-col" title="How each smoothed value was found">Smoothing</th>
          {:else}
            {#if effectiveGroup === "kinematics" || effectiveGroup === "all"}
              {@render colHead("x", "m")}
              {@render colHead("y", "m")}
              {@render colHead("v", "m/s", "x")}
              {@render colHead("v", "m/s", "y")}
              {@render colHead("a", "m/s²", "x")}
              {@render colHead("a", "m/s²", "y")}
              {@render colHead("v", "m/s", null, true)}
            {/if}
            {#if effectiveGroup === "dynamics" || effectiveGroup === "all"}
              {@render colHead("p", "kg·m/s", "x")}
              {@render colHead("p", "kg·m/s", "y")}
              {@render colHead("K", "J")}
              {@render colHead("L", "kg·m²/s")}
            {/if}
            {#if effectiveGroup === "rotation" || effectiveGroup === "all"}
              {@render colHead("θ", "rad")}
              {@render colHead("ω", "rad/s")}
              {@render colHead("α", "rad/s²")}
            {/if}
            {#if hasAutoScores && doc.analysisScope === "single"}
              <th scope="col">Auto</th>
            {/if}
          {/if}
          <th class="fill" aria-hidden="true"></th>
        </tr>
      </thead>
      <tbody>
        {#if effectiveGroup === "pixels"}
          {#each pixelRows as row (row.frame)}
            <tr
              data-frame={row.frame}
              class:active={row.frame === doc.currentFrame}
              class:hovered={row.frame === doc.hoveredFrame}
              onclick={() => doc.seekFrame(row.frame, "full")}
              onmouseenter={() => (doc.hoveredFrame = row.frame)}
              onmouseleave={() => {
                if (doc.hoveredFrame === row.frame) doc.hoveredFrame = null;
              }}
            >
              <th scope="row" class="sticky-col">{row.frame}</th>
              {@render cell(row.t_s, 3)}
              {@render cell(row.x_px, 2)}
              {@render cell(row.y_px, 2)}
              {#if hasAutoScores}
                {@render scoreCell(row.score)}
              {/if}
              <td class="fill" aria-hidden="true"></td>
            </tr>
          {/each}
        {:else if smoothedGroup}
          {#if smoothedRows.length > 0}
            {#each smoothedRows as row (row.frame)}
              <tr
                data-frame={row.frame}
                class:active={row.frame === doc.currentFrame}
                class:hovered={row.frame === doc.hoveredFrame}
                class:out-of-range={rangeBounds !== null &&
                  (row.frame < rangeBounds.first || row.frame > rangeBounds.last)}
                class:poor-fit={row.status === "poor_fit"}
                onclick={() => doc.seekFrame(row.frame, "full")}
                onmouseenter={() => (doc.hoveredFrame = row.frame)}
                onmouseleave={() => {
                  if (doc.hoveredFrame === row.frame) doc.hoveredFrame = null;
                }}
              >
                <th scope="row" class="sticky-col">{row.frame}</th>
                {@render cell(row.t_s, 3)}
                {@render measCell(row.position)}
                {@render sciCell(row.vRaw, DIGITS[lengthUnit].vel)}
                {@render measCell(row.velocity)}
                {@render sciCell(row.aRaw, DIGITS[lengthUnit].acc)}
                {@render measCell(row.acceleration)}
                <td
                  class="status-col"
                  class:quiet={row.status !== "fit" && row.status !== "poor_fit"}
                  title={row.statusTitle}>{row.statusLabel}</td
                >
                <td class="fill" aria-hidden="true"></td>
              </tr>
            {/each}
          {:else}
            {@const track = doc.activeTrack}
            <tr class="msg-row">
              <td class="msg" colspan={SMOOTHED_COLS}>
                {#if !track}
                  Choose an object to see its smoothed values.
                {:else if track.marks.length === 0}
                  Mark {track.name} to see raw and smoothed values.
                {:else if doc.measurementsLoading}
                  Calculating…
                {:else if doc.measurementsError}
                  <span class="status warn">{doc.measurementsError}</span>
                {:else if measuredRows === null}
                  Calculating…
                {:else}
                  No marks inside the clip for {track.name}.
                {/if}
              </td>
            </tr>
          {/if}
        {:else if doc.primarySeries}
          {#each doc.primarySeries.samples as s (s.frame)}
            {@const score = doc.activeTrack?.automatic[String(s.frame)] ?? null}
            <tr
              data-frame={s.frame}
              class:active={s.frame === doc.currentFrame}
              class:hovered={s.frame === doc.hoveredFrame}
              class:out-of-range={rangeBounds !== null &&
                (s.frame < rangeBounds.first || s.frame > rangeBounds.last)}
              onclick={() => doc.seekFrame(s.frame, "full")}
              onmouseenter={() => (doc.hoveredFrame = s.frame)}
              onmouseleave={() => {
                if (doc.hoveredFrame === s.frame) doc.hoveredFrame = null;
              }}
            >
              <th scope="row" class="sticky-col">{s.frame}</th>
              {@render cell(s.t_s, 3)}
              {#if effectiveGroup === "kinematics" || effectiveGroup === "all"}
                {@render cell(s.position_m?.x, 4)}
                {@render cell(s.position_m?.y, 4)}
                {@render cell(s.velocity_m_s?.x, 3)}
                {@render cell(s.velocity_m_s?.y, 3)}
                {@render cell(s.acceleration_m_s2?.x, 3)}
                {@render cell(s.acceleration_m_s2?.y, 3)}
                {@render cell(s.speed_m_s, 3)}
              {/if}
              {#if effectiveGroup === "dynamics" || effectiveGroup === "all"}
                {@render cell(s.momentum_kg_m_s?.x, 4)}
                {@render cell(s.momentum_kg_m_s?.y, 4)}
                {@render cell(s.kinetic_j, 4)}
                {@render cell(s.angular_momentum_kg_m2_s, 4)}
              {/if}
              {#if effectiveGroup === "rotation" || effectiveGroup === "all"}
                {@render cell(s.angle_rad, 3)}
                {@render cell(s.omega_rad_s, 3)}
                {@render cell(s.alpha_rad_s2, 3)}
              {/if}
              {#if hasAutoScores && doc.analysisScope === "single"}
                {@render scoreCell(score)}
              {/if}
              <td class="fill" aria-hidden="true"></td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
  </div>

  {#if smoothedGroup}
    <p class="table-foot">
      Smoothed values are for reading trends. Fits, intervals, energy and momentum use the original
      measurements.{#if lengthUnit === "px"}{" "}No scale: positions are pixels from the frame's
        bottom-left corner, y up.{/if}
    </p>
  {/if}
</div>

<style>
  .table-shell {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    background: var(--bg-surface);
    container-type: inline-size;
    container-name: datatable;
  }

  /* One row; the Smoothed group's tools wrap onto a slim second row when the panel is narrow */
  .table-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    column-gap: 8px;
    min-height: var(--bar-h);
    padding: 0 6px 0 8px;
    flex-shrink: 0;
  }

  .table-header > .tabs {
    min-height: var(--bar-h);
  }

  .copy-btn {
    height: var(--control-h-sm);
    padding: 0 7px;
    gap: 5px;
    font-size: var(--text-xs);
  }

  /* --- Smoothed group controls: component, ±1σ, export -------------------- */
  .header-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    min-width: 0;
    min-height: 30px;
  }

  .comp-seg .seg-item {
    min-width: 22px;
    padding: 0 7px;
  }

  .comp-seg .math {
    font-size: 12.5px;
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

  .group-select {
    display: none;
    width: 104px;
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

  /* Too narrow for six tabs: a select takes their place */
  @container datatable (max-width: 379px) {
    .table-header > .tabs {
      display: none;
    }

    .group-select {
      display: inline-block;
    }
  }

  /* A narrow panel: tighter tabs */
  @container datatable (max-width: 579px) {
    .table-header .tab-item {
      padding: 0 5px;
    }

    .header-tools {
      gap: 6px;
    }
  }

  /* Very narrow: the export keeps only its icon */
  @container datatable (max-width: 299px) {
    .export-btn {
      width: var(--control-h-sm);
      min-width: 0;
      padding: 0;
    }

    .export-btn .btn-label {
      display: none;
    }
  }

  .table-wrapper {
    flex: 1;
    min-height: 0;
    overflow: auto;
    -webkit-user-select: text;
    user-select: text;
    /* Keep the current row clear of the sticky header when it scrolls into view */
    scroll-padding-top: 26px;
  }

  table {
    min-width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  /* --- Column headers ---------------------------------------------------- */
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    height: 26px;
    padding: 0 10px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border);
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    text-align: right;
    white-space: nowrap;
  }

  .sym .math {
    font-size: 12.5px;
  }

  .sym sub {
    font-size: 9px;
    line-height: 0;
  }

  .u {
    margin-left: 4px;
    font-weight: 400;
    color: var(--text-muted);
  }

  /* "raw" / "smoothed" after the symbol, before the unit */
  .qual {
    white-space: pre;
  }

  /* In the text for screen readers and copying, but zero-width on screen */
  .paren {
    font-size: 0;
  }

  /* --- Body -------------------------------------------------------------- */
  tbody tr {
    cursor: default;
  }

  tbody th,
  tbody td {
    height: 24px;
    padding: 0 10px;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
    font-weight: 400;
    text-align: right;
    white-space: nowrap;
    color: var(--text-primary);
  }

  /* Numbers keep a natural column width; the filler column takes the slack so
     a group with few columns doesn't spread its values across the whole panel. */
  thead th:not(.sticky-col):not(.fill),
  tbody td:not(.fill) {
    min-width: 64px;
  }

  thead th.fill,
  tbody td.fill {
    width: 100%;
    min-width: 0;
    padding: 0 !important;
  }

  td.nil {
    color: var(--text-muted);
  }

  /* Sticky frame column: separated by background; an edge appears only while scrolled sideways */
  .sticky-col {
    position: sticky;
    left: 0;
    min-width: 56px;
    padding-left: 12px;
    text-align: left;
    background: var(--bg-surface);
  }

  thead th.sticky-col {
    z-index: 3;
    text-align: left;
  }

  tbody th.sticky-col {
    z-index: 1;
    color: var(--text-secondary);
  }

  .scrolled-x .sticky-col {
    box-shadow: inset -1px 0 0 var(--border);
  }

  tbody tr.hovered td {
    background: var(--bg-hover);
  }

  tbody tr.hovered th.sticky-col {
    background: linear-gradient(var(--bg-hover), var(--bg-hover)), var(--bg-surface);
  }

  tbody tr.active td {
    background: var(--bg-active);
  }

  /* Rows outside the fit or interval range shown on the graph: the frame number recedes */
  tbody tr.out-of-range th.sticky-col {
    color: var(--text-muted);
  }

  tbody tr.active th.sticky-col {
    background: linear-gradient(var(--bg-active), var(--bg-active)), var(--bg-surface);
    color: var(--text-primary);
    font-weight: 600;
  }

  /* --- Missing mass (dynamics) ------------------------------------------ */
  .mass-hint {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    column-gap: 6px;
    min-height: 32px;
    padding: 4px 8px 4px 12px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    border-bottom: 1px solid var(--border);
  }

  .hint-btn {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 6px;
    font-size: var(--text-xs);
    color: var(--text-primary);
  }

  /* --- Smoothed group ----------------------------------------------------- */
  /* Seven value columns, three with "± σ": a little less air keeps them in the panel */
  table.smoothed thead th:not(.sticky-col):not(.fill),
  table.smoothed tbody td:not(.fill) {
    padding: 0 8px;
  }

  /* "± σ" reads as part of the value but steps back a little, so columns stay narrow */
  .pm {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  /* A raw value standing in for a smoothed one (hollow on the graph, hollow here) */
  td.held {
    font-style: italic;
    color: var(--text-secondary);
  }

  .held-mark {
    display: inline-block;
    width: 5px;
    height: 5px;
    margin-right: 5px;
    border: 1px solid currentColor;
    border-radius: 50%;
    vertical-align: 1px;
    opacity: 0.8;
  }

  /* Poor fits usually mark a real event (an impact): the one place this table uses hue */
  tr.poor-fit .held-mark {
    border-color: var(--status-warn);
    opacity: 1;
  }

  thead th.status-col,
  tbody td.status-col {
    text-align: left;
  }

  tbody td.status-col {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  tbody tr.poor-fit td.status-col {
    color: var(--status-warn);
  }

  tbody td.status-col.quiet {
    color: var(--text-muted);
  }

  table.smoothed tbody td.msg {
    height: 34px;
    padding: 0 12px;
    text-align: left;
    white-space: normal;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  td.msg .status {
    white-space: normal;
  }

  /* Recalculating after a change: the old values recede, only if it takes a moment */
  tbody {
    transition: opacity 120ms ease;
  }

  table.stale tbody {
    opacity: 0.55;
    transition-delay: 250ms;
  }

  .table-foot {
    flex-shrink: 0;
    margin: 0;
    padding: 5px 12px 6px;
    border-top: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
    font-size: var(--text-2xs);
    line-height: 1.35;
    color: var(--text-muted);
    text-wrap: pretty;
  }

  /* --- Assisted-tracking score ------------------------------------------- */
  .score-dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 6px;
    border-radius: 50%;
    vertical-align: 1px;
  }
</style>
