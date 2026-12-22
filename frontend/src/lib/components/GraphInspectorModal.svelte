<script lang="ts">
  /**
   * Enlarged interactive Graph Inspector modal (~94vw × 92vh).
   *
   * Reuses GraphRenderer (Video Analysis), PlotRenderer (Simulation & Compare),
   * graphExport (SVG/PNG), and shared viewport/inspection math. Viewport navigation
   * is strictly local to the inspector and never modifies experimental data or calibration.
   */
  import { onDestroy, onMount, tick } from "svelte";
  import type { CompareDoc } from "../compare/compareDoc.svelte";
  import { availableCompareQuantities, COMPARE_QUANTITY } from "../compare/quantities";
  import { buildCompareSeries } from "../compare/series";
  import { comparePrefs } from "../compare/workspace.svelte";
  import { measureSpec } from "../measure/measurements";
  import { formatSig, formatWithSigma } from "../measure/uncertaintyFormat";
  import {
    buildGraphSvg,
    copyGraphPng,
    downloadGraphPng,
    downloadGraphSvg,
    renderGraphPngBlob,
  } from "../plots/graphExport";
  import {
    detailStatusText,
    formatTick,
    GraphRenderer,
    quantitySymbol,
    type GraphRenderState,
  } from "../plots/graphRenderer";
  import {
    buildSimInspectedPoints,
    buildVideoInspectedPoints,
    compareInspectedPoints,
    detectMissingDataAtTime,
    findNearestSnapPoint,
    formatComparisonClipboard,
    formatPointClipboard,
    stepInspectedPoint,
    type InspectedPoint,
    type MissingDataNotice,
  } from "../plots/inspection";
  import {
    graphInspector,
    type InspectorMode,
  } from "../plots/inspectorState.svelte";
  import type { InspectorCanvasOverlay } from "../plots/overlayDraw";
  import { renderSimPlotPngBlob, triggerBlobDownload } from "../plots/simPlotExport";
  import { pngSizeLabel } from "../plots/pngSize";
  import { prefs } from "../state/prefs.svelte";
  import PngSizeMenu from "./PngSizeMenu.svelte";
  import { buildVideoExportPayload, buildVideoPlot, shownAutoFits } from "../plots/videoPlotModel";
  import {
    boxZoomViewport,
    canvasToData,
    classifyWheelGesture,
    cloneViewport,
    computeTooltipPosition,
    hitTestPlotZone,
    isValidViewport,
    panViewportByPixels,
    resetAxisBounds,
    ViewportHistory,
    zoomAxisAt,
    zoomViewportAt,
    type AxisLock,
    type PlotHitZone,
    type PlotRect,
    type ViewportBounds,
  } from "../plots/viewport";
  import { PlotRenderer, type PlotInput } from "../sim/plot/plotRenderer";
  import { buildPlot } from "../sim/plot/series";
  import type { GraphSpec } from "../sim/quantities";
  import { readSceneTheme } from "../sim/scene/theme";
  import type { SimDocument } from "../sim/simDoc.svelte";
  import { workspace, type LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import { formatMinus, sentenceCase } from "../utils/format";
  import { readCanvasTheme, trackColor } from "../utils/palette";
  import GraphInspectorSidebar, { type SeriesToggleItem } from "./GraphInspectorSidebar.svelte";
  import Icons, { type IconName } from "./Icons.svelte";

  interface WebKitGestureEvent extends UIEvent {
    scale: number;
    rotation: number;
    clientX?: number;
    clientY?: number;
  }

  interface Props {
    videoDoc?: LabSession | null;
    videoSlot?: "primary" | "secondary";
    simDoc?: SimDocument | null;
    simSpec?: GraphSpec | null;
    compareDoc?: CompareDoc | null;
    comparePaneIndex?: number;
    graphKey: string;
    compatKey: string;
    onClose: () => void;
  }

  let {
    videoDoc = null,
    videoSlot = "primary",
    simDoc = null,
    simSpec = null,
    compareDoc = null,
    comparePaneIndex = 0,
    graphKey,
    compatKey,
    onClose,
  }: Props = $props();

  const kind = $derived<"video" | "sim" | "compare">(
    videoDoc ? "video" : compareDoc ? "compare" : "sim"
  );

  // --- Dialog & focus lifecycle ------------------------------------------------
  let dialogEl = $state<HTMLDialogElement | null>(null);
  let closeBtnEl = $state<HTMLButtonElement | null>(null);
  let canvasBoxEl = $state<HTMLDivElement | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let previousFocus: HTMLElement | null = null;
  let pressedOutside = false;

  let canvasW = $state(0);
  let canvasH = $state(0);
  let tipW = $state(210);
  let tipH = $state(110);

  let videoRenderer: GraphRenderer | null = null;
  let simRenderer: PlotRenderer | null = null;

  // --- Local inspector state (restored per graphKey) ---------------------------
  let mode = $state<InspectorMode>("inspect");
  let snapToPoints = $state(true);
  let showGrid = $state(true);
  let showMarkers = $state(true);
  let sidebarOpen = $state(true);
  let axisLock = $state<AxisLock>({ x: false, y: false });
  let viewport = $state<ViewportBounds | null>(null);
  let autoBounds = $state<ViewportBounds | null>(null);
  let hiddenSeriesIds = $state<Set<string>>(new Set());

  let exportMenuOpen = $state(false);
  let spaceHeld = $state(false);
  let shiftHeld = $state(false);
  let hoverZone = $state<PlotHitZone>("outside");

  // Zoom history (non-reactive stack with reactive version bump)
  let history = new ViewportHistory();
  let historyRev = $state(0);
  const canBack = $derived((void historyRev, history.canBack));
  const canForward = $derived((void historyRev, history.canForward));

  // Inspection / crosshair / pinning state
  let pointerPos = $state<{ x: number; y: number } | null>(null);
  let hoveredPoint = $state<InspectedPoint | null>(null);
  let missingNotice = $state<MissingDataNotice | null>(null);
  let cursorData = $state<{ x: number; y: number } | null>(null);
  let pinnedAKey = $state<string | null>(null);
  let pinnedBKey = $state<string | null>(null);

  // Active drag state
  type InspectorDrag =
    | { kind: "pan"; startClient: { x: number; y: number }; startVp: ViewportBounds }
    | { kind: "box-zoom"; p0: { x: number; y: number }; p1: { x: number; y: number } }
    | { kind: "axis-x"; startX: number; anchorFrac: number; startVp: ViewportBounds }
    | { kind: "axis-y"; startY: number; anchorFrac: number; startVp: ViewportBounds }
    | { kind: "select-range"; x0: number; x1: number };

  let activeDrag = $state<InspectorDrag | null>(null);
  let dragSession: DragSession | null = null;

  // Coalescing timers & rAF
  let rafId: number | null = null;
  let wheelCommitTimer: ReturnType<typeof setTimeout> | null = null;
  let wheelGestureSeeded = false;
  let lastGestureScale = 1;
  let lastGestureTs = 0;

  // --- Restore / save session state per graph ----------------------------------
  let loadedGraphKey = "";
  $effect(() => {
    const k = graphKey;
    const c = compatKey;
    if (k === loadedGraphKey) return;
    loadedGraphKey = k;
    const saved = graphInspector.loadState(k, c);
    if (saved) {
      viewport = saved.viewport;
      history = ViewportHistory.fromSnapshot({
        entries: saved.historyEntries,
        index: saved.historyIndex,
      });
      mode = saved.mode;
      snapToPoints = saved.snapToPoints;
      axisLock = { ...saved.axisLock };
      showGrid = saved.showGrid;
      showMarkers = saved.showMarkers;
      sidebarOpen = saved.sidebarOpen;
    } else {
      viewport = null;
      history = new ViewportHistory();
      mode = "inspect";
      snapToPoints = true;
      axisLock = { x: false, y: false };
      showGrid = true;
      showMarkers = kind === "video";
      sidebarOpen = true;
    }
    historyRev += 1;
    pinnedAKey = null;
    pinnedBKey = null;
    hiddenSeriesIds = new Set();
  });

  function persistState() {
    if (!loadedGraphKey) return;
    const snap = history.snapshot();
    graphInspector.saveState(loadedGraphKey, {
      viewport: viewport ? cloneViewport(viewport) : null,
      historyEntries: snap.entries,
      historyIndex: snap.index,
      mode,
      snapToPoints,
      axisLock: { ...axisLock },
      showGrid,
      showMarkers,
      sidebarOpen,
      compatKey,
    });
  }

  // --- Derived plot data for Video / Simulation / Compare ----------------------
  const videoQuantityId = $derived(
    videoDoc
      ? videoSlot === "secondary"
        ? videoDoc.secondaryQuantity
        : videoDoc.primaryQuantity
      : null
  );

  const videoPlot = $derived.by(() => {
    if (!videoDoc || !videoQuantityId) return null;
    return buildVideoPlot(videoDoc, videoQuantityId, theme.resolvedDark);
  });

  const simBuilt = $derived.by(() => {
    if (!simDoc || !simSpec) return null;
    void theme.revision;
    const th = readSceneTheme();
    const body = Math.max(0, Math.min(simDoc.bodies.length - 1, simDoc.selectedBody));
    return buildPlot(simSpec, simDoc.result, simDoc.tracks, simDoc.bodies, body, th);
  });

  const compareBuilt = $derived.by(() => {
    if (!compareDoc) return null;
    void theme.revision;
    const c = compareDoc.comparison;
    const available = availableCompareQuantities(c);
    const chosenId = comparePrefs.quantities[comparePaneIndex] ?? available[0]?.id ?? "y";
    const q = COMPARE_QUANTITY[available.some((a) => a.id === chosenId) ? chosenId : (available[0]?.id ?? "y")];
    const t = readCanvasTheme();
    const colors = { measured: trackColor(compareDoc.trackIds[0] ?? 1, t.dark), model: t.ink };
    return {
      q,
      built: c ? buildCompareSeries(c, q, colors) : null,
    };
  });

  const simPlotInput = $derived.by((): PlotInput | null => {
    if (kind === "sim" && simDoc && simSpec && simBuilt) {
      const visible = simBuilt.series.filter((s) => !hiddenSeriesIds.has(s.id));
      const events =
        simSpec.x === "t"
          ? (simDoc.result?.diagnostics.events ?? []).map((e) => ({ t: e.t_s, label: e.description }))
          : [];
      return {
        series: visible,
        x: simBuilt.x,
        y: simBuilt.y,
        xRange: simSpec.x === "t" ? [simDoc.t0, simDoc.tEnd] : null,
        cursorT: simDoc.t,
        hoverT: null,
        events,
        showLegend: visible.length > 1,
        dataVersion: simBuilt.version + hiddenSeriesIds.size * 1000,
        viewport,
        showGrid,
        showMarkers,
        suppressBuiltInTooltip: true,
        emptyText: "No data to plot.",
      };
    }
    if (kind === "compare" && compareDoc && compareBuilt) {
      const b = compareBuilt.built;
      const allSeries = b ? [b.model, b.measured] : [];
      const visible = allSeries.filter((s) => !hiddenSeriesIds.has(s.id));
      return {
        series: visible,
        x: b?.x ?? { sym: { base: "t" }, unit: "s" },
        y: b?.y ?? { sym: compareBuilt.q.sym, unit: compareBuilt.q.unit },
        xRange: b?.xRange ?? null,
        cursorT: compareDoc.cursorT,
        hoverT: null,
        residuals: comparePrefs.residualStrip ? (b?.residuals ?? null) : null,
        showLegend: visible.length > 1,
        dataVersion: (compareDoc.comparison?.samples.length ?? 0) * 13 + comparePaneIndex + hiddenSeriesIds.size * 1000,
        viewport,
        showGrid,
        showMarkers,
        suppressBuiltInTooltip: true,
        emptyText: "No comparison data available.",
      };
    }
    return null;
  });

  const seriesToggles = $derived.by((): SeriesToggleItem[] => {
    if (kind === "sim" && simBuilt) {
      return simBuilt.series.map((s) => ({
        id: s.id,
        label: s.label,
        color: s.color,
        visible: !hiddenSeriesIds.has(s.id),
      }));
    }
    if (kind === "compare" && compareBuilt?.built) {
      const arr = [compareBuilt.built.model, compareBuilt.built.measured];
      return arr.map((s) => ({
        id: s.id,
        label: s.label,
        color: s.color,
        visible: !hiddenSeriesIds.has(s.id),
      }));
    }
    return [];
  });

  const graphTitle = $derived.by(() => {
    if (kind === "video" && videoPlot) return sentenceCase(videoPlot.quantity.title);
    if (kind === "sim" && simSpec) return simSpec.title;
    if (kind === "compare" && compareBuilt) return compareBuilt.q.title;
    return "Graph Inspector";
  });

  const graphSubtitle = $derived.by(() => {
    if (kind === "video" && videoDoc) {
      const slotName = videoSlot === "secondary" ? "Secondary" : "Primary";
      const scope =
        videoDoc.analysisScope === "system"
          ? "System"
          : videoDoc.analysisScope === "compare"
            ? `${videoDoc.selectedTrackIds.length} objects`
            : (videoDoc.activeTrack?.name ?? "Object 1");
      return `${slotName} · ${scope}`;
    }
    if (kind === "sim" && simDoc) return `Simulation · ${simDoc.config.name}`;
    if (kind === "compare" && compareDoc) return `Compare · ${compareDoc.lab.title}`;
    return "";
  });

  const xSymbol = $derived(
    kind === "video" && videoPlot
      ? quantitySymbol(videoPlot.quantity.xLabel)
      : simPlotInput?.x.sym
        ? `${simPlotInput.x.sym.base}${simPlotInput.x.sym.sub ?? ""}`
        : (simPlotInput?.x.title ?? "t")
  );
  const ySymbol = $derived(
    kind === "video" && videoPlot
      ? quantitySymbol(videoPlot.quantity.yLabel)
      : simPlotInput?.y.sym
        ? `${simPlotInput.y.sym.base}${simPlotInput.y.sym.sub ?? ""}`
        : (simPlotInput?.y.title ?? "y")
  );
  const xUnit = $derived(
    kind === "video" && videoPlot ? videoPlot.quantity.xUnit : (simPlotInput?.x.unit ?? "")
  );
  const yUnit = $derived(
    kind === "video" && videoPlot ? videoPlot.quantity.yUnit : (simPlotInput?.y.unit ?? "")
  );

  const timePlot = $derived(
    kind === "video" && videoPlot
      ? videoPlot.quantity.id !== "y_x"
      : kind === "sim" && simSpec
        ? simSpec.x === "t"
        : kind === "compare" && compareBuilt
          ? !compareBuilt.q.path
          : true
  );

  const canSelectRange = $derived(
    kind === "video" && !!videoDoc && !!videoDoc.snapshot.calibration && timePlot
  );

  $effect(() => {
    if (mode === "select-range" && !canSelectRange) {
      mode = "inspect";
    }
  });

  // --- Helpers for active renderer bounds & coordinate transforms --------------
  function getPlotRect(): PlotRect | null {
    if (kind === "video") {
      const b = videoRenderer?.getMainBounds();
      return b ? { left: b.left, top: b.top, width: b.width, height: b.height } : null;
    }
    const b = simRenderer?.layout;
    return b ? { left: b.left, top: b.top, width: b.width, height: b.height } : null;
  }

  function getRenderedViewport(): ViewportBounds | null {
    if (kind === "video") {
      const b = videoRenderer?.getMainBounds();
      return b ? { xMin: b.xMin, xMax: b.xMax, yMin: b.yMin, yMax: b.yMax } : null;
    }
    const b = simRenderer?.layout;
    return b ? { xMin: b.xMin, xMax: b.xMax, yMin: b.yMin, yMax: b.yMax } : null;
  }

  function getRendererAutoBounds(): ViewportBounds | null {
    return kind === "video"
      ? (videoRenderer?.getAutoBounds() ?? null)
      : (simRenderer?.getAutoBounds() ?? null);
  }

  // --- Cached inspectable points (rebuilt only on data/viewport/resize) --------
  let pointCacheSig = "";
  let cachedPoints: InspectedPoint[] = [];
  let cachedAllPoints: InspectedPoint[] = [];

  const autoFits = $derived(
    videoDoc && videoPlot && videoDoc.inspectorTab !== "interval"
      ? shownAutoFits(videoDoc, videoPlot)
      : []
  );

  function rebuildPointCache(force = false): void {
    const rect = getPlotRect();
    const vp = getRenderedViewport();
    if (!rect || !vp) {
      cachedPoints = [];
      cachedAllPoints = [];
      return;
    }
    const seriesSig = videoPlot
      ? videoPlot.series.map((s) => `${s.id}:${s.samples.length}:${s.details?.size ?? 0}`).join(";")
      : "";
    const sig = `${kind}|${rect.left},${rect.top},${rect.width},${rect.height}|${vp.xMin},${vp.xMax},${vp.yMin},${vp.yMax}|${videoDoc?.snapshot.history.revision ?? 0}|${videoDoc?.activeTrackId ?? ""}|${videoDoc?.analysisScope ?? ""}|${videoDoc?.selectedTrackIds.join(",") ?? ""}|${videoDoc?.measurementView ?? ""}|${videoDoc?.showUncertainty ?? false}|${videoDoc?.showImpactMarkers ?? false}|${videoPlot?.styleKey ?? ""}|${seriesSig}|${videoQuantityId ?? ""}|${simPlotInput?.dataVersion ?? 0}|${videoDoc?.curveFitResult?.rms ?? ""}|${autoFits.map((a) => `${a.key}:${a.fit.rms}`).join(",")}`;
    if (!force && sig === pointCacheSig) return;
    pointCacheSig = sig;

    if (kind === "video" && videoDoc && videoPlot) {
      const fitShown =
        videoDoc.fitConfig.enabled &&
        videoPlot.quantity.fitTarget !== null &&
        videoDoc.curveFitResult?.target === videoPlot.quantity.fitTarget &&
        videoDoc.inspectorTab !== "interval";
      const pts = buildVideoInspectedPoints({
        quantity: videoPlot.quantity,
        series: videoPlot.series,
        rect,
        viewport: vp,
        curveFit: fitShown ? videoDoc.curveFitResult : null,
        autoFits,
        fit: null,
        baseSamples: videoPlot.baseSamples,
        originalByObject: videoPlot.originalByObject,
        impactFramesByObject: videoPlot.impactFramesByObject,
      });
      cachedPoints = pts;
      cachedAllPoints = pts;
    } else if (simPlotInput) {
      cachedPoints = buildSimInspectedPoints({ input: simPlotInput, rect, viewport: vp, includeAll: false });
      cachedAllPoints = buildSimInspectedPoints({ input: simPlotInput, rect, viewport: vp, includeAll: true });
    } else {
      cachedPoints = [];
      cachedAllPoints = [];
    }
  }

  const pinnedA = $derived.by(() => {
    void viewport;
    void canvasW;
    void canvasH;
    void videoPlot;
    void simPlotInput;
    if (!pinnedAKey) return null;
    rebuildPointCache();
    return cachedAllPoints.find((p) => p.key === pinnedAKey) ?? null;
  });

  const pinnedB = $derived.by(() => {
    void viewport;
    void canvasW;
    void canvasH;
    void videoPlot;
    void simPlotInput;
    if (!pinnedBKey) return null;
    rebuildPointCache();
    return cachedAllPoints.find((p) => p.key === pinnedBKey) ?? null;
  });

  const activePoint = $derived(pinnedA ?? hoveredPoint);

  const comparison = $derived.by(() => {
    if (!pinnedA || !pinnedB) return null;
    return compareInspectedPoints(pinnedA, pinnedB, videoPlot?.baseSamples ?? null);
  });

  const effectiveViewport = $derived(viewport ?? autoBounds);

  const impactCount = $derived.by(() => {
    if (!videoPlot) return 0;
    const frames = new Set<number>();
    for (const s of videoPlot.impactFramesByObject.values()) {
      for (const f of s) frames.add(f);
    }
    return frames.size;
  });

  // --- Painting (requestAnimationFrame coalesced) ------------------------------
  function buildOverlay(): InspectorCanvasOverlay | null {
    const rect = getPlotRect();
    const vp = getRenderedViewport();
    if (!rect || !vp) return null;

    let crosshair: InspectorCanvasOverlay["crosshair"] = null;
    if (!activeDrag && pointerPos && hoverZone === "plot") {
      const snapped = snapToPoints && hoveredPoint !== null;
      const cx = snapped ? hoveredPoint!.cx : pointerPos.x;
      const cy = snapped ? hoveredPoint!.cy : pointerPos.y;
      const dx = snapped ? hoveredPoint!.x : canvasToData(cx, cy, rect, vp).x;
      const dy = snapped ? hoveredPoint!.y : canvasToData(cx, cy, rect, vp).y;
      const xStep = Math.max((vp.xMax - vp.xMin) / 20, 1e-9);
      const yStep = Math.max((vp.yMax - vp.yMin) / 20, 1e-9);
      crosshair = {
        cx,
        cy,
        xText: formatTick(dx, xStep),
        yText: formatTick(dy, yStep),
        snapped,
        color: snapped ? hoveredPoint!.color : undefined,
      };
    }

    const boxZoom =
      activeDrag?.kind === "box-zoom"
        ? {
            x0: activeDrag.p0.x,
            y0: activeDrag.p0.y,
            x1: activeDrag.p1.x,
            y1: activeDrag.p1.y,
          }
        : null;

    const pA = pinnedA ? { x: pinnedA.x, y: pinnedA.y, color: pinnedA.color, tag: pinnedB ? "A" : "●" } : null;
    const pB = pinnedB ? { x: pinnedB.x, y: pinnedB.y, color: pinnedB.color, tag: "B" } : null;
    const gapIndicatorX = !activeDrag && missingNotice ? missingNotice.t : null;

    if (!crosshair && !boxZoom && !pA && !pB && gapIndicatorX === null) return null;
    return { crosshair, boxZoom, pinnedA: pA, pinnedB: pB, gapIndicatorX };
  }

  function paintNow() {
    if (canvasW <= 0 || canvasH <= 0) return;

    if (kind === "video" && videoRenderer && videoDoc && videoPlot) {
      const fitApplies = videoPlot.quantity.fitTarget !== null;
      const fitShown =
        videoDoc.fitConfig.enabled &&
        fitApplies &&
        videoDoc.curveFitResult?.target === videoPlot.quantity.fitTarget &&
        videoDoc.inspectorTab !== "interval";
      const fitRange =
        videoDoc.fitConfig.first !== null &&
        videoDoc.fitConfig.last !== null &&
        (videoDoc.inspectorTab === "interval" || (videoDoc.fitConfig.enabled && fitApplies))
          ? { first: videoDoc.fitConfig.first, last: videoDoc.fitConfig.last }
          : null;

      const baseState: GraphRenderState = {
        quantity: videoPlot.quantity,
        series: videoPlot.series,
        currentFrame: videoDoc.currentFrame,
        hoveredFrame: hoveredPoint?.frame ?? null,
        fit: null,
        curveFit: fitShown ? videoDoc.curveFitResult : null,
        autoFits,
        fitRange,
        showResiduals: (fitShown || autoFits.length > 0) && videoDoc.fitConfig.showResiduals,
        dragSelectX:
          activeDrag?.kind === "select-range"
            ? { x0: activeDrag.x0, x1: activeDrag.x1 }
            : null,
        pointerCanvas: pointerPos,
        showLegend: true,
        baseSamples: videoPlot.baseSamples,
        originalByObject: videoPlot.originalByObject,
        uncertainty: videoPlot.uncertainty,
        boundaries: videoPlot.boundaries,
        impactMarkers: videoPlot.impactMarkers,
        caption: videoPlot.caption,
        styleKey: videoPlot.styleKey,
        viewport,
        showGrid,
        showMarkers,
        suppressBuiltInTooltip: true,
        inspectorOverlay: buildOverlay(),
      };

      videoRenderer.render(baseState);
      const nextAuto = videoRenderer.getAutoBounds();
      if (nextAuto && (!autoBounds || !isValidViewport(autoBounds) || Math.abs(nextAuto.xMin - autoBounds.xMin) > 1e-12 || Math.abs(nextAuto.xMax - autoBounds.xMax) > 1e-12 || Math.abs(nextAuto.yMin - autoBounds.yMin) > 1e-12 || Math.abs(nextAuto.yMax - autoBounds.yMax) > 1e-12)) {
        autoBounds = nextAuto;
      }
      rebuildPointCache();
      // If first pass didn't yet have bounds for overlay, render overlay cleanly
      if (baseState.inspectorOverlay === null && (pointerPos || pinnedA || pinnedB || activeDrag)) {
        const nextOverlay = buildOverlay();
        if (nextOverlay) {
          videoRenderer.render({ ...baseState, inspectorOverlay: nextOverlay });
        }
      }
      return;
    }

    if (simRenderer && simPlotInput) {
      const overlay = buildOverlay();
      simRenderer.render({
        ...simPlotInput,
        inspectorOverlay: overlay,
      });
      const nextAuto = simRenderer.getAutoBounds();
      if (nextAuto && (!autoBounds || Math.abs(nextAuto.xMin - autoBounds.xMin) > 1e-12 || Math.abs(nextAuto.xMax - autoBounds.xMax) > 1e-12 || Math.abs(nextAuto.yMin - autoBounds.yMin) > 1e-12 || Math.abs(nextAuto.yMax - autoBounds.yMax) > 1e-12)) {
        autoBounds = nextAuto;
      }
      rebuildPointCache();
      if (overlay === null && (pointerPos || pinnedA || pinnedB || activeDrag)) {
        const nextOverlay = buildOverlay();
        if (nextOverlay) {
          simRenderer.render({ ...simPlotInput, inspectorOverlay: nextOverlay });
        }
      }
    }
  }

  function schedulePaint() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      paintNow();
    });
  }

  $effect(() => {
    void kind;
    void videoPlot;
    void simPlotInput;
    void videoDoc?.currentFrame;
    void videoDoc?.fitConfig;
    void videoDoc?.curveFitResult;
    void autoFits;
    void videoDoc?.inspectorTab;
    void videoDoc?.showImpactMarkers;
    void viewport;
    void showGrid;
    void showMarkers;
    void snapToPoints;
    void pinnedA;
    void pinnedB;
    void hoveredPoint;
    void missingNotice;
    void activeDrag;
    void pointerPos;
    void hoverZone;
    void canvasW;
    void canvasH;
    void theme.revision;
    schedulePaint();
  });

  // --- Viewport mutation helpers with history & persistence --------------------
  function ensureSeededHistory() {
    if (history.length === 0) {
      const start = getRenderedViewport() ?? getRendererAutoBounds();
      if (start && isValidViewport(start)) {
        history.push(start);
        historyRev += 1;
      }
    }
  }

  function commitViewport(next: ViewportBounds | null) {
    if (wheelCommitTimer) {
      clearTimeout(wheelCommitTimer);
      wheelCommitTimer = null;
    }
    wheelGestureSeeded = false;
    ensureSeededHistory();
    viewport = next ? cloneViewport(next) : null;
    const pushed = next ?? getRendererAutoBounds();
    if (pushed && isValidViewport(pushed)) {
      history.push(pushed);
      historyRev += 1;
    }
    persistState();
    pointCacheSig = "";
    schedulePaint();
  }

  function setLiveViewport(next: ViewportBounds) {
    if (!wheelGestureSeeded) {
      ensureSeededHistory();
      wheelGestureSeeded = true;
    }
    viewport = cloneViewport(next);
    pointCacheSig = "";
    schedulePaint();

    if (wheelCommitTimer) clearTimeout(wheelCommitTimer);
    wheelCommitTimer = setTimeout(() => {
      wheelCommitTimer = null;
      wheelGestureSeeded = false;
      if (viewport && isValidViewport(viewport)) {
        history.push(viewport);
        historyRev += 1;
        persistState();
      }
    }, 320);
  }

  function zoomCenter(factor: number) {
    const rect = getPlotRect();
    const cur = getRenderedViewport();
    if (!rect || !cur) return;
    const next = zoomViewportAt(
      cur,
      rect,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      factor,
      factor,
      axisLock
    );
    commitViewport(next);
  }

  function resetAllView() {
    const auto = getRendererAutoBounds();
    if (auto) {
      ensureSeededHistory();
      viewport = null;
      history.push(auto);
      historyRev += 1;
      persistState();
      pointCacheSig = "";
      schedulePaint();
    } else {
      viewport = null;
      persistState();
      schedulePaint();
    }
  }

  function resetSingleAxis(axis: "x" | "y") {
    const cur = getRenderedViewport();
    const auto = getRendererAutoBounds();
    if (!cur || !auto) return;
    if ((axis === "x" && axisLock.x) || (axis === "y" && axisLock.y)) return;
    const next = resetAxisBounds(cur, auto, axis);
    commitViewport(next);
  }

  function goHistory(dir: -1 | 1) {
    const target = dir < 0 ? history.back() : history.forward();
    if (!target) return;
    historyRev += 1;
    viewport = target;
    persistState();
    pointCacheSig = "";
    schedulePaint();
  }

  // --- Pointer & Gesture Interaction -------------------------------------------
  function getLocalPt(e: { clientX: number; clientY: number }): { x: number; y: number } {
    if (!canvasEl) return { x: 0, y: 0 };
    const r = canvasEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function updateHoverAt(pt: { x: number; y: number }) {
    const rect = getPlotRect();
    const vp = getRenderedViewport();
    if (!rect || !vp) {
      hoverZone = "outside";
      hoveredPoint = null;
      missingNotice = null;
      cursorData = null;
      return;
    }

    const zone = hitTestPlotZone(pt.x, pt.y, rect, canvasW, canvasH);
    hoverZone = zone;
    if (zone !== "plot") {
      hoveredPoint = null;
      missingNotice = null;
      cursorData = null;
      return;
    }

    const d = canvasToData(pt.x, pt.y, rect, vp);
    cursorData = d;
    rebuildPointCache();

    if (snapToPoints || mode === "measure") {
      const snapped = findNearestSnapPoint(
        cachedPoints,
        pt.x,
        pt.y,
        24,
        pinnedA?.objectKey ?? null
      );
      hoveredPoint = snapped;
      if (!snapped && kind === "video" && videoPlot) {
        const primarySeries = videoPlot.series.find((s) => s.role !== "raw-overlay") ?? videoPlot.series[0];
        missingNotice = detectMissingDataAtTime(
          videoPlot.baseSamples ?? primarySeries?.samples,
          videoPlot.quantity,
          d.x,
          primarySeries?.details
        );
      } else {
        missingNotice = null;
      }
    } else {
      hoveredPoint = null;
      if (kind === "video" && videoPlot) {
        const primarySeries = videoPlot.series.find((s) => s.role !== "raw-overlay") ?? videoPlot.series[0];
        missingNotice = detectMissingDataAtTime(
          videoPlot.baseSamples ?? primarySeries?.samples,
          videoPlot.quantity,
          d.x,
          primarySeries?.details
        );
      } else {
        missingNotice = null;
      }
    }
  }

  const canvasCursor = $derived.by(() => {
    if (activeDrag) {
      if (activeDrag.kind === "pan") return "grabbing";
      if (activeDrag.kind === "axis-x") return "ew-resize";
      if (activeDrag.kind === "axis-y") return "ns-resize";
      if (activeDrag.kind === "select-range") return "col-resize";
      return "crosshair";
    }
    if (hoverZone === "x-axis") return axisLock.x ? "not-allowed" : "ew-resize";
    if (hoverZone === "y-axis") return axisLock.y ? "not-allowed" : "ns-resize";
    if (hoverZone !== "plot") return "default";
    if (spaceHeld || mode === "pan") return "grab";
    if (shiftHeld || mode === "box-zoom") return "crosshair";
    if (mode === "select-range") return "col-resize";
    return "crosshair";
  });

  function cancelDrag() {
    activeDrag = null;
    dragSession = null;
    schedulePaint();
  }

  function onCanvasPointerDown(e: PointerEvent) {
    if (!canvasEl) return;
    exportMenuOpen = false;
    const pt = getLocalPt(e);
    pointerPos = pt;
    const rect = getPlotRect();
    const curVp = getRenderedViewport();
    if (!rect || !curVp) return;

    const zone = hitTestPlotZone(pt.x, pt.y, rect, canvasW, canvasH);
    hoverZone = zone;

    // Middle mouse button always pans inside plot
    if (e.button === 1 && zone === "plot") {
      dragSession?.end();
      ensureSeededHistory();
      activeDrag = {
        kind: "pan",
        startClient: { x: e.clientX, y: e.clientY },
        startVp: cloneViewport(curVp),
      };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "grabbing",
        onCancel: cancelDrag,
      });
      return;
    }

    if (e.button !== 0) return;

    // Independent axis drag-zoom
    if (zone === "x-axis") {
      if (axisLock.x) return;
      dragSession?.end();
      ensureSeededHistory();
      const anchorFrac = rect.width > 0 ? Math.max(0, Math.min(1, (pt.x - rect.left) / rect.width)) : 0.5;
      activeDrag = {
        kind: "axis-x",
        startX: pt.x,
        anchorFrac,
        startVp: cloneViewport(curVp),
      };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "ew-resize",
        onCancel: cancelDrag,
      });
      return;
    }

    if (zone === "y-axis") {
      if (axisLock.y) return;
      dragSession?.end();
      ensureSeededHistory();
      const anchorFrac =
        rect.height > 0 ? 1 - Math.max(0, Math.min(1, (pt.y - rect.top) / rect.height)) : 0.5;
      activeDrag = {
        kind: "axis-y",
        startY: pt.y,
        anchorFrac,
        startVp: cloneViewport(curVp),
      };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "ns-resize",
        onCancel: cancelDrag,
      });
      return;
    }

    if (zone !== "plot") return;

    // Space + drag temporarily pans from any mode
    if (spaceHeld || mode === "pan") {
      dragSession?.end();
      ensureSeededHistory();
      activeDrag = {
        kind: "pan",
        startClient: { x: e.clientX, y: e.clientY },
        startVp: cloneViewport(curVp),
      };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "grabbing",
        onCancel: cancelDrag,
      });
      return;
    }

    // Shift + drag or Box Zoom mode draws rectangular zoom selection
    if (e.shiftKey || mode === "box-zoom") {
      dragSession?.end();
      activeDrag = { kind: "box-zoom", p0: pt, p1: pt };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "crosshair",
        onCancel: cancelDrag,
      });
      return;
    }

    // Select Range mode (Video Analysis curve fit / interval selection)
    if (mode === "select-range" && canSelectRange) {
      dragSession?.end();
      activeDrag = { kind: "select-range", x0: pt.x, x1: pt.x };
      dragSession = beginDrag({
        event: e,
        element: canvasEl,
        cursor: "col-resize",
        onCancel: cancelDrag,
      });
      return;
    }

    // Inspect & Measure modes: click to pin / pick two points.
    // Guard pointerdown with dragGuard so dragging from the canvas into the
    // sidebar never initiates accidental text selection.
    dragSession?.end();
    dragSession = beginDrag({
      event: e,
      element: canvasEl,
      onCancel: () => {
        dragSession = null;
      },
    });
    rebuildPointCache();
    const hit = findNearestSnapPoint(cachedPoints, pt.x, pt.y, 28, pinnedA?.objectKey ?? null);

    if (mode === "measure") {
      if (!hit) return;
      if (!pinnedAKey || (pinnedAKey && pinnedBKey)) {
        pinnedAKey = hit.key;
        pinnedBKey = null;
      } else if (hit.key !== pinnedAKey) {
        pinnedBKey = hit.key;
      }
      schedulePaint();
      return;
    }

    // Inspect mode: click pins point (Alt+click sets second point B for quick Δ comparison)
    if (e.altKey && pinnedAKey && hit && hit.key !== pinnedAKey) {
      pinnedBKey = hit.key;
      schedulePaint();
      return;
    }
    if (hit) {
      if (pinnedAKey === hit.key && !pinnedBKey) {
        pinnedAKey = null;
      } else {
        pinnedAKey = hit.key;
        if (pinnedBKey === hit.key) pinnedBKey = null;
      }
    } else {
      pinnedAKey = null;
      pinnedBKey = null;
    }
    schedulePaint();
  }

  function onCanvasPointerMove(e: PointerEvent) {
    if (!canvasEl) return;
    shiftHeld = e.shiftKey;
    const pt = getLocalPt(e);
    pointerPos = pt;

    if (activeDrag) {
      const rect = getPlotRect();
      if (!rect) return;
      if (activeDrag.kind === "pan") {
        const dx = e.clientX - activeDrag.startClient.x;
        const dy = e.clientY - activeDrag.startClient.y;
        viewport = panViewportByPixels(activeDrag.startVp, rect, dx, dy, axisLock);
        pointCacheSig = "";
        schedulePaint();
        return;
      }
      if (activeDrag.kind === "box-zoom") {
        activeDrag = { ...activeDrag, p1: pt };
        schedulePaint();
        return;
      }
      if (activeDrag.kind === "axis-x") {
        const dx = pt.x - activeDrag.startX;
        const factor = Math.exp(dx * 0.006);
        const [xMin, xMax] = zoomAxisAt(
          activeDrag.startVp.xMin,
          activeDrag.startVp.xMax,
          activeDrag.anchorFrac,
          factor
        );
        viewport = { ...activeDrag.startVp, xMin, xMax };
        pointCacheSig = "";
        schedulePaint();
        return;
      }
      if (activeDrag.kind === "axis-y") {
        const dy = pt.y - activeDrag.startY;
        const factor = Math.exp(-dy * 0.006);
        const [yMin, yMax] = zoomAxisAt(
          activeDrag.startVp.yMin,
          activeDrag.startVp.yMax,
          activeDrag.anchorFrac,
          factor
        );
        viewport = { ...activeDrag.startVp, yMin, yMax };
        pointCacheSig = "";
        schedulePaint();
        return;
      }
      if (activeDrag.kind === "select-range") {
        activeDrag = { ...activeDrag, x1: pt.x };
        schedulePaint();
        return;
      }
    }

    updateHoverAt(pt);
    schedulePaint();
  }

  function onCanvasPointerUp(e: PointerEvent) {
    if (!activeDrag) {
      dragSession?.end();
      dragSession = null;
      return;
    }
    const cancelled = e.type === "pointercancel";
    const finished = activeDrag;
    activeDrag = null;
    dragSession?.end();
    dragSession = null;

    if (cancelled) {
      if (finished.kind === "pan" || finished.kind === "axis-x" || finished.kind === "axis-y") {
        viewport = cloneViewport(finished.startVp);
        pointCacheSig = "";
      }
      schedulePaint();
      return;
    }

    const rect = getPlotRect();
    const curVp = getRenderedViewport();

    if (finished.kind === "pan" || finished.kind === "axis-x" || finished.kind === "axis-y") {
      if (viewport && isValidViewport(viewport)) {
        history.push(viewport);
        historyRev += 1;
        persistState();
      }
    } else if (finished.kind === "box-zoom" && rect && curVp) {
      const zoomed = boxZoomViewport(curVp, rect, finished.p0, finished.p1, axisLock, 8);
      if (zoomed) {
        commitViewport(zoomed);
      }
    } else if (finished.kind === "select-range" && rect && curVp && videoDoc && videoPlot) {
      const moved = Math.abs(finished.x1 - finished.x0);
      if (moved >= 6) {
        const tA = canvasToData(Math.min(finished.x0, finished.x1), rect.top, rect, curVp).x;
        const tB = canvasToData(Math.max(finished.x0, finished.x1), rect.top, rect, curVp).x;
        const samples = videoPlot.baseSamples ?? videoPlot.series[0]?.samples ?? [];
        const inside = samples.filter((s) => s.t_s >= tA && s.t_s <= tB);
        if (inside.length >= 2) {
          videoDoc.setSelectionRange(inside[0]!.frame, inside[inside.length - 1]!.frame);
          workspace.notify(
            "info",
            `Selected frames ${inside[0]!.frame}–${inside[inside.length - 1]!.frame} for curve fit & interval.`
          );
        }
      }
    }

    if (canvasEl) updateHoverAt(getLocalPt(e));
    schedulePaint();
  }

  function onCanvasPointerLeave() {
    if (activeDrag) return;
    pointerPos = null;
    hoverZone = "outside";
    hoveredPoint = null;
    missingNotice = null;
    cursorData = null;
    schedulePaint();
  }

  function onCanvasDoubleClick(e: MouseEvent) {
    const rect = getPlotRect();
    if (!rect) return;
    const pt = getLocalPt(e);
    const zone = hitTestPlotZone(pt.x, pt.y, rect, canvasW, canvasH);
    if (zone === "x-axis") {
      e.preventDefault();
      resetSingleAxis("x");
    } else if (zone === "y-axis") {
      e.preventDefault();
      resetSingleAxis("y");
    }
  }

  // Non-passive wheel & macOS WebKit GestureEvent listeners on the canvas ONLY
  $effect(() => {
    const el = canvasEl;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      const rect = getPlotRect();
      const curVp = getRenderedViewport();
      if (!rect || !curVp) return;
      const pt = getLocalPt(e);
      const zone = hitTestPlotZone(pt.x, pt.y, rect, canvasW, canvasH);
      if (zone === "outside") return;

      // Consume scrolling/zooming only on the graph itself
      e.preventDefault();
      e.stopPropagation();

      const gesture = classifyWheelGesture({
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        deltaMode: e.deltaMode,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        wheelDeltaY: (e as unknown as { wheelDeltaY?: number }).wheelDeltaY,
      });

      // Avoid double-applying pinch if macOS WebKit GestureEvent already drove it
      if (gesture === "pinch" && performance.now() - lastGestureTs < 80) {
        return;
      }

      const normDy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      const normDx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaMode === 2 ? e.deltaX * 240 : e.deltaX;

      if (zone === "x-axis") {
        if (axisLock.x) return;
        const delta = Math.abs(normDy) >= Math.abs(normDx) ? normDy : normDx;
        const factor = Math.exp(-delta * (gesture === "pinch" ? 0.01 : 0.0025));
        const next = zoomViewportAt(curVp, rect, pt.x, pt.y, factor, 1, { x: false, y: true });
        setLiveViewport(next);
        return;
      }

      if (zone === "y-axis") {
        if (axisLock.y) return;
        const factor = Math.exp(-normDy * (gesture === "pinch" ? 0.01 : 0.0025));
        const next = zoomViewportAt(curVp, rect, pt.x, pt.y, 1, factor, { x: true, y: false });
        setLiveViewport(next);
        return;
      }

      if (gesture === "pinch" || gesture === "wheel-zoom") {
        const sensitivity = gesture === "pinch" ? 0.01 : 0.0022;
        const factor = Math.exp(-normDy * sensitivity);
        const next = zoomViewportAt(curVp, rect, pt.x, pt.y, factor, factor, axisLock);
        setLiveViewport(next);
      } else {
        // Two-finger Mac trackpad panning
        const next = panViewportByPixels(curVp, rect, -normDx, -normDy, axisLock);
        setLiveViewport(next);
      }
      pointerPos = pt;
      updateHoverAt(pt);
    };

    const onGestureStart = (raw: Event) => {
      const e = raw as WebKitGestureEvent;
      e.preventDefault();
      lastGestureScale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
      lastGestureTs = performance.now();
    };

    const onGestureChange = (raw: Event) => {
      const e = raw as WebKitGestureEvent;
      e.preventDefault();
      lastGestureTs = performance.now();
      const rect = getPlotRect();
      const curVp = getRenderedViewport();
      if (!rect || !curVp || !Number.isFinite(e.scale) || e.scale <= 0) return;

      const ratio = e.scale / (lastGestureScale || 1);
      lastGestureScale = e.scale;
      if (!Number.isFinite(ratio) || Math.abs(ratio - 1) < 1e-4) return;

      const anchor =
        typeof e.clientX === "number" && typeof e.clientY === "number"
          ? getLocalPt({ clientX: e.clientX, clientY: e.clientY })
          : (pointerPos ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      const next = zoomViewportAt(curVp, rect, anchor.x, anchor.y, ratio, ratio, axisLock);
      setLiveViewport(next);
    };

    const onGestureEnd = (raw: Event) => {
      raw.preventDefault();
      lastGestureScale = 1;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  });

  // --- Mount canvas renderer, ResizeObserver, DPR watcher & dialog showModal ---
  onMount(() => {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialogEl && !dialogEl.open) {
      dialogEl.showModal();
      void tick().then(() => closeBtnEl?.focus({ preventScroll: true }));
    }

    if (canvasEl && canvasBoxEl) {
      if (kind === "video") {
        videoRenderer = new GraphRenderer(canvasEl);
      } else {
        simRenderer = new PlotRenderer(canvasEl);
      }

      const resizeNow = (w: number, h: number) => {
        const fw = Math.max(1, Math.floor(w));
        const fh = Math.max(1, Math.floor(h));
        canvasW = fw;
        canvasH = fh;
        videoRenderer?.resize(fw, fh);
        simRenderer?.resize(fw, fh);
        pointCacheSig = "";
        paintNow();
      };

      const ro = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect) return;
        resizeNow(rect.width, rect.height);
      });
      ro.observe(canvasBoxEl);

      // Re-size sharply if window moves between Retina and non-Retina displays
      let dprMq: MediaQueryList | null = null;
      const watchDpr = () => {
        dprMq?.removeEventListener("change", onDprChange);
        dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        dprMq.addEventListener("change", onDprChange);
      };
      const onDprChange = () => {
        if (canvasW > 0 && canvasH > 0) resizeNow(canvasW, canvasH);
        watchDpr();
      };
      watchDpr();

      const onWindowBlur = () => {
        spaceHeld = false;
        shiftHeld = false;
      };
      window.addEventListener("blur", onWindowBlur);

      return () => {
        ro.disconnect();
        dprMq?.removeEventListener("change", onDprChange);
        window.removeEventListener("blur", onWindowBlur);
      };
    }
  });

  onDestroy(() => {
    persistState();
    dragSession?.end();
    dragSession = null;
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (wheelCommitTimer) clearTimeout(wheelCommitTimer);
    if (dialogEl?.open) dialogEl.close();
    if (previousFocus?.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  });

  // --- Actions (step, jump, copy, export, keyboard) ----------------------------
  function stepPoint(dir: -1 | 1) {
    rebuildPointCache();
    const cur = pinnedA ?? hoveredPoint;
    const next = stepInspectedPoint(
      cachedAllPoints,
      cur,
      dir,
      cur?.objectKey ?? (videoDoc ? String(videoDoc.activeTrackId) : null)
    );
    if (!next) return;
    pinnedAKey = next.key;
    if (pinnedBKey === next.key) pinnedBKey = null;

    // Gently pan viewport if the newly stepped point lies outside the visible X bounds
    const curVp = getRenderedViewport();
    if (curVp && !axisLock.x && (next.x < curVp.xMin || next.x > curVp.xMax)) {
      const span = curVp.xMax - curVp.xMin;
      commitViewport({ ...curVp, xMin: next.x - span / 2, xMax: next.x + span / 2 });
    } else {
      schedulePaint();
    }
  }

  function jumpToPoint(pt: InspectedPoint) {
    if (kind === "video" && videoDoc && pt.frame !== null) {
      videoDoc.pause();
      videoDoc.seekFrame(pt.frame, "full");
      workspace.notify("info", `Jumped video to frame ${pt.frame}.`);
    } else if (kind === "sim" && simDoc) {
      simDoc.pause();
      simDoc.seek(pt.t, true);
      workspace.notify("info", `Seeked simulation to t = ${formatMinus(pt.t, 3)} s.`);
    } else if (kind === "compare" && compareDoc) {
      const f = compareDoc.frameNearTime(pt.t);
      if (f !== null) {
        compareDoc.lab.pause();
        compareDoc.lab.seekFrame(f, "full");
        workspace.notify("info", `Jumped video to frame ${f}.`);
      }
    }
  }

  async function copyPointValues(pt: InspectedPoint) {
    try {
      await navigator.clipboard.writeText(formatPointClipboard(pt));
      workspace.notify("success", "Copied measurement values to clipboard.");
    } catch {
      workspace.notify("error", "Could not copy measurement values to clipboard.");
    }
  }

  async function copyComparisonValues() {
    if (!comparison) return;
    try {
      await navigator.clipboard.writeText(formatComparisonClipboard(comparison));
      workspace.notify("success", "Copied two-point difference to clipboard.");
    } catch {
      workspace.notify("error", "Could not copy differences to clipboard.");
    }
  }

  function applyComparisonRange() {
    if (!videoDoc || !comparison || comparison.a.frame === null || comparison.b.frame === null) return;
    videoDoc.setSelectionRange(comparison.a.frame, comparison.b.frame);
    workspace.notify(
      "info",
      `Applied frames ${Math.min(comparison.a.frame, comparison.b.frame)}–${Math.max(comparison.a.frame, comparison.b.frame)} to curve fit & interval.`
    );
  }

  function toggleSeriesVisibility(id: string) {
    const next = new Set(hiddenSeriesIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      // Keep at least one series visible
      const visibleCount = seriesToggles.filter((s) => s.visible).length;
      if (visibleCount <= 1) return;
      next.add(id);
    }
    hiddenSeriesIds = next;
    pointCacheSig = "";
    schedulePaint();
  }

  async function handleExport(fmt: "png" | "svg" | "copy") {
    exportMenuOpen = false;
    const visVp = getRenderedViewport();
    try {
      if (kind === "video" && videoDoc && videoPlot) {
        const payload = buildVideoExportPayload(videoDoc, videoPlot, {
          includeFit: videoDoc.inspectorTab !== "interval",
          viewport: visVp,
          showGrid,
          showMarkers,
        });
        const safeName = payload.experimentTitle.replace(/[^a-z0-9_-]+/gi, "_");
        if (fmt === "svg") {
          if (workspace.isDesktop) {
            const svg = buildGraphSvg(payload);
            const bytes = new TextEncoder().encode(svg);
            await videoDoc.exportGraphImage("svg", `${safeName}_${payload.quantity.id}.svg`, bytes);
          } else {
            downloadGraphSvg(payload);
            workspace.notify("success", "Exported visible graph region as SVG.");
          }
        } else if (fmt === "png") {
          if (workspace.isDesktop) {
            const blob = await renderGraphPngBlob(payload, prefs.pngWidth);
            const bytes = new Uint8Array(await blob.arrayBuffer());
            await videoDoc.exportGraphImage("png", `${safeName}_${payload.quantity.id}.png`, bytes);
          } else {
            await downloadGraphPng(payload, prefs.pngWidth);
            workspace.notify("success", `Exported visible graph region as PNG (${pngSizeLabel(prefs.pngWidth)}).`);
          }
        } else {
          await copyGraphPng(payload, prefs.pngWidth);
          workspace.notify("success", "Copied visible graph PNG to clipboard.");
        }
        return;
      }

      if (simPlotInput) {
        const blob = await renderSimPlotPngBlob(
          { ...simPlotInput, viewport: visVp, showGrid, showMarkers },
          graphTitle,
          graphSubtitle,
          prefs.pngWidth
        );
        const safeName = graphTitle.replace(/[^a-z0-9_-]+/gi, "_");
        if (fmt === "copy") {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          workspace.notify("success", "Copied visible graph PNG to clipboard.");
        } else if (kind === "compare" && compareDoc && workspace.isDesktop) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await compareDoc.lab.exportGraphImage("png", `${safeName}.png`, bytes);
        } else {
          triggerBlobDownload(blob, `${safeName}.png`);
          workspace.notify("success", `Exported visible graph region as PNG (${pngSizeLabel(prefs.pngWidth)}).`);
        }
      }
    } catch (err) {
      workspace.notify("error", err instanceof Error ? err.message : "Graph export failed.");
    }
  }

  function isEditable(t: EventTarget | null): boolean {
    if (!(t instanceof HTMLElement)) return false;
    return t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable;
  }

  function onDialogKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (activeDrag) {
        e.preventDefault();
        e.stopPropagation();
        dragSession?.end();
        cancelDrag();
        return;
      }
      if (exportMenuOpen) {
        e.preventDefault();
        e.stopPropagation();
        exportMenuOpen = false;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }

    if (isEditable(e.target)) return;

    if (e.key === "Shift") {
      shiftHeld = true;
      return;
    }

    if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      spaceHeld = true;
      return;
    }

    if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      goHistory(-1);
      return;
    }
    if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      goHistory(1);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    switch (e.key) {
      case "+":
      case "=":
        e.preventDefault();
        zoomCenter(1.35);
        break;
      case "-":
      case "_":
        e.preventDefault();
        zoomCenter(1 / 1.35);
        break;
      case "0":
        e.preventDefault();
        resetAllView();
        break;
      case "[":
        e.preventDefault();
        goHistory(-1);
        break;
      case "]":
        e.preventDefault();
        goHistory(1);
        break;
      case "ArrowLeft":
        e.preventDefault();
        stepPoint(-1);
        break;
      case "ArrowRight":
        e.preventDefault();
        stepPoint(1);
        break;
      case "1":
      case "i":
      case "I":
        e.preventDefault();
        mode = "inspect";
        persistState();
        break;
      case "2":
      case "h":
      case "H":
        e.preventDefault();
        mode = "pan";
        persistState();
        break;
      case "3":
      case "z":
      case "Z":
        e.preventDefault();
        mode = "box-zoom";
        persistState();
        break;
      case "4":
      case "d":
      case "D":
        e.preventDefault();
        mode = "measure";
        persistState();
        break;
      case "5":
      case "r":
      case "R":
        if (canSelectRange) {
          e.preventDefault();
          mode = "select-range";
          persistState();
        }
        break;
      case "s":
      case "S":
        e.preventDefault();
        snapToPoints = !snapToPoints;
        persistState();
        break;
      case "g":
      case "G":
        e.preventDefault();
        showGrid = !showGrid;
        persistState();
        break;
      case "m":
      case "M":
        e.preventDefault();
        showMarkers = !showMarkers;
        persistState();
        break;
    }
  }

  function onDialogKeyup(e: KeyboardEvent) {
    if (e.code === "Space") {
      if (spaceHeld && !isEditable(e.target)) e.preventDefault();
      spaceHeld = false;
    }
    if (e.key === "Shift") shiftHeld = false;
  }

  // --- Floating tooltip positioning (never clipped or covering anchor) ---------
  const showFloatingTip = $derived(
    !activeDrag &&
      pointerPos !== null &&
      hoverZone === "plot" &&
      (mode === "inspect" || mode === "measure") &&
      (hoveredPoint !== null || missingNotice !== null || cursorData !== null)
  );

  const tipPlacement = $derived.by(() => {
    if (!showFloatingTip || !pointerPos) return { left: 8, top: 8 };
    const anchor =
      snapToPoints && hoveredPoint
        ? { x: hoveredPoint.cx, y: hoveredPoint.cy }
        : pointerPos;
    return computeTooltipPosition(
      anchor,
      { width: tipW || 210, height: tipH || 96 },
      { width: canvasW || 800, height: canvasH || 500 },
      10,
      16
    );
  });

  const MODES: { id: InspectorMode; label: string; icon: IconName; shortcut: string; tip: string }[] = [
    { id: "inspect", label: "Inspect", icon: "crosshair", shortcut: "1", tip: "Inspect crosshair & click to pin (1)" },
    { id: "pan", label: "Pan", icon: "hand", shortcut: "2", tip: "Click and drag to pan, or hold Space from any mode (2)" },
    { id: "box-zoom", label: "Box Zoom", icon: "box-zoom", shortcut: "3", tip: "Drag a rectangle to zoom, or hold Shift+drag (3)" },
    { id: "measure", label: "Measure", icon: "tape", shortcut: "4", tip: "Select two points A and B to measure Δ and secant slope (4)" },
    { id: "select-range", label: "Select Range", icon: "range", shortcut: "5", tip: "Drag horizontally to set the curve-fit & interval frame range (5)" },
  ];

  const visibleModes = $derived(
    canSelectRange ? MODES : MODES.filter((m) => m.id !== "select-range")
  );

  function isOutsideDialog(e: PointerEvent): boolean {
    if (!dialogEl) return false;
    const r = dialogEl.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }
</script>

<dialog
  bind:this={dialogEl}
  class="inspector-dialog"
  aria-label={`Graph Inspector: ${graphTitle}`}
  oncancel={(e) => {
    e.preventDefault();
    onClose();
  }}
  onkeydown={onDialogKeydown}
  onkeyup={onDialogKeyup}
  onpointerdown={(e) => {
    if (exportMenuOpen && !(e.target as HTMLElement | null)?.closest(".export-wrap")) {
      exportMenuOpen = false;
    }
    pressedOutside = isOutsideDialog(e);
  }}
  onpointerup={(e) => {
    if (pressedOutside && isOutsideDialog(e) && !activeDrag) {
      onClose();
    }
    pressedOutside = false;
  }}
  onpointercancel={() => {
    pressedOutside = false;
  }}
>
  <div class="shell">
    <!-- Top Compact Toolbar -->
    <header class="toolbar">
      <div class="tb-title">
        <h1>{graphTitle}</h1>
        {#if graphSubtitle}
          <span class="subtitle">{graphSubtitle}</span>
        {/if}
      </div>

      <div class="tb-center">
        <!-- Distinct Interaction Modes -->
        <div class="seg mode-seg" role="group" aria-label="Graph interaction mode">
          {#each visibleModes as m (m.id)}
            <button
              type="button"
              class="seg-item mode-btn"
              aria-pressed={mode === m.id}
              title={m.tip}
              onclick={() => {
                mode = m.id;
                persistState();
              }}
            >
              <Icons name={m.icon} size={13} />
              <span class="mode-lbl">{m.label}</span>
            </button>
          {/each}
        </div>

        <span class="vsep" aria-hidden="true"></span>

        <!-- Viewport History & Zoom Controls -->
        <div class="nav-group" role="group" aria-label="Viewport navigation">
          <button
            type="button"
            class="btn-ghost icon-btn"
            disabled={!canBack}
            aria-label="Previous view"
            title="Previous view ([)"
            onclick={() => goHistory(-1)}
          >
            <Icons name="arrow-left" size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost icon-btn"
            disabled={!canForward}
            aria-label="Next view"
            title="Next view (])"
            onclick={() => goHistory(1)}
          >
            <Icons name="arrow-right" size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label="Zoom out"
            title="Zoom out (−)"
            onclick={() => zoomCenter(1 / 1.35)}
          >
            <Icons name="zoom-out" size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label="Zoom in"
            title="Zoom in (+)"
            onclick={() => zoomCenter(1.35)}
          >
            <Icons name="zoom-in" size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label="Reset view and fit all data"
            title="Fit all data (0)"
            onclick={resetAllView}
          >
            <Icons name="fit" size={14} />
          </button>
        </div>
      </div>

      <div class="tb-right">
        <button
          type="button"
          class="btn-ghost icon-btn"
          aria-pressed={snapToPoints}
          aria-label="Snap crosshair to measured data points"
          title={snapToPoints ? "Snap to data points: On (S)" : "Snap to data points: Off (S)"}
          onclick={() => {
            snapToPoints = !snapToPoints;
            persistState();
          }}
        >
          <Icons name="magnet" size={14} />
        </button>

        <div class="export-wrap">
          <button
            type="button"
            class="btn-ghost icon-btn"
            aria-label="Export visible graph region"
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            title="Export visible graph region"
            onclick={() => (exportMenuOpen = !exportMenuOpen)}
          >
            <Icons name="image" size={14} />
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
                <span>Save visible PNG</span>
              </button>
              {#if kind === "video"}
                <button
                  type="button"
                  role="menuitem"
                  class="menu-item"
                  onclick={() => void handleExport("svg")}
                >
                  <Icons name="export" size={14} />
                  <span>Save visible SVG</span>
                </button>
              {/if}
              <div class="menu-sep"></div>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                onclick={() => void handleExport("copy")}
              >
                <Icons name="copy" size={14} />
                <span>Copy PNG</span>
              </button>
              <div class="menu-sep"></div>
              <PngSizeMenu />
            </div>
          {/if}
        </div>

        <button
          type="button"
          class="btn-ghost icon-btn"
          aria-pressed={sidebarOpen}
          aria-label="Toggle inspector sidebar"
          title={sidebarOpen ? "Hide inspector sidebar" : "Show inspector sidebar"}
          onclick={() => {
            sidebarOpen = !sidebarOpen;
            persistState();
          }}
        >
          <Icons name="sidebar-right" size={15} />
        </button>

        <span class="vsep" aria-hidden="true"></span>

        <button
          type="button"
          bind:this={closeBtnEl}
          class="btn-ghost icon-btn"
          aria-label="Close Graph Inspector"
          title="Close (Esc)"
          onclick={onClose}
        >
          <Icons name="close" size={14} />
        </button>
      </div>
    </header>

    <!-- Main Body: Responsive Graph Stage + Collapsible Sidebar -->
    <div class="body">
      <div class="stage-col">
        <div class="canvas-box" bind:this={canvasBoxEl}>
          <canvas
            bind:this={canvasEl}
            class="inspector-canvas"
            style:cursor={canvasCursor}
            aria-label={`Interactive ${graphTitle} graph`}
            onpointerdown={onCanvasPointerDown}
            onpointermove={onCanvasPointerMove}
            onpointerup={onCanvasPointerUp}
            onpointercancel={onCanvasPointerUp}
            onpointerleave={onCanvasPointerLeave}
            ondblclick={onCanvasDoubleClick}
          ></canvas>

          <!-- Subtle temporary override indicator -->
          {#if spaceHeld || axisLock.x || axisLock.y}
            <div class="mode-badges" aria-hidden="true">
              {#if spaceHeld}<span class="hud badge">Pan (Space)</span>{/if}
              {#if axisLock.x}<span class="hud badge">X locked</span>{/if}
              {#if axisLock.y}<span class="hud badge">Y locked</span>{/if}
            </div>
          {/if}

          <!-- Smart-repositioned Scientific Readout Tooltip -->
          {#if showFloatingTip}
            <div
              class="hud float-tip"
              style="left: {tipPlacement.left}px; top: {tipPlacement.top}px;"
              bind:clientWidth={tipW}
              bind:clientHeight={tipH}
            >
              {#if hoveredPoint}
                {@const pt = hoveredPoint}
                <div class="tip-head">
                  <span class="tip-dot" style:background={pt.color}></span>
                  <span class="tip-title">
                    {pt.frame !== null ? `Frame ${pt.frame}` : `#${pt.sampleIndex}`} · {pt.trackName}
                  </span>
                </div>
                <div class="tip-rows num">
                  <div class="tip-row">
                    <span class="tip-k"><span class="math">t</span></span>
                    <span class="tip-v">{formatMinus(pt.t, 4)} <span class="tip-u">s</span></span>
                  </div>
                  {#if xSymbol !== "t"}
                    <div class="tip-row">
                      <span class="tip-k"><span class="math">{xSymbol}</span></span>
                      <span class="tip-v">
                        {pt.sigmaX !== null
                          ? (formatWithSigma(pt.x, pt.sigmaX, 4)?.text ?? formatSig(pt.x, 4))
                          : formatSig(pt.x, 4)}
                        <span class="tip-u">{xUnit}</span>
                      </span>
                    </div>
                  {/if}
                  {#if pt.smoothedY !== null}
                    {#if pt.rawY !== null}
                      <div class="tip-row">
                        <span class="tip-k">Raw</span>
                        <span class="tip-v">{formatSig(pt.rawY, 4)} <span class="tip-u">{yUnit}</span></span>
                      </div>
                    {/if}
                    <div class="tip-row">
                      <span class="tip-k">Smoothed</span>
                      <span class="tip-v">
                        {formatWithSigma(pt.smoothedY, pt.sigmaY, 4)?.text ?? formatSig(pt.smoothedY, 4)}
                        <span class="tip-u">{yUnit}</span>
                      </span>
                    </div>
                  {:else}
                    <div class="tip-row">
                      <span class="tip-k"><span class="math">{ySymbol}</span></span>
                      <span class="tip-v">
                        {formatWithSigma(pt.y, pt.sigmaY, 4)?.text ?? formatSig(pt.y, 4)}
                        <span class="tip-u">{yUnit}</span>
                      </span>
                    </div>
                  {/if}
                  {#if pt.fitY !== null}
                    <div class="tip-row">
                      <span class="tip-k">Fit</span>
                      <span class="tip-v">{formatSig(pt.fitY, 4)} <span class="tip-u">{pt.fitUnit ?? yUnit}</span></span>
                    </div>
                    {#if pt.residual !== null}
                      <div class="tip-row">
                        <span class="tip-k">Residual</span>
                        <span class="tip-v">{formatSig(pt.residual, 4)} <span class="tip-u">{pt.fitUnit ?? yUnit}</span></span>
                      </div>
                    {/if}
                  {/if}
                </div>
                {#if pt.status}
                  <div class="tip-status" class:warn={pt.status === "poor_fit" || pt.status === "missing"}>
                    {detailStatusText({
                      frame: pt.frame ?? 0,
                      t_s: pt.t,
                      raw: pt.rawY,
                      estimate: pt.smoothedY,
                      sigma: pt.sigmaY,
                      status: pt.status,
                      windowUsed: pt.windowUsed ?? 0,
                      kind: videoPlot ? (measureSpec(videoPlot.quantity.id)?.kind ?? "velocity") : "velocity",
                    })}
                  </div>
                {/if}
                {#if pt.isImpactCandidate}
                  <div class="tip-status warn">Potential velocity change (inferred)</div>
                {/if}
              {:else if missingNotice}
                <div class="tip-status warn">{missingNotice.message}</div>
                {#if cursorData}
                  <div class="tip-rows num">
                    <div class="tip-row">
                      <span class="tip-k"><span class="math">{xSymbol}</span></span>
                      <span class="tip-v">{formatSig(cursorData.x, 4)} <span class="tip-u">{xUnit}</span></span>
                    </div>
                    <div class="tip-row">
                      <span class="tip-k"><span class="math">{ySymbol}</span></span>
                      <span class="tip-v">{formatSig(cursorData.y, 4)} <span class="tip-u">{yUnit}</span></span>
                    </div>
                  </div>
                {/if}
              {:else if cursorData}
                <div class="tip-rows num">
                  <div class="tip-row">
                    <span class="tip-k"><span class="math">{xSymbol}</span></span>
                    <span class="tip-v">{formatSig(cursorData.x, 5)} <span class="tip-u">{xUnit}</span></span>
                  </div>
                  <div class="tip-row">
                    <span class="tip-k"><span class="math">{ySymbol}</span></span>
                    <span class="tip-v">{formatSig(cursorData.y, 5)} <span class="tip-u">{yUnit}</span></span>
                  </div>
                </div>
              {/if}
            </div>
          {/if}
        </div>

        <!-- Slim Instrument Status Strip -->
        <footer class="status-bar">
          <div class="status-left">
            {#if cursorData}
              <span class="coords mono">
                {xSymbol} = {formatSig(cursorData.x, 5)} {xUnit} · {ySymbol} = {formatSig(cursorData.y, 5)} {yUnit}
              </span>
            {:else}
              <span class="hint">
                Pinch or scroll to zoom · Two-finger scroll or Space+drag to pan · Shift+drag box zoom · Drag or double-click axes
              </span>
            {/if}
          </div>

          <div class="status-right">
            {#if comparison}
              <span class="quick-delta num selectable">
                Δ{xSymbol} = {formatSig(comparison.dx, 4)} {xUnit} · Δ{ySymbol} = {formatSig(comparison.dy, 4)} {yUnit}
                {#if comparison.meaningfulSlope && comparison.slope !== null}
                  · {comparison.slopeLabel} = <strong>{formatSig(comparison.slope, 4)} {comparison.slopeUnit ?? ""}</strong>
                {/if}
              </span>
              <button type="button" class="btn-ghost bar-btn" onclick={() => void copyComparisonValues()}>
                Copy Δ
              </button>
              <button
                type="button"
                class="btn-ghost bar-btn"
                onclick={() => {
                  pinnedAKey = null;
                  pinnedBKey = null;
                }}
              >
                Clear
              </button>
            {:else if pinnedA}
              <span class="quick-delta num selectable">
                Pinned {pinnedA.frame !== null ? `F${pinnedA.frame}` : `#${pinnedA.sampleIndex}`} · {ySymbol} = {formatSig(pinnedA.y, 5)} {yUnit}
              </span>
              <button type="button" class="btn-ghost bar-btn" onclick={() => jumpToPoint(pinnedA)}>
                {pinnedA.frame !== null ? `Jump to F${pinnedA.frame}` : "Seek"}
              </button>
              <button type="button" class="btn-ghost bar-btn" onclick={() => void copyPointValues(pinnedA)}>
                Copy
              </button>
              <button type="button" class="btn-ghost bar-btn" onclick={() => (pinnedAKey = null)}>
                Unpin
              </button>
            {/if}
          </div>
        </footer>
      </div>

      {#if sidebarOpen}
        <GraphInspectorSidebar
          {kind}
          {videoDoc}
          videoQuantity={videoPlot?.quantity ?? null}
          {xSymbol}
          {ySymbol}
          {xUnit}
          {yUnit}
          {activePoint}
          {pinnedA}
          {pinnedB}
          {comparison}
          {missingNotice}
          {seriesToggles}
          onToggleSeries={toggleSeriesVisibility}
          {snapToPoints}
          {showGrid}
          {showMarkers}
          {axisLock}
          viewport={effectiveViewport}
          {impactCount}
          {timePlot}
          onSnapChange={(v) => {
            snapToPoints = v;
            persistState();
          }}
          onGridChange={(v) => {
            showGrid = v;
            persistState();
          }}
          onMarkersChange={(v) => {
            showMarkers = v;
            persistState();
          }}
          onAxisLockChange={(axis, locked) => {
            axisLock = axis === "x" ? { ...axisLock, x: locked } : { ...axisLock, y: locked };
            persistState();
          }}
          onApplyManualBounds={(b) => commitViewport(b)}
          onResetView={resetAllView}
          onStepPoint={stepPoint}
          onJumpToPoint={jumpToPoint}
          onCopyPoint={(pt) => void copyPointValues(pt)}
          onClearPins={() => {
            pinnedAKey = null;
            pinnedBKey = null;
          }}
          onSwapPins={() => {
            const tmp = pinnedAKey;
            pinnedAKey = pinnedBKey;
            pinnedBKey = tmp;
          }}
          onCopyComparison={() => void copyComparisonValues()}
          onApplyComparisonRange={kind === "video" ? applyComparisonRange : undefined}
        />
      {/if}
    </div>
  </div>
</dialog>

<style>
  .inspector-dialog {
    width: min(94vw, 1680px);
    height: min(92vh, 1040px);
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-dialog);
    overflow: hidden;
  }

  .inspector-dialog[open] {
    display: flex;
  }

  .inspector-dialog::backdrop {
    background: rgba(0, 0, 0, 0.36);
  }

  @media (prefers-reduced-motion: no-preference) {
    .inspector-dialog[open] {
      animation: inspector-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .inspector-dialog::backdrop {
      animation: backdrop-in 140ms ease;
    }
  }

  @keyframes inspector-in {
    from {
      opacity: 0;
      transform: scale(0.985);
    }
  }

  @keyframes backdrop-in {
    from {
      opacity: 0;
    }
  }

  .shell {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    container-type: inline-size;
    container-name: inspector;
  }

  /* --- Compact Top Toolbar ------------------------------------------------ */
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 40px;
    padding: 4px 10px;
    background: var(--bg-chrome);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }

  .tb-title {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    overflow: hidden;
  }

  .tb-title h1 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .subtitle {
    font-size: var(--text-xs);
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tb-center {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .mode-seg .mode-btn {
    height: 22px;
    padding: 0 8px;
    gap: 5px;
  }

  .mode-seg .mode-btn[aria-pressed="true"] {
    background: var(--accent);
    color: var(--accent-text);
    box-shadow: none;
  }

  .nav-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
  }

  .tb-right {
    display: flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }

  .export-wrap {
    position: relative;
  }

  .export-menu {
    top: calc(100% + 4px);
    right: 0;
    min-width: 184px;
  }

  /* --- Main Body ---------------------------------------------------------- */
  .body {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }

  .stage-col {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
  }

  .canvas-box {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .inspector-canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }

  .mode-badges {
    position: absolute;
    top: 10px;
    left: 56px;
    display: flex;
    gap: 6px;
    pointer-events: none;
  }

  .badge {
    padding: 2px 7px;
    font-size: var(--text-2xs);
    font-weight: 500;
    color: var(--text-secondary);
  }

  /* --- Floating Crosshair Scientific Readout ------------------------------ */
  .float-tip {
    position: absolute;
    z-index: 10;
    min-width: 168px;
    max-width: 260px;
    padding: 7px 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    pointer-events: none;
    background: color-mix(in srgb, var(--bg-surface) 94%, transparent);
  }

  .tip-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
  }

  .tip-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .tip-title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tip-rows {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .tip-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    font-size: var(--text-xs);
    line-height: 1.35;
  }

  .tip-k {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .tip-v {
    color: var(--text-primary);
    text-align: right;
    white-space: nowrap;
  }

  .tip-u {
    color: var(--text-muted);
  }

  .tip-status {
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    padding-top: 2px;
    border-top: 1px solid var(--border);
  }

  .tip-status.warn {
    color: var(--status-warn);
  }

  /* --- Slim Instrument Status Strip --------------------------------------- */
  .status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: 28px;
    padding: 0 10px;
    flex-shrink: 0;
    background: var(--bg-chrome);
    border-top: 1px solid var(--border);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .status-left {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .coords {
    font-size: var(--text-xs);
    color: var(--text-primary);
  }

  .hint {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }

  .status-right {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .quick-delta {
    font-size: var(--text-xs);
    color: var(--text-secondary);
    margin-right: 4px;
    white-space: nowrap;
  }

  .quick-delta strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .bar-btn {
    height: 20px;
    min-width: 0;
    padding: 0 6px;
    font-size: var(--text-2xs);
  }

  @container inspector (max-width: 1020px) {
    .subtitle {
      display: none;
    }
  }

  @container inspector (max-width: 900px) {
    .mode-lbl {
      display: none;
    }
    .mode-seg .mode-btn {
      padding: 0 6px;
    }
  }
</style>
