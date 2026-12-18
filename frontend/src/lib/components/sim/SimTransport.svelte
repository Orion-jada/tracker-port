<script lang="ts">
  import { onDestroy } from "svelte";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import { simPrefs } from "../../sim/simPrefs.svelte";
  import { beginDrag, type DragSession } from "../../utils/dragGuard";
  import Icons from "../Icons.svelte";

  interface Props {
    doc: SimDocument;
  }
  let { doc }: Props = $props();

  let rail = $state<HTMLDivElement | null>(null);
  let scrubbing = $state(false);
  let dragSession: DragSession | null = null;

  function endScrub() {
    if (!scrubbing && !dragSession) return;
    scrubbing = false;
    dragSession?.end();
    dragSession = null;
  }

  onDestroy(() => {
    dragSession?.end();
    dragSession = null;
  });
  const span = $derived(Math.max(1e-9, doc.tEnd - doc.t0));
  const frac = $derived(Math.max(0, Math.min(1, (doc.t - doc.t0) / span)));
  const events = $derived(doc.result?.diagnostics.events ?? []);
  const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4];
  const digits = $derived(span < 2 ? 3 : 2);

  function fmt(v: number) {
    return v.toFixed(digits);
  }

  function seekFrom(e: PointerEvent) {
    if (!rail) return;
    const r = rail.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    doc.seek(doc.t0 + f * span, true);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      if (e.shiftKey) doc.seek(doc.t + (e.key === "ArrowLeft" ? -1 : 1) * span * 0.1);
      else doc.step(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      doc.reset();
    } else if (e.key === "End") {
      e.preventDefault();
      doc.jumpToEnd();
    }
  }

  const eventLabel: Record<string, string> = {
    ground_impact: "Hits the ground",
    bounce: "Bounce",
    static_lock: "Comes to rest (static friction)",
    velocity_reversal: "Turns around",
    ramp_stop: "Stops on the ramp",
    collision: "Collision",
    wall_collision: "Hits a wall",
  };
</script>

<div class="transport">
  <div class="row">
    <div class="left">
      <button type="button" class="btn-ghost icon-btn" aria-label="Back to start" title="Back to start (Home)" onclick={() => doc.reset()}>
        <Icons name="skip-start" size={14} />
      </button>
      <button type="button" class="btn-ghost icon-btn" aria-label="Step back" title="Step back one sample (←)" onclick={() => doc.step(-1)}>
        <Icons name="step-back" size={14} />
      </button>
      <button type="button" class="btn-ghost icon-btn play" aria-label={doc.playing ? "Pause" : "Play"} title={doc.playing ? "Pause (Space)" : "Play (Space)"} disabled={!doc.result} onclick={() => doc.togglePlay()}>
        <Icons name={doc.playing ? "pause" : "play"} size={14} />
      </button>
      <button type="button" class="btn-ghost icon-btn" aria-label="Step forward" title="Step forward one sample (→)" onclick={() => doc.step(1)}>
        <Icons name="step-forward" size={14} />
      </button>
      <button type="button" class="btn-ghost icon-btn" aria-label="Jump to end" title="Jump to end (End)" onclick={() => doc.jumpToEnd()}>
        <Icons name="skip-end" size={14} />
      </button>
      <select class="speed" aria-label="Playback speed" bind:value={doc.speed} title="Playback speed">
        {#each SPEEDS as s (s)}
          <option value={s}>{s}×</option>
        {/each}
      </select>
      <button type="button" class="btn-ghost icon-btn loop" aria-pressed={simPrefs.loop} aria-label="Loop playback" title="Loop playback" onclick={() => (simPrefs.loop = !simPrefs.loop)}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 9.5V7a2.5 2.5 0 0 1 2.5-2.5H12M10 2.5l2 2-2 2M13 6.5V9a2.5 2.5 0 0 1-2.5 2.5H4M6 13.5l-2-2 2-2" />
        </svg>
      </button>
    </div>
    <div class="readout" aria-live="off">
      <span class="t-var math">t</span>
      <span class="time num">{fmt(doc.t)}</span>
      <span class="unit">s</span>
      <span class="of num">of {fmt(doc.tEnd)} s</span>
    </div>
    <div class="right">
      {#if events.length}
        <span class="events-note">{events.length} event{events.length === 1 ? "" : "s"}</span>
      {/if}
    </div>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="scrubber"
    bind:this={rail}
    role="slider"
    tabindex="0"
    aria-label="Simulation time"
    aria-valuemin={doc.t0}
    aria-valuemax={doc.tEnd}
    aria-valuenow={doc.t}
    aria-valuetext={`${fmt(doc.t)} seconds`}
    onpointerdown={(e) => {
      if (e.button !== 0) return;
      dragSession?.end();
      doc.pause();
      (e.currentTarget as HTMLElement).focus({ preventScroll: true });
      scrubbing = true;
      dragSession = beginDrag({
        event: e,
        element: e.currentTarget as HTMLElement,
        cursor: "ew-resize",
        onCancel: () => {
          scrubbing = false;
          dragSession = null;
        },
      });
      seekFrom(e);
    }}
    onpointermove={(e) => scrubbing && seekFrom(e)}
    onpointerup={endScrub}
    onpointercancel={endScrub}
    onkeydown={onKey}
  >
    <div class="rail"></div>
    <div class="fill" style={`width: ${frac * 100}%`}></div>
    {#each events as ev, i (i)}
      <span class="event" style={`left: ${((ev.t_s - doc.t0) / span) * 100}%`} title={`${eventLabel[ev.kind] ?? ev.description} · t = ${fmt(ev.t_s)} s`}></span>
    {/each}
    <div class="knob" style={`left: ${frac * 100}%`}></div>
  </div>
</div>

<style>
  .transport {
    container-type: inline-size;
    flex-shrink: 0;
    padding: 0 12px 6px;
    background: var(--bg-chrome);
    border-top: 1px solid var(--border);
  }
  .row {
    height: 36px;
    display: grid;
    grid-template-columns: minmax(max-content, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 12px;
  }
  .left {
    display: flex;
    align-items: center;
    gap: 1px;
    margin-left: -5px;
  }
  .play {
    width: 28px;
    min-width: 28px;
    height: 28px;
    margin: 0 2px;
    border-radius: 50%;
    background: var(--bg-active);
    color: var(--text-primary);
  }
  .speed {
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
    .speed:hover {
      background-color: var(--bg-hover);
      color: var(--text-primary);
    }
  }
  .readout {
    display: flex;
    align-items: baseline;
    gap: 5px;
    white-space: nowrap;
  }
  .t-var {
    font-size: 14px;
    color: var(--text-muted);
  }
  .time {
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--text-primary);
    min-width: 4.2ch;
    text-align: right;
  }
  .unit {
    margin-left: -2px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .of {
    margin-left: 6px;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .right {
    display: flex;
    justify-content: flex-end;
    min-width: 0;
  }
  .events-note {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .scrubber {
    position: relative;
    height: 22px;
    touch-action: none;
    border-radius: var(--radius-xs);
  }
  .rail,
  .fill {
    position: absolute;
    left: 0;
    top: 9px;
    height: 4px;
    border-radius: 2px;
    pointer-events: none;
  }
  .rail {
    right: 0;
    background: var(--bg-subtle);
    box-shadow: inset 0 0 0 0.5px var(--border);
  }
  .fill {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .event {
    position: absolute;
    top: 3px;
    width: 5px;
    height: 5px;
    background: var(--text-secondary);
    transform: translateX(-2.5px) rotate(45deg);
  }
  .knob {
    position: absolute;
    top: 3px;
    width: 3px;
    height: 16px;
    border-radius: 1.5px;
    background: var(--accent);
    transform: translateX(-1.5px);
    pointer-events: none;
  }
  @container (max-width: 520px) {
    .of,
    .events-note {
      display: none;
    }
  }
</style>
