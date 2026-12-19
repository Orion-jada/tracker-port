<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import type { LabSession } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { beginDrag, type DragSession } from "../utils/dragGuard";
  import { clipIncludes, formatMinus } from "../utils/format";
  import { confidenceColor, trackColor } from "../utils/palette";
  import ClipSettingsPopover from "./ClipSettingsPopover.svelte";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  let clipOpen = $state(false);
  let clipBtn = $state<HTMLButtonElement | null>(null);
  let trackEl: HTMLDivElement | null = null;

  type DragMode = "scrub" | "trim-start" | "trim-end";
  let dragMode = $state<DragMode | null>(null);
  let draftTrimStart = $state<number | null>(null);
  let draftTrimEnd = $state<number | null>(null);
  let dragSession: DragSession | null = null;

  const totalFrames = $derived(doc.media.timestamps.length);
  const maxFrame = $derived(Math.max(0, totalFrames - 1));
  const effStart = $derived(draftTrimStart ?? doc.snapshot.clip.start);
  const effEnd = $derived(draftTrimEnd ?? doc.snapshot.clip.end);

  const SPEEDS = [0.1, 0.25, 0.5, 1, 2];

  /** Auto-tracked marks below this score get a status ring on the timeline. */
  const LOW_CONFIDENCE = 0.72;

  function frameToPercent(f: number): number {
    if (maxFrame <= 0) return 0;
    return (f / maxFrame) * 100;
  }

  function clientXToFrame(clientX: number): number {
    if (!trackEl || maxFrame <= 0) return 0;
    const rect = trackEl.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(frac * maxFrame);
  }

  function cancelTimelineDrag() {
    const mode = dragMode;
    dragMode = null;
    dragSession = null;
    if (mode === "scrub") {
      doc.settleCurrentFrame();
    } else if (mode === "trim-start" || mode === "trim-end") {
      draftTrimStart = null;
      draftTrimEnd = null;
    }
  }

  function startScrub(e: PointerEvent) {
    if (e.button !== 0 || !trackEl) return;
    dragSession?.end();
    doc.pause();
    trackEl.focus({ preventScroll: true });
    dragMode = "scrub";
    dragSession = beginDrag({
      event: e,
      element: trackEl,
      cursor: "ew-resize",
      onCancel: cancelTimelineDrag,
    });
    const frame = clientXToFrame(e.clientX);
    doc.seekFrame(frame, "scrub");
  }

  function startTrim(edge: "trim-start" | "trim-end", e: PointerEvent) {
    e.stopPropagation();
    if (e.button !== 0 || !trackEl) return;
    dragSession?.end();
    doc.pause();
    dragMode = edge;
    draftTrimStart = doc.snapshot.clip.start;
    draftTrimEnd = doc.snapshot.clip.end;
    dragSession = beginDrag({
      event: e,
      element: trackEl,
      cursor: "ew-resize",
      onCancel: cancelTimelineDrag,
    });
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragMode) return;
    const frame = clientXToFrame(e.clientX);
    if (dragMode === "scrub") {
      if (frame !== doc.currentFrame) {
        doc.seekFrame(frame, "scrub");
      }
    } else if (dragMode === "trim-start") {
      const hi = draftTrimEnd ?? doc.snapshot.clip.end;
      draftTrimStart = Math.max(0, Math.min(hi, frame));
    } else if (dragMode === "trim-end") {
      const lo = draftTrimStart ?? doc.snapshot.clip.start;
      draftTrimEnd = Math.min(maxFrame, Math.max(lo, frame));
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragMode) return;
    const cancelled = e.type === "pointercancel";
    const mode = dragMode;
    dragMode = null;
    dragSession?.end();
    dragSession = null;

    if (mode === "scrub") {
      doc.settleCurrentFrame();
    } else if (mode === "trim-start" || mode === "trim-end") {
      const start = draftTrimStart ?? doc.snapshot.clip.start;
      const end = draftTrimEnd ?? doc.snapshot.clip.end;
      draftTrimStart = null;
      draftTrimEnd = null;
      if (!cancelled && (start !== doc.snapshot.clip.start || end !== doc.snapshot.clip.end)) {
        void doc.updateClip({ ...doc.snapshot.clip, start, end });
      }
    }
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });

  const strideStepIndex = $derived.by(() => {
    const { start, stride } = doc.snapshot.clip;
    if (!clipIncludes(doc.snapshot.clip, doc.currentFrame)) return null;
    return (doc.currentFrame - start) / stride;
  });

  const totalSteps = $derived(
    Math.floor((doc.snapshot.clip.end - doc.snapshot.clip.start) / doc.snapshot.clip.stride) + 1
  );

  // Stride ticks only rendered when reasonably sparse
  const strideTicks = $derived.by(() => {
    const { start, end, stride } = doc.snapshot.clip;
    const count = Math.floor((end - start) / stride) + 1;
    if (count > 80 || maxFrame <= 0) return [];
    const list: number[] = [];
    for (let f = start; f <= end; f += stride) list.push(f);
    return list;
  });

  const timeText = $derived(
    Number.isFinite(doc.currentTimeS) ? formatMinus(doc.currentTimeS, 3) : "—"
  );

  function ordinal(n: number): string {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    switch (n % 10) {
      case 1:
        return `${n}st`;
      case 2:
        return `${n}nd`;
      case 3:
        return `${n}rd`;
      default:
        return `${n}th`;
    }
  }

  const clipLabel = $derived.by(() => {
    const c = doc.snapshot.clip;
    if (c.capture_fps !== null) return `${c.capture_fps} fps`;
    if (doc.iphoneTiming) return "iPhone timing";
    if (c.stride > 1) return `Every ${ordinal(c.stride)} frame`;
    return "Clip & timing";
  });

  async function closeClip() {
    const hadFocus = document.activeElement?.closest(".clip-popover") != null;
    clipOpen = false;
    if (hadFocus) {
      await tick();
      clipBtn?.focus();
    }
  }
</script>

<div class="timeline-shell" role="group" aria-label="Playback and Frame Timeline" data-tutorial-target="timeline">
  <div class="transport-row">
    <div class="transport-left" data-tutorial-target="transport">
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label="Jump to clip start"
        title="Jump to clip start (Home)"
        onclick={() => doc.jumpToClipEdge("start")}
      >
        <Icons name="skip-start" size={14} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label="Previous step"
        title="Previous frame / step (←)"
        onclick={() => doc.stepByStride(-1)}
      >
        <Icons name="step-back" size={14} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn play-btn"
        aria-label={doc.playing ? "Pause" : "Play"}
        title="Play / Pause (Space)"
        onclick={() => doc.togglePlay()}
      >
        <Icons name={doc.playing ? "pause" : "play"} size={13} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label="Next step"
        title="Next frame / step (→)"
        onclick={() => doc.stepByStride(1)}
      >
        <Icons name="step-forward" size={14} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label="Jump to clip end"
        title="Jump to clip end (End)"
        onclick={() => doc.jumpToClipEdge("end")}
      >
        <Icons name="skip-end" size={14} />
      </button>

      <select
        class="speed-select num"
        aria-label="Playback speed (viewing only)"
        title={doc.hasSlowMotion
          ? "Slo-mo shows each selected frame. 1× plays in real time. Measurements stay the same."
          : "Playback speed — viewing only, does not change experiment time"}
        value={doc.playbackSpeed}
        onchange={(e) => {
          const value = e.currentTarget.value;
          doc.playbackSpeed = value === "slow" ? "slow" : Number(value);
          doc.tutorialActivity.changedPlaybackSpeed = true;
        }}
      >
        {#if doc.hasSlowMotion}
          <option value="slow">Slo-mo</option>
        {/if}
        {#each SPEEDS as s}
          <option value={s}>{s}×</option>
        {/each}
      </select>
    </div>

    <div class="readout">
      <span class="readout-time" title="Physical experiment time">
        <span class="math t-var">t</span>
        <span class="time-val num">{timeText}</span><span class="time-unit">s</span>
      </span>
      <span class="readout-frame num">Frame {doc.currentFrame} of {maxFrame}</span>
      {#if doc.snapshot.clip.stride > 1}
        <span class="readout-frame readout-step num">
          Step {strideStepIndex !== null ? strideStepIndex + 1 : "—"} of {totalSteps}
        </span>
      {/if}
    </div>

    <div class="transport-right">
      <button
        type="button"
        class="btn-ghost clip-btn"
        class:is-default={doc.snapshot.clip.capture_fps === null && doc.snapshot.clip.stride <= 1}
        bind:this={clipBtn}
        aria-expanded={clipOpen}
        data-tutorial-target="clip-settings"
        onclick={() => {
          clipOpen = !clipOpen;
          if (clipOpen) doc.tutorialActivity.openedClipSettings = true;
        }}
        title="Trim the clip, skip frames, set t₀ or a slow-motion capture rate"
      >
        <Icons name="sliders" size={14} />
        <span class="clip-label">{clipLabel}</span>
      </button>

      {#if clipOpen}
        <ClipSettingsPopover {doc} onClose={() => void closeClip()} />
      {/if}
    </div>
  </div>

  <div
    class="scrubber"
    class:dragging={dragMode !== null}
    bind:this={trackEl}
    role="slider"
    tabindex="0"
    aria-label="Video frame scrubber"
    aria-valuemin={0}
    aria-valuemax={maxFrame}
    aria-valuenow={doc.currentFrame}
    aria-valuetext={`Frame ${doc.currentFrame}, ${timeText} s`}
    onpointerdown={startScrub}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onkeydown={(e) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        doc.stepByStride(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        doc.stepByStride(1);
      } else if (e.key === "Home") {
        e.preventDefault();
        doc.jumpToClipEdge("start");
      } else if (e.key === "End") {
        e.preventDefault();
        doc.jumpToClipEdge("end");
      }
    }}
  >
    <div class="rail"></div>

    <!-- Clip window: raised band between the trim handles -->
    <div
      class="clip-band"
      style="left: {frameToPercent(effStart)}%; width: {Math.max(0.5, frameToPercent(effEnd) - frameToPercent(effStart))}%;"
    ></div>

    {#each strideTicks as f (f)}
      <span class="tick" style="left: {frameToPercent(f)}%;"></span>
    {/each}

    <!-- Marks, one lane per track -->
    {#each doc.snapshot.tracks as track, ti (track.id)}
      {@const color = trackColor(track.id, theme.resolvedDark)}
      {#each track.marks as m (m.frame)}
        {@const autoScore = track.automatic[String(m.frame)]}
        {@const lowConf = autoScore !== undefined && autoScore < LOW_CONFIDENCE}
        <span
          class="mark-dot"
          class:outside={m.frame < effStart || m.frame > effEnd}
          style="left: {frameToPercent(m.frame)}%; top: {22 + (ti % 3) * 5}px; background: {color};{lowConf
            ? ` box-shadow: 0 0 0 1.25px ${confidenceColor(autoScore, theme.resolvedDark)};`
            : ''}"
          title={`${track.name} · Frame ${m.frame}${autoScore !== undefined ? ` (Auto ${(autoScore * 100).toFixed(0)}%)` : ""}`}
        ></span>
      {/each}
    {/each}

    <button
      type="button"
      class="trim-handle trim-in"
      class:active={dragMode === "trim-start"}
      style="left: {frameToPercent(effStart)}%;"
      aria-label="Trim clip start"
      title={`Clip start: frame ${effStart}`}
      onpointerdown={(e) => startTrim("trim-start", e)}
    ></button>
    <button
      type="button"
      class="trim-handle trim-out"
      class:active={dragMode === "trim-end"}
      style="left: {frameToPercent(effEnd)}%;"
      aria-label="Trim clip end"
      title={`Clip end: frame ${effEnd}`}
      onpointerdown={(e) => startTrim("trim-end", e)}
    ></button>

    <div class="playhead" style="left: {frameToPercent(doc.currentFrame)}%;">
      <div class="playhead-cap"></div>
    </div>
  </div>
</div>

<style>
  .timeline-shell {
    container-type: inline-size;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    padding: 0 12px 6px;
    background: var(--bg-chrome);
    border-top: 1px solid var(--border);
  }

  /* --- Transport ------------------------------------------------------- */
  .transport-row {
    height: 36px;
    display: grid;
    grid-template-columns: minmax(max-content, 1fr) auto minmax(max-content, 1fr);
    align-items: center;
    gap: 12px;
  }

  .transport-left {
    display: flex;
    align-items: center;
    gap: 1px;
    margin-left: -5px;
  }

  .transport-left .icon-btn {
    color: var(--text-secondary);
  }

  .play-btn {
    width: 28px;
    min-width: 28px;
    height: 28px;
    margin: 0 2px;
    border-radius: 50%;
    background: var(--bg-active);
  }

  .transport-left .play-btn {
    color: var(--text-primary);
  }

  @media (hover: hover) {
    .transport-left .play-btn:hover:not(:disabled) {
      background: color-mix(in srgb, var(--text-primary) 15%, transparent);
    }
  }

  .transport-left .play-btn:active:not(:disabled) {
    background: color-mix(in srgb, var(--text-primary) 20%, transparent);
  }

  /* Ghost select: no field chrome until hovered, like the icon buttons beside it.
     Sizes to the chosen rate where field-sizing is supported (~44px for "1×"). */
  .speed-select {
    width: auto;
    min-width: 44px;
    field-sizing: content;
    height: var(--control-h);
    margin-left: 8px;
    padding: 0 19px 0 7px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    background-color: transparent;
    background-position: right 6px center;
    border-color: transparent;
    box-shadow: none;
  }

  @media (hover: hover) {
    .speed-select:hover {
      background-color: var(--bg-hover);
      color: var(--text-primary);
    }
  }

  .speed-select:focus {
    border-color: transparent;
    outline: none;
  }

  .speed-select:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }

  .readout {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 12px;
    min-width: 0;
    white-space: nowrap;
  }

  .readout-time {
    display: inline-flex;
    align-items: baseline;
    gap: 5px;
  }

  .t-var {
    font-size: 14px;
    color: var(--text-muted);
  }

  .time-val {
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--text-primary);
  }

  .time-unit {
    margin-left: -2px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .readout-frame {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .transport-right {
    position: relative;
    display: flex;
    justify-content: flex-end;
    margin-right: -5px;
  }

  .clip-btn {
    gap: 6px;
    padding: 0 8px;
    font-size: var(--text-xs);
  }

  .clip-btn :global(svg) {
    flex-shrink: 0;
  }

  /* --- Scrubber -------------------------------------------------------
     Vertical layout (34px): ticks 5–9 · rail 11–15 · marks 22+
     -------------------------------------------------------------------- */
  .scrubber {
    position: relative;
    height: 34px;
    touch-action: none;
    border-radius: var(--radius-xs);
  }

  .scrubber:focus-visible {
    outline-offset: 2px;
  }

  .rail {
    position: absolute;
    left: 0;
    right: 0;
    top: 11px;
    height: 4px;
    border-radius: 2px;
    background: var(--bg-subtle);
    box-shadow: inset 0 0 0 0.5px var(--border);
    pointer-events: none;
  }

  .clip-band {
    position: absolute;
    top: 11px;
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    pointer-events: none;
  }

  .tick {
    position: absolute;
    top: 5px;
    width: 1px;
    height: 4px;
    background: var(--text-muted);
    opacity: 0.7;
    transform: translateX(-0.5px);
    pointer-events: none;
  }

  .mark-dot {
    position: absolute;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    transform: translateX(-2px);
    pointer-events: none;
  }

  .mark-dot.outside {
    opacity: 0.35;
  }

  /* Trim grips: slim ink brackets with a centre notch */
  .trim-handle {
    position: absolute;
    z-index: 3;
    top: 4px;
    width: 6px;
    min-width: 6px;
    height: 18px;
    padding: 0;
    background: var(--bg-chrome);
    border: 1.5px solid var(--accent);
    transform: translateX(-3px);
    cursor: ew-resize;
  }

  .trim-in {
    border-radius: 3px 1.5px 1.5px 3px;
  }

  .trim-out {
    border-radius: 1.5px 3px 3px 1.5px;
  }

  /* Wider invisible hit area */
  .trim-handle::before {
    content: "";
    position: absolute;
    inset: -3px -5px;
  }

  .trim-handle::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 50%;
    width: 1px;
    height: 6px;
    transform: translate(-50%, -50%);
    background: var(--accent);
    opacity: 0.55;
  }

  @media (hover: hover) {
    .trim-handle:hover {
      background: var(--accent);
    }
  }

  .trim-handle.active {
    background: var(--accent);
  }

  .trim-handle:hover::after,
  .trim-handle.active::after {
    background: var(--accent-text);
    opacity: 0.8;
  }

  .playhead {
    position: absolute;
    z-index: 4;
    top: 0;
    bottom: 0;
    width: 1.5px;
    background: var(--accent);
    transform: translateX(-0.75px);
    pointer-events: none;
  }

  .playhead-cap {
    position: absolute;
    top: 0;
    left: 50%;
    width: 9px;
    height: 7px;
    transform: translateX(-50%);
    background: var(--accent);
    border-radius: 1.5px 1.5px 0 0;
    clip-path: polygon(0 0, 100% 0, 100% 50%, 50% 100%, 0 50%);
  }

  /* --- Narrow panes ----------------------------------------------------
     The default "Clip & timing" label collapses to its icon first; a label
     that reports a setting ("Every 2nd frame", "240 fps") stays visible longer.
     -------------------------------------------------------------------- */
  @container (max-width: 600px) {
    .clip-btn.is-default .clip-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
    .clip-btn.is-default {
      width: var(--control-h);
      padding: 0;
    }
    .readout-step {
      display: none;
    }
  }

  @container (max-width: 470px) {
    .readout-frame {
      display: none;
    }
  }

  @container (max-width: 420px) {
    .transport-row {
      gap: 8px;
    }
    .speed-select {
      margin-left: 4px;
    }
    .clip-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
    .clip-btn {
      width: var(--control-h);
      padding: 0;
    }
  }
</style>
