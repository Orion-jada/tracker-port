<script lang="ts">
  /**
   * Tracked footage with the model's prediction drawn over it. Inspect-only: marks are
   * edited in Video Analysis; here you pan, zoom, hover and click a frame to seek.
   */
  import { onDestroy, onMount, untrack } from "svelte";
  import type { Point } from "../../adapter/types";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import type { CompareDoc } from "../../compare/compareDoc.svelte";
  import { drawCompareOverlay } from "../../compare/overlay";
  import { comparePrefs } from "../../compare/workspace.svelte";
  import { prefs } from "../../state/prefs.svelte";
  import { theme } from "../../state/theme.svelte";
  import { trackColor } from "../../utils/palette";
  import { canvasToImage, imageToCanvas } from "../../video/coords";
  import { StageRenderer } from "../../video/stageRenderer";
  import Icons from "../Icons.svelte";

  interface Props {
    cmp: CompareDoc;
  }
  let { cmp }: Props = $props();
  const lab = $derived(cmp.lab);

  let canvasEl: HTMLCanvasElement | null = null;
  let boxEl: HTMLDivElement | null = null;
  let renderer: StageRenderer | null = null;
  let zoom = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let drag: { from: Point; panX: number; panY: number; moved: boolean } | null = null;
  let dragSession: DragSession | null = null;
  let cursor = $state("default");
  let displayOpen = $state(false);
  let displayWrap = $state<HTMLDivElement | null>(null);

  const comparedTracks = $derived(lab.snapshot.tracks.filter((t) => cmp.trackIds.includes(t.id)));
  const primaryTrackId = $derived(cmp.trackIds[0] ?? lab.activeTrackId);
  const measuredColor = $derived.by(() => {
    void theme.revision;
    return trackColor(primaryTrackId, theme.resolvedDark);
  });

  /** Measured pixels by frame for a single compared object (residual links need them). */
  const measuredByFrame = $derived.by(() => {
    if (cmp.trackIds.length !== 1) return null;
    const t = comparedTracks[0];
    if (!t) return null;
    return new Map(t.marks.map((m) => [m.frame, m.pixel]));
  });


  function paint() {
    if (!renderer) return;
    const c = cmp.comparison;
    renderer.render({
      media: lab.media,
      linked: lab.snapshot.linked,
      frameBuffer: lab.frameBuffer,
      clip: lab.snapshot.clip,
      calibration: lab.snapshot.calibration,
      draftOriginPx: lab.draftOriginPx,
      draftAngleRad: lab.draftAngleRad,
      ruler: lab.ruler,
      tracks: comparePrefs.showMeasured ? comparedTracks : [],
      activeTrackId: primaryTrackId,
      currentFrame: lab.currentFrame,
      hoveredFrame: lab.hoveredFrame,
      fitRange: null,
      trackSeries: {},
      primarySeries: null,
      analysisScope: "single",
      tool: "pan",
      trackingConfig: lab.trackingConfig,
      showTrajectory: comparePrefs.showMeasured,
      showAxes: prefs.showAxes,
      showRuler: false,
      showGrid: prefs.showGrid,
      showVectors: false,
      showLoupe: false,
      zoom,
      panX,
      panY,
      pointerCanvas: null,
      pointerImage: null,
      dragMarkPreview: null,
      dragRulerPreview: null,
      dragAxesPreview: null,
      overlay: c
        ? (ctx, vp, style) =>
            drawCompareOverlay(ctx, vp, style, {
              comparison: c,
              measured: measuredByFrame,
              currentFrame: lab.currentFrame,
              hoveredFrame: lab.hoveredFrame,
              showPath: comparePrefs.showModelPath,
              showMarkers: comparePrefs.showModelMarkers,
              showResiduals: comparePrefs.showResiduals,
            })
        : null,
    });
  }

  $effect(() => {
    void lab.frameVersion;
    void lab.currentFrame;
    void lab.hoveredFrame;
    void lab.snapshot;
    void cmp.comparison;
    void cmp.trackIds;
    void comparePrefs.showMeasured;
    void comparePrefs.showModelPath;
    void comparePrefs.showModelMarkers;
    void comparePrefs.showResiduals;
    void prefs.showAxes;
    void prefs.showGrid;
    void zoom;
    void panX;
    void panY;
    void theme.revision;
    // Svelte batches effect runs, so painting here coalesces like a frame callback
    // and still updates when the window is occluded (rAF pauses there)
    untrack(paint);
  });

  onMount(() => {
    if (!canvasEl || !boxEl) return;
    renderer = new StageRenderer(canvasEl);
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r || !renderer) return;
      renderer.resize(r.width, r.height);
      paint();
    });
    ro.observe(boxEl);
    // Make sure the playhead frame is decoded at full size
    lab.settleCurrentFrame();
    const onDoc = (e: PointerEvent) => {
      if (displayOpen && displayWrap && !displayWrap.contains(e.target as Node)) displayOpen = false;
    };
    document.addEventListener("pointerdown", onDoc, true);
    return () => {
      ro.disconnect();
      document.removeEventListener("pointerdown", onDoc, true);
    };
  });

  function local(e: PointerEvent | WheelEvent | MouseEvent): Point {
    const r = canvasEl!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Nearest compared frame under the pointer: a measured mark or a predicted ring. */
  function frameAt(p: Point): number | null {
    const vp = renderer?.getViewport();
    const c = cmp.comparison;
    if (!vp) return null;
    let best: { frame: number; d: number } | null = null;
    const consider = (frame: number, px: Point) => {
      const q = imageToCanvas(px, vp);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < 14 && (!best || d < best.d)) best = { frame, d };
    };
    if (c && (comparePrefs.showModelMarkers || comparePrefs.showModelPath)) {
      for (const o of c.overlay_pixels) if (o.pixel) consider(o.frame, o.pixel);
    }
    if (comparePrefs.showMeasured) for (const t of comparedTracks) for (const m of t.marks) consider(m.frame, m.pixel);
    return (best as { frame: number; d: number } | null)?.frame ?? null;
  }

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0 || !canvasEl) return;
    dragSession?.end();
    drag = { from: local(e), panX, panY, moved: false };
    dragSession = beginDrag({
      event: e,
      element: canvasEl,
      onCancel: () => {
        drag = null;
        dragSession = null;
        cursor = "grab";
      },
    });
  }
  function onPointerMove(e: PointerEvent) {
    const p = local(e);
    if (drag) {
      const dx = p.x - drag.from.x;
      const dy = p.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      panX = drag.panX + dx;
      panY = drag.panY + dy;
      cursor = "grabbing";
      dragSession?.setCursor("grabbing");
      return;
    }
    const f = frameAt(p);
    lab.hoveredFrame = f;
    cursor = f !== null ? "pointer" : "grab";
  }
  function onPointerUp(e: PointerEvent) {
    if (!canvasEl) return;
    const cancelled = e.type === "pointercancel";
    const d = drag;
    drag = null;
    dragSession?.end();
    dragSession = null;
    cursor = "grab";
    if (!cancelled && d && !d.moved) {
      const f = frameAt(local(e));
      if (f !== null) {
        lab.pause();
        lab.seekFrame(f, "full");
      }
    }
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });
  function onLeave() {
    if (!drag) lab.hoveredFrame = null;
  }

  function onWheel(e: WheelEvent) {
    const vp = renderer?.getViewport();
    if (!vp || !canvasEl) return;
    e.preventDefault();
    const shouldZoom = e.ctrlKey || e.metaKey || e.deltaMode !== 0 || zoom <= 1.01;
    if (shouldZoom) {
      const c = local(e);
      const before = canvasToImage(c, vp);
      const next = Math.max(0.5, Math.min(12, zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022))));
      const r = canvasEl.getBoundingClientRect();
      const s = vp.baseScale * next;
      panX = c.x - (r.width - lab.media.width * s) / 2 - before.x * s;
      panY = c.y - (r.height - lab.media.height * s) / 2 - before.y * s;
      zoom = next;
    } else {
      panX -= e.deltaX;
      panY -= e.deltaY;
    }
  }

  function zoomBy(m: number) {
    zoom = Math.max(0.5, Math.min(12, zoom * m));
    if (zoom <= 1) {
      panX = 0;
      panY = 0;
    }
  }
  function resetView() {
    zoom = 1;
    panX = 0;
    panY = 0;
  }

  const statusText = $derived(
    cmp.status === "deriving" ? "Fitting initial conditions…" : cmp.status === "running" && !cmp.comparison ? "Comparing…" : null
  );
</script>

<div class="stage" bind:this={boxEl}>
  <canvas
    bind:this={canvasEl}
    aria-label="Tracked video with the model's prediction drawn over it. Click a mark to go to its frame."
    style:cursor
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onpointerleave={onLeave}
    onwheel={onWheel}
    ondblclick={resetView}
  ></canvas>

  <div class="legend hud" role="toolbar" aria-label="Overlay layers">
    <button type="button" class="chip" aria-label="Measured" aria-pressed={comparePrefs.showMeasured} onclick={() => (comparePrefs.showMeasured = !comparePrefs.showMeasured)} title="Measured marks and path">
      <svg width="16" height="10" aria-hidden="true"><circle cx="8" cy="5" r="3.5" fill={measuredColor} /></svg>
      <span class="lbl">Measured</span>
    </button>
    <button type="button" class="chip" aria-label="Model" aria-pressed={comparePrefs.showModelPath} onclick={() => (comparePrefs.showModelPath = !comparePrefs.showModelPath)} title="Model path between frames">
      <svg width="18" height="10" aria-hidden="true"><line x1="1" y1="5" x2="17" y2="5" stroke="currentColor" stroke-width="1.75" stroke-dasharray="4 3" /></svg>
      <span class="lbl">Model</span>
    </button>
    <button type="button" class="chip" aria-label="At frames" aria-pressed={comparePrefs.showModelMarkers} onclick={() => (comparePrefs.showModelMarkers = !comparePrefs.showModelMarkers)} title="Predicted position at each measured frame">
      <svg width="14" height="10" aria-hidden="true"><circle cx="7" cy="5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
      <span class="lbl">At frames</span>
    </button>
    <button
      type="button"
      class="chip"
      aria-label="Residuals"
      aria-pressed={comparePrefs.showResiduals}
      disabled={cmp.trackIds.length !== 1}
      onclick={() => (comparePrefs.showResiduals = !comparePrefs.showResiduals)}
      title="Line from each measured mark to the predicted position"
    >
      <svg width="16" height="10" aria-hidden="true"><line x1="2" y1="8" x2="14" y2="2" stroke="currentColor" stroke-width="1.25" /></svg>
      <span class="lbl">Residuals</span>
    </button>
    <div class="display-wrap" bind:this={displayWrap}>
      <button type="button" class="chip" aria-haspopup="true" aria-expanded={displayOpen} onclick={() => (displayOpen = !displayOpen)}>
        Display
        <Icons name="chevron-down" size={10} />
      </button>
      {#if displayOpen}
        <div class="popover display-pop" role="group" aria-label="Display">
          <label class="opt"><span>Coordinate axes</span><input type="checkbox" bind:checked={prefs.showAxes} /></label>
          <label class="opt"><span>Grid</span><input type="checkbox" bind:checked={prefs.showGrid} /></label>
        </div>
      {/if}
    </div>
  </div>

  {#if statusText || cmp.status === "error"}
    <div class="status-slot" aria-live="polite">
      <div class="hud status-chip" class:err={cmp.status === "error"}>
        {#if cmp.status === "error"}<Icons name="alert" size={12} />{:else}<span class="spinner" aria-hidden="true"></span>{/if}
        <span>{cmp.status === "error" ? cmp.error : statusText}</span>
      </div>
    </div>
  {/if}

  <div class="zoom hud" role="group" aria-label="Zoom">
    <button type="button" class="btn-ghost icon-btn" aria-label="Zoom out" title="Zoom out" onclick={() => zoomBy(1 / 1.25)}><Icons name="zoom-out" size={13} /></button>
    <button type="button" class="btn-ghost icon-btn" aria-label="Zoom in" title="Zoom in" onclick={() => zoomBy(1.25)}><Icons name="zoom-in" size={13} /></button>
    <button type="button" class="btn-ghost icon-btn" aria-label="Fit frame" title="Fit frame (double-click)" onclick={resetView}><Icons name="fit" size={13} /></button>
  </div>
</div>

<style>
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    background: var(--bg-chrome);
    container-type: size;
  }
  @container (max-width: 480px) {
    .chip .lbl {
      display: none;
    }
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
  .legend {
    position: absolute;
    top: 8px;
    left: 8px;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--radius-md);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 7px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-xs);
    cursor: default;
    opacity: 0.55;
  }
  .chip[aria-pressed="true"],
  .chip[aria-expanded] {
    opacity: 1;
    color: var(--text-primary);
  }
  .chip[aria-pressed="true"] {
    background: var(--bg-active);
  }
  .chip:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .chip:disabled {
    opacity: 0.3;
  }
  .chip:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .display-wrap {
    position: relative;
  }
  .display-pop {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    min-width: 180px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    z-index: 5;
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: 24px;
    padding: 0 6px;
    font-size: var(--text-xs);
    color: var(--text-primary);
    border-radius: var(--radius-sm);
  }
  .opt:hover {
    background: var(--bg-hover);
  }
  .zoom {
    position: absolute;
    right: 8px;
    bottom: 8px;
    display: flex;
    gap: 1px;
    padding: 2px;
    border-radius: var(--radius-md);
  }
  .zoom .icon-btn {
    width: 24px;
    min-width: 24px;
    height: 22px;
  }
  .status-slot {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 12px;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .status-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: min(560px, 80%);
    padding: 4px 9px;
    border-radius: var(--radius-md);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .status-chip.err {
    color: var(--status-err);
  }
  .spinner {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1.5px solid var(--border-strong);
    border-top-color: var(--text-secondary);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
