<script lang="ts">
  const web = import.meta.env.MODE === "chromebook";
  import { workspace } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { trackColor } from "../utils/palette";
  import Icons from "./Icons.svelte";

  // --- Illustration geometry (decorative only; no physics is computed from it) ---
  const ORIGIN = { x: 72, y: 196 };
  const PEAK_HEIGHT = 140;
  const PEAK_T = 0.45;
  const CURVE_K = PEAK_HEIGHT / (PEAK_T * PEAK_T);
  const SPAN_X = 320;

  function pointAt(t: number): { x: number; y: number } {
    const h = PEAK_HEIGHT - CURVE_K * (t - PEAK_T) * (t - PEAK_T);
    return { x: ORIGIN.x + SPAN_X * t, y: ORIGIN.y - h };
  }

  const dots = Array.from({ length: 11 }, (_, i) => pointAt(i / 10));

  const fitPath = (() => {
    const steps = 64;
    const t0 = -0.035;
    const t1 = 1.035;
    let d = "";
    for (let i = 0; i <= steps; i++) {
      const p = pointAt(t0 + ((t1 - t0) * i) / steps);
      d += `${i === 0 ? "M" : "L"}${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
    }
    return d;
  })();

  const xTicks = [112, 152, 192, 232, 272, 312, 352, 392];
  const yTicks = [36, 76, 116, 156, 236, 276];

  const dotColor = $derived(trackColor(1, theme.resolvedDark));

  let confirmingDiscardId = $state<string | null>(null);

  function formatRecoveryTime(ms: number): string {
    try {
      return new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(ms));
    } catch {
      return "";
    }
  }
</script>

<main class="welcome-root">
  <div class="welcome">
    <section class="intro" aria-labelledby="welcome-title">
      <div class="brand">
        <svg class="glyph" width="30" height="30" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path
            d="M2.5 15.5C5 5.5 9.5 2.6 15.5 9.8"
            stroke="currentColor"
            stroke-width="1.1"
            stroke-linecap="round"
            opacity="0.38"
          />
          <circle cx="2.9" cy="14.2" r="1.45" fill="currentColor" />
          <circle cx="5.6" cy="7.9" r="1.45" fill="currentColor" />
          <circle cx="9.6" cy="4.9" r="1.45" fill="currentColor" />
          <circle cx="13.6" cy="7" r="1.45" fill="currentColor" />
        </svg>
        <h1 id="welcome-title">Tracker Port</h1>
        <p class="tagline">Video analysis for physics labs.</p>
      </div>

      {#if web}
        <div class="host-notice">
          <span class="status">Chromebook preview</span>
          <p>Videos stay on this device. Try a short MP4 first. Check Clip &amp; timing before analyzing slow motion.</p>
        </div>
      {:else if !workspace.isDesktop}
        <div class="host-notice">
          <span class="status warn">Desktop engine not attached</span>
          <p>
            Start the Mac host with <code>cargo run --locked -p tracker-desktop</code> to open
            videos and run the analysis.
          </p>
        </div>
      {/if}

      <div class="actions">
        <button
          type="button"
          class="action"
          disabled={workspace.opening}
          onclick={() => void workspace.open("video")}
        >
          <span class="action-icon"><Icons name="video" size={16} /></span>
          <span class="action-text">
            <span class="action-title">Open Video…</span>
            <span class="action-sub">{web ? "Try an H.264 MP4 or WebM from this device" : "MP4, MOV or M4V from your Mac or iPhone"}</span>
          </span>
          <kbd>{web ? "Ctrl+" : "⌘"}O</kbd>
        </button>

        <button
          type="button"
          class="action"
          disabled={workspace.opening}
          onclick={() => void workspace.open("project")}
        >
          <span class="action-icon"><Icons name="folder" size={16} /></span>
          <span class="action-text">
            <span class="action-title">Open Project…</span>
            <span class="action-sub">{web ? "JSON or Tracker .trk / .trz measurements" : "JSON experiment or Tracker .trk / .trz archive"}</span>
          </span>
          <kbd>{web ? "Ctrl+Shift+" : "⇧⌘"}O</kbd>
        </button>

        <div class="action-sep" role="presentation"></div>

        <button
          type="button"
          class="action"
          disabled={workspace.opening}
          onclick={() => void workspace.open("tutorial")}
        >
          <span class="action-icon"><Icons name="spark" size={16} /></span>
          <span class="action-text">
            <span class="action-title">Ball Toss Tutorial</span>
            <span class="action-sub">Learn the tools with a guided video experiment</span>
          </span>
        </button>
        {#if web}
          <button type="button" class="action" disabled={workspace.opening} onclick={() => void workspace.open("example")}>
            <span class="action-icon"><Icons name="folder" size={16} /></span>
            <span class="action-text">
              <span class="action-title">Ball Toss Data</span>
              <span class="action-sub">Explore a finished graph without a video</span>
            </span>
          </button>
        {/if}
      </div>

      {#if web}
        <div class="web-notices">
          <a href="?benchmark" target="_blank" rel="noopener">Device benchmark</a>
          <a href="./notices.txt" target="_blank" rel="noopener">Source and licenses</a>
        </div>
      {/if}

      {#if workspace.recoveries.length > 0}
        <div class="recovery-box" role="region" aria-label="Unsaved recovery copies">
          <div class="recovery-head">
            <span class="status warn">Unsaved recovery copies</span>
          </div>
          {#each workspace.recoveries as entry (entry.id)}
            <div class="recovery-row">
              <div class="recovery-meta">
                <span class="recovery-name">{entry.source_name ?? "Recovered experiment"}</span>
                <span class="recovery-sub num">
                  {entry.tracks} {entry.tracks === 1 ? "object" : "objects"} · {entry.marks} {entry.marks === 1 ? "mark" : "marks"}
                  {#if entry.updated_ms}
                    · {formatRecoveryTime(entry.updated_ms)}
                  {/if}
                </span>
              </div>
              <div class="recovery-acts">
                {#if confirmingDiscardId === entry.id}
                  <button
                    type="button"
                    class="btn btn-danger sm"
                    onclick={() => {
                      confirmingDiscardId = null;
                      void workspace.discardRecovery(entry.id);
                    }}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    class="btn-ghost sm"
                    onclick={() => (confirmingDiscardId = null)}
                  >
                    Keep
                  </button>
                {:else}
                  <button
                    type="button"
                    class="btn sm"
                    disabled={workspace.opening}
                    onclick={() => void workspace.recoverSession(entry.id)}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    class="btn-ghost sm"
                    onclick={() => (confirmingDiscardId = entry.id)}
                  >
                    Discard…
                  </button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <figure class="hero">
      <div class="stage">
        <svg
          class="art"
          viewBox="0 0 460 340"
          role="img"
          aria-label="A tossed ball marked frame by frame, with a parabola fitted through the marks"
        >
          <defs>
            <pattern id="welcome-grid" x="12" y="16" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M20 0H0V20" class="grid-line" fill="none" />
            </pattern>
          </defs>

          <rect width="460" height="340" fill="url(#welcome-grid)" />

          <!-- Axes -->
          <g class="axes">
            <path d="M28 {ORIGIN.y}H430" />
            <path d="M{ORIGIN.x} 318V26" />
            <path d="M425 {ORIGIN.y - 3.5}L431 {ORIGIN.y}L425 {ORIGIN.y + 3.5}" />
            <path d="M{ORIGIN.x - 3.5} 31L{ORIGIN.x} 25L{ORIGIN.x + 3.5} 31" />
            {#each xTicks as x (x)}
              <path class="axis-tick" d="M{x} {ORIGIN.y - 2.5}v5" />
            {/each}
            {#each yTicks as y (y)}
              <path class="axis-tick" d="M{ORIGIN.x - 2.5} {y}h5" />
            {/each}
          </g>
          <text class="axis-label math" x="424" y="216">x</text>
          <text class="axis-label math" x="84" y="34">y</text>

          <!-- Calibration ruler -->
          <g class="ruler">
            <path d="M120 296H248" />
            <path d="M120 290v12M248 290v12" />
          </g>
          <g class="ruler-hud">
            <rect x="160" y="304" width="48" height="18" rx="4" />
            <text class="hud-text num" x="184" y="316.5" text-anchor="middle">0.50 m</text>
          </g>

          <!-- Fit and marks -->
          <path class="fit" d={fitPath} />
          {#each dots as p, i (i)}
            <circle class="dot" cx={p.x} cy={p.y} r="4.25" fill={dotColor} />
          {/each}

          <!-- Readout -->
          <text class="readout" x="428" y="40" text-anchor="end"
            ><tspan class="math readout-var">a</tspan><tspan class="num">{" = −9.8 "}</tspan><tspan
              class="readout-unit">m/s²</tspan
            ></text
          >
        </svg>
      </div>
      <figcaption class="steps">
        <span><b>1</b>Set the scale</span>
        <span><b>2</b>Mark the object</span>
        <span><b>3</b>Read the graph</span>
      </figcaption>
    </figure>
  </div>
</main>

<style>
  .welcome-root {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: safe center;
    justify-content: center;
    padding: 32px 48px 72px;
    background: var(--bg-chrome);
    overflow: auto;
  }

  .welcome {
    width: 100%;
    max-width: 920px;
    display: grid;
    grid-template-columns: 340px minmax(0, 480px);
    justify-content: center;
    align-items: center;
    gap: 72px;
  }

  /* --- Left column ----------------------------------------------------- */
  .intro {
    display: flex;
    flex-direction: column;
    gap: 28px;
    min-width: 0;
  }

  .brand {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }

  .glyph {
    color: var(--text-primary);
    margin-bottom: 16px;
  }

  h1 {
    margin: 0;
    font-size: 22px;
    line-height: 1.2;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .tagline {
    margin: 4px 0 0;
    font-size: var(--text-md);
    color: var(--text-secondary);
  }

  .web-notices {
    display: flex;
    gap: 16px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    margin-top: -12px;
  }
  .web-notices a { color: inherit; }

  .host-notice {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: -8px;
  }

  .host-notice p {
    margin: 0;
    padding-left: 12px;
    font-size: var(--text-xs);
    line-height: 1.45;
    color: var(--text-muted);
    -webkit-user-select: text;
    user-select: text;
  }

  .host-notice code {
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--text-secondary);
  }

  .actions {
    display: flex;
    flex-direction: column;
    margin: 0 -10px;
  }

  .action {
    height: 44px;
    padding: 0 10px;
    justify-content: flex-start;
    gap: 12px;
    text-align: left;
    border: none;
    border-radius: var(--radius-md);
  }

  @media (hover: hover) {
    .action:hover:not(:disabled) {
      background: var(--bg-hover);
    }
  }

  .action:active:not(:disabled) {
    background: var(--bg-active);
  }

  .action-icon {
    display: inline-flex;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .action-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .action-title {
    font-size: var(--text-md);
    font-weight: 500;
    color: var(--text-primary);
  }

  .action-sub {
    font-size: 11.5px;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .action kbd {
    flex-shrink: 0;
    letter-spacing: 0.04em;
  }

  .action-sep {
    height: 1px;
    margin: 6px 10px;
    background: var(--border);
  }

  .recovery-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    border: 1px solid var(--border);
  }

  .recovery-head {
    display: flex;
    align-items: center;
  }

  .recovery-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }

  .recovery-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .recovery-name {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .recovery-sub {
    font-size: 10.5px;
    color: var(--text-muted);
  }

  .recovery-acts {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .recovery-acts .sm {
    height: var(--control-h-sm);
    padding: 0 7px;
    font-size: var(--text-xs);
  }

  /* --- Right column: illustration -------------------------------------- */
  .hero {
    margin: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .stage {
    background: var(--bg-stage);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  .art {
    display: block;
    width: 100%;
    height: auto;
    color: var(--text-primary);
    font-family: var(--font-sans);
  }

  .grid-line {
    stroke: var(--text-primary);
    stroke-opacity: 0.055;
    stroke-width: 1;
  }

  .axes path {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .axes .axis-tick {
    stroke-opacity: 0.5;
  }

  .axis-label {
    font-size: 15px;
    fill: var(--text-primary);
  }

  .ruler path {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.25;
    stroke-linecap: round;
  }

  .ruler-hud rect {
    fill: var(--bg-surface);
    stroke: var(--border-strong);
    stroke-width: 0.75;
  }

  .hud-text {
    font-size: 10.5px;
    font-weight: 500;
    fill: var(--text-primary);
  }

  .fit {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.5;
    stroke-linecap: round;
    opacity: 0.9;
  }

  .dot {
    stroke: var(--bg-surface);
    stroke-width: 1.5;
  }

  .readout {
    font-size: 13px;
    font-weight: 500;
    fill: var(--text-primary);
  }

  .readout-var {
    font-size: 15px;
  }

  .readout-unit {
    font-size: 11.5px;
    fill: var(--text-secondary);
  }

  .steps {
    display: flex;
    justify-content: center;
    gap: 22px;
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .steps span {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
  }

  .steps b {
    font-weight: 600;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }

  /* --- Smaller windows ------------------------------------------------- */
  @media (max-width: 1040px) {
    .welcome {
      grid-template-columns: 320px minmax(0, 460px);
      gap: 48px;
    }
  }

  @media (max-width: 860px) {
    .welcome-root {
      align-items: flex-start;
      padding: 32px 28px;
    }
    .welcome {
      grid-template-columns: minmax(0, 460px);
      gap: 36px;
    }
  }
</style>
