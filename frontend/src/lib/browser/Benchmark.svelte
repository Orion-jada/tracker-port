<script lang="ts">
  import { onDestroy } from "svelte";
  import Icons from "../components/Icons.svelte";
  import { benchmark, smooth, labSteps, steps, type Report, type Row } from "./benchmark";
  import { preference, recommended, saveProfile, type Preference } from "./performance";
  import { download } from "./engine";

  let canvas: HTMLCanvasElement;
  let picker: HTMLInputElement;
  let local = $state(false);
  const tests = $derived(local ? labSteps : steps);
  let running = $state(false);
  let current = $state("");
  let rows = $state<Row[]>([]);
  let result = $state<Report | null>(null);
  let message = $state("");
  let manualCopy = $state(false);
  let choice = $state<Preference>(preference());
  let auto = $state(recommended());
  let saved = $state(true);
  let controller: AbortController | undefined;
  const reportText = $derived(JSON.stringify(result, null, 2));
  const title = $derived.by(() => {
    if (!result) return running ? current : "Ready to test";
    if (local) return result.checks.every(c => c.status === "ok") ? "Lab replay passed" : "Review the flagged checks";
    if (!result.physics) return "Check the physics engine";
    if (!result.tutorial) return "Video unavailable";
    if (result.checks.some(r => r.name === steps[3] && r.status !== "ok")) return "Check auto-tracking";
    if (!result.recommendation || !smooth(result[result.recommendation]!)) return "Try a smaller video";
    if (!result.uhd || !smooth(result.uhd) || result.checks.some(r => r.name === steps[8] && r.status !== "ok")) return "Prefer 1080p for this device";
    return result.recommendation === "light" ? "Use lightweight playback" : "Standard playback looks good";
  });

  async function run(files?: File[]) {
    if (running) return;
    local = !!files;
    message = "";
    result = null;
    rows = [];
    manualCopy = false;
    running = true;
    const job = controller = new AbortController();
    const timer = setTimeout(() => job.abort("The test timed out. Close other tabs and try again."), local ? 300000 : 120000);
    try {
      const report = await benchmark(canvas, job.signal, (step, completed) => {
        current = step;
        rows = completed;
      }, files);
      job.signal.throwIfAborted();
      result = report;
      rows = report.checks;
      if (report.recommendation) {
        auto = report.recommendation;
        saved = saveProfile(auto, true);
      }
    } catch {
      message = job.signal.reason ?? "The test stopped unexpectedly. Reload and try again.";
      rows = [];
    } finally {
      clearTimeout(timer);
      controller = undefined;
      current = "";
      running = false;
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(reportText);
      message = "Report copied.";
    } catch {
      manualCopy = true;
      message = "Select the report below and copy it manually.";
    }
  }
  function visibility() {
    if (document.hidden) controller?.abort("Test interrupted. Keep this tab visible while testing.");
  }
  onDestroy(() => controller?.abort());
</script>

<svelte:head><title>Device benchmark · Tracker Port</title></svelte:head>
<svelte:document onvisibilitychange={visibility} />

<main>
  <div class="wrap">
    <header>
      <a href="./"><Icons name="chevron-left" size={14} /> Tracker Port</a>
      <label>Preview quality
        <select disabled={running} value={choice} onchange={(event) => {
          choice = event.currentTarget.value as Preference;
          saved = saveProfile(choice);
        }}>
          <option value="auto">Auto ({auto === "light" ? "lightweight" : "standard"})</option>
          <option value="standard">Standard</option>
          <option value="light">Lightweight</option>
        </select>
      </label>
    </header>
    <h1>Device benchmark</h1>
    <p class="intro">Check video playback, tracking and physics on this device. Keep this tab visible for about 30 seconds.</p>

    <div class="panel">
      <section class="preview">
        <div class="movie">
          <canvas bind:this={canvas} width="960" height="540" aria-label="Benchmark video"></canvas>
          {#if !running && (!result || local)}
            <video src="./ball-toss-tutorial.mp4" preload="auto" muted playsinline aria-hidden="true"></video>
          {/if}
        </div>
        <div class="summary">
          <h2 aria-live="polite">{title}</h2>
          {#if running}
            <progress aria-label="Tests complete" value={rows.length} max={tests.length}></progress>
          {:else if result && local}
            <p>Your files are unchanged. The report excludes video, names and coordinates.</p>
          {:else if result}
            <p>{!result.recommendation ? "The HD comparison was incomplete. Preview settings are unchanged." :
              choice === "auto" ? "Auto uses the recommended quality the next time you play a video." :
              "Your manual quality setting overrides the recommendation."}</p>
          {:else}
            <p>Uses built-in videos only. You can also replay a saved lab below.</p>
          {/if}
          <div class="buttons">
            {#if running}
              <button class="btn" onclick={() => controller?.abort("Test cancelled.")}>Cancel</button>
            {:else}
              <button class="btn" class:btn-primary={!result} onclick={() => run()}>
                <Icons name={result ? "reset" : "play"} size={14} />{result && !local ? "Run again" : "Run benchmark"}
              </button>
              {#if result}
                <button class="btn btn-primary" onclick={() => download(local ? "tracker-lab-replay.json" : "tracker-benchmark.json", reportText, "application/json")}>
                  <Icons name="export" size={14} /> Download report
                </button>
                <button class="btn" onclick={copy}><Icons name="copy" size={14} /> Copy report</button>
              {/if}
            {/if}
          </div>
          <div class="replay">
            <button class="btn" disabled={running} onclick={() => picker.click()}>Replay saved lab</button>
            <input type="file" hidden multiple bind:this={picker} accept=".json,.mov,.mp4,.m4v,.webm"
              aria-label="Lab project and video" onchange={({ currentTarget }) => {
                const files = Array.from(currentTarget.files ?? []);
                currentTarget.value = "";
                if (files.length) void run(files);
              }} />
            <p>Select the project JSON and original video together. This tests a temporary copy.</p>
          </div>
        </div>
      </section>
      <section class="checks">
        <h2>{local ? "Lab checks" : "Device checks"} <span>{rows.length} / {tests.length}</span></h2>
        {#each tests as step, i}
          {@const row = rows[i]}
          <div class="check" class:active={step === current}>
            <span class="mark" class:ok={row?.status === "ok"} class:warn={row && row.status !== "ok"}>
              {#if row}<Icons name={row.status === "ok" ? "check" : "alert"} size={15} />
              {:else}{i + 1}{/if}
            </span>
            <div><strong>{step}</strong>
              <p>{row?.detail ?? (step === current ? "Running…" : local ? (result ? "Skipped" : "Waiting") : [
                "WebCodecs support at 720p", "Fit a known acceleration", "Decode and display at 30 fps",
                "Follow both balls through a bounce", "Decode 180 frames without a speed limit", "120 fps source · standard preview", "Same clip · smaller preview",
                "3840 × 2160 at 30 fps", "Track at original resolution", "Try a real H.265 sample"
              ][i])}</p>
            </div>
          </div>
        {/each}
      </section>
    </div>
    {#if !saved}<p role="alert">This browser blocked saving preview quality. Settings may not carry over.</p>{/if}
    <p role="status">{message}</p>
    {#if manualCopy}<textarea readonly aria-label="Report text" value={reportText} onfocus={(e) => e.currentTarget.select()}></textarea>{/if}
    <footer>
      <p>Lightweight mode reduces playback and scrub resolution. Paused images and measurements keep full detail. Codec support is an estimate. The HEVC check tries a local software decoder if needed.</p>
      <p>Only quality settings are saved locally. The report includes browser family and major version, platform, viewport and test results. Nothing is uploaded.</p>
    </footer>
  </div>
</main>

<style>
  main { height:100%; overflow:auto; font-size:14px; }
  .wrap { max-width:1000px; margin:auto; padding:20px 34px 32px; }
  header, label, a, h2, .buttons, .check { display:flex; align-items:center; gap:9px; }
  header, .checks h2 { justify-content:space-between; }
  a { color:var(--text-primary); font-weight:600; text-decoration:none; gap:3px; }
  a:hover { text-decoration:underline; }
  label, p, .checks h2 span { color:var(--text-secondary); font-size:13px; font-weight:400; }
  select { font-size:13px; }
  h1 { font-size:30px; line-height:1.2; letter-spacing:-0.035em; margin:25px 0 6px; }
  p, h2 { margin:0; }
  p { line-height:1.5; }
  .intro { font-size:14px; margin-bottom:22px; }
  h2 { font-size:17px; letter-spacing:-0.015em; font-weight:600; }
  .panel { display:grid; grid-template-columns:1.15fr 1fr; border:1px solid var(--border-strong); border-radius:15px; overflow:hidden; background:var(--bg-surface); }
  .preview { align-self:start; display:flex; flex-direction:column; min-width:0; }
  .movie { position:relative; aspect-ratio:16 / 9; background:#1b1c20; }
  video, canvas { position:absolute; inset:0; width:100%; height:100%; }
  .summary { padding:20px 22px; flex:1; display:flex; flex-direction:column; gap:7px; }
  .buttons { flex-wrap:wrap; gap:6px; margin-top:auto; padding-top:12px; }
  .replay { border-top:1px solid var(--border); margin-top:8px; padding-top:14px; display:flex; align-items:center; gap:12px; }
  .replay p { font-size:12px; }
  .replay .btn { flex:none; }
  .btn { height:33px; font-size:13px; cursor:pointer; }
  progress { width:100%; margin:7px 0; accent-color:var(--status-ok); }
  .checks { border-left:1px solid var(--border); padding:8px 22px; display:grid; grid-auto-rows:auto; }
  .checks h2 { padding:11px 0 14px; }
  .check { border-top:1px solid var(--border); padding:6px 0; gap:12px; }
  .check strong { font-weight:550; font-size:14px; }
  .check p { font-size:12px; font-variant-numeric:tabular-nums; }
  .mark { border-radius:50%; width:24px; height:24px; flex:none; display:grid; place-items:center; font-size:12px; background:var(--bg-subtle); color:var(--text-secondary); }
  .ok { background:var(--status-ok-soft); color:var(--status-ok); }
  .warn { background:var(--status-warn-soft); color:var(--status-warn); }
  .active .mark { background:var(--accent); color:var(--accent-text); }
  footer { display:grid; gap:30px; grid-template-columns:1fr 1fr; margin-top:18px; }
  footer p { font-size:12px; }
  p[role]:not(:empty) { margin-top:14px; color:var(--text-primary); }
  textarea { width:100%; height:130px; user-select:text; margin-top:10px; }
  @media(max-width:760px) {
    .wrap { max-width:550px; padding:14px; }
    .panel, footer { grid-template-columns:1fr; gap:0; }
    .checks { border-top:1px solid var(--border); border-left:0; }
    label { font-size:0; }
    footer { gap:8px; }
    .replay { flex-wrap:wrap; }
  }
</style>
