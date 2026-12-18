<script lang="ts">
  import type { MiniLab } from "../../sim/labs";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import Icons from "../Icons.svelte";

  interface Props {
    lab: MiniLab;
    doc: SimDocument;
    onClose: () => void;
  }
  let { lab, doc, onClose }: Props = $props();

  let index = $state(0);
  let choice = $state<number | null>(null);
  let bodyEl = $state<HTMLDivElement | null>(null);
  const step = $derived(lab.steps[index]!);
  const total = $derived(lab.steps.length);
  const KICKER: Record<string, string> = {
    question: "Question",
    predict: "Prediction",
    experiment: "Experiment",
    equations: "Equations",
    measure: "Measurement",
    explain: "Explanation",
  };

  function go(i: number) {
    index = Math.max(0, Math.min(total - 1, i));
    bodyEl?.scrollTo({ top: 0 });
  }
</script>

<aside class="guide-rail" aria-label={`Guided lab: ${lab.title}`}>
  <div class="progress-track" aria-hidden="true">
    <div class="progress-fill" style="width: {((index + 1) / total) * 100}%;"></div>
  </div>
  <header class="rail-head">
    <div class="head-left">
      <span class="head-icon" aria-hidden="true"><Icons name="flask" size={14} /></span>
      <span class="head-title">Guided lab</span>
    </div>
    <button type="button" class="btn-ghost icon-btn sm-btn" aria-label="Close lab" title="Close lab" onclick={onClose}>
      <Icons name="close" size={12} />
    </button>
  </header>

  <div class="rail-body" bind:this={bodyEl}>
    <div class="kicker">
      <span>{KICKER[step.kind]}</span><span class="dot" aria-hidden="true">·</span><span class="num">{index + 1} of {total}</span>
    </div>
    <h1 class="title">{lab.title}</h1>
    {#if step.kind === "predict"}
      <p class="text">{lab.prediction.prompt}</p>
      <fieldset class="options">
        <legend class="sr-only">Your prediction</legend>
        {#each lab.prediction.options as opt, i (i)}
          <label class="option" class:chosen={choice === i}>
            <input type="radio" name={`predict-${lab.id}`} value={i} checked={choice === i} onchange={() => (choice = i)} />
            <span>{opt}</span>
          </label>
        {/each}
      </fieldset>
      <p class="aside">Commit to an answer before you run the experiment. You'll check it at the end.</p>
    {:else}
      <h2 class="step-title">{step.title}</h2>
      <p class="text">{step.body}</p>
      {#if step.kind === "explain"}
        <section class="card" aria-label="Your prediction">
          <div class="section-label">Your prediction</div>
          {#if choice === null}
            <p class="text small">You didn't choose one. The answer: <strong>{lab.prediction.options[lab.prediction.answer]}</strong>.</p>
          {:else if choice === lab.prediction.answer}
            <p class="text small verdict ok"><Icons name="check" size={12} /> <strong>{lab.prediction.options[choice]}</strong> — correct.</p>
          {:else}
            <p class="text small verdict">You chose <strong>{lab.prediction.options[choice]}</strong>. The answer is <strong>{lab.prediction.options[lab.prediction.answer]}</strong>.</p>
          {/if}
          <p class="text small">{lab.prediction.why}</p>
        </section>
      {/if}
      {#if step.actions?.length || step.tasks?.length}
        <section class="card" aria-label="Try it">
          <div class="section-label">Try it</div>
          {#if step.tasks?.length}
            <ul class="tasks">
              {#each step.tasks as t, i (i)}
                <li>{t}</li>
              {/each}
            </ul>
          {/if}
          {#if step.actions?.length}
            <div class="actions">
              {#each step.actions as a (a.label)}
                <button type="button" class="btn action" onclick={() => a.run(doc)}>
                  {#if a.label === "Play"}<Icons name="play" size={11} />{/if}{a.label}
                </button>
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    {/if}
  </div>

  <footer class="rail-foot">
    <button type="button" class="btn foot-btn" disabled={index === 0} onclick={() => go(index - 1)}>
      <Icons name="chevron-left" size={11} /> Back
    </button>
    <span class="foot-step num">{index + 1} / {total}</span>
    {#if index < total - 1}
      <button type="button" class="btn btn-primary foot-btn" onclick={() => go(index + 1)}>
        Next <Icons name="chevron-right" size={11} />
      </button>
    {:else}
      <button type="button" class="btn foot-btn" onclick={onClose}>Done</button>
    {/if}
  </footer>
</aside>

<style>
  .guide-rail {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
    overflow: hidden;
  }
  .progress-track {
    height: 2px;
    flex-shrink: 0;
    background: var(--bg-subtle);
  }
  .progress-fill {
    height: 100%;
    background: var(--accent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .progress-fill {
      transition: width 180ms ease;
    }
  }
  .rail-head {
    height: var(--bar-h);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 6px 0 12px;
    background: var(--bg-chrome);
    border-bottom: 1px solid var(--border);
  }
  .head-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .head-icon {
    display: inline-flex;
    color: var(--text-secondary);
  }
  .head-title {
    font-size: var(--text-sm);
    font-weight: 600;
  }
  .sm-btn {
    width: 24px;
    min-width: 24px;
    height: 24px;
  }
  .rail-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 14px 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .kicker {
    display: flex;
    gap: 5px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .title {
    margin: -2px 0 0;
    font-size: 15px;
    line-height: 1.28;
    font-weight: 600;
    letter-spacing: -0.015em;
  }
  .step-title {
    margin: 4px 0 -4px;
    font-size: var(--text-sm);
    font-weight: 600;
  }
  .text {
    margin: 0;
    font-size: var(--text-sm);
    line-height: 1.5;
    color: var(--text-secondary);
    text-wrap: pretty;
    -webkit-user-select: text;
    user-select: text;
  }
  .text.small {
    font-size: var(--text-xs);
  }
  .text strong {
    color: var(--text-primary);
    font-weight: 600;
  }
  .verdict {
    display: flex;
    align-items: baseline;
    gap: 5px;
    flex-wrap: wrap;
  }
  .verdict.ok :global(svg) {
    color: var(--status-ok);
  }
  .aside {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .options {
    margin: 0;
    padding: 0;
    border: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 5px 10px;
    font-size: var(--text-sm);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-chrome);
  }
  .option.chosen {
    border-color: var(--accent);
    background: var(--bg-surface);
  }
  .option input {
    margin: 0;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 11px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-chrome);
    border: 1px solid var(--border);
  }
  .section-label {
    font-size: var(--text-2xs);
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .tasks {
    margin: 0;
    padding-left: 16px;
    font-size: var(--text-xs);
    line-height: 1.5;
    color: var(--text-secondary);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .action {
    height: 24px;
    padding: 0 9px;
    font-size: var(--text-xs);
    gap: 4px;
  }
  .rail-foot {
    height: 44px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 10px;
    background: var(--bg-chrome);
    border-top: 1px solid var(--border);
  }
  .foot-btn {
    height: 26px;
    padding: 0 9px;
    gap: 4px;
    font-size: var(--text-xs);
  }
  .foot-step {
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
</style>
