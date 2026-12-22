<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import type { CameraRegion, Point } from "../adapter/types";
  import { prefs } from "../state/prefs.svelte";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { regionBetween } from "../tracking/shake";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import { formatDegrees, formatNum, nearestClipFrame } from "../utils/format";
  import { trackColor } from "../utils/palette";
  import {
    angleFromOriginImage,
    axisDirsImage,
    canvasToImage,
    clampImagePixel,
    flattenPx,
    imageToCanvas,
    isInsideMedia,
  } from "../video/coords";
  import { StageRenderer } from "../video/stageRenderer";
  import Icons from "./Icons.svelte";
  import TrackingControls from "./TrackingControls.svelte";
  import TrackingResults from "./TrackingResults.svelte";
  import TrackPopover from "./TrackPopover.svelte";
  import ViewGuidesPanel, { type GuideTool } from "./ViewGuidesPanel.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  let canvasEl: HTMLCanvasElement | null = null;
  let stageBoxEl: HTMLDivElement | null = null;
  let renderer: StageRenderer | null = null;

  let zoom = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let spacePanning = $state(false);
  let trackMenuOpen = $state(false);
  let trackWrapEl = $state<HTMLDivElement | null>(null);
  let trackBtnEl = $state<HTMLButtonElement | null>(null);
  // Opening the Objects popover from elsewhere ("tracker:open-objects") may ask
  // to edit one object; the sequence number re-triggers the same request.
  let trackEditRequest = $state<{ trackId: number; seq: number } | null>(null);
  let trackEditSeq = 0;
  // Where focus goes when a popover opened by that event closes
  let trackReturnFocusEl: HTMLElement | null = null;
  // The "Set the scale" card can be dismissed outside the Calibrate tool
  let scaleGuideDismissed = $state(false);
  // Lens and angle tool, inside Calibrate once there is a scale to correct
  let guideTool = $state<GuideTool | null>(null);
  $effect(() => {
    if (prefs.tool !== "calibrate" || !doc.snapshot.calibration || !doc.snapshot.linked) guideTool = null;
  });
  // Shake correction: choosing which part of the picture to follow
  let shakeTool = $state(false);
  let shakePending = $state<CameraRegion | null>(null);
  $effect(() => {
    // Choosing another tool leaves this one
    void prefs.tool;
    shakeTool = false;
  });
  const linked = $derived(doc.snapshot.linked);
  $effect(() => {
    if (!linked) shakeTool = false;
  });

  function openShakeTool() {
    guideTool = null;
    shakeTool = true;
    // Stay on the frame that the scale and axes belong to
    const reference = doc.snapshot.camera_motion?.reference;
    if (reference !== undefined && reference !== doc.currentFrame) doc.seekFrame(reference, "full");
  }

  async function correctShake(region: CameraRegion | null) {
    shakePending = region;
    const result = await doc.correctShake(region);
    shakePending = null;
    if (result === "done") shakeTool = false;
    else if (result === "retry" && !shakeTool) openShakeTool();
  }

  // Overlay menu
  let viewMenuOpen = $state(false);
  let viewWrapEl: HTMLDivElement | null = null;
  let viewBtnEl: HTMLButtonElement | null = null;
  let viewMenuEl = $state<HTMLDivElement | null>(null);

  // Stage geometry, so floating guidance can sit in the letterbox around the frame
  let stageW = $state(0);
  let stageH = $state(0);
  let frameRect = $state<{ x: number; y: number; w: number; h: number } | null>(null);
  let guideW = $state(0);
  let guideH = $state(0);
  let errorGuideH = $state(0);

  type OverlayKey = "showLoupe" | "showAxes" | "showRuler" | "showVectors" | "showGrid";
  const OVERLAYS: { key: OverlayKey; label: string; kbd?: string }[] = [
    { key: "showLoupe", label: "Magnifier", kbd: "L" },
    { key: "showAxes", label: "Coordinate axes" },
    { key: "showRuler", label: "Scale ruler" },
    { key: "showVectors", label: "Motion vectors" },
    { key: "showGrid", label: "Grid" },
  ];

  function toggleOverlay(key: OverlayKey) {
    prefs[key] = !prefs[key];
    doc.tutorialActivity.toggledOverlay = true;
  }

  function viewMenuItems(): HTMLElement[] {
    return viewMenuEl
      ? [...viewMenuEl.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
      : [];
  }

  function openViewMenu() {
    trackMenuOpen = false;
    viewMenuOpen = true;
    void tick().then(() => viewMenuItems()[0]?.focus());
  }

  function closeViewMenu(returnFocus: boolean) {
    viewMenuOpen = false;
    if (returnFocus) viewBtnEl?.focus();
  }

  function onViewMenuKeydown(e: KeyboardEvent) {
    const items = viewMenuItems();
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    switch (e.key) {
      case "ArrowDown":
        next = (i + 1) % items.length;
        break;
      case "ArrowUp":
        next = (i - 1 + items.length) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        closeViewMenu(true);
        return;
      case "Tab":
        closeViewMenu(false);
        return;
      case " ":
      case "Enter":
        // Let the focused item toggle natively instead of play/pause
        e.stopPropagation();
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    items[next]?.focus();
  }

  // Calibrate HUD input bound cleanly to ruler length
  let rulerLengthInput = $state("1");
  let angleDegInput = $state("0.0");

  $effect(() => {
    rulerLengthInput = String(doc.ruler.length_m);
  });

  $effect(() => {
    const rad = doc.snapshot.calibration?.angle_rad ?? doc.draftAngleRad;
    angleDegInput = ((rad * 180) / Math.PI).toFixed(1);
  });

  // High-frequency pointer/drag state stored outside Svelte runes for 60 FPS canvas repaints
  let pointerCanvas: Point | null = null;
  let pointerImage: Point | null = null;
  let dragMarkPreview: { trackId: number; frame: number; pixel: Point } | null = null;
  let dragRulerPreview: { a: Point; b: Point } | null = null;
  let dragAxesPreview: { origin_px: Point; angle_rad: number } | null = null;
  let dragGuidePreview: { a: Point; b: Point } | null = null;
  let dragShakePreview: CameraRegion | null = null;

  type DragKind =
    | { type: "pan"; startClient: Point; startPan: Point }
    | { type: "mark"; trackId: number; frame: number }
    | { type: "guide"; tool: GuideTool }
    | { type: "shake"; from: Point }
    | { type: "ruler-a" }
    | { type: "ruler-b" }
    | { type: "ruler-both"; startImg: Point; origA: Point; origB: Point }
    | { type: "axes-origin" }
    | { type: "axes-rotate"; origin: Point };

  let activeDrag: DragKind | null = null;
  let dragSession: DragSession | null = null;
  let hoverCursor = $state<string>("default");
  let rafHandle: number | null = null;

  function shakeRegion() {
    if (!shakeTool) return null;
    const region = dragShakePreview ?? shakePending ?? doc.snapshot.camera_motion?.region;
    return region ? { region, drawing: dragShakePreview !== null } : null;
  }

  function scheduleRender() {
    if (rafHandle !== null) return;
    rafHandle = requestAnimationFrame(() => {
      rafHandle = null;
      paintNow();
    });
  }

  function paintNow() {
    if (!renderer) return;
    const fitRange =
      doc.fitConfig.enabled && doc.fitConfig.first !== null && doc.fitConfig.last !== null
        ? { first: doc.fitConfig.first, last: doc.fitConfig.last }
        : null;

    renderer.render({
      media: doc.media,
      linked: doc.snapshot.linked,
      frameBuffer: doc.frameBuffer,
      clip: doc.snapshot.clip,
      calibration: doc.snapshot.calibration,
      draftOriginPx: doc.draftOriginPx,
      draftAngleRad: doc.draftAngleRad,
      ruler: doc.ruler,
      tracks: doc.snapshot.tracks,
      activeTrackId: doc.activeTrackId,
      currentFrame: doc.currentFrame,
      hoveredFrame: doc.hoveredFrame,
      fitRange,
      trackSeries: doc.trackSeries,
      primarySeries: doc.primarySeries,
      analysisScope: doc.analysisScope,
      tool: prefs.tool,
      trackingConfig: doc.trackingConfig,
      // Every selected object ready on this frame gets its own windows
      trackingTargets: prefs.tool === "track" ? doc.trackingTargets : undefined,
      trackingOverrides: doc.trackingOverrides,
      trackingRunIds: doc.trackingRunIds,
      showTrajectory: prefs.showTrajectory,
      showAxes: prefs.showAxes,
      showRuler: prefs.showRuler,
      showGrid: prefs.showGrid,
      showVectors: prefs.showVectors,
      showLoupe: prefs.showLoupe,
      zoom,
      panX,
      panY,
      pointerCanvas,
      pointerImage,
      dragMarkPreview,
      dragRulerPreview,
      dragAxesPreview,
      shakeRegion: shakeRegion(),
      viewGuides: guideTool
        ? { guides: doc.snapshot.view_guides ?? null, preview: dragGuidePreview }
        : null,
    });
    syncFrameRect();
  }

  // Mirror the drawn frame's rect (CSS px inside the canvas) for HUD placement
  function syncFrameRect() {
    const vp = renderer?.getViewport();
    if (!vp) return;
    const x = Math.round(vp.offsetX);
    const y = Math.round(vp.offsetY);
    const w = Math.round(vp.drawWidth);
    const h = Math.round(vp.drawHeight);
    const cur = frameRect;
    if (!cur || cur.x !== x || cur.y !== y || cur.w !== w || cur.h !== h) {
      frameRect = { x, y, w, h };
    }
  }

  // Reactively re-paint canvas whenever document state, frame version, overlays, or theme change
  $effect(() => {
    void doc.session;
    void doc.frameVersion;
    void doc.currentFrame;
    void doc.hoveredFrame;
    void doc.snapshot;
    void doc.activeTrackId;
    void doc.ruler;
    void doc.draftOriginPx;
    void doc.draftAngleRad;
    void doc.fitConfig;
    void doc.trackSeries;
    void doc.primarySeries;
    void doc.analysisScope;
    void doc.trackingConfig;
    void doc.trackingTargets;
    void doc.trackingOverrides;
    void doc.trackingRunIds;
    void prefs.tool;
    void guideTool;
    void shakeTool;
    void shakePending;
    void prefs.showTrajectory;
    void prefs.showAxes;
    void prefs.showRuler;
    void prefs.showGrid;
    void prefs.showVectors;
    void prefs.showLoupe;
    void zoom;
    void panX;
    void panY;
    void theme.revision;
    // Playback already advances on animation frames. Scheduling a second
    // callback here can coalesce two consecutive pictures into one repaint.
    if (doc.playing) {
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
      rafHandle = null;
      untrack(paintNow);
    } else {
      scheduleRender();
    }
  });

  // Reset zoom/pan cleanly when switching to a different session
  let lastSessionId = -1;
  $effect(() => {
    if (doc.session !== lastSessionId) {
      lastSessionId = doc.session;
      zoom = 1;
      panX = 0;
      panY = 0;
      dragSession?.end();
      dragSession = null;
      activeDrag = null;
      dragMarkPreview = null;
      dragRulerPreview = null;
      dragAxesPreview = null;
      dragGuidePreview = null;
      dragShakePreview = null;
      shakeTool = false;
      trackMenuOpen = false;
      trackEditRequest = null;
      scaleGuideDismissed = false;
      viewMenuOpen = false;
    }
  });

  onMount(() => {
    if (!canvasEl || !stageBoxEl) return;
    renderer = new StageRenderer(canvasEl);

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || !renderer) return;
      stageW = rect.width;
      stageH = rect.height;
      renderer.resize(rect.width, rect.height);
      paintNow();
    });
    ro.observe(stageBoxEl);

    // Other panels open the Objects popover, optionally editing one object's mass
    const onOpenObjects = (e: Event) => {
      const detail = (e as CustomEvent<{ editTrackId?: number } | null>).detail;
      if (!trackMenuOpen) {
        // Esc returns focus to whatever opened it (the picker may be hidden)
        const active = document.activeElement;
        trackReturnFocusEl =
          active instanceof HTMLElement && active !== document.body ? active : null;
      }
      viewMenuOpen = false;
      trackMenuOpen = true;
      const id = detail?.editTrackId;
      trackEditRequest =
        typeof id === "number" && doc.snapshot.tracks.some((t) => t.id === id)
          ? { trackId: id, seq: ++trackEditSeq }
          : null;
    };
    window.addEventListener("tracker:open-objects", onOpenObjects);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTextInput(e.target)) {
        spacePanning = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spacePanning = false;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    return () => {
      ro.disconnect();
      window.removeEventListener("tracker:open-objects", onOpenObjects);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
    };
  });

  function isTextInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
  }

  function getLocalCanvasPoint(e: PointerEvent | WheelEvent | MouseEvent): Point {
    const rect = canvasEl!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function distToSegment(p: Point, a: Point, b: Point): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  function hitTestCurrentMark(canvasPt: Point): { trackId: number; frame: number } | null {
    const vp = renderer?.getViewport();
    if (!vp) return null;
    const track = doc.activeTrack;
    if (!track) return null;
    const mark = track.marks.find((m) => m.frame === doc.currentFrame);
    if (!mark) return null;
    const pt = imageToCanvas(mark.pixel, vp);
    if (Math.hypot(canvasPt.x - pt.x, canvasPt.y - pt.y) <= 13) {
      return { trackId: track.id, frame: mark.frame };
    }
    return null;
  }

  function hitTestAnyMark(canvasPt: Point): { trackId: number; frame: number } | null {
    const vp = renderer?.getViewport();
    if (!vp) return null;
    const track = doc.activeTrack;
    if (!track) return null;
    let best: { trackId: number; frame: number; d: number } | null = null;
    for (const m of track.marks) {
      const pt = imageToCanvas(m.pixel, vp);
      const d = Math.hypot(canvasPt.x - pt.x, canvasPt.y - pt.y);
      if (d <= 10 && (!best || d < best.d)) {
        best = { trackId: track.id, frame: m.frame, d };
      }
    }
    return best ? { trackId: best.trackId, frame: best.frame } : null;
  }

  function hitTestRuler(canvasPt: Point): "ruler-a" | "ruler-b" | "ruler-both" | null {
    const vp = renderer?.getViewport();
    if (!vp) return null;
    const a = imageToCanvas(doc.ruler.a, vp);
    const b = imageToCanvas(doc.ruler.b, vp);
    if (Math.hypot(canvasPt.x - a.x, canvasPt.y - a.y) <= 14) return "ruler-a";
    if (Math.hypot(canvasPt.x - b.x, canvasPt.y - b.y) <= 14) return "ruler-b";
    if (distToSegment(canvasPt, a, b) <= 9) return "ruler-both";
    return null;
  }

  function hitTestAxes(canvasPt: Point): "axes-origin" | "axes-rotate" | null {
    const vp = renderer?.getViewport();
    if (!vp) return null;
    const origin = doc.snapshot.calibration?.origin_px ?? doc.draftOriginPx;
    const angle = doc.snapshot.calibration?.angle_rad ?? doc.draftAngleRad;
    const o = imageToCanvas(origin, vp);
    if (Math.hypot(canvasPt.x - o.x, canvasPt.y - o.y) <= 15) return "axes-origin";
    const xDir = axisDirsImage(angle, doc.snapshot.calibration?.view, origin).x;
    const rotHandle = { x: o.x + xDir.x * 105, y: o.y + xDir.y * 105 };
    if (Math.hypot(canvasPt.x - rotHandle.x, canvasPt.y - rotHandle.y) <= 16) return "axes-rotate";
    return null;
  }

  function updateCursor(canvasPt: Point) {
    if (activeDrag) {
      hoverCursor = "grabbing";
      return;
    }
    if (spacePanning || prefs.tool === "pan") {
      hoverCursor = hitTestAnyMark(canvasPt) ? "pointer" : "grab";
      return;
    }
    if (shakeTool || (prefs.tool === "calibrate" && guideTool)) {
      hoverCursor = doc.canCalibrateOnFrame ? "crosshair" : "not-allowed";
      return;
    }
    if (prefs.tool === "calibrate") {
      const hit = hitTestRuler(canvasPt);
      hoverCursor = hit === "ruler-both" ? "move" : hit ? "grab" : "crosshair";
      return;
    }
    if (prefs.tool === "axes") {
      const hit = hitTestAxes(canvasPt);
      hoverCursor = hit === "axes-origin" ? "move" : hit === "axes-rotate" ? "grab" : "crosshair";
      return;
    }
    if (prefs.tool === "mark" || prefs.tool === "track") {
      if (hitTestCurrentMark(canvasPt) && doc.canMarkCurrentFrame) {
        hoverCursor = "grab";
      } else {
        hoverCursor = doc.canMarkCurrentFrame ? "crosshair" : "not-allowed";
      }
    }
  }

  function cancelStageDrag() {
    activeDrag = null;
    dragSession = null;
    dragMarkPreview = null;
    dragRulerPreview = null;
    dragAxesPreview = null;
    dragGuidePreview = null;
    dragShakePreview = null;
    if (pointerCanvas) updateCursor(pointerCanvas);
    else hoverCursor = "default";
    scheduleRender();
  }

  function startStageDrag(e: PointerEvent, cursor: string) {
    if (!canvasEl) return;
    dragSession?.end();
    dragSession = beginDrag({
      event: e,
      element: canvasEl,
      cursor,
      onCancel: cancelStageDrag,
    });
  }

  function onPointerDown(e: PointerEvent) {
    if (!canvasEl || !renderer) return;
    const vp = renderer.getViewport();
    if (!vp) return;

    trackMenuOpen = false;
    const cPt = getLocalCanvasPoint(e);
    const imgPt = canvasToImage(cPt, vp);
    pointerCanvas = cPt;
    pointerImage = imgPt;

    // Middle-click or Spacebar or Pan tool pans the canvas
    if (e.button === 1 || (e.button === 0 && (spacePanning || prefs.tool === "pan"))) {
      if (prefs.tool === "pan" && !spacePanning && e.button === 0) {
        const markHit = hitTestAnyMark(cPt);
        if (markHit) {
          doc.seekFrame(markHit.frame, "full");
          return;
        }
      }
      activeDrag = {
        type: "pan",
        startClient: { x: e.clientX, y: e.clientY },
        startPan: { x: panX, y: panY },
      };
      startStageDrag(e, "grabbing");
      updateCursor(cPt);
      return;
    }

    if (e.button !== 0) return;

    // The area to follow for shake
    if (shakeTool) {
      if (doc.canCalibrateOnFrame && isInsideMedia(imgPt, doc.media.width, doc.media.height)) {
        activeDrag = { type: "shake", from: imgPt };
        dragShakePreview = regionBetween(imgPt, imgPt, doc.media.width, doc.media.height);
        startStageDrag(e, "crosshair");
        scheduleRender();
      }
      return;
    }

    // Lens and angle guides
    if (prefs.tool === "calibrate" && guideTool) {
      if (doc.canCalibrateOnFrame && isInsideMedia(imgPt, doc.media.width, doc.media.height)) {
        activeDrag = { type: "guide", tool: guideTool };
        dragGuidePreview = { a: imgPt, b: imgPt };
        startStageDrag(e, "crosshair");
        scheduleRender();
      }
      return;
    }

    // Calibrate tool
    if (prefs.tool === "calibrate") {
      const hit = hitTestRuler(cPt);
      if (hit === "ruler-a") {
        activeDrag = { type: "ruler-a" };
        dragRulerPreview = { a: doc.ruler.a, b: doc.ruler.b };
      } else if (hit === "ruler-b") {
        activeDrag = { type: "ruler-b" };
        dragRulerPreview = { a: doc.ruler.a, b: doc.ruler.b };
      } else if (hit === "ruler-both") {
        activeDrag = {
          type: "ruler-both",
          startImg: imgPt,
          origA: { ...doc.ruler.a },
          origB: { ...doc.ruler.b },
        };
        dragRulerPreview = { a: doc.ruler.a, b: doc.ruler.b };
      } else if (isInsideMedia(imgPt, doc.media.width, doc.media.height)) {
        // Click-and-drag anywhere to draw a fresh calibration ruler immediately!
        const start = clampImagePixel(imgPt, doc.media.width, doc.media.height);
        activeDrag = { type: "ruler-b" };
        dragRulerPreview = { a: start, b: start };
      }
      if (activeDrag) {
        startStageDrag(e, activeDrag.type === "ruler-both" ? "move" : "grabbing");
        updateCursor(cPt);
        scheduleRender();
      }
      return;
    }

    // Axes tool
    if (prefs.tool === "axes") {
      const origin = doc.snapshot.calibration?.origin_px ?? doc.draftOriginPx;
      const angle = doc.snapshot.calibration?.angle_rad ?? doc.draftAngleRad;
      const hit = hitTestAxes(cPt);
      if (hit === "axes-rotate") {
        activeDrag = { type: "axes-rotate", origin };
        dragAxesPreview = { origin_px: origin, angle_rad: angle };
      } else {
        const targetOrigin =
          hit === "axes-origin"
            ? origin
            : clampImagePixel(imgPt, doc.media.width, doc.media.height);
        activeDrag = { type: "axes-origin" };
        dragAxesPreview = { origin_px: targetOrigin, angle_rad: angle };
      }
      startStageDrag(e, activeDrag.type === "axes-origin" ? "move" : "grabbing");
      updateCursor(cPt);
      scheduleRender();
      return;
    }

    // Mark & Track tools
    if (prefs.tool === "mark" || prefs.tool === "track") {
      // Allow dragging current frame's mark for fine subpixel refinement
      const existing = hitTestCurrentMark(cPt);
      if (existing && doc.canMarkCurrentFrame) {
        activeDrag = { type: "mark", trackId: existing.trackId, frame: existing.frame };
        dragMarkPreview = {
          trackId: existing.trackId,
          frame: existing.frame,
          pixel: clampImagePixel(imgPt, doc.media.width, doc.media.height),
        };
        startStageDrag(e, "grabbing");
        updateCursor(cPt);
        scheduleRender();
        return;
      }

      // Direct click placement inside video bounds
      if (isInsideMedia(imgPt, doc.media.width, doc.media.height)) {
        e.preventDefault();
        const clamped = clampImagePixel(imgPt, doc.media.width, doc.media.height);
        // Only auto-advance in Mark mode (not when placing seed in Track mode)
        void doc.placeMark(clamped, prefs.tool === "mark");
      }
    }
  }

  function onPointerMove(e: PointerEvent) {
    if (!canvasEl || !renderer) return;
    const vp = renderer.getViewport();
    if (!vp) return;

    const cPt = getLocalCanvasPoint(e);
    const imgPt = canvasToImage(cPt, vp);
    pointerCanvas = cPt;
    pointerImage = imgPt;

    if (activeDrag) {
      switch (activeDrag.type) {
        case "pan":
          panX = activeDrag.startPan.x + (e.clientX - activeDrag.startClient.x);
          panY = activeDrag.startPan.y + (e.clientY - activeDrag.startClient.y);
          break;
        case "mark":
          dragMarkPreview = {
            trackId: activeDrag.trackId,
            frame: activeDrag.frame,
            pixel: clampImagePixel(imgPt, doc.media.width, doc.media.height),
          };
          break;
        case "shake":
          dragShakePreview = regionBetween(activeDrag.from, imgPt, doc.media.width, doc.media.height);
          break;
        case "guide":
          if (dragGuidePreview) {
            dragGuidePreview = {
              a: dragGuidePreview.a,
              b: clampImagePixel(imgPt, doc.media.width, doc.media.height),
            };
          }
          break;
        case "ruler-a":
          if (dragRulerPreview) {
            dragRulerPreview = {
              a: clampImagePixel(imgPt, doc.media.width, doc.media.height),
              b: dragRulerPreview.b,
            };
          }
          break;
        case "ruler-b":
          if (dragRulerPreview) {
            dragRulerPreview = {
              a: dragRulerPreview.a,
              b: clampImagePixel(imgPt, doc.media.width, doc.media.height),
            };
          }
          break;
        case "ruler-both": {
          const dx = imgPt.x - activeDrag.startImg.x;
          const dy = imgPt.y - activeDrag.startImg.y;
          dragRulerPreview = {
            a: clampImagePixel(
              { x: activeDrag.origA.x + dx, y: activeDrag.origA.y + dy },
              doc.media.width,
              doc.media.height
            ),
            b: clampImagePixel(
              { x: activeDrag.origB.x + dx, y: activeDrag.origB.y + dy },
              doc.media.width,
              doc.media.height
            ),
          };
          break;
        }
        case "axes-origin":
          if (dragAxesPreview) {
            dragAxesPreview = {
              origin_px: clampImagePixel(imgPt, doc.media.width, doc.media.height),
              angle_rad: dragAxesPreview.angle_rad,
            };
          }
          break;
        case "axes-rotate": {
          const view = doc.snapshot.calibration?.view;
          let angle = angleFromOriginImage(flattenPx(activeDrag.origin, view), flattenPx(imgPt, view));
          if (e.shiftKey) {
            const step = (15 * Math.PI) / 180;
            angle = Math.round(angle / step) * step;
          }
          dragAxesPreview = {
            origin_px: activeDrag.origin,
            angle_rad: angle,
          };
          angleDegInput = ((angle * 180) / Math.PI).toFixed(1);
          break;
        }
      }
      scheduleRender();
      return;
    }

    // Update linked hover highlight when hovering near a track mark
    const markHit = hitTestAnyMark(cPt);
    const nextHover = markHit ? markHit.frame : null;
    if (doc.hoveredFrame !== nextHover) {
      doc.hoveredFrame = nextHover;
    }

    updateCursor(cPt);
    scheduleRender();
  }

  function onPointerUp(e: PointerEvent) {
    if (!activeDrag || !canvasEl) return;
    const cancelled = e.type === "pointercancel";
    const drag = activeDrag;
    activeDrag = null;
    dragSession?.end();
    dragSession = null;

    if (cancelled) {
      dragMarkPreview = null;
      dragRulerPreview = null;
      dragAxesPreview = null;
      dragGuidePreview = null;
      dragShakePreview = null;
      updateCursor(getLocalCanvasPoint(e));
      scheduleRender();
      return;
    }

    if (drag.type === "shake" && dragShakePreview) {
      const region = dragShakePreview;
      dragShakePreview = null;
      const scale = renderer?.getViewport()?.scale ?? 1;
      if (Math.max(region.width, region.height) * scale >= 8) void correctShake(region);
    } else if (drag.type === "guide" && dragGuidePreview) {
      const { a, b } = dragGuidePreview;
      dragGuidePreview = null;
      const scale = renderer?.getViewport()?.scale ?? 1;
      // A click is not a line
      if (Math.hypot(b.x - a.x, b.y - a.y) * scale >= 8) {
        void (drag.tool === "edge" ? doc.addStraightEdge(a, b) : doc.addSameLength(a, b));
      }
    } else if (drag.type === "mark" && dragMarkPreview) {
      const pixel = dragMarkPreview.pixel;
      dragMarkPreview = null;
      // Single edit committed on drag release without auto-advancing
      void doc.placeMark(pixel, false);
    } else if (
      (drag.type === "ruler-a" || drag.type === "ruler-b" || drag.type === "ruler-both") &&
      dragRulerPreview
    ) {
      const { a, b } = dragRulerPreview;
      dragRulerPreview = null;
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      const lenM = Number(rulerLengthInput);
      if (span >= 4) {
        doc.ruler = { a, b, length_m: Number.isFinite(lenM) && lenM > 0 ? lenM : 1 };
        if (Number.isFinite(lenM) && lenM > 0) {
          void doc.applyRulerCalibration(a, b, lenM);
        }
      }
    } else if ((drag.type === "axes-origin" || drag.type === "axes-rotate") && dragAxesPreview) {
      const { origin_px, angle_rad } = dragAxesPreview;
      dragAxesPreview = null;
      void doc.updateAxes(origin_px, angle_rad);
    }

    updateCursor(getLocalCanvasPoint(e));
    scheduleRender();
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });

  function onPointerLeave() {
    if (!activeDrag) {
      pointerCanvas = null;
      pointerImage = null;
      if (doc.hoveredFrame !== null) doc.hoveredFrame = null;
      scheduleRender();
    }
  }

  function onContextMenu(e: MouseEvent) {
    e.preventDefault();
    const cPt = getLocalCanvasPoint(e);
    const mark = hitTestCurrentMark(cPt) ?? hitTestAnyMark(cPt);
    if (mark) {
      void doc.eraseMark(mark.frame, mark.trackId);
    }
  }

  function onWheel(e: WheelEvent) {
    if (!canvasEl || !renderer) return;
    const vp = renderer.getViewport();
    if (!vp) return;
    e.preventDefault();

    const shouldZoom = e.ctrlKey || e.metaKey || e.deltaMode !== 0 || zoom <= 1.01;
    if (shouldZoom) {
      const cPt = getLocalCanvasPoint(e);
      const beforeImg = canvasToImage(cPt, vp);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022));
      const nextZoom = Math.max(0.5, Math.min(12, zoom * factor));

      // Keep pixel under cursor stationary while zooming
      const rect = canvasEl.getBoundingClientRect();
      const nextScale = vp.baseScale * nextZoom;
      const drawW = doc.media.width * nextScale;
      const drawH = doc.media.height * nextScale;
      const baseOffX = (rect.width - drawW) / 2;
      const baseOffY = (rect.height - drawH) / 2;
      panX = cPt.x - baseOffX - beforeImg.x * nextScale;
      panY = cPt.y - baseOffY - beforeImg.y * nextScale;
      zoom = nextZoom;
    } else {
      panX -= e.deltaX;
      panY -= e.deltaY;
    }
  }

  function zoomBy(multiplier: number) {
    zoom = Math.max(0.5, Math.min(12, zoom * multiplier));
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

  function applyRulerInput(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(rulerLengthInput);
    if (!Number.isFinite(val) || val <= 0) return;
    void doc.applyRulerCalibration(doc.ruler.a, doc.ruler.b, val);
  }

  function applyAngleInput(e: SubmitEvent) {
    e.preventDefault();
    const deg = Number(angleDegInput);
    if (!Number.isFinite(deg)) return;
    const origin = doc.snapshot.calibration?.origin_px ?? doc.draftOriginPx;
    void doc.updateAxes(origin, (deg * Math.PI) / 180);
  }

  function setOriginToCurrentMark() {
    const mark = doc.activeTrack?.marks.find((m) => m.frame === doc.currentFrame);
    if (!mark) return;
    const angle = doc.snapshot.calibration?.angle_rad ?? doc.draftAngleRad;
    void doc.updateAxes(mark.pixel, angle);
  }

  function retryFrame() {
    void doc.requestFrame(doc.currentFrame, "full");
  }

  function closeTrackMenu(returnFocus: boolean) {
    const invoker = trackReturnFocusEl;
    trackMenuOpen = false;
    if (!returnFocus) return;
    if (invoker?.isConnected) invoker.focus();
    else trackBtnEl?.focus();
  }

  function toggleTrackMenu() {
    if (trackMenuOpen) {
      trackMenuOpen = false;
      return;
    }
    viewMenuOpen = false;
    trackEditRequest = null;
    trackReturnFocusEl = null;
    trackMenuOpen = true;
  }

  // A closed popover forgets any pending edit request and its invoker
  $effect(() => {
    if (!trackMenuOpen) {
      trackEditRequest = null;
      trackReturnFocusEl = null;
    }
  });

  function jumpToClip() {
    doc.seekFrame(nearestClipFrame(doc.snapshot.clip, doc.currentFrame), "full");
  }

  const activeTrackColor = $derived(trackColor(doc.activeTrackId, theme.resolvedDark));
  const currentFrameHasMark = $derived(
    doc.activeTrack?.marks.some((m) => m.frame === doc.currentFrame) ?? false
  );
  const currentMarkScore = $derived(
    doc.activeTrack?.automatic[String(doc.currentFrame)] ?? null
  );
  // Confidence band in the status palette; the number always travels with it.
  const scoreBand = $derived(
    currentMarkScore === null
      ? null
      : currentMarkScore >= 0.8
        ? "ok"
        : currentMarkScore >= 0.6
          ? "warn"
          : "err"
  );
  const activeMass = $derived(doc.activeTrack?.mass_kg ?? null);
  // Calibrate and Axes act on the whole scene, not on one object
  const showObjectPicker = $derived(
    trackMenuOpen || (prefs.tool !== "calibrate" && prefs.tool !== "axes")
  );
  const clipIsAhead = $derived(
    nearestClipFrame(doc.snapshot.clip, doc.currentFrame) > doc.currentFrame
  );
  const showScaleGuide = $derived(
    !doc.snapshot.calibration &&
      !doc.tutorialOpen &&
      !shakeTool &&
      (prefs.tool === "calibrate" || !scaleGuideDismissed)
  );

  // The scale card sits in the letterbox above the frame when it fits there
  // (top = frameTop − height − 8), otherwise top-left over the stage. Its width
  // follows the stage only (never its own placement), so the fit test can't
  // oscillate; wide enough that the Calibrate sentence stays on one line.
  const GUIDE_GAP = 8;
  const guideLayout = $derived.by(() => {
    const r = frameRect;
    const maxW = Math.round(Math.max(240, Math.min(600, stageW - 2 * GUIDE_GAP)));
    if (r && guideH > 0) {
      const above = r.y - guideH - GUIDE_GAP;
      if (above >= GUIDE_GAP / 2) {
        return {
          top: Math.max(GUIDE_GAP, above),
          left: Math.max(GUIDE_GAP, Math.min(r.x, stageW - guideW - GUIDE_GAP)),
          maxW,
        };
      }
    }
    return { top: 12, left: 12, maxW };
  });

  // Tracking results sit top-left too, under whichever guidance card is showing
  const resultsTop = $derived.by(() => {
    if (doc.frameError && errorGuideH > 0) return 12 + errorGuideH + GUIDE_GAP;
    if (!doc.frameError && showScaleGuide && guideH > 0) return guideLayout.top + guideH + GUIDE_GAP;
    return 12;
  });
  // Leave the bottom row (zoom, readouts) clear
  const resultsMaxH = $derived(stageH > 0 ? Math.round(stageH - resultsTop - 48) : null);

  // Bottom-left readout: only what no other overlay is already showing
  const cornerScale = $derived(
    doc.snapshot.calibration && !prefs.showRuler && prefs.tool !== "calibrate"
      ? doc.snapshot.calibration.pixels_per_meter
      : null
  );
  const axesAngle = $derived(doc.snapshot.calibration?.angle_rad ?? doc.draftAngleRad);
  const cornerAngle = $derived(Math.abs(axesAngle) > 1e-3 ? axesAngle : null);
  const cornerFps = $derived(doc.snapshot.clip.capture_fps);
  const showCorner = $derived(cornerScale !== null || cornerAngle !== null || cornerFps !== null);
</script>

{#snippet actIcon(kind: "rotate" | "target" | "eraser" | "link" | "arrow-right" | "arrow-left")}
  <svg
    class="act-icon"
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {#if kind === "rotate"}
      <path d="M4.6 4.6A5 5 0 1 1 3.2 8.2" />
      <path d="M4.6 1.6v3h3" />
    {:else if kind === "target"}
      <circle cx="8" cy="8" r="4.25" />
      <path d="M8 1.75v2.5M8 11.75v2.5M1.75 8h2.5M11.75 8h2.5" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
    {:else if kind === "eraser"}
      <path d="M6 13.5L2.9 10.4a1.1 1.1 0 0 1 0-1.6l5.9-5.9a1.1 1.1 0 0 1 1.6 0l2.7 2.7a1.1 1.1 0 0 1 0 1.6L7.6 13.5Z" />
      <path d="M5.4 6.3l4.3 4.3M7.6 13.5h5.9" />
    {:else if kind === "link"}
      <path d="M6.6 9.4l2.8-2.8" />
      <path d="M7.4 4.8l1.1-1.1a2.7 2.7 0 0 1 3.8 3.8l-1.1 1.1" />
      <path d="M8.6 11.2l-1.1 1.1a2.7 2.7 0 0 1-3.8-3.8l1.1-1.1" />
    {:else if kind === "arrow-right"}
      <path d="M3 8h9.5M9 4.5L12.5 8 9 11.5" />
    {:else}
      <path d="M13 8H3.5M7 4.5L3.5 8 7 11.5" />
    {/if}
  </svg>
{/snippet}

<svelte:window
  onpointerdown={(e) => {
    const target = e.target as Node | null;
    if (trackMenuOpen && !(target && trackWrapEl?.contains(target))) trackMenuOpen = false;
    if (viewMenuOpen && !(target && viewWrapEl?.contains(target))) {
      const hadFocus = viewMenuEl?.contains(document.activeElement) ?? false;
      viewMenuOpen = false;
      // Clicking somewhere unfocusable leaves focus on the trigger, not on <body>
      if (hadFocus) {
        setTimeout(() => {
          if (!document.activeElement || document.activeElement === document.body) viewBtnEl?.focus();
        }, 0);
      }
    }
  }}
  onkeydown={(e) => {
    if (e.key !== "Escape" || !viewMenuOpen || e.defaultPrevented) return;
    // A dialog or a popover holding focus gets this Escape first
    if (document.querySelector("dialog[open]") || document.activeElement?.closest(".popover")) return;
    e.preventDefault();
    closeViewMenu(true);
  }}
/>

<section class="stage-root" aria-label="Video Workspace">
  <!-- Context bar: active object, then the controls for the active tool -->
  <div class="hud-shell">
    <div class="hud-bar" class:tool-track={prefs.tool === "track"} class:no-picker={!showObjectPicker}>
      <div class="hud-left">
        {#if showObjectPicker}
          <div class="track-trigger-wrap" bind:this={trackWrapEl}>
            <button
              type="button"
              class="btn-ghost track-btn"
              bind:this={trackBtnEl}
              aria-expanded={trackMenuOpen}
              data-tutorial-target="objects"
              onclick={toggleTrackMenu}
              title="Select or manage object tracks"
            >
              <span class="dot" style="background: {activeTrackColor};"></span>
              <span class="track-label">{doc.activeTrack?.name ?? "Object 1"}</span>
              {#if activeMass !== null}
                <span class="track-mass num">{activeMass} kg</span>
              {/if}
              <span class="chev"><Icons name="chevron-down" size={10} /></span>
            </button>

            {#if trackMenuOpen}
              <TrackPopover
                {doc}
                editRequest={trackEditRequest}
                onClose={() => closeTrackMenu(true)}
              />
            {/if}
          </div>

          <span class="vsep" role="separator" aria-orientation="vertical"></span>
        {/if}

        <!-- Contextual controls for the active tool -->
        <div class="hud-ctx">
          {#if shakeTool}
            {#if doc.stabilizing}
              <span class="status muted">Following the background…</span>
            {:else}
              <button type="button" class="btn-ghost sm act" disabled={!doc.canCalibrateOnFrame}
                title="Follow details everywhere in the picture"
                onclick={() => void correctShake(null)}>
                {@render actIcon("target")}<span>Use whole picture</span>
              </button>
              {#if doc.snapshot.camera_motion}
                <button type="button" class="btn-ghost sm act"
                  title="Go back to measurements that include the camera's movement"
                  onclick={() => void doc.commitEdit({ type: "clear_camera_motion" })}>
                  {@render actIcon("rotate")}<span>Remove correction</span>
                </button>
              {/if}
              <button type="button" class="btn sm" onclick={() => (shakeTool = false)}>Done</button>
            {/if}
          {:else if prefs.tool === "mark"}
            {#if doc.snapshot.linked}
              <label class="check" title="Automatically advance by clip stride after placing a mark">
                <input type="checkbox" bind:checked={prefs.autoAdvance} />
                <span>Auto-advance</span>
              </label>
            {/if}

            {#if !doc.snapshot.linked && doc.isExample}
              <span class="group">
                <span class="note" title="The example ships with marks but no video">Example · no video</span>
                {#if import.meta.env.MODE !== "chromebook"}
                  <button
                    type="button"
                    class="btn-ghost sm act"
                    onclick={() => void doc.relinkVideo()}
                    title="Link a video file to this example"
                  >
                    {@render actIcon("link")}<span>Link video…</span>
                  </button>
                {/if}
              </span>
            {:else if !doc.snapshot.linked && import.meta.env.MODE === "chromebook" && !doc.snapshot.source}
              <span class="note">Data only · no matching video reference</span>
            {:else if !doc.snapshot.linked}
              <span class="group">
                <span class="status warn">Video offline</span>
                <button
                  type="button"
                  class="btn-ghost sm act"
                  onclick={() => void doc.relinkVideo()}
                  title="Relink original video file to mark frames"
                >
                  {@render actIcon("link")}<span>Relink…</span>
                </button>
              </span>
            {:else if !doc.currentFrameInClip}
              <span class="group">
                <span class="status warn">Outside the clip</span>
                <button type="button" class="btn-ghost sm act" onclick={jumpToClip}>
                  {@render actIcon(clipIsAhead ? "arrow-right" : "arrow-left")}<span>Jump to clip</span>
                </button>
              </span>
            {:else if !doc.canMarkCurrentFrame}
              <span class="status muted">Loading frame…</span>
            {/if}

            {#if currentFrameHasMark}
              <button
                type="button"
                class="btn-ghost sm act"
                onclick={() => void doc.eraseMark(doc.currentFrame)}
                title="Erase mark on current frame (Delete / Right-click)"
              >
                {@render actIcon("eraser")}<span>Erase<span class="long">{" mark"}</span></span>
              </button>
            {/if}

            {#if currentMarkScore !== null}
              <span class="status num {scoreBand}" title="Assisted tracking match score">
                Match {(currentMarkScore * 100).toFixed(0)}%
              </span>
            {/if}
          {:else if prefs.tool === "calibrate" && guideTool}
            <div class="seg" role="group" aria-label="Lens and angle guide">
              <button type="button" class="seg-item" aria-pressed={guideTool === "edge"} onclick={() => (guideTool = "edge")}>
                Straight edge
              </button>
              <button type="button" class="seg-item" aria-pressed={guideTool === "length"} onclick={() => (guideTool = "length")}>
                Same length
              </button>
            </div>
            {#if !doc.canCalibrateOnFrame}
              <span class="status muted">Loading frame…</span>
            {/if}
            {#if doc.snapshot.view_guides}
              <button
                type="button"
                class="btn-ghost sm act"
                title="Remove every guide and go back to the picture as filmed"
                onclick={() => void doc.commitEdit({ type: "clear_view" })}
              >
                {@render actIcon("rotate")}<span>Clear</span>
              </button>
            {/if}
            <button type="button" class="btn sm" onclick={() => (guideTool = null)}>Done</button>
          {:else if prefs.tool === "calibrate"}
            <form class="group" onsubmit={applyRulerInput}>
              <label class="field">
                <span>Length</span>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  bind:value={rulerLengthInput}
                  class="num-field"
                  aria-label="Calibration ruler length in meters"
                />
                <span class="unit">m</span>
              </label>
              <button type="submit" class="btn sm">Apply</button>
            </form>
            {#if doc.snapshot.calibration}
              <span class="readout num">
                {formatNum(doc.snapshot.calibration.pixels_per_meter, 1)} <span class="unit">px/m</span>
              </span>
              {#if doc.snapshot.linked}
                <button
                  type="button"
                  class="btn-ghost sm act"
                  title="Correct lens bend and a camera that wasn't square to the motion"
                  onclick={() => (guideTool = "edge")}
                >
                  {@render actIcon("target")}<span>Lens &amp; angle{doc.snapshot.calibration.view ? ": on" : ""}</span>
                </button>
              {/if}
            {/if}
          {:else if prefs.tool === "axes"}
            <form class="group" onsubmit={applyAngleInput}>
              <label class="field">
                <span>Angle</span>
                <input
                  type="number"
                  step="0.5"
                  bind:value={angleDegInput}
                  class="num-field"
                  aria-label="Coordinate axes angle in degrees"
                />
                <span class="unit">°</span>
              </label>
              <button type="submit" class="btn sm">Set</button>
            </form>
            <button
              type="button"
              class="btn-ghost sm act"
              title="Reset the axes angle to 0°"
              onclick={() => {
                const origin = doc.snapshot.calibration?.origin_px ?? doc.draftOriginPx;
                void doc.updateAxes(origin, 0);
              }}
            >
              {@render actIcon("rotate")}<span><span class="long">{"Reset to "}</span>0°</span>
            </button>
            {#if currentFrameHasMark}
              <button
                type="button"
                class="btn-ghost sm act"
                onclick={setOriginToCurrentMark}
                title="Move coordinate origin to the current frame's mark"
              >
                {@render actIcon("target")}<span>Origin at mark</span>
              </button>
            {/if}
          {:else if prefs.tool === "track"}
            <TrackingControls {doc} />
          {:else}
            <span class="hint">Drag to pan · Click a point to jump to its frame</span>
          {/if}
        </div>
      </div>

      <!-- Overlays -->
      <div class="hud-right">
        {#if doc.snapshot.linked && prefs.tool !== "track" && !guideTool && !doc.trackingActive}
          <button type="button" class="btn-ghost sm act" aria-pressed={shakeTool}
            disabled={!shakeTool && !doc.stabilizing && !doc.canCalibrateOnFrame}
            title={doc.snapshot.camera_motion ? "Remove the correction, or choose what it follows" : "Correct measurements for camera movement. Use the frame where you set the scale."}
            onclick={() => doc.stabilizing ? void doc.requestFrame(doc.currentFrame, "full") : shakeTool ? (shakeTool = false) : doc.snapshot.camera_motion ? openShakeTool() : void correctShake(null)}>
            {doc.stabilizing ? "Cancel scan" : doc.snapshot.camera_motion ? "Shake correction: on" : "Correct shake"}
          </button>
        {/if}
        <div class="view-menu-anchor" bind:this={viewWrapEl}>
          <button
            type="button"
            class="btn-ghost icon-btn view-btn"
            bind:this={viewBtnEl}
            aria-haspopup="menu"
            aria-expanded={viewMenuOpen}
            aria-label="Overlays"
            title="Overlays"
            data-tutorial-target="overlays"
            onclick={() => (viewMenuOpen ? closeViewMenu(false) : openViewMenu())}
          >
            <Icons name="layers" size={15} />
          </button>

          {#if viewMenuOpen}
            <div
              class="menu view-menu"
              role="menu"
              aria-label="Overlays"
              tabindex="-1"
              bind:this={viewMenuEl}
              onkeydown={onViewMenuKeydown}
            >
              {#each OVERLAYS as o (o.key)}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={prefs[o.key]}
                  class="menu-item"
                  onclick={() => toggleOverlay(o.key)}
                >
                  <span class="menu-check">
                    {#if prefs[o.key]}<Icons name="check" size={12} />{/if}
                  </span>
                  <span>{o.label}</span>
                  {#if o.kbd}<kbd>{o.kbd}</kbd>{/if}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>

  <!-- Retina Video & Overlay Canvas -->
  <div class="canvas-wrap" bind:this={stageBoxEl}>
    <canvas
      bind:this={canvasEl}
      class="stage-canvas"
      aria-busy={doc.frameLoading}
      style="cursor: {hoverCursor};"
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerUp}
      onpointerleave={onPointerLeave}
      oncontextmenu={onContextMenu}
      onwheel={onWheel}
      ondblclick={() => {
        if (prefs.tool === "pan") resetView();
      }}
    ></canvas>

    <!-- Guidance, pinned where the student is looking. The cards never take
         pointer events themselves; only their buttons do. -->
    {#if doc.frameError}
      <div class="guide hud" role="alert" bind:offsetHeight={errorGuideH}>
        <div class="guide-head">
          <span class="guide-icon err"><Icons name="alert" size={13} /></span>
          <span class="guide-title">Couldn't load this frame</span>
        </div>
        <p class="guide-text">{doc.frameError}</p>
        <div class="guide-actions">
          <button type="button" class="btn sm" onclick={retryFrame}>Retry</button>
        </div>
      </div>
    {:else if showScaleGuide}
      <div
        class="guide hud"
        class:guide-row={prefs.tool !== "calibrate"}
        role="note"
        aria-label="Set the scale"
        style:top="{guideLayout.top}px"
        style:left="{guideLayout.left}px"
        style:max-width="{guideLayout.maxW}px"
        bind:offsetWidth={guideW}
        bind:offsetHeight={guideH}
      >
        {#if prefs.tool === "calibrate"}
          <span class="guide-title">Set the scale</span>
          <p class="guide-text">
            Drag the ruler's ends onto something of known length, type that length above, then press
            Apply.
          </p>
        {:else}
          <p class="guide-text">Marks are saved in pixels until you set the scale.</p>
          <button type="button" class="btn sm" onclick={() => (prefs.tool = "calibrate")}>
            Calibrate
          </button>
          <button
            type="button"
            class="btn-ghost guide-close"
            aria-label="Dismiss"
            title="Dismiss"
            onclick={() => (scaleGuideDismissed = true)}
          >
            <Icons name="close" size={10} />
          </button>
        {/if}
      </div>
    {/if}

    {#if shakeTool && !doc.frameError}
      <div class="guide hud shake-guide" role="note" aria-label="Correct shake">
        <span class="guide-title">Choose what the shake correction follows</span>
        <p class="guide-text">
          The whole picture usually works best. If people fill most of it, drag a box around something
          that never moves instead. Make it as wide as the motion and just as far from the camera,
          such as the track with the table edge below it.
        </p>
      </div>
    {/if}

    {#if guideTool && !doc.frameError}
      <ViewGuidesPanel {doc} tool={guideTool} maxHeight={Math.max(120, stageH - 60)} />
    {/if}

    <!-- Per-object results of the last tracking run (takes pointer events itself only) -->
    {#if !shakeTool && !guideTool}
      <TrackingResults {doc} top={resultsTop} maxHeight={resultsMaxH} />
    {/if}

    <!-- Scale (when the ruler is hidden), axes rotation and capture-rate override -->
    {#if showCorner}
      <div class="corner-info hud num">
        {#if cornerScale !== null}
          <span>{formatNum(cornerScale, 1)} <span class="unit">px/m</span></span>
        {/if}
        {#if cornerAngle !== null}
          {#if cornerScale !== null}<span class="sep" aria-hidden="true">·</span>{/if}
          <span title="Axes rotation"><span class="math">θ</span> {formatDegrees(cornerAngle)}</span>
        {/if}
        {#if cornerFps !== null}
          {#if cornerScale !== null || cornerAngle !== null}<span class="sep" aria-hidden="true">·</span>{/if}
          <span class="fps" title="Capture frame rate override">{cornerFps} <span class="unit">fps</span></span>
        {/if}
      </div>
    {/if}

    <!-- Zoom -->
    <div class="zoom hud" role="group" aria-label="Canvas zoom">
      <button
        type="button"
        class="btn-ghost zoom-btn"
        aria-label="Zoom out"
        title="Zoom out"
        onclick={() => zoomBy(1 / 1.25)}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M3.5 8h9" />
        </svg>
      </button>
      <button
        type="button"
        class="btn-ghost zoom-readout num"
        title="Reset zoom to fit"
        onclick={resetView}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        class="btn-ghost zoom-btn"
        aria-label="Zoom in"
        title="Zoom in"
        onclick={() => zoomBy(1.25)}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M3.5 8h9M8 3.5v9" />
        </svg>
      </button>
    </div>
  </div>
</section>

<style>
  .stage-root {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
    background: var(--bg-stage);
  }

  /* --- Context bar ------------------------------------------------------ */
  /* The shell is the size container; the bar inside it can then change its
     own height and wrapping at narrow widths. */
  .hud-shell {
    position: relative;
    z-index: 5;
    container: stagebar / inline-size;
    flex-shrink: 0;
    background: var(--bg-chrome);
    border-bottom: 1px solid var(--border);
  }

  .hud-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: var(--bar-h);
    padding: 0 7px 0 6px;
  }

  .hud-left {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
  }

  /* Tool controls: low-priority bits hide via container queries; whatever
     still doesn't fit wraps onto another line (never a hidden scroller). */
  .hud-ctx {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 12px;
    row-gap: 4px;
    flex: 1 1 auto;
    min-width: 0;
    padding-left: 6px;
  }

  .no-picker .hud-ctx {
    padding-left: 8px;
  }

  .hud-right {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .track-trigger-wrap {
    position: relative;
    flex-shrink: 0;
  }

  .track-btn {
    height: 24px;
    padding: 0 6px 0 8px;
    gap: 7px;
    max-width: 220px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .track-label {
    min-width: 0;
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
  }

  .track-mass {
    font-size: var(--text-sm);
    font-weight: 400;
    color: var(--text-muted);
  }

  .chev {
    display: inline-flex;
    color: var(--text-muted);
    margin-left: -1px;
  }

  .group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    height: var(--control-h-sm);
    font-size: var(--text-sm);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  /* Labels share the control's vertical centre so their baselines meet the
     input and button text. */
  .field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--control-h-sm);
    font-size: var(--text-sm);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .field > span {
    display: inline-flex;
    align-items: center;
    height: var(--control-h-sm);
  }

  .num-field {
    width: 64px;
    height: var(--control-h-sm);
    padding: 0 6px;
    font-size: var(--text-sm);
  }

  .unit {
    color: var(--text-muted);
  }

  .field .unit {
    margin-left: -2px;
  }

  .note {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
    white-space: nowrap;
  }

  .sm {
    height: var(--control-h-sm);
    min-width: 0;
    padding: 0 7px;
    font-size: var(--text-sm);
    flex-shrink: 0;
  }

  /* Secondary actions: icon + text ghost buttons. The hover fill bleeds
     slightly past the text rhythm. */
  .act {
    gap: 5px;
    padding: 0 8px 0 6px;
    margin: 0 -3px;
  }

  .act-icon {
    flex-shrink: 0;
  }

  .btn.sm {
    padding: 0 10px;
  }

  .readout {
    font-size: var(--text-sm);
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .hint {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .status {
    flex-shrink: 0;
  }

  .view-menu-anchor {
    position: relative;
  }

  .view-btn {
    width: 24px;
    min-width: 24px;
    height: 24px;
  }

  .view-menu {
    top: calc(100% + 6px);
    right: 0;
    min-width: 196px;
  }

  .menu-check {
    display: inline-flex;
    width: 12px;
    flex-shrink: 0;
    color: var(--text-primary);
  }

  .view-menu .menu-item {
    gap: 7px;
    padding: 0 8px 0 7px;
  }

  /* --- Canvas well ------------------------------------------------------ */
  .canvas-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .stage-canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }

  /* Guidance card: never blocks the canvas; only its buttons are clickable */
  .guide {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 2;
    /* Width never depends on the computed left, so placement settles at once */
    width: max-content;
    max-width: 280px;
    padding: 8px 12px 9px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    border-radius: var(--radius-md);
    pointer-events: none;
  }

  .shake-guide {
    max-width: 320px;
  }

  .guide button {
    pointer-events: auto;
  }

  /* One-line variant: sentence, action, dismiss */
  .guide-row {
    flex-direction: row;
    align-items: center;
    gap: 10px;
    padding: 6px 6px 6px 12px;
  }

  .guide-row .guide-text {
    font-size: var(--text-sm);
    color: var(--text-primary);
  }

  .guide-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 16px;
  }

  .guide-icon {
    display: inline-flex;
  }

  .guide-icon.err {
    color: var(--status-err);
  }

  .guide-title {
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: 16px;
    color: var(--text-primary);
  }

  .guide-close {
    width: 20px;
    min-width: 20px;
    height: 20px;
    padding: 0;
    margin-left: -4px;
    border-radius: var(--radius-xs);
    color: var(--text-muted);
  }

  .guide-text {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 15px;
    color: var(--text-secondary);
    text-wrap: pretty;
  }

  .guide-actions {
    display: flex;
    gap: 6px;
    margin-top: 7px;
  }

  /* Bottom corners */
  .corner-info {
    position: absolute;
    left: 12px;
    bottom: 12px;
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .corner-info .sep {
    color: var(--text-muted);
  }

  .corner-info .math {
    font-size: 12px;
  }

  .fps {
    color: var(--status-warn);
  }

  .fps .unit {
    color: inherit;
    opacity: 0.75;
  }

  .zoom {
    position: absolute;
    right: 12px;
    bottom: 12px;
    display: inline-flex;
    align-items: center;
    gap: 0;
    height: 24px;
    padding: 2px;
  }

  .zoom-btn,
  .zoom-readout {
    height: 20px;
    min-width: 20px;
    border-radius: 3px;
  }

  .zoom-btn {
    width: 20px;
    padding: 0;
  }

  .zoom-readout {
    min-width: 40px;
    padding: 0 4px;
    font-size: var(--text-xs);
    font-weight: 500;
  }

  /* --- Narrow stage: drop the least important bits first ---------------- */
  /* Auto-track needs the room for its parameters */
  @container stagebar (max-width: 880px) {
    .tool-track .track-mass {
      display: none;
    }
  }

  @container stagebar (max-width: 640px) {
    .hud-ctx {
      column-gap: 10px;
    }
    .track-mass {
      display: none;
    }
    .track-label {
      max-width: 96px;
    }
  }

  @container stagebar (max-width: 520px) {
    .long {
      display: none;
    }
  }

  /* Narrowest panes: the tool area wraps onto as many lines as it needs and
     the bar grows; the picker and overlay button stay on the first line. */
  @container stagebar (max-width: 460px) {
    .hud-bar {
      height: auto;
      min-height: var(--bar-h);
      align-items: flex-start;
      padding-block: 7px;
    }
    .hud-left {
      align-items: flex-start;
    }
    .hud-left > .vsep {
      margin-top: 4px;
    }
    .hud-ctx {
      flex-wrap: wrap;
      overflow: visible;
      row-gap: 4px;
      column-gap: 10px;
      min-height: 24px;
      padding: 1px 0 1px 6px;
    }
    .no-picker .hud-ctx {
      padding-left: 8px;
    }
  }
</style>
