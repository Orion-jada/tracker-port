<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import type { DragStart, Handle } from "../../sim/models/types";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import { simPrefs, type GridMode, type TrailMode } from "../../sim/simPrefs.svelte";
  import { isBodyGrab, SceneRenderer, type SceneInput } from "../../sim/scene/renderer";
  import { readSceneTheme } from "../../sim/scene/theme";
  import { addPoint, emptyBounds, fitView, niceStep, toPx, toWorld, zoomAt, type WorldView } from "../../sim/scene/view";
  import type { Point } from "../../sim/types";
  import { theme } from "../../state/theme.svelte";
  import Icons from "../Icons.svelte";
  import MathSym from "./MathSym.svelte";

  interface Props {
    doc: SimDocument;
  }
  let { doc }: Props = $props();

  let host = $state<HTMLDivElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let renderer: SceneRenderer | null = null;
  let width = $state(0);
  let height = $state(0);
  let world = $state<WorldView>({ scale: 100, ox: 0, oy: 0 });
  let autoFit = $state(true);
  let handleHover = $state<string | null>(null);
  let handleActive = $state<string | null>(null);
  let dragHud = $state<{ text: string; x: number; y: number } | null>(null);
  let measure = $state<{ a: Point; b: Point } | null>(null);
  let cursor = $state("default");
  let displayOpen = $state(false);
  let showBusy = $state(false);

  const spatial = $derived(doc.view.spatial !== false);
  const th = $derived((void theme.revision, readSceneTheme()));

  type Drag =
    | { kind: "handle"; handle: Handle; start: DragStart; pointerId: number }
    | { kind: "pan"; from: Point; world0: WorldView; pointerId: number; moved: boolean }
    | { kind: "measure"; end: "a" | "b"; pointerId: number };
  let drag: Drag | null = null;
  let dragSession: DragSession | null = null;

  function input(): SceneInput {
    return {
      view: doc.view,
      config: doc.config,
      result: doc.result,
      tracks: doc.tracks,
      bodies: doc.bodies,
      t: doc.t,
      t0: doc.t0,
      tEnd: doc.tEnd,
      atStart: doc.atStart,
      playing: doc.playing,
      selected: doc.bodies.length ? doc.selectedBody : null,
      hovered: doc.hoveredBody,
      world,
      trail: simPrefs.trail,
      ghosts: simPrefs.ghosts,
      grid: simPrefs.grid,
      axes: simPrefs.axes,
      showVelocity: simPrefs.showVelocity,
      showAcceleration: simPrefs.showAcceleration,
      showForce: simPrefs.showForce,
      showFbd: simPrefs.showFbd,
      velocityScale: doc.velocityScale,
      accelerationScale: doc.accelerationScale,
      forceScale: doc.forceScale,
      editable: simPrefs.tool === "move",
      handleHover,
      handleActive,
      measure,
      dragHud,
      stale: doc.status === "error",
    };
  }

  /* --- Fitting ------------------------------------------------------------ */

  function fit(): void {
    if (!width || !height) return;
    const b = emptyBounds();
    const m = doc.config.model;
    for (const body of doc.bodies) {
      const p = doc.view.initialPosition(m, body.index);
      if (p) addPoint(b, p.x, p.y, body.sizeM);
    }
    for (const tr of doc.tracks) {
      for (let i = 0; i < tr.samples.length; i += Math.max(1, Math.floor(tr.samples.length / 400))) {
        const p = tr.samples[i]!.position_m;
        addPoint(b, p.x, p.y);
      }
      const last = tr.samples.at(-1);
      if (last) addPoint(b, last.position_m.x, last.position_m.y);
    }
    doc.view.extent(m, b);
    // Keep the bodies' size inside the frame
    const pad = Math.max(...doc.bodies.map((x) => x.sizeM), 0);
    b.minX -= pad;
    b.maxX += pad;
    b.minY -= pad;
    b.maxY += pad;
    const fbd = simPrefs.showFbd ? Math.min(180, width * 0.3) : 0;
    world = fitView(b, width, height, { left: 56, right: 40 + fbd * 0.6, top: 56, bottom: 52 });
  }

  // Refit when the document asks (model change, reset), the stage resizes, or new results
  // leave the view while auto-fitting
  let lastFitRequest = -1;
  let fitKey = "";
  $effect(() => {
    const req = doc.fitRequest;
    void doc.tracks;
    const key = `${req}|${width}x${height}`;
    if (req !== lastFitRequest) {
      lastFitRequest = req;
      autoFit = true;
    }
    if (!autoFit || doc.gesture) return;
    untrack(() => {
      if (key !== fitKey || needsRefit()) fit();
    });
    fitKey = key;
  });

  /** Keep the camera still after edits unless the motion leaves the view or shrinks into a corner. */
  function needsRefit(): boolean {
    if (!width || !height) return false;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const tr of doc.tracks) {
      for (let i = 0; i < tr.samples.length; i += Math.max(1, Math.floor(tr.samples.length / 300))) {
        const p = toPx(world, tr.samples[i]!.position_m.x, tr.samples[i]!.position_m.y);
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
    }
    if (!Number.isFinite(minX)) return false;
    const margin = 8;
    if (minX < margin || minY < margin || maxX > width - margin || maxY > height - margin) return true;
    return maxX - minX < width * 0.3 && maxY - minY < height * 0.3;
  }

  /* --- Rendering ------------------------------------------------------------ */

  $effect(() => {
    void theme.revision;
    const s = input();
    if (!renderer) return;
    renderer.resize(width, height);
    renderer.render(s);
  });

  // Only show "Computing" if a recompute takes noticeably long
  $effect(() => {
    if (doc.status !== "running") {
      showBusy = false;
      return;
    }
    const id = setTimeout(() => (showBusy = true), 220);
    return () => clearTimeout(id);
  });

  onMount(() => {
    if (!canvas || !host) return;
    renderer = new SceneRenderer(canvas);
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      width = Math.floor(r.width);
      height = Math.floor(r.height);
    });
    ro.observe(host);
    const onDpr = () => renderer?.resize(width, height);
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener("change", onDpr);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", onDpr);
    };
  });

  /* --- Pointer interaction ----------------------------------------------------- */

  function local(e: PointerEvent | WheelEvent | MouseEvent): Point {
    const r = canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Shift held during a drag inverts the snap preference for that moment. */
  let shiftHeld = false;
  const snapping = () => simPrefs.snap !== shiftHeld;
  function snapWorld(p: Point): Point {
    if (!snapping()) return p;
    const major = niceStep(90 / world.scale);
    const step = major / 10;
    return { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step };
  }

  function cancelSimDrag() {
    if (drag?.kind === "handle") {
      doc.cancelGesture();
      handleActive = null;
      dragHud = null;
    }
    drag = null;
    dragSession = null;
    cursor = simPrefs.tool === "pan" ? "grab" : simPrefs.tool === "measure" ? "crosshair" : "default";
  }

  function startSimDrag(e: PointerEvent, dragCursor: string | null = null) {
    if (!canvas) return;
    dragSession?.end();
    dragSession = beginDrag({
      event: e,
      element: canvas,
      cursor: dragCursor,
      onCancel: cancelSimDrag,
    });
  }

  function beginHandleDrag(h: Handle, e: PointerEvent, p: Point) {
    if (!renderer) return;
    if (!doc.atStart) doc.reset();
    const s = input();
    s.atStart = true;
    s.t = doc.t0;
    const d = renderer.startContextFor(s);
    const at = h.at(d) ?? toWorld(world, p.x, p.y);
    const w = toWorld(world, p.x, p.y);
    drag = { kind: "handle", handle: h, start: { model: doc.config.model, world: w, offset: { x: w.x - at.x, y: w.y - at.y } }, pointerId: e.pointerId };
    handleActive = h.id;
    doc.beginGesture(h.kind === "velocity" ? "Change initial velocity" : h.kind === "angle" ? "Change angle" : "Move start");
    startSimDrag(e, h.cursor);
    updateHud(h, p);
  }

  function updateHud(h: Handle, p: Point) {
    const text = h.hud?.(doc.config.model);
    dragHud = text ? { text, x: Math.min(width - 90, p.x + 16), y: Math.max(14, p.y - 20) } : null;
  }

  function onPointerDown(e: PointerEvent) {
    if (!canvas || !renderer || !spatial) return;
    if (e.button === 2) return;
    canvas.focus({ preventScroll: true });
    const p = local(e);
    const s = input();
    displayOpen = false;
    if (e.button === 1 || simPrefs.tool === "pan") {
      drag = { kind: "pan", from: p, world0: world, pointerId: e.pointerId, moved: false };
      startSimDrag(e, "grabbing");
      cursor = "grabbing";
      return;
    }
    if (simPrefs.tool === "measure") {
      const w = snapWorld(toWorld(world, p.x, p.y));
      if (measure) {
        const a = toPx(world, measure.a.x, measure.a.y);
        const b = toPx(world, measure.b.x, measure.b.y);
        if (Math.hypot(a.x - p.x, a.y - p.y) < 10) {
          drag = { kind: "measure", end: "a", pointerId: e.pointerId };
          startSimDrag(e, "crosshair");
          return;
        }
        if (Math.hypot(b.x - p.x, b.y - p.y) < 10) {
          drag = { kind: "measure", end: "b", pointerId: e.pointerId };
          startSimDrag(e, "crosshair");
          return;
        }
      }
      measure = { a: w, b: w };
      drag = { kind: "measure", end: "b", pointerId: e.pointerId };
      startSimDrag(e, "crosshair");
      return;
    }
    // Move tool: handles, then bodies, then empty space pans
    const h = renderer.hitHandle(s, p.x, p.y);
    if (h) {
      if (h.body !== null) doc.selectedBody = h.body;
      beginHandleDrag(h, e, p);
      return;
    }
    const body = renderer.hitBody(s, p.x, p.y);
    if (body !== null) {
      doc.selectedBody = body;
      const grab = renderer.bodyGrab(s, body);
      if (grab) {
        beginHandleDrag(grab, e, p);
        return;
      }
    }
    drag = { kind: "pan", from: p, world0: world, pointerId: e.pointerId, moved: false };
    startSimDrag(e);
  }

  function onPointerMove(e: PointerEvent) {
    shiftHeld = e.shiftKey;
    if (!canvas || !renderer || !spatial) return;
    const p = local(e);
    if (drag?.kind === "pan") {
      const dx = p.x - drag.from.x;
      const dy = p.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      autoFit = false;
      world = { ...drag.world0, ox: drag.world0.ox + dx, oy: drag.world0.oy + dy };
      cursor = "grabbing";
      dragSession?.setCursor("grabbing");
      return;
    }
    if (drag?.kind === "measure") {
      const w = snapWorld(toWorld(world, p.x, p.y));
      if (measure) measure = drag.end === "a" ? { a: w, b: measure.b } : { a: measure.a, b: w };
      return;
    }
    if (drag?.kind === "handle") {
      const w = snapWorld(toWorld(world, p.x, p.y));
      const s = input();
      const d = renderer.startContextFor(s);
      const sw = snapWorld({ x: w.x - drag.start.offset.x, y: w.y - drag.start.offset.y });
      const target = snapping() ? { x: sw.x + drag.start.offset.x, y: sw.y + drag.start.offset.y } : w;
      const next = drag.handle.drag(doc.config.model, target, drag.start, d);
      doc.preview({ ...doc.config, model: next });
      updateHud(drag.handle, p);
      return;
    }
    // Hover feedback
    const s = input();
    if (simPrefs.tool === "pan") {
      cursor = "grab";
      return;
    }
    if (simPrefs.tool === "measure") {
      cursor = "crosshair";
      return;
    }
    const h = renderer.hitHandle(s, p.x, p.y);
    handleHover = h?.id ?? null;
    const body = h ? null : renderer.hitBody(s, p.x, p.y);
    doc.hoveredBody = body;
    if (h) cursor = h.cursor;
    else if (body !== null) {
      const grab = renderer.bodyGrab(s, body);
      cursor = grab && isBodyGrab(grab) ? grab.cursor : "pointer";
    } else cursor = "default";
  }

  function onPointerUp(e: PointerEvent) {
    if (!canvas || !drag) return;
    const cancelled = e.type === "pointercancel";
    const currentDrag = drag;
    drag = null;
    dragSession?.end();
    dragSession = null;
    if (currentDrag.kind === "handle") {
      if (cancelled) doc.cancelGesture();
      else doc.endGesture();
      handleActive = null;
      dragHud = null;
    }
    if (currentDrag.kind === "measure" && measure && (cancelled || Math.hypot(measure.a.x - measure.b.x, measure.a.y - measure.b.y) * world.scale < 3)) {
      measure = null;
    }
    cursor = simPrefs.tool === "pan" ? "grab" : simPrefs.tool === "measure" ? "crosshair" : "default";
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });

  function onPointerLeave() {
    if (drag) return;
    handleHover = null;
    doc.hoveredBody = null;
  }

  function onWheel(e: WheelEvent) {
    if (!spatial) return;
    e.preventDefault();
    const p = local(e);
    const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
    autoFit = false;
    if (e.ctrlKey || e.metaKey || mouseWheel) {
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022));
      world = zoomAt(world, p.x, p.y, factor);
    } else {
      world = { ...world, ox: world.ox - e.deltaX, oy: world.oy - e.deltaY };
    }
  }

  function zoomBy(f: number) {
    autoFit = false;
    world = zoomAt(world, width / 2, height / 2, f);
  }

  function refit() {
    autoFit = true;
    fit();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (drag?.kind === "handle") {
        dragSession?.end();
        dragSession = null;
        doc.cancelGesture();
        handleActive = null;
        dragHud = null;
        drag = null;
        e.preventDefault();
        return;
      }
      if (measure) {
        measure = null;
        e.preventDefault();
      }
    } else if ((e.key === "=" || e.key === "+") && !e.metaKey) {
      e.preventDefault();
      zoomBy(1.25);
    } else if (e.key === "-" && !e.metaKey) {
      e.preventDefault();
      zoomBy(0.8);
    } else if (e.key === "0" && !e.metaKey) {
      e.preventDefault();
      refit();
    }
  }

  // Clear the tape when leaving the measure tool
  $effect(() => {
    if (simPrefs.tool !== "measure") measure = null;
  });

  const scaleLabel = $derived.by(() => {
    const major = niceStep(90 / world.scale);
    const s = major >= 1 ? `${major} m` : major >= 0.01 ? `${Math.round(major * 100)} cm` : `${Math.round(major * 1000)} mm`;
    return { text: s, px: major * world.scale };
  });

  const trailOptions: { value: TrailMode; label: string }[] = [
    { value: "off", label: "Off" },
    { value: "past", label: "Past" },
    { value: "full", label: "Full path" },
  ];
  const gridOptions: { value: GridMode; label: string }[] = [
    { value: "off", label: "Off" },
    { value: "major", label: "Major" },
    { value: "fine", label: "Fine" },
  ];
  const status = $derived.by(() => {
    if (doc.status === "error") return { kind: "err" as const, text: doc.error ?? "The engine could not run this setup." };
    if (showBusy) return { kind: "busy" as const, text: "Computing…" };
    return null;
  });
</script>

<div class="stage" bind:this={host}>
  <canvas
    bind:this={canvas}
    tabindex="0"
    aria-label={`${doc.config.name} — simulation canvas. Drag objects and arrow tips to set initial conditions.`}
    style:cursor
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onpointerleave={onPointerLeave}
    onwheel={onWheel}
    ondblclick={(e) => {
      if (!renderer || !spatial) return;
      const p = local(e);
      if (renderer.hitBody(input(), p.x, p.y) === null && !renderer.hitHandle(input(), p.x, p.y)) refit();
    }}
    onkeydown={onKey}
  ></canvas>

  {#if spatial}
    <div class="overlay top-left" role="toolbar" aria-label="Vectors and display">
      <div class="hud group">
        <button type="button" class="chip" aria-pressed={simPrefs.showVelocity} title="Velocity vectors" onclick={() => (simPrefs.showVelocity = !simPrefs.showVelocity)} style={`--c: ${th.vector.velocity}`}>
          <MathSym sym={{ base: "v" }} vector />
        </button>
        <button type="button" class="chip" aria-pressed={simPrefs.showAcceleration} title="Acceleration vectors" onclick={() => (simPrefs.showAcceleration = !simPrefs.showAcceleration)} style={`--c: ${th.vector.acceleration}`}>
          <MathSym sym={{ base: "a" }} vector />
        </button>
        <button type="button" class="chip" aria-pressed={simPrefs.showForce} title="Force vectors" onclick={() => (simPrefs.showForce = !simPrefs.showForce)} style={`--c: ${th.vector.force}`}>
          <MathSym sym={{ base: "F" }} vector />
        </button>
        <span class="hsep"></span>
        <button type="button" class="chip text" aria-pressed={simPrefs.showFbd} title="Free-body diagram of the selected object" onclick={() => (simPrefs.showFbd = !simPrefs.showFbd)}>FBD</button>
      </div>
      <div class="menu-anchor">
        <button type="button" class="hud chip text display-btn" aria-haspopup="dialog" aria-expanded={displayOpen} onclick={() => (displayOpen = !displayOpen)}>
          Display <Icons name="chevron-down" size={9} />
        </button>
        {#if displayOpen}
          <div class="popover display" role="dialog" aria-label="Display options">
            <div class="opt">
              <span>Trail</span>
              <div class="seg" role="group" aria-label="Trail">
                {#each trailOptions as o (o.value)}
                  <button type="button" class="seg-item" aria-pressed={simPrefs.trail === o.value} onclick={() => (simPrefs.trail = o.value)}>{o.label}</button>
                {/each}
              </div>
            </div>
            <label class="opt check"><span>Strobe images</span><input type="checkbox" bind:checked={simPrefs.ghosts} /></label>
            <div class="opt">
              <span>Grid</span>
              <div class="seg" role="group" aria-label="Grid">
                {#each gridOptions as o (o.value)}
                  <button type="button" class="seg-item" aria-pressed={simPrefs.grid === o.value} onclick={() => (simPrefs.grid = o.value)}>{o.label}</button>
                {/each}
              </div>
            </div>
            <label class="opt check"><span>Axes</span><input type="checkbox" bind:checked={simPrefs.axes} /></label>
            <label class="opt check" title="Hold ⇧ while dragging to switch snapping for that drag"><span>Snap drags to grid</span><input type="checkbox" bind:checked={simPrefs.snap} /></label>
          </div>
        {/if}
      </div>
    </div>

    <div class="overlay bottom-right">
      <div class="scale" aria-hidden="true">
        <span class="bar" style={`width: ${scaleLabel.px}px`}></span>
        <span>{scaleLabel.text}</span>
      </div>
      <div class="hud group zoom" role="group" aria-label="Zoom">
        <button type="button" class="chip" aria-label="Zoom out" title="Zoom out (−)" onclick={() => zoomBy(0.8)}><Icons name="zoom-out" size={13} /></button>
        <button type="button" class="chip" aria-label="Zoom in" title="Zoom in (+)" onclick={() => zoomBy(1.25)}><Icons name="zoom-in" size={13} /></button>
        <button type="button" class="chip" aria-label="Fit to view" title="Fit (0, or double-click empty space)" aria-pressed={autoFit} onclick={refit}><Icons name="fit" size={13} /></button>
      </div>
    </div>
  {/if}

  {#if status}
    <div class="overlay top-center" role="status" aria-live="polite">
      <div class="hud status-chip" class:err={status.kind === "err"}>
        {#if status.kind === "err"}<Icons name="alert" size={12} />{:else}<span class="spinner" aria-hidden="true"></span>{/if}
        <span>{status.text}</span>
      </div>
    </div>
  {/if}

  {#if spatial && simPrefs.tool === "move" && doc.atStart && !doc.playing && doc.result && doc.view.handles(doc.config.model).length > 0}
    <p class="hint" aria-hidden="true">Drag the object or the tip of its arrow to set the start.</p>
  {/if}
</div>

<style>
  .stage {
    position: relative;
    container-type: size;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    background: var(--bg-surface);
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
  canvas:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .overlay {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: none;
  }
  .overlay > * {
    pointer-events: auto;
  }
  .top-left {
    top: 10px;
    left: 10px;
  }
  .top-center {
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
  }
  .bottom-right {
    right: 10px;
    bottom: 10px;
    gap: 10px;
  }
  .group {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    gap: 1px;
  }
  .chip {
    height: 24px;
    min-width: 26px;
    padding: 0 6px;
    font-size: 13px;
    color: var(--text-secondary);
    border-radius: 5px;
  }
  .chip.text {
    font-size: var(--text-xs);
    font-weight: 500;
  }
  .chip[aria-pressed="true"] {
    color: var(--c, var(--text-primary));
    background: var(--bg-active);
  }
  @media (hover: hover) {
    .chip:hover {
      color: var(--c, var(--text-primary));
      background: var(--bg-hover);
    }
  }
  .hsep {
    width: 1px;
    height: 14px;
    margin: 0 3px;
    background: var(--border-strong);
  }
  .display-btn {
    gap: 4px;
    height: 28px;
    padding: 0 9px;
  }
  .menu-anchor {
    position: relative;
  }
  .display {
    top: calc(100% + 6px);
    left: 0;
    width: 250px;
    gap: 9px;
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .scale {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--text-2xs);
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .scale .bar {
    height: 4px;
    border: 1px solid var(--text-muted);
    border-top: none;
  }
  .zoom .chip {
    width: 26px;
    padding: 0;
  }
  .status-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: min(560px, 70vw);
    padding: 5px 10px;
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
  }
  @media (prefers-reduced-motion: no-preference) {
    .spinner {
      animation: spin 0.8s linear infinite;
    }
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .hint {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
    pointer-events: none;
    white-space: nowrap;
  }
  @container (max-width: 720px) {
    .hint {
      display: none;
    }
  }
</style>
