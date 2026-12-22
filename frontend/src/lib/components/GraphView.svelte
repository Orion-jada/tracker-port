<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { isMeasurementQuantity } from "../measure/measurements";
  import {
    buildGraphSvg,
    copyGraphPng,
    downloadGraphPng,
    downloadGraphSvg,
    renderGraphPngBlob,
    type GraphExportPayload,
  } from "../plots/graphExport";
  import { GraphRenderer } from "../plots/graphRenderer";
  import { graphInspector } from "../plots/inspectorState.svelte";
  import { QUANTITIES, QUANTITY_MAP, type QuantityId } from "../plots/metrics";
  import { buildVideoExportPayload, buildVideoPlot, shownAutoFits, type VideoGraphPlot } from "../plots/videoPlotModel";
  import { pngSizeLabel } from "../plots/pngSize";
  import { prefs } from "../state/prefs.svelte";
  import { workspace, type LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import { sentenceCase, studentAnalysisError } from "../utils/format";
  import { trackColor } from "../utils/palette";
  import GraphInspectorModal from "./GraphInspectorModal.svelte";
  import Icons from "./Icons.svelte";
  import PngSizeMenu from "./PngSizeMenu.svelte";
  import MeasurementControls from "./MeasurementControls.svelte";
  import MeasurementSettingsPopover from "./MeasurementSettingsPopover.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  const uid = $props.id();
  const settingsId = `${uid}-measure-settings`;

  let primaryCanvasEl = $state<HTMLCanvasElement | null>(null);
  let primaryBoxEl = $state<HTMLDivElement | null>(null);
  let secondaryCanvasEl = $state<HTMLCanvasElement | null>(null);
  let secondaryBoxEl = $state<HTMLDivElement | null>(null);

  let primaryRenderer: GraphRenderer | null = null;
  let secondaryRenderer: GraphRenderer | null = null;
  let exportMenuOpen = $state(false);
  let settingsOpen = $state(false);
  let settingsBtn = $state<HTMLButtonElement | null>(null);

  // Drag-selection state for interactive fit/interval range sweeping on the primary graph
  let dragStartX: number | null = null;
  let dragCurrX: number | null = null;
  let primaryDragSession: DragSession | null = null;
  let pointerCanvas: { x: number; y: number } | null = null;
  // The lower graph's own pointer, so its readout follows the object under the cursor
  let secondaryPointer: { x: number; y: number } | null = null;
  let rafId: number | null = null;

  /** Quick plots, typeset as variable (math italic) + upright subscript + (argument). */
  const QUICK: { id: QuantityId; v: string; sub?: string; arg: string }[] = [
    { id: "y_t", v: "y", arg: "t" },
    { id: "x_t", v: "x", arg: "t" },
    { id: "vy_t", v: "v", sub: "y", arg: "t" },
    { id: "vx_t", v: "v", sub: "x", arg: "t" },
    { id: "ay_t", v: "a", sub: "y", arg: "t" },
    { id: "ax_t", v: "a", sub: "x", arg: "t" },
  ];
  const QUICK_QUANTITIES: QuantityId[] = QUICK.map((q) => q.id);
  const CATEGORIES = ["Kinematics", "Dynamics & Energy", "Rotation"] as const;

  const PIXEL_TIP =
    "No scale is set, so positions are in pixels from the frame's bottom-left corner, x to the right and y up. Set the scale to work in meters.";

  function isQuick(q: string): boolean {
    return (QUICK_QUANTITIES as string[]).includes(q);
  }

  /** Curve fits apply to position, velocity, polar angle and angular velocity vs time. */
  const fitApplies = $derived(QUANTITY_MAP[doc.primaryQuantity].fitTarget !== null);

  // --- Uncalibrated footage ------------------------------------------------------------
  // Without a scale the measurement view still gives positions and their derivatives, in
  // pixels. Everything else (momentum, energy, rotation, the system) needs meters.
  const pixelMode = $derived(doc.pixelMode);
  const lengthUnit = $derived<"m" | "px">(pixelMode ? "px" : "m");
  /** The graphs are shown in pixels: no scale, but the active object has marks. */
  const pixelGraphs = $derived(pixelMode && (doc.activeTrack?.marks.length ?? 0) > 0);

  function needsScale(q: QuantityId): boolean {
    return pixelMode && !isMeasurementQuantity(q);
  }

  function openCalibrate() {
    prefs.tool = "calibrate";
  }

  // Header layout. Everything is measured at its natural width so a control can move
  // between the header row and the object strip without feedback loops:
  // - the object toggles join the header row when it has room for them;
  // - the measurement tools (view, ±1σ, settings) sit beside the icons, as a segmented
  //   control or, where that is tight, a compact select;
  // - when the header is too narrow for the scope control as well, that moves down into
  //   the object strip so the header stays a single 38px row;
  // - only when even the compact tools don't fit do they join the strip too.
  // The tools' place depends on widths alone, never on the scope, so choosing Compare
  // (which shows the object toggles) doesn't move them.
  let shellWidth = $state(0);
  let leftWidth = $state(0);
  let scopeWidth = $state(0);
  let iconsWidth = $state(0);
  let viewSegWidth = $state(0);
  let measureRestWidth = $state(0);
  let chipWidths = $state<Record<number, number>>({});
  const HEADER_PAD_X = 14;
  const HEADER_GAP = 12;
  const RIGHT_GAP = 8;
  const CHIP_GAP = 8;
  const STRIP_PAD_X = 16;
  const STRIP_GAP = 12;
  /** Gap between the view control and ±1σ (keep in step with MeasurementControls). */
  const MEASURE_INNER_GAP = 6;
  /** Width of the compact view select (keep in step with MeasurementControls). */
  const VIEW_SELECT_W = 84;
  /** The hairline between the measurement tools and the icons, with its gaps. */
  const MEASURE_SEP_W = RIGHT_GAP * 2 + 1;
  const multiTrack = $derived(doc.snapshot.tracks.length > 1);
  /** Object toggles are visible (Compare / System) */
  const showChips = $derived(multiTrack && doc.analysisScope !== "single");
  const iconsW = $derived(iconsWidth || 82);
  const scopeW = $derived(scopeWidth || 186);
  const measureRestW = $derived(measureRestWidth || 66);
  const measureFullW = $derived((viewSegWidth || 152) + MEASURE_INNER_GAP + measureRestW);
  const measureCompactW = $derived(VIEW_SELECT_W + MEASURE_INNER_GAP + measureRestW);
  const headerRoom = $derived(shellWidth - HEADER_PAD_X - HEADER_GAP - leftWidth);

  interface HeaderLayout {
    scopeInStrip: boolean;
    measureInStrip: boolean;
    /** The view control as a select rather than a segmented control. */
    compact: boolean;
  }

  const layout = $derived.by((): HeaderLayout => {
    if (shellWidth <= 0) return { scopeInStrip: false, measureInStrip: false, compact: false };
    const room = headerRoom - iconsW;
    const scope = multiTrack ? scopeW + RIGHT_GAP : 0;
    const tools = (w: number) => w + MEASURE_SEP_W;
    // One row: scope control, measurement tools and icons
    if (scope + tools(measureFullW) <= room) {
      return { scopeInStrip: false, measureInStrip: false, compact: false };
    }
    if (scope + tools(measureCompactW) <= room) {
      return { scopeInStrip: false, measureInStrip: false, compact: true };
    }
    // The scope control yields its header place and moves down into the object strip
    if (multiTrack && tools(measureFullW) <= room) {
      return { scopeInStrip: true, measureInStrip: false, compact: false };
    }
    if (multiTrack && tools(measureCompactW) <= room) {
      return { scopeInStrip: true, measureInStrip: false, compact: true };
    }
    // Narrow: the tools join the strip at its end, beside the scope control
    const stripRoom = shellWidth - STRIP_PAD_X - (multiTrack ? scopeW + STRIP_GAP : 0);
    return { scopeInStrip: multiTrack, measureInStrip: true, compact: measureFullW > stripRoom };
  });
  const scopeInStrip = $derived(layout.scopeInStrip);

  const chipsWidth = $derived.by(() => {
    let sum = 0;
    for (const t of doc.snapshot.tracks) {
      const w = chipWidths[t.id];
      if (!w) return Infinity; // not measured yet: keep them in the strip
      sum += w;
    }
    return sum + CHIP_GAP * (doc.snapshot.tracks.length - 1);
  });
  /** Header width already taken on the right: icons, scope control and measurement tools. */
  const rightUsedW = $derived(
    iconsW +
      (multiTrack && !scopeInStrip ? scopeW + RIGHT_GAP : 0) +
      (layout.measureInStrip
        ? 0
        : (layout.compact ? measureCompactW : measureFullW) + MEASURE_SEP_W)
  );
  const chipsInHeader = $derived(
    showChips && !scopeInStrip && rightUsedW + 12 + chipsWidth <= headerRoom
  );
  /** The strip carries object controls (scope and/or toggles). */
  const stripHasObjects = $derived(
    multiTrack && (scopeInStrip || (showChips && !chipsInHeader))
  );
  const showStrip = $derived(stripHasObjects || (layout.measureInStrip && measureToolsShown()));

  /** Tracks plotted in the current scope; with no marks among them the graph explains what to do. */
  const scopeTrackIds = $derived(
    doc.analysisScope === "compare"
      ? doc.selectedTrackIds
      : doc.analysisScope === "system"
        ? doc.activeQueryTrackIds
        : [doc.activeTrack?.id ?? doc.activeTrackId]
  );

  function openObjects(editTrackId?: number) {
    window.dispatchEvent(new CustomEvent("tracker:open-objects", { detail: { editTrackId } }));
  }

  // --- Plotted data -----------------------------------------------------------------------
  // Series are derived from the analysis results, the measurement response and the view
  // settings only, never from the current or hovered frame, so playback just repaints.

  /** Smoothing and ±1σ apply to positions and their derivatives of individual objects. */
  const measureScope = $derived(doc.analysisScope !== "system");
  /** The header controls act on a visible graph. */
  const measureEnabled = $derived(
    measureScope &&
      (isMeasurementQuantity(doc.primaryQuantity) ||
        (prefs.splitGraphs && isMeasurementQuantity(doc.secondaryQuantity)))
  );

  const primaryPlot = $derived(buildVideoPlot(doc, doc.primaryQuantity, theme.resolvedDark));
  const secondaryPlot = $derived(
    prefs.splitGraphs ? buildVideoPlot(doc, doc.secondaryQuantity, theme.resolvedDark) : null
  );

  const noMarks = $derived(
    !doc.snapshot.tracks.some((t) => scopeTrackIds.includes(t.id) && t.marks.length > 0) ||
      (primaryPlot.series.length > 0 &&
        primaryPlot.series.every((s) => s.samples.every((x) => x.position_m === null)))
  );

  /** A measurement response for the graphs is on its way (the last one stays plotted). */
  const measureInUse = $derived(primaryPlot.measuring || (secondaryPlot?.measuring ?? false));
  const updating = $derived(
    measureInUse &&
      (doc.measurementsLoading || (!doc.measurementsCurrent && !doc.measurementsError))
  );
  /** With a scale, a failed measurement query leaves the original series on screen. */
  const measureErrorShown = $derived(!pixelMode && measureInUse && !!doc.measurementsError);

  type GraphState =
    | "calibrate"
    | "analysis-error"
    | "system-scale"
    | "no-marks"
    | "needs-scale"
    | "loading"
    | "measure-error"
    | "plots";

  const graphState = $derived.by((): GraphState => {
    if (!doc.snapshot.calibration && !pixelGraphs) return "calibrate";
    if (doc.analysisError) return "analysis-error";
    if (pixelMode && doc.analysisScope === "system") return "system-scale";
    if (noMarks) return "no-marks";
    if (needsScale(doc.primaryQuantity)) return "needs-scale";
    if (pixelMode && primaryPlot.series.length === 0) {
      return doc.measurementsError ? "measure-error" : "loading";
    }
    return "plots";
  });

  /** Raw / Smoothed / ±1σ only appear once there is something to plot (progressive disclosure). */
  function measureToolsShown(): boolean {
    return graphState !== "calibrate" && graphState !== "no-marks";
  }

  /** The fit curve is drawn on this plot (it always comes from the original measurements). */
  function fitDrawnOn(p: VideoGraphPlot, fitShown: boolean): boolean {
    if (fitShown && shownAutoFits(doc, p).length > 0) return true;
    const fit = doc.curveFitResult;
    return fitShown && fit !== null && p.quantity.fitTarget !== null && fit.target === p.quantity.fitTarget;
  }

  function captionFor(p: VideoGraphPlot, fitDrawn: boolean): string | null {
    if (p.caption) return p.caption;
    return fitDrawn && p.smoothedShown ? "Fit uses the original measurements" : null;
  }

  function openInspector(slot: "primary" | "secondary") {
    if (graphState !== "plots") return;
    if (slot === "secondary" && needsScale(doc.secondaryQuantity)) return;
    exportMenuOpen = false;
    settingsOpen = false;
    graphInspector.open({ kind: "video", sessionId: doc.session, slot });
  }

  const inspectorOpenForDoc = $derived(
    graphInspector.target?.kind === "video" && graphInspector.target.sessionId === doc.session
      ? graphInspector.target
      : null
  );

  /** Frame range drawn on the primary graph: the interval always, the fit only on its own graph. */
  function primaryRange(): { first: number; last: number } | null {
    const range =
      doc.fitConfig.first !== null && doc.fitConfig.last !== null
        ? { first: doc.fitConfig.first, last: doc.fitConfig.last }
        : null;
    if (doc.inspectorTab === "interval") return range;
    return doc.fitConfig.enabled && fitApplies ? range : null;
  }

  function schedulePaint() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      paintPlots();
    });
  }

  function paintPlots() {
    const fitRange =
      doc.fitConfig.first !== null && doc.fitConfig.last !== null
        ? { first: doc.fitConfig.first, last: doc.fitConfig.last }
        : null;

    // The Interval tab shows its range on the graph; the fit curve belongs to the Curve fit tab.
    const fitShown = doc.fitConfig.enabled && fitApplies && doc.inspectorTab !== "interval";

    if (primaryRenderer) {
      const p = primaryPlot;
      primaryRenderer.render({
        quantity: p.quantity,
        series: p.series,
        currentFrame: doc.currentFrame,
        hoveredFrame: doc.hoveredFrame,
        fit: null,
        curveFit: fitShown ? doc.curveFitResult : null,
        autoFits: fitShown ? shownAutoFits(doc, p) : null,
        fitRange: primaryRange(),
        showResiduals: fitShown && doc.fitConfig.showResiduals,
        dragSelectX:
          dragStartX !== null && dragCurrX !== null && rangeShown()
            ? { x0: dragStartX, x1: dragCurrX }
            : null,
        pointerCanvas,
        // The object toggles above the graph already name each series
        showLegend: !showChips,
        baseSamples: p.baseSamples,
        originalByObject: p.originalByObject,
        uncertainty: p.uncertainty,
        boundaries: p.boundaries,
        impactMarkers: p.impactMarkers,
        caption: captionFor(p, fitDrawnOn(p, fitShown)),
        styleKey: p.styleKey,
      });
    }

    const s = secondaryPlot;
    if (prefs.splitGraphs && secondaryRenderer && s) {
      secondaryRenderer.render({
        quantity: s.quantity,
        series: s.series,
        currentFrame: doc.currentFrame,
        hoveredFrame: doc.hoveredFrame,
        fit: null,
        fitRange: doc.inspectorTab === "interval" ? fitRange : null,
        showResiduals: false,
        dragSelectX: null,
        pointerCanvas: secondaryPointer,
        showLegend: !showChips,
        baseSamples: s.baseSamples,
        originalByObject: s.originalByObject,
        uncertainty: s.uncertainty,
        boundaries: s.boundaries,
        impactMarkers: s.impactMarkers,
        caption: s.caption,
        styleKey: s.styleKey,
      });
    }
  }

  $effect(() => {
    void doc.session;
    void showChips;
    void doc.currentFrame;
    void doc.hoveredFrame;
    void doc.fitConfig;
    void doc.curveFitResult;
    void doc.autoFits;
    void doc.inspectorTab;
    void primaryPlot;
    void secondaryPlot;
    void prefs.splitGraphs;
    void theme.revision;
    schedulePaint();
  });

  // Mount primary canvas observer dynamically whenever the plot mounts (e.g. right after calibration!)
  $effect(() => {
    const canvas = primaryCanvasEl;
    const box = primaryBoxEl;
    if (!canvas || !box) {
      primaryRenderer = null;
      return;
    }
    const r = new GraphRenderer(canvas);
    primaryRenderer = r;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      r.resize(rect.width, rect.height);
      paintPlots();
    });
    ro.observe(box);
    return () => {
      ro.disconnect();
      primaryRenderer = null;
    };
  });

  onMount(() => {
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  });

  // Mount secondary canvas observer dynamically when split view toggles on
  $effect(() => {
    const canvas = secondaryCanvasEl;
    const box = secondaryBoxEl;
    if (!prefs.splitGraphs || !canvas || !box) {
      secondaryRenderer = null;
      return;
    }
    const r = new GraphRenderer(canvas);
    secondaryRenderer = r;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      r.resize(rect.width, rect.height);
      paintPlots();
    });
    ro.observe(box);
    return () => {
      ro.disconnect();
      secondaryRenderer = null;
    };
  });

  function getLocalPt(el: HTMLCanvasElement, e: PointerEvent) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Whether the fit/interval range is drawn on the primary graph (and editable by dragging). */
  function rangeShown(): boolean {
    return doc.inspectorTab === "interval" || (doc.fitConfig.enabled && fitApplies);
  }

  function cancelPrimaryDrag() {
    dragStartX = null;
    dragCurrX = null;
    primaryDragSession = null;
    schedulePaint();
  }

  function onPrimaryPointerDown(e: PointerEvent) {
    if (e.button !== 0 || !primaryCanvasEl || !primaryRenderer) return;
    exportMenuOpen = false;
    const pt = getLocalPt(primaryCanvasEl, e);
    const b = primaryRenderer.getMainBounds();
    if (!b || pt.x < b.left || pt.x > b.left + b.width || pt.y < b.top || pt.y > b.top + b.height) {
      return;
    }
    primaryDragSession?.end();
    dragStartX = pt.x;
    dragCurrX = pt.x;
    primaryDragSession = beginDrag({
      event: e,
      element: primaryCanvasEl,
      cursor: "crosshair",
      onCancel: cancelPrimaryDrag,
    });
  }

  function onPrimaryPointerMove(e: PointerEvent) {
    if (!primaryCanvasEl || !primaryRenderer) return;
    const pt = getLocalPt(primaryCanvasEl, e);
    pointerCanvas = pt;

    if (dragStartX !== null) {
      dragCurrX = pt.x;
      schedulePaint();
      return;
    }

    const near = primaryRenderer.findNearestFrame(pt.x, pt.y, 20);
    if (doc.hoveredFrame !== near) {
      doc.hoveredFrame = near;
    }
    schedulePaint();
  }

  function onPrimaryPointerUp(e: PointerEvent) {
    if (!primaryCanvasEl || !primaryRenderer || dragStartX === null) return;
    const cancelled = e.type === "pointercancel";
    const pt = getLocalPt(primaryCanvasEl, e);
    const moved = Math.abs(pt.x - dragStartX);
    const startX = dragStartX;
    dragStartX = null;
    dragCurrX = null;
    primaryDragSession?.end();
    primaryDragSession = null;

    if (cancelled) {
      schedulePaint();
      return;
    }

    if (moved < 6) {
      // Single click: select nearest frame across video, timeline, and table
      const near = primaryRenderer.findNearestFrame(pt.x, pt.y, 24);
      if (near !== null) {
        doc.seekFrame(near, "full");
      }
    } else if (doc.primaryQuantity !== "y_x" && rangeShown()) {
      // Horizontal drag: select inclusive frame interval for Curve Fit & Interval Analysis
      const tA = primaryRenderer.canvasXToDataX(Math.min(startX, pt.x));
      const tB = primaryRenderer.canvasXToDataX(Math.max(startX, pt.x));
      // Frames of the original measurements, which the fit and interval use
      const samples = primaryPlot.baseSamples ?? primaryPlot.series[0]?.samples ?? [];
      if (tA !== null && tB !== null && samples.length > 0) {
        const inside = samples.filter((s) => s.t_s >= tA && s.t_s <= tB);
        if (inside.length >= 2) {
          doc.setSelectionRange(inside[0]!.frame, inside[inside.length - 1]!.frame);
        }
      }
    }
    schedulePaint();
  }

  onDestroy(() => {
    primaryDragSession?.end();
    primaryDragSession = null;
  });

  function onSecondaryClick(e: MouseEvent) {
    if (!secondaryCanvasEl || !secondaryRenderer) return;
    const r = secondaryCanvasEl.getBoundingClientRect();
    const near = secondaryRenderer.findNearestFrame(e.clientX - r.left, e.clientY - r.top, 24);
    if (near !== null) doc.seekFrame(near, "full");
  }

  function onSecondaryMove(e: PointerEvent) {
    if (!secondaryCanvasEl || !secondaryRenderer) return;
    const pt = getLocalPt(secondaryCanvasEl, e);
    secondaryPointer = pt;
    const near = secondaryRenderer.findNearestFrame(pt.x, pt.y, 20);
    if (doc.hoveredFrame !== near) doc.hoveredFrame = near;
    schedulePaint();
  }

  // --- Measurement settings popover ------------------------------------------------------
  function toggleSettings() {
    if (settingsOpen) {
      void closeSettings(document.activeElement?.closest(".measure-popover") != null);
    } else {
      exportMenuOpen = false;
      settingsOpen = true;
    }
  }

  async function closeSettings(returnFocus: boolean) {
    settingsOpen = false;
    if (returnFocus) {
      await tick();
      settingsBtn?.focus();
    }
  }

  // --- Export ----------------------------------------------------------------------------
  function buildExportPayload(): GraphExportPayload {
    return buildVideoExportPayload(doc, primaryPlot, { includeFit: true });
  }

  async function handleExport(kind: "png" | "svg" | "copy") {
    exportMenuOpen = false;
    try {
      const payload = buildExportPayload();
      const safeName = payload.experimentTitle.replace(/[^a-z0-9_-]+/gi, "_");
      if (kind === "svg") {
        if (workspace.isDesktop) {
          const svg = buildGraphSvg(payload);
          const bytes = new TextEncoder().encode(svg);
          await doc.exportGraphImage("svg", `${safeName}_${payload.quantity.id}.svg`, bytes);
        } else {
          downloadGraphSvg(payload);
          doc.tutorialActivity.exportedOrCopied = true;
          workspace.notify("success", "Exported vector graph SVG.");
        }
      } else if (kind === "png") {
        if (workspace.isDesktop) {
          const blob = await renderGraphPngBlob(payload, prefs.pngWidth);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await doc.exportGraphImage("png", `${safeName}_${payload.quantity.id}.png`, bytes);
        } else {
          await downloadGraphPng(payload, prefs.pngWidth);
          doc.tutorialActivity.exportedOrCopied = true;
          workspace.notify("success", `Exported graph PNG (${pngSizeLabel(prefs.pngWidth)}).`);
        }
      } else {
        await copyGraphPng(payload, prefs.pngWidth);
        doc.tutorialActivity.exportedOrCopied = true;
        workspace.notify("success", "Copied graph image to clipboard.");
      }
    } catch (err) {
      workspace.notify("error", err instanceof Error ? err.message : "Graph export failed.");
    }
  }
</script>


<svelte:window
  onclick={(e) => {
    if (!exportMenuOpen) return;
    const target = e.target as HTMLElement | null;
    if (!target?.closest(".export-anchor")) exportMenuOpen = false;
  }}
  onkeydown={(e) => {
    if (e.key !== "Escape" || !exportMenuOpen || e.defaultPrevented) return;
    // A dialog or a popover holding focus gets this Escape first
    if (document.querySelector("dialog[open]") || document.activeElement?.closest(".popover")) return;
    e.preventDefault();
    exportMenuOpen = false;
  }}
/>

{#snippet quickLabel(q: { v: string; sub?: string; arg: string })}
  <span class="qlabel"><span class="math">{q.v}</span>{#if q.sub}<sub>{q.sub}</sub>{/if}(<span class="math">{q.arg}</span>)</span>
{/snippet}

<!-- Quick plots as math-notation tabs, plus every other quantity in "More" -->
{#snippet quantityPicker(
  current: QuantityId,
  pick: (q: QuantityId) => void,
  tabsLabel: string,
  selectLabel: string
)}
  {@const quick = isQuick(current)}
  <div class="tabs quick-tabs" role="group" aria-label={tabsLabel}>
    {#each QUICK as q (q.id)}
      {@const blocked = needsScale(q.id)}
      <button
        type="button"
        class="tab-item quick-tab"
        aria-pressed={current === q.id}
        aria-disabled={blocked ? "true" : undefined}
        title={blocked ? "Needs a scale" : sentenceCase(QUANTITY_MAP[q.id].title)}
        onclick={() => {
          if (!blocked) pick(q.id);
        }}
      >
        {@render quickLabel(q)}
      </button>
    {/each}
  </div>

  <select
    class="quantity-select"
    class:custom={!quick}
    aria-label={selectLabel}
    title={sentenceCase(QUANTITY_MAP[current].title)}
    value={quick ? "" : current}
    onchange={(e) => {
      const v = e.currentTarget.value;
      if (!v) return;
      pick(v as QuantityId);
      // A quick plot is shown by its tab; "More" goes back to its placeholder. The bound
      // value stays "" in that case, so Svelte would not reset the DOM on its own.
      if (isQuick(v)) e.currentTarget.value = "";
    }}
  >
    <option value="" disabled hidden>More</option>
    {#each CATEGORIES as cat (cat)}
      <optgroup label={sentenceCase(cat)}>
        {#each QUANTITIES.filter((q) => q.category === cat) as q (q.id)}
          {@const blocked = needsScale(q.id)}
          <option value={q.id} disabled={blocked} title={blocked ? "Needs a scale" : undefined}>
            {sentenceCase(q.title)}{blocked ? " — needs a scale" : ""}
          </option>
        {/each}
      </optgroup>
    {/each}
  </select>
{/snippet}

{#snippet scopeSeg()}
  <div
    class="seg scope-seg"
    role="group"
    aria-label="Track analysis scope"
    data-tutorial-target="scope"
    bind:clientWidth={scopeWidth}
  >
    <button
      type="button"
      class="seg-item"
      aria-pressed={doc.analysisScope === "single"}
      title="Plot the active object"
      onclick={() => doc.setAnalysisScope("single")}
    >
      Active
    </button>
    <button
      type="button"
      class="seg-item"
      aria-pressed={doc.analysisScope === "compare"}
      title="Plot several objects together"
      onclick={() => doc.setAnalysisScope("compare")}
    >
      Compare
    </button>
    <button
      type="button"
      class="seg-item"
      aria-pressed={doc.analysisScope === "system"}
      onclick={() => doc.setAnalysisScope("system")}
      title="Center of mass, total momentum, total kinetic energy, and angular momentum"
    >
      System
    </button>
  </div>
{/snippet}

<!-- Object toggles: plain text, the dot and the text color carry the state -->
{#snippet objectChips()}
  <div
    class="chips"
    role="group"
    aria-label={doc.analysisScope === "system" ? "Objects in the system" : "Objects to compare"}
  >
    {#each doc.snapshot.tracks as t (t.id)}
      {@const selected = doc.selectedTrackIds.includes(t.id)}
      {@const system = doc.analysisScope === "system"}
      <span class="chip-wrap" bind:clientWidth={chipWidths[t.id]}>
        <button
          type="button"
          class="chip"
          aria-pressed={selected}
          onclick={() => doc.toggleSelectedTrack(t.id)}
        >
          <span class="chip-dot" style="background: {trackColor(t.id, theme.resolvedDark)};"></span>
          <span class="chip-name">{t.name}</span>
          {#if system}
            {#if t.mass_kg !== null}
              <span class="chip-meta num">· {t.mass_kg} kg</span>
            {:else}
              <span class="chip-meta">· no mass</span>
            {/if}
          {/if}
        </button>
        {#if system && t.mass_kg === null}
          <button
            type="button"
            class="btn-ghost set-mass"
            aria-label="Set the mass of {t.name}"
            title="Set the mass of {t.name}"
            onclick={() => openObjects(t.id)}
          >
            Set…
          </button>
        {/if}
      </span>
    {/each}
  </div>
{/snippet}

<!-- Raw / Smoothed / Both, ±1σ and the settings button; one place at a time -->
{#snippet measureTools(alone: boolean)}
  <div class="measure-slot" class:alone>
    <MeasurementControls
      {doc}
      compact={layout.compact}
      enabled={measureEnabled}
      {settingsOpen}
      {settingsId}
      onToggleSettings={toggleSettings}
      bind:segWidth={viewSegWidth}
      bind:restWidth={measureRestWidth}
      bind:settingsButton={settingsBtn}
    />
  </div>
{/snippet}

{#snippet setScaleButton()}
  <button type="button" class="btn" onclick={openCalibrate}>Set scale</button>
{/snippet}

<div class="graph-shell" bind:clientWidth={shellWidth}>
  <div class="graph-header" data-tutorial-target="graph-header">
    <div class="header-left" bind:clientWidth={leftWidth}>
      {@render quantityPicker(
        doc.primaryQuantity,
        (q) => doc.setPrimaryQuantity(q),
        "Common physics plots",
        "All plot quantities"
      )}
    </div>

    <div class="header-right">
      {#if multiTrack && !scopeInStrip}
        {@render scopeSeg()}
      {/if}
      {#if chipsInHeader}
        {@render objectChips()}
      {/if}
      {#if !layout.measureInStrip && measureToolsShown()}
        {@render measureTools(false)}
        <span class="vsep" aria-hidden="true"></span>
      {/if}

      <div class="icon-group" bind:clientWidth={iconsWidth}>
        <button
          type="button"
          class="btn-ghost icon-btn"
          disabled={graphState !== "plots"}
          aria-label="Expand graph in Graph Inspector"
          title="Expand graph (double-click graph)"
          onclick={() => openInspector("primary")}
        >
          <Icons name="expand" size={14} />
        </button>

        <button
          type="button"
          class="btn-ghost icon-btn"
          aria-pressed={prefs.splitGraphs}
          aria-label="Toggle stacked dual graph view"
          title="Show two graphs"
          data-tutorial-target="dual-graph"
          onclick={() => {
            prefs.splitGraphs = !prefs.splitGraphs;
            doc.tutorialActivity.toggledDualGraph = true;
          }}
        >
          <Icons name="split" size={15} />
        </button>

        <div class="export-anchor" data-tutorial-target="graph-export">
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label="Export graph"
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            title="Export graph"
            onclick={() => {
              exportMenuOpen = !exportMenuOpen;
              if (exportMenuOpen) settingsOpen = false;
            }}
          >
            <Icons name="image" size={15} />
          </button>
          {#if exportMenuOpen}
            <div class="menu export-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                onclick={() => void handleExport("png")}
              >
                <Icons name="image" size={14} />
                <span>Save PNG</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                onclick={() => void handleExport("svg")}
              >
                <Icons name="export" size={14} />
                <span>Save SVG</span>
              </button>
              <div class="menu-sep"></div>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                onclick={() => void handleExport("copy")}
              >
                <Icons name="copy" size={14} />
                <span>Copy image</span>
              </button>
              <div class="menu-sep"></div>
              <PngSizeMenu />
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>

  {#if showStrip}
    <div class="track-strip">
      {#if stripHasObjects}
        <div class="strip-main">
          {#if scopeInStrip}
            {@render scopeSeg()}
          {/if}
          {#if showChips && !chipsInHeader}
            {@render objectChips()}
          {/if}
        </div>
      {/if}
      {#if layout.measureInStrip && measureToolsShown()}
        {@render measureTools(!stripHasObjects)}
      {/if}
    </div>
  {/if}

  {#if graphState === "plots" && (pixelGraphs || measureErrorShown)}
    <div class="graph-note">
      {#if pixelGraphs}
        <span class="status muted px-chip" title={PIXEL_TIP}>Pixels · uncalibrated</span>
      {/if}
      {#if measureErrorShown}
        <span class="status warn note-error" title={doc.measurementsError}>
          <span class="note-text">{doc.measurementsError} · showing the original measurements</span>
        </span>
      {/if}
      {#if pixelGraphs}
        <button
          type="button"
          class="btn-ghost note-btn"
          title="Set the scale to work in meters"
          onclick={openCalibrate}
        >
          Set scale
        </button>
      {/if}
    </div>
  {/if}

  {#if graphState === "calibrate"}
    <div class="empty-plot">
      {#if prefs.tool === "calibrate"}
        <!-- The stage is already showing the ruler instructions -->
        <p class="empty-sub">The graph appears once the scale is set.</p>
      {:else}
        <p class="empty-title">Set the scale to see graphs</p>
        <button type="button" class="btn" onclick={openCalibrate}>Calibrate</button>
      {/if}
    </div>
  {:else if graphState === "analysis-error"}
    <div class="empty-plot">
      <p class="empty-title">{studentAnalysisError(doc.analysisError ?? "")}</p>
    </div>
  {:else if graphState === "system-scale"}
    <div class="empty-plot">
      <p class="empty-title">System graphs need a scale</p>
      <p class="empty-sub">
        The center of mass, momentum and energy are measured in meters. Choose Active or Compare to
        see graphs in pixels.
      </p>
      {@render setScaleButton()}
    </div>
  {:else if graphState === "no-marks"}
    <div class="empty-plot">
      <p class="empty-title">Mark the object to see its graph</p>
      <p class="empty-sub">Choose Mark (M), then click the object in each frame.</p>
    </div>
  {:else if graphState === "needs-scale"}
    <div class="empty-plot">
      <p class="empty-title">{sentenceCase(QUANTITY_MAP[doc.primaryQuantity].title)} needs a scale</p>
      <p class="empty-sub">Without a scale, graphs show position, velocity and acceleration in pixels.</p>
      {@render setScaleButton()}
    </div>
  {:else if graphState === "loading"}
    <div class="empty-plot">
      <p class="empty-sub">Loading measurements…</p>
    </div>
  {:else if graphState === "measure-error"}
    <div class="empty-plot">
      <p class="empty-title">Pixel measurements are unavailable</p>
      <p class="empty-sub">{doc.measurementsError}</p>
      {@render setScaleButton()}
    </div>
  {:else}
    <div class="plots-stack" class:split={prefs.splitGraphs}>
      <div class="plot-box" bind:this={primaryBoxEl}>
        <canvas
          bind:this={primaryCanvasEl}
          class="plot-canvas"
          onpointerdown={onPrimaryPointerDown}
          onpointermove={onPrimaryPointerMove}
          onpointerup={onPrimaryPointerUp}
          onpointercancel={onPrimaryPointerUp}
          onpointerleave={() => {
            pointerCanvas = null;
            if (doc.hoveredFrame !== null) doc.hoveredFrame = null;
          }}
          ondblclick={() => openInspector("primary")}
        ></canvas>
        <!-- The last response stays plotted while the next one loads -->
        <div class="plot-status" role="status">
          {#if updating}<span>Updating…</span>{/if}
        </div>
      </div>

      {#if prefs.splitGraphs}
        <div class="secondary-bar">
          {@render quantityPicker(
            doc.secondaryQuantity,
            (q) => (doc.secondaryQuantity = q),
            "Common plots for the second graph",
            "Secondary plot quantity"
          )}
          <button
            type="button"
            class="btn-ghost icon-btn secondary-expand"
            disabled={needsScale(doc.secondaryQuantity)}
            aria-label="Expand secondary graph in Graph Inspector"
            title="Expand secondary graph (double-click graph)"
            onclick={() => openInspector("secondary")}
          >
            <Icons name="expand" size={13} />
          </button>
        </div>
        {#if needsScale(doc.secondaryQuantity)}
          <div class="plot-box plot-blocked">
            <p class="empty-sub">
              {sentenceCase(QUANTITY_MAP[doc.secondaryQuantity].title)} needs a scale
            </p>
          </div>
        {:else}
          <div class="plot-box" bind:this={secondaryBoxEl}>
            <canvas
              bind:this={secondaryCanvasEl}
              class="plot-canvas"
              onclick={onSecondaryClick}
              onpointermove={onSecondaryMove}
              onpointerleave={() => {
                secondaryPointer = null;
                if (doc.hoveredFrame !== null) doc.hoveredFrame = null;
              }}
              ondblclick={() => openInspector("secondary")}
            ></canvas>
          </div>
        {/if}
      {/if}
    </div>
  {/if}

  {#if settingsOpen}
    <MeasurementSettingsPopover
      {doc}
      id={settingsId}
      anchor={settingsBtn}
      onClose={(returnFocus) => void closeSettings(returnFocus)}
    />
  {/if}

  {#if inspectorOpenForDoc}
    {@const slot = inspectorOpenForDoc.slot}
    {@const qid = slot === "secondary" ? doc.secondaryQuantity : doc.primaryQuantity}
    <GraphInspectorModal
      videoDoc={doc}
      videoSlot={slot}
      graphKey={`video:${doc.session}:${slot}:${qid}`}
      compatKey={lengthUnit}
      onClose={() => graphInspector.close()}
    />
  {/if}
</div>

<style>
  .graph-shell {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    background: var(--bg-surface);
  }

  /* --- Header ------------------------------------------------------------ */
  .graph-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    column-gap: 12px;
    min-height: var(--bar-h);
    padding: 0 6px 0 8px;
    flex-shrink: 0;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border);
  }

  .header-left,
  .header-right {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: calc(var(--bar-h) - 1px);
  }

  .header-left {
    flex-shrink: 0;
  }

  .header-right {
    margin-left: auto;
  }

  .quick-tabs {
    gap: 1px;
  }

  .quick-tab {
    padding: 0 6px;
    gap: 0;
    font-size: var(--text-sm);
    font-weight: 400;
    color: var(--text-secondary);
  }

  .quick-tab[aria-pressed="true"] {
    color: var(--text-primary);
  }

  .quick-tab[aria-disabled="true"]:hover {
    color: var(--text-secondary);
    background: none;
  }

  .quick-tab :global(.math) {
    font-size: 13px;
    line-height: 1;
  }

  .quick-tab sub {
    font-size: 9px;
    line-height: 1;
    vertical-align: -2px;
    margin-right: 0.5px;
  }

  .quantity-select {
    height: var(--control-h-sm);
    width: 66px;
    padding: 0 20px 0 7px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    background-color: transparent;
    border-color: transparent;
    box-shadow: none;
    background-position: right 6px center;
    text-overflow: ellipsis;
  }

  @media (hover: hover) {
    .quantity-select:hover {
      background-color: var(--bg-hover);
      color: var(--text-primary);
    }
  }

  .quantity-select.custom {
    width: auto;
    max-width: 200px;
    color: var(--text-primary);
    background-color: var(--bg-active);
  }

  @supports not (field-sizing: content) {
    .quantity-select.custom {
      width: 160px;
    }
  }

  @supports (field-sizing: content) {
    .quantity-select.custom {
      field-sizing: content;
    }
  }

  .icon-group {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .header-right .icon-btn {
    width: var(--control-h);
    height: var(--control-h);
  }

  .export-anchor {
    position: relative;
  }

  .export-menu {
    top: calc(100% + 4px);
    right: 0;
    min-width: 176px;
  }

  /* --- Measurement tools --------------------------------------------------- */
  .measure-slot {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  /* --- Object toggles (compare / system) --------------------------------- */
  .track-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 12px;
    min-height: 30px;
    padding: 4px 8px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--border);
  }

  /* Scope and object toggles take the room left of the measurement tools; when even the
     scope control doesn't fit beside them, the tools wrap onto a line of their own. */
  .strip-main {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 12px;
    flex: 1 1 0;
  }

  .track-strip .measure-slot:not(.alone) {
    margin-left: auto;
  }

  .chips {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 8px;
  }

  .header-right .chips {
    flex-wrap: nowrap;
    margin-left: 4px;
  }

  .chip-wrap {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  /* Plain text toggles: no fill or border in either state */
  .chip {
    height: var(--control-h-sm);
    padding: 0 4px;
    gap: 6px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-muted);
    background: none;
    border: none;
  }

  @media (hover: hover) {
    .chip:hover {
      color: var(--text-secondary);
    }
  }

  .chip[aria-pressed="true"] {
    color: var(--text-primary);
  }

  .chip-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    opacity: 0.35;
  }

  .chip[aria-pressed="true"] .chip-dot {
    opacity: 1;
  }

  .chip-meta {
    margin-left: -2px;
    font-weight: 400;
    color: var(--text-muted);
  }

  .set-mass {
    height: 20px;
    min-width: 0;
    padding: 0 5px;
    font-size: var(--text-xs);
    font-weight: 500;
  }

  /* --- Uncalibrated / measurement status line ---------------------------- */
  .graph-note {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 26px;
    padding: 2px 6px 2px 10px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--border);
  }

  .px-chip {
    cursor: default;
  }

  .note-error {
    min-width: 0;
  }

  .note-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .note-btn {
    margin-left: auto;
    height: var(--control-h-sm);
    padding: 0 7px;
    font-size: var(--text-xs);
  }

  /* --- Plots ------------------------------------------------------------- */
  .plots-stack {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .plot-box {
    flex: 1;
    min-height: 110px;
    position: relative;
  }

  /* Two stacked graphs share the space; let them shrink before the fit band is clipped */
  .plots-stack.split .plot-box {
    min-height: 64px;
  }

  .plot-canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
    touch-action: none;
  }

  /* Quiet "Updating…" in the plot's top margin; it only shows when an update takes a moment */
  .plot-status {
    position: absolute;
    top: 2px;
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
  }

  .plot-status span {
    display: block;
    padding: 1px 7px;
    font-size: var(--text-2xs);
    font-weight: 500;
    color: var(--text-secondary);
    background: color-mix(in srgb, var(--bg-surface) 88%, transparent);
    border-radius: var(--radius-xs);
    animation: status-in 160ms ease 260ms both;
  }

  @keyframes status-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  .plot-blocked {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .secondary-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 6px 0 8px;
    flex-shrink: 0;
    border-top: 1px solid var(--border);
  }

  .secondary-expand {
    margin-left: auto;
    width: var(--control-h-sm);
    min-width: var(--control-h-sm);
    height: var(--control-h-sm);
  }

  /* --- Empty states ------------------------------------------------------ */
  .empty-plot {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 24px;
    text-align: center;
  }

  .empty-title {
    margin: 0;
    text-wrap: balance;
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--text-primary);
  }

  .empty-sub {
    margin: 0;
    max-width: 340px;
    text-wrap: balance;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }

  .empty-plot .btn {
    margin-top: 12px;
  }
</style>
